import { koboToNaira } from '../lib/money.js';
import { prisma } from '../lib/prisma.js';
import { listServicePricesForAdmin } from './result-pin.service.js';
import { listVerificationPricesForAdmin } from './verification.service.js';
import { listCacPricesForAdmin } from './cac.service.js';
import { listBvnModificationPricesForAdmin } from './bvn-modification.service.js';
import { listModificationPricesForAdmin } from './nin-modification.service.js';
import { listNewspaperPublicationPriceForAdmin } from './newspaper-publication.service.js';
import { listBirthAttestationPriceForAdmin } from './birth-attestation.service.js';
import { listBvnCrmPriceForAdmin } from './bvn-crm.service.js';
import { listBvnLicensePriceForAdmin } from './bvn-license-onboarding.service.js';
import { listJambPricesForAdmin } from './jamb-pricing.service.js';
import { discountNairaPrice, getPartnerSubscriptionDiscounts, listPartnerServiceAccess, listPartnerServicePriceOverrides } from './partner-service-pricing.service.js';

/** Full service list used to configure subscription discounts in the admin UI. */
export async function listPartnerDiscountableServices() {
  const [pins, verification, cac, bvnMod, ninMod, newspaper, birth, bvnCrm, bvnLicense, jamb, configured] = await Promise.all([
    listServicePricesForAdmin(), listVerificationPricesForAdmin(), listCacPricesForAdmin(), listBvnModificationPricesForAdmin(),
    listModificationPricesForAdmin(), listNewspaperPublicationPriceForAdmin(), listBirthAttestationPriceForAdmin(),
    listBvnCrmPriceForAdmin(), listBvnLicensePriceForAdmin(), listJambPricesForAdmin(),
    prisma.servicePricing.findMany({ select: { service: true, label: true, isActive: true } })
  ]);
  const rows = [
    ...pins,
    ...verification.filter((row) => row.service !== 'IPE_CLEARANCE'),
    ...cac, ...bvnMod, ...ninMod, ...newspaper, ...birth, ...bvnCrm, ...bvnLicense, ...jamb,
    ...configured.map((row) => ({ service: row.service, label: row.label, is_active: row.isActive }))
  ];
  const unique = new Map<string, { service: string; label: string; is_active: boolean }>();
  for (const row of rows) {
    if (!unique.has(row.service)) unique.set(row.service, { service: row.service, label: row.label, is_active: row.is_active });
  }
  return [...unique.values()].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.label.localeCompare(b.label));
}

/** Partner-facing flat-rate catalog with account-specific prices applied. */
export async function listPartnerEnterprisePrices(partnerId: string) {
  const [pins, verification, cac, bvnMod, ninMod, newspaper, birth, bvnCrm, bvnLicense, jamb, overrides, access, discounts] = await Promise.all([
    listServicePricesForAdmin(), listVerificationPricesForAdmin(), listCacPricesForAdmin(), listBvnModificationPricesForAdmin(),
    listModificationPricesForAdmin(), listNewspaperPublicationPriceForAdmin(), listBirthAttestationPriceForAdmin(),
    listBvnCrmPriceForAdmin(), listBvnLicensePriceForAdmin(), listJambPricesForAdmin(), listPartnerServicePriceOverrides(partnerId),
    listPartnerServiceAccess(partnerId), getPartnerSubscriptionDiscounts(partnerId)
  ]);
  const rows = [
    ...pins.map((row) => ({ ...row, provider: 'inventory' })),
    ...verification.filter((row) => row.service !== 'IPE_CLEARANCE'),
    ...cac, ...bvnMod, ...ninMod, ...newspaper, ...birth, ...bvnCrm, ...bvnLicense, ...jamb
  ];
  return rows.map((row) => ({
    service: row.service,
    label: row.label,
    unitPrice: discountNairaPrice(overrides.get(row.service) ?? row.partner_selling_price ?? row.selling_price ?? row.provider_cost, discounts.get(row.service) ?? 0),
    isActive: row.is_active && access.get(row.service) !== false
  }));
}
