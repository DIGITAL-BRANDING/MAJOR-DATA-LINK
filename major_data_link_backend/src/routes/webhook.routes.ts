import crypto from 'node:crypto';
import { Router } from 'express';
import { Resend, type WebhookEventPayload } from 'resend';
import { TransactionStatus, TransactionType } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import {
  creditDirectDeposit,
  creditDirectDepositByAccountNumber,
  creditWalletByReference,
  markFundingFailed
} from '../services/wallet.service.js';
import { paystackService } from '../services/paystack.service.js';
import { katpayService, katpayWebhookReady, katpayWebhookSecretCandidates, type KatpayProfile } from '../services/katpay.service.js';
import { creditPartnerDirectDeposit, creditPartnerFundingByReference } from '../services/partner-funding.service.js';
import { advanceSession } from '../services/whatsapp-session.service.js';
import { partnerVerification } from '../services/partner-verification.service.js';
import { checkIpeClearanceStatus, checkNinValidationStatus } from '../services/verification.service.js';
import { applyResendEmailDeliveryEvent } from '../services/resend-email-delivery.service.js';
import { completePartnerSubscriptionPayment, markPartnerSubscriptionPaymentFailed, reconcileZenithPaySubscriptionOrder } from '../services/partner-subscription.service.js';

function normalizeKatpayStatus(value: unknown): string | undefined {
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim().toUpperCase();
  if (typeof value === 'boolean') return value ? 'SUCCESS' : 'FAILED';
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['status', 'value', 'name', 'code']) {
      const normalized = normalizeKatpayStatus(record[key]);
      if (normalized) return normalized;
    }
  }
  return undefined;
}

export const webhookRoutes = Router();

function normalizeRemoteIp(ip: string | undefined) {
  return (ip ?? '').trim().replace(/^::ffff:/i, '');
}

function zenithValue(payload: Record<string, any>, keys: string[]) {
  // ZenithPay's dedicated-account example places the actual assigned account
  // number under paymentDetails. Prefer that signed field over a conflicting
  // convenience field at the top level.
  const sources = [
    payload.paymentDetails,
    payload.data?.paymentDetails,
    payload.transaction?.paymentDetails,
    payload.data?.transaction?.paymentDetails,
    payload.data?.transaction_details,
    payload.transaction_details,
    payload.data?.meta_data,
    payload.meta_data,
    payload,
    payload.data,
    payload.transaction,
    payload.data?.transaction
  ].filter(
    (value): value is Record<string, any> => Boolean(value) && typeof value === 'object'
  );
  for (const source of sources) for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && String(value).trim()) return value;
  }
  return undefined;
}

function zenithSuccessful(value: unknown) {
  return value === true || ['success', 'successful', 'completed', 'paid', '00'].includes(String(value ?? '').trim().toLowerCase());
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function nestedValue(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value).trim();
      if (text) return text;
    }
  }
  return '';
}

function webhookStatus(value: unknown, depth = 0): string {
  if (depth > 3) return '';
  const record = asRecord(value);
  if (!record) return '';
  const status = nestedValue(record, ['status', 'event']);
  if (status) return status.toLowerCase();
  for (const key of ['data', 'transaction', 'result']) {
    const child = webhookStatus(record[key], depth + 1);
    if (child) return child;
  }
  return '';
}

/**
 * FranceVerified webhook. Its documented form does not support a signature
 * header, so authenticate with a long random token in this URL path and then
 * re-check each ticket directly with FranceVerified before updating status.
 */
