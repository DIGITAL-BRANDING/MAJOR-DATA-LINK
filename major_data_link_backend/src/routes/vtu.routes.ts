import { Router, type Request } from 'express';
import { nanoid } from 'nanoid';
import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { z } from 'zod';
import { koboToNaira } from '../lib/money.js';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/error.js';
import { pinField, requirePinConfirmation } from '../lib/require-pin.js';
import { providerService, type ProviderPurchaseInput } from '../services/provider.service.js';
import * as bilalsadasub from '../services/bilalsadasub.service.js';
import * as vtpass from '../services/vtpass.service.js';
import { getPricingSettings } from '../services/pricing-settings.service.js';
import type { NormalizedProviderResponse } from '../services/provider-types.js';
import { debitWallet, refundWallet } from '../services/wallet.service.js';
import { recordProviderDebit } from '../services/provider-ledger.service.js';
import { awardReferralCommission } from '../services/referral.service.js';
import { flagPendingReconciliation } from '../services/provider-reconciliation.service.js';
import { requireServiceActive } from '../lib/service-status.js';
import { enqueueUserNotificationDelivery } from '../services/notification-delivery.service.js';

export const vtuRoutes = Router();

vtuRoutes.use(requireAuth);

function idempotencyKeyFrom(req: Request) {
  const header = req.header('Idempotency-Key');
  return header && header.trim().length > 0 ? header.trim() : undefined;
}

/**
 * Which upstream handles data/airtime right now - PricingSettings.
 * dataAirtimeProvider, admin-editable at /admin/bulk-pricing, read fresh on
 * every call so a switch takes effect immediately with no redeploy. Falls
 * back to 'alrahuz' for any unrecognized value rather than throwing, so a
 * bad/blank DB value can never take purchasing down entirely.
 */
async function activeDataAirtimeProvider(): Promise<'alrahuz' | 'bilalsadasub' | 'vtpass'> {
  const settings = await getPricingSettings();
  return settings.dataAirtimeProvider === 'bilalsadasub' || settings.dataAirtimeProvider === 'vtpass' ? settings.dataAirtimeProvider : 'alrahuz';
}

async function defaultDataPlanProvider(): Promise<'alrahuz' | 'bilalsadasub' | 'vtpass'> {
  const settings = await getPricingSettings();
  const preferred = settings.dataAirtimeProvider === 'bilalsadasub' || settings.dataAirtimeProvider === 'vtpass' ? settings.dataAirtimeProvider : 'alrahuz';
  const enabled = (provider: 'alrahuz' | 'bilalsadasub' | 'vtpass') => provider === 'alrahuz' ? settings.flexyDataEnabled : provider === 'bilalsadasub' ? settings.promoDataEnabled : settings.speedyDataEnabled && vtpass.isConfigured();
  if (enabled(preferred)) return preferred;
  const fallback = (['alrahuz', 'bilalsadasub', 'vtpass'] as const).find(enabled);
  if (!fallback) throw new ApiError(503, 'Data and airtime services are temporarily unavailable.', 'DATA_PROVIDERS_UNAVAILABLE');
  return fallback;
}

/**
 * Resolves the plan source requested by the customer UI and rejects it when
 * the admin has disabled that choice. Legacy callers without an explicit
 * provider use the configured default when available, then the first enabled
 * source.
 */
async function resolveDataProvider(explicit?: string): Promise<'alrahuz' | 'bilalsadasub' | 'vtpass'> {
  const provider = explicit === 'alrahuz' || explicit === 'bilalsadasub' || explicit === 'vtpass' ? explicit : await defaultDataPlanProvider();
  const settings = await getPricingSettings();
  const isEnabled = provider === 'alrahuz' ? settings.flexyDataEnabled : provider === 'bilalsadasub' ? settings.promoDataEnabled : settings.speedyDataEnabled && vtpass.isConfigured();
  if (!isEnabled) throw new ApiError(503, 'This data plan source is currently not available.', 'DATA_PROVIDER_DISABLED');
  return provider;
}

/**
 * Shared purchase flow for anything that debits the wallet then calls the provider
 * (data, airtime, and later electricity/cable). Handles:
 *  - idempotent replay: if this request was already processed, return the cached result
 *    instead of debiting/calling the provider again
 *  - refund on provider failure: the debit always happens first (so balance can never go
 *    negative if the provider call times out mid-flight), and is reversed if the provider
 *    reports failure
 */
