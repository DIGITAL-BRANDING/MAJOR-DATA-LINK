import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { PartnerWebhookDeliveryStatus, Prisma, TransactionStatus, TransactionType, type PartnerTransaction } from '@prisma/client';
import { koboToNaira } from '../lib/money.js';
import { openPII, sealPII, type SealedPII } from '../lib/pii.js';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/error.js';
import { scrubProviderBrandDeep } from '../lib/provider-brand.js';
import { findVerificationSlipArtifact, stripEmbeddedSlipArtifacts } from '../lib/verification-slip.js';

const MAX_ATTEMPTS = 8;
const REQUEST_TIMEOUT_MS = 10_000;
// Keep inline results comfortably below common partner/server request limits.
// Partners can retrieve safe structured results through the authenticated API;
// personalization PDFs are excluded from both events and partner responses.
const MAX_INLINE_RESULT_BYTES = 24 * 1024;

function sha256(value: string) { return createHash('sha256').update(value, 'utf8').digest('hex'); }
function secretFromSealed(value: unknown) { return openPII<{ secret?: string }>(value)?.secret; }

function providerMessage(value: unknown): string | undefined {
  const queue: unknown[] = [value];
  const seen = new Set<unknown>();
  let best: string | undefined;
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || Array.isArray(current) || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    for (const key of ['message', 'response_message', 'description', 'note', 'error']) {
      const candidate = record[key];
      if (typeof candidate === 'string' && candidate.trim() && candidate.trim().length > (best?.length ?? 0)) best = candidate.trim().slice(0, 2_000);
    }
    for (const key of ['data', 'result', 'response', 'details']) if (record[key] && typeof record[key] === 'object') queue.push(record[key]);
  }
  return best;
}

// Identity identifiers belong to the submitted request or the status result,
// while ticket_id identifies the provider job. Keep these distinct in events.
function personalizationDetails(pii: Record<string, unknown>) {
  const layers: Record<string, unknown>[] = [pii];
  const queue: unknown[] = [pii.response, pii.check_raw, pii.user_data, pii.submit_raw];
  const seen = new Set<unknown>();
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== 'object' || Array.isArray(value) || seen.has(value)) continue;
    seen.add(value);
    const record = value as Record<string, unknown>;
    layers.push(record);
    for (const key of ['data', 'result', 'response', 'user_data', 'details']) queue.push(record[key]);
  }
  const find = (keys: string[]) => {
    for (const layer of layers) for (const key of keys) {
      const value = layer[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
  };
  return {
    nin: find(['nin', 'NIN', 'national_identification_number']),
    tracking_id: find(['tracking_id', 'trackingID', 'trackingId', 'tracking_id_number']),
    message: providerMessage(pii.check_raw) ?? providerMessage(pii.response)
  };
}

function compactInlineResult(value: unknown) {
  if (value == null) return { result: null, truncated: false };
  const sanitized = stripEmbeddedSlipArtifacts(value);
  const serialized = JSON.stringify(sanitized);
  if (typeof serialized !== 'string') return { result: null, truncated: true };
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_INLINE_RESULT_BYTES) {
    return { result: sanitized, truncated: false };
  }
  // Provider responses can contain large portraits or encoded document data.
  // Don't make the partner's webhook receiver accept multi-megabyte bodies;
  // its API key can retrieve the complete, unchanged response at the endpoint.
  return { result: null, truncated: true };
}

function compactWebhookPayload(value: unknown): Prisma.InputJsonValue {
  const payload = scrubProviderBrandDeep(value);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload as Prisma.InputJsonValue;
  const data = (payload as Record<string, unknown>).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return payload as Prisma.InputJsonValue;
  const record = data as Record<string, unknown>;
  delete record.provider;
  for (const sectionName of ['completion', 'failure']) {
    const section = record[sectionName];
    if (!section || typeof section !== 'object' || Array.isArray(section)) continue;
    const sectionRecord = section as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(sectionRecord, 'result')) continue;
    const compacted = compactInlineResult(sectionRecord.result);
    sectionRecord.result = compacted.result;
    if (compacted.truncated) sectionRecord.result_truncated = true;
  }
  return payload as Prisma.InputJsonValue;
}

function isPrivateAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a >= 224;
  }
  const v = address.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80:');
}

