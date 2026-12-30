import type { PartnerSubscriptionServiceCategory } from '@prisma/client';

export const PARTNER_SUBSCRIPTION_CATEGORIES: readonly PartnerSubscriptionServiceCategory[] = [
  'NIN_SLIPS', 'BVN_SLIPS', 'IPE', 'VALIDATION', 'PERSONALIZATION',
  'NIN_MODIFICATION', 'BVN_MODIFICATION_BANKS', 'AGENCY_BVN_MODIFICATION', 'AIRTIME', 'DATA'
];

export const PARTNER_SUBSCRIPTION_CATEGORY_LABELS: Record<PartnerSubscriptionServiceCategory, string> = {
  NIN_SLIPS: 'All NIN slip verifications',
  BVN_SLIPS: 'All BVN slips',
  IPE: 'IPE clearance',
  VALIDATION: 'NIN validation',
  PERSONALIZATION: 'NIN personalization',
  NIN_MODIFICATION: 'NIN modification',
  BVN_MODIFICATION_BANKS: 'BVN modification for banks',
  AGENCY_BVN_MODIFICATION: 'Agency BVN modification',
  AIRTIME: 'Airtime',
  DATA: 'Data'
};

export function partnerSubscriptionCategoryForService(service: string): PartnerSubscriptionServiceCategory | null {
  const normalized = service.trim().toUpperCase();
  if (normalized === 'AIRTIME' || normalized === 'AIRTIME_PURCHASE' || normalized.startsWith('AIRTIME_')) return 'AIRTIME';
  if (normalized === 'DATA' || normalized === 'DATA_PURCHASE' || normalized.startsWith('DATA_')) return 'DATA';
  if (normalized.startsWith('NIN_SLIP_') || normalized.startsWith('NIN_PHONE_SLIP_') || normalized.startsWith('NIN_VERIFICATION_') || normalized === 'NIN_PERSONAL_INFO_SLIP' || normalized === 'NIN_PHONE_PERSONAL_INFO_SLIP' || normalized === 'NIN_DEMOGRAPHIC') return 'NIN_SLIPS';
  if (normalized.startsWith('BVN_SLIP_') || normalized.startsWith('BVN_VERIFICATION_')) return 'BVN_SLIPS';
  if (normalized === 'IPE_CLEARANCE' || normalized.startsWith('IPE_CLEARANCE_')) return 'IPE';
  if (normalized.startsWith('NIN_VALIDATION_')) return 'VALIDATION';
  if (normalized === 'NIN_PERSONALIZATION' || normalized.startsWith('NIN_PERSONALIZATION_')) return 'PERSONALIZATION';
  if (normalized.startsWith('NIN_MODIFICATION_') || normalized === 'NIN_DELINKING') return 'NIN_MODIFICATION';
  if (normalized.startsWith('BVN_MODIFICATION_BANK_')) return 'BVN_MODIFICATION_BANKS';
  if (normalized.startsWith('BVN_MODIFICATION_') || normalized === 'BVN_CRM' || normalized === 'BVN_LICENSE_ONBOARDING') return 'AGENCY_BVN_MODIFICATION';
  return null;
}

export function isPartnerSubscriptionPercentCategory(category: PartnerSubscriptionServiceCategory) {
  return category === 'AIRTIME' || category === 'DATA';
}
