import { PartnerSubscriptionServiceCategory, Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { nanoid } from 'nanoid';
import { koboToNaira, nairaToKobo } from '../lib/money.js';
import { ApiError } from '../middleware/error.js';
import { prisma } from '../lib/prisma.js';
import { katpayService } from './katpay.service.js';
import { zenithpayService } from './zenithpay.service.js';
import { env } from '../config/env.js';
import { PARTNER_SUBSCRIPTION_CATEGORIES, isPartnerSubscriptionPercentCategory } from './partner-subscription-rules.js';

export type PartnerSubscriptionServiceRuleInput = {
  category: PartnerSubscriptionServiceCategory;
  isEnabled: boolean;
  unitPriceNaira?: number;
  discountPercent?: number;
};

const PLAN_INCLUDE = { serviceRules: { orderBy: { category: 'asc' as const } }, _count: { select: { partners: true } } };

function katpayProfileForSubscriptionMetadata(metadata: Record<string, unknown>): 'subscription' | 'legacy' {
  // Pre-split transactions were created with the shared legacy keys.
  return metadata.katpay_profile === 'subscription' ? 'subscription' : 'legacy';
}

type SubscriptionPaymentProvider = 'katpay' | 'zenithpay';
type VerifiedSubscriptionPayment = { status: string; amount?: number | null; currency?: string; providerReference?: string };

function subscriptionProvider(metadata: Record<string, unknown>): SubscriptionPaymentProvider {
  return metadata.payment_provider === 'zenithpay' ? 'zenithpay' : 'katpay';
}

async function querySubscriptionPayment(provider: SubscriptionPaymentProvider, providerReference: string, metadata: Record<string, unknown>) {
  if (provider === 'zenithpay') return zenithpayService.getSubscriptionPaymentStatus(providerReference);
  return katpayService.getTransferPaymentStatus(providerReference, katpayProfileForSubscriptionMetadata(metadata));
}

function paymentSucceeded(status: string) { return ['success', 'completed', 'paid'].includes(status.toLowerCase()); }
function paymentFailed(status: string) { return ['failed', 'expired', 'rejected', 'declined'].includes(status.toLowerCase()); }

function subscriptionReferencePrefix(plan: { code: string; name: string }) {
  const identity = `${plan.code} ${plan.name}`.toUpperCase();
  const family = ['NIMC', 'NIN', 'BVN', 'CAC', 'TIN', 'IPE'].find((item) =>
    new RegExp(`(^|[^A-Z0-9])${item}([^A-Z0-9]|$)`).test(identity)
  );
  return `${family ?? 'SUB'}-SUB`;
}

export async function listPartnerSubscriptionPlans() {
  return prisma.partnerSubscriptionPlan.findMany({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }], include: PLAN_INCLUDE });
}

export async function getPartnerSubscriptionOverview(partnerId: string) {
  const partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: {
    subscriptionActivatedAt: true,
    subscriptionPlan: { include: { serviceRules: { orderBy: { category: 'asc' } } } },
    pendingSubscriptionPlan: { include: { serviceRules: { orderBy: { category: 'asc' } } } }
  } });
  let checkout: ReturnType<typeof subscriptionCheckoutPayload> | null = null;
  if (partner?.pendingSubscriptionPlan) {
    const payment = await prisma.partnerTransaction.findFirst({
      where: { partnerId, type: TransactionType.PARTNER_SUBSCRIPTION, status: { in: [TransactionStatus.PENDING, TransactionStatus.FAILED] } },
      orderBy: { createdAt: 'desc' }
    });
    if (payment) {
      const metadata = (payment.metadata as Record<string, unknown> | null) ?? {};
      if (metadata.plan_id === partner.pendingSubscriptionPlan.id) checkout = subscriptionCheckoutPayload(payment, metadata);
    }
  }
  return { current: partner?.subscriptionPlan ?? null, assigned: partner?.pendingSubscriptionPlan ?? null, activatedAt: partner?.subscriptionActivatedAt ?? null, checkout };
}

