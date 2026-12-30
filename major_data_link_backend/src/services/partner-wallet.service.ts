import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { nanoid } from 'nanoid';
import { koboToNaira, nairaToKobo } from '../lib/money.js';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/error.js';
import { resolvePartnerServicePrice } from './partner-service-pricing.service.js';
import { emailAdminsForManualRequest, isManualRequestSubmission } from './manual-request-admin-email.service.js';
import { notifyPartnerSafely } from './notification.service.js';
import { sendPartnerLowBalanceEmail } from '../lib/email.js';
import { env } from '../config/env.js';

function queuePartnerLowBalanceAlert(params: { partnerId: string; balanceKobo: bigint; reference?: string; subscriptionRenewalRequired?: boolean }) {
  const thresholdNaira = env.PARTNER_WALLET_LOW_BALANCE_THRESHOLD_NAIRA;
  const thresholdKobo = nairaToKobo(thresholdNaira);
  if (!params.subscriptionRenewalRequired && params.balanceKobo >= thresholdKobo) return;
  const balanceNaira = koboToNaira(params.balanceKobo);
  const dedupeKey = `${params.subscriptionRenewalRequired ? 'partner-subscription-expired' : 'partner-low-balance'}:${params.partnerId}:${new Date().toISOString().slice(0, 10)}`;
  void (async () => {
    const body = params.subscriptionRenewalRequired
      ? 'Your wallet balance is too low for the subscription service prices, so API access is paused. Pay the exact assigned subscription fee to reactivate your plan. Wallet funding is separate and is still needed to pay for service requests.'
      : `Your balance is ₦${balanceNaira.toLocaleString('en-NG', { minimumFractionDigits: 2 })}, below the ₦${thresholdNaira.toLocaleString('en-NG')} alert threshold. Requests that cost more than your available balance will be rejected before processing; low balance does not affect result accuracy.`;
    try {
      await prisma.partnerNotification.create({ data: {
        id: nanoid(), partnerId: params.partnerId, type: 'WALLET', title: params.subscriptionRenewalRequired ? 'Subscription paused: wallet balance is too low' : 'Your API wallet balance is low', body, dedupeKey,
        data: { ...(params.reference ? { reference: params.reference } : {}), balance: balanceNaira, threshold: thresholdNaira, action_url: params.subscriptionRenewalRequired ? '/partner-dashboard?view=subscriptions' : '/partner-dashboard?view=wallet' }
      } });
    } catch (error) {
      const existingAlert = await prisma.partnerNotification.findUnique({ where: { dedupeKey }, select: { id: true } });
      if (existingAlert) return;
      throw error;
    }
    const partner = await prisma.partner.findUnique({ where: { id: params.partnerId }, select: { email: true, businessName: true } });
    if (!partner) return;
    const emailResult = await sendPartnerLowBalanceEmail({ ...partner, balanceNaira, thresholdNaira });
    if (!emailResult.sent) console.warn('[partner-wallet] low-balance email was not accepted', JSON.stringify({ partnerId: params.partnerId, error: emailResult.error }));
  })().catch((error) => console.error('[partner-wallet] low-balance notification failed', params.partnerId, error));
}

async function expireSubscriptionIfWalletCannotCoverAnyFixedService(partnerId: string, balanceKobo: bigint, reference?: string) {
  const partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: { subscriptionPlanId: true } });
  if (!partner?.subscriptionPlanId) return false;
  const plan = await prisma.partnerSubscriptionPlan.findUnique({ where: { id: partner.subscriptionPlanId }, select: {
    serviceRules: { where: { isEnabled: true }, select: { unitPriceKobo: true } }
  } });
  const minimumFixedServicePrice = plan?.serviceRules.map((rule) => rule.unitPriceKobo)
    .filter((price): price is bigint => price !== null && price > 0n)
    .sort((a, b) => a < b ? -1 : a > b ? 1 : 0)[0] ?? 1n;
  if (balanceKobo >= minimumFixedServicePrice) return false;
  const changed = await prisma.partner.updateMany({ where: { id: partnerId, subscriptionPlanId: partner.subscriptionPlanId }, data: {
    subscriptionPlanId: null,
    pendingSubscriptionPlanId: partner.subscriptionPlanId,
    subscriptionActivatedAt: null
  } });
  if (changed.count) queuePartnerLowBalanceAlert({ partnerId, balanceKobo, reference, subscriptionRenewalRequired: true });
  return changed.count > 0;
}