export async function processProviderPurchase(params: {
  userId: string;
  amount: number;
  type: TransactionType;
  description: string;
  metadata: Prisma.InputJsonValue;
  idempotencyKey?: string;
  provider: 'alrahuz' | 'bilalsadasub' | 'vtpass';
  /**
   * Our best-known cost basis at debit time (e.g. plan.providerAmount for
   * data). Omit for purchase types with no config-based cost available up
   * front (airtime) - `provider.costKobo`, the ACTUAL cost the provider's
   * response reports, always wins over this estimate on success; this is
   * only what gets stored if that actual figure isn't available. See the
   * costKobo doc-comment on debitWallet() in wallet.service.ts.
   */
  costKobo?: bigint;
  callProvider: (reference: string) => Promise<NormalizedProviderResponse>;
}) {
  const debit = await debitWallet({
    userId: params.userId,
    amount: params.amount,
    type: params.type,
    description: params.description,
    metadata: params.metadata,
    idempotencyKey: params.idempotencyKey,
    costKobo: params.costKobo
  });

  // Replaying a request we've already fully handled (success, failed+refunded, or reversed) —
  // don't call the provider again, just return what happened last time.
  if (debit.reused && debit.transaction.status !== TransactionStatus.PENDING) {
    return {
      status: debit.transaction.status === TransactionStatus.SUCCESS ? ('success' as const) : false,
      message: 'Transaction already processed',
      reference: debit.reference,
      transactionId: debit.transaction.id,
      balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo)
    };
  }

  let provider: NormalizedProviderResponse;
  if (debit.reused) {
    const previous = debit.transaction.metadata as Record<string, unknown> | null;
    const metadataTicket = typeof previous?.ticket_id === 'string' ? previous.ticket_id.trim() : '';
    const providerTicket = debit.transaction.providerRef?.trim() ?? '';
    const ticketId = metadataTicket && !/^(?:RECONCILE|HUBBU-RECONCILE)-/i.test(metadataTicket)
      ? metadataTicket
      : providerTicket && providerTicket !== debit.reference && !/^(?:RECONCILE|HUBBU-RECONCILE)-/i.test(providerTicket) ? providerTicket : '';
    if (ticketId) {
      return { status: false as const, pending: true, message: 'Your request is being processed by the provider.', reference: debit.reference, transactionId: debit.transaction.id, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
    }
    provider = { status: false, message: 'The provider did not return a ticket or completed result; your payment has been refunded.' };
  } else {
    try { provider = await params.callProvider(debit.reference); }
    catch (error) {
      provider = { status: false, message: error instanceof Error ? error.message : 'The provider could not complete the request.' };
    }
  }

  if (provider.status) {    const finalCostKobo = provider.costKobo ?? params.costKobo;

    await prisma.$transaction(async (tx) => {
      const current = await tx.transaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
      const metadata = (current.metadata as Record<string, unknown> | null) ?? {};
      const updated = await tx.transaction.update({ where: { id: current.id }, data: {
        status: TransactionStatus.SUCCESS,
        provider: params.provider,
        providerRef: provider.providerRef ?? null,
        metadata: { ...metadata, fulfillment: { state: 'complete', message: provider.message ?? 'Transaction processed', raw: provider.raw ?? null, recordedAt: new Date().toISOString() } } as Prisma.InputJsonValue,
        ...(provider.costKobo !== undefined ? { costKobo: provider.costKobo } : {})
      } });
      const notification = await tx.notification.upsert({
        where: { dedupeKey: `purchase:${current.id}:success` },
        create: { id: nanoid(), userId: current.userId, type: 'TRANSACTION', title: `${current.description} completed`, body: provider.message ?? `Your purchase is complete. Reference: ${current.reference}`, data: { transactionId: current.id, reference: current.reference, status: 'success' }, dedupeKey: `purchase:${current.id}:success` },
        update: {}
      });
      await enqueueUserNotificationDelivery(tx, notification.id);
      return updated;
    });

    // Best-effort - never blocks a successful purchase response. Only
    // recorded when a real cost figure exists (see recordProviderDebit's
    // own no-op-on-null-ish-amount guard) - an unknown-cost purchase must
    // never appear as a free (zero-cost) debit on the provider ledger.
    if (finalCostKobo !== undefined) {
      await recordProviderDebit({
        provider: params.provider,
        amountKobo: finalCostKobo,
        relatedTransactionId: debit.transaction.id,
        description: params.description
      }).catch((error) => {
        console.error('[provider-ledger] failed to record debit for', debit.transaction.id, error);
      });
    }

    // Best-effort by design (see the function's own doc comment) - never
    // throws, so it can't turn a successful purchase into a failed response.
    await awardReferralCommission({
      buyerId: params.userId,
      purchaseAmountKobo: debit.transaction.amountKobo,
      sourceTransactionId: debit.transaction.id
    });

    return {
      status: 'success' as const,
      message: provider.message ?? 'Transaction processed',
      reference: debit.reference,
      transactionId: debit.transaction.id,
      balanceAfter: debit.balanceAfter
    };
  }

  // Only a provider-issued ticket can keep an automatic purchase pending.
  const providerTicket = provider.providerRef?.trim();
  if (provider.pending && providerTicket && !/^(?:RECONCILE|HUBBU-RECONCILE)-/i.test(providerTicket)) {
    const metadata = (debit.transaction.metadata as Record<string, unknown> | null) ?? {};
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      provider: params.provider,
      providerRef: providerTicket,
      metadata: { ...metadata, ticket_id: providerTicket, provider_outcome: 'pending' } as Prisma.InputJsonValue
    } });
    await flagPendingReconciliation({ transactionId: debit.transaction.id, provider: params.provider, providerRef: providerTicket, providerMessage: provider.message, rawStatus: provider.raw ?? null });
    return { status: false as const, pending: true, message: 'Your request is being processed by the provider.', reference: debit.reference, transactionId: debit.transaction.id, balanceAfter: debit.balanceAfter };
  }
  if (provider.pending) provider = { ...provider, pending: false, message: 'The provider did not return a ticket or completed result; your payment has been refunded.' };

  // Provider failed: reverse the debit so the user isn't charged for nothing.
  await prisma.transaction.update({
    where: { id: debit.transaction.id },
    data: {
      status: TransactionStatus.FAILED,
      provider: params.provider,
      providerRef: provider.providerRef ?? null,
      metadata: { ...((debit.transaction.metadata as Record<string, unknown> | null) ?? {}),
        fulfillment: { state: 'failed', message: provider.message ?? 'Provider rejected transaction', raw: provider.raw ?? null, recordedAt: new Date().toISOString() }
      } as Prisma.InputJsonValue
    }
  });
  const refunded = await refundWallet({ transactionId: debit.transaction.id, userId: params.userId });
  const failure = provider.message ?? 'Transaction failed and was refunded';
  const notification = await prisma.notification.upsert({
    where: { dedupeKey: `purchase:${debit.transaction.id}:failure` },
    create: { id: nanoid(), userId: params.userId, type: 'TRANSACTION', title: 'Purchase failed and was refunded', body: `${failure} Reference: ${debit.reference}`, data: { transactionId: debit.transaction.id, reference: debit.reference, status: 'reversed' }, dedupeKey: `purchase:${debit.transaction.id}:failure` },
    update: {}
  });
  await prisma.notificationDelivery.upsert({ where: { notificationId: notification.id }, create: { id: nanoid(), notificationId: notification.id }, update: {} });

  return {
    status: false as const,
    message: failure,
    reference: debit.reference,
    transactionId: debit.transaction.id,
    balanceAfter: koboToNaira(refunded.balanceAfterKobo)
  };
}