export async function savePartnerSubscriptionPlan(input: {
  id?: string;
  code: string;
  name: string;
  description?: string;
  priceNaira: number;
  isActive: boolean;
  serviceRules: PartnerSubscriptionServiceRuleInput[];
}) {
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code) || name.length < 2 || name.length > 80) {
    throw new ApiError(400, 'Enter a valid subscription type name and code.', 'INVALID_SUBSCRIPTION_PLAN');
  }
  if (!Number.isFinite(input.priceNaira) || input.priceNaira < 0 || input.priceNaira > 10_000_000) {
    throw new ApiError(400, 'Enter a valid one-time subscription price.', 'INVALID_SUBSCRIPTION_PRICE');
  }
  const seen = new Set<PartnerSubscriptionServiceCategory>();
  for (const rule of input.serviceRules) {
    if (!PARTNER_SUBSCRIPTION_CATEGORIES.includes(rule.category) || seen.has(rule.category)) {
      throw new ApiError(400, 'One or more subscription service categories are invalid.', 'INVALID_SUBSCRIPTION_RULE');
    }
    seen.add(rule.category);
    if (isPartnerSubscriptionPercentCategory(rule.category)) {
      if (!Number.isFinite(rule.discountPercent ?? 0) || (rule.discountPercent ?? 0) < 0 || (rule.discountPercent ?? 0) > 100) {
        throw new ApiError(400, 'Airtime and data discounts must be between 0 and 100 percent.', 'INVALID_SUBSCRIPTION_DISCOUNT');
      }
    } else if (rule.isEnabled && (!Number.isFinite(rule.unitPriceNaira) || (rule.unitPriceNaira ?? -1) < 0 || (rule.unitPriceNaira ?? 10_000_001) > 10_000_000)) {
      throw new ApiError(400, 'Enter a valid fixed price for every enabled service category.', 'INVALID_SUBSCRIPTION_SERVICE_PRICE');
    }
  }
  if (seen.size !== PARTNER_SUBSCRIPTION_CATEGORIES.length) {
    throw new ApiError(400, 'Every subscription service category needs an availability setting.', 'INCOMPLETE_SUBSCRIPTION_RULES');
  }

  return prisma.$transaction(async (tx) => {
    const plan = await tx.partnerSubscriptionPlan.upsert({
      where: input.id ? { id: input.id } : { code },
      create: { code, name, description: input.description?.trim() || null, priceKobo: nairaToKobo(input.priceNaira), isActive: input.isActive },
      update: { code, name, description: input.description?.trim() || null, priceKobo: nairaToKobo(input.priceNaira), isActive: input.isActive }
    });
    await tx.partnerSubscriptionServiceRule.deleteMany({ where: { planId: plan.id } });
    await tx.partnerSubscriptionServiceRule.createMany({ data: input.serviceRules.map((rule) => ({
      planId: plan.id,
      category: rule.category,
      isEnabled: rule.isEnabled,
      unitPriceKobo: rule.isEnabled && !isPartnerSubscriptionPercentCategory(rule.category) ? nairaToKobo(rule.unitPriceNaira ?? 0) : null,
      discountBasisPoints: rule.isEnabled && isPartnerSubscriptionPercentCategory(rule.category) ? Math.round((rule.discountPercent ?? 0) * 100) : 0
    })) });
    return plan;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function assignPartnerSubscriptionPlan(partnerId: string, planId: string) {
  let partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: {
    id: true, status: true, subscriptionPlanId: true, pendingSubscriptionPlanId: true
  } });
  const plan = await prisma.partnerSubscriptionPlan.findUnique({ where: { id: planId }, include: { serviceRules: { where: { isEnabled: true } } } });
  if (!partner || partner.status !== 'ACTIVE') throw new ApiError(403, 'An active partner account is required to subscribe.', 'PARTNER_NOT_ACTIVE');
  if (!plan || !plan.isActive) throw new ApiError(404, 'This subscription type is unavailable.', 'SUBSCRIPTION_PLAN_NOT_FOUND');
  if (partner.subscriptionPlanId === plan.id) throw new ApiError(409, 'This subscription type is already active on this partner.', 'SUBSCRIPTION_ALREADY_ACTIVE');
  if (!plan.serviceRules.length) throw new ApiError(422, 'This subscription type has no enabled services yet.', 'SUBSCRIPTION_HAS_NO_SERVICES');
  if (plan.priceKobo <= 0n) throw new ApiError(422, 'This subscription type has no payable subscription amount configured.', 'SUBSCRIPTION_PRICE_REQUIRED');

  const pending = await prisma.partnerTransaction.findFirst({ where: { partnerId, type: TransactionType.PARTNER_SUBSCRIPTION, status: TransactionStatus.PENDING }, orderBy: { createdAt: 'desc' } });
  if (pending) {
    const metadata = (pending.metadata as Record<string, unknown> | null) ?? {};
    if (metadata.plan_id !== plan.id) {
      const providerReference = typeof metadata.provider_reference === 'string' ? metadata.provider_reference : pending.providerRef;
      if (providerReference) {
        const payment = await querySubscriptionPayment(subscriptionProvider(metadata), providerReference, metadata);
        if (paymentSucceeded(payment.status)) {
          await completePartnerSubscriptionPayment(pending.reference, payment);
          partner = await prisma.partner.findUniqueOrThrow({ where: { id: partnerId }, select: { id: true, status: true, subscriptionPlanId: true, pendingSubscriptionPlanId: true } });
          if (partner.subscriptionPlanId === plan.id) throw new ApiError(409, 'This subscription type is already active on this partner.', 'SUBSCRIPTION_ALREADY_ACTIVE');
        } else if (paymentFailed(payment.status)) {
          await markPartnerSubscriptionPaymentFailed(pending.reference, `KatPay payment ${payment.status}.`);
        } else {
          throw new ApiError(409, 'The existing exact-fee subscription payment is still open. Let it expire or finish before changing this assignment.', 'SUBSCRIPTION_CHECKOUT_PENDING');
        }
      } else {
        throw new ApiError(409, 'The existing subscription payment needs reconciliation before changing this assignment.', 'SUBSCRIPTION_PAYMENT_REVIEW');
      }
    } else {
      if (partner.pendingSubscriptionPlanId !== plan.id) await prisma.partner.update({ where: { id: partnerId }, data: { pendingSubscriptionPlanId: plan.id } });
      return plan;
    }
  }

  await prisma.partner.update({ where: { id: partnerId }, data: { pendingSubscriptionPlanId: plan.id } });
  return plan;
}

