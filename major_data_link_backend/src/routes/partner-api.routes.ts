import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { z } from 'zod';
import { koboToNaira, nairaToKobo } from '../lib/money.js';
import { stripEmbeddedSlipArtifacts } from '../lib/verification-slip.js';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/error.js';
import { requirePartnerApiKey } from '../middleware/partner-auth.js';
import { providerService, type ProviderPurchaseInput } from '../services/provider.service.js';
import * as bilalsadasub from '../services/bilalsadasub.service.js';
import * as vtpass from '../services/vtpass.service.js';
import { getPricingSettings } from '../services/pricing-settings.service.js';
import {
  completePartnerPurchase,
  debitPartnerWallet,
  partnerTransactionResponse,
  reversePartnerPurchase
} from '../services/partner-wallet.service.js';
import type { NormalizedProviderResponse } from '../services/provider-types.js';
import { listVerificationPricesForPartner } from '../services/verification.service.js';
import { listPartnerEnterprisePrices } from '../services/partner-enterprise-catalog.service.js';
import { ensurePartnerEnterpriseOfferCode } from '../services/partner-enterprise-profile.service.js';
import { getPartnerSlipStatus, partnerVerification } from '../services/partner-verification.service.js';
import { createPartnerDynamicFunding, partnerFundingResponse, partnerBvnFromBody, provisionPartnerVirtualAccount, verifyPartnerFunding } from '../services/partner-funding.service.js';
import { configurePartnerWebhook, queuePartnerWebhookTest, webhookConfiguration } from '../services/partner-webhook.service.js';
import { flagPartnerPendingReconciliation } from '../services/partner-reconciliation.service.js';
import { notifyPartnerSafely } from '../services/notification.service.js';
import { requirePartnerAccess } from '../services/partner-access.service.js';
import {
  submitPartnerNinModification,
  submitPartnerBvnModification,
  submitPartnerCac,
  submitPartnerNewspaperPublication,
  submitPartnerBirthAttestation,
  submitPartnerBvnCrm,
  submitPartnerBvnLicense,
  submitPartnerJamb,
  submitPartnerTinRequest
} from '../services/partner-manual-services.service.js';
import { decryptPartnerManualPII, isAdminManageablePartnerRequest } from '../services/partner-manual-admin.service.js';
import { MODIFICATION_TYPES } from '../services/nin-modification.service.js';
import { BVN_MODIFICATION_TYPES } from '../services/bvn-modification.service.js';
import { CAC_TYPES, type CacApplicantDetails } from '../services/cac.service.js';
import { GEO_POLITICAL_ZONES } from '../services/bvn-license-onboarding.service.js';
import { JAMB_SERVICES } from './jamb.routes.js';
import { getTinPrice, TIN_DOCUMENT_MAX_BASE64_LENGTH, type TinSubmission } from '../services/tin.service.js';
import { getPartnerResultPinPrices, purchasePartnerResultPin, type ExamPinType } from '../services/result-pin.service.js';
import { assertPartnerServiceEnabled, getPartnerSubscriptionPricingRules } from '../services/partner-service-pricing.service.js';
import { PARTNER_SUBSCRIPTION_CATEGORY_LABELS } from '../services/partner-subscription-rules.js';
import { createPartnerSubscriptionCheckout, getPartnerSubscriptionOverview, getPartnerSubscriptionPaymentStatus } from '../services/partner-subscription.service.js';

export const partnerApiRoutes = Router();

function requirePartnerApiTier(required: 'NIN_BVN' | 'FULL_API') {
  return async (req: Request, _res: import('express').Response, next: import('express').NextFunction) => {
    try {
      await requirePartnerAccess(req.partner!.id, required);
      next();
    } catch (error) {
      next(error);
    }
  };
}

function idempotencyKeyFrom(req: Request) {
  const key = req.header('Idempotency-Key')?.trim();
  if (!key || key.length < 8 || key.length > 128) {
    throw new ApiError(422, 'Idempotency-Key header is required and must be 8-128 characters', 'IDEMPOTENCY_KEY_REQUIRED');
  }
  return key;
}

async function activeDataAirtimeProvider(): Promise<'alrahuz' | 'bilalsadasub' | 'vtpass'> {
  const settings = await getPricingSettings();
  return settings.dataAirtimeProvider === 'bilalsadasub' || settings.dataAirtimeProvider === 'vtpass' ? settings.dataAirtimeProvider : 'alrahuz';
}