/** Rejects non-public callback endpoints before config and before every send. */
export async function assertSafeWebhookUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ApiError(422, 'Webhook URL must be a valid HTTPS URL', 'INVALID_WEBHOOK_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new ApiError(422, 'Webhook URL must use HTTPS and cannot contain credentials or a fragment', 'INVALID_WEBHOOK_URL');
  }
  if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) {
    throw new ApiError(422, 'Webhook URL must point to a public host', 'UNSAFE_WEBHOOK_URL');
  }
  const addresses = await lookup(url.hostname, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) {
    throw new ApiError(422, 'Webhook URL must resolve to a public internet address', 'UNSAFE_WEBHOOK_URL');
  }
  return url.toString();
}

export async function configurePartnerWebhook(partnerId: string, rawUrl: string) {
  const webhookUrl = await assertSafeWebhookUrl(rawUrl);
  const secret = `mdl_whsec_${randomBytes(32).toString('hex')}`;
  const sealed = sealPII({ secret });
  await prisma.partner.update({ where: { id: partnerId }, data: { webhookUrl, webhookSecretEncrypted: sealed, webhookSecretHash: sha256(secret) } });
  // Secret is intentionally returned only here. The encrypted value is never
  // exposed by dashboard/admin APIs or logged.
  return { webhookUrl, secret };
}

export async function webhookConfiguration(partnerId: string) {
  const partner = await prisma.partner.findUniqueOrThrow({ where: { id: partnerId }, select: { webhookUrl: true, webhookSecretEncrypted: true } });
  return { webhook_url: partner.webhookUrl, configured: Boolean(partner.webhookUrl && secretFromSealed(partner.webhookSecretEncrypted)) };
}

function payloadFor(tx: PartnerTransaction, eventId: string) {
  // Completion data is intentionally small: documents remain available from
  // the authenticated request-status API instead of being copied (possibly
  // many megabytes) into a webhook queue. This lets the partner react to the
  // completion immediately, then fetch the optional attachment safely.
  const pii = openPII<Record<string, unknown>>((tx.metadata as Record<string, unknown> | null)?.pii) ?? {};
  const metadata = tx.metadata as Record<string, unknown> | null;
  // Admin-completed manual identity requests keep their MANUAL-* ticket in
  // metadata. Older completions cleared providerRef, so fall back to that
  // saved ticket when building both first deliveries and recovery retries.
  const ticketId = tx.providerRef ?? (typeof metadata?.ticket_id === 'string' ? metadata.ticket_id : undefined);
  const hasAttachment = typeof pii.delivered_file_base64 === 'string';
  const hasResult = tx.type === TransactionType.IDENTITY_SERVICE_REQUEST && typeof metadata?.service === 'string';
  const service = typeof metadata?.service === 'string' ? metadata.service : '';
  const isPersonalization = service === 'NIN_PERSONALIZATION';
  const personalization = isPersonalization ? personalizationDetails(pii) : undefined;
  const providerResult = pii.response && typeof pii.response === 'object' ? pii.response : pii.user_data;
  const resultArtifact = findVerificationSlipArtifact(providerResult);
  const resultEndpoint = ticketId && service === 'IPE_CLEARANCE'
    ? `/verification/nin/ipe-clearance/${encodeURIComponent(ticketId)}`
    : ticketId && service.startsWith('NIN_VALIDATION_')
      ? `/verification/nin/validation/${encodeURIComponent(ticketId)}`
      : ticketId && service === 'NIN_PERSONALIZATION'
        ? `/verification/nin/personalization/${encodeURIComponent(ticketId)}`
        : `/identity/requests/${encodeURIComponent(tx.reference)}`;
  const completion = (hasAttachment || typeof pii.admin_note === 'string' || hasResult || tx.provider === 'manual') ? {
    note: typeof pii.admin_note === 'string' ? pii.admin_note : null,
    service: service || null,
    ...(hasResult ? {
      // Include the provider's structured result in the completion event.
      // PDF bytes/URLs stay behind the authenticated result endpoint so a
      // large slip does not inflate the transactional webhook outbox.
      result: (providerResult ? stripEmbeddedSlipArtifacts(providerResult) : null) as Prisma.InputJsonValue,
      ...(isPersonalization ? {
        message: personalization?.message ?? (tx.status === TransactionStatus.SUCCESS ? 'Personalization completed.' : 'Personalization failed.'),
        ...(personalization?.nin ? { nin: personalization.nin } : {}),
        ...(personalization?.tracking_id ? { tracking_id: personalization.tracking_id } : {})
      } : { document_available: Boolean(resultArtifact.pdfBase64 || resultArtifact.pdfUrl) })
    } : {}),
    // VerifyPlatform can include a completed personalization slip. Partners
    // receive its status/message and structured response, never the PDF/file.
    attachment: hasAttachment && !isPersonalization ? {
      available: true,
      file_name: typeof pii.delivered_file_name === 'string' ? pii.delivered_file_name : 'document',
      mime_type: typeof pii.delivered_file_mime === 'string' ? pii.delivered_file_mime : 'application/octet-stream'
    } : null,
    // The partner calls GET /identity/requests/:reference with its existing
    // API key to fetch the optional document/result, never a public URL.
    result_endpoint: resultEndpoint
  } : null;
  return {
    id: eventId,
    event: 'transaction.updated',
    created_at: new Date().toISOString(),
    data: {
      reference: tx.reference,
      // Stable value from the partner's original order lets the receiver map
      // callbacks to its own row even when it does not index our MDL/provider IDs.
      ...(typeof metadata?.client_reference === 'string' ? { client_reference: metadata.client_reference } : {}),
      // Allows a consuming app to settle the matching pending provider ticket.
      ...(ticketId ? { ticket_id: ticketId } : {}),
      ...(personalization?.nin ? { nin: personalization.nin } : {}),
      ...(personalization?.tracking_id ? { tracking_id: personalization.tracking_id } : {}),
      ...(service ? { service } : {}),
      status: tx.status.toLowerCase(),
      type: tx.type.toLowerCase(),
      amount: koboToNaira(tx.amountKobo),
      balance_after: koboToNaira(tx.balanceAfterKobo),
      completion
      ,...(tx.status === TransactionStatus.FAILED || tx.status === TransactionStatus.REVERSED ? {
        failure: {
          message: personalization?.message ?? (typeof metadata?.failure_reason === 'string' ? metadata.failure_reason : 'The request could not be completed.'),
          result: (providerResult ? stripEmbeddedSlipArtifacts(providerResult) : null) as Prisma.InputJsonValue,
          result_endpoint: resultEndpoint
        }
      } : {})
    }
  };
}