webhookRoutes.post('/franceverified/:secret', async (req, res) => {
  const configuredSecret = env.FRANCEVERIFIED_WEBHOOK_SECRET;
  const suppliedSecret = String(req.params.secret ?? '');
  const suppliedBytes = Buffer.from(suppliedSecret);
  const configuredBytes = Buffer.from(configuredSecret ?? '');
  if (!configuredSecret || suppliedBytes.length !== configuredBytes.length || !crypto.timingSafeEqual(suppliedBytes, configuredBytes)) {
    return res.status(401).json({ status: false, message: 'Invalid webhook authentication' });
  }
  const rawBody = req.body as Buffer;
  if (!Buffer.isBuffer(rawBody)) return res.status(400).json({ status: false, message: 'JSON webhook body is required' });
  let payload: Record<string, unknown> | null;
  try { payload = asRecord(JSON.parse(rawBody.toString('utf8'))); } catch { payload = null; }
  if (!payload) return res.status(400).json({ status: false, message: 'Malformed webhook JSON' });

  const data = asRecord(payload.data) ?? asRecord(payload.transaction) ?? payload;
  const reference = nestedValue(data, ['reference', 'ticket_id', 'tracking_id', 'transaction_id']) || nestedValue(payload, ['reference', 'ticket_id', 'tracking_id', 'transaction_id']);
  const status = webhookStatus(payload);
  const event = nestedValue(payload, ['event', 'type']).toLowerCase();
  if (!reference) return res.status(400).json({ status: false, message: 'Webhook reference is required' });
  const terminal = ['success', 'successful', 'completed', 'transaction.success', 'failed', 'failure', 'transaction.failed', 'rejected', 'declined'];
  if (!terminal.includes(status) && !terminal.includes(event)) {
    return res.status(200).json({ status: true, received: true, outcome: 'non_terminal_ignored' });
  }

  const [partnerRows, customerRows] = await Promise.all([
    prisma.partnerTransaction.findMany({ where: { provider: 'franceverified', providerRef: reference, status: TransactionStatus.PENDING, type: TransactionType.IDENTITY_SERVICE_REQUEST }, take: 10 }),
    prisma.transaction.findMany({ where: { provider: 'franceverified', providerRef: reference, status: TransactionStatus.PENDING, type: TransactionType.IDENTITY_SERVICE_REQUEST }, take: 10 })
  ]);
  let checked = 0;
  for (const row of partnerRows) {
    const service = (row.metadata as Record<string, unknown> | null)?.service;
    if (service === 'IPE_CLEARANCE') await partnerVerification.checkIpeClearance(row.partnerId, reference);
    else if (typeof service === 'string' && service.startsWith('NIN_VALIDATION_')) await partnerVerification.checkNinValidation(row.partnerId, reference);
    else continue;
    checked += 1;
  }
  for (const row of customerRows) {
    const service = (row.metadata as Record<string, unknown> | null)?.service;
    if (service === 'IPE_CLEARANCE') await checkIpeClearanceStatus({ userId: row.userId, ticketId: reference });
    else if (typeof service === 'string' && service.startsWith('NIN_VALIDATION_')) await checkNinValidationStatus({ userId: row.userId, ticketId: reference });
    else continue;
    checked += 1;
  }
  return res.status(200).json({ status: true, received: true, checked, outcome: checked ? 'reconciled' : 'no_pending_ticket' });
});

// Public, non-sensitive connectivity check for KatPay's dashboard setup.
// KatPay only POSTs signed events; this GET makes it possible to verify the
// exact Railway URL in a browser before waiting for a real bank transfer.
webhookRoutes.get('/katpay', (_req, res) => {
  res.json({
    status: true,
    webhook: 'katpay',
    ready: katpayWebhookReady(),
    message: 'POST signed KatPay events to this path'
  });
});

/**
 * ZenithPay signs the exact `timestamp.raw-body` bytes with the merchant's
 * webhook secret. Source IPs can rotate, so a valid signature is the stable
 * authentication boundary; wallet crediting stays idempotent by reference.
 */
webhookRoutes.get('/zenithpay', (req, res) => {
  const remoteIp = normalizeRemoteIp(req.ip);
  res.json({
    status: true,
    webhook: 'zenithpay',
    ready: Boolean(env.ZENITHPAY_WEBHOOK_SECRET || env.ZENITHPAY_SUBSCRIPTION_WEBHOOK_SECRET || env.ZENITHPAY_SUBSCRIPTION_API_KEY),
    signature_required: true,
    source_ip: remoteIp || null,
    message: 'POST signed ZenithPay dedicated-account payment events to this path'
  });
});