async function purchaseForPartner(input: {
  partnerId: string;
  amount: number;
  type: TransactionType;
  description: string;
  metadata: Prisma.InputJsonValue;
  idempotencyKey: string;
  provider: 'alrahuz' | 'bilalsadasub' | 'vtpass';
  callProvider: (reference: string) => Promise<NormalizedProviderResponse>;
}) {
  const debit = await debitPartnerWallet(input);
  if (debit.reused && debit.transaction.status !== TransactionStatus.PENDING) {
    return { transaction: debit.transaction, message: 'Transaction already processed' };
  }
  // A pending VTpass order already has a provider request ID. Replaying it
  // must not create a second upstream vend; the reconciliation worker polls
  // that same request ID until VTpass reports a final status.
  if (debit.reused && debit.transaction.providerRef) {
    return { transaction: debit.transaction, message: 'Transaction is pending confirmation' };
  }

  let upstream: NormalizedProviderResponse;
  try { upstream = await input.callProvider(debit.transaction.reference); }
  catch (error) {
    const latest = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
    await flagPartnerPendingReconciliation({ transactionId: latest.id, provider: input.provider, providerRef: debit.transaction.reference,
      providerMessage: error instanceof Error ? error.message : 'Provider response could not be confirmed',
      userMessage: `${input.description} is awaiting provider confirmation. It will not be submitted again.` });
    await prisma.partnerTransaction.update({ where: { id: latest.id }, data: { metadata: {
      ...((latest.metadata as Record<string, unknown> | null) ?? {}), provider_outcome: 'unconfirmed'
    } as Prisma.InputJsonValue } });
    return { transaction: latest, message: 'Transaction is pending confirmation' };
  }
  if (upstream.status) {
    // For data/airtime the partner is already charged our exact wholesale
    // cost with no markup (see PARTNER_API_DOCUMENTATION.md's pricing
    // section) - input.amount IS our cost basis unless the provider's own
    // response reveals a more precise figure (upstream.costKobo, from a
    // balance-delta - see bilalsadasub.service.ts/provider.service.ts).
    const finalCostKobo = upstream.costKobo ?? nairaToKobo(input.amount);
    const transaction = await completePartnerPurchase(debit.transaction.id, input.provider, upstream.providerRef, finalCostKobo,
      { state: 'complete', message: upstream.message ?? 'Transaction processed', raw: upstream.raw ?? null, recordedAt: new Date().toISOString() });
    await notifyPartnerSafely({ partnerId: input.partnerId, type: 'TRANSACTION', title: 'Purchase completed', body: `${transaction.description} (${transaction.reference}) was completed successfully.`, data: { reference: transaction.reference, status: 'success' }, dedupeKey: `purchase:${transaction.id}:success` });
    return { transaction, message: upstream.message ?? 'Transaction processed' };
  }
  if (upstream.pending) {
    // Ambiguous "still processing" provider status - not a confirmed
    // failure, so don't auto-refund (the provider might still fulfil it and
    // the partner would be refunded AND charged). Unlike the Techhub-backed
    // verification flow, there's no confirmed BilalSadaSub requery endpoint
    // to self-resolve this (see bilalsadasub.service.ts's normalize() for
    // why), so it's flagged here for a human admin to resolve manually at
    // /admin/provider-reconciliation - the exact same upstream reference is
    // retained, so resolving it later needs no new order from the partner.
    await flagPartnerPendingReconciliation({
      transactionId: debit.transaction.id,
      provider: input.provider,
      providerRef: upstream.providerRef ?? debit.transaction.reference,
      providerMessage: upstream.message,
      rawStatus: upstream.raw ?? null
    });
    return { transaction: debit.transaction, message: upstream.message ?? 'Transaction is pending confirmation' };
  }
  await prisma.partnerTransaction.update({ where: { id: debit.transaction.id }, data: {
    metadata: { ...((debit.transaction.metadata as Record<string, unknown> | null) ?? {}),
      fulfillment: { state: 'failed', message: upstream.message ?? 'Provider rejected transaction', raw: upstream.raw ?? null, recordedAt: new Date().toISOString() }
    } as Prisma.InputJsonValue
  } });
  const transaction = await reversePartnerPurchase(debit.transaction.id, upstream.message ?? 'Provider rejected transaction');
  await notifyPartnerSafely({ partnerId: input.partnerId, type: 'TRANSACTION', title: 'Purchase failed and was refunded', body: `${transaction.description} (${transaction.reference}) failed. The wallet has been refunded.`, data: { reference: transaction.reference, status: 'reversed' }, dedupeKey: `purchase:${transaction.id}:failure` });
  return { transaction, message: upstream.message ?? 'Transaction failed and was refunded' };
}

partnerApiRoutes.get('/health', (_req, res) => {
  res.json({ status: true, service: 'major-data-link-partner-api', version: 'v1' });
});

partnerApiRoutes.use(requirePartnerApiKey);
partnerApiRoutes.use(rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `partner:${req.partner!.id}`,
  message: { status: false, message: 'Partner API rate limit exceeded', code: 'RATE_LIMITED' }
}));

// Stricter limit on the two purchase endpoints specifically, matching
// PARTNER_API_DOCUMENTATION.md's "purchase endpoint 30/minute" - the
// blanket 60/min above still applies to everything else (balance checks,
// transaction lookups, verification, wallet funding, etc). Applied as extra
// middleware on just those two routes rather than a second router-wide
// limiter, so it stacks with (not replaces) the general limit.
const purchaseLimiter = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `partner:purchase:${req.partner!.id}`,
  message: { status: false, message: 'Partner API purchase rate limit exceeded', code: 'RATE_LIMITED' }
});

partnerApiRoutes.get('/wallet/balance', async (req, res) => {
  const partner = await prisma.partner.findUniqueOrThrow({ where: { id: req.partner!.id } });
  res.json({ status: true, data: partnerFundingResponse(partner) });
});

// API-key subscription endpoints let a partner's own server integrate plan
// assignment, exact KatPay payment and payment status without portal cookies.
// Only the admin-assigned plan is exposed; request bodies cannot select a tier.
partnerApiRoutes.get('/subscriptions', async (req, res) => {
  const result = await getPartnerSubscriptionOverview(req.partner!.id);
  const serializePlan = (plan: NonNullable<typeof result.current>) => ({
    id: plan.id, code: plan.code, name: plan.name, description: plan.description,
    price: koboToNaira(plan.priceKobo), is_active: plan.isActive,
    service_rules: plan.serviceRules.map((rule) => ({
      category: rule.category, label: PARTNER_SUBSCRIPTION_CATEGORY_LABELS[rule.category], enabled: rule.isEnabled,
      fixed_price: rule.unitPriceKobo === null ? null : koboToNaira(rule.unitPriceKobo),
      discount_percent: rule.discountBasisPoints / 100
    }))
  });
  res.set('Cache-Control', 'no-store');
  res.json({ status: true, data: {
    current: result.current ? serializePlan(result.current) : null,
    assigned: result.assigned ? serializePlan(result.assigned) : null,
    checkout: result.checkout
  } });
});

partnerApiRoutes.post('/subscriptions/checkout', async (req, res) => {
  const body = z.object({ bvn: z.string().trim().length(11).optional() }).strict().optional().parse(req.body);
  const checkout = await createPartnerSubscriptionCheckout(req.partner!.id, body?.bvn);
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ status: true, message: 'Exact subscription payment is ready.', data: checkout });
});

partnerApiRoutes.get('/subscriptions/checkout/:reference', async (req, res) => {
  const reference = z.string().trim().min(1).max(100).parse(req.params.reference);
  const result = await getPartnerSubscriptionPaymentStatus(req.partner!.id, reference);
  res.set('Cache-Control', 'no-store');
  res.json({ status: true, data: result });
});

partnerApiRoutes.post('/wallet/funding-account', async (req, res) => {
  const partner = await provisionPartnerVirtualAccount(req.partner!.id, partnerBvnFromBody(req.body));
  res.json({ status: true, message: 'Partner funding account is ready', data: partnerFundingResponse(partner) });
});

