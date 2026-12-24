import {
  Wifi,
  Smartphone,
  ArrowLeftRight,
  Tv,
  Zap,
  GraduationCap,
  Globe2,
  ClipboardList,
  MessageSquare,
  Ticket,
  CreditCard,
  IdCard,
  Fingerprint,
  Briefcase,
  ShieldCheck,
  Receipt,
  Phone,
  Search,
  MapPin,
  Unlink,
  FilePenLine,
  Baby,
  Newspaper,
  Settings2,
  CarFront,
  CreditCard as BankCard,
  Landmark,
  SearchCheck,
  type LucideIcon,
} from 'lucide-react';

export type ServiceTint = 'gold' | 'bronze' | 'ember' | 'success' | 'ink';

/** Service families shown as ONE dashboard tile that holds several services. */
export type ServiceGroupId = 'nin' | 'bvn' | 'cac' | 'tin' | 'other';

/** Sections inside the Other Verifications page. */
export type OtherVerificationCategoryId = 'personal-id' | 'vehicle' | 'bank' | 'electricity';

export type ServiceItem = {
  label: string;
  /** Short, plain-language explanation shown on the coming-soon page and
   *  as a tooltip-ish subtitle — written for a first-time customer, not a
   *  developer. */
  description: string;
  icon: LucideIcon;
  route: string;
  tint: ServiceTint;
  /** false = tile still shows and is clickable, but leads to a friendly
   *  "coming soon on web" page instead of a dead link — mirrors the
   *  Flutter app's ComingSoonScreen for the same not-yet-built services
   *  (see major_data_link/lib/core/router/app_router.dart). */
  implemented: boolean;
  /** Maps to the `service` key(s) returned by GET /api/public/service-status
   *  (see major_data_link_backend/src/lib/service-status.ts). When present,
   *  DashboardPage checks this against that endpoint and shows an
   *  "Unavailable" badge if an admin has switched the service off — a
   *  string requires that one service to be active, an array requires ALL
   *  of them (used for Buy Airtime, which is really 4 independent
   *  per-network switches). Left unset for services made up of several
   *  independently-toggleable sub-types (CAC, NIN/BVN Modification, etc.)
   *  where a single dashboard badge couldn't represent the true state
   *  anyway - the backend still enforces those per sub-type either way. */
  statusKey?: string | string[];
  /** The family this service belongs to. For `cac` and `tin` the service lives
   *  inside its group's page (/cac-services, /tin-services) and has no tile of
   *  its own on the dashboard. For `nin` and `bvn` it is counted in the group's
   *  tile, which opens the existing NIN / BVN Services page. */
  group?: ServiceGroupId;
  /** Marks the dashboard tile that stands for a whole group. */
  hub?: ServiceGroupId;
  /** Section inside the Other Verifications page (only for `group: 'other'`). */
  category?: OtherVerificationCategoryId;
};

// BVN Modification is really 8 field-types × 2 enrollment groups
// (AGENCY/BANK) = 16 independently-toggleable ServicePricing rows (see
// bvn-modification.service.ts). Computed here instead of hand-typed to
// avoid a transcription slip across 16 near-identical strings.
const BVN_MODIFICATION_TYPES = ['NAME', 'PHONE', 'DOB', 'ADDRESS', 'NAME_DOB', 'NAME_PHONE', 'NAME_ADDRESS', 'DOB_PHONE'];
const BVN_MODIFICATION_STATUS_KEYS = BVN_MODIFICATION_TYPES.flatMap((t) => [
  `BVN_MODIFICATION_UPDATE_${t}`,
  `BVN_MODIFICATION_BANK_UPDATE_${t}`,
]);