webhookRoutes.post('/zenithpay', async (req, res) => {
  const remoteIp = normalizeRemoteIp(req.ip);
  const rawBody = req.body as Buffer;
  if (!Buffer.isBuffer(rawBody)) return res.status(400).json({ status: false, message: 'Raw webhook body is required' });

  const timestamp = req.header('x-zenithpay-timestamp')?.trim() ?? '';
  const receivedSignature = req.header('x-zenithpay-signature')?.trim() ?? '';
  const secrets = [...new Set([
    env.ZENITHPAY_WEBHOOK_SECRET,
    env.ZENITHPAY_SUBSCRIPTION_WEBHOOK_SECRET ?? env.ZENITHPAY_SUBSCRIPTION_API_KEY
  ].filter((value): value is string => Boolean(value)))];
  if (!timestamp || !receivedSignature || !secrets.length) {
    console.warn('[zenithpay-webhook] rejected - missing authentication data', {
      remoteIp,
      hasTimestamp: Boolean(timestamp),
      hasSignature: Boolean(receivedSignature),
      secretConfigured: secrets.length > 0
    });
    return res.status(401).json({ status: false, message: 'Missing webhook authentication information' });
  }

  const timestampSeconds = /^\d+$/.test(timestamp) ? Number(timestamp) : Number.NaN;
  if (!Number.isSafeInteger(timestampSeconds) || Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > 300) {
    console.warn('[zenithpay-webhook] rejected - invalid or expired timestamp', { remoteIp });
    return res.status(401).json({ status: false, message: 'Invalid or expired webhook timestamp' });
  }

  const receivedBuffer = Buffer.from(receivedSignature, 'utf8');
  const signatureValid = secrets.some((candidate) => {
    const expectedBuffer = Buffer.from(crypto.createHmac('sha256', candidate).update(`${timestamp}.`).update(rawBody).digest('hex'), 'utf8');
    return receivedBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(receivedBuffer, expectedBuffer);
  });
  if (!signatureValid) {
    console.warn('[zenithpay-webhook] rejected - invalid signature', { remoteIp });
    return res.status(401).json({ status: false, message: 'Invalid webhook signature' });
  }

  let event: Record<string, any>;
  try {
    event = JSON.parse(rawBody.toString('utf8')) as Record<string, any>;
  } catch {
    return res.status(400).json({ status: false, message: 'Malformed JSON webhook' });
  }

  const status = zenithValue(event, ['status', 'payment_status', 'paymentStatus', 'transaction_status', 'transactionStatus', 'response_code']);
  const accountNumber = zenithValue(event, ['account_number', 'accountNumber', 'destination_account_number', 'destinationAccountNumber']);
  const reference = zenithValue(event, ['transactionReference', 'transaction_reference', 'paymentReference', 'payment_reference', 'transactionId', 'transaction_id', 'reference']);
  const amount = Number(zenithValue(event, ['amount', 'amount_paid', 'amountPaid', 'transaction_amount', 'transactionAmount']));

  if (!zenithSuccessful(status) || !accountNumber || !reference || !Number.isFinite(amount) || amount <= 0) {
    console.error('[zenithpay-webhook] event missing credit fields', {
      hasAccountNumber: Boolean(accountNumber),
      hasReference: Boolean(reference),
      status: status ?? null,
      amount: Number.isFinite(amount) ? amount : null
    });
    return res.status(422).json({ status: false, message: 'Webhook lacks verifiable payment details' });
  }

  try {
    const normalizedAccountNumber = String(accountNumber).trim();
    const providerReference = String(reference).trim();
    const amountKobo = BigInt(Math.round(amount * 100));
    const subscriptionTransferRef = `zenithpay:virtual-account:${providerReference}`;
    const alreadyRecordedTransfer = await prisma.partnerTransaction.findFirst({ where: {
      provider: 'zenithpay',
      providerRef: subscriptionTransferRef
    }, select: { id: true } });
    if (alreadyRecordedTransfer) return res.sendStatus(200);

    // Subscription-only dedicated accounts are retained on the pending
    // subscription ledger row, separate from the partner's normal funding
    // account. Match the exact account first so DVA callbacks can activate a
    // plan without accidentally treating that payment as wallet funding.
    const subscriptionAccounts = await prisma.partnerTransaction.findMany({
      where: {
        type: TransactionType.PARTNER_SUBSCRIPTION,
        provider: 'zenithpay',
        AND: [
          { metadata: { path: ['payment_method'], equals: 'dedicated_virtual_account' } },
          { metadata: { path: ['account_number'], equals: normalizedAccountNumber } }
        ]
      },
      orderBy: { createdAt: 'desc' },
      take: 20
    });
    const pendingSubscription = subscriptionAccounts.find((row) => row.status === TransactionStatus.PENDING);
    const subscriptionOwner = pendingSubscription ?? subscriptionAccounts[0];
    if (pendingSubscription?.amountKobo === amountKobo) {
      const completed = await completePartnerSubscriptionPayment(pendingSubscription.reference, {
        status: 'success',
        amount: Number(amountKobo) / 100,
        currency: 'NGN',
        providerReference: subscriptionTransferRef
      });
      if (completed.status === TransactionStatus.SUCCESS) return res.sendStatus(200);
      // Admin changed the assignment or another guard requested review. Do
      // not activate; record the received money as wallet funding instead.
    }
    if (subscriptionOwner) {
      await creditPartnerDirectDeposit({ reference: providerReference, amountKobo, partnerId: subscriptionOwner.partnerId, provider: 'zenithpay', channel: 'zenithpay_subscription_virtual_account' });
      return res.sendStatus(200);
    }
    const partner = await prisma.partner.findUnique({ where: { virtualAccountNumber: normalizedAccountNumber } });
    if (partner) {
      await creditPartnerDirectDeposit({ reference: providerReference, amountKobo, partnerId: partner.id, provider: 'zenithpay', channel: 'zenithpay_virtual_account' });
    } else {
      await creditDirectDepositByAccountNumber({ reference: providerReference, amountKobo, accountNumber: normalizedAccountNumber, provider: 'zenithpay', channel: 'zenithpay_virtual_account' });
    }
  } catch (error) {
    console.error('[zenithpay-webhook] failed to credit wallet', error);
    return res.status(500).json({ status: false, message: 'Webhook processing failed' });
  }

  return res.sendStatus(200);
});

/** ZenithPay PWT subscriptions use their own callback URL and signing token. */
webhookRoutes.get('/zenithpay/subscription', (_req, res) => {
  res.json({ status: true, webhook: 'zenithpay_subscription', ready: Boolean(env.ZENITHPAY_SUBSCRIPTION_WEBHOOK_SECRET ?? env.ZENITHPAY_SUBSCRIPTION_API_KEY), signature_required: true });
});