partnerApiRoutes.post('/wallet/fund/dynamic', async (req, res) => {
  const body = z.object({ amount: z.number().positive().max(5_000_000) }).parse(req.body);
  const funding = await createPartnerDynamicFunding(req.partner!.id, body.amount);
  res.status(201).json({ status: true, message: 'Transfer this exact amount to fund your partner wallet', data: {
    amount: body.amount, reference: funding.reference, account_number: funding.accountNumber,
    account_name: funding.accountName, bank_name: funding.bankName ?? null, expires_at: funding.expiresAt ?? null
  }});
});

partnerApiRoutes.post('/wallet/fund/verify', async (req, res) => {
  const body = z.object({ reference: z.string().trim().min(1) }).parse(req.body);
  const owned = await prisma.partnerTransaction.findFirst({ where: { partnerId: req.partner!.id, reference: body.reference, type: TransactionType.WALLET_FUNDING } });
  if (!owned) return res.status(404).json({ status: false, message: 'Partner funding transaction not found', code: 'PARTNER_FUNDING_NOT_FOUND' });
  const result = await verifyPartnerFunding(body.reference);
  res.json({ status: result.status === 'success', message: result.status === 'success' ? 'Partner wallet funded' : `Payment ${result.status}`, data: partnerTransactionResponse(result.transaction) });
});

partnerApiRoutes.get('/dashboard', async (req, res) => {
  const now = new Date();
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const thirtyDaysAgo = new Date(now); thirtyDaysAgo.setDate(now.getDate() - 29); thirtyDaysAgo.setHours(0, 0, 0, 0);
  const [partner, all, recent, verificationPrices] = await Promise.all([
    prisma.partner.findUniqueOrThrow({ where: { id: req.partner!.id }, include: { subscriptionPlan: { select: { id: true, code: true, name: true, isActive: true } } } }),
    prisma.partnerTransaction.findMany({
      // A refund is the accounting counterpart of an already-counted failed
      // call; funding and manual adjustments are wallet movements, not calls.
      where: { partnerId: req.partner!.id, createdAt: { gte: thirtyDaysAgo }, type: { notIn: [TransactionType.WALLET_FUNDING, TransactionType.REFUND, TransactionType.MANUAL_ADJUSTMENT, TransactionType.PARTNER_SUBSCRIPTION] } },
      select: { status: true, amountKobo: true, createdAt: true }
    }),
    prisma.partnerTransaction.findMany({
      where: { partnerId: req.partner!.id }, orderBy: { createdAt: 'desc' }, take: 20,
      // Dashboard cards only need transaction summary fields. Selecting the
      // whole row also fetched encrypted metadata containing verification PDFs.
      select: { reference: true, status: true, amountKobo: true, balanceAfterKobo: true, type: true, createdAt: true }
    }),
    listPartnerEnterprisePrices(req.partner!.id)
  ]);
  const calls = all.length;
  const successful = all.filter((tx) => tx.status === TransactionStatus.SUCCESS).length;
  const failed = all.filter((tx) => tx.status === TransactionStatus.FAILED || tx.status === TransactionStatus.REVERSED).length;
  const todayCalls = all.filter((tx) => tx.createdAt >= today).length;
  const totalSpendKobo = all.filter((tx) => tx.status === TransactionStatus.SUCCESS).reduce((sum, tx) => sum + tx.amountKobo, 0n);
  const byDay = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(thirtyDaysAgo); date.setDate(thirtyDaysAgo.getDate() + index);
    const next = new Date(date); next.setDate(date.getDate() + 1);
    const dayTransactions = all.filter((tx) => tx.createdAt >= date && tx.createdAt < next);
    return { date: date.toISOString().slice(0, 10), total: dayTransactions.length,
      successful: dayTransactions.filter((tx) => tx.status === TransactionStatus.SUCCESS).length,
      failed: dayTransactions.filter((tx) => tx.status === TransactionStatus.FAILED || tx.status === TransactionStatus.REVERSED).length };
  });
  res.json({ status: true, data: {
    partner: {
      business_name: partner.businessName, email: partner.email, phone: partner.phone,
      enterprise_offer_code: await ensurePartnerEnterpriseOfferCode(partner.id),
      subscription: partner.subscriptionPlan ? { id: partner.subscriptionPlan.id, code: partner.subscriptionPlan.code,
        name: partner.subscriptionPlan.name, active: partner.subscriptionPlan.isActive } : null
    },
    wallet: partnerFundingResponse(partner),
    summary: { today_calls: todayCalls, total_calls: calls, total_spend: koboToNaira(totalSpendKobo), successful_calls: successful, failed_calls: failed },
    chart: byDay, recent_transactions: recent.map(partnerTransactionResponse),
    service_pricing: verificationPrices.filter((price) => price.isActive).map((price) => ({ service: price.service, label: price.label, price: price.unitPrice }))
  }});
});

partnerApiRoutes.post('/partner/phone', async (req, res) => {
  const body = z.object({ phone: z.string().trim().min(6).max(20) }).parse(req.body);
  const partner = await prisma.partner.update({ where: { id: req.partner!.id }, data: { phone: body.phone } });
  res.json({ status: true, message: 'Partner phone number saved', data: { phone: partner.phone } });
});

partnerApiRoutes.get('/webhook', async (req, res) => {
  res.json({ status: true, data: await webhookConfiguration(req.partner!.id) });
});

partnerApiRoutes.post('/webhook', async (req, res) => {
  const body = z.object({ webhook_url: z.string().trim().url().max(2048) }).parse(req.body);
  const config = await configurePartnerWebhook(req.partner!.id, body.webhook_url);
  res.status(201).json({ status: true, message: 'Webhook configured. Save the secret now; it will not be shown again.', data: { webhook_url: config.webhookUrl, webhook_secret: config.secret } });
});

partnerApiRoutes.post('/webhook/test', async (req, res) => {
  const delivery = await queuePartnerWebhookTest(req.partner!.id);
  if (!delivery) return res.status(422).json({ status: false, message: 'Configure a webhook URL before sending a test event.', code: 'WEBHOOK_NOT_CONFIGURED' });
  res.status(202).json({ status: true, message: 'Webhook test queued', data: { event_id: delivery.eventId, status: delivery.status.toLowerCase(), attempts: delivery.attemptCount } });
});