vtuRoutes.get('/data/providers', async (_req, res) => {
  const settings = await getPricingSettings();
  res.json({ status: true, data: [
    { id: 'flexy', is_active: settings.flexyDataEnabled },
    { id: 'promo', is_active: settings.promoDataEnabled },
    { id: 'speedy', is_active: settings.speedyDataEnabled && vtpass.isConfigured() }
  ] });
});

vtuRoutes.get('/data/plans/:network/categories', async (req, res) => {
  const provider = await resolveDataProvider(typeof req.query.provider === 'string' ? req.query.provider : undefined);
  const categories =
    provider === 'vtpass' ? await vtpass.getDataPlanCategories(req.params.network)
      : provider === 'bilalsadasub'
      ? await bilalsadasub.getDataPlanCategories(req.params.network)
      : await providerService.getDataPlanCategories(req.params.network);
  res.json({ status: true, data: categories });
});

vtuRoutes.get('/data/plans/:network', async (req, res) => {
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const provider = await resolveDataProvider(typeof req.query.provider === 'string' ? req.query.provider : undefined);
  const plans =
    provider === 'vtpass' ? await vtpass.getDataPlans(req.params.network, category)
      : provider === 'bilalsadasub'
      ? await bilalsadasub.getDataPlans(req.params.network, category)
      : await providerService.getDataPlans(req.params.network, category);
  // Cheapest first, regardless of which provider/category this came from -
  // sorted here (not inside each provider service) so it's guaranteed
  // consistent no matter which one is active. Sorts on sellingAmount (what
  // the customer actually pays), not providerAmount (our cost) - those two
  // can rank differently once markup varies per plan.
  const sorted = [...plans].sort((a, b) => a.sellingAmount - b.sellingAmount);
  res.json({ status: true, data: sorted });
});