webhookRoutes.post('/zenithpay/subscription', async (req, res) => {
  const rawBody = req.body as Buffer;
  if (!Buffer.isBuffer(rawBody)) return res.status(400).json({ status: false, message: 'Raw webhook body is required' });
  const timestamp = req.header('x-zenithpay-timestamp')?.trim() ?? '';
  const receivedSignature = req.header('x-zenithpay-signature')?.trim() ?? '';
  // ZenithPay documents the Developer token as the callback signing token. A
  // distinct signing secret can be set, otherwise use the subscription token;
  // never fall back to DVA/funding credentials.
  const secret = env.ZENITHPAY_SUBSCRIPTION_WEBHOOK_SECRET ?? env.ZENITHPAY_SUBSCRIPTION_API_KEY;
  if (!timestamp || !receivedSignature || !secret) return res.status(401).json({ status: false, message: 'Missing subscription webhook authentication information' });
  const timestampSeconds = /^\d+$/.test(timestamp) ? Number(timestamp) : Number.NaN;
  if (!Number.isSafeInteger(timestampSeconds) || Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > 300) {
    return res.status(401).json({ status: false, message: 'Invalid or expired webhook timestamp' });
  }
  const expectedSignature = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  const receivedBuffer = Buffer.from(receivedSignature, 'utf8');
  const expectedBuffer = Buffer.from(expectedSignature, 'utf8');
  if (receivedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(receivedBuffer, expectedBuffer)) {
    return res.status(401).json({ status: false, message: 'Invalid webhook signature' });
  }
  let event: Record<string, any>;
  try { event = JSON.parse(rawBody.toString('utf8')) as Record<string, any>; }
  catch { return res.status(400).json({ status: false, message: 'Malformed JSON webhook' }); }
  // A signed callback is only a prompt to query ZenithPay's owned-order status
  // endpoint; its body never directly activates a subscription.
  const reference = String(zenithValue(event, ['order_id', 'orderId', 'order_no', 'orderNo', 'merchant_reference', 'merchantReference', 'transaction_id', 'transactionId', 'reference']) ?? '').trim();
  if (!reference) return res.status(400).json({ status: false, message: 'Subscription payment reference is required' });
  try {
    await reconcileZenithPaySubscriptionOrder(reference);
    return res.status(200).json({ status: true, received: true });
  } catch (error) {
    console.error('[zenithpay-subscription-webhook] reconciliation failed', error);
    return res.status(500).json({ status: false, message: 'Subscription payment reconciliation failed' });
  }
});

/**
 * Paystack webhook. Mounted in app.ts with express.raw() (NOT express.json()) ahead of
 * the global JSON parser, because the signature is computed over the exact raw request
 * body — parsing/re-serializing it first would make the signature check unreliable.
 */
webhookRoutes.post('/paystack', async (req, res) => {
  const signature = req.header('x-paystack-signature');
  if (!env.PAYSTACK_SECRET_KEY || !signature) {
    return res.status(400).json({ status: false, message: 'Missing signature' });
  }

  const rawBody = req.body as Buffer;
  const expectedSignature = crypto
    .createHmac('sha512', env.PAYSTACK_SECRET_KEY)
    .update(rawBody)
    .digest('hex');

  if (expectedSignature !== signature) {
    return res.status(401).json({ status: false, message: 'Invalid signature' });
  }

  const event = JSON.parse(rawBody.toString('utf8'));

  if (event.event === 'charge.success') {
    const reference = event.data?.reference as string | undefined;
    const channel = event.data?.channel as string | undefined;
    const customerCode = event.data?.customer?.customer_code as string | undefined;

    if (reference) {
      // Don't trust the webhook payload's amount/status directly — re-verify
      // server-to-server before crediting anything.
      const verified = await paystackService.verifyTransaction(reference);

      if (verified.status === 'success') {
        const existingPartnerFunding = await prisma.partnerTransaction.findUnique({ where: { reference } });
        const existingTransaction = await prisma.transaction.findUnique({ where: { reference } });

        if (existingPartnerFunding?.type === 'WALLET_FUNDING') {
          // Exact Transfer funding initiated from a partner dashboard.
          await creditPartnerFundingByReference(reference);
        } else if (existingTransaction) {
          // A funding attempt WE initiated — card charge (/wallet/fund) or a
          // Pay-with-Transfer dynamic account (/wallet/fund/dynamic) — already has
          // a PENDING row waiting for this exact reference. Credit it as before.
          const credited = await creditWalletByReference(reference);

          // If this funding attempt came from the WhatsApp bot's "fund" command
          // (tagged in metadata when the PENDING row was created — see
          // whatsapp-session.service.ts), let the same chat know it went through,
          // since the in-app push notification creditWalletByReference already
          // sent won't be seen by someone who paid entirely from WhatsApp.
          const metadata = credited.metadata as { channel?: string; whatsapp_phone?: string } | null;
          if (metadata?.channel === 'whatsapp' && metadata.whatsapp_phone) {
            await sendWhatsAppText(
              metadata.whatsapp_phone,
              `Payment received! NGN${(Number(credited.amountKobo) / 100).toFixed(2)} was added to your wallet. Reply "fund" to top up again, or pick a network to buy data.`
            );
          }
        } else if (customerCode && (channel === 'dedicated_nuban' || channel === 'bank_transfer')) {
          // No pending transaction exists for this reference, which means the
          // money arrived as a direct transfer into the user's permanent Dedicated
          // Virtual Account — out-of-band, not through any endpoint of ours. This
          // is the "just transfer to the account on your dashboard" flow. Credit
          // it on the fly, matched by the Paystack customer_code stored on the
          // user's record.
          const partner = await prisma.partner.findUnique({ where: { paystackCustomerCode: customerCode } });
          if (partner) {
            await creditPartnerDirectDeposit({ reference, amountKobo: BigInt(verified.amount), partnerId: partner.id, provider: 'paystack', channel });
          } else {
            await creditDirectDeposit({ reference, amountKobo: BigInt(verified.amount), customerCode, channel });
          }
        }
        // Any other charge.success with no matching transaction and no
        // recognizable channel/customer is ignored rather than guessed at.
      } else {
        await markFundingFailed(reference);
      }
    }
  }

  // Paystack expects a fast 200 regardless of whether we acted on the event type.
  res.sendStatus(200);
});