// Mirrors the service list in
// major_data_link/lib/features/home/presentation/screens/services_screen.dart
// — same order, same set — so a customer moving between the app and the
// website sees one consistent menu.
export const SERVICES: ServiceItem[] = [
  { label: 'NIN Phone Verification', description: 'Verify a NIN using the registered phone number.', icon: IdCard, route: '/nin', tint: 'gold', implemented: true },
  { label: 'Phone Multiple', description: 'Find identity details using a registered phone number.', icon: Phone, route: '/phone', tint: 'bronze', implemented: true, group: 'nin', statusKey: ['NIN_PHONE_SLIP_PREMIUM', 'NIN_PHONE_SLIP_STANDARD', 'NIN_PHONE_SLIP_REGULAR', 'NIN_PHONE_PERSONAL_INFO_SLIP'] },
  { label: 'CAC Services', description: 'CAC registration and company verification services.', icon: Briefcase, route: '/cac-services', tint: 'success', implemented: true, hub: 'cac' },
  { label: 'CAC Registration', description: 'Request CAC registration and receive completed files.', icon: Briefcase, route: '/cac', tint: 'success', implemented: true, group: 'cac', statusKey: ['CAC_SOLE', 'CAC_PARTNERSHIP', 'CAC_LLC'] },
  { label: 'BVN Verification', description: 'Generate a BVN verification slip.', icon: Fingerprint, route: '/bvn', tint: 'ember', implemented: true, group: 'bvn' },
  { label: 'IPE Clearance (Instant)', description: 'Submit a tracking ID for instant IPE clearance.', icon: ShieldCheck, route: '/ipe', tint: 'gold', implemented: true, group: 'nin', statusKey: 'IPE_CLEARANCE' },
  { label: 'Validation', description: 'Submit a NIN record validation request.', icon: ClipboardList, route: '/validation', tint: 'bronze', implemented: true, group: 'nin', statusKey: ['NIN_VALIDATION_GENERAL', 'NIN_VALIDATION_NO_RECORD', 'NIN_VALIDATION_SIM', 'NIN_VALIDATION_BANK', 'NIN_VALIDATION_UPDATE_RECORDS', 'NIN_VALIDATION_MODIFICATION', 'NIN_VALIDATION_PHOTO_ERROR', 'NIN_VALIDATION_VNIN', 'NIN_VALIDATION_JAMB'] },
  { label: 'Personalization', description: 'Process a NIN personalization tracking request.', icon: MapPin, route: '/tracking', tint: 'success', implemented: true, group: 'nin', statusKey: 'NIN_PERSONALIZATION' },
  { label: 'BVN Retrieval', description: 'Retrieve BVN details using name and registered phone number.', icon: Search, route: '/bvn-ret', tint: 'ember', implemented: true, group: 'bvn', statusKey: 'BVN_RETRIEVAL' },
  { label: 'Self Service Unlink', description: 'Submit an identity delinking request.', icon: Unlink, route: '/delink', tint: 'gold', implemented: true, group: 'nin', statusKey: 'NIN_DELINKING' },
  { label: 'NIN Modifications', description: 'Request corrections to NIN records.', icon: FilePenLine, route: '/nin-modification', tint: 'bronze', implemented: true, statusKey: ['NIN_MODIFICATION_UPDATE_NAME', 'NIN_MODIFICATION_UPDATE_PHONE', 'NIN_MODIFICATION_UPDATE_DOB', 'NIN_MODIFICATION_UPDATE_ADDRESS', 'NIN_MODIFICATION_UPDATE_NAME_DOB', 'NIN_MODIFICATION_UPDATE_NAME_PHONE'] },
  { label: 'Birth Attestation', description: 'Submit a birth attestation request for manual processing.', icon: Baby, route: '/attestation', tint: 'success', implemented: true, statusKey: 'BIRTH_ATTESTATION' },
  { label: 'TIN Services', description: 'TIN certificate, TIN lookups and tax verification services.', icon: Receipt, route: '/tin-services', tint: 'ember', implemented: true, hub: 'tin' },
  { label: 'TIN Certificate', description: 'Request a company or individual TIN. Our team files it and delivers the certificate to Deliveries.', icon: Receipt, route: '/tin', tint: 'ember', implemented: true, group: 'tin' },
  { label: 'TIN Verification', description: 'Verify a Tax Identification Number.', icon: Receipt, route: '/data-verification?service=tin', tint: 'ink', implemented: true, group: 'tin', statusKey: 'TECHHUB_DATA_TIN' },
  { label: 'Get TIN with NIN', description: 'Look up a TIN using an 11 digit NIN.', icon: IdCard, route: '/data-verification?service=tin_by_nin', tint: 'gold', implemented: true, group: 'tin', statusKey: 'TECHHUB_DATA_TIN_BY_NIN' },
  { label: 'Get TIN with Phone', description: 'Look up a TIN using a registered phone number.', icon: Phone, route: '/data-verification?service=tin_by_phone', tint: 'bronze', implemented: true, group: 'tin', statusKey: 'TECHHUB_DATA_TIN_BY_PHONE' },
  { label: 'Get TIN with CAC', description: 'Look up a TIN using a CAC RC number.', icon: Briefcase, route: '/data-verification?service=tin_by_cac', tint: 'success', implemented: true, group: 'tin', statusKey: 'TECHHUB_DATA_TIN_BY_CAC' },
  { label: 'Tax Clearance Certificate', description: 'Verify a Tax Clearance Certificate or FIRS identifier.', icon: Receipt, route: '/data-verification?service=tcc', tint: 'ember', implemented: true, group: 'tin', statusKey: 'TECHHUB_DATA_TCC' },
  { label: 'Business Tax Number', description: 'Verify a business tax number.', icon: Receipt, route: '/data-verification?service=business_tax', tint: 'gold', implemented: true, group: 'tin', statusKey: 'TECHHUB_DATA_BUSINESS_TAX' },
  { label: 'CAC Basic', description: 'Verify a CAC company or business registration.', icon: Briefcase, route: '/data-verification?service=cac_basic', tint: 'success', implemented: true, group: 'cac', statusKey: 'TECHHUB_DATA_CAC_BASIC' },
  { label: 'CAC Basic Premium', description: 'Run a premium CAC company verification.', icon: Briefcase, route: '/data-verification?service=cac_premium', tint: 'success', implemented: true, group: 'cac', statusKey: 'TECHHUB_DATA_CAC_PREMIUM' },
  { label: 'CAC Advanced', description: 'Run an advanced CAC verification with directors.', icon: Briefcase, route: '/data-verification?service=cac_advance', tint: 'success', implemented: true, group: 'cac', statusKey: 'TECHHUB_DATA_CAC_ADVANCE' },
  { label: 'SCUML Verification', description: 'Verify a company SCUML number.', icon: ShieldCheck, route: '/data-verification?service=scuml', tint: 'ink', implemented: true, group: 'cac', statusKey: 'TECHHUB_DATA_SCUML' },
  { label: 'Other Verifications', description: "Voter's card, driver's licence, passport, vehicle, BVN and bank account, and electricity meter checks.", icon: SearchCheck, route: '/other-verifications', tint: 'gold', implemented: true, hub: 'other' },
  { label: "Voter's Card (VIN)", description: 'Verify voter details using VIN and personal information.', icon: IdCard, route: '/data-verification?service=voters_card', tint: 'bronze', implemented: true, group: 'other', category: 'personal-id', statusKey: 'TECHHUB_DATA_VOTERS_CARD' },
  { label: "Driver's Licence", description: 'Verify a driver licence with the holder’s name.', icon: IdCard, route: '/data-verification?service=drivers_license', tint: 'gold', implemented: true, group: 'other', category: 'personal-id', statusKey: 'TECHHUB_DATA_DRIVERS_LICENSE' },
  { label: 'International Passport', description: 'Verify passport details using passport number, NIN and date of birth.', icon: IdCard, route: '/data-verification?service=passport', tint: 'bronze', implemented: true, group: 'other', category: 'personal-id', statusKey: 'TECHHUB_DATA_PASSPORT' },
  { label: 'Vehicle Plate Number', description: 'Verify vehicle details by plate number.', icon: CarFront, route: '/data-verification?service=plate_number', tint: 'gold', implemented: true, group: 'other', category: 'vehicle', statusKey: 'TECHHUB_DATA_PLATE_NUMBER' },
  { label: 'Vehicle Plate Advanced', description: 'Run an advanced vehicle plate lookup.', icon: CarFront, route: '/data-verification?service=plate_advance', tint: 'ember', implemented: true, group: 'other', category: 'vehicle', statusKey: 'TECHHUB_DATA_PLATE_ADVANCE' },
  { label: 'Vehicle Chassis / VIN', description: 'Verify a vehicle using chassis or VIN.', icon: CarFront, route: '/data-verification?service=vin_chassis', tint: 'ink', implemented: true, group: 'other', category: 'vehicle', statusKey: 'TECHHUB_DATA_VIN_CHASSIS' },
  { label: 'Bank Account Name', description: 'Verify the name linked to a bank account.', icon: BankCard, route: '/data-verification?service=bank_account', tint: 'success', implemented: true, group: 'other', category: 'bank', statusKey: 'TECHHUB_DATA_BANK_ACCOUNT' },
  { label: 'Bank Account Name Match', description: 'Compare a bank account name against a supplied name.', icon: BankCard, route: '/data-verification?service=bank_account_match', tint: 'success', implemented: true, group: 'other', category: 'bank', statusKey: 'TECHHUB_DATA_BANK_ACCOUNT_MATCH' },
  { label: 'BVN and Bank Account Match', description: 'Check that a BVN and bank account belong together.', icon: BankCard, route: '/data-verification?service=bvn_bank_verify', tint: 'success', implemented: true, group: 'other', category: 'bank', statusKey: 'TECHHUB_DATA_BVN_BANK_VERIFY' },
  { label: 'Electricity Meter Address', description: 'Look up the address linked to an electricity meter.', icon: Zap, route: '/data-verification?service=meter_address', tint: 'gold', implemented: true, group: 'other', category: 'electricity', statusKey: 'TECHHUB_DATA_METER_ADDRESS' },
  { label: 'Newspaper Publication', description: 'Submit a newspaper publication request.', icon: Newspaper, route: '/newspaper', tint: 'gold', implemented: true, statusKey: 'NEWSPAPER_PUBLICATION' },
  { label: 'Demographic Search', description: 'Search NIN records using demographic details.', icon: Search, route: '/demo', tint: 'bronze', implemented: true, group: 'nin', statusKey: 'NIN_DEMOGRAPHIC' },
  { label: 'BVN Licence Creation', description: 'Create a BVN licence onboarding request.', icon: Fingerprint, route: '/bvn-license', tint: 'gold', implemented: true, group: 'bvn', statusKey: 'BVN_LICENSE_ONBOARDING' },
  { label: 'BVN Modification', description: 'Submit a BVN modification request for processing.', icon: FilePenLine, route: '/bvn-modification', tint: 'bronze', implemented: true, statusKey: BVN_MODIFICATION_STATUS_KEYS },
  { label: 'BVN CRM', description: 'Submit a BVN CRM Ticket ID for follow-up.', icon: Settings2, route: '/bvn-crm', tint: 'gold', implemented: true, statusKey: 'BVN_CRM' },
  {
    label: 'Buy Data',
    description: 'Get data bundles for MTN, Glo, Airtel or 9mobile, delivered instantly.',
    icon: Wifi,
    route: '/buy-data',
    tint: 'gold',
    implemented: true,
    statusKey: 'DATA_BUNDLE_PURCHASE',
  },
  {
    label: 'Buy Airtime',
    description: 'Top up any Nigerian network in seconds.',
    icon: Smartphone,
    route: '/buy-airtime',
    tint: 'bronze',
    implemented: true,
    statusKey: ['AIRTIME_MTN', 'AIRTIME_GLO', 'AIRTIME_AIRTEL', 'AIRTIME_9MOBILE'],
  },
  {
    label: 'Airtime to Cash',
    description: 'Convert excess airtime back into your wallet balance.',
    icon: ArrowLeftRight,
    route: '/airtime-to-cash',
    tint: 'success',
    implemented: false,
  },
  {
    label: 'Cable TV',
    description: 'Renew DStv, GOtv or Startimes subscriptions.',
    icon: Tv,
    route: '/cable-tv',
    tint: 'ember',
    implemented: false,
  },
  {
    label: 'Electricity',
    description: 'Buy prepaid or postpaid electricity tokens.',
    icon: Zap,
    route: '/electricity',
    tint: 'gold',
    implemented: false,
  },
  {
    label: 'Result Checkers',
    description: 'Buy WAEC, NECO, NABTEB or NBAIS result checker tokens.',
    icon: GraduationCap,
    route: '/result-checkers',
    tint: 'bronze',
    implemented: true,
    statusKey: ['WAEC_PIN', 'NECO_PIN', 'NABTEB_PIN', 'NBAIS_PIN'],
  },
  {
    label: 'JAMB Services',
    description: 'Request JAMB result, admission and O-level services securely.',
    icon: ClipboardList,
    route: '/jamb-services',
    tint: 'ember',
    implemented: true,
    statusKey: 'JAMB_SERVICE_REQUEST',
  },
  {
    label: 'School Website',
    description: 'Explore EduTrac and subscribe to a school website plan.',
    icon: Globe2,
    route: '/school-website',
    tint: 'success',
    implemented: true,
    statusKey: ['SCHOOL_WEBSITE_MONTHLY', 'SCHOOL_WEBSITE_TERMLY', 'SCHOOL_WEBSITE_ANNUAL'],
  },
  {
    label: 'Bulk SMS',
    description: 'Send SMS to many recipients at once.',
    icon: MessageSquare,
    route: '/bulk-sms',
    tint: 'success',
    implemented: false,
  },
  {
    label: 'Recharge Card',
    description: 'Print recharge card PINs in bulk.',
    icon: Ticket,
    route: '/recharge-card',
    tint: 'gold',
    implemented: false,
  },
  {
    label: 'Data Card',
    description: 'Print data card PINs in bulk.',
    icon: CreditCard,
    route: '/data-card',
    tint: 'bronze',
    implemented: false,
  },
  {
    label: 'NIN Services',
    description: 'NIN slips, validation and related lookups.',
    icon: IdCard,
    route: '/nin-services',
    tint: 'ink',
    implemented: true,
    hub: 'nin',
  },
  {
    label: 'BVN Services',
    description: 'BVN slips and lookups.',
    icon: Fingerprint,
    route: '/bvn-services',
    tint: 'ember',
    implemented: true,
    hub: 'bvn',
  },
  {
    label: 'SCUML Registration',
    description: 'SCUML registration for regulated businesses.',
    icon: ShieldCheck,
    route: '/scuml-registration',
    tint: 'gold',
    implemented: false,
    group: 'cac',
  },
];

