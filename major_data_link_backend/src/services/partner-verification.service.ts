import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { koboToNaira, nairaToKobo } from '../lib/money.js';
import { env } from '../config/env.js';
import { mergeSealedPII, openPII, sealPII } from '../lib/pii.js';
import {
  compactVerificationSlipPii,
  compactVerificationUserData,
  findVerificationSlipArtifact,
  isVerificationSlipExpired,
  VERIFICATION_SLIP_RETENTION_MS
} from '../lib/verification-slip.js';
import { getVerificationPrice, type IpeClearanceType, type VerificationServiceKey, type VerificationProvider } from './verification.service.js';
import { techhubService, type TechhubBvnTier, type TechhubSlipResult, type TechhubSlipTier } from './techhub.service.js';
import { franceverifiedSlipAdapter } from './franceverified-slip-adapter.service.js';
import { abjikTechService, abjikTicketService } from './abjiktech.service.js';
import { hubbuIsConfigured, hubbuService } from './hubbu.service.js';
import { monnifyVerificationService } from './monnify-verification.service.js';
import { verifyPlatformService } from './verifyplatform.service.js';
import { hkVerifyService } from './hkverify.service.js';
import { adaptUnsupportedSlip } from './verification-slip-adapter.service.js';
import { getVerificationFallbackOrder } from './provider-settings.service.js';
import { submitNinValidationFV, checkNinValidationFV } from './franceverified-nin-validation-adapter.service.js';
import { checkIpeClearanceFV, submitIpeClearanceFV } from './franceverified-ipe-adapter.service.js';
import { completePartnerPurchase, debitPartnerWallet, reversePartnerPurchase } from './partner-wallet.service.js';
import { flagPartnerPendingReconciliation } from './partner-reconciliation.service.js';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/error.js';
import { isProviderEnabled } from './provider-settings.service.js';
import { createPartnerRequestUpdate } from './partner-request-update.service.js';
import { verificationFailureReason } from '../lib/verification-failure-reason.js';

type PartnerSlipResult = {
  status: boolean | 'pending'; message: string; reference: string; balanceAfter: number;
  processing?: boolean;
  userData?: Record<string, unknown>; pdfBase64?: string; pdfUrl?: string;
};

export type PartnerAsyncSubmitResult = { reference: string; ticketId: string; balanceAfter: number; status: 'pending' };
export type PartnerAsyncStatusResult = { reference: string; ticketId: string; status: 'pending' | 'success' | 'failed'; response: Record<string, unknown> | null };

function canTryNextVerificationProvider(result: { ok?: boolean; pending?: boolean; stopFallback?: boolean; message?: string }, fallbackOnPending = false) {
  // Any definitive rejection/error response may proceed to the next provider.
  // Pending results proceed only for configured read-only lookups, where the
  // caller explicitly accepts checking another source while this one resolves.
  return result.ok !== true && result.stopFallback !== true && (fallbackOnPending || result.pending !== true);
}

const FRANCEVERIFIED_STATUS_POLL_INTERVAL_MS = 5 * 60_000;
const TECHHUB_STATUS_POLL_INTERVAL_MS = 60_000;
const franceVerifiedChecksInFlight = new Set<string>();
const VERIFICATION_REPLAY_GRACE_MS = 120_000;
const STALE_VERIFICATION_LOOKUP_MS = 5 * 60_000;

/**
 * The default order partner lookups try providers, moving on after a failure:
 * VerifyPlatform, Techhub, AbjikTech, then Hubbu. BVN slips use VerifyPlatform,
 * FranceVerified, Techhub, AbjikTech, then Hubbu. The version a partner sends
 * (v1-v4) only selects the PRICE; it no longer changes who is asked first. If an
 * admin points a managed service at a different provider, that one goes first and
 * the rest follow in this order (the executor drops the primary and any provider
 * that is not configured). Change the order here and every partner lookup follows.
 */
export const PARTNER_LOOKUP_ORDER = ['hkverify', 'verifyplatform', 'abjiktech', 'techhub'] as const;
export const PARTNER_BVN_LOOKUP_ORDER = ['hkverify', 'verifyplatform', 'abjiktech', 'techhub'] as const;

function providerProgressMessage(response: Record<string, unknown> | null) {
  if (!response) return null;
  const layers = [response, response.data, response.result, response.response]
    .filter((value): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value)));
  for (const key of ['message', 'note', 'description', 'status_message', 'response_description', 'update']) {
    const value = layers.map((layer) => layer[key]).find((candidate) => typeof candidate === 'string' && candidate.trim().length >= 2);
    if (typeof value === 'string' && value.trim().length >= 2) return value.trim().slice(0, 1_000);
  }
  const status = layers.map((layer) => layer.status ?? layer.state ?? layer.outcome)
    .find((candidate) => typeof candidate === 'string' && candidate.trim());
  return typeof status === 'string' && status.trim() ? `Provider status: ${status.trim()}` : null;
}

async function callPartnerSlipProvider(service: string, provider: VerificationProvider, reference: string, call: () => Promise<TechhubSlipResult>): Promise<TechhubSlipResult> {
  const startedAt = Date.now();
  try {
    let result = await call();
    if (result.ok) result = await adaptUnsupportedSlip(service, provider, result);
    if (result.ok && !result.pdfBase64 && !result.pdfUrl) {
      // Provider success is authoritative. Missing document bytes must not
      // trigger fallback to another paid provider or reverse the wallet debit.
      console.warn('[partner-verification] confirmed lookup has no downloadable slip artifact', JSON.stringify({ service, provider, reference }));
    }
    const outcome = typeof result === 'object' && result !== null && 'ok' in result
      ? ((result as { ok?: unknown }).ok === true
          ? (result.pdfBase64 || result.pdfUrl ? 'success' : 'success_missing_slip')
          : 'failed')
      : 'completed';
    console.info('[partner-verification] provider timing', JSON.stringify({ service, provider, reference, duration_ms: Date.now() - startedAt, outcome }));
    return result;
  } catch (error) {
    console.warn('[partner-verification] provider timing', JSON.stringify({ service, provider, reference, duration_ms: Date.now() - startedAt, outcome: 'error' }));
    const message = error instanceof Error ? error.message : 'The provider could not complete the lookup.';
    // Slip lookups are read-only. Treat upstream errors as a failed attempt
    // and continue to the next configured provider instead of stranding the
    // partner request at the first provider.
    return { ok: false, pending: false, message, raw: { error: message } };
  }
}

function slipProviderCost(provider: VerificationProvider, configuredCost: bigint | null | undefined) {
  return provider === 'monnify' ? nairaToKobo(env.MONNIFY_NIN_VERIFICATION_COST_NAIRA) : configuredCost ?? undefined;
}

async function leavePartnerSlipForReconciliation(transactionId: string, provider: VerificationProvider, message: string, providerRef?: string, confirmedSuccess = false) {
  const transaction = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transactionId } });
  if (transaction.status !== TransactionStatus.PENDING) return;
  const claim = await prisma.partnerTransaction.updateMany({ where: { id: transactionId, status: TransactionStatus.PENDING }, data: { provider, metadata: {
    ...((transaction.metadata as Record<string, unknown> | null) ?? {}), slip_processing: 'unknown',
    provider_outcome: confirmedSuccess ? 'success_missing_document' : 'unknown',
    ...(providerRef ? { provider_reference: providerRef } : {})
  } as Prisma.InputJsonValue } });
  if (!claim.count) return;
  await flagPartnerPendingReconciliation({ transactionId, provider, providerRef, providerMessage: message,
    userMessage: 'We could not confirm the provider result. Your request is being checked; please do not submit it again.' });
}

/**
 * Partner equivalent of the retail async verification workflow. Partner
 * transactions stay PENDING until Techhub confirms the ticket. The ticket is
 * owned by the partner that created it, so one partner can never poll another
 * partner's NIN/BVN result.
 */
