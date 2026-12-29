import { prisma } from '../lib/prisma.js';
import { koboToNaira, nairaToKobo } from '../lib/money.js';
import { ApiError } from '../middleware/error.js';

const DISCOUNT_BASIS_POINTS = 10_000;

export async function getPartnerSubscriptionDiscounts(partnerId: string) {
  const partner = await prisma.partner.findUnique({
    where: { id: partnerId },
    select: { subscriptionPlan: { select: { isActive: true, discounts: { select: { service: true, discountBasisPoints: true } } } } }
  });
  if (!partner?.subscriptionPlan?.isActive) return new Map<string, number>();
  return new Map(partner.subscriptionPlan.discounts.map((discount) => [discount.service, discount.discountBasisPoints]));
}

export function discountPartnerServicePrice(priceKobo: bigint, discountBasisPoints = 0) {
  const safeDiscount = Math.max(0, Math.min(DISCOUNT_BASIS_POINTS, Math.trunc(discountBasisPoints)));
  return (priceKobo * BigInt(DISCOUNT_BASIS_POINTS - safeDiscount)) / BigInt(DISCOUNT_BASIS_POINTS);
}

export function discountNairaPrice(priceNaira: number, discountBasisPoints = 0) {
  return koboToNaira(discountPartnerServicePrice(nairaToKobo(priceNaira), discountBasisPoints));
}

/** Returns the configured account-specific rate, or the shared partner rate. */
export async function resolvePartnerServicePrice(partnerId: string, service: string, defaultPriceNaira: number) {
  const [access, override, discounts] = await Promise.all([
    prisma.partnerServiceAccess.findUnique({
      where: { partnerId_service: { partnerId, service } },
      select: { isEnabled: true }
    }),
    prisma.partnerServicePrice.findUnique({
      where: { partnerId_service: { partnerId, service } },
      select: { priceKobo: true }
    }),
    getPartnerSubscriptionDiscounts(partnerId)
  ]);
  if (access?.isEnabled === false) {
    throw new ApiError(403, 'This service is not enabled for your partner account', 'PARTNER_SERVICE_DISABLED');
  }
  const basePriceKobo = override?.priceKobo ?? nairaToKobo(defaultPriceNaira);
  return koboToNaira(discountPartnerServicePrice(basePriceKobo, discounts.get(service) ?? 0));
}

export async function listPartnerServicePriceOverrides(partnerId: string) {
  const rows = await prisma.partnerServicePrice.findMany({ where: { partnerId } });
  return new Map(rows.map((row) => [row.service, koboToNaira(row.priceKobo)]));
}

export async function setPartnerServicePriceOverride(partnerId: string, service: string, priceNaira: number | null) {
  if (priceNaira === null) {
    return prisma.partnerServicePrice.deleteMany({ where: { partnerId, service } });
  }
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