export async function debitPartnerWallet(input: {
  partnerId: string;
  amount: number;
  type: TransactionType;
  description: string;
  metadata: Prisma.InputJsonValue;
  idempotencyKey: string;
  /** Our own upstream cost, captured up front when known (e.g. Techhub's
   * providerCostKobo for verification services) - see PartnerTransaction.
   * costKobo's doc-comment in schema.prisma. Omit when unknown; the
   * eventual success path can still set it later via completePartnerPurchase. */
  costKobo?: bigint;
}) {
  const existing = await prisma.partnerTransaction.findUnique({
    where: { partnerId_idempotencyKey: { partnerId: input.partnerId, idempotencyKey: input.idempotencyKey } }
  });
  if (existing) return { transaction: existing, reused: true };

  const metadata = (input.metadata as Record<string, unknown> | null) ?? {};
  let priceService = typeof metadata.service === 'string' ? metadata.service : null;
  if (priceService === 'IPE_CLEARANCE' && typeof metadata.ipe_type === 'string') {
    const ipeServiceByType: Record<string, string> = {
      get_old_tracking_id: 'IPE_CLEARANCE_GET_OLD_TRACKING_ID',
      inprocessing_error: 'IPE_CLEARANCE_INPROCESSING_ERROR',
      tracking_is_being_processed: 'IPE_CLEARANCE_TRACKING_IS_BEING_PROCESSED',
      modification_ipe: 'IPE_CLEARANCE_MODIFICATION_IPE',
      hit_blocked: 'IPE_CLEARANCE_HIT_BLOCKED'
    };
    priceService = ipeServiceByType[metadata.ipe_type] ?? priceService;
  }
  const chargedAmount = priceService
    ? await resolvePartnerServicePrice(input.partnerId, priceService, input.amount)
    : input.amount;
  const amountKobo = nairaToKobo(chargedAmount);
  const transactionMetadata = {
    ...metadata,
    ...(typeof metadata.unit_price === 'number' ? { unit_price: chargedAmount } : {}),
    ...(priceService ? { pricing_service: priceService } : {})
  } as Prisma.InputJsonValue;
  let result: { transaction: Awaited<ReturnType<typeof prisma.partnerTransaction.findUniqueOrThrow>>; reused: boolean };
  try {
    result = await prisma.$transaction(async (tx) => {
      const replay = await tx.partnerTransaction.findUnique({
        where: { partnerId_idempotencyKey: { partnerId: input.partnerId, idempotencyKey: input.idempotencyKey } }
      });
      if (replay) return { transaction: replay, reused: true };

      const partner = await tx.partner.findUnique({ where: { id: input.partnerId } });
      if (!partner || partner.status !== 'ACTIVE') throw new ApiError(403, 'Partner account is not active', 'PARTNER_SUSPENDED');
      if (partner.walletBalanceKobo < amountKobo) {
        throw new ApiError(400, 'Insufficient partner wallet balance', 'INSUFFICIENT_BALANCE');
      }
      const balanceAfterKobo = partner.walletBalanceKobo - amountKobo;
      await tx.partner.update({ where: { id: partner.id }, data: { walletBalanceKobo: balanceAfterKobo } });
      const transaction = await tx.partnerTransaction.create({
        data: {
          partnerId: partner.id,
          type: input.type,
          amountKobo,
          balanceBeforeKobo: partner.walletBalanceKobo,
          balanceAfterKobo,
          reference: `MDL-${Date.now()}-${nanoid(8).toUpperCase()}`,
          idempotencyKey: input.idempotencyKey,
          description: input.description,
          metadata: transactionMetadata,
          ...(input.costKobo !== undefined ? { costKobo: input.costKobo } : {})
        }
      });
      return { transaction, reused: false };
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      // Wallet operations are short, but should tolerate brief pool contention
      // instead of failing immediately before the provider is called.
      maxWait: 10_000,
      timeout: 15_000
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'INSUFFICIENT_BALANCE') {
      try {
        const partner = await prisma.partner.findUnique({ where: { id: input.partnerId }, select: { walletBalanceKobo: true, subscriptionPlanId: true } });
        if (partner) {
          const subscriptionRenewalRequired = Boolean(partner.subscriptionPlanId);
          if (partner.subscriptionPlanId) {
            await prisma.partner.updateMany({ where: { id: input.partnerId, subscriptionPlanId: partner.subscriptionPlanId }, data: {
              subscriptionPlanId: null,
              pendingSubscriptionPlanId: partner.subscriptionPlanId,
              subscriptionActivatedAt: null
            } });
          }
          queuePartnerLowBalanceAlert({ partnerId: input.partnerId, balanceKobo: partner.walletBalanceKobo, subscriptionRenewalRequired });
        }
      } catch (lookupError) {
        console.error('[partner-wallet] could not check low balance after rejected request', input.partnerId, lookupError);
      }
    }
    throw error;
  }
  if (!result.reused && isManualRequestSubmission({ type: result.transaction.type, provider: result.transaction.provider, metadata: result.transaction.metadata })) {
    const transaction = result.transaction;
    void notifyPartnerSafely({
      partnerId: transaction.partnerId,
      type: 'TRANSACTION',
      title: 'Manual request received',
      body: `We received your ${transaction.description} request. Reference: ${transaction.reference}. Our team will review it and update you.`,
      data: { transactionId: transaction.id, reference: transaction.reference, status: 'pending' }
    });
    void emailAdminsForManualRequest({ source: 'Partner', requesterId: transaction.partnerId, reference: transaction.reference, type: transaction.type,
      description: transaction.description, createdAt: transaction.createdAt, amountKobo: transaction.amountKobo, metadata: transaction.metadata });
  }
  const lowBalanceThresholdKobo = nairaToKobo(env.PARTNER_WALLET_LOW_BALANCE_THRESHOLD_NAIRA);
  if (!result.reused && result.transaction.balanceAfterKobo < lowBalanceThresholdKobo) {
    queuePartnerLowBalanceAlert({ partnerId: result.transaction.partnerId, balanceKobo: result.transaction.balanceAfterKobo, reference: result.transaction.reference });
  }
  return result;
}

export async function completePartnerPurchase(
  transactionId: string,
  provider: string,
  providerRef?: string,
  /** Our own upstream cost, when known - see PartnerTransaction.costKobo's
   * doc-comment in schema.prisma. Recorded to the Provider Ledger here so
   * every success path (data/airtime purchase, verification slip, async
   * ticket resolution) keeps it accurate with a single call site, instead
   * of each caller needing to remember to do it separately. */
  costKobo?: bigint,
  fulfillment?: Record<string, unknown>,
  statusMetadata?: Record<string, unknown>,
  allowProcessing = false
) {
  // The provider has already completed this lookup. Persist that fact with one
  // conditional UPDATE instead of opening an interactive transaction, which
  // can fail to start under pool pressure and leave a paid request PENDING.
  let transaction: Awaited<ReturnType<typeof prisma.partnerTransaction.findUniqueOrThrow>> | undefined;
  let changed = false;
  let lastError: unknown;
  const completableStatuses: TransactionStatus[] = allowProcessing
    ? [TransactionStatus.PENDING, TransactionStatus.PROCESSING]
    : [TransactionStatus.PENDING];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const current = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transactionId } });
      if (current.status === TransactionStatus.SUCCESS) {
        transaction = current;
        break;
      }
      if (!completableStatuses.includes(current.status)) {
        throw new ApiError(409, 'This transaction has already been reversed and cannot be completed.', 'TRANSACTION_ALREADY_FINALIZED');
      }
      const existingMetadata = (current.metadata as Record<string, unknown> | null) ?? {};
      const claim = await prisma.partnerTransaction.updateMany({
        where: { id: transactionId, status: { in: completableStatuses } },
        data: {
          status: TransactionStatus.SUCCESS,
          provider,
          providerRef: providerRef ?? null,
          metadata: { ...existingMetadata, ...(statusMetadata ?? {}), ...(fulfillment ? { fulfillment } : {}), delivery_state: 'queued' } as Prisma.InputJsonValue,
          ...(costKobo !== undefined ? { costKobo } : {})
        }
      });
      if (claim.count > 0) {
        transaction = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transactionId } });
        changed = true;
        break;
      }
      // A competing completion/reversal won the status transition. Read its
      // committed state before deciding whether this caller can return.
      const latest = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transactionId } });
      if (latest.status === TransactionStatus.SUCCESS) {
        transaction = latest;
        break;
      }
      if (!completableStatuses.includes(latest.status)) {
        throw new ApiError(409, 'This transaction has already been reversed and cannot be completed.', 'TRANSACTION_ALREADY_FINALIZED');
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      lastError = error;
      if (attempt === 2) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
  }
  if (!transaction) {
    if (lastError) throw lastError;
    throw new ApiError(503, 'Could not persist the completed provider response. Please retry using the same idempotency key.', 'VERIFICATION_RESULT_SAVE_FAILED');
  }
  if (transaction.status === TransactionStatus.SUCCESS) {
    try {
      await expireSubscriptionIfWalletCannotCoverAnyFixedService(transaction.partnerId, transaction.balanceAfterKobo, transaction.reference);
    } catch (error) {
      console.error('[partner-subscription] could not update low-balance subscription state', transaction.reference, error);
    }
  }
  if (!changed) return transaction;
  // Persist the financial result before queueing its notification. A webhook
  // outbox error must not roll back a completed partner request and leave it
  // looking pending (the refund/decline path is a separate transaction).
  // The transaction is already terminal before any delivery side effects run.
  // Keep the provider response path short; the webhook worker recovers terminal
  // transactions that did not get an outbox row after a process restart.
  void import('./partner-webhook.service.js')
    .then(async ({ enqueuePartnerTransactionWebhook, deliverDuePartnerWebhooks }) => {
      await enqueuePartnerTransactionWebhook(transaction);
      return deliverDuePartnerWebhooks(1);
    })
    .catch((error) => console.error('[partner-webhooks] completed transaction saved but success event could not be queued', transaction.id, error));
  if (costKobo !== undefined && costKobo > 0n) {
    void import('./provider-ledger.service.js')
      .then(({ recordProviderDebit }) => recordProviderDebit({
        provider,
        amountKobo: costKobo,
        relatedTransactionId: transaction.id,
        description: `${transaction.description} (partner API)`
      }))
      .catch((error) => console.error('[provider-ledger] failed to record debit for', transaction.id, error));
  }
  return transaction;
}

