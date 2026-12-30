import type { Prisma } from '@prisma/client';

// Keep auth/profile reads independent from optional subscription columns so
// partners can still sign in during a delayed subscription migration.
export const PARTNER_PORTAL_PROFILE_SELECT = {
  id: true,
  businessName: true,
  email: true,
  phone: true,
  contactName: true,
  companyRegistrationNumber: true,
  businessType: true,
  websiteUrl: true,
  useCase: true,
  expectedMonthlyVolume: true,
  requestedServices: true,
  integrationEnvironment: true,
  technicalContactEmail: true,
  technicalContactPhone: true,
  enterpriseOfferCode: true,
  status: true,
  walletBalanceKobo: true,
  createdAt: true,
  resendContactId: true
} satisfies Prisma.PartnerSelect;

export const PARTNER_PORTAL_LOGIN_SELECT = {
  ...PARTNER_PORTAL_PROFILE_SELECT,
  passwordHash: true,
  passwordFailures: true,
  passwordFailureAt: true,
  passwordLockedUntil: true
} satisfies Prisma.PartnerSelect;