/** Creates an exact-fee payment only after the partner requests it from their portal. */
export async function createPartnerSubscriptionCheckout(partnerId: string, requestedBvn?: string) {
  const partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: {
    id: true, businessName: true, email: true, phone: true, status: true, subscriptionPlanId: true,
    pendingSubscriptionPlanId: true, walletBalanceKobo: true
  } });
  if (!partner || partner.status !== 'ACTIVE') throw new ApiError(403, 'An active partner account is required to subscribe.', 'PARTNER_NOT_ACTIVE');
  const planId = partner.pendingSubscriptionPlanId;
  if (!planId) throw new ApiError(403, 'Your administrator has not assigned a subscription type.', 'SUBSCRIPTION_NOT_ASSIGNED');
  const plan = await prisma.partnerSubscriptionPlan.findUnique({ where: { id: planId }, include: { serviceRules: { where: { isEnabled: true } } } });
  if (!plan || !plan.isActive) throw new ApiError(409, 'Your assigned subscription type is unavailable. Contact your administrator.', 'SUBSCRIPTION_PLAN_NOT_FOUND');
  if (partner.subscriptionPlanId === plan.id) throw new ApiError(409, 'This subscription type is already active on your partner account.', 'SUBSCRIPTION_ALREADY_ACTIVE');
  if (!plan.serviceRules.length) throw new ApiError(422, 'This subscription type has no enabled services yet.', 'SUBSCRIPTION_HAS_NO_SERVICES');
  if (plan.priceKobo <= 0n) throw new ApiError(422, 'This subscription type has no payable subscription amount configured.', 'SUBSCRIPTION_PRICE_REQUIRED');
  const bvn = requestedBvn?.trim() || undefined;
  if (bvn && !/^\d{11}$/.test(bvn)) throw new ApiError(422, 'BVN must be exactly 11 digits.', 'INVALID_BVN');

  const pending = await prisma.partnerTransaction.findFirst({ where: { partnerId, type: TransactionType.PARTNER_SUBSCRIPTION, status: TransactionStatus.PENDING }, orderBy: { createdAt: 'desc' } });
  if (pending) {
    const metadata = (pending.metadata as Record<string, unknown> | null) ?? {};
    const expiry = typeof metadata.expires_at === 'string' ? Date.parse(metadata.expires_at) : Number.NaN;
    if (Number.isFinite(expiry) && expiry <= Date.now()) {
      await markPartnerSubscriptionPaymentFailed(pending.reference, 'Subscription payment account expired.');
    } else if (metadata.payment_method === 'dedicated_virtual_account' && typeof metadata.account_number === 'string') {
      if (metadata.plan_id === plan.id) return subscriptionCheckoutPayload(pending, metadata);
      throw new ApiError(409, 'Finish the current subscription payment before changing this assignment.', 'SUBSCRIPTION_CHECKOUT_PENDING');
    } else if (typeof metadata.provider_reference === 'string') {
      if (metadata.plan_id === plan.id) return subscriptionCheckoutPayload(pending, metadata);
      throw new ApiError(409, 'Finish or allow the current subscription payment to expire before starting another.', 'SUBSCRIPTION_CHECKOUT_PENDING');
    } else {
      throw new ApiError(409, 'A subscription payment is already being prepared. Refresh this page shortly.', 'SUBSCRIPTION_CHECKOUT_PENDING');
    }
  }

  const reference = `${subscriptionReferencePrefix(plan)}-${Date.now()}-${nanoid(8).toUpperCase()}`;
  const paymentProvider = env.PARTNER_SUBSCRIPTION_PAYMENT_PROVIDER as SubscriptionPaymentProvider;
  let paymentMethod: 'katpay_transfer' | 'zenithpay_pwt' | 'dedicated_virtual_account';
  let providerReference: string | null = null;
  let accountNumber: string | null = null;
  let accountName: string | null = null;
  let bankName: string | null = null;
  let expiresAt: string | null = null;
  let checkoutUrl: string | null = null;
  let paymentAmount: number | null = koboToNaira(plan.priceKobo);
  let accountReference: string | null = null;

  if (paymentProvider === 'zenithpay' && bvn) {
    const [firstName = 'Partner', ...nameParts] = partner.businessName.trim().split(/\s+/);
    const account = await zenithpayService.assignSubscriptionDedicatedAccount({
      bvn,
      accountName: partner.businessName,
      firstName,
      lastName: nameParts.join(' ') || 'Business',
      email: partner.email
    });
    paymentMethod = 'dedicated_virtual_account';
    accountNumber = account.accountNumber;
    accountName = account.accountName;
    bankName = account.bankName;
    accountReference = account.accountReference;
  } else if (paymentProvider === 'zenithpay') {
    const payment = await zenithpayService.createSubscriptionPayment({ amountNaira: koboToNaira(plan.priceKobo), email: partner.email, merchantReference: reference, partnerId: partner.id });
    paymentMethod = 'zenithpay_pwt';
    providerReference = payment.orderNo;
    accountNumber = payment.accountNumber;
    accountName = payment.accountName;
    bankName = payment.bankName;
    checkoutUrl = payment.checkoutUrl;
    paymentAmount = payment.amount;
  } else {
    const payment = await katpayService.createTransferPayment({
      amount: koboToNaira(plan.priceKobo), customerName: partner.businessName, customerEmail: partner.email,
      customerPhone: partner.phone ?? undefined, merchantReference: reference, description: `Partner subscription: ${plan.name}`,
      expiresInMinutes: 30, metadata: { partner_id: partner.id, plan_id: plan.id, plan_code: plan.code }, profile: 'subscription'
    });
    paymentMethod = 'katpay_transfer';
    providerReference = payment.uuid;
    accountNumber = payment.payment_account.account_number;
    accountName = payment.payment_account.account_name;
    bankName = payment.payment_account.bank_name;
    checkoutUrl = payment.checkout_url;
    expiresAt = payment.expires_at;
    paymentAmount = payment.amount;
  }
  const expectedKobo = plan.priceKobo;
  const providerAmountKobo = typeof paymentAmount === 'number' && Number.isFinite(paymentAmount) ? nairaToKobo(paymentAmount) : null;
  const amountMismatch = providerAmountKobo !== null && providerAmountKobo !== expectedKobo;
  const transaction = await prisma.$transaction(async (tx) => {
    const row = await tx.partnerTransaction.create({ data: {
      partnerId,
      type: TransactionType.PARTNER_SUBSCRIPTION,
      status: TransactionStatus.PENDING,
      amountKobo: expectedKobo,
      balanceBeforeKobo: partner.walletBalanceKobo,
      balanceAfterKobo: partner.walletBalanceKobo,
      provider: paymentProvider,
      providerRef: providerReference,
      reference,
      idempotencyKey: `partner-subscription:${reference}`,
      description: `Partner subscription payment: ${plan.name}`,
      metadata: {
        service: 'PARTNER_SUBSCRIPTION', plan_id: plan.id, plan_code: plan.code, plan_name: plan.name,
        payment_provider: paymentProvider,
        payment_method: paymentMethod,
        ...(paymentProvider === 'katpay' ? { katpay_profile: 'subscription' } : {}),
        ...(providerReference ? { provider_reference: providerReference } : {}),
        ...(accountReference ? { account_reference: accountReference } : {}),
        account_number: accountNumber,
        account_name: accountName, bank_name: bankName,
        expires_at: expiresAt, checkout_url: checkoutUrl,
        ...(amountMismatch ? { payment_review: `${paymentProvider} returned a different payable amount than the configured subscription fee.`, provider_amount: paymentAmount ?? null } : {})
      } as Prisma.InputJsonValue
    } });
    await tx.partner.update({ where: { id: partnerId }, data: { pendingSubscriptionPlanId: plan.id } });
    return row;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10_000, timeout: 15_000 });
  return subscriptionCheckoutPayload(transaction, transaction.metadata as Record<string, unknown>);
}