/** Writes a terminal transaction event into the transactional outbox. */
export async function enqueuePartnerTransactionWebhook(tx: PartnerTransaction, client?: Prisma.TransactionClient) {
  if (tx.status === TransactionStatus.PENDING || tx.status === TransactionStatus.PROCESSING) return;
  const eventKey = `${tx.id}:${tx.status}`;
  const eventId = randomUUID();
  const save = async (dbtx: Prisma.TransactionClient) => {
    await enqueuePartnerWebhookEvent(tx.partnerId, 'transaction.updated', eventKey, payloadFor(tx, eventId), eventId, dbtx);
    const current = await dbtx.partnerTransaction.findUniqueOrThrow({ where: { id: tx.id } });
    await dbtx.partnerTransaction.update({ where: { id: tx.id }, data: {
      metadata: { ...((current.metadata as Record<string, unknown> | null) ?? {}), delivery_state: 'queued', delivery_queued_at: new Date().toISOString() }
    } });
  };
  if (!client) await prisma.$transaction(save);
  else await save(client);
}

/** Queues an admin-authored progress message separately from terminal status
 * events, so an in-progress request can notify its partner without changing
 * the financial transaction's PENDING/SUCCESS state. */
export async function enqueuePartnerRequestUpdateWebhook(params: {
  partnerId: string;
  reference: string;
  updateId: string;
  message: string;
  status: TransactionStatus;
}) {
  const eventId = randomUUID();
  await enqueuePartnerWebhookEvent(params.partnerId, 'request.updated', `request-update:${params.updateId}`, {
    id: eventId,
    event: 'request.updated',
    created_at: new Date().toISOString(),
    data: {
      reference: params.reference,
      status: params.status.toLowerCase(),
      update_id: params.updateId,
      message: params.message
    }
  }, eventId);
}

/**
 * Admin recovery path for a completed/reversed request whose partner did not
 * receive the first notification. Requeue the failed outbox record when it
 * is supplied: preserving its event ID lets the partner safely deduplicate a
 * response that was received but whose acknowledgement was lost in transit.
 * A new event is only created when there is no recorded delivery (for
 * example, a webhook was configured after the request was completed).
 */