export async function reversePartnerPurchase(transactionId: string, message: string) {
  const transaction = await prisma.$transaction(async (tx) => {
    const original = await tx.partnerTransaction.findUniqueOrThrow({ where: { id: transactionId } });
    if (original.status !== TransactionStatus.PENDING && original.status !== TransactionStatus.PROCESSING) return original;
    const existingMetadata = (original.metadata as Record<string, unknown> | null) ?? {};
    const claim = await tx.partnerTransaction.updateMany({ where: { id: original.id, status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] } }, data: {
      status: TransactionStatus.REVERSED,
      metadata: { ...existingMetadata, failure_reason: message, failed_at: new Date().toISOString() } as Prisma.InputJsonValue
    } });
    if (claim.count === 0) return tx.partnerTransaction.findUniqueOrThrow({ where: { id: original.id } });
    const partner = await tx.partner.findUniqueOrThrow({ where: { id: original.partnerId } });
    const balanceAfterKobo = partner.walletBalanceKobo + original.amountKobo;
    await tx.partner.update({ where: { id: partner.id }, data: { walletBalanceKobo: balanceAfterKobo } });
    // Keep the reason on the original API call, not only on the separate
    // REFUND entry. The partner's transaction-history endpoint can then
    // explain exactly why a request failed without exposing provider raw data.
    const reversed = await tx.partnerTransaction.findUniqueOrThrow({ where: { id: original.id } });
    await tx.partnerTransaction.create({
      data: {
        partnerId: original.partnerId,
        type: TransactionType.REFUND,
        status: TransactionStatus.SUCCESS,
        amountKobo: original.amountKobo,
        balanceBeforeKobo: partner.walletBalanceKobo,
        balanceAfterKobo,
        reference: `${original.reference}-R`,
        idempotencyKey: `refund:${original.id}`,
        description: `Refund for ${original.reference}: ${message}`,
        metadata: { original_reference: original.reference }
      }
    });
    return {
      ...original,
      status: TransactionStatus.REVERSED,
      balanceAfterKobo,
      metadata: { ...existingMetadata, failure_reason: message }
    };
  }, {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    maxWait: 10_000,
    timeout: 15_000
  });
  if (transaction.status === TransactionStatus.REVERSED) {
    // Keep the wallet reversal transaction short. The webhook worker also
    // scans terminal transactions whose outbox event is missing.
    void import('./partner-webhook.service.js')
      .then(async ({ enqueuePartnerTransactionWebhook, deliverDuePartnerWebhooks }) => {
        await enqueuePartnerTransactionWebhook(transaction);
        return deliverDuePartnerWebhooks(1);
      })
      .catch((error) => console.error('[partner-webhooks] reversal delivery attempt failed', error));
  }
  return transaction;
}