/**
 * KatPay webhook. Mounted under the same express.raw() as /paystack above (see
 * app.ts) — KatPay's X-Katpay-Signature, like Paystack's, is computed over the
 * exact raw request bytes, so it must be verified before any JSON parsing happens.
 *
 * Handles the two events relevant to wallet funding:
 *   - virtual_account.payment_received: money landed directly in a user's
 *     permanent KatPay virtual account (the "just transfer to the account on your
 *     dashboard" flow) — no pending transaction exists for this yet, matched by
 *     the account number instead.
 *   - transfer_payment.completed: confirms a one-time /wallet/fund/dynamic order
 *     initiated by us — a PENDING transaction already exists, matched by our own
 *     merchant_reference.
 * Both other event types (transaction.completed, payout.processed) are accepted
 * but currently no-ops — nothing in this app consumes them yet.
 */
webhookRoutes.post('/katpay', async (req, res) => {
  // Keep this first line deliberately cheap and non-sensitive: it tells us
  // whether KatPay is reaching Railway at all before signature/payload checks.
  console.log('[katpay-webhook] received', {
    contentType: req.header('content-type') ?? null,
    hasSignature: Boolean(req.header('x-katpay-signature')),
    hasTimestamp: Boolean(req.header('x-katpay-timestamp'))
  });
  const signature = req.header('x-katpay-signature');
  const timestamp = req.header('x-katpay-timestamp');
  const secretCandidates = katpayWebhookSecretCandidates();

  if (!secretCandidates.length || !signature || !timestamp) {
    console.warn('[katpay-webhook] rejected - missing required data', {
      hasSecret: secretCandidates.length > 0,
      hasSignatureHeader: Boolean(signature),
      hasTimestampHeader: Boolean(timestamp),
      contentType: req.header('content-type') ?? null
    });
    return res.status(400).json({ error: 'Missing required headers' });
  }

  // Reject stale signed deliveries so a captured valid webhook cannot be replayed.
  const parsedTimestamp = /^\d+$/.test(timestamp)
    ? Number(timestamp) * (timestamp.length <= 10 ? 1000 : 1)
    : Date.parse(timestamp);
  if (!Number.isFinite(parsedTimestamp) || Math.abs(Date.now() - parsedTimestamp) > 5 * 60_000) {
    console.warn('[katpay-webhook] rejected - stale or unparseable timestamp', {
      rawTimestamp: timestamp,
      parsedTimestamp: Number.isFinite(parsedTimestamp) ? new Date(parsedTimestamp).toISOString() : 'unparseable',
      serverNow: new Date().toISOString(),
      driftMs: Number.isFinite(parsedTimestamp) ? Date.now() - parsedTimestamp : null
    });
    return res.status(401).json({ error: 'Webhook timestamp is stale or invalid' });
  }

  const rawBody = req.body as Buffer;
  // If express.raw() didn't actually capture a Buffer (e.g. body-parsing was
  // skipped or something upstream consumed the stream first), rawBody would
  // be a plain object here - Buffer.isBuffer catches that case explicitly
  // instead of silently stringifying to "[object Object]" and failing HMAC
  // verification with no trace of why.
  if (!Buffer.isBuffer(rawBody)) {
    console.error('[katpay-webhook] rejected - request body was not captured as a raw Buffer', {
      bodyType: typeof rawBody,
      contentType: req.header('content-type') ?? null,
      contentLength: req.header('content-length') ?? null
    });
    return res.status(400).json({ error: 'Could not read request body' });
  }

  const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
  const signatureBuffer = Buffer.from(signature);
  const validProfiles = secretCandidates.flatMap(({ profile, secret }) => {
    const expectedBuffer = Buffer.from(crypto.createHmac('sha256', secret).update(signedPayload).digest('hex'));
    return signatureBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(signatureBuffer, expectedBuffer) ? [profile] : [];
  });
  const signatureValid = validProfiles.length > 0;

  if (!signatureValid) {
    // Never log the secret or the raw signature/body content here (both are
    // sensitive) - only lengths, which are enough to tell a length mismatch
    // (near-certainly a body-capture problem, see the Buffer.isBuffer check
    // above) apart from a same-length-but-wrong-bytes mismatch (a genuine
    // secret/algorithm mismatch with KatPay's dashboard config).
    console.error('[katpay-webhook] rejected - signature verification failed', {
      receivedSignatureLength: signatureBuffer.length,
      checkedSecretCount: secretCandidates.length,
      bodyByteLength: rawBody.length,
      usingProductSpecificSecrets: Boolean(env.KATPAY_FUNDING_WEBHOOK_SECRET || env.KATPAY_SUBSCRIPTION_WEBHOOK_SECRET)
    });
    return res.status(401).json({ error: 'Invalid signature' });
  }

  let event: any;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch (parseError) {
    console.error('[katpay-webhook] rejected - body is not valid JSON despite passing signature verification', {
      bodyPreview: rawBody.toString('utf8').slice(0, 200)
    });
    return res.status(400).json({ error: 'Malformed JSON body' });
  }

  // Static virtual-account webhooks use `event_type`, whereas KatPay's
  // documented pay-with-transfer callback uses `event`. Supporting both is
  // essential: otherwise completed dynamic transfers are acknowledged (200)
  // but never credited.
  const eventTypeRaw = event.event_type ?? event.event;
  const eventType = typeof eventTypeRaw === 'string' ? eventTypeRaw.trim().toLowerCase() : undefined;

  const signatureAllows = (profile: KatpayProfile) => validProfiles.includes(profile);

  try {
    // KatPay documents both names for a successful static-account deposit.
    // Some merchant accounts receive `transaction.completed` instead of the
    // more specific virtual-account event, so both must credit the same way.
    if (eventType === 'virtual_account.payment_received' || eventType === 'transaction.completed') {
      if (!signatureAllows('funding') && !signatureAllows('legacy')) return res.status(401).json({ error: 'Invalid signature for KatPay funding webhook' });
      const transaction = event.data?.transaction ?? {};
      const virtualAccount = event.data?.virtual_account ?? {};
      const orderStatus = normalizeKatpayStatus(transaction.order_status);
      // Trimmed defensively - a stray leading/trailing space here (from either
      // side) would otherwise cause a silent, permanent match failure below,
      // since `findFirst({ where: { virtualAccountNumber } })` is an exact
      // string match with no normalization of its own.
      // KatPay's examples use strings, but real bank/webhook serializers may
      // emit account numbers and references as numbers. Normalizing before
      // trimming avoids a runtime TypeError that previously prevented credit.
      const rawAccountNumber =
        virtualAccount.account_number ??
        virtualAccount.accountNumber ??
        event.data?.customer?.account_number;
      const accountNumber = rawAccountNumber == null ? undefined : String(rawAccountNumber).trim();
      const rawReference =
        transaction.reference ??
        transaction.order_no ??
        transaction.orderNo ??
        transaction.id;
      const reference = rawReference == null ? undefined : String(rawReference).trim();
      const rawAmountCents = transaction.order_amount_cents ?? transaction.amount_cents;
      const amountKobo =
        rawAmountCents != null
          ? BigInt(Math.round(Number(rawAmountCents)))
          : BigInt(Math.round(Number(transaction.order_amount ?? transaction.amount ?? 0) * 100));

      console.log(
        '[katpay-webhook] virtual_account.payment_received',
        JSON.stringify({ accountNumber, reference, orderStatus, amountKobo: amountKobo.toString() })
      );

      if (['SUCCESS', 'COMPLETED', 'PAID', '1', 'TRUE'].includes(orderStatus ?? '') && accountNumber && reference) {
        // Logged separately from the generic catch below, with the exact
        // accountNumber this webhook reported - if this throws
        // USER_NOT_FOUND_FOR_PAYMENT, compare the accountNumber in THIS log
        // line against the user's actual stored virtualAccountNumber
        // (Admin -> User Wallet Activity, or `SELECT id, "virtualAccountNumber"
        // FROM "User" WHERE "virtualAccountNumber" IS NOT NULL`) to confirm
        // whether it's a genuine mismatch (wrong/stale number saved at
        // provisioning time) versus some other failure entirely.
        try {
          const partner = await prisma.partner.findUnique({ where: { virtualAccountNumber: accountNumber } });
          if (partner) {
            await creditPartnerDirectDeposit({ reference, amountKobo, partnerId: partner.id, provider: 'katpay', channel: 'katpay_virtual_account' });
          } else {
            await creditDirectDepositByAccountNumber({ reference, amountKobo, accountNumber, provider: 'katpay', channel: 'katpay_virtual_account' });
          }
        } catch (creditError) {
          console.error(
            '[katpay-webhook] FAILED to credit virtual_account.payment_received',
            JSON.stringify({ accountNumber, reference, amountKobo: amountKobo.toString() }),
            creditError
          );
          throw creditError;
        }
      } else {
        console.warn(
          '[katpay-webhook] virtual_account.payment_received not credited - condition not met',
          JSON.stringify({
            accountNumber: accountNumber ?? null,
            reference: reference ?? null,
            orderStatus: orderStatus ?? null,
            reason: !accountNumber
              ? 'missing account_number in payload'
              : !reference
                ? 'missing reference/order_no in payload'
                : 'orderStatus not in accepted list'
          })
        );
      }
    } else if (eventType === 'transfer_payment.completed') {
      // NOTE: KatPay's published docs don't show this event's exact payload shape -
      // this reads the same field names the /v1/transfer-payments response itself
      // uses (merchant_reference/status), which is the most likely shape for the
      // webhook too. Confirm against a real delivered webhook once KatPay sends one
      // and adjust the paths below if it's nested differently.
      const payment = event.data?.transfer_payment ?? event.data ?? {};
      const reference = payment.merchant_reference as string | undefined;

      if (reference) {
        // Same "never trust the webhook payload alone" principle the /paystack
        // handler above follows - re-check directly with KatPay before crediting,
        // rather than trusting event.data.transfer_payment.status as-is. Needs the
        // KatPay uuid, which was stored in the pending Transaction's metadata when
        // /wallet/fund/dynamic created it (see payment-provider.service.ts).
        const partnerFunding = await prisma.partnerTransaction.findUnique({ where: { reference } });
        const pending = await prisma.transaction.findUnique({ where: { reference } });
        const metadata = (partnerFunding?.metadata ?? pending?.metadata) as { katpay_profile?: string } | null;
        const expectedProfile: KatpayProfile = partnerFunding?.type === TransactionType.PARTNER_SUBSCRIPTION
          ? (metadata?.katpay_profile === 'subscription' ? 'subscription' : 'legacy')
          : (metadata?.katpay_profile === 'funding' ? 'funding' : 'legacy');
        if (!signatureAllows(expectedProfile)) return res.status(401).json({ error: 'Invalid signature for KatPay payment webhook' });
        const uuid = ((partnerFunding?.metadata ?? pending?.metadata) as { provider_reference?: string } | null)?.provider_reference;

        if (uuid) {
          const verified = await katpayService.getTransferPaymentStatus(uuid, expectedProfile);
          // Accept both 'success' and 'completed' - see the comment on
          // KatpayTransferPayment['status'] in katpay.service.ts for why.
          if (verified.status === 'success' || verified.status === 'completed') {
            if (partnerFunding?.type === TransactionType.WALLET_FUNDING) await creditPartnerFundingByReference(reference);
            else if (partnerFunding?.type === TransactionType.PARTNER_SUBSCRIPTION) await completePartnerSubscriptionPayment(reference, verified);
            else if (pending) await creditWalletByReference(reference);
            else console.warn('[katpay-webhook] verified payment reference did not match a pending transaction', reference);
          } else if (verified.status === 'failed' || verified.status === 'expired') {
            if (partnerFunding?.type === TransactionType.PARTNER_SUBSCRIPTION) {
              await markPartnerSubscriptionPaymentFailed(reference, `KatPay payment ${verified.status}.`);
            } else if (partnerFunding?.type === TransactionType.WALLET_FUNDING || pending) {
              await markFundingFailed(reference);
            }
          }
          // Any other in-between status (e.g. 'processing') - do nothing, a later
          // webhook delivery or the /fund/verify fallback will resolve it.
        }
      }
    } else {
      // Anything else - including a real KatPay event whose exact name doesn't
      // match either branch above (typos, an undocumented alias, or a payload
      // shaped differently than the docs suggest) - falls through to here
      // completely silently otherwise: KatPay gets its 200 OK, sees the delivery
      // as successful, and never retries, while the deposit is never credited and
      // nothing in the logs ever points at why. Logging the FULL raw event the
      // first time an unrecognized one arrives is the only way to catch that
      // class of bug instead of chasing it blind from a user complaint alone.
      console.warn(
        '[katpay-webhook] unrecognized event_type/event - not credited',
        JSON.stringify({ eventType: eventType ?? null, event })
      );
    }
  } catch (error) {
    console.error('[katpay-webhook] failed to process event', eventType, error);
    // Return non-2xx for a genuine processing failure so KatPay retries delivery.
    return res.status(500).json({ error: 'Webhook processing failed' });
  }

  res.sendStatus(200);
});