export async function clearPartnerSubscriptionAssignment(partnerId: string) {
  const pending = await prisma.partnerTransaction.findFirst({ where: { partnerId, type: TransactionType.PARTNER_SUBSCRIPTION, status: TransactionStatus.PENDING }, orderBy: { createdAt: 'desc' } });
  if (pending) {
    const metadata = (pending.metadata as Record<string, unknown> | null) ?? {};
    const providerReference = typeof metadata.provider_reference === 'string' ? metadata.provider_reference : pending.providerRef;
    if (metadata.payment_method === 'dedicated_virtual_account') {
      await markPartnerSubscriptionPaymentFailed(pending.reference, 'The admin removed this subscription assignment before payment was confirmed. A later transfer to the account will be credited to the wallet and will not activate this plan.');
    } else {
      if (!providerReference) throw new ApiError(409, 'The pending subscription payment needs reconciliation before removing this assignment.', 'SUBSCRIPTION_PAYMENT_REVIEW');
      const payment = await querySubscriptionPayment(subscriptionProvider(metadata), providerReference, metadata);
      if (paymentSucceeded(payment.status)) await completePartnerSubscriptionPayment(pending.reference, payment);
      else if (paymentFailed(payment.status)) await markPartnerSubscriptionPaymentFailed(pending.reference, `Subscription payment ${payment.status}.`);
      else throw new ApiError(409, 'The assigned subscription transfer is still open. Wait for it to finish or expire before clearing this subscription.', 'SUBSCRIPTION_CHECKOUT_PENDING');
    }
  }
  return prisma.partner.update({ where: { id: partnerId }, data: { subscriptionPlanId: null, pendingSubscriptionPlanId: null, subscriptionActivatedAt: null } });
}