export function partnerTransactionResponse(tx: { reference: string; status: TransactionStatus; amountKobo: bigint; balanceAfterKobo: bigint; type: TransactionType; createdAt: Date; metadata?: unknown }) {
  const metadata = (tx.metadata as Record<string, unknown> | null) ?? {};
  const failureReason = typeof metadata.failure_reason === 'string'
    ? metadata.failure_reason
    : typeof (metadata.reconciliation as Record<string, unknown> | undefined)?.note === 'string'
      ? (metadata.reconciliation as Record<string, unknown>).note as string
      : null;
  return {
    reference: tx.reference,
    status: tx.status.toLowerCase(),
    type: tx.type.toLowerCase(),
    amount: koboToNaira(tx.amountKobo),
    balance_after: koboToNaira(tx.balanceAfterKobo),
    created_at: tx.createdAt.toISOString(),
    // Present only for a failed/reversed API call. This makes error handling
    // possible for partners polling /transactions after an async request.
    failure_reason: failureReason
  };
}

/**
 * Admin-facing manual credit/debit for a Partner's prepaid wallet - e.g. a
 * bank transfer a partner made outside their virtual account, or a
 * goodwill/negotiated adjustment. Mirrors manualWalletAdjustment() in
 * wallet.service.ts (the same tool for ordinary Users) as closely as
 * possible: same debit-guard-via-updateMany pattern to avoid a
 * check-then-act race under concurrent requests, same
 * TransactionType.MANUAL_ADJUSTMENT categorisation, same
 * before/after-balance bookkeeping on the ledger row.
 */