/**
 * Resend contact.* webhook - the "pull" half of the Contacts/Audience sync
 * (see lib/resend-contacts.ts for the push half). Mounted under the same
 * express.raw() as the others (see app.ts): Resend signs the exact raw bytes
 * (Standard Webhooks: svix-id / svix-timestamp / svix-signature headers), so
 * the signature must be verified before any JSON parsing happens.
 *
 * contact.* events keep User/Partner.emailSubscribed (and resendContactId) in
 * step with what Resend reports - mainly so someone who unsubscribes on
 * Resend's side is skipped by the admin bulk email tool.
 *
 * email.* events update EmailDelivery.status for sends recorded by the admin
 * email composer (matched on Resend's email_id). opened/clicked/received and
 * the rest are acknowledged and ignored.
 */

webhookRoutes.post('/resend', async (req, res) => {
  if (!env.RESEND_API_KEY || !env.RESEND_WEBHOOK_SECRET) {
    return res.status(400).json({ status: false, message: 'Resend webhook is not configured' });
  }
  const id = req.header('svix-id');
  const timestamp = req.header('svix-timestamp');
  const signature = req.header('svix-signature');
  if (!id || !timestamp || !signature) {
    return res.status(400).json({ status: false, message: 'Missing signature headers' });
  }

  let event: WebhookEventPayload;
  try {
    event = new Resend(env.RESEND_API_KEY).webhooks.verify({
      payload: (req.body as Buffer).toString('utf8'),
      headers: { id, timestamp, signature },
      webhookSecret: env.RESEND_WEBHOOK_SECRET
    });
  } catch {
    return res.status(401).json({ status: false, message: 'Invalid signature' });
  }

  if (event.type.startsWith('email.')) {
    try {
      await applyResendEmailDeliveryEvent(event, id);
    } catch (error) {
      console.error('[resend-webhook] failed to record delivery event', event.type, error);
      return res.status(500).json({ error: 'Webhook processing failed' });
    }
    return res.sendStatus(200);
  }

  if (event.type !== 'contact.created' && event.type !== 'contact.updated' && event.type !== 'contact.deleted') {
    return res.sendStatus(200);
  }

  try {
    const contact = event.data;
    const email = contact.email.trim().toLowerCase();
    // audience_id tells us which table this contact belongs to; if it is
    // neither configured audience (or unset), fall back to matching by id/email
    // in both tables so a mis-set env var doesn't silently drop updates.
    const isCustomers = env.RESEND_AUDIENCE_CUSTOMERS_ID && contact.audience_id === env.RESEND_AUDIENCE_CUSTOMERS_ID;
    const isPartners = env.RESEND_AUDIENCE_PARTNERS_ID && contact.audience_id === env.RESEND_AUDIENCE_PARTNERS_ID;
    const where = { OR: [{ resendContactId: contact.id }, { email }] };
    const data =
      event.type === 'contact.deleted'
        ? { resendContactId: null }
        : { resendContactId: contact.id, emailSubscribed: !contact.unsubscribed };

    if (!isPartners) await prisma.user.updateMany({ where, data });
    if (!isCustomers) await prisma.partner.updateMany({ where, data });
  } catch (error) {
    console.error('[resend-webhook] failed to process event', event.type, error);
    // Non-2xx so Resend retries delivery.
    return res.status(500).json({ error: 'Webhook processing failed' });
  }

  res.sendStatus(200);
});