export async function resendPartnerTransactionWebhook(tx: PartnerTransaction, failedDeliveryId?: string) {
  if (tx.status === TransactionStatus.PENDING || tx.status === TransactionStatus.PROCESSING) {
    throw new ApiError(422, 'Only a resolved transaction can be resent', 'TRANSACTION_STILL_PENDING');
  }
  if (failedDeliveryId) {
    const delivery = await prisma.partnerWebhookDelivery.findFirst({
      where: { id: failedDeliveryId, partnerId: tx.partnerId, event: 'transaction.updated', status: PartnerWebhookDeliveryStatus.FAILED },
      select: { id: true, payload: true }
    });
    const reference = (delivery?.payload as { data?: { reference?: unknown } } | null)?.data?.reference;
    if (!delivery || reference !== tx.reference) {
      throw new ApiError(422, 'Webhook delivery is not a failed update for this request', 'INVALID_WEBHOOK_DELIVERY');
    }
    await prisma.partnerWebhookDelivery.update({
      where: { id: delivery.id },
      data: { status: PartnerWebhookDeliveryStatus.PENDING, attemptCount: 0, nextAttemptAt: new Date(), lockedAt: null, lastError: null, lastResponseStatus: null, payload: payloadFor(tx, (delivery.payload as { id?: string }).id ?? randomUUID()) }
    });
    await deliverOne(delivery.id);
    return prisma.partnerWebhookDelivery.findUnique({ where: { id: delivery.id } });
  }
  const eventId = randomUUID();
  await enqueuePartnerWebhookEvent(tx.partnerId, 'transaction.updated', `manual-resend:${tx.id}:${eventId}`, payloadFor(tx, eventId), eventId);
  const queued = await prisma.partnerWebhookDelivery.findUnique({ where: { eventId }, select: { id: true } });
  if (!queued) return null;
  await deliverOne(queued.id);
  return prisma.partnerWebhookDelivery.findUnique({ where: { eventId } });
}

async function enqueuePartnerWebhookEvent(partnerId: string, event: string, eventKey: string, payload: object, eventId = randomUUID(), dbtx: Prisma.TransactionClient = prisma) {
  const partner = await dbtx.partner.findUnique({ where: { id: partnerId }, select: { webhookUrl: true, webhookSecretEncrypted: true } });
  const secret = secretFromSealed(partner?.webhookSecretEncrypted);
  if (!partner?.webhookUrl || !secret) return;
  try {
    await dbtx.partnerWebhookDelivery.create({ data: {
      partnerId, eventId, eventKey, event,
      payload, signingSecret: sealPII({ secret }), nextAttemptAt: new Date()
    }});
  } catch (error: any) {
    // The unique event key makes the queue idempotent. A replay must not
    // produce a second partner notification.
    if (error?.code !== 'P2002') throw error;
  }
}

export async function queuePartnerWebhookTest(partnerId: string) {
  const eventId = randomUUID();
  await enqueuePartnerWebhookEvent(partnerId, 'webhook.test', `test:${eventId}`, {
    id: eventId, event: 'webhook.test', created_at: new Date().toISOString(), data: { message: 'Major Data Link webhook configuration test' }
  }, eventId);
  await deliverDuePartnerWebhooks(1);
  return prisma.partnerWebhookDelivery.findUnique({ where: { eventId } });
}

/** Recover terminal async-verification updates which either failed before
 * the receiver was fixed or completed before a webhook was configured. */
