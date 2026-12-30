import type { PartnerSubscriptionServiceCategory, PartnerSubscriptionServiceRule } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { koboToNaira, nairaToKobo } from '../lib/money.js';
import { ApiError } from '../middleware/error.js';
import { isPartnerSubscriptionPercentCategory, partnerSubscriptionCategoryForService } from './partner-subscription-rules.js';

export type PartnerSubscriptionPricingRule = Pick<PartnerSubscriptionServiceRule, 'category' | 'isEnabled' | 'unitPriceKobo' | 'discountBasisPoints'>;
export type PartnerSubscriptionPricingRules = Map<PartnerSubscriptionServiceCategory, PartnerSubscriptionPricingRule>;

/** Rules are attached to the partner's selected plan, not to the plan's listing availability. */
export async function getPartnerSubscriptionPricingRules(partnerId: string): Promise<PartnerSubscriptionPricingRules> {
  const partner = await prisma.partner.findUnique({ where: { id: partnerId }, select: { subscriptionPlan: { select: { serviceRules: true } } } });
  return new Map((partner?.subscriptionPlan?.serviceRules ?? []).map((rule) => [rule.category, rule]));
}

export function discountPartnerServicePrice(priceKobo: bigint, discountBasisPoints = 0) {
  const safeDiscount = Math.max(0, Math.min(10_000, Math.trunc(discountBasisPoints)));
  return (priceKobo * BigInt(10_000 - safeDiscount)) / 10_000n;
}

export function discountNairaPrice(priceNaira: number, discountBasisPoints = 0) {
  return koboToNaira(discountPartnerServicePrice(nairaToKobo(priceNaira), discountBasisPoints));
}

/** Apply the selected plan's service group setting to a base partner price. */
export function partnerSubscriptionPrice(service: string, basePriceNaira: number, rules: PartnerSubscriptionPricingRules) {
  const category = partnerSubscriptionCategoryForService(service);
  if (!category || rules.size === 0) return { unitPrice: basePriceNaira, isActive: true };
  const rule = rules.get(category);
  if (!rule?.isEnabled) return { unitPrice: basePriceNaira, isActive: false };
  if (isPartnerSubscriptionPercentCategory(category)) {
    return { unitPrice: discountNairaPrice(basePriceNaira, rule.discountBasisPoints), isActive: true };
  }
  return rule.unitPriceKobo === null
    ? { unitPrice: basePriceNaira, isActive: false }
    : { unitPrice: koboToNaira(rule.unitPriceKobo), isActive: true };
}

/** Resolve the actual charge price. Disabled plan groups are rejected at the API boundary. */
export async function resolvePartnerServicePrice(partnerId: string, service: string, defaultPriceNaira: number) {
  const subscriptionState = await prisma.partner.findUnique({ where: { id: partnerId }, select: { subscriptionPlanId: true, pendingSubscriptionPlanId: true } });
  if (subscriptionState?.pendingSubscriptionPlanId && !subscriptionState.subscriptionPlanId) {
    throw new ApiError(403, 'Your subscription needs renewal. Pay the exact assigned subscription amount to restore API access.', 'PARTNER_SUBSCRIPTION_RENEWAL_REQUIRED');
  }
  const [access, override, rules] = await Promise.all([
    prisma.partnerServiceAccess.findUnique({ where: { partnerId_service: { partnerId, service } }, select: { isEnabled: true } }),
    prisma.partnerServicePrice.findUnique({ where: { partnerId_service: { partnerId, service } }, select: { priceKobo: true } }),
    getPartnerSubscriptionPricingRules(partnerId)
  ]);
  if (access?.isEnabled === false) throw new ApiError(403, 'This service is not enabled for your partner account', 'PARTNER_SERVICE_DISABLED');
  const basePriceNaira = koboToNaira(override?.priceKobo ?? nairaToKobo(defaultPriceNaira));
  const resolved = partnerSubscriptionPrice(service, basePriceNaira, rules);
  if (!resolved.isActive) throw new ApiError(403, 'This service is not included in your partner subscription.', 'PARTNER_SERVICE_DISABLED');
  return resolved.unitPrice;
}

export async function assertPartnerServiceEnabled(partnerId: string, service: string) {
  const subscriptionState = await prisma.partner.findUnique({ where: { id: partnerId }, select: { subscriptionPlanId: true, pendingSubscriptionPlanId: true } });
  if (subscriptionState?.pendingSubscriptionPlanId && !subscriptionState.subscriptionPlanId) {
    throw new ApiError(403, 'Your subscription needs renewal. Pay the exact assigned subscription amount to restore API access.', 'PARTNER_SUBSCRIPTION_RENEWAL_REQUIRED');
  }
  const rules = await getPartnerSubscriptionPricingRules(partnerId);
  const category = partnerSubscriptionCategoryForService(service);
  if (category && rules.size > 0 && !rules.get(category)?.isEnabled) {
    throw new ApiError(403, 'This service is not included in your partner subscription.', 'PARTNER_SERVICE_DISABLED');
  }
  const access = await prisma.partnerServiceAccess.findUnique({ where: { partnerId_service: { partnerId, service } }, select: { isEnabled: true } });
  if (access?.isEnabled === false) throw new ApiError(403, 'This service is not enabled for your partner account', 'PARTNER_SERVICE_DISABLED');
}

export async function listPartnerServicePriceOverrides(partnerId: string) {
  const rows = await prisma.partnerServicePrice.findMany({ where: { partnerId } });
  return new Map(rows.map((row) => [row.service, koboToNaira(row.priceKobo)]));
}

export async function setPartnerServicePriceOverride(partnerId: string, service: string, priceNaira: number | null) {
  if (priceNaira === null) return prisma.partnerServicePrice.deleteMany({ where: { partnerId, service } });
  return prisma.partnerServicePrice.upsert({
    where: { partnerId_service: { partnerId, service } },
    create: { partnerId, service, priceKobo: nairaToKobo(priceNaira) },
    update: { priceKobo: nairaToKobo(priceNaira) }
  });
}

export async function listPartnerServiceAccess(partnerId: string) {
  const rows = await prisma.partnerServiceAccess.findMany({ where: { partnerId }, select: { service: true, isEnabled: true } });
  return new Map(rows.map((row) => [row.service, row.isEnabled]));
}

export async function setPartnerServiceAccess(partnerId: string, service: string, isEnabled: boolean) {
  return prisma.partnerServiceAccess.upsert({
    where: { partnerId_service: { partnerId, service } },
    create: { partnerId, service, isEnabled },
    update: { isEnabled }
  });
}