partnerApiRoutes.get('/webhook/deliveries', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const rows = await prisma.partnerWebhookDelivery.findMany({ where: { partnerId: req.partner!.id }, orderBy: { createdAt: 'desc' }, take: limit });
  res.json({ status: true, data: rows.map((row) => ({ event_id: row.eventId, event: row.event, status: row.status.toLowerCase(), attempts: row.attemptCount, response_status: row.lastResponseStatus, last_error: row.lastError, created_at: row.createdAt.toISOString(), delivered_at: row.deliveredAt?.toISOString() ?? null, next_attempt_at: row.status === 'PENDING' ? row.nextAttemptAt.toISOString() : null })) });
});

partnerApiRoutes.get('/transactions', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const transactions = await prisma.partnerTransaction.findMany({
    where: { partnerId: req.partner!.id }, orderBy: { createdAt: 'desc' }, take: limit,
    // Never transfer PII/PDF metadata for transaction-history summaries.
    select: { reference: true, status: true, amountKobo: true, balanceAfterKobo: true, type: true, createdAt: true }
  });
  res.json({ status: true, data: transactions.map(partnerTransactionResponse) });
});

// An approved partner can always access wallet/funding and transaction
// history. Data/airtime requires that they have previously made one
// successful ₦10,000 funding payment; spending that balance later does not
// take the full-API entitlement away.
partnerApiRoutes.use('/data', requirePartnerApiTier('FULL_API'));
partnerApiRoutes.use('/airtime', requirePartnerApiTier('FULL_API'));
partnerApiRoutes.use('/result-pins', requirePartnerApiTier('FULL_API'));

partnerApiRoutes.get('/result-pins/prices', async (req, res) => {
  const prices = await getPartnerResultPinPrices(req.partner!.id);
  res.set('Cache-Control', 'no-store');
  res.json({ status: true, data: prices });
});

partnerApiRoutes.post('/result-pins/:exam/purchase', purchaseLimiter, async (req, res) => {
  const rawExam = Array.isArray(req.params.exam) ? req.params.exam[0] : req.params.exam;
  const examValue = rawExam.toUpperCase();
  if (!['WAEC', 'NECO', 'NABTEB', 'NBAIS'].includes(examValue)) {
    throw new ApiError(422, 'exam must be WAEC, NECO, NABTEB, or NBAIS', 'INVALID_EXAM_TYPE');
  }
  const examType = examValue as ExamPinType;
  const body = z.object({ quantity: z.coerce.number().int().min(1).max(10) }).parse(req.body);
  const result = await purchasePartnerResultPin({
    partnerId: req.partner!.id,
    examType,
    quantity: body.quantity,
    idempotencyKey: idempotencyKeyFrom(req)
  });
  res.set('Cache-Control', 'no-store');
  res.json({ status: true, message: result.message, data: {
    reference: result.reference,
    exam_type: result.examType,
    quantity: result.quantity,
    unit_price: result.unitPrice,
    amount: result.amount,
    pins: result.pins,
    serials: result.serials,
    balance_after: result.balanceAfter
  } });
});

partnerApiRoutes.get('/data/plans/:network/categories', async (req, res) => {
  await assertPartnerServiceEnabled(req.partner!.id, 'DATA_PURCHASE');
  const provider = await activeDataAirtimeProvider();
  const data = provider === 'bilalsadasub'
    ? await bilalsadasub.getDataPlanCategories(req.params.network)
    : provider === 'vtpass' ? await vtpass.getDataPlanCategories(req.params.network)
    : await providerService.getDataPlanCategories(req.params.network);
  res.json({ status: true, data });
});

partnerApiRoutes.get('/data/plans/:network', async (req, res) => {
  await assertPartnerServiceEnabled(req.partner!.id, 'DATA_PURCHASE');
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const provider = await activeDataAirtimeProvider();
  const plans = provider === 'bilalsadasub'
    ? await bilalsadasub.getDataPlans(req.params.network, category)
    : provider === 'vtpass' ? await vtpass.getDataPlans(req.params.network, category)
    : await providerService.getDataPlans(req.params.network, category);
  res.json({ status: true, data: [...plans].sort((a, b) => a.sellingAmount - b.sellingAmount) });
});

// Identity endpoints (including their status polls and price catalogue) are
// unlocked by one successful ₦5,000 funding payment. At ₦10,000 they remain
// available as part of the permanently unlocked full API suite.
partnerApiRoutes.use('/verification', requirePartnerApiTier('NIN_BVN'));

partnerApiRoutes.get('/verification/prices', async (_req, res) => {
  const prices = await listVerificationPricesForPartner(_req.partner!.id);
  res.json({ status: true, data: prices });
});

partnerApiRoutes.get('/pricing', async (req, res) => {
  const [prices, rules] = await Promise.all([listPartnerEnterprisePrices(req.partner!.id), getPartnerSubscriptionPricingRules(req.partner!.id)]);
  res.json({ status: true,
    data: prices.filter((price) => price.isActive).map((price) => ({ service: price.service, label: price.label, unit_price: price.unitPrice })),
    subscription_pricing: [...rules.values()].filter((rule) => rule.isEnabled).map((rule) => ({
      category: rule.category, label: PARTNER_SUBSCRIPTION_CATEGORY_LABELS[rule.category],
      fixed_price: rule.unitPriceKobo === null ? null : koboToNaira(rule.unitPriceKobo),
      discount_percent: rule.discountBasisPoints / 100
    })) });
});

function verificationResponse(result: Awaited<ReturnType<typeof partnerVerification.ninByNin>>) {
  // Identity results are intentionally returned only to the authenticated
  // requesting partner and are never logged by this route.
  return { status: result.status === 'pending' ? true : result.status, message: result.message, data: {
    reference: result.reference, balance_after: result.balanceAfter,
    ...(result.status === 'pending' ? { status: 'pending' as const } : {}),
    ...(result.processing === undefined ? {} : { processing: result.processing }),
    user_data: result.userData ?? null, pdf_base64: result.pdfBase64 ?? null, pdf_url: result.pdfUrl ?? null
  }};
}