function subscriptionCheckoutPayload(transaction: { reference: string; amountKobo: bigint; status: TransactionStatus }, metadata: Record<string, unknown>) {
  return {
    reference: transaction.reference,
    provider: subscriptionProvider(metadata),
    payment_method: typeof metadata.payment_method === 'string' ? metadata.payment_method : null,
    plan_name: typeof metadata.plan_name === 'string' ? metadata.plan_name : null,
    amount: koboToNaira(transaction.amountKobo),
    account_number: typeof metadata.account_number === 'string' ? metadata.account_number : null,
    account_name: typeof metadata.account_name === 'string' ? metadata.account_name : null,
    bank_name: typeof metadata.bank_name === 'string' ? metadata.bank_name : null,
    expires_at: typeof metadata.expires_at === 'string' ? metadata.expires_at : null,
    checkout_url: typeof metadata.checkout_url === 'string' ? metadata.checkout_url : null,
    status: typeof metadata.payment_review === 'string' ? 'review' : transaction.status === TransactionStatus.FAILED ? 'failed' : 'pending',
    message: typeof metadata.payment_review === 'string' ? metadata.payment_review : typeof metadata.failure_reason === 'string' ? metadata.failure_reason : null
  };
}

export async function completePartnerSubscriptionPayment(reference: string, payment: VerifiedSubscriptionPayment) {
  const transaction = await prisma.partnerTransaction.findUnique({ where: { reference } });
  if (!transaction || transaction.type !== TransactionType.PARTNER_SUBSCRIPTION || !['katpay', 'zenithpay'].includes(transaction.provider ?? '')) {
    throw new ApiError(404, 'Partner subscription payment was not found.', 'SUBSCRIPTION_PAYMENT_NOT_FOUND');
  }
  if (transaction.status === TransactionStatus.SUCCESS) return transaction;
  if (transaction.status !== TransactionStatus.PENDING) return transaction;
  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const providerAmountKobo = typeof payment.amount === 'number' && Number.isFinite(payment.amount) ? nairaToKobo(payment.amount) : null;
  const amountMissing = providerAmountKobo === null;
  const amountMismatch = providerAmountKobo !== null && providerAmountKobo !== transaction.amountKobo;
  const currencyMismatch = Boolean(payment.currency && payment.currency.toUpperCase() !== 'NGN');
  const planId = typeof metadata.plan_id === 'string' ? metadata.plan_id : '';
  const plan = planId ? await prisma.partnerSubscriptionPlan.findUnique({ where: { id: planId } }) : null;
  const assignedPartner = await prisma.partner.findUnique({ where: { id: transaction.partnerId }, select: { pendingSubscriptionPlanId: true } });
  const assignmentMismatch = assignedPartner?.pendingSubscriptionPlanId !== planId;
  if ((amountMissing && transaction.provider === 'katpay') || amountMismatch || currencyMismatch || !plan || assignmentMismatch) {
    await prisma.partnerTransaction.updateMany({ where: { id: transaction.id, status: TransactionStatus.PENDING }, data: { metadata: {
      ...metadata,
      payment_review: amountMissing && transaction.provider === 'katpay' ? 'KatPay did not return the confirmed payment amount.' : amountMismatch ? `${transaction.provider} confirmed a payment for a different amount.` : currencyMismatch ? `${transaction.provider} returned an unexpected currency.` : !plan ? 'The selected subscription type no longer exists.' : 'An administrator changed this partner subscription assignment before payment completed.',
      provider_amount_kobo: providerAmountKobo?.toString() ?? null,
      provider_currency: payment.currency ?? null
    } as Prisma.InputJsonValue } });
    return prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
  }

  const finalized = await prisma.$transaction(async (tx) => {
    const current = await tx.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
    if (current.status === TransactionStatus.SUCCESS) return current;
    if (current.status !== TransactionStatus.PENDING) return current;
    const partner = await tx.partner.findUniqueOrThrow({ where: { id: current.partnerId }, select: { id: true, walletBalanceKobo: true, pendingSubscriptionPlanId: true } });
    if (partner.pendingSubscriptionPlanId !== plan.id) return current;
    const claim = await tx.partnerTransaction.updateMany({ where: { id: current.id, status: TransactionStatus.PENDING }, data: {
      status: TransactionStatus.SUCCESS,
      balanceBeforeKobo: partner.walletBalanceKobo,
      balanceAfterKobo: partner.walletBalanceKobo,
      providerRef: payment.providerReference ?? (typeof metadata.provider_reference === 'string' ? metadata.provider_reference : current.providerRef),
      metadata: { ...metadata, paid_at: new Date().toISOString(), payment_review: null } as Prisma.InputJsonValue
    } });
    if (!claim.count) return tx.partnerTransaction.findUniqueOrThrow({ where: { id: current.id } });
    await tx.partner.update({ where: { id: partner.id }, data: { subscriptionPlanId: plan.id, pendingSubscriptionPlanId: null, subscriptionActivatedAt: new Date() } });
    return tx.partnerTransaction.findUniqueOrThrow({ where: { id: current.id } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10_000, timeout: 15_000 });
  if (finalized.status === TransactionStatus.SUCCESS) {
    void import('./partner-webhook.service.js').then(({ enqueuePartnerTransactionWebhook, deliverDuePartnerWebhooks }) =>
      enqueuePartnerTransactionWebhook(finalized).then(() => deliverDuePartnerWebhooks(1))
    ).catch((error) => console.error('[partner-subscription] could not notify partner about payment', finalized.reference, error));
  }
  return finalized;
}

export async function markPartnerSubscriptionPaymentFailed(reference: string, reason: string) {
  const transaction = await prisma.partnerTransaction.findUnique({ where: { reference } });
  if (!transaction || transaction.type !== TransactionType.PARTNER_SUBSCRIPTION || !['katpay', 'zenithpay'].includes(transaction.provider ?? '')) {
    throw new ApiError(404, 'Partner subscription payment was not found.', 'SUBSCRIPTION_PAYMENT_NOT_FOUND');
  }
  if (transaction.status !== TransactionStatus.PENDING) return transaction;
  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const changed = await prisma.partnerTransaction.updateMany({ where: { id: transaction.id, status: TransactionStatus.PENDING }, data: {
    status: TransactionStatus.FAILED,
    metadata: { ...metadata, failure_reason: reason, failed_at: new Date().toISOString() } as Prisma.InputJsonValue
  } });
  if (!changed.count) return prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
  return prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
}

export async function getPartnerSubscriptionPaymentStatus(partnerId: string, reference: string) {
  const transaction = await prisma.partnerTransaction.findFirst({ where: { partnerId, reference, type: TransactionType.PARTNER_SUBSCRIPTION, provider: { in: ['katpay', 'zenithpay'] } } });
  if (!transaction) throw new ApiError(404, 'Partner subscription payment was not found.', 'SUBSCRIPTION_PAYMENT_NOT_FOUND');
  if (transaction.status === TransactionStatus.SUCCESS) return { status: 'success' as const, reference, planName: ((transaction.metadata as Record<string, unknown> | null)?.plan_name as string | undefined) ?? null };
  if (transaction.status === TransactionStatus.FAILED) return { status: 'failed' as const, reference, message: ((transaction.metadata as Record<string, unknown> | null)?.failure_reason as string | undefined) ?? 'KatPay payment failed or expired.' };
  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  if (typeof metadata.payment_review === 'string') return { status: 'review' as const, reference, message: metadata.payment_review };
  if (metadata.payment_method === 'dedicated_virtual_account') {
    return { status: 'pending' as const, reference, message: 'Transfer the exact subscription amount to the dedicated account. The plan will activate after the signed payment notification is verified.' };
  }
  const providerReference = typeof metadata.provider_reference === 'string' ? metadata.provider_reference : transaction.providerRef;
  if (!providerReference) return { status: 'review' as const, reference, message: 'Payment reference needs admin review.' };
  const payment = await querySubscriptionPayment(subscriptionProvider(metadata), providerReference, metadata);
  if (paymentSucceeded(payment.status)) {
    const completed = await completePartnerSubscriptionPayment(reference, payment);
    return completed.status === TransactionStatus.SUCCESS
      ? { status: 'success' as const, reference, planName: typeof metadata.plan_name === 'string' ? metadata.plan_name : null }
      : { status: 'review' as const, reference, message: ((completed.metadata as Record<string, unknown> | null)?.payment_review as string | undefined) ?? 'Payment needs admin review.' };
  }
  if (paymentFailed(payment.status)) {
    const failed = await markPartnerSubscriptionPaymentFailed(reference, `Subscription payment ${payment.status}.`);
    return { status: failed.status === TransactionStatus.FAILED ? 'failed' as const : 'pending' as const, reference,
      ...(failed.status === TransactionStatus.FAILED ? { message: 'Subscription payment failed or expired.' } : {}) };
  }
  return { status: 'pending' as const, reference };
}

/** Finds a ZenithPay PWT order callback by merchant or provider reference and confirms it with ZenithPay. */
export async function reconcileZenithPaySubscriptionOrder(reference: string) {
  const transaction = await prisma.partnerTransaction.findFirst({ where: {
    type: TransactionType.PARTNER_SUBSCRIPTION, provider: 'zenithpay', status: TransactionStatus.PENDING,
    OR: [{ reference }, { providerRef: reference }]
  } });
  if (!transaction) return false;
  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const providerReference = typeof metadata.provider_reference === 'string' ? metadata.provider_reference : transaction.providerRef;
  if (!providerReference) return false;
  const payment = await zenithpayService.getSubscriptionPaymentStatus(providerReference);
  if (paymentSucceeded(payment.status)) await completePartnerSubscriptionPayment(transaction.reference, payment);
  else if (paymentFailed(payment.status)) await markPartnerSubscriptionPaymentFailed(transaction.reference, `ZenithPay payment ${payment.status}.`);
  return true;
}
