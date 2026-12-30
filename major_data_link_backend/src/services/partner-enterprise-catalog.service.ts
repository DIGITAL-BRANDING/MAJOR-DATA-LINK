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
import { getPartnerSubscriptionPricingRules, listPartnerServiceAccess, listPartnerServicePriceOverrides, partnerSubscriptionPrice } from './partner-service-pricing.service.js';

/** Partner-facing flat-rate catalog with account-specific prices applied. */
export async function listPartnerEnterprisePrices(partnerId: string) {
  const [pins, verification, cac, bvnMod, ninMod, newspaper, birth, bvnCrm, bvnLicense, jamb, overrides, access, rules] = await Promise.all([
    listServicePricesForAdmin(), listVerificationPricesForAdmin(), listCacPricesForAdmin(), listBvnModificationPricesForAdmin(),
    listModificationPricesForAdmin(), listNewspaperPublicationPriceForAdmin(), listBirthAttestationPriceForAdmin(),
    listBvnCrmPriceForAdmin(), listBvnLicensePriceForAdmin(), listJambPricesForAdmin(), listPartnerServicePriceOverrides(partnerId),
    listPartnerServiceAccess(partnerId), getPartnerSubscriptionPricingRules(partnerId)
  ]);
  const rows = [
    ...pins.map((row) => ({ ...row, provider: 'inventory' })),
    ...verification.filter((row) => row.service !== 'IPE_CLEARANCE'),
    ...cac, ...bvnMod, ...ninMod, ...newspaper, ...birth, ...bvnCrm, ...bvnLicense, ...jamb
  ];
  return rows.map((row) => {
    const price = partnerSubscriptionPrice(row.service, overrides.get(row.service) ?? row.partner_selling_price ?? row.selling_price ?? row.provider_cost, rules);
    return {
      service: row.service,
      label: row.label,
      unitPrice: price.unitPrice,
      isActive: row.is_active && access.get(row.service) !== false && price.isActive
    };
  });
}