export async function retryFailedPartnerTransactionWebhooks(partnerId: string) {
  const partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: { webhookUrl: true, webhookSecretEncrypted: true } });
  const secret = secretFromSealed(partner?.webhookSecretEncrypted);
  if (!partner?.webhookUrl || !secret) throw new ApiError(422, 'Configure your webhook URL and secret before retrying deliveries.', 'WEBHOOK_NOT_CONFIGURED');

  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const transactions = await prisma.partnerTransaction.findMany({
    where: { partnerId, type: TransactionType.IDENTITY_SERVICE_REQUEST, status: { not: TransactionStatus.PENDING }, providerRef: { not: null }, createdAt: { gte: cutoff } },
    orderBy: { createdAt: 'asc' }, take: 500
  });
  let requeued = 0;
  for (const transaction of transactions) {
    const eventKey = `${transaction.id}:${transaction.status}`;
    const existing = await prisma.partnerWebhookDelivery.findFirst({ where: { partnerId, eventKey } });
    if (!existing) {
      await enqueuePartnerWebhookEvent(partnerId, 'transaction.updated', eventKey, payloadFor(transaction, randomUUID()));
      requeued += 1;
      continue;
    }
    const oldData = (existing.payload as { data?: { ticket_id?: unknown; nin?: unknown; tracking_id?: unknown } }).data;
    const missingTicket = typeof oldData?.ticket_id !== 'string' || !oldData.ticket_id;
    const metadata = transaction.metadata as Record<string, unknown> | null;
    const pii = openPII<Record<string, unknown>>(metadata?.pii) ?? {};
    const details = metadata?.service === 'NIN_PERSONALIZATION' ? personalizationDetails(pii) : undefined;
    const missingPersonalizationDetails = Boolean((details?.nin && !oldData?.nin) || (details?.tracking_id && !oldData?.tracking_id));
    if (existing.status === PartnerWebhookDeliveryStatus.PROCESSING || (existing.status !== PartnerWebhookDeliveryStatus.FAILED && !missingTicket && !missingPersonalizationDetails)) continue;
    const reset = await prisma.partnerWebhookDelivery.updateMany({
      where: { id: existing.id, status: existing.status },
      data: { status: PartnerWebhookDeliveryStatus.PENDING, attemptCount: 0, nextAttemptAt: new Date(), lockedAt: null, deliveredAt: null, lastAttemptAt: null, lastResponseStatus: null, lastError: null, payload: payloadFor(transaction, existing.eventId), signingSecret: sealPII({ secret }) }
    });
    requeued += reset.count;
  }
  if (requeued) await deliverDuePartnerWebhooks(Math.min(requeued, 25));
  return { requeued };
}

/** Repairs a crash between committing a terminal transaction and writing its webhook outbox event. */
export async function queueMissingPartnerTransactionWebhooks(limit = 100) {
  const rows = await prisma.partnerTransaction.findMany({
    where: { status: { in: [TransactionStatus.SUCCESS, TransactionStatus.FAILED, TransactionStatus.REVERSED] }, partner: { webhookUrl: { not: null } } },
    orderBy: { updatedAt: 'asc' }, take: limit
  });
  let queued = 0;
  for (const transaction of rows) {
    const eventKey = `${transaction.id}:${transaction.status}`;
    const existing = await prisma.partnerWebhookDelivery.findUnique({ where: { partnerId_eventKey: { partnerId: transaction.partnerId, eventKey } }, select: { id: true } });
    if (existing) continue;
    await enqueuePartnerTransactionWebhook(transaction);
    queued += 1;
  }
  return queued;
}

/** Partner-initiated retry for a failed event, scoped to the authenticated partner. */
export async function retryPartnerWebhookDelivery(partnerId: string, eventId: string) {
  const delivery = await prisma.partnerWebhookDelivery.findFirst({
    where: { partnerId, eventId },
    select: { id: true, status: true }
  });
  if (!delivery) throw new ApiError(404, 'Webhook delivery not found', 'WEBHOOK_DELIVERY_NOT_FOUND');
  if (delivery.status !== PartnerWebhookDeliveryStatus.FAILED) {
    throw new ApiError(409, 'Only failed webhook deliveries can be retried', 'WEBHOOK_DELIVERY_NOT_FAILED');
  }
  const reset = await prisma.partnerWebhookDelivery.updateMany({
    where: { id: delivery.id, partnerId, status: PartnerWebhookDeliveryStatus.FAILED },
    data: { status: PartnerWebhookDeliveryStatus.PENDING, attemptCount: 0, nextAttemptAt: new Date(), lockedAt: null, lastError: null, lastResponseStatus: null }
  });
  if (reset.count) await deliverDuePartnerWebhooks(1);
  return prisma.partnerWebhookDelivery.findUniqueOrThrow({ where: { id: delivery.id } });
}

function retryAt(attempt: number) {
  // 1, 2, 4, 8, 16, 32 minutes, then cap at one hour.
  return new Date(Date.now() + Math.min(60, 2 ** Math.max(0, attempt - 1)) * 60_000);
}