function partnerSlipAsync(req: Request) {
  // Identity slips are immediate lookups, not ticket-based submissions.
  // Never let ?async=1 leave a partner debit pending in the background.
  void req;
  return false;
}

partnerApiRoutes.get('/verification/slip/:reference', async (req, res) => {
  const reference = z.string().trim().min(1).max(80).parse(req.params.reference);
  const result = await getPartnerSlipStatus({ partnerId: req.partner!.id, reference });
  res.set('Cache-Control', 'no-store');
  if (result.state === 'success') {
    return res.json({ status: true, state: result.state, data: {
      reference: result.reference, balance_after: result.balanceAfter,
      user_data: result.userData ?? null, pdf_base64: result.pdfBase64 ?? null, pdf_url: result.pdfUrl ?? null
    } });
  }
  res.json({ status: result.state !== 'failed', state: result.state, message: 'message' in result ? result.message : undefined });
});

function asyncVerificationResponse(result: { reference: string; ticketId: string; balanceAfter?: number; status: 'pending' | 'success' | 'failed'; response?: Record<string, unknown> | null }) {
  return { status: result.status !== 'failed', data: {
    reference: result.reference, ticket_id: result.ticketId, status: result.status,
    ...(result.balanceAfter === undefined ? {} : { balance_after: result.balanceAfter }),
    ...(result.response === undefined ? {} : { response: result.response })
  }};
}

partnerApiRoutes.post('/verification/nin/by-nin', async (req, res) => {
  const body = z.object({
    nin: z.string().trim().length(11),
    tier: z.enum(['premium', 'standard', 'regular', 'vnin', 'basic']),
    version: z.enum(['v1', 'v2', 'managed']).optional()
  }).superRefine((value, ctx) => {
    if (value.tier === 'basic' && value.version && value.version !== 'managed') ctx.addIssue({ code: 'custom', path: ['version'], message: 'Basic NIN slips are available through the managed lookup only.' });
  }).parse(req.body);
  const version = body.version ?? (body.tier === 'basic' ? 'managed' : 'v1');
  const result = await partnerVerification.ninByNin(req.partner!.id, body.nin, body.tier, idempotencyKeyFrom(req), version, partnerSlipAsync(req));
  res.set('Cache-Control', 'no-store');
  res.status(partnerSlipAsync(req) && result.status === 'pending' ? 202 : 200).json(verificationResponse(result));
});

partnerApiRoutes.post('/verification/nin/by-phone', async (req, res) => {
  const body = z.object({ phone: z.string().trim().length(11), tier: z.enum(['premium', 'standard', 'regular']), version: z.enum(['v1', 'v2', 'v3', 'v4']).optional() }).parse(req.body);
  const result = await partnerVerification.ninByPhone(req.partner!.id, body.phone, body.tier, idempotencyKeyFrom(req), partnerSlipAsync(req), body.version);
  res.set('Cache-Control', 'no-store');
  res.status(partnerSlipAsync(req) && result.status === 'pending' ? 202 : 200).json(verificationResponse(result));
});

// Personal Information slip (identity report with photograph), built from a
// NIN lookup or - alternatively - a phone-number lookup. Send EXACTLY ONE of
// `nin` or `phone`; each is billed under its own service price.
partnerApiRoutes.post('/verification/nin/personal-info', async (req, res) => {
  const body = z.object({
    nin: z.string().trim().regex(/^\d{11}$/, 'nin must be exactly 11 digits').optional(),
    phone: z.string().trim().regex(/^\d{11}$/, 'phone must be exactly 11 digits').optional()
  }).refine((value) => Number(Boolean(value.nin)) + Number(Boolean(value.phone)) === 1, {
    message: 'Provide exactly one of nin or phone'
  }).parse(req.body);
  const idempotencyKey = idempotencyKeyFrom(req);
  const result = body.nin
    ? await partnerVerification.ninPersonalInfo(req.partner!.id, body.nin, idempotencyKey, partnerSlipAsync(req))
    : await partnerVerification.ninPersonalInfoByPhone(req.partner!.id, body.phone!, idempotencyKey, partnerSlipAsync(req));
  res.set('Cache-Control', 'no-store');
  res.status(partnerSlipAsync(req) && result.status === 'pending' ? 202 : 200).json(verificationResponse(result));
});

partnerApiRoutes.post('/verification/nin/by-demographic', async (req, res) => {
  const body = z.object({ firstname: z.string().trim().min(1), lastname: z.string().trim().min(1), dob: z.string().trim().min(1), gender: z.enum(['MALE', 'FEMALE']).optional() }).parse(req.body);
  const result = await partnerVerification.ninByDemographic(req.partner!.id, body, idempotencyKeyFrom(req), partnerSlipAsync(req));
  res.set('Cache-Control', 'no-store');
  res.status(partnerSlipAsync(req) && result.status === 'pending' ? 202 : 200).json(verificationResponse(result));
});

// Async NIN services: submit once with Idempotency-Key, then poll the returned
// ticket endpoint. A pending request must never be re-submitted as a new order.
const ninValidationType = z.enum(['nin_validation', 'no_record', 'sim', 'modification', 'photo_error', 'bank_validation', 'v.nin_validation', 'update_records', 'jamb_validation']);

partnerApiRoutes.post('/verification/nin/validation', async (req, res) => {
  const body = z.object({ nin: z.string().trim().length(11), validation_type: ninValidationType.optional() }).parse(req.body);
  const result = await partnerVerification.submitNinValidation(req.partner!.id, body.nin, body.validation_type, idempotencyKeyFrom(req));
  res.set('Cache-Control', 'no-store');
  res.status(202).json(asyncVerificationResponse(result));
});

partnerApiRoutes.get('/verification/nin/validation/:ticketId', async (req, res) => {
  const result = await partnerVerification.checkNinValidation(req.partner!.id, req.params.ticketId);
  res.set('Cache-Control', 'no-store');
  res.json(asyncVerificationResponse(result));
});