export const TINT_CLASSES: Record<ServiceTint, { bg: string; text: string }> = {
  gold: { bg: 'bg-gold-500/12', text: 'text-gold-600' },
  bronze: { bg: 'bg-bronze-500/12', text: 'text-bronze-700' },
  ember: { bg: 'bg-ember-500/12', text: 'text-ember-600' },
  success: { bg: 'bg-success-500/12', text: 'text-success-600' },
  ink: { bg: 'bg-ink/8', text: 'text-ink' },
};


/**
 * A tile with no statusKey is never marked inactive (multi-sub-type services
 * like NIN/BVN Modification - the backend still enforces those per sub-type on
 * submit). `null` inactiveKeys means the /public/service-status fetch hasn't
 * resolved (or failed) yet - default to available rather than flashing an
 * incorrect "Unavailable" badge for a moment.
 */
export function isServiceInactive(statusKey: string | string[] | undefined, inactiveKeys: Set<string> | null): boolean {
  if (!statusKey || !inactiveKeys) return false;
  const keys = Array.isArray(statusKey) ? statusKey : [statusKey];
  return keys.every((key) => inactiveKeys.has(key));
}

export type ServiceGroupMeta = {
  label: string;
  /** Page the group's dashboard tile opens. */
  route: string;
  /** Short list of what is inside, shown under the active-service count. */
  summary: string;
  /** Services that live inside the group's page but have no catalog tile of
   *  their own (the NIN / BVN slip itself), so they still count. */
  extraServices: number;
  /** Image used for the group tile and for every service inside the group's
   *  page. Only set for groups that have their own page of tiles. */
  image?: string;
  description?: string;
};