vtuRoutes.post('/data/purchase', async (req, res) => {
  const body = z.object({
    network: z.string(),
    plan_id: z.string(),
    phone: z.string(),
    amount: z.number().positive().optional(),
    // Explicit choice from the Buy Data chooser step ("Promo Plans" vs
    // "Data Plans") - see resolveDataProvider()'s doc-comment above.
    provider: z.enum(['alrahuz', 'bilalsadasub', 'vtpass']).optional(),
    ...pinField
  }).parse(req.body);
  await requirePinConfirmation(req.user!.id, body.pin);
  await requireServiceActive('DATA_BUNDLE_PURCHASE', 'Data Bundle Purchase');

  const provider = await resolveDataProvider(body.provider);
  const plan =
    provider === 'vtpass' ? await vtpass.getDataPlan(body.network, body.plan_id)
      : provider === 'bilalsadasub'
      ? await bilalsadasub.getDataPlan(body.network, body.plan_id)
      : await providerService.getDataPlan(body.network, body.plan_id);

  // Never persist the PIN - `body` is spread into Transaction.metadata below,
  // so it's stripped out explicitly rather than trusting every future edit
  // here to remember not to include it.
  const { pin: _pin, ...metadataBody } = body;

  const result = await processProviderPurchase({
    userId: req.user!.id,
    amount: plan.amount,
    type: TransactionType.DATA_PURCHASE,
    description: `${plan.name} data purchase for ${body.phone}`,
    metadata: { ...metadataBody, amount: plan.amount, plan_name: plan.name, validity: plan.validity, provider },
    idempotencyKey: idempotencyKeyFrom(req),
    provider,
    // What this plan cost us according to our last pricing sync
    // (DataPlanPricing.providerCostKobo) - overwritten with the provider's
    // actual reported balance delta on success, see processProviderPurchase above.
    costKobo: BigInt(Math.round(plan.providerAmount * 100)),
    callProvider: (reference) =>
      provider === 'vtpass' ? vtpass.buyData({ network: body.network, planId: body.plan_id, phone: body.phone, reference })
        : provider === 'bilalsadasub'
        ? bilalsadasub.buyData({ network: body.network, planId: body.plan_id, phone: body.phone, reference })
        : providerService.buyData({
            network: body.network,
            planId: body.plan_id,
            phone: body.phone,
            amount: plan.amount,
            reference
          } satisfies ProviderPurchaseInput)
  });

  res.json({
    status: result.status,
    message: result.message,
    confirmation_required: result.pending === true,
    data: { reference: result.reference, transaction_id: result.transactionId, balance_after: result.balanceAfter }
  });
});

vtuRoutes.post('/airtime/purchase', async (req, res) => {
  const body = z.object({
    network: z.string(),
    phone: z.string(),
    amount: z.number().positive(),
    ...pinField
  }).parse(req.body);
  await requirePinConfirmation(req.user!.id, body.pin);
  await requireServiceActive(`AIRTIME_${body.network.toUpperCase()}`, `Airtime \u2014 ${body.network.toUpperCase()}`);

  const { pin: _pin, ...metadataBody } = body;
  const provider = await activeDataAirtimeProvider();
  if (provider === 'vtpass') vtpass.assertConfigured();

  const result = await processProviderPurchase({
    userId: req.user!.id,
    amount: body.amount,
    type: TransactionType.AIRTIME_PURCHASE,
    description: `Airtime purchase for ${body.phone}`,
    metadata: { ...metadataBody, provider },
    // No `costKobo` here on purpose - unlike data plans, airtime has no
    // pricing-config table to estimate from (neither provider quotes a
    // fixed discount rate up front). Our real cost is only knowable from
    // the provider's own balance_before/balance_after delta once they
    // respond - see provider.costKobo in processProviderPurchase above. In
    // MOCK_PROVIDER mode (no real balance movement), this stays null -
    // "unknown", not "0 margin" - see the costKobo comment on the
    // Transaction model.
    idempotencyKey: idempotencyKeyFrom(req),
    provider,
    callProvider: (reference) =>
      provider === 'vtpass' ? vtpass.buyAirtime({ network: body.network, phone: body.phone, amount: body.amount, reference })
        : provider === 'bilalsadasub'
        ? bilalsadasub.buyAirtime({ network: body.network, phone: body.phone, amount: body.amount, reference })
        : providerService.buyAirtime({
            network: body.network,
            phone: body.phone,
            amount: body.amount,
            reference
          } satisfies ProviderPurchaseInput)
  });

  res.json({
    status: result.status,
    message: result.message,
    confirmation_required: result.pending === true,
    data: { reference: result.reference, transaction_id: result.transactionId, balance_after: result.balanceAfter }
  });
});