async function submitPartnerAsync(params: {
  partnerId: string; service: VerificationServiceKey; description: string;
  operational: Record<string, unknown>; pii: Record<string, unknown>; idempotencyKey: string;
  forceManual?: boolean;
  partnerIpeType?: IpeClearanceType;
  callByProvider: Partial<Record<VerificationProvider, () => ReturnType<typeof techhubService.submitNinValidation>>>;
}): Promise<PartnerAsyncSubmitResult> {
  const price = await getVerificationPrice(params.service, { forPartner: true, ...(params.partnerIpeType ? { ipeType: params.partnerIpeType } : {}) });
  if (params.forceManual || price.provider === 'manual') {
    const debit = await debitPartnerWallet({
      partnerId: params.partnerId, amount: price.unitPrice, type: TransactionType.IDENTITY_SERVICE_REQUEST,
      description: params.description, idempotencyKey: params.idempotencyKey,
      metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, manual_processing: true, pii: sealPII(params.pii) } as Prisma.InputJsonValue
    });
    const existing = debit.transaction.providerRef;
    if (existing) return { reference: debit.transaction.reference, ticketId: existing, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
    const ticketId = `MANUAL-${debit.transaction.reference}`;
    await prisma.partnerTransaction.update({ where: { id: debit.transaction.id }, data: { provider: 'manual', providerRef: ticketId,
      metadata: { service: params.service, ...params.operational, unit_price: koboToNaira(debit.transaction.amountKobo), ticket_id: ticketId, manual_processing: true, pii: sealPII(params.pii) } as Prisma.InputJsonValue } });
    return { reference: debit.transaction.reference, ticketId, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
  }
  if (!await isProviderEnabled(price.provider)) throw new ApiError(503, 'This verification provider is currently disabled.', 'PROVIDER_DISABLED');
  const call = params.callByProvider[price.provider];
  if (!call) throw new ApiError(500, `${price.label} has no implementation for provider "${price.provider}"`, 'PROVIDER_NOT_IMPLEMENTED');
  const debit = await debitPartnerWallet({
    partnerId: params.partnerId, amount: price.unitPrice, type: TransactionType.IDENTITY_SERVICE_REQUEST,
    description: params.description, idempotencyKey: params.idempotencyKey,
    // Captured up front (same reasoning as the identical note in
    // verification.service.ts's submitAsyncService) - reused at check-time
    // below rather than re-derived, since pricing could change in between.
    costKobo: price.providerCostKobo,
    metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, pii: sealPII(params.pii) } as Prisma.InputJsonValue
  });
  if (debit.reused) {
    const ticketId = debit.transaction.providerRef;
    if (ticketId && (debit.transaction.provider === 'manual' || (debit.transaction.metadata as Record<string, unknown> | null)?.provider_outcome !== 'unconfirmed')) return { reference: debit.transaction.reference, ticketId, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
    // A previously rejected request has already been refunded. Never call the
    // upstream again with this same idempotency key; require a new order key.
    if (debit.transaction.status !== TransactionStatus.PENDING) {
      throw new ApiError(409, 'This idempotency key was already processed. Use a new Idempotency-Key for another request.', 'IDEMPOTENCY_KEY_REUSED');
    }
  }
  let result: Awaited<ReturnType<NonNullable<typeof call>>>;
  const alreadySubmitted = debit.reused && debit.transaction.status === TransactionStatus.PENDING;
  if (alreadySubmitted) {
    const latest = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
    const previous = (latest.metadata as Record<string, unknown> | null) ?? {};
    if (previous.provider_outcome === 'unconfirmed') {
      return { reference: debit.transaction.reference, ticketId: latest.providerRef ?? `RECONCILE-${debit.transaction.reference}`, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
    }
    await flagPartnerPendingReconciliation({ transactionId: latest.id, provider: price.provider, providerRef: `RECONCILE-${debit.transaction.reference}`, providerMessage: 'Previous submission outcome is unknown; request was not resubmitted.' });
    await prisma.partnerTransaction.update({ where: { id: latest.id }, data: { metadata: { ...previous, provider_outcome: 'unconfirmed' } as Prisma.InputJsonValue } });
    return { reference: debit.transaction.reference, ticketId: `RECONCILE-${debit.transaction.reference}`, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
  }
  try {
    result = await call();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Provider response could not be confirmed';
    const latest = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
    await flagPartnerPendingReconciliation({ transactionId: latest.id, provider: price.provider, providerRef: `RECONCILE-${debit.transaction.reference}`, providerMessage: message, userMessage: `${params.description} is awaiting provider confirmation. It will not be submitted again.` });
    await prisma.partnerTransaction.update({ where: { id: latest.id }, data: { metadata: {
      ...((latest.metadata as Record<string, unknown> | null) ?? {}), provider_outcome: 'unconfirmed', provider_error: message
    } as Prisma.InputJsonValue } });
    return { reference: debit.transaction.reference, ticketId: debit.transaction.providerRef ?? `RECONCILE-${debit.transaction.reference}`, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
  }
  if (result.ok && !result.ticketId) {
    const latest = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
    const message = 'Provider accepted the request but did not return a ticket ID';
    await flagPartnerPendingReconciliation({ transactionId: latest.id, provider: price.provider, providerRef: `RECONCILE-${debit.transaction.reference}`, providerMessage: message, rawStatus: result.raw, userMessage: `${params.description} is awaiting provider confirmation. It will not be submitted again.` });
    await prisma.partnerTransaction.update({ where: { id: latest.id }, data: {
      metadata: { ...((latest.metadata as Record<string, unknown> | null) ?? {}), provider_outcome: 'unconfirmed', pii: mergeSealedPII((latest.metadata as Record<string, unknown> | null)?.pii, { submit_raw: result.raw }) } as Prisma.InputJsonValue } });
    return { reference: debit.transaction.reference, ticketId: `RECONCILE-${debit.transaction.reference}`, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
  }
  if (!result.ok || !result.ticketId) {
    if (result.pending) {
      const latest = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
      await flagPartnerPendingReconciliation({ transactionId: latest.id, provider: price.provider, providerRef: `RECONCILE-${debit.transaction.reference}`, providerMessage: result.message, rawStatus: result.raw, userMessage: `${params.description} is awaiting provider confirmation. It will not be submitted again.` });
      await prisma.partnerTransaction.update({ where: { id: latest.id }, data: {
        metadata: { ...((latest.metadata as Record<string, unknown> | null) ?? {}), provider_outcome: 'unconfirmed', pii: mergeSealedPII((latest.metadata as Record<string, unknown> | null)?.pii, { submit_raw: result.raw }) } as Prisma.InputJsonValue } });
      return { reference: debit.transaction.reference, ticketId: `RECONCILE-${debit.transaction.reference}`, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
    }
    await reversePartnerPurchase(debit.transaction.id, result.message);
    throw new ApiError(502, result.message || 'Verification provider could not accept this request', 'TECHHUB_SUBMIT_FAILED');
  }
  const current = debit.transaction.metadata as Record<string, unknown> | null;
  await prisma.partnerTransaction.update({ where: { id: debit.transaction.id }, data: {
    provider: price.provider, providerRef: result.ticketId,
    metadata: { service: params.service, ...params.operational, unit_price: koboToNaira(debit.transaction.amountKobo), ticket_id: result.ticketId,
      pii: mergeSealedPII(current?.pii, { ...params.pii, submit_raw: result.raw }) } as Prisma.InputJsonValue
  }});
  return { reference: debit.transaction.reference, ticketId: result.ticketId, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), status: 'pending' };
}

async function checkPartnerAsync(params: {
  partnerId: string; ticketId: string;
  force?: boolean;
  suppressProgressUpdate?: boolean;
  callByProvider: Partial<Record<VerificationProvider, (ticketId: string) => ReturnType<typeof techhubService.checkNinValidation>>>;
}): Promise<PartnerAsyncStatusResult> {
  // A ticket can have a later, audited recovery request after an erroneous
  // refund. Prefer its active pending ledger row, then return the newest
  // terminal row once no active recovery remains.
  const manualReference = params.ticketId.startsWith('MANUAL-') ? params.ticketId.slice('MANUAL-'.length) : undefined;
  const ticketMatch = { OR: [{ providerRef: params.ticketId }, ...(manualReference ? [{ reference: manualReference }] : [])] };
  const transaction = await prisma.partnerTransaction.findFirst({ where: { partnerId: params.partnerId, ...ticketMatch, status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] } }, orderBy: { createdAt: 'desc' } })
    ?? await prisma.partnerTransaction.findFirst({ where: { partnerId: params.partnerId, ...ticketMatch }, orderBy: { createdAt: 'desc' } });
  if (!transaction) throw new ApiError(404, 'Unknown ticket_id', 'TICKET_NOT_FOUND');
  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const stored = openPII<{ response?: Record<string, unknown> | null }>(metadata.pii);
  if (transaction.status !== TransactionStatus.PENDING && transaction.status !== TransactionStatus.PROCESSING) {
    return { reference: transaction.reference, ticketId: params.ticketId,
      status: transaction.status === TransactionStatus.SUCCESS ? 'success' : 'failed', response: stored?.response ?? null };
  }
  if (transaction.provider === 'manual' || transaction.provider === 'manual_dispatching') return { reference: transaction.reference, ticketId: params.ticketId, status: 'pending', response: null };
  const manualDispatch = metadata.manual_dispatch as Record<string, unknown> | undefined;
  const failureReview = metadata.manual_failure_review as Record<string, unknown> | undefined;
  if (manualDispatch?.status === 'submitted') {
    if (failureReview?.status === 'awaiting_admin' && !(transaction.provider === 'hkverify' && params.force)) return { reference: transaction.reference, ticketId: params.ticketId, status: 'pending', response: null };
    const lastChecked = Date.parse(String(metadata.provider_status_checked_at ?? ''));
    if (!params.force && Number.isFinite(lastChecked) && Date.now() - lastChecked < 20 * 60_000) return { reference: transaction.reference, ticketId: params.ticketId, status: 'pending', response: null };
  }
  if (metadata.provider_outcome === 'unconfirmed') return { reference: transaction.reference, ticketId: params.ticketId, status: 'pending', response: null };
  const call = params.callByProvider[transaction.provider as VerificationProvider];
  if (!call) throw new ApiError(500, `No status-check implementation for provider "${transaction.provider}"`, 'PROVIDER_NOT_IMPLEMENTED');
  const isFranceVerified = transaction.provider === 'franceverified';
  if (isFranceVerified) {
    const lastCheckedAt = Date.parse(String(metadata.provider_status_checked_at ?? ''));
    if (franceVerifiedChecksInFlight.has(transaction.id) ||
        (Number.isFinite(lastCheckedAt) && Date.now() - lastCheckedAt < FRANCEVERIFIED_STATUS_POLL_INTERVAL_MS)) {
      return { reference: transaction.reference, ticketId: params.ticketId, status: 'pending', response: null };
    }
    // Claim the ticket before awaiting I/O, so a user poll and the background
    // reconciler cannot issue the same FranceVerified check concurrently.
    franceVerifiedChecksInFlight.add(transaction.id);
  }

  try {
    const checkedAt = new Date().toISOString();
    const checkedMetadata: Record<string, unknown> = { ...metadata, provider_status_checked_at: checkedAt };
    // Persist before the provider call. This is the durable backoff timestamp
    // used by the worker, including when the provider returns an error envelope.
    await prisma.partnerTransaction.update({
      where: { id: transaction.id },
      data: { metadata: checkedMetadata as Prisma.InputJsonValue }
    });

    const providerTicketId = transaction.providerRef && transaction.provider !== 'manual' ? transaction.providerRef : params.ticketId;
    const result = await call(providerTicketId);
    if (transaction.provider === 'hkverify' && params.force && result.status !== 'failed' && failureReview?.status === 'awaiting_admin') {
      delete checkedMetadata.manual_failure_review;
      await prisma.partnerTransaction.update({ where: { id: transaction.id }, data: { metadata: checkedMetadata as Prisma.InputJsonValue } });
    }
    if (result.status === 'pending') {
      const providerMessage = providerProgressMessage(result.response ?? (result.raw && typeof result.raw === 'object' && !Array.isArray(result.raw) ? result.raw as Record<string, unknown> : null));
      if (!params.suppressProgressUpdate && providerMessage && metadata.provider_partner_update !== providerMessage) {
        try {
          await createPartnerRequestUpdate({ transactionId: transaction.id, message: providerMessage });
          await prisma.partnerTransaction.update({
            where: { id: transaction.id },
            data: { metadata: { ...checkedMetadata, provider_partner_update: providerMessage } as Prisma.InputJsonValue }
          });
        } catch (error) {
          console.error('[partner-verification] could not forward provider progress update to partner', transaction.reference, error);
        }
      }
      return { reference: transaction.reference, ticketId: result.ticketId, status: 'pending', response: null };
    }
    const nextMetadata = { ...checkedMetadata, pii: mergeSealedPII(metadata.pii, { response: result.response, check_raw: result.raw }) } as Prisma.InputJsonValue;
    if (result.status === 'success') {
      // transaction.costKobo was captured at submit time in submitPartnerAsync()
      // above (Techhub's actual cost, not the partner's unit_price) - reuse it
      // rather than re-deriving.
      await completePartnerPurchase(transaction.id, transaction.provider ?? 'techhub', transaction.providerRef ?? undefined, transaction.costKobo ?? undefined,
        undefined, { pii: mergeSealedPII(metadata.pii, { response: result.response, check_raw: result.raw }), service: metadata.service, result: result.response, provider_raw_response: result.raw }, true);
      return { reference: transaction.reference, ticketId: result.ticketId, status: 'success', response: result.response };
    }
    if (manualDispatch?.status === 'submitted' && transaction.provider === 'hkverify' && metadata.service === 'IPE_CLEARANCE') {
      const detectedAt = new Date().toISOString();
      await prisma.partnerTransaction.update({ where: { id: transaction.id }, data: { metadata: {
        ...checkedMetadata, manual_failure_review: { status: 'awaiting_admin', detected_at: detectedAt },
        pii: mergeSealedPII(metadata.pii, { response: result.response, check_raw: result.raw })
      } as Prisma.InputJsonValue } });
      return { reference: transaction.reference, ticketId: result.ticketId, status: 'pending', response: null };
    }
    if (manualDispatch?.status === 'submitted' && metadata.service === 'NIN_PERSONALIZATION') {
      const detectedAt = new Date().toISOString();
      const failedMetadata = {
        ...checkedMetadata,
        manual_failure_review: { status: 'resolved_no_refund', detected_at: detectedAt, resolution: 'automatic_non_refundable_service' },
        failure_reason: 'Personalization failed; this service is non-refundable.',
        pii: mergeSealedPII(metadata.pii, { response: result.response, check_raw: result.raw })
      } as Prisma.InputJsonValue;
      await prisma.partnerTransaction.update({ where: { id: transaction.id }, data: { status: TransactionStatus.FAILED, metadata: failedMetadata } });
      await createPartnerRequestUpdate({ transactionId: transaction.id, message: 'Personalization failed. This service is non-refundable; your request is closed.' });
      const failedTransaction = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
      void import('./partner-webhook.service.js').then(async ({ enqueuePartnerTransactionWebhook, deliverDuePartnerWebhooks }) => {
        await enqueuePartnerTransactionWebhook(failedTransaction);
        await deliverDuePartnerWebhooks(1);
      }).catch((error) => console.error('[partner-webhooks] personalization failure event could not be queued', transaction.id, error));
      return { reference: transaction.reference, ticketId: result.ticketId, status: 'failed', response: result.response };
    }
    await prisma.partnerTransaction.update({ where: { id: transaction.id }, data: { metadata: nextMetadata } });
    if (metadata.service === 'NIN_PERSONALIZATION' && !manualDispatch) {
      const failedMetadata = { ...checkedMetadata, pii: mergeSealedPII(metadata.pii, { response: result.response, check_raw: result.raw }), failure_reason: 'Personalization failed; this service is non-refundable.' } as Prisma.InputJsonValue;
      await prisma.partnerTransaction.update({ where: { id: transaction.id }, data: { status: TransactionStatus.FAILED, metadata: failedMetadata } });
      await createPartnerRequestUpdate({ transactionId: transaction.id, message: 'Personalization could not be completed. This service is non-refundable.' });
      const failedTransaction = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
      void import('./partner-webhook.service.js').then(async ({ enqueuePartnerTransactionWebhook, deliverDuePartnerWebhooks }) => {
        await enqueuePartnerTransactionWebhook(failedTransaction);
        await deliverDuePartnerWebhooks(1);
      }).catch((error) => console.error('[partner-webhooks] personalization failure event could not be queued', transaction.id, error));
      return { reference: transaction.reference, ticketId: result.ticketId, status: 'failed', response: result.response };
    }
    await reversePartnerPurchase(transaction.id, 'Verification provider reported a failed result');
    return { reference: transaction.reference, ticketId: result.ticketId, status: 'failed', response: result.response };
  } finally {
    if (isFranceVerified) franceVerifiedChecksInFlight.delete(transaction.id);
  }
}

function isMisclassifiedHkIpeFailure(transaction: {
  provider: string | null;
  status: TransactionStatus;
  metadata: unknown;
}) {
  const metadata = transaction.metadata && typeof transaction.metadata === 'object' && !Array.isArray(transaction.metadata)
    ? transaction.metadata as Record<string, unknown> : {};
  const review = metadata.manual_failure_review && typeof metadata.manual_failure_review === 'object'
    ? metadata.manual_failure_review as Record<string, unknown> : {};
  return transaction.provider === 'hkverify' && transaction.status === TransactionStatus.FAILED && metadata.service === 'IPE_CLEARANCE' &&
    (review.resolution === 'automatic_non_refundable_service' || metadata.failure_reason === 'Personalization failed; this service is non-refundable.');
}

async function recheckMisclassifiedHkIpe(partnerId: string, ticketId: string) {
  const transaction = await prisma.partnerTransaction.findFirst({
    where: { partnerId, provider: 'hkverify', providerRef: ticketId, status: TransactionStatus.FAILED },
    orderBy: { createdAt: 'desc' }
  });
  if (!transaction || !isMisclassifiedHkIpeFailure(transaction)) return false;

  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const previousFailureReason = typeof metadata.failure_reason === 'string' ? metadata.failure_reason : undefined;
  const checkedAt = new Date().toISOString();
  const correctedMetadata = { ...metadata };
  delete correctedMetadata.failure_reason;
  delete correctedMetadata.manual_failure_review;
  correctedMetadata.historical_status_correction = {
    reason: 'IPE request was previously labelled as a non-refundable personalization failure.',
    previous_failure_reason: previousFailureReason,
    reopened_at: checkedAt
  };
  const reopened = await prisma.partnerTransaction.updateMany({
    where: { id: transaction.id, status: TransactionStatus.FAILED },
    data: { status: TransactionStatus.PENDING, metadata: correctedMetadata as Prisma.InputJsonValue }
  });
  return reopened.count > 0;
}

async function checkIpeClearance(partnerId: string, ticketId: string, force = false) {
  const reopened = force ? await recheckMisclassifiedHkIpe(partnerId, ticketId) : false;
  const result = await checkPartnerAsync({ partnerId, ticketId, force, suppressProgressUpdate: reopened,
    callByProvider: { hkverify: (id) => hkVerifyService.checkIpe(id), techhub: (id) => techhubService.checkIpeClearance(id), abjiktech: (id) => abjikTicketService.checkIpeClearance(id), franceverified: (id) => checkIpeClearanceFV(id), verifyplatform: (id) => verifyPlatformService.checkIpe(id) } });

  if (reopened && result.status === 'pending') {
    const transaction = await prisma.partnerTransaction.findFirst({
      where: { partnerId, provider: 'hkverify', providerRef: ticketId }, orderBy: { createdAt: 'desc' }, select: { id: true, metadata: true }
    });
    const review = (transaction?.metadata as Record<string, unknown> | null)?.manual_failure_review as Record<string, unknown> | undefined;
    if (transaction) await createPartnerRequestUpdate({
      transactionId: transaction.id,
      message: review?.status === 'awaiting_admin'
        ? 'HK Verify reports that this IPE clearance request failed. It is under admin review; no refund decision has been made.'
        : 'HK Verify still reports this IPE clearance request as pending. It remains in progress; no new request was submitted and no additional charge was made.'
    });
  }
  return result;
}

/**
 * Server-side reconciliation for pending async requests. Without this, a
 * webhook could only be emitted after the partner happened to poll its own
 * ticket, which defeats the point of a notification system. The worker only
 * handles services whose upstream status endpoints are already implemented.
 */
export async function reconcilePendingPartnerVerificationTickets(limit = 5, force = false) {
  const now = Date.now();
  const transactions = await prisma.partnerTransaction.findMany({
    where: {
      status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] },
      provider: { in: ['hkverify', 'techhub', 'abjiktech', 'franceverified', 'verifyplatform'] },
      type: TransactionType.IDENTITY_SERVICE_REQUEST,
      providerRef: { not: null },
      NOT: [
        { metadata: { path: ['provider_outcome'], equals: 'unconfirmed' } },
        { provider: { not: 'hkverify' }, metadata: { path: ['manual_failure_review', 'status'], equals: 'awaiting_admin' } }
      ],
      OR: force ? [{ provider: { in: ['hkverify', 'techhub', 'abjiktech', 'franceverified', 'verifyplatform'] } }] : [
        { provider: 'franceverified', updatedAt: { lte: new Date(now - FRANCEVERIFIED_STATUS_POLL_INTERVAL_MS) }, NOT: { metadata: { path: ['manual_dispatch', 'status'], equals: 'submitted' } } },
        { provider: 'techhub', updatedAt: { lte: new Date(now - TECHHUB_STATUS_POLL_INTERVAL_MS) }, NOT: { metadata: { path: ['manual_dispatch', 'status'], equals: 'submitted' } } },
        { provider: 'abjiktech', updatedAt: { lte: new Date(now - TECHHUB_STATUS_POLL_INTERVAL_MS) }, NOT: { metadata: { path: ['manual_dispatch', 'status'], equals: 'submitted' } } },
        { provider: 'verifyplatform', updatedAt: { lte: new Date(now - TECHHUB_STATUS_POLL_INTERVAL_MS) }, NOT: { metadata: { path: ['manual_dispatch', 'status'], equals: 'submitted' } } },
        { provider: 'hkverify', updatedAt: { lte: new Date(now - 20 * 60_000) }, NOT: { metadata: { path: ['manual_dispatch', 'status'], equals: 'submitted' } } },
        { provider: { in: ['hkverify', 'techhub', 'abjiktech', 'franceverified', 'verifyplatform'] }, updatedAt: { lte: new Date(now - 20 * 60_000) }, metadata: { path: ['manual_dispatch', 'status'], equals: 'submitted' } }
      ]
    },
    orderBy: { updatedAt: 'asc' }, take: limit
  });
  await Promise.allSettled(transactions.map(async (transaction) => {
    const metadata = transaction.metadata as Record<string, unknown> | null;
    const service = metadata?.service;
    const ticketId = transaction.providerRef!;
    if (service === 'NIN_PERSONALIZATION') {
      await checkPartnerAsync({ partnerId: transaction.partnerId, ticketId, force, callByProvider: { techhub: (id: string) => techhubService.checkPersonalization(id), abjiktech: (id: string) => abjikTicketService.checkPersonalization(id), verifyplatform: (id: string) => verifyPlatformService.checkPersonalization(id) } });
    } else if (service === 'IPE_CLEARANCE') {
      const recheckHkReview = transaction.provider === 'hkverify' && (metadata?.manual_failure_review as Record<string, unknown> | undefined)?.status === 'awaiting_admin';
      await checkPartnerAsync({ partnerId: transaction.partnerId, ticketId, force: force || recheckHkReview, callByProvider: { hkverify: (id: string) => hkVerifyService.checkIpe(id), techhub: (id: string) => techhubService.checkIpeClearance(id), abjiktech: (id: string) => abjikTicketService.checkIpeClearance(id), franceverified: (id: string) => checkIpeClearanceFV(id), verifyplatform: (id: string) => verifyPlatformService.checkIpe(id) } });
    } else if (typeof service === 'string' && service.startsWith('NIN_VALIDATION_')) {
      await checkPartnerAsync({ partnerId: transaction.partnerId, ticketId, force, callByProvider: { techhub: (id: string) => techhubService.checkNinValidation(id), abjiktech: (id: string) => abjikTicketService.checkNinValidation(id), franceverified: (id: string) => checkNinValidationFV(id), verifyplatform: (id: string) => verifyPlatformService.checkNinValidation(id) } });
    } else if (service === 'BVN_RETRIEVAL') {
      await checkPartnerAsync({ partnerId: transaction.partnerId, ticketId, force, callByProvider: { techhub: (id: string) => techhubService.checkBvnRetrieval(id), abjiktech: (id: string) => abjikTicketService.checkBvnRetrieval(id), verifyplatform: (id: string) => verifyPlatformService.checkBvnRetrieval(id) } });
    } else if (service === 'NIN_DELINKING') {
      await checkPartnerAsync({ partnerId: transaction.partnerId, ticketId, force, callByProvider: { techhub: (id: string) => techhubService.checkDelinking(id) } });
    }
  }));
}

export async function purchasePartnerSlip(params: {
  partnerId: string; service: VerificationServiceKey; type: TransactionType;
  description: string; operational: Record<string, unknown>; pii: Record<string, unknown>;
  idempotencyKey: string;
  background?: boolean;
  providerOverride?: VerificationProvider;
  preferAbjiktech?: boolean;
  fallbackProvider?: Exclude<VerificationProvider, 'manual'>;
  fallbackProviders?: readonly Exclude<VerificationProvider, 'manual'>[];
  /** Phone lookups: an uncertain (pending) provider response also moves on to the next provider. */
  fallbackOnPending?: boolean;
  fallbackService?: VerificationServiceKey;
  // One call per provider this service could be routed to - same dispatch
  // shape as purchaseSlip() in verification.service.ts. Previously this
  // took a single hardcoded `call` (always techhubService.xxx), which meant
  // the Partner API silently ignored ServicePricing.provider entirely and
  // ALWAYS hit Techhub no matter what an admin selected on the "NIN/BVN
  // Provider" admin page - fixed.
  callByProvider: Partial<Record<VerificationProvider, () => ReturnType<typeof techhubService.ninByNin>>>;
}): Promise<PartnerSlipResult> {
  const price = await getVerificationPrice(params.service, { forPartner: true });
  const configuredProvider = price.provider;
  const configuredFallbackOrder = await getVerificationFallbackOrder(params.type === TransactionType.BVN_VERIFICATION ? 'bvn' : 'nin');
  const preferAbjiktech = params.preferAbjiktech === true && configuredProvider !== 'manual';
  const preferredProvider = preferAbjiktech ? (env.ABJIKTECH_API_KEY ? 'abjiktech' : 'techhub') : configuredProvider;
  let primaryProvider: VerificationProvider = configuredProvider === 'manual' ? 'manual' : configuredFallbackOrder[0] ?? params.providerOverride ?? preferredProvider as VerificationProvider;
  const abjikFallbackServices: Partial<Record<VerificationServiceKey, VerificationServiceKey>> = {
    NIN_VERIFICATION_V1_PREMIUM: 'NIN_VERIFICATION_V2_PREMIUM',
    NIN_VERIFICATION_V1_STANDARD: 'NIN_VERIFICATION_V2_STANDARD',
    NIN_VERIFICATION_V1_REGULAR: 'NIN_VERIFICATION_V2_REGULAR',
    NIN_VERIFICATION_V1_VNIN: 'NIN_VERIFICATION_V2_VNIN',
    NIN_PHONE_SLIP_PREMIUM: 'NIN_PHONE_SLIP_V2_PREMIUM',
    NIN_PHONE_SLIP_STANDARD: 'NIN_PHONE_SLIP_V2_STANDARD',
    NIN_PHONE_SLIP_REGULAR: 'NIN_PHONE_SLIP_V2_REGULAR',
    NIN_PERSONAL_INFO_SLIP: 'NIN_VERIFICATION_V2_PERSONAL',
    NIN_PHONE_PERSONAL_INFO_SLIP: 'NIN_PHONE_SLIP_V2_PERSONAL',
    NIN_DEMOGRAPHIC: 'NIN_DEMOGRAPHIC_V2',
    NIN_PHONE_SLIP_V3_PREMIUM: 'NIN_PHONE_SLIP_V2_PREMIUM',
    NIN_PHONE_SLIP_V3_STANDARD: 'NIN_PHONE_SLIP_V2_STANDARD',
    NIN_PHONE_SLIP_V3_REGULAR: 'NIN_PHONE_SLIP_V2_REGULAR',
    NIN_PHONE_SLIP_V4_PREMIUM: 'NIN_PHONE_SLIP_V2_PREMIUM',
    NIN_PHONE_SLIP_V4_STANDARD: 'NIN_PHONE_SLIP_V2_STANDARD',
    NIN_PHONE_SLIP_V4_REGULAR: 'NIN_PHONE_SLIP_V2_REGULAR',
    BVN_SLIP_PREMIUM: 'BVN_SLIP_PREMIUM',
    BVN_SLIP_STANDARD: 'BVN_SLIP_STANDARD'
  };
  const techhubFallbackServices: Partial<Record<VerificationServiceKey, VerificationServiceKey>> = {
    NIN_VERIFICATION_V2_PREMIUM: 'NIN_VERIFICATION_V1_PREMIUM',
    NIN_VERIFICATION_V2_STANDARD: 'NIN_VERIFICATION_V1_STANDARD',
    NIN_VERIFICATION_V2_REGULAR: 'NIN_VERIFICATION_V1_REGULAR',
    NIN_VERIFICATION_V2_VNIN: 'NIN_VERIFICATION_V1_VNIN',
    NIN_PHONE_SLIP_V2_PREMIUM: 'NIN_PHONE_SLIP_V1_PREMIUM',
    NIN_PHONE_SLIP_V2_STANDARD: 'NIN_PHONE_SLIP_V1_STANDARD',
    NIN_PHONE_SLIP_V2_REGULAR: 'NIN_PHONE_SLIP_V1_REGULAR',
    NIN_VERIFICATION_V2_PERSONAL: 'NIN_VERIFICATION_V1_PERSONAL',
    NIN_PHONE_SLIP_V2_PERSONAL: 'NIN_PHONE_SLIP_V1_PERSONAL',
    NIN_DEMOGRAPHIC_V2: 'NIN_DEMOGRAPHIC_V1',
    NIN_PHONE_SLIP_V3_PREMIUM: 'NIN_PHONE_SLIP_V1_PREMIUM',
    NIN_PHONE_SLIP_V3_STANDARD: 'NIN_PHONE_SLIP_V1_STANDARD',
    NIN_PHONE_SLIP_V3_REGULAR: 'NIN_PHONE_SLIP_V1_REGULAR',
    NIN_PHONE_SLIP_V4_PREMIUM: 'NIN_PHONE_SLIP_V1_PREMIUM',
    NIN_PHONE_SLIP_V4_STANDARD: 'NIN_PHONE_SLIP_V1_STANDARD',
    NIN_PHONE_SLIP_V4_REGULAR: 'NIN_PHONE_SLIP_V1_REGULAR'
  };
  const requestedFallbacks: Exclude<VerificationProvider, 'manual'>[] = configuredFallbackOrder;
  const availableFallbacks: Exclude<VerificationProvider, 'manual'>[] = [];
  for (const provider of requestedFallbacks) {
    if (!params.callByProvider[provider] || !await isProviderEnabled(provider)) continue;
    if (provider === 'verifyplatform' && !verifyPlatformService.isConfigured()) continue;
    if (provider === 'hkverify' && !hkVerifyService.isConfigured()) continue;
    if (provider === 'abjiktech' && !env.ABJIKTECH_API_KEY) continue;
    if (provider === 'franceverified' && !env.FRANCEVERIFIED_API_KEY) continue;
    if (provider === 'hubbu' && !hubbuIsConfigured()) continue;
    availableFallbacks.push(provider);
  }
  if (primaryProvider !== 'manual' && (!await isProviderEnabled(primaryProvider) || !params.callByProvider[primaryProvider]
    || (primaryProvider === 'verifyplatform' && !verifyPlatformService.isConfigured()))) {
    primaryProvider = availableFallbacks[0] ?? 'manual';
  }
  if (primaryProvider === 'manual' && configuredProvider !== 'manual') {
    throw new ApiError(503, 'All configured NIN/BVN verification providers are currently disabled or unavailable.', 'PROVIDERS_DISABLED');
  }
  const fallbackProviders = availableFallbacks.filter((provider) => provider !== primaryProvider);
  if (params.fallbackProviders?.includes('hubbu') && !hubbuIsConfigured()) {
    console.warn('[partner-verification] Hubbu fallback skipped because HUBBU_API_KEY is not configured', JSON.stringify({ service: params.service }));
  }
  const fallbackServiceFor = (provider: Exclude<VerificationProvider, 'manual'>) =>
    provider === 'techhub'
      ? params.fallbackService ?? techhubFallbackServices[params.service] ?? params.service
      : provider === 'abjiktech' ? abjikFallbackServices[params.service] ?? params.service : params.service;
  const fallbackPrices = new Map<Exclude<VerificationProvider, 'manual'>, Awaited<ReturnType<typeof getVerificationPrice>>>();
  for (const provider of fallbackProviders) {
    try { fallbackPrices.set(provider, await getVerificationPrice(fallbackServiceFor(provider), { forPartner: true })); }
    catch (error) { console.warn('[partner-verification] could not load fallback provider cost', provider, error); }
  }
  const providerCost = (provider: VerificationProvider) => provider === primaryProvider
    ? price.providerCostKobo
    : fallbackPrices.get(provider as Exclude<VerificationProvider, 'manual'>)?.providerCostKobo ?? price.providerCostKobo;
  if (primaryProvider === 'manual') {
    const debit = await debitPartnerWallet({
      partnerId: params.partnerId, amount: price.unitPrice, type: params.type, description: params.description,
      idempotencyKey: params.idempotencyKey,
      metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, manual_processing: true, pii: sealPII(params.pii) } as Prisma.InputJsonValue
    });
    if (!debit.transaction.providerRef) {
      const ticketId = `MANUAL-${debit.transaction.reference}`;
      await prisma.partnerTransaction.update({ where: { id: debit.transaction.id }, data: { provider: 'manual', providerRef: ticketId,
        metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, ticket_id: ticketId, manual_processing: true, pii: sealPII(params.pii) } as Prisma.InputJsonValue } });
    }
    return { status: true, message: 'Request received and queued for manual admin processing.', reference: debit.transaction.reference, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
  }
  const call = params.callByProvider[primaryProvider];
  if (!call) {
    throw new ApiError(
      500,
      `${price.label} has no implementation for provider "${primaryProvider}" - check the NIN/BVN Provider admin page`,
      'PROVIDER_NOT_IMPLEMENTED'
    );
  }
  const debit = await debitPartnerWallet({
    partnerId: params.partnerId, amount: price.unitPrice, type: params.type,
    description: params.description, idempotencyKey: params.idempotencyKey,
    costKobo: slipProviderCost(primaryProvider, price.providerCostKobo),
    metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, ...(params.background ? { slip_processing: 'running' } : {}), pii: sealPII(params.pii) } as Prisma.InputJsonValue
  });
  if (debit.reused && debit.transaction.status === TransactionStatus.PENDING) {
    const metadata = debit.transaction.metadata as Record<string, unknown> | null;
    if (metadata?.slip_processing === 'running' || metadata?.slip_processing === 'unknown') {
      return { status: 'pending', processing: metadata.slip_processing === 'running', message: 'This request is already being processed. Use its reference to check the status.', reference: debit.transaction.reference, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
    }
    // Slip lookups are synchronous. A repeated idempotency key must not expose
    // a stale pending verification or submit a second paid lookup upstream.
    if (Date.now() - debit.transaction.createdAt.getTime() < VERIFICATION_REPLAY_GRACE_MS) {
      throw new ApiError(409, 'This verification request is still being submitted. Wait for its original response before retrying.', 'VERIFICATION_REQUEST_IN_PROGRESS');
    }
    const message = 'The previous verification attempt did not save a completed result. The payment has been refunded; submit a new request.';
    const reversed = await reversePartnerPurchase(debit.transaction.id, message);
    return { status: false, message, reference: reversed.reference, balanceAfter: koboToNaira(reversed.balanceAfterKobo) };
  }
  if (debit.reused && debit.transaction.status !== TransactionStatus.PENDING) {
    const metadata = debit.transaction.metadata as Record<string, unknown> | null;
    const pii = openPII<{ user_data?: Record<string, unknown>; pdf_base64?: string; pdf_url?: string }>(metadata?.pii);
    const slipExpired = isVerificationSlipExpired(metadata, debit.transaction.updatedAt);
    return { status: debit.transaction.status === TransactionStatus.SUCCESS, message: 'Transaction already processed', reference: debit.transaction.reference,
      balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), userData: compactVerificationUserData(pii?.user_data),
      pdfBase64: slipExpired ? undefined : pii?.pdf_base64, pdfUrl: slipExpired ? undefined : pii?.pdf_url };
  }
  if (params.background) {
    await prisma.partnerTransaction.update({ where: { id: debit.transaction.id }, data: { provider: primaryProvider } });
    void settlePartnerSlip({ params, debit, primaryProvider, fallbackProviders, providerCost });
    return { status: 'pending', processing: true, message: 'Request submitted. Check its status using the returned reference.', reference: debit.transaction.reference, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
  }
  let provider: Awaited<ReturnType<typeof call>>;
  let actualProvider = primaryProvider;
  try { provider = await callPartnerSlipProvider(params.service, primaryProvider, debit.transaction.reference, call); }
  catch (error) {
    const message = error instanceof Error ? error.message : 'The verification provider outcome could not be confirmed.';
    const reversed = await reversePartnerPurchase(debit.transaction.id, message);
    return { status: false, message: 'The provider did not return an immediate result. Your payment has been refunded; please try again later.', reference: reversed.reference, balanceAfter: koboToNaira(reversed.balanceAfterKobo) };
  }
  const failureMessages: string[] = provider.ok ? [] : [provider.message];
  for (const fallbackProvider of fallbackProviders) {
    if (!canTryNextVerificationProvider(provider, params.fallbackOnPending === true)) break;
    const fallbackCall = params.callByProvider[fallbackProvider];
    if (!fallbackCall) continue;
    console.info('[partner-verification] definitive-failure fallback', JSON.stringify({ reference: debit.transaction.reference, from: actualProvider, to: fallbackProvider }));
    actualProvider = fallbackProvider;
    try {
      provider = await callPartnerSlipProvider(params.service, fallbackProvider, debit.transaction.reference, fallbackCall);
      if (!provider.ok) failureMessages.push(provider.message);
    } catch (fallbackError) {
      const message = fallbackError instanceof Error ? fallbackError.message : 'The fallback provider could not complete the lookup.';
      const reversed = await reversePartnerPurchase(debit.transaction.id, message);
      return { status: false, message: 'The provider did not return an immediate result. Your payment has been refunded; please try again later.', reference: reversed.reference, balanceAfter: koboToNaira(reversed.balanceAfterKobo) };
    }
  }
  if (!provider.ok) {
    if (provider.pending) {
      const message = verificationFailureReason(failureMessages);
      if (provider.stopFallback) {
        await leavePartnerSlipForReconciliation(debit.transaction.id, actualProvider, provider.message, provider.providerRef, true);
        return { status: 'pending', processing: false, message: 'The provider confirmed verification, but the slip needs review. Please do not submit it again.',
          reference: debit.transaction.reference, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
      }
      const reversed = await reversePartnerPurchase(debit.transaction.id, message);
      return { status: false, message: `${verificationFailureReason(failureMessages)} Your payment has been refunded.`, reference: reversed.reference, balanceAfter: koboToNaira(reversed.balanceAfterKobo) };
    }
    const message = verificationFailureReason(failureMessages);
    const reversed = await reversePartnerPurchase(debit.transaction.id, message);
    return { status: false, message, reference: reversed.reference, balanceAfter: koboToNaira(reversed.balanceAfterKobo) };
  }
  // Record the provider that ACTUALLY fulfilled this request, not a hardcoded 'techhub'.
  const storedUserData = compactVerificationUserData(provider.userData);
  const compactedPii = compactVerificationSlipPii((debit.transaction.metadata as Record<string, unknown> | null)?.pii, {
    ...params.pii, user_data: provider.userData, pdf_base64: provider.pdfBase64, pdf_url: provider.pdfUrl
  });
  const slipExpiresAt = new Date(Date.now() + VERIFICATION_SLIP_RETENTION_MS);
  const completionMetadata = { service: params.service, unit_price: koboToNaira(debit.transaction.amountKobo),
    verification_pii_compacted: true, verification_slip_expires_at: slipExpiresAt.toISOString(), pii: compactedPii.sealed };
  const transaction = await completePartnerPurchase(
    debit.transaction.id,
    actualProvider,
    provider.providerRef,
    slipProviderCost(actualProvider, providerCost(actualProvider)),
    undefined,
    completionMetadata
  );
  console.info('[partner-verification] synchronous lookup saved', JSON.stringify({ reference: transaction.reference, provider: actualProvider, status: transaction.status.toLowerCase() }));
  const artifact = findVerificationSlipArtifact(compactedPii.pii);
  return { status: true, message: provider.message, reference: transaction.reference, balanceAfter: koboToNaira(transaction.balanceAfterKobo), userData: storedUserData, ...artifact };
}

async function settlePartnerSlip(input: {
  params: Parameters<typeof purchasePartnerSlip>[0];
  debit: Awaited<ReturnType<typeof debitPartnerWallet>>;
  providerCost: (provider: VerificationProvider) => bigint | null | undefined;
  primaryProvider: VerificationProvider;
  fallbackProviders: Exclude<VerificationProvider, 'manual'>[];
}) {
  const { params, debit, primaryProvider, fallbackProviders, providerCost } = input;
  const primaryCall = params.callByProvider[primaryProvider];
  if (!primaryCall) return;
  let actualProvider = primaryProvider;
  try {
    let provider: Awaited<ReturnType<typeof primaryCall>> = await callPartnerSlipProvider(params.service, primaryProvider, debit.transaction.reference, primaryCall);
    const failureMessages: string[] = provider.ok ? [] : [provider.message];
    for (const fallbackProvider of fallbackProviders) {
      if (!canTryNextVerificationProvider(provider, params.fallbackOnPending === true)) break;
      const fallbackCall = params.callByProvider[fallbackProvider];
      if (!fallbackCall) continue;
      console.info('[partner-verification] definitive-failure fallback', JSON.stringify({ reference: debit.transaction.reference, from: actualProvider, to: fallbackProvider }));
      actualProvider = fallbackProvider;
      provider = await callPartnerSlipProvider(params.service, fallbackProvider, debit.transaction.reference, fallbackCall);
      if (!provider.ok) failureMessages.push(provider.message);
    }
    if (!provider.ok) {
      if (provider.pending) {
        const latest = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
        await prisma.partnerTransaction.update({ where: { id: latest.id }, data: { metadata: {
          ...((latest.metadata as Record<string, unknown> | null) ?? {}),
          slip_processing: 'unknown',
          provider_outcome: provider.stopFallback ? 'success_missing_document' : 'unknown',
          ...(provider.stopFallback ? { provider_message: provider.message } : {})
        } as Prisma.InputJsonValue } });
        await flagPartnerPendingReconciliation({ transactionId: latest.id, provider: actualProvider, providerRef: provider.providerRef ?? undefined, providerMessage: provider.message,
          ...(provider.stopFallback ? { userMessage: 'The provider confirmed verification, but the slip needs review. Please do not submit it again.' } : {}) });
        return;
      }
      const message = verificationFailureReason(failureMessages);
      const reversed = await reversePartnerPurchase(debit.transaction.id, message);
      await prisma.partnerTransaction.update({ where: { id: reversed.id }, data: { metadata: {
        ...((reversed.metadata as Record<string, unknown> | null) ?? {}), slip_processing: 'failed', failure_reason: message
      } as Prisma.InputJsonValue } });
      return;
    }
    const storedUserData = compactVerificationUserData(provider.userData);
    const compactedPii = compactVerificationSlipPii((debit.transaction.metadata as Record<string, unknown> | null)?.pii, {
      ...params.pii, user_data: provider.userData, pdf_base64: provider.pdfBase64, pdf_url: provider.pdfUrl
    });
    const slipExpiresAt = new Date(Date.now() + VERIFICATION_SLIP_RETENTION_MS);
    const metadata = { service: params.service, unit_price: koboToNaira(debit.transaction.amountKobo),
      slip_processing: 'completed', verification_pii_compacted: true,
      verification_slip_expires_at: slipExpiresAt.toISOString(), pii: compactedPii.sealed };
    await completePartnerPurchase(debit.transaction.id, actualProvider, provider.providerRef,
      slipProviderCost(actualProvider, providerCost(actualProvider)), undefined, metadata);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Provider response could not be confirmed.';
    try {
      const latest = await prisma.partnerTransaction.findUnique({ where: { id: debit.transaction.id } });
      if (!latest || latest.status !== TransactionStatus.PENDING) return;
      const metadata = { ...((latest.metadata as Record<string, unknown> | null) ?? {}), slip_processing: 'unknown', provider_outcome: 'unknown' };
      const claim = await prisma.partnerTransaction.updateMany({ where: { id: latest.id, status: TransactionStatus.PENDING }, data: { provider: actualProvider, metadata: metadata as Prisma.InputJsonValue } });
      if (!claim.count) return;
      await flagPartnerPendingReconciliation({ transactionId: latest.id, provider: actualProvider, providerMessage: message,
        userMessage: 'Your verification is awaiting provider confirmation. Do not submit it again.' });
    } catch (reconciliationError) {
      console.error('[partner-verification] failed to reconcile background slip', debit.transaction.reference, reconciliationError);
    }
  }
}

export async function getPartnerSlipStatus(params: { partnerId: string; reference: string }) {
  const transaction = await prisma.partnerTransaction.findFirst({
    where: { partnerId: params.partnerId, reference: params.reference, type: { in: [TransactionType.NIN_VERIFICATION, TransactionType.BVN_VERIFICATION] } }
  });
  if (!transaction) throw new ApiError(404, 'Verification request not found.', 'TRANSACTION_NOT_FOUND');
  const metadata = transaction.metadata as Record<string, unknown> | null;
  if (transaction.status === TransactionStatus.PENDING) {
    if (metadata?.slip_processing === 'unknown' || metadata?.reconciliation) return { state: 'review' as const, message: 'The provider result needs reconciliation. Please do not submit this request again.' };
    return { state: 'processing' as const };
  }
  const pii = openPII<Record<string, unknown>>(metadata?.pii);
  if (transaction.status === TransactionStatus.SUCCESS) {
    const slipExpired = isVerificationSlipExpired(metadata, transaction.updatedAt);
    const artifact = slipExpired ? {} : findVerificationSlipArtifact(pii);
    return { state: 'success' as const, reference: transaction.reference, balanceAfter: koboToNaira(transaction.balanceAfterKobo),
      userData: compactVerificationUserData(pii?.user_data as Record<string, unknown> | undefined),
      pdfBase64: artifact.pdfBase64, pdfUrl: artifact.pdfUrl };
  }
  return { state: 'failed' as const, message: typeof metadata?.failure_reason === 'string' ? metadata.failure_reason : 'The verification could not be completed; payment has been refunded.' };
}

/** Close abandoned synchronous partner NIN/BVN lookups automatically. */
export async function reconcileStalePartnerVerificationLookups(limit = 2) {
  const cutoff = new Date(Date.now() - STALE_VERIFICATION_LOOKUP_MS);
  const rows = await prisma.partnerTransaction.findMany({
    where: {
      status: TransactionStatus.PENDING,
      type: { in: [TransactionType.NIN_VERIFICATION, TransactionType.BVN_VERIFICATION] },
      OR: [{ provider: null }, { provider: { not: 'manual' } }],
      updatedAt: { lte: cutoff }
    },
    orderBy: { updatedAt: 'asc' },
    take: limit
  });
  for (const row of rows) {
    const metadata = row.metadata as Record<string, unknown> | null;
    if (row.provider === 'manual' || metadata?.manual_processing === true) continue;
    if (metadata?.slip_processing === 'running') {
      try {
        await leavePartnerSlipForReconciliation(row.id, (row.provider ?? 'techhub') as VerificationProvider,
          'Background verification exceeded its processing window and needs provider reconciliation.');
      } catch (error) {
        console.error('[partner-verification] could not reconcile stale background lookup', row.reference, error);
      }
      continue;
    }
    if (metadata?.slip_processing === 'unknown') continue;
    const message = 'The verification provider did not save a final result within 5 minutes. The payment has been refunded; submit a new request.';
    try {
      await reversePartnerPurchase(row.id, message);
      console.warn('[partner-verification] stale automatic lookup closed and refunded', JSON.stringify({ reference: row.reference, age_ms: Date.now() - row.updatedAt.getTime() }));
    } catch (error) {
      console.error('[partner-verification] could not close stale automatic lookup', row.reference, error);
    }
  }
}

export const partnerVerification = {
  ninByNin: (partnerId: string, nin: string, tier: TechhubSlipTier | 'basic', idempotencyKey: string, version: 'v1' | 'v2' | 'managed' = 'v1', background = false) => {
    const providerTier: TechhubSlipTier = tier === 'basic' ? 'regular' : tier;
    const v1Services: Record<TechhubSlipTier, VerificationServiceKey> = {
      premium: 'NIN_VERIFICATION_V1_PREMIUM', standard: 'NIN_VERIFICATION_V1_STANDARD',
      regular: 'NIN_VERIFICATION_V1_REGULAR', vnin: 'NIN_VERIFICATION_V1_VNIN'
    };
    const v2Services: Record<TechhubSlipTier, VerificationServiceKey> = {
      premium: 'NIN_VERIFICATION_V2_PREMIUM', standard: 'NIN_VERIFICATION_V2_STANDARD',
      regular: 'NIN_VERIFICATION_V2_REGULAR', vnin: 'NIN_VERIFICATION_V2_VNIN'
    };
    const managedServices: Record<TechhubSlipTier, VerificationServiceKey> = {
      premium: 'NIN_SLIP_PREMIUM', standard: 'NIN_SLIP_STANDARD', regular: 'NIN_SLIP_REGULAR', vnin: 'NIN_SLIP_VNIN'
    };
    const service = tier === 'basic' ? 'NIN_SLIP_BASIC' : version === 'v1' ? v1Services[providerTier] : version === 'v2' ? v2Services[providerTier] : managedServices[providerTier];
    return purchasePartnerSlip({
      partnerId, service, type: TransactionType.NIN_VERIFICATION,
      description: `NIN Verification ${version === 'managed' || tier === 'basic' ? 'managed ' : `${version.toUpperCase()} `}(${tier}) by NIN`,
      operational: { mode: 'by_nin', tier, version }, pii: { nin }, idempotencyKey,
      background,
      providerOverride: 'verifyplatform',
      fallbackProviders: PARTNER_LOOKUP_ORDER,
    ...(version === 'v2' ? { fallbackService: v1Services[providerTier] } : {}),
      callByProvider: {
        hkverify: () => hkVerifyService.ninByNin(nin, tier),
        techhub: () => techhubService.ninByNin(nin, providerTier),
        abjiktech: () => abjikTechService.ninByNin(nin, providerTier),
        hubbu: () => hubbuService.verifyNin({ method: 'nin', nin, slip_type: providerTier }),
        franceverified: () => franceverifiedSlipAdapter.ninByNin(nin, tier === 'premium' ? 'premium' : undefined),
        monnify: () => monnifyVerificationService.ninByNin(nin, providerTier),
        verifyplatform: () => verifyPlatformService.ninByNin(nin, providerTier)
      }
    });
  },
  ninByPhone: (partnerId: string, phone: string, tier: Exclude<TechhubSlipTier, 'vnin'>, idempotencyKey: string, background = false, version?: 'v1' | 'v2' | 'v3' | 'v4') => {
    const services = {
      v1: { premium: 'NIN_PHONE_SLIP_V1_PREMIUM', standard: 'NIN_PHONE_SLIP_V1_STANDARD', regular: 'NIN_PHONE_SLIP_V1_REGULAR' },
      v2: { premium: 'NIN_PHONE_SLIP_V2_PREMIUM', standard: 'NIN_PHONE_SLIP_V2_STANDARD', regular: 'NIN_PHONE_SLIP_V2_REGULAR' },
      v3: { premium: 'NIN_PHONE_SLIP_V3_PREMIUM', standard: 'NIN_PHONE_SLIP_V3_STANDARD', regular: 'NIN_PHONE_SLIP_V3_REGULAR' },
      v4: { premium: 'NIN_PHONE_SLIP_V4_PREMIUM', standard: 'NIN_PHONE_SLIP_V4_STANDARD', regular: 'NIN_PHONE_SLIP_V4_REGULAR' }
    } as const;
    const fallbackService = version === 'v2' ? services.v1[tier] : undefined;
    const service = version ? services[version][tier] : ({ premium: 'NIN_PHONE_SLIP_PREMIUM', standard: 'NIN_PHONE_SLIP_STANDARD', regular: 'NIN_PHONE_SLIP_REGULAR' } as const)[tier];
    return purchasePartnerSlip({
      partnerId, service, type: TransactionType.NIN_VERIFICATION,
      description: 'NIN slip by phone (' + (version ?? 'managed') + ', ' + tier + ')',
      operational: { mode: 'by_phone', tier, ...(version ? { version } : {}) }, pii: { phone }, idempotencyKey, background,
      // A version only selects the price; every partner NIN lookup starts with
      // VerifyPlatform and then follows the shared fallback list.
      providerOverride: 'verifyplatform',
      fallbackOnPending: true,
      fallbackProviders: PARTNER_LOOKUP_ORDER,
      ...(fallbackService ? { fallbackService } : {}),
      callByProvider: {
        techhub: () => techhubService.ninByPhone(phone, tier),
        abjiktech: () => abjikTechService.ninByPhone(phone, tier),
        franceverified: () => franceverifiedSlipAdapter.ninByPhone(phone, tier === 'premium' ? 'premium' : undefined),
        hubbu: () => hubbuService.verifyNin({ method: 'phone', phone, slip_type: tier }),
        verifyplatform: () => verifyPlatformService.ninByPhone(phone, tier)
      }
    });
  },
  // Personal Information slip: same provider call as the retail "personal"
  // tier (see purchaseNinByNin / purchaseNinByPhone in verification.service.ts).
  // Techhub has no such product, so techhubService buys its cheapest (REGULAR)
  // lookup and we draw our own report from the identity fields + photograph
  // where the provider supplies one. Monnify returns no photo, so its report
  // explicitly marks the photograph as unavailable. The
  // admin-selected provider on the NIN_PERSONAL_INFO_SLIP /
  // NIN_PHONE_PERSONAL_INFO_SLIP ServicePricing rows decides which one runs.
  ninPersonalInfo: (partnerId: string, nin: string, idempotencyKey: string, background = false) => purchasePartnerSlip({
    partnerId, service: 'NIN_PERSONAL_INFO_SLIP', type: TransactionType.NIN_VERIFICATION,
    description: 'NIN personal information slip by NIN', operational: { mode: 'by_nin', tier: 'personal' }, pii: { nin }, idempotencyKey, background,
    providerOverride: 'verifyplatform',
    fallbackProviders: PARTNER_LOOKUP_ORDER,
    callByProvider: { hkverify: () => hkVerifyService.ninByNin(nin, 'regular'), techhub: () => techhubService.ninPersonalInfoByNin(nin), abjiktech: () => abjikTechService.ninByNin(nin, 'regular', true), hubbu: () => hubbuService.verifyNin({ method: 'nin', nin, slip_type: 'standard' }), franceverified: () => franceverifiedSlipAdapter.ninByNin(nin, undefined, true), monnify: () => monnifyVerificationService.ninPersonalInfoByNin(nin), verifyplatform: () => verifyPlatformService.ninByNin(nin, 'regular') }
  }),
  ninPersonalInfoByPhone: (partnerId: string, phone: string, idempotencyKey: string, background = false) => purchasePartnerSlip({
    partnerId, service: 'NIN_PHONE_PERSONAL_INFO_SLIP', type: TransactionType.NIN_VERIFICATION,
    description: 'NIN personal information slip by phone', operational: { mode: 'by_phone', tier: 'personal' }, pii: { phone }, idempotencyKey, background,
    providerOverride: 'verifyplatform',
    fallbackProviders: PARTNER_LOOKUP_ORDER,
    callByProvider: { techhub: () => techhubService.ninPersonalInfoByPhone(phone), abjiktech: () => abjikTechService.ninByPhone(phone, 'regular', true), hubbu: () => hubbuService.verifyNin({ method: 'phone', phone, slip_type: 'standard' }), franceverified: () => franceverifiedSlipAdapter.ninByPhone(phone, undefined, true), verifyplatform: () => verifyPlatformService.ninByPhone(phone, 'regular') }
  }),
  ninByDemographic: (partnerId: string, values: { firstname: string; lastname: string; dob: string; gender?: string }, idempotencyKey: string, background = false) => purchasePartnerSlip({
    partnerId, service: 'NIN_DEMOGRAPHIC', type: TransactionType.NIN_VERIFICATION,
    description: 'NIN slip by demographic details', operational: { mode: 'by_demographic' }, pii: values, idempotencyKey, background,
    providerOverride: 'verifyplatform',
    fallbackProviders: PARTNER_LOOKUP_ORDER, fallbackOnPending: true,
    callByProvider: { techhub: () => techhubService.ninByDemographic(values), abjiktech: () => abjikTechService.ninByDemographic(values), hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: values.firstname, last_name: values.lastname, dob: values.dob, gender: values.gender }), franceverified: () => franceverifiedSlipAdapter.ninByDemographic(values), verifyplatform: () => verifyPlatformService.ninByDemographic(values) }
  }),
  bvnSlip: (partnerId: string, bvn: string, tier: TechhubBvnTier, idempotencyKey: string, background = false) => purchasePartnerSlip({
    partnerId, service: ({ premium: 'BVN_SLIP_PREMIUM', standard: 'BVN_SLIP_STANDARD' } as const)[tier], type: TransactionType.BVN_VERIFICATION,
    description: `BVN slip (${tier})`, operational: { tier }, pii: { bvn }, idempotencyKey, background,
    providerOverride: 'verifyplatform',
    fallbackProviders: PARTNER_BVN_LOOKUP_ORDER, fallbackOnPending: true,
    callByProvider: { hkverify: () => hkVerifyService.bvnSlip(bvn, tier), techhub: () => techhubService.bvnSlip(bvn, tier), abjiktech: () => abjikTechService.bvnSlip(bvn, tier), hubbu: () => hubbuService.verifyBvn(bvn, tier), franceverified: () => franceverifiedSlipAdapter.bvnSlip(bvn, tier), verifyplatform: () => verifyPlatformService.bvnSlip(bvn, tier) }
  }),
  submitNinValidation: (partnerId: string, nin: string, validationType: string | undefined, idempotencyKey: string) => {
    const services: Record<string, VerificationServiceKey> = { nin_validation: 'NIN_VALIDATION_GENERAL', no_record: 'NIN_VALIDATION_NO_RECORD', sim: 'NIN_VALIDATION_SIM', bank_validation: 'NIN_VALIDATION_BANK', update_records: 'NIN_VALIDATION_UPDATE_RECORDS', modification: 'NIN_VALIDATION_MODIFICATION', photo_error: 'NIN_VALIDATION_PHOTO_ERROR', 'v.nin_validation': 'NIN_VALIDATION_VNIN', jamb_validation: 'NIN_VALIDATION_JAMB' };
    const type = validationType ?? 'nin_validation';
    return submitPartnerAsync({ partnerId, service: services[type] ?? 'NIN_VALIDATION_GENERAL', description: `NIN validation (${type})`, operational: { validation_type: type }, pii: { nin }, idempotencyKey, callByProvider: { hkverify: () => hkVerifyService.submitNinValidation(nin, type), techhub: () => techhubService.submitNinValidation(nin, validationType), franceverified: () => submitNinValidationFV(nin, validationType), verifyplatform: () => verifyPlatformService.submitNinValidation(nin, type) } });
  },
  checkNinValidation: (partnerId: string, ticketId: string) => checkPartnerAsync({ partnerId, ticketId, callByProvider: { hkverify: (id) => hkVerifyService.checkNinValidation(id), techhub: (id) => techhubService.checkNinValidation(id), abjiktech: (id) => abjikTicketService.checkNinValidation(id), franceverified: (id) => checkNinValidationFV(id), verifyplatform: (id) => verifyPlatformService.checkNinValidation(id) } }),
  submitIpeClearance: (partnerId: string, trackingId: string, ipeType: IpeClearanceType, idempotencyKey: string, clientReference?: string) => submitPartnerAsync({
    partnerId,
    service: 'IPE_CLEARANCE',
    description: `IPE clearance request (${ipeType.replace(/_/g, ' ')})`,
    operational: { ipe_type: ipeType, ...(clientReference ? { client_reference: clientReference } : {}) },
    pii: { tracking_id: trackingId },
    idempotencyKey,
    partnerIpeType: ipeType,
    callByProvider: { hkverify: () => hkVerifyService.submitIpe(trackingId), techhub: () => techhubService.submitIpeClearance(trackingId, ipeType), franceverified: () => submitIpeClearanceFV(trackingId, ipeType), verifyplatform: () => ipeType === 'modification_ipe' ? verifyPlatformService.submitIpeModification(trackingId) : verifyPlatformService.submitIpe(trackingId) }
  }),
  checkIpeClearance,
  submitPersonalization: (partnerId: string, trackingId: string, idempotencyKey: string) => submitPartnerAsync({ partnerId, service: 'NIN_PERSONALIZATION', description: 'NIN personalization request', operational: {}, pii: { tracking_id: trackingId }, idempotencyKey, callByProvider: { techhub: () => techhubService.submitPersonalization(trackingId), verifyplatform: () => verifyPlatformService.submitPersonalization(trackingId) } }),
  checkPersonalization: (partnerId: string, ticketId: string) => checkPartnerAsync({ partnerId, ticketId, callByProvider: { techhub: (id) => techhubService.checkPersonalization(id), abjiktech: (id) => abjikTicketService.checkPersonalization(id), verifyplatform: (id) => verifyPlatformService.checkPersonalization(id) } }),
  submitBvnRetrieval: (partnerId: string, values: { first_name: string; last_name: string; phone_number: string }, idempotencyKey: string) => submitPartnerAsync({
    partnerId, service: 'BVN_RETRIEVAL', description: 'BVN retrieval by phone number', operational: { retrieval_method: 'phone' }, pii: values,
    idempotencyKey, callByProvider: { verifyplatform: () => verifyPlatformService.submitBvnRetrieval(values.phone_number, values.first_name, values.last_name) }
  }),
  checkBvnRetrieval: (partnerId: string, ticketId: string) => checkPartnerAsync({ partnerId, ticketId, callByProvider: {
    techhub: (id) => techhubService.checkBvnRetrieval(id), abjiktech: (id) => abjikTicketService.checkBvnRetrieval(id), verifyplatform: (id) => verifyPlatformService.checkBvnRetrieval(id)
  } }),
  checkDelinking: (partnerId: string, ticketId: string) => checkPartnerAsync({ partnerId, ticketId, callByProvider: { techhub: (id) => techhubService.checkDelinking(id) } })
};