export const SERVICE_GROUPS: Record<ServiceGroupId, ServiceGroupMeta> = {
  nin: { label: 'NIN Services', route: '/nin-services', summary: 'Verification, Validation, IPE, Personalization and more', extraServices: 1 },
  bvn: { label: 'BVN Services', route: '/bvn-services', summary: 'Verification, Retrieval and Licence Creation', extraServices: 0 },
  other: {
    label: 'Other Verifications',
    route: '/other-verifications',
    summary: "Voter's card, Driver's licence, Passport, Vehicle, Bank and more",
    extraServices: 0,
    description: "Voter's card, driver's licence, passport, vehicle, bank account and electricity meter checks.",
  },
  cac: {
    label: 'CAC Services',
    route: '/cac-services',
    summary: 'Registration, Basic, Premium, Advanced and more',
    extraServices: 0,
    image: '/branding/CAC Services.png',
    description: 'CAC business registration and company verification, all in one place.',
  },
  tin: {
    label: 'TIN Services',
    route: '/tin-services',
    summary: 'Certificate, Verification, Get TIN, Tax Clearance and more',
    extraServices: 0,
    image: '/branding/TIN Certificate.png',
    description: 'TIN certificate, TIN lookups and tax verification, all in one place.',
  },
};

/** Groups whose services are shown inside their own page instead of as separate dashboard tiles. */
export const GROUPS_WITH_OWN_PAGE: ServiceGroupId[] = ['cac', 'tin', 'other'];

/** Services that count as available right now (built and not switched off by an admin). */
export function activeServicesIn(group: ServiceGroupId, inactiveKeys: Set<string> | null): ServiceItem[] {
  return SERVICES.filter((service) => service.group === group && service.implemented && !isServiceInactive(service.statusKey, inactiveKeys));
}

export function activeServiceCount(group: ServiceGroupId, inactiveKeys: Set<string> | null): number {
  return activeServicesIn(group, inactiveKeys).length + SERVICE_GROUPS[group].extraServices;
}

export const OTHER_VERIFICATION_CATEGORIES: { id: OtherVerificationCategoryId; label: string; icon: LucideIcon; tint: ServiceTint }[] = [
  { id: 'personal-id', label: 'Personal ID', icon: IdCard, tint: 'bronze' },
  { id: 'vehicle', label: 'Vehicle', icon: CarFront, tint: 'ember' },
  { id: 'bank', label: 'Bank', icon: Landmark, tint: 'success' },
  { id: 'electricity', label: 'Electricity', icon: Zap, tint: 'gold' },
];