partnerApiRoutes.post('/verification/nin/ipe-clearance', async (req, res) => {
  const body = z.object({
    tracking_id: z.string().trim().min(1).max(50),
    // Partner's own order key, echoed in the completion webhook so its
    // receiver can correlate the event without guessing from provider IDs.
    client_reference: z.string().trim().min(1).max(100).optional(),
    ipe_type: z.enum(['get_old_tracking_id', 'inprocessing_error', 'tracking_is_being_processed', 'modification_ipe', 'hit_blocked']).optional()
  }).parse(req.body);
  const result = await partnerVerification.submitIpeClearance(req.partner!.id, body.tracking_id, body.ipe_type ?? 'inprocessing_error', idempotencyKeyFrom(req), body.client_reference);
  res.set('Cache-Control', 'no-store');
  res.status(202).json(asyncVerificationResponse(result));
});

partnerApiRoutes.get('/verification/nin/ipe-clearance/:ticketId', async (req, res) => {
  const result = await partnerVerification.checkIpeClearance(req.partner!.id, req.params.ticketId);
  res.set('Cache-Control', 'no-store');
  res.json(asyncVerificationResponse(result));
});

partnerApiRoutes.post('/verification/nin/personalization', async (req, res) => {
  const body = z.object({ tracking_id: z.string().trim().min(1).max(50) }).parse(req.body);
  const result = await partnerVerification.submitPersonalization(req.partner!.id, body.tracking_id, idempotencyKeyFrom(req));
  res.set('Cache-Control', 'no-store');
  res.status(202).json(asyncVerificationResponse(result));
});

partnerApiRoutes.get('/verification/nin/personalization/:ticketId', async (req, res) => {
  const result = await partnerVerification.checkPersonalization(req.partner!.id, req.params.ticketId);
  res.set('Cache-Control', 'no-store');
  // The provider's completed response can contain an attached PDF. Keep that
  // available in the user's delivery flow, but never return it to API partners.
  res.json(asyncVerificationResponse({ ...result, response: result.response ? stripEmbeddedSlipArtifacts(result.response) as Record<string, unknown> : null }));
});

partnerApiRoutes.post('/verification/bvn/slip', async (req, res) => {
  const body = z.object({ bvn: z.string().trim().length(11), tier: z.enum(['premium', 'standard']) }).parse(req.body);
  const result = await partnerVerification.bvnSlip(req.partner!.id, body.bvn, body.tier, idempotencyKeyFrom(req), partnerSlipAsync(req));
  res.set('Cache-Control', 'no-store');
  res.status(partnerSlipAsync(req) && result.status === 'pending' ? 202 : 200).json(verificationResponse(result));
});

partnerApiRoutes.post('/verification/bvn/retrieval', async (req, res) => {
  const body = z.object({
    first_name: z.string().trim().min(1).max(100),
    last_name: z.string().trim().min(1).max(100),
    phone_number: z.string().trim().regex(/^\d{11}$/, 'phone_number must be exactly 11 digits')
  }).parse(req.body);
  const result = await partnerVerification.submitBvnRetrieval(req.partner!.id, body, idempotencyKeyFrom(req));
  res.set('Cache-Control', 'no-store');
  res.status(202).json(asyncVerificationResponse(result));
});

partnerApiRoutes.get('/verification/bvn/retrieval/:ticketId', async (req, res) => {
  const result = await partnerVerification.checkBvnRetrieval(req.partner!.id, req.params.ticketId);
  res.set('Cache-Control', 'no-store');
  res.json(asyncVerificationResponse(result));
});

partnerApiRoutes.post('/data/purchase', purchaseLimiter, async (req, res) => {
  const body = z.object({ network: z.string().min(1), plan_id: z.string().min(1), phone: z.string().trim().min(6).max(20) }).parse(req.body);
  await assertPartnerServiceEnabled(req.partner!.id, 'DATA_PURCHASE');
  const provider = await activeDataAirtimeProvider();
  const plan = provider === 'bilalsadasub'
    ? await bilalsadasub.getDataPlan(body.network, body.plan_id)
    : provider === 'vtpass' ? await vtpass.getDataPlan(body.network, body.plan_id)
    : await providerService.getDataPlan(body.network, body.plan_id);
  const result = await purchaseForPartner({
    partnerId: req.partner!.id,
    amount: plan.amount,
    type: TransactionType.DATA_PURCHASE,
    description: `${plan.name} data purchase for ${body.phone}`,
    metadata: { ...body, service: 'DATA_PURCHASE', plan_name: plan.name, validity: plan.validity },
    idempotencyKey: idempotencyKeyFrom(req),
    provider,
    callProvider: (reference) => provider === 'bilalsadasub'
      ? bilalsadasub.buyData({ network: body.network, planId: body.plan_id, phone: body.phone, reference })
      : provider === 'vtpass' ? vtpass.buyData({ network: body.network, planId: body.plan_id, phone: body.phone, reference })
      : providerService.buyData({ network: body.network, planId: body.plan_id, phone: body.phone, amount: plan.amount, reference } satisfies ProviderPurchaseInput)
  });
  res.json({ status: result.transaction.status === TransactionStatus.SUCCESS, message: result.message, data: partnerTransactionResponse(result.transaction) });
});

partnerApiRoutes.post('/airtime/purchase', purchaseLimiter, async (req, res) => {
  const body = z.object({ network: z.string().min(1), phone: z.string().trim().min(6).max(20), amount: z.number().positive().max(500000) }).parse(req.body);
  await assertPartnerServiceEnabled(req.partner!.id, 'AIRTIME_PURCHASE');
  const provider = await activeDataAirtimeProvider();
  if (provider === 'vtpass') vtpass.assertConfigured();
  const result = await purchaseForPartner({
    partnerId: req.partner!.id,
    amount: body.amount,
    type: TransactionType.AIRTIME_PURCHASE,
    description: `Airtime purchase for ${body.phone}`,
    metadata: { ...body, service: 'AIRTIME_PURCHASE' },
    idempotencyKey: idempotencyKeyFrom(req),
    provider,
    callProvider: (reference) => provider === 'bilalsadasub'
      ? bilalsadasub.buyAirtime({ network: body.network, phone: body.phone, amount: body.amount, reference })
      : provider === 'vtpass' ? vtpass.buyAirtime({ network: body.network, phone: body.phone, amount: body.amount, reference })
      : providerService.buyAirtime({ network: body.network, phone: body.phone, amount: body.amount, reference } satisfies ProviderPurchaseInput)
  });
  res.json({ status: result.transaction.status === TransactionStatus.SUCCESS, message: result.message, data: partnerTransactionResponse(result.transaction) });
});