export async function manualPartnerWalletAdjustment(params: {
  partnerId: string;
  direction: 'credit' | 'debit';
  amount: number;
  reason: string;
  adminId: string;
}) {
  const amountKobo = nairaToKobo(params.amount);

  return prisma.$transaction(
    async (tx) => {
      const before = await tx.partner.findUnique({ where: { id: params.partnerId } });
      if (!before) throw new ApiError(404, 'Partner not found', 'PARTNER_NOT_FOUND');

      let after;
      if (params.direction === 'debit') {
        const updateResult = await tx.partner.updateMany({
          where: { id: params.partnerId, walletBalanceKobo: { gte: amountKobo } },
          data: { walletBalanceKobo: { decrement: amountKobo } }
        });
        if (updateResult.count === 0) {
          throw new ApiError(402, 'Insufficient partner wallet balance for this debit', 'INSUFFICIENT_BALANCE');
        }
        after = await tx.partner.findUniqueOrThrow({ where: { id: params.partnerId } });
      } else {
        after = await tx.partner.update({
          where: { id: params.partnerId },
          data: { walletBalanceKobo: { increment: amountKobo } }
        });
      }

      const transaction = await tx.partnerTransaction.create({
        data: {
          partnerId: params.partnerId,
          type: TransactionType.MANUAL_ADJUSTMENT,
          status: TransactionStatus.SUCCESS,
          amountKobo,
          balanceBeforeKobo: before.walletBalanceKobo,
          balanceAfterKobo: after.walletBalanceKobo,
          reference: `MDL-ADJ-${Date.now()}-${nanoid(8).toUpperCase()}`,
          // Manual admin adjustments have no natural client-supplied
          // idempotency key (unlike an API-driven purchase) - a fresh
          // random one per adjustment satisfies the (partnerId,
          // idempotencyKey) unique constraint without risking a collision.
          idempotencyKey: `manual-adjustment:${nanoid(16)}`,
          description: `Manual ${params.direction} by admin: ${params.reason}`,
          metadata: { adminId: params.adminId, direction: params.direction, reason: params.reason }
        }
      });

      return { transaction, balanceAfter: after.walletBalanceKobo };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
  );
}

/**
 * "API calls" for a partner = PartnerTransaction rows - every commercial
 * /api/v1 purchase (data, airtime, verification, result-pin, etc.) debits
 * the partner's wallet through debitPartnerWallet() and leaves exactly one
 * row behind, so counting rows is counting calls. Manual admin credits/
 * debits (MANUAL_ADJUSTMENT) and refunds also land in this same table, so
 * "total_spend" here - like the Partner Portal's own /summary endpoint this
 * was extracted from - is the sum of every SUCCESS row's amount, not
 * strictly limited to genuine API purchases. Keeping that one shared
 * definition (rather than a stricter one just for admin) is deliberate: the
 * admin lookup page and the partner's own portal dashboard must always
 * agree on these numbers, or a partner and an admin looking at the same
 * account at the same time would see different totals and neither could
 * trust either one.
 */
export async function getPartnerActivitySummary(partnerId: string) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  // Funding, manual adjustments and the refund ledger record are wallet
  // movements, not API calls. A reversed purchase remains one failed call.
  const apiCallWhere = { partnerId, type: { notIn: [TransactionType.WALLET_FUNDING, TransactionType.REFUND, TransactionType.MANUAL_ADJUSTMENT, TransactionType.PARTNER_SUBSCRIPTION] } };
  const [todayCalls, totalCalls, successAgg, successfulCalls, failedCalls] = await Promise.all([
    prisma.partnerTransaction.count({ where: { ...apiCallWhere, createdAt: { gte: startOfToday } } }),
    prisma.partnerTransaction.count({ where: apiCallWhere }),
    prisma.partnerTransaction.aggregate({ where: { ...apiCallWhere, status: TransactionStatus.SUCCESS }, _sum: { amountKobo: true } }),
    prisma.partnerTransaction.count({ where: { ...apiCallWhere, status: TransactionStatus.SUCCESS } }),
    prisma.partnerTransaction.count({ where: { ...apiCallWhere, status: { in: [TransactionStatus.FAILED, TransactionStatus.REVERSED] } } })
  ]);

  return {
    todayCalls,
    totalCalls,
    totalSpend: koboToNaira(successAgg._sum.amountKobo ?? 0n),
    successfulCalls,
    failedCalls
  };
}