/**
 * One-time handshake Meta sends when you register this URL in the App Dashboard.
 * No body involved, so mounting under the raw-body parser above is harmless.
 */
webhookRoutes.get('/whatsapp', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && env.WHATSAPP_VERIFY_TOKEN && token === env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

/**
 * Inbound WhatsApp messages. Mounted under the same express.raw() as /paystack
 * above (see app.ts) because, exactly like Paystack, Meta's X-Hub-Signature-256
 * is computed over the exact raw request bytes - parsing first would make the
 * signature check unreliable.
 */
webhookRoutes.post('/whatsapp', async (req, res) => {
  const signatureHeader = req.header('x-hub-signature-256');
  if (!env.WHATSAPP_APP_SECRET || !signatureHeader) {
    return res.sendStatus(400);
  }

  const rawBody = req.body as Buffer;
  const expectedSignature =
    'sha256=' + crypto.createHmac('sha256', env.WHATSAPP_APP_SECRET).update(rawBody).digest('hex');

  if (
    signatureHeader.length !== expectedSignature.length ||
    !crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expectedSignature))
  ) {
    return res.sendStatus(401);
  }

  // Meta expects a fast 200 regardless of what we do with the payload, and retries
  // aggressively on non-2xx - respond immediately so a slow provider call downstream
  // can never cause a duplicate delivery on top of the idempotency key already in place.
  res.sendStatus(200);

  try {
    const payload = JSON.parse(rawBody.toString('utf8'));
    const entries = payload?.entry ?? [];

    for (const entry of entries) {
      for (const change of entry.changes ?? []) {
        const messages = change.value?.messages ?? [];
        for (const msg of messages) {
          const from = msg.from as string; // E.164 without a leading '+'
          const text: string =
            msg.text?.body ?? msg.button?.text ?? msg.interactive?.button_reply?.title ?? '';
          if (!from || !text) continue;

          const reply = await advanceSession(from, text, msg.id);
          await sendWhatsAppText(from, reply);
        }
      }
    }
  } catch (error) {
    console.error('[whatsapp-webhook] failed to process inbound message', error);
  }
});

async function sendWhatsAppText(to: string, body: string) {
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) {
    console.error('[whatsapp-webhook] WHATSAPP_TOKEN/WHATSAPP_PHONE_NUMBER_ID not configured, cannot reply');
    return;
  }

  const response = await fetch(
    `https://graph.facebook.com/v20.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body } })
    }
  );

  if (!response.ok) {
    console.error('[whatsapp-webhook] failed to send reply', response.status, await response.text());
  }
}