async function deliverOne(id: string) {
  const now = new Date();
  const claimed = await prisma.partnerWebhookDelivery.updateMany({ where: { id, status: PartnerWebhookDeliveryStatus.PENDING, nextAttemptAt: { lte: now } }, data: { status: PartnerWebhookDeliveryStatus.PROCESSING, lockedAt: now } });
  if (!claimed.count) return;
  const delivery = await prisma.partnerWebhookDelivery.findUniqueOrThrow({ where: { id }, include: { partner: { select: { webhookUrl: true, webhookSecretEncrypted: true } } } });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  // Strip verification-provider brands from old queued payloads as well as
  // new events. The stored transaction still retains the internal provider.
  const payload = compactWebhookPayload(delivery.payload);
  // Persist the compact version too, so pending retries and the outbox don't
  // keep repeatedly storing/sending a large provider response.
  await prisma.partnerWebhookDelivery.update({ where: { id }, data: { payload } });
  const rawBody = JSON.stringify(payload);
  let responseStatus: number | null = null;
  let errorMessage: string | null = null;
  try {
    if (!delivery.partner.webhookUrl) throw new Error('Partner webhook URL is no longer configured');
    const endpoint = await assertSafeWebhookUrl(delivery.partner.webhookUrl);
    // Use the currently configured secret at send time. A queued event can
    // outlive API-key or webhook-secret rotation; signing it with the old
    // enqueue-time snapshot makes the receiver reject every retry forever.
    const secret = secretFromSealed(delivery.partner.webhookSecretEncrypted);
    if (!secret) throw new Error('Webhook signing secret is unavailable');
    const signature = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
    // Do not follow redirects: a public endpoint could otherwise redirect the
    // server into an internal/private network after our URL validation.
    const response = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: {
      'Content-Type': 'application/json', 'User-Agent': 'MajorDataLink-Webhooks/1.0',
      'X-MDL-Event': delivery.event, 'X-MDL-Event-ID': delivery.eventId,
      'X-MDL-Timestamp': timestamp, 'X-MDL-Signature': `sha256=${signature}`
    }, body: rawBody });
    responseStatus = response.status;
    if (response.status >= 200 && response.status < 300) {
      await prisma.partnerWebhookDelivery.update({ where: { id }, data: { status: PartnerWebhookDeliveryStatus.DELIVERED, deliveredAt: new Date(), lastAttemptAt: new Date(), lastResponseStatus: responseStatus, lockedAt: null, lastError: null } });
      return;
    }
    errorMessage = `Endpoint returned HTTP ${response.status}`;
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : 'Webhook request failed';
  }
  const attemptCount = delivery.attemptCount + 1;
  await prisma.partnerWebhookDelivery.update({ where: { id }, data: {
    status: attemptCount >= MAX_ATTEMPTS ? PartnerWebhookDeliveryStatus.FAILED : PartnerWebhookDeliveryStatus.PENDING,
    attemptCount, nextAttemptAt: retryAt(attemptCount), lockedAt: null, lastAttemptAt: new Date(),
    lastResponseStatus: responseStatus, lastError: errorMessage?.slice(0, 500) ?? 'Webhook delivery failed'
  }});
}

/** Processes due work; safe to run on every application instance. */
export async function deliverDuePartnerWebhooks(limit = 25) {
  await queueMissingPartnerTransactionWebhooks(limit).catch((error) => console.error('[partner-webhooks] missing event recovery failed', error));
  // Recover a delivery abandoned by an instance restart after two minutes.
  await prisma.partnerWebhookDelivery.updateMany({ where: { status: PartnerWebhookDeliveryStatus.PROCESSING, lockedAt: { lt: new Date(Date.now() - 120_000) } }, data: { status: PartnerWebhookDeliveryStatus.PENDING, lockedAt: null, nextAttemptAt: new Date() } });
  const due = await prisma.partnerWebhookDelivery.findMany({ where: { status: PartnerWebhookDeliveryStatus.PENDING, nextAttemptAt: { lte: new Date() } }, orderBy: { nextAttemptAt: 'asc' }, take: limit, select: { id: true } });
  await Promise.allSettled(due.map((delivery) => deliverOne(delivery.id)));
}

export function startPartnerWebhookWorker() {
  void deliverDuePartnerWebhooks().catch((error) => console.error('[partner-webhooks] initial worker run failed', error));
  const timer = setInterval(() => void deliverDuePartnerWebhooks().catch((error) => console.error('[partner-webhooks] worker run failed', error)), 30_000);
  timer.unref();
  return () => clearInterval(timer);
}