partnerApiRoutes.get('/transactions/:reference', async (req, res) => {
  const transaction = await prisma.partnerTransaction.findFirst({ where: { partnerId: req.partner!.id, reference: req.params.reference } });
  if (!transaction) return res.status(404).json({ status: false, message: 'Transaction not found', code: 'TRANSACTION_NOT_FOUND' });
  res.json({ status: true, data: partnerTransactionResponse(transaction) });
});

// Durable fallback for `request.updated` webhooks. A partner should poll this
// endpoint after a missed notification rather than resubmitting a request.
partnerApiRoutes.get('/transactions/:reference/updates', async (req, res) => {
  const transaction = await prisma.partnerTransaction.findFirst({
    where: { partnerId: req.partner!.id, reference: req.params.reference },
    select: { id: true, reference: true, status: true }
  });
  if (!transaction) return res.status(404).json({ status: false, message: 'Transaction not found', code: 'TRANSACTION_NOT_FOUND' });
  const updates = await prisma.partnerRequestUpdate.findMany({
    where: { partnerTransactionId: transaction.id, partnerId: req.partner!.id },
    orderBy: { createdAt: 'asc' },
    select: { id: true, message: true, createdAt: true }
  });
  res.set('Cache-Control', 'no-store');
  res.json({
    status: true,
    data: {
      reference: transaction.reference,
      status: transaction.status.toLowerCase(),
      updates: updates.map((update) => ({ id: update.id, message: update.message, created_at: update.createdAt.toISOString() }))
    }
  });
});

// ── Manual / non-instant services (NIN & BVN Modification, BVN CRM, BVN
// License Onboarding, Newspaper Publication, Birth Attestation, CAC, JAMB)
// ──────────────────────────────────────────────────────────────────────
// Every retail-website service that is NOT instant lands here on submit:
// debited immediately, then PENDING until an admin reviews it from the
// "Manage" action on the PartnerTransaction admin record (see
// admin/partner-manual-request.ts) and either marks it complete (crediting
// nothing further - the partner was already charged at submit) or declines
// it (refunds). A webhook fires the moment an admin acts, so a partner does
// not have to poll - though GET /identity/requests/:reference below still
// works for that if they prefer it. Same FULL_API tier as /data and
// /airtime: these go well beyond basic NIN/BVN verification, so the
// ₦5,000-minimum NIN_BVN tier does not unlock them.
partnerApiRoutes.use('/identity', requirePartnerApiTier('FULL_API'));

partnerApiRoutes.post('/identity/tin-generation', async (req, res) => {
  const body = z.discriminatedUnion('tin_type', [
    z.object({
      tin_type: z.literal('company'),
      business_type: z.string().trim().min(2).max(200),
      business_reg_no: z.string().trim().min(3).max(40),
      cac_status_report: z.object({
        name: z.string().trim().min(1).max(200),
        mime_type: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
        base64: z.string().min(20).max(TIN_DOCUMENT_MAX_BASE64_LENGTH)
      }).optional()
    }),
    z.object({
      tin_type: z.literal('individual'),
      nin: z.string().trim().regex(/^\d{11}$/, 'NIN must be 11 digits'),
      first_name: z.string().trim().min(2).max(100),
      last_name: z.string().trim().min(2).max(100),
      middle_name: z.string().trim().max(100).optional(),
      date_of_birth: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date of birth must be YYYY-MM-DD')
    })
  ]).parse(req.body);
  const submission: TinSubmission = body.tin_type === 'company'
    ? {
        type: 'company',
        businessType: body.business_type,
        businessRegNo: body.business_reg_no,
        cacStatusReport: body.cac_status_report
          ? { name: body.cac_status_report.name, mimeType: body.cac_status_report.mime_type, base64: body.cac_status_report.base64 }
          : undefined
      }
    : {
        type: 'individual',
        nin: body.nin,
        firstName: body.first_name,
        lastName: body.last_name,
        middleName: body.middle_name || undefined,
        dateOfBirth: body.date_of_birth
      };
  const result = await submitPartnerTinRequest({
    partnerId: req.partner!.id,
    submission,
    idempotencyKey: idempotencyKeyFrom(req)
  });
  res.status(201).json({
    status: true,
    message: 'TIN generation request received and queued for manual processing.',
    data: { ...result, status: 'pending' }
  });
});

partnerApiRoutes.get('/identity/tin-generation/prices', async (req, res) => {
  const types = ['company', 'individual'] as const;
  const prices = await Promise.all(types.map(async (type) => {
    const price = await getTinPrice(type, { forPartner: true });
    return { tin_type: type, label: price.label, amount: price.unitPrice };
  }));
  res.json({ status: true, data: prices });
});

partnerApiRoutes.post('/identity/nin-modification', async (req, res) => {
  const body = z.object({ type: z.enum(MODIFICATION_TYPES), values: z.record(z.string(), z.unknown()) }).parse(req.body);
  const result = await submitPartnerNinModification({ partnerId: req.partner!.id, type: body.type, values: body.values, idempotencyKey: idempotencyKeyFrom(req) });
  res.status(201).json({ status: true, message: 'NIN modification request received and is pending review.', data: result });
});

partnerApiRoutes.post('/identity/bvn-modification', async (req, res) => {
  const body = z.object({ type: z.enum(BVN_MODIFICATION_TYPES), values: z.record(z.string(), z.unknown()) }).parse(req.body);
  const result = await submitPartnerBvnModification({ partnerId: req.partner!.id, type: body.type, values: body.values, idempotencyKey: idempotencyKeyFrom(req) });
  res.status(201).json({ status: true, message: 'BVN modification request received and is pending review.', data: result });
});

