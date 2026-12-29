import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { nanoid } from 'nanoid';
import { nairaToKobo } from '../lib/money.js';
import { ApiError } from '../middleware/error.js';
import { prisma } from '../lib/prisma.js';

export type PartnerSubscriptionDiscountInput = { service: string; discountBasisPoints: number };

export async function listPartnerSubscriptionPlans() {
  return prisma.partnerSubscriptionPlan.findMany({
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    include: { discounts: { orderBy: { service: 'asc' } }, _count: { select: { partners: true } } }
  });
}

export async function savePartnerSubscriptionPlan(input: {
  id?: string;
  code: string;
  name: string;
  description?: string;
  priceNaira: number;
  isActive: boolean;
  discounts: PartnerSubscriptionDiscountInput[];
}) {
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code) || name.length < 2 || name.length > 80) {
    throw new ApiError(400, 'Enter a valid subscription type name and code.', 'INVALID_SUBSCRIPTION_PLAN');
  }
  if (!Number.isFinite(input.priceNaira) || input.priceNaira < 0 || input.priceNaira > 10_000_000) {
    throw new ApiError(400, 'Enter a valid one-time subscription price.', 'INVALID_SUBSCRIPTION_PRICE');
  }
  const seen = new Set<string>();
  for (const item of input.discounts) {
    if (!/^[A-Za-z0-9_:-]{1,120}$/.test(item.service) || !Number.isInteger(item.discountBasisPoints) ||
        item.discountBasisPoints < 0 || item.discountBasisPoints > 10_000 || seen.has(item.service)) {
      throw new ApiError(400, 'One or more service discounts are invalid.', 'INVALID_SUBSCRIPTION_DISCOUNT');
    }
    seen.add(item.service);
  }
  return prisma.$transaction(async (tx) => {
    const plan = await tx.partnerSubscriptionPlan.upsert({
      where: { ...(input.id ? { id: input.id } : { code }) },
      create: { code, name, description: input.description?.trim() || null, priceKobo: nairaToKobo(input.priceNaira), isActive: input.isActive },
      update: { code, name, description: input.description?.trim() || null, priceKobo: nairaToKobo(input.priceNaira), isActive: input.isActive }
    });
    await tx.partnerSubscriptionDiscount.deleteMany({ where: { planId: plan.id } });
    const discounts = input.discounts.filter((item) => item.discountBasisPoints > 0);
    if (discounts.length) {
      await tx.partnerSubscriptionDiscount.createMany({ data: discounts.map((item) => ({
        planId: plan.id, service: item.service, discountBasisPoints: item.discountBasisPoints
      })) });
    }
    return plan;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function assignPartnerSubscription(input: { partnerId: string; planId: string | null; adminId: string }) {
  return prisma.$transaction(async (tx) => {
    const partner = await tx.partner.findUnique({ where: { id: input.partnerId }, select: {
      id: true, businessName: true, walletBalanceKobo: true, subscriptionPlanId: true
    } });
    if (!partner) throw new ApiError(404, 'Partner account was not found.', 'PARTNER_NOT_FOUND');
    if (partner.subscriptionPlanId === input.planId) {
      return { changed: false, partnerName: partner.businessName, planName: null, amountKobo: 0n, balanceAfterKobo: partner.walletBalanceKobo };
    }
    if (!input.planId) {
      await tx.partner.update({ where: { id: partner.id }, data: { subscriptionPlanId: null, subscriptionActivatedAt: null } });
      return { changed: true, partnerName: partner.businessName, planName: null, amountKobo: 0n, balanceAfterKobo: partner.walletBalanceKobo };
    }
    const plan = await tx.partnerSubscriptionPlan.findUnique({ where: { id: input.planId } });
    if (!plan || !plan.isActive) throw new ApiError(400, 'Choose an active subscription type.', 'SUBSCRIPTION_PLAN_INACTIVE');
    if (partner.walletBalanceKobo < plan.priceKobo) {
      throw new ApiError(400, 'The partner wallet does not have enough balance for this one-time subscription price.', 'INSUFFICIENT_BALANCE');
    }
    const after = partner.walletBalanceKobo - plan.priceKobo;
    await tx.partner.update({ where: { id: partner.id }, data: {
      walletBalanceKobo: after, subscriptionPlanId: plan.id, subscriptionActivatedAt: new Date()
    } });
    const reference = `MDL-SUB-${Date.now()}-${nanoid(7).toUpperCase()}`;
    await tx.partnerTransaction.create({ data: {
      partnerId: partner.id,
      type: TransactionType.PARTNER_SUBSCRIPTION,
      status: TransactionStatus.SUCCESS,
      amountKobo: plan.priceKobo,
      balanceBeforeKobo: partner.walletBalanceKobo,
      balanceAfterKobo: after,
      provider: 'admin',
      reference,
      idempotencyKey: `partner-subscription:${nanoid(18)}`,
      description: `One-time partner subscription: ${plan.name}`,
      metadata: { service: 'PARTNER_SUBSCRIPTION', plan_id: plan.id, plan_code: plan.code, plan_name: plan.name, admin_id: input.adminId } as Prisma.InputJsonValue
    } });
    return { changed: true, partnerName: partner.businessName, planName: plan.name, amountKobo: plan.priceKobo, balanceAfterKobo: after };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10_000, timeout: 15_000 });
}