partnerApiRoutes.post('/identity/bvn-crm', async (req, res) => {
  const body = z.object({ ticket_id: z.string().trim().min(4).max(20) }).parse(req.body);
  const result = await submitPartnerBvnCrm({ partnerId: req.partner!.id, values: { ticket_id: body.ticket_id }, idempotencyKey: idempotencyKeyFrom(req) });
  res.status(201).json({ status: true, message: 'BVN CRM ticket follow-up received and is pending review.', data: result });
});

partnerApiRoutes.post('/identity/bvn-license-onboarding', async (req, res) => {
  const body = z.object({ geo_political_zone: z.enum(GEO_POLITICAL_ZONES), consent: z.boolean() }).and(z.record(z.string(), z.union([z.string(), z.boolean()]))).parse(req.body);
  const result = await submitPartnerBvnLicense({ partnerId: req.partner!.id, values: body, idempotencyKey: idempotencyKeyFrom(req) });
  res.status(201).json({ status: true, message: 'BVN License Onboarding request received and is pending review.', data: result });
});

partnerApiRoutes.post('/identity/newspaper-publication', async (req, res) => {
  const body = z.object({ values: z.record(z.string(), z.unknown()) }).parse(req.body);
  const result = await submitPartnerNewspaperPublication({ partnerId: req.partner!.id, values: body.values, idempotencyKey: idempotencyKeyFrom(req) });
  res.status(201).json({ status: true, message: 'Newspaper Publication request received and is pending review.', data: result });
});

partnerApiRoutes.post('/identity/birth-attestation', async (req, res) => {
  const body = z.object({ values: z.record(z.string(), z.unknown()) }).parse(req.body);
  const result = await submitPartnerBirthAttestation({ partnerId: req.partner!.id, values: body.values, idempotencyKey: idempotencyKeyFrom(req) });
  res.status(201).json({ status: true, message: 'Birth Attestation request received and is pending review.', data: result });
});

partnerApiRoutes.post('/identity/cac', async (req, res) => {
  const body = z.object({
    type: z.enum(CAC_TYPES),
    proposed_name_1: z.string().trim().min(3),
    proposed_name_2: z.string().trim().min(3).optional(),
    details: z.record(z.string(), z.unknown())
  }).parse(req.body);
  const result = await submitPartnerCac({
    partnerId: req.partner!.id, type: body.type, proposedName1: body.proposed_name_1, proposedName2: body.proposed_name_2,
    details: body.details as unknown as CacApplicantDetails, idempotencyKey: idempotencyKeyFrom(req)
  });
  res.status(201).json({ status: true, message: 'CAC request received and is pending review.', data: result });
});

partnerApiRoutes.post('/identity/jamb', async (req, res) => {
  const body = z.object({
    service: z.enum(Object.keys(JAMB_SERVICES) as [string, ...string[]]),
    registration_number: z.string().trim().min(4).max(30),
    candidate_full_name: z.string().trim().min(2).max(120),
    exam_year: z.coerce.number().int().min(2000).max(new Date().getFullYear() + 1)
  }).parse(req.body);
  const result = await submitPartnerJamb({
    partnerId: req.partner!.id, service: body.service as keyof typeof JAMB_SERVICES, registrationNumber: body.registration_number,
    candidateFullName: body.candidate_full_name, examYear: body.exam_year, idempotencyKey: idempotencyKeyFrom(req)
  });
  res.status(201).json({ status: true, message: 'Your request has been submitted and is being processed.', data: result });
});

// Shared status-check for every admin-managed request - decrypts the same
// sealed PII /transactions/:reference deliberately does NOT (that one stays
// generic and never touches PII), returning an optional delivered file/note.
// This also covers NIN/BVN/identity verification requests deliberately
// routed to the manual provider, so their completion webhook's
// `result_endpoint` is always usable.
partnerApiRoutes.get('/identity/requests/:reference', async (req, res) => {
  const transaction = await prisma.partnerTransaction.findFirst({ where: { partnerId: req.partner!.id, reference: req.params.reference } });
  if (!transaction || !isAdminManageablePartnerRequest(transaction)) {
    return res.status(404).json({ status: false, message: 'Request not found', code: 'REQUEST_NOT_FOUND' });
  }
  const pii = decryptPartnerManualPII(transaction) ?? {};
  const updates = await prisma.partnerRequestUpdate.findMany({
    where: { partnerTransactionId: transaction.id, partnerId: req.partner!.id },
    orderBy: { createdAt: 'asc' },
    select: { id: true, message: true, createdAt: true }
  });
  const service = String((transaction.metadata as Record<string, unknown> | null)?.service ?? '');
  const isPersonalization = service === 'NIN_PERSONALIZATION';
  const { pdf_base64, submission_pdf_base64, delivered_file_base64, delivered_file_name, delivered_file_mime, admin_note, provider_raw_response, submit_raw, check_raw, ...rest } = pii as Record<string, unknown>;
  res.set('Cache-Control', 'no-store');
  res.json({
    status: true,
    data: {
      reference: transaction.reference,
      type: transaction.type.toLowerCase(),
      status: transaction.status.toLowerCase(),
      status_label: transaction.status === TransactionStatus.PROCESSING ? 'Processing' : transaction.status === TransactionStatus.SUCCESS ? 'Completed' : transaction.status === TransactionStatus.FAILED || transaction.status === TransactionStatus.REVERSED ? 'Failed' : 'Pending',
      created_at: transaction.createdAt.toISOString(),
      submission_pdf_base64: isPersonalization ? null : (pdf_base64 as string | undefined) ?? (submission_pdf_base64 as string | undefined) ?? null,
      delivered_file_base64: isPersonalization ? null : (delivered_file_base64 as string | undefined) ?? null,
      delivered_file_name: isPersonalization ? null : (delivered_file_name as string | undefined) ?? null,
      delivered_file_mime: isPersonalization ? null : (delivered_file_mime as string | undefined) ?? null,
      admin_note: (admin_note as string | undefined) ?? null,
      result: isPersonalization ? stripEmbeddedSlipArtifacts(pii.response ?? pii.user_data ?? null) : pii.response ?? pii.user_data ?? null,
      updates: updates.map((update) => ({ id: update.id, message: update.message, created_at: update.createdAt.toISOString() })),
      details: isPersonalization ? stripEmbeddedSlipArtifacts(rest) : rest
    }
  });
});
