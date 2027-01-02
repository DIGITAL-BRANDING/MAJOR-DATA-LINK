import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { nanoid } from 'nanoid';
import { koboToNaira, nairaToKobo } from '../lib/money.js';
import { env } from '../config/env.js';
import { mergeSealedPII, openPII, sealPII } from '../lib/pii.js';
import {
  compactVerificationSlipPii,
  compactVerificationUserData,
  findVerificationSlipArtifact,
  isVerificationSlipExpired,
  VERIFICATION_SLIP_RETENTION_MS
} from '../lib/verification-slip.js';
import { prisma } from '../lib/prisma.js';
import { publicVerificationMessage } from '../lib/public-verification-message.js';
import { verificationFailureReason } from '../lib/verification-failure-reason.js';
import { ApiError } from '../middleware/error.js';
import { debitWallet, refundWallet } from './wallet.service.js';
import { recordProviderDebit } from './provider-ledger.service.js';
import { flagPendingReconciliation } from './provider-reconciliation.service.js';
import {
  techhubService,
  type TechhubBvnTier,
  type TechhubSlipResult,
  type TechhubSlipTier,
  type TechhubDataVerifyResult,
  type TechhubAsyncSubmitResult,
  type TechhubAsyncStatusResult
} from './techhub.service.js';
import { franceverifiedSlipAdapter } from './franceverified-slip-adapter.service.js';
import { abjikTechService, abjikTicketService } from './abjiktech.service.js';
import type { IdentitySlipTier } from '../lib/render-identity-slip-pdf.js';
import { submitNinValidationFV, checkNinValidationFV } from './franceverified-nin-validation-adapter.service.js';
import { checkIpeClearanceFV, submitIpeClearanceFV } from './franceverified-ipe-adapter.service.js';
import { hubbuService, hubbuIdempotencyKey, hubbuRequestHash } from './hubbu.service.js';
import { monnifyVerificationService } from './monnify-verification.service.js';
import { verifyPlatformService } from './verifyplatform.service.js';
import { hkVerifyService } from './hkverify.service.js';
import { adaptUnsupportedSlip } from './verification-slip-adapter.service.js';
import { isProviderEnabled } from './provider-settings.service.js';
import { getVerificationFallbackOrder } from './provider-settings.service.js';
import { notifyUser } from './notification.service.js';
import { enqueueUserNotificationDelivery } from './notification-delivery.service.js';
import { getPartnerSubscriptionPricingRules, partnerSubscriptionPrice } from './partner-service-pricing.service.js';

const VERIFICATION_REPLAY_GRACE_MS = 120_000;
const STALE_VERIFICATION_LOOKUP_MS = 5 * 60_000;

/**
 * Which upstream API actually fulfils a given ServicePricing row right now -
 * admin-editable per service, NOT a global switch. See the `provider` column
 * comment on ServicePricing in schema.prisma. Add a new value here (and a
 * matching branch in slipCallFor()/asyncCallFor() below) whenever a service
 * gains a second real provider - so far that's only the four NIN/BVN slip
 * flows (FranceVerified's JSON-only responses get turned into a PDF by
 * franceverified-slip-adapter.service.ts).
 */
/** `manual` keeps an accepted request in our encrypted queue for an admin. */
export type VerificationProvider = 'hkverify' | 'techhub' | 'abjiktech' | 'franceverified' | 'hubbu' | 'monnify' | 'verifyplatform' | 'manual';

/**
 * Emits operational timing and the selected service provider: no user ID,
 * identifier, ticket, or response body. This gives us a production latency
 * baseline and provider-level failure signal without logging PII.
 */
async function timedVerificationCall<T>(
  service: string,
  operation: 'lookup' | 'submit' | 'status',
  call: () => Promise<T>,
  options: { provider?: VerificationProvider; succeeded?: (result: T) => boolean } = {}
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await call();
    const outcome = options.succeeded ? (options.succeeded(result) ? 'success' : 'failed') : 'completed';
    console.info('[verification] upstream timing', JSON.stringify({ service, ...(options.provider ? { provider: options.provider } : {}), operation, duration_ms: Date.now() - startedAt, outcome }));
    return result;
  } catch (error) {
    console.warn('[verification] upstream timing', JSON.stringify({ service, ...(options.provider ? { provider: options.provider } : {}), operation, duration_ms: Date.now() - startedAt, outcome: 'error' }));
    throw error;
  }
}

/**
 * Matches VerificationServiceX.key in the Flutter app's
 * lib/features/verification/presentation/providers/verification_provider.dart
 * - keep the two in sync if either side ever adds/renames a service.
 */
const SERVICE_KEYS = [
  'NIN_SLIP_PREMIUM',
  'NIN_SLIP_STANDARD',
  'NIN_SLIP_REGULAR',
  'NIN_SLIP_VNIN',
  'NIN_SLIP_BASIC',
  'NIN_PERSONAL_INFO_SLIP',
  'NIN_PHONE_SLIP_PREMIUM',
  'NIN_PHONE_SLIP_STANDARD',
  'NIN_PHONE_SLIP_REGULAR',
  'NIN_PHONE_PERSONAL_INFO_SLIP',
  'NIN_DEMOGRAPHIC',
  'BVN_SLIP_PREMIUM',
  'BVN_SLIP_STANDARD',
  'NIN_DELINKING',
  'NIN_VALIDATION_GENERAL',
  'NIN_VALIDATION_NO_RECORD',
  'NIN_VALIDATION_SIM',
  'NIN_VALIDATION_BANK',
  'NIN_VALIDATION_UPDATE_RECORDS',
  'NIN_VALIDATION_MODIFICATION',
  'NIN_VALIDATION_PHOTO_ERROR',
  'NIN_VALIDATION_VNIN',
  'NIN_VALIDATION_JAMB',
  'NIN_PERSONALIZATION',
  'BVN_RETRIEVAL',
  'IPE_CLEARANCE',
  'IPE_CLEARANCE_GET_OLD_TRACKING_ID',
  'IPE_CLEARANCE_INPROCESSING_ERROR',
  'IPE_CLEARANCE_TRACKING_IS_BEING_PROCESSED',
  'IPE_CLEARANCE_MODIFICATION_IPE',
  'IPE_CLEARANCE_HIT_BLOCKED',
  // User-facing provider-pinned tiles: V1=Techhub, V2=AbjikTech,
  // V3=FranceVerified and V4=Hubbu. Each version has independent prices.
  // These provider-pinned choices let users select among providers during
  // outages, with an independent retail and partner price per slip tier.
  'NIN_VERIFICATION_V1_PREMIUM',
  'NIN_VERIFICATION_V1_STANDARD',
  'NIN_VERIFICATION_V1_REGULAR',
  'NIN_VERIFICATION_V1_VNIN',
  'NIN_VERIFICATION_V1_PERSONAL',
  'NIN_VERIFICATION_V2_PREMIUM',
  'NIN_VERIFICATION_V2_STANDARD',
  'NIN_VERIFICATION_V2_REGULAR',
  'NIN_VERIFICATION_V2_VNIN',
  // AbjikTech supports the V2 personal-info lookup but not smart/portrait.
  'NIN_VERIFICATION_V2_PERSONAL',
  'NIN_VERIFICATION_V3_PREMIUM', 'NIN_VERIFICATION_V3_STANDARD', 'NIN_VERIFICATION_V3_REGULAR',
  'NIN_VERIFICATION_V3_VNIN', 'NIN_VERIFICATION_V3_SMART', 'NIN_VERIFICATION_V3_PORTRAIT', 'NIN_VERIFICATION_V3_PERSONAL',
  'NIN_VERIFICATION_V4_PREMIUM', 'NIN_VERIFICATION_V4_STANDARD', 'NIN_VERIFICATION_V4_REGULAR', 'NIN_VERIFICATION_V4_VNIN', 'NIN_VERIFICATION_V4_PERSONAL',
  'NIN_VERIFICATION_V5_PREMIUM', 'NIN_VERIFICATION_V5_STANDARD', 'NIN_VERIFICATION_V5_REGULAR', 'NIN_VERIFICATION_V5_VNIN', 'NIN_VERIFICATION_V5_PERSONAL',
  // Same provider-pinned pattern as the NIN verification tiles above, extended to
  // the By-Phone and By-Demographic lookups - a customer can route around a
  // Techhub outage on these too instead of being stuck on the single
  // admin-routed NIN_PHONE_SLIP_*/NIN_DEMOGRAPHIC service, which has no
  // customer-facing fallback if Techhub's phone/demographic endpoint is
  // failing. VNIN has no by-phone equivalent (see NIN_BY_PHONE_PATH's
  // comment in techhub.service.ts), so no V1/V2 VNIN variant here either.
  'NIN_PHONE_SLIP_V1_PREMIUM',
  'NIN_PHONE_SLIP_V1_STANDARD',
  'NIN_PHONE_SLIP_V1_REGULAR',
  'NIN_PHONE_SLIP_V1_PERSONAL',
  'NIN_PHONE_SLIP_V2_PREMIUM',
  'NIN_PHONE_SLIP_V2_STANDARD',
  'NIN_PHONE_SLIP_V2_REGULAR',
  'NIN_PHONE_SLIP_V2_PERSONAL',
  'NIN_PHONE_SLIP_V3_PREMIUM', 'NIN_PHONE_SLIP_V3_STANDARD', 'NIN_PHONE_SLIP_V3_REGULAR', 'NIN_PHONE_SLIP_V3_PERSONAL',
  'NIN_PHONE_SLIP_V4_PREMIUM', 'NIN_PHONE_SLIP_V4_STANDARD', 'NIN_PHONE_SLIP_V4_REGULAR', 'NIN_PHONE_SLIP_V4_PERSONAL',
  'NIN_PHONE_SLIP_V5_PREMIUM', 'NIN_PHONE_SLIP_V5_STANDARD', 'NIN_PHONE_SLIP_V5_REGULAR', 'NIN_PHONE_SLIP_V5_PERSONAL',
  'NIN_DEMOGRAPHIC_V1',
  'NIN_DEMOGRAPHIC_V2', 'NIN_DEMOGRAPHIC_V3', 'NIN_DEMOGRAPHIC_V4', 'NIN_DEMOGRAPHIC_V5',
  'TECHHUB_DATA_TIN', 'TECHHUB_DATA_TIN_BY_NIN', 'TECHHUB_DATA_TIN_BY_PHONE', 'TECHHUB_DATA_TIN_BY_CAC',
  'TECHHUB_DATA_TCC', 'TECHHUB_DATA_BUSINESS_TAX', 'TECHHUB_DATA_CAC_BASIC', 'TECHHUB_DATA_CAC_PREMIUM',
  'TECHHUB_DATA_CAC_ADVANCE', 'TECHHUB_DATA_SCUML', 'TECHHUB_DATA_VOTERS_CARD', 'TECHHUB_DATA_DRIVERS_LICENSE',
  'TECHHUB_DATA_PASSPORT', 'TECHHUB_DATA_PLATE_NUMBER', 'TECHHUB_DATA_PLATE_ADVANCE', 'TECHHUB_DATA_VIN_CHASSIS',
  'TECHHUB_DATA_BANK_ACCOUNT', 'TECHHUB_DATA_BANK_ACCOUNT_MATCH', 'TECHHUB_DATA_METER_ADDRESS', 'TECHHUB_DATA_BVN_BANK_VERIFY'
] as const;

export type VerificationServiceKey = (typeof SERVICE_KEYS)[number];
export type IpeClearanceType = 'get_old_tracking_id' | 'inprocessing_error' | 'tracking_is_being_processed' | 'modification_ipe' | 'hit_blocked';
const IPE_PARTNER_PRICE_SERVICE: Record<IpeClearanceType, VerificationServiceKey> = {
  get_old_tracking_id: 'IPE_CLEARANCE_GET_OLD_TRACKING_ID',
  inprocessing_error: 'IPE_CLEARANCE_INPROCESSING_ERROR',
  tracking_is_being_processed: 'IPE_CLEARANCE_TRACKING_IS_BEING_PROCESSED',
  modification_ipe: 'IPE_CLEARANCE_MODIFICATION_IPE',
  hit_blocked: 'IPE_CLEARANCE_HIT_BLOCKED'
};

/**
 * Provider cost (naira) - what Techhub actually charges us per call, taken
 * directly from https://techhubltd.co/api_summary.php (confirmed against a
 * screenshot of that page). Techhub does not price NIN/BVN slip tiers
 * (Premium/Standard/Regular/VNIN) separately - it quotes one flat "NIN
 * Slips" / "BVN Slips" rate that applies across all of them, so every tier
 * within a slip family shares the same providerCostKobo below. NIN
 * Delinking (₦3,500) isn't listed on that summary page - confirmed
 * separately.
 *
 * This is PROVIDER COST, not the selling price shown to users - it's the
 * floor `sellingPriceKobo` falls back to only until an admin sets a real
 * selling price (with markup) via PATCH /api/admin/service-prices/:service
 * or the AdminJS "Verification Pricing" page. Nothing here needs a
 * redeploy to change afterward - only affects rows not yet created.
 */
const DEFAULTS: Record<VerificationServiceKey, { label: string; price: number; provider?: VerificationProvider; isActive?: boolean }> = {
  NIN_SLIP_PREMIUM: { label: 'NIN Slip (Premium) — by NIN', price: 120 },
  NIN_SLIP_STANDARD: { label: 'NIN Slip (Standard) — by NIN', price: 120 },
  NIN_SLIP_REGULAR: { label: 'NIN Slip (Regular) — by NIN', price: 120 },
  NIN_SLIP_VNIN: { label: 'NIN Slip (VNIN) — by NIN', price: 120 },
  NIN_SLIP_BASIC: { label: 'NIN Slip (Basic) — by NIN', price: 120 },
  NIN_PERSONAL_INFO_SLIP: { label: 'NIN Personal Information Slip — by NIN', price: 120 },
  NIN_PHONE_SLIP_PREMIUM: { label: 'NIN Slip (Premium) — by Phone', price: 130 },
  NIN_PHONE_SLIP_STANDARD: { label: 'NIN Slip (Standard) — by Phone', price: 130 },
  NIN_PHONE_SLIP_REGULAR: { label: 'NIN Slip (Regular) — by Phone', price: 130 },
  NIN_PHONE_PERSONAL_INFO_SLIP: { label: 'NIN Personal Information Slip — by Phone', price: 130 },
  NIN_DEMOGRAPHIC: { label: 'NIN Slip — by Demographic', price: 130 },
  BVN_SLIP_PREMIUM: { label: 'BVN Slip (Premium)', price: 80 },
  BVN_SLIP_STANDARD: { label: 'BVN Slip (Standard)', price: 80 },
  NIN_DELINKING: { label: 'NIN Delinking', price: 3500 },
  // NIN Validation used to be ONE flat-priced service regardless of which of
  // Techhub's 8 validation_type variants was requested. That was wrong: a
  // live submit response confirmed 'sim' actually costs ₦300 at Techhub, not
  // the old flat ₦1000 default - and techhub.co's OWN dashboard prices three
  // of the eight variants (v.nin validation, modification, photographic
  // error) 20% higher than the rest (₦1,200 vs ₦1,000 there), which is
  // consistent with those three being pricier to fulfill on their side too.
  // Only NIN_VALIDATION_SIM's ₦300 is a confirmed real provider cost from an
  // actual API response; the other seven are ESTIMATES carrying that same
  // ~1.5x-of-confirmed / 1.2x-between-tiers ratio - update each via the
  // "Verification Pricing" admin page (or PATCH /api/admin/service-prices)
  // once its real Techhub cost is confirmed, no redeploy needed.
  NIN_VALIDATION_GENERAL: { label: 'NIN Validation — General', price: 300 },
  NIN_VALIDATION_NO_RECORD: { label: 'NIN Validation — No Record Found', price: 300 },
  NIN_VALIDATION_SIM: { label: 'NIN Validation — SIM Validation', price: 300 }, // confirmed
  NIN_VALIDATION_BANK: { label: 'NIN Validation — Bank Validation', price: 300 },
  NIN_VALIDATION_UPDATE_RECORDS: { label: 'NIN Validation — Update Records', price: 300 },
  NIN_VALIDATION_MODIFICATION: { label: 'NIN Validation — Modification', price: 360 },
  NIN_VALIDATION_PHOTO_ERROR: { label: 'NIN Validation — Photographic Error', price: 360 },
  NIN_VALIDATION_VNIN: { label: 'NIN Validation — v.NIN Validation', price: 360 },
  // FranceVerified has a dedicated JAMB validation type. Keep it disabled
  // until Finance configures this provider's confirmed cost and both sale
  // prices, so this new route cannot create a request at an unsafe price.
  NIN_VALIDATION_JAMB: { label: 'NIN Validation — JAMB', price: 0, provider: 'franceverified', isActive: false },
  NIN_PERSONALIZATION: { label: 'NIN Personalization', price: 300 },
  BVN_RETRIEVAL: { label: 'BVN Retrieval', price: 700 },
  // IPE requests require staff review by default. Admins can explicitly
  // switch this service to Techhub from the NIN/BVN Provider settings.
  IPE_CLEARANCE: { label: 'IPE Clearance', price: 450, provider: 'manual' },
  IPE_CLEARANCE_GET_OLD_TRACKING_ID: { label: 'IPE Clearance — Get Old Tracking ID', price: 450, provider: 'manual' },
  IPE_CLEARANCE_INPROCESSING_ERROR: { label: 'IPE Clearance — Inprocessing Error', price: 450, provider: 'manual' },
  IPE_CLEARANCE_TRACKING_IS_BEING_PROCESSED: { label: 'IPE Clearance — Tracking Is Being Processed', price: 450, provider: 'manual' },
  IPE_CLEARANCE_MODIFICATION_IPE: { label: 'IPE Clearance — Modification IPE', price: 450, provider: 'manual' },
  IPE_CLEARANCE_HIT_BLOCKED: { label: 'IPE Clearance — HIT/Blocked', price: 450, provider: 'manual' },
  // provider is explicit (not left to getOrCreateVerificationPricingRow's
  // 'techhub' default) so these two are correctly wired the moment their
  // ServicePricing row is first created - no admin has to remember to open
  // "Verification Pricing" and flip the provider before V2 actually works.
  // V1 sets 'techhub' explicitly too, purely for symmetry/clarity, since it
  // happens to match the row-creation default anyway.
  NIN_VERIFICATION_V1_PREMIUM: { label: 'NIN Verification V1 (Premium)', price: 120, provider: 'techhub' },
  NIN_VERIFICATION_V1_STANDARD: { label: 'NIN Verification V1 (Standard)', price: 120, provider: 'techhub' },
  NIN_VERIFICATION_V1_REGULAR: { label: 'NIN Verification V1 (Regular)', price: 120, provider: 'techhub' },
  NIN_VERIFICATION_V1_VNIN: { label: 'NIN Verification V1 (VNIN)', price: 120, provider: 'techhub' },
  NIN_VERIFICATION_V1_PERSONAL: { label: 'NIN Verification V1 (Personal Info)', price: 120, provider: 'techhub' },
  NIN_VERIFICATION_V2_PREMIUM: { label: 'NIN Verification V2 (Premium)', price: 120, provider: 'abjiktech' },
  NIN_VERIFICATION_V2_STANDARD: { label: 'NIN Verification V2 (Standard)', price: 120, provider: 'abjiktech' },
  NIN_VERIFICATION_V2_REGULAR: { label: 'NIN Verification V2 (Regular)', price: 120, provider: 'abjiktech' },
  NIN_VERIFICATION_V2_VNIN: { label: 'NIN Verification V2 (VNIN)', price: 120, provider: 'abjiktech' },
  NIN_VERIFICATION_V2_PERSONAL: { label: 'NIN Verification V2 (Personal Info)', price: 120, provider: 'abjiktech' },
  NIN_VERIFICATION_V3_PREMIUM: { label: 'NIN Verification V3 (Premium)', price: 120, provider: 'franceverified' },
  NIN_VERIFICATION_V3_STANDARD: { label: 'NIN Verification V3 (Standard)', price: 120, provider: 'franceverified' },
  NIN_VERIFICATION_V3_REGULAR: { label: 'NIN Verification V3 (Regular)', price: 120, provider: 'franceverified' },
  NIN_VERIFICATION_V3_VNIN: { label: 'NIN Verification V3 (VNIN)', price: 120, provider: 'franceverified' },
  NIN_VERIFICATION_V3_SMART: { label: 'NIN Verification V3 (Smart ID Card)', price: 120, provider: 'franceverified' },
  NIN_VERIFICATION_V3_PORTRAIT: { label: 'NIN Verification V3 (Premium Portrait)', price: 120, provider: 'franceverified' },
  NIN_VERIFICATION_V3_PERSONAL: { label: 'NIN Verification V3 (Personal Info)', price: 120, provider: 'franceverified' },
  NIN_VERIFICATION_V4_PREMIUM: { label: 'NIN Verification V4 (Premium)', price: 120, provider: 'hubbu' },
  NIN_VERIFICATION_V4_STANDARD: { label: 'NIN Verification V4 (Standard)', price: 120, provider: 'hubbu' },
  NIN_VERIFICATION_V4_REGULAR: { label: 'NIN Verification V4 (Regular)', price: 120, provider: 'hubbu' },
  NIN_VERIFICATION_V4_VNIN: { label: 'NIN Verification V4 (VNIN)', price: 120, provider: 'hubbu' },
  NIN_VERIFICATION_V4_PERSONAL: { label: 'NIN Verification V4 (Personal Info)', price: 120, provider: 'hubbu' },
  NIN_VERIFICATION_V5_PREMIUM: { label: 'NIN Verification V5 (Premium)', price: 120, provider: 'verifyplatform' },
  NIN_VERIFICATION_V5_STANDARD: { label: 'NIN Verification V5 (Standard)', price: 120, provider: 'verifyplatform' },
  NIN_VERIFICATION_V5_REGULAR: { label: 'NIN Verification V5 (Regular)', price: 120, provider: 'verifyplatform' },
  NIN_VERIFICATION_V5_VNIN: { label: 'NIN Verification V5 (VNIN)', price: 120, provider: 'verifyplatform' },
  NIN_VERIFICATION_V5_PERSONAL: { label: 'NIN Verification V5 (Personal Info)', price: 120, provider: 'verifyplatform' },
  NIN_PHONE_SLIP_V1_PREMIUM: { label: 'NIN Slip V1 (Premium) — by Phone', price: 130, provider: 'techhub' },
  NIN_PHONE_SLIP_V1_STANDARD: { label: 'NIN Slip V1 (Standard) — by Phone', price: 130, provider: 'techhub' },
  NIN_PHONE_SLIP_V1_REGULAR: { label: 'NIN Slip V1 (Regular) — by Phone', price: 130, provider: 'techhub' },
  NIN_PHONE_SLIP_V1_PERSONAL: { label: 'NIN Personal Information Slip V1 — by Phone', price: 130, provider: 'techhub' },
  NIN_PHONE_SLIP_V2_PREMIUM: { label: 'NIN Slip V2 (Premium) — by Phone', price: 130, provider: 'abjiktech' },
  NIN_PHONE_SLIP_V2_STANDARD: { label: 'NIN Slip V2 (Standard) — by Phone', price: 130, provider: 'abjiktech' },
  NIN_PHONE_SLIP_V2_REGULAR: { label: 'NIN Slip V2 (Regular) — by Phone', price: 130, provider: 'abjiktech' },
  NIN_PHONE_SLIP_V2_PERSONAL: { label: 'NIN Personal Information Slip V2 — by Phone', price: 130, provider: 'abjiktech' },
  NIN_PHONE_SLIP_V3_PREMIUM: { label: 'NIN Slip V3 (Premium) — by Phone', price: 130, provider: 'franceverified' },
  NIN_PHONE_SLIP_V3_STANDARD: { label: 'NIN Slip V3 (Standard) — by Phone', price: 130, provider: 'franceverified' },
  NIN_PHONE_SLIP_V3_REGULAR: { label: 'NIN Slip V3 (Regular) — by Phone', price: 130, provider: 'franceverified' },
  NIN_PHONE_SLIP_V3_PERSONAL: { label: 'NIN Personal Information Slip V3 — by Phone', price: 130, provider: 'franceverified' },
  NIN_PHONE_SLIP_V4_PREMIUM: { label: 'NIN Slip V4 (Premium) — by Phone', price: 130, provider: 'hubbu' },
  NIN_PHONE_SLIP_V4_STANDARD: { label: 'NIN Slip V4 (Standard) — by Phone', price: 130, provider: 'hubbu' },
  NIN_PHONE_SLIP_V4_REGULAR: { label: 'NIN Slip V4 (Regular) — by Phone', price: 130, provider: 'hubbu' },
  NIN_PHONE_SLIP_V4_PERSONAL: { label: 'NIN Personal Information Slip V4 — by Phone', price: 130, provider: 'hubbu' },
  NIN_PHONE_SLIP_V5_PREMIUM: { label: 'NIN Slip V5 (Premium) — by Phone', price: 130, provider: 'verifyplatform' },
  NIN_PHONE_SLIP_V5_STANDARD: { label: 'NIN Slip V5 (Standard) — by Phone', price: 130, provider: 'verifyplatform' },
  NIN_PHONE_SLIP_V5_REGULAR: { label: 'NIN Slip V5 (Regular) — by Phone', price: 130, provider: 'verifyplatform' },
  NIN_PHONE_SLIP_V5_PERSONAL: { label: 'NIN Personal Information Slip V5 — by Phone', price: 130, provider: 'verifyplatform' },
  NIN_DEMOGRAPHIC_V1: { label: 'NIN Slip V1 — by Demographic', price: 130, provider: 'techhub' },
  NIN_DEMOGRAPHIC_V2: { label: 'NIN Slip V2 — by Demographic', price: 130, provider: 'abjiktech' },
  NIN_DEMOGRAPHIC_V3: { label: 'NIN Slip V3 — by Demographic', price: 130, provider: 'franceverified' },
  NIN_DEMOGRAPHIC_V4: { label: 'NIN Slip V4 — by Demographic', price: 130, provider: 'hubbu' },
  NIN_DEMOGRAPHIC_V5: { label: 'NIN Slip V5 — by Demographic', price: 130, provider: 'verifyplatform' },
  TECHHUB_DATA_TIN: { label: 'TIN Verification', price: 180, provider: 'techhub' },
  TECHHUB_DATA_TIN_BY_NIN: { label: 'Get TIN with NIN', price: 180, provider: 'techhub' },
  TECHHUB_DATA_TIN_BY_PHONE: { label: 'Get TIN with Phone Number', price: 180, provider: 'techhub' },
  TECHHUB_DATA_TIN_BY_CAC: { label: 'Get TIN with CAC (RC) Number', price: 180, provider: 'techhub' },
  TECHHUB_DATA_TCC: { label: 'Tax Clearance Certificate', price: 180, provider: 'techhub' },
  TECHHUB_DATA_BUSINESS_TAX: { label: 'Business Tax Number', price: 180, provider: 'techhub' },
  TECHHUB_DATA_CAC_BASIC: { label: 'CAC Basic', price: 150, provider: 'techhub' },
  TECHHUB_DATA_CAC_PREMIUM: { label: 'CAC Basic Premium', price: 1080, provider: 'techhub' },
  TECHHUB_DATA_CAC_ADVANCE: { label: 'CAC Advanced (with Directors)', price: 230, provider: 'techhub' },
  TECHHUB_DATA_SCUML: { label: 'SCUML Verification', price: 110, provider: 'techhub' },
  TECHHUB_DATA_VOTERS_CARD: { label: "Voter's Card (VIN)", price: 580, provider: 'techhub' },
  TECHHUB_DATA_DRIVERS_LICENSE: { label: "Driver's Licence (FRSC)", price: 130, provider: 'techhub' },
  TECHHUB_DATA_PASSPORT: { label: 'International Passport', price: 180, provider: 'techhub' },
  TECHHUB_DATA_PLATE_NUMBER: { label: 'Vehicle Plate Number', price: 120, provider: 'techhub' },
  TECHHUB_DATA_PLATE_ADVANCE: { label: 'Vehicle Plate Number (Advanced)', price: 140, provider: 'techhub' },
  TECHHUB_DATA_VIN_CHASSIS: { label: 'Vehicle Chassis / VIN', price: 130, provider: 'techhub' },
  TECHHUB_DATA_BANK_ACCOUNT: { label: 'Bank Account Name', price: 40, provider: 'techhub' },
  TECHHUB_DATA_BANK_ACCOUNT_MATCH: { label: 'Bank Account Name Match', price: 40, provider: 'techhub' },
  TECHHUB_DATA_METER_ADDRESS: { label: 'Electricity Meter Address', price: 280, provider: 'techhub' },
  TECHHUB_DATA_BVN_BANK_VERIFY: { label: 'BVN and Bank Account Match', price: 0, provider: 'verifyplatform', isActive: false }
};

// Maps our accepted validation_type values onto their priced service keys.
// 'nin_validation' (Techhub's own default when validation_type is omitted)
// and any unrecognized value both fall back to the GENERAL tier.
const NIN_VALIDATION_SERVICE_BY_TYPE: Record<string, VerificationServiceKey> = {
  nin_validation: 'NIN_VALIDATION_GENERAL',
  no_record: 'NIN_VALIDATION_NO_RECORD',
  sim: 'NIN_VALIDATION_SIM',
  bank_validation: 'NIN_VALIDATION_BANK',
  update_records: 'NIN_VALIDATION_UPDATE_RECORDS',
  modification: 'NIN_VALIDATION_MODIFICATION',
  photo_error: 'NIN_VALIDATION_PHOTO_ERROR',
  'v.nin_validation': 'NIN_VALIDATION_VNIN',
  jamb_validation: 'NIN_VALIDATION_JAMB'
};

function priceToKobo(amount: number) {
  return BigInt(Math.round(amount * 100));
}

/**
 * Same reasoning as result-pin.service.ts's getOrCreateServicePricingRow():
 * a plain findUnique + conditional create, deliberately NOT an upsert (an
 * empty `update` object on the "row already exists" path throws). Never
 * resets an admin's already-configured price back to the default.
 */
async function getOrCreateVerificationPricingRow(service: VerificationServiceKey) {
  const defaults = DEFAULTS[service];
  const existing = await prisma.servicePricing.findUnique({ where: { service } });
  if (existing) return existing;

  try {
    return await prisma.servicePricing.create({
      data: {
        service,
        provider: defaults.provider ?? 'techhub',
        label: defaults.label,
        providerCostKobo: priceToKobo(defaults.price),
        ...(defaults.isActive === false ? { isActive: false } : {})
      }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return prisma.servicePricing.findUniqueOrThrow({ where: { service } });
    }
    throw error;
  }
}

/**
 * Throws SERVICE_INACTIVE if disabled - use right before spending money on
 * this service.
 *
 * `forPartner: true` charges the API Partner rate (partnerSellingPriceKobo)
 * instead of the retail web/app rate (sellingPriceKobo). An admin can leave
 * partnerSellingPriceKobo unset to keep charging partners the same as
 * retail, or set it (usually lower, since a partner is closer to
 * wholesale/provider cost) via the "Verification Pricing" admin page or
 * PATCH /api/admin/service-prices/:service. Falls all the way back to
 * providerCostKobo if neither price is configured yet.
 */
export async function getVerificationPrice(service: VerificationServiceKey, opts: { forPartner?: boolean; ipeType?: IpeClearanceType } = {}) {
  const row = await getOrCreateVerificationPricingRow(service);
  if (!row.isActive) {
    throw new ApiError(422, `${row.label} is currently unavailable`, 'SERVICE_INACTIVE');
  }
  const partnerIpeRow = opts.forPartner && service === 'IPE_CLEARANCE' && opts.ipeType
    ? await getOrCreateVerificationPricingRow(IPE_PARTNER_PRICE_SERVICE[opts.ipeType])
    : null;
  if (partnerIpeRow && !partnerIpeRow.isActive) {
    throw new ApiError(422, `${partnerIpeRow.label} is currently unavailable`, 'SERVICE_INACTIVE');
  }
  const unitKobo = opts.forPartner
    ? partnerIpeRow?.partnerSellingPriceKobo ?? partnerIpeRow?.sellingPriceKobo ?? partnerIpeRow?.providerCostKobo ?? row.partnerSellingPriceKobo ?? row.sellingPriceKobo ?? row.providerCostKobo
    : row.sellingPriceKobo ?? row.providerCostKobo;
  return {
    service: row.service,
    label: row.label,
    unitPrice: koboToNaira(unitKobo),
    providerCostKobo: row.providerCostKobo,
    // Which upstream API actually fulfils this service right now - admin-set
    // via PATCH /api/admin/service-prices/:service or the "Verification
    // Pricing" AdminJS page. Free-text column (see schema.prisma), so
    // 'franceverified' needs no migration to become a valid value here.
    provider: row.provider as VerificationProvider
  };
}

/** Public price list for every screen to read from - never throws on a disabled service. */
export async function listVerificationPrices() {
  const rows = await Promise.all(SERVICE_KEYS.map((key) => getOrCreateVerificationPricingRow(key)));
  return rows.filter((row) => !row.service.startsWith('IPE_CLEARANCE_')).map((row) => ({
    service: row.service,
    label: row.label,
    unitPrice: koboToNaira(row.sellingPriceKobo ?? row.providerCostKobo),
    isActive: row.isActive
  }));
}

/**
 * Same shape as listVerificationPrices(), but for the API Partner-facing
 * dashboard/`/verification/prices` endpoint - reflects what a partner is
 * actually charged (partnerSellingPriceKobo when an admin has set one),
 * not the retail web price.
 */
export async function listVerificationPricesForPartner(partnerId?: string) {
  const rows = await Promise.all(SERVICE_KEYS.map((key) => getOrCreateVerificationPricingRow(key)));
  const [overrides, rules] = partnerId
    ? await Promise.all([
        prisma.partnerServicePrice.findMany({ where: { partnerId }, select: { service: true, priceKobo: true } }),
        getPartnerSubscriptionPricingRules(partnerId)
      ])
    : [[], new Map()];
  const partnerPrices = new Map(overrides.map((row) => [row.service, row.priceKobo]));
  return rows.filter((row) => row.service !== 'IPE_CLEARANCE').map((row) => {
    const price = partnerSubscriptionPrice(row.service, koboToNaira(partnerPrices.get(row.service) ?? row.partnerSellingPriceKobo ?? row.sellingPriceKobo ?? row.providerCostKobo), rules);
    return { service: row.service, label: row.label, unitPrice: price.unitPrice, isActive: row.isActive && price.isActive };
  });
}

/** Admin-facing listing, merged into the same /api/admin/service-prices endpoint as result pins. */
export async function listVerificationPricesForAdmin() {
  const rows = await Promise.all(SERVICE_KEYS.map((key) => getOrCreateVerificationPricingRow(key)));
  return rows.map((row) => ({
    service: row.service,
    label: row.label,
    provider: row.provider as VerificationProvider,
    provider_cost: koboToNaira(row.providerCostKobo),
    selling_price: row.sellingPriceKobo ? koboToNaira(row.sellingPriceKobo) : null,
    partner_selling_price: row.partnerSellingPriceKobo ? koboToNaira(row.partnerSellingPriceKobo) : null,
    is_active: row.isActive
  }));
}

const TECHHUB_DATA_VERIFY_SERVICES = {
  tin: { key: 'TECHHUB_DATA_TIN', fields: ['number'] },
  tin_by_nin: { key: 'TECHHUB_DATA_TIN_BY_NIN', fields: ['number'] },
  tin_by_phone: { key: 'TECHHUB_DATA_TIN_BY_PHONE', fields: ['number'] },
  tin_by_cac: { key: 'TECHHUB_DATA_TIN_BY_CAC', fields: ['number'] },
  tcc: { key: 'TECHHUB_DATA_TCC', fields: ['tcc_number', 'tin_or_firs_id'] },
  business_tax: { key: 'TECHHUB_DATA_BUSINESS_TAX', fields: ['tax_number'] },
  cac_basic: { key: 'TECHHUB_DATA_CAC_BASIC', fields: ['rc_number', 'company_type'] },
  cac_premium: { key: 'TECHHUB_DATA_CAC_PREMIUM', fields: ['rc_number', 'company_type'] },
  cac_advance: { key: 'TECHHUB_DATA_CAC_ADVANCE', fields: ['rc_number', 'company_type'] },
  scuml: { key: 'TECHHUB_DATA_SCUML', fields: ['company_number'] },
  voters_card: { key: 'TECHHUB_DATA_VOTERS_CARD', fields: ['number', 'first_name', 'last_name', 'dob', 'state', 'lga'] },
  drivers_license: { key: 'TECHHUB_DATA_DRIVERS_LICENSE', fields: ['number', 'first_name', 'last_name'] },
  passport: { key: 'TECHHUB_DATA_PASSPORT', fields: ['number', 'nin', 'dob'] },
  plate_number: { key: 'TECHHUB_DATA_PLATE_NUMBER', fields: ['vehicle_number'] },
  plate_advance: { key: 'TECHHUB_DATA_PLATE_ADVANCE', fields: ['vehicle_number'] },
  vin_chassis: { key: 'TECHHUB_DATA_VIN_CHASSIS', fields: ['vin'] },
  bank_account: { key: 'TECHHUB_DATA_BANK_ACCOUNT', fields: ['number', 'bank_code'] },
  bank_account_match: { key: 'TECHHUB_DATA_BANK_ACCOUNT_MATCH', fields: ['number', 'bank_code', 'customer_name'] },
  meter_address: { key: 'TECHHUB_DATA_METER_ADDRESS', fields: ['meter_number', 'electricity_company'] },
  bvn_bank_verify: { key: 'TECHHUB_DATA_BVN_BANK_VERIFY', fields: ['bvn', 'bankCode', 'bankAccount'] }
} as const satisfies Record<string, { key: VerificationServiceKey; fields: readonly string[] }>;

export type TechhubDataVerifyCode = keyof typeof TECHHUB_DATA_VERIFY_SERVICES;
export async function getDataVerificationProviders() {
  const entries = Object.entries(TECHHUB_DATA_VERIFY_SERVICES) as Array<[TechhubDataVerifyCode, (typeof TECHHUB_DATA_VERIFY_SERVICES)[TechhubDataVerifyCode]]>;
  const rows = await Promise.all(entries.map(async ([service, definition]) => [service, (await getOrCreateVerificationPricingRow(definition.key)).provider as VerificationProvider] as const));
  return Object.fromEntries(rows) as Record<TechhubDataVerifyCode, VerificationProvider>;
}
export type TechhubDataVerifySubmission = {
  reference: string;
  transactionId: string;
  service: TechhubDataVerifyCode;
  message: string;
  data?: Record<string, unknown>;
  balanceAfter: number;
  processing?: boolean;
};

/** Paid synchronous checks from Techhub's dataverify.php catalogue. */
export async function submitTechhubDataVerification(params: {
  userId: string;
  service: TechhubDataVerifyCode;
  fields: Record<string, string>;
  idempotencyKey?: string;
}): Promise<TechhubDataVerifySubmission> {
  const definition = TECHHUB_DATA_VERIFY_SERVICES[params.service];
  for (const field of definition.fields) {
    if (typeof params.fields[field] !== 'string' || !params.fields[field].trim()) {
      throw new ApiError(400, `Missing required field: ${field}`, 'INVALID_VERIFICATION_FIELD');
    }
  }
  const fields = Object.fromEntries(definition.fields.map((field) => [field, params.fields[field].trim()]));
  if (params.service === 'tin_by_nin' && !/^\d{11}$/.test(fields.number)) {
    throw new ApiError(400, 'NIN must be exactly 11 digits.', 'INVALID_VERIFICATION_FIELD');
  }
  if (params.service === 'passport' && !/^\d{11}$/.test(fields.nin)) {
    throw new ApiError(400, 'NIN must be exactly 11 digits.', 'INVALID_VERIFICATION_FIELD');
  }
  if (params.service === 'tin_by_phone' && !/^\d{11}$/.test(fields.number)) {
    throw new ApiError(400, 'Phone number must be exactly 11 digits.', 'INVALID_VERIFICATION_FIELD');
  }
  if (['cac_basic', 'cac_premium', 'cac_advance'].includes(params.service) && !['RC', 'BN', 'IT', 'LP', 'LLP'].includes(fields.company_type.toUpperCase())) {
    throw new ApiError(400, 'Company type must be RC, BN, IT, LP or LLP.', 'INVALID_VERIFICATION_FIELD');
  }
  if (params.service === 'bvn_bank_verify' && (!/^22\d{9}$/.test(fields.bvn) || !/^\d{6}$/.test(fields.bankCode) || !/^\d{10}$/.test(fields.bankAccount))) {
    throw new ApiError(400, 'Enter a valid 11-digit BVN, 6-digit bank code and 10-digit bank account number.', 'INVALID_VERIFICATION_FIELD');
  }
  const price = await getVerificationPrice(definition.key);
  if (price.provider !== 'techhub' && price.provider !== 'verifyplatform') throw new ApiError(503, 'This verification is temporarily unavailable. Please try again later.', 'PROVIDER_NOT_CONFIGURED');
  if (!await isProviderEnabled(price.provider)) throw new ApiError(503, 'This verification provider is currently disabled.', 'PROVIDER_DISABLED');
  const description = price.label;
  const debit = await debitWallet({
    userId: params.userId,
    amount: price.unitPrice,
    type: TransactionType.IDENTITY_SERVICE_REQUEST,
    description,
    metadata: { service: definition.key, upstream_service: params.service, unit_price: price.unitPrice, pii: sealPII({ fields }) } as Prisma.InputJsonValue,
    idempotencyKey: params.idempotencyKey,
    costKobo: price.providerCostKobo,
    provider: price.provider
  });
  if (debit.reused) {
    const metadata = debit.transaction.metadata as Record<string, unknown> | null;
    const pii = openPII<{ fields?: Record<string, string>; result?: Record<string, unknown> }>(metadata?.pii);
    if (debit.transaction.status === TransactionStatus.SUCCESS) return {
      reference: debit.reference, transactionId: debit.transaction.id, service: params.service,
      message: 'Verification completed successfully.', data: pii?.result, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo)
    };
    if (debit.transaction.status === TransactionStatus.PENDING) return {
      reference: debit.reference, transactionId: debit.transaction.id, service: params.service,
      message: 'The provider response is still being confirmed. Please do not submit this request again.',
      balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo), processing: true
    };
    throw new ApiError(409, 'This request was already processed. Start a new request if you still need verification.', 'REQUEST_ALREADY_PROCESSED');
  }

  let result: TechhubDataVerifyResult;
  try {
    result = await timedVerificationCall(definition.key, 'lookup', async () => {
      if (price.provider === 'verifyplatform') {
        const raw = await verifyPlatformService.lookup(params.service, fields);
        const body = raw as Record<string, unknown>;
        const status = String(body.status ?? '').toLowerCase();
        return {
          ok: status === 'success' || status === 'not_found',
          message: typeof body.message === 'string' ? body.message : 'VerifyPlatform lookup completed.',
          responseCode: typeof body.response_code === 'string' ? body.response_code : undefined,
          data: body.data && typeof body.data === 'object' ? body.data as Record<string, unknown> : undefined,
          raw
        };
      }
      return techhubService.dataVerify(params.service, fields);
    }, { provider: price.provider, succeeded: (value) => value.ok });
  } catch (error) {
    // A transport timeout can happen after an upstream accepted the request.
    // Keep it pending for reconciliation instead of risking a duplicate debit.
    const message = error instanceof Error ? error.message : 'Provider response could not be confirmed.';
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      provider: price.provider, providerRef: `${price.provider.toUpperCase()}-DATA-RECONCILE-${debit.reference}`,
      metadata: { service: definition.key, upstream_service: params.service, unit_price: price.unitPrice, provider_outcome: 'unknown', pii: mergeSealedPII((debit.transaction.metadata as Record<string, unknown> | null)?.pii, { provider_error: message }) } as Prisma.InputJsonValue
    } });
    await flagPendingReconciliation({ transactionId: debit.transaction.id, provider: price.provider, providerRef: `${price.provider.toUpperCase()}-DATA-RECONCILE-${debit.reference}`, providerMessage: message, rawStatus: { service: params.service } });
    return { reference: debit.reference, transactionId: debit.transaction.id, service: params.service,
      message: 'The provider response is delayed. Your request is being checked; please do not submit it again.',
      balanceAfter: debit.balanceAfter, processing: true };
  }

  if (!result.ok) {
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      status: TransactionStatus.FAILED, provider: price.provider, providerRef: undefined,
      metadata: { service: definition.key, upstream_service: params.service, unit_price: price.unitPrice, provider_outcome: 'failed', provider_message: result.message,
        pii: mergeSealedPII((debit.transaction.metadata as Record<string, unknown> | null)?.pii, { provider_raw_response: result.raw }) } as Prisma.InputJsonValue
    } });
    await refundWallet({ transactionId: debit.transaction.id, userId: params.userId, reason: result.message });
    throw new ApiError(422, `${result.message} Your payment has been refunded.`, 'VERIFICATION_NOT_FOUND');
  }

  const completedMetadata = { service: definition.key, upstream_service: params.service, unit_price: price.unitPrice,
    pii: mergeSealedPII((debit.transaction.metadata as Record<string, unknown> | null)?.pii, { result: result.data, provider_raw_response: result.raw }) } as Prisma.InputJsonValue;
  const actualCostValue = price.provider === 'verifyplatform' && result.raw && typeof result.raw === 'object'
    ? (result.raw as Record<string, unknown>).price
    : undefined;
  const actualCost = typeof actualCostValue === 'number' ? actualCostValue : typeof actualCostValue === 'string' ? Number(actualCostValue) : Number.NaN;
  const costKobo = Number.isFinite(actualCost) && actualCost >= 0 ? nairaToKobo(actualCost) : price.providerCostKobo;
  await prisma.transaction.update({ where: { id: debit.transaction.id }, data: { status: TransactionStatus.SUCCESS, provider: price.provider, providerRef: undefined, costKobo, metadata: completedMetadata } });
  void recordProviderDebit({ provider: price.provider, amountKobo: costKobo, relatedTransactionId: debit.transaction.id, description }).catch((error) => {
    console.error(`[provider-ledger] failed to record ${price.provider} data verification debit`, debit.transaction.id, error);
  });
  return { reference: debit.reference, transactionId: debit.transaction.id, service: params.service,
    message: result.message || 'Verification completed successfully.', data: result.data, balanceAfter: debit.balanceAfter };
}

// ── Slip lookups (synchronous) ──────────────────────────────────

export type SlipPurchaseResult = {
  status: boolean;
  pending?: boolean;
  processing?: boolean;
  message: string;
  reference: string;
  /** Owner-scoped transaction ID used by the authenticated PDF endpoint. */
  transactionId: string;
  userData?: Record<string, unknown>;
  pdfBase64?: string;
  pdfUrl?: string;
  balanceAfter: number;
};

function realProviderTicket(metadata: Record<string, unknown> | null | undefined) {
  const ticket = metadata?.ticket_id;
  return typeof ticket === 'string' && ticket.trim() && !/^(?:RECONCILE|HUBBU-RECONCILE|MANUAL)-/i.test(ticket.trim())
    ? ticket.trim()
    : undefined;
}

async function failSlipAndRefund(params: {
  transactionId: string;
  userId: string;
  provider: VerificationProvider;
  message: string;
  providerRef?: string;
  metadata?: Record<string, unknown> | null;
  raw?: unknown;
}) {
  await prisma.transaction.update({
    where: { id: params.transactionId },
    data: {
      status: TransactionStatus.FAILED,
      provider: params.provider,
      metadata: {
        ...(params.metadata ?? {}),
        provider_outcome: 'failed',
        ...(params.providerRef ? { provider_reference: params.providerRef } : {}),
        fulfillment: { state: 'failed', message: params.message, raw: params.raw ?? null, recordedAt: new Date().toISOString() }
      } as Prisma.InputJsonValue
    }
  });
  const refunded = await refundWallet({ transactionId: params.transactionId, userId: params.userId, reason: params.message });
  return refunded.balanceAfterKobo;
}

/** Auto-close abandoned synchronous NIN/BVN lookups instead of leaving them
 * visible as pending for support to review. Manual requests and ticketed
 * IDENTITY_SERVICE_REQUEST workflows are intentionally outside this sweep. */
export async function reconcileStaleVerificationLookups(limit = 2) {
  const cutoff = new Date(Date.now() - STALE_VERIFICATION_LOOKUP_MS);
  const rows = await prisma.transaction.findMany({
    where: {
      status: TransactionStatus.PENDING,
      type: { in: [TransactionType.NIN_VERIFICATION, TransactionType.BVN_VERIFICATION] },
      OR: [{ provider: null }, { provider: { not: 'manual' } }],
      updatedAt: { lte: cutoff }
    },
    orderBy: { updatedAt: 'asc' },
    take: limit
  });
  for (const row of rows) {
    const metadata = row.metadata as Record<string, unknown> | null;
    if (row.provider === 'manual' || metadata?.manual_processing === true) continue;
    if (metadata?.slip_processing === 'running') {
      const message = 'The background verification exceeded its processing window and needs provider reconciliation.';
      try {
        const claim = await prisma.transaction.updateMany({
          where: { id: row.id, status: TransactionStatus.PENDING },
          data: { metadata: { ...metadata, slip_processing: 'unknown', provider_outcome: 'unknown' } as Prisma.InputJsonValue }
        });
        if (!claim.count) continue;
        await flagPendingReconciliation({ transactionId: row.id, provider: row.provider ?? 'techhub', providerMessage: message });
        console.warn('[verification] background lookup moved to reconciliation', JSON.stringify({ reference: row.reference, age_ms: Date.now() - row.updatedAt.getTime() }));
      } catch (error) {
        console.error('[verification] could not flag stale background lookup', row.reference, error);
      }
      continue;
    }
    if (metadata?.slip_processing === 'unknown') continue;
    const reason = 'The verification provider did not save a final result within 5 minutes. Your payment has been refunded; please submit a new request.';
    try {
      await failSlipAndRefund({ transactionId: row.id, userId: row.userId, provider: (row.provider ?? 'techhub') as VerificationProvider, message: reason, metadata });
      console.warn('[verification] stale automatic lookup closed and refunded', JSON.stringify({ reference: row.reference, age_ms: Date.now() - row.updatedAt.getTime() }));
    } catch (error) {
      console.error('[verification] could not close stale automatic lookup', row.reference, error);
    }
  }
}

/**
 * Shared by all four slip flows (NIN-by-NIN, NIN-by-Phone, NIN-by-Demographic,
 * BVN Slip): debit first, call Techhub, refund on failure. Exactly the same
 * shape as result-pin.service.ts's purchaseResultPin() - see that function's
 * comments for why the idempotent-replay branch reads back from the
 * transaction's own metadata instead of re-calling the provider.
 *
 * PII handling: `operational` (service/mode/tier) stays as plain, readable
 * metadata - it's what the admin transaction list filters/sorts on and
 * carries no identity information on its own. `pii` (the submitted
 * nin/phone/bvn/names/dob, and - once the provider responds - the full
 * user_data + generated slip PDF) is encrypted with sealPII() before it ever
 * reaches Prisma, so a database dump, backup, or a support agent browsing
 * the admin panel never sees it in the clear. See src/lib/pii.ts and the
 * "View PII" admin action on the Transaction resource for the one
 * (audited, SUPER_ADMIN-only) place it's ever decrypted again.
 */
async function purchaseSlip(params: {
  userId: string;
  service: VerificationServiceKey;
  transactionType: typeof TransactionType.NIN_VERIFICATION | typeof TransactionType.BVN_VERIFICATION;
  description: string;
  operational: Record<string, unknown>;
  pii: Record<string, unknown>;
  idempotencyKey?: string;
  background?: boolean;
  providerOverride?: VerificationProvider;
  /** Optional lookup priority; later providers are tried after definitive non-success responses. */
  providerOrder?: Exclude<VerificationProvider, 'manual'>[];
  // One call per provider this service could be routed to. Only the branch
  // matching the resolved ServicePricing.provider is ever invoked - see
  // slipCallFor() usage at each call site below for which providers a given
  // slip flow actually supports today.
  callByProvider: Partial<Record<VerificationProvider, () => Promise<TechhubSlipResult>>>;
  /**
   * When enabled, an uncertain (pending) response from one read-only lookup also
   * moves on to the next provider. The customer is debited once either way; the
   * uncertain provider call is still retained in logs for reconciliation.
   */
  fallbackOnPending?: boolean;
  /** Retry the same lookup with another provider after a definitive failure. */
  retryNoRecordWith?: Partial<Record<VerificationProvider, () => Promise<TechhubSlipResult>>>;
}): Promise<SlipPurchaseResult> {
  const price = await getVerificationPrice(params.service);
  const providerCalls: Partial<Record<VerificationProvider, () => Promise<TechhubSlipResult>>> = { ...params.callByProvider };
  if (!providerCalls.verifyplatform) {
    const tierValue = params.operational.tier;
    const tier = (['premium', 'standard', 'regular', 'vnin', 'basic'] as unknown[]).includes(tierValue) ? tierValue as 'premium'|'standard'|'regular'|'vnin'|'basic' : 'regular';
    const personalTier = tierValue === 'personal';
    if (params.transactionType === TransactionType.BVN_VERIFICATION && typeof params.pii.bvn === 'string') {
      const bvnTier = tierValue === 'premium' ? 'premium' : 'standard';
      providerCalls.verifyplatform = () => verifyPlatformService.bvnSlip(params.pii.bvn as string, bvnTier);
    } else if (params.operational.mode === 'by_nin' && typeof params.pii.nin === 'string') {
      providerCalls.verifyplatform = () => verifyPlatformService.ninByNin(params.pii.nin as string, personalTier ? 'regular' : tier);
    } else if (params.operational.mode === 'by_phone' && typeof params.pii.phone === 'string') {
      providerCalls.verifyplatform = () => verifyPlatformService.ninByPhone(params.pii.phone as string, personalTier ? 'regular' : (tier === 'premium' || tier === 'standard' ? tier : 'regular'));
    } else if (params.operational.mode === 'by_demographic' && typeof params.pii.firstname === 'string' && typeof params.pii.lastname === 'string' && typeof params.pii.dob === 'string') {
      providerCalls.verifyplatform = () => verifyPlatformService.ninByDemographic({ firstname: params.pii.firstname as string, lastname: params.pii.lastname as string, dob: params.pii.dob as string, gender: typeof params.pii.gender === 'string' ? params.pii.gender : undefined });
    }
  }
  // A pinned provider (the V1..V4 tiles) is the primary lookup. providerOrder only
  // sequences the fallbacks. It used to be read first, so V2/V4 customers were
  // always sent to Techhub before AbjikTech/Hubbu.
  const domain = params.transactionType === TransactionType.BVN_VERIFICATION ? 'bvn' : 'nin';
  const configuredFallbackOrder = await getVerificationFallbackOrder(domain);
  if (!providerCalls.hkverify) {
    const tierValue = params.operational.tier;
    if (params.transactionType === TransactionType.BVN_VERIFICATION && typeof params.pii.bvn === 'string' && (tierValue === 'premium' || tierValue === 'standard')) {
      providerCalls.hkverify = () => hkVerifyService.bvnSlip(params.pii.bvn as string, tierValue);
    } else if (params.operational.mode === 'by_nin' && typeof params.pii.nin === 'string' && ['premium', 'standard', 'regular', 'vnin', 'basic'].includes(String(tierValue))) {
      providerCalls.hkverify = () => hkVerifyService.ninByNin(params.pii.nin as string, tierValue as TechhubSlipTier | 'basic');
    }
  }
  let primaryProvider = params.providerOverride ?? configuredFallbackOrder[0] ?? params.providerOrder?.[0] ?? price.provider;
  const preferredFallbacks: Exclude<VerificationProvider, 'manual'>[] = configuredFallbackOrder;
  const providerPriority = [...new Set<Exclude<VerificationProvider, 'manual'>>([primaryProvider as Exclude<VerificationProvider, 'manual'>, ...preferredFallbacks])];
  const enabledProviders = new Set<Exclude<VerificationProvider, 'manual'>>();
  if (primaryProvider !== 'manual') {
    for (const provider of providerPriority) {
      if (await isProviderEnabled(provider) && (provider !== 'verifyplatform' || verifyPlatformService.isConfigured())) enabledProviders.add(provider);
    }
    const firstAvailable = providerPriority.find((provider) => enabledProviders.has(provider) && Boolean(providerCalls[provider] || params.retryNoRecordWith?.[provider]));
    if (!firstAvailable) throw new ApiError(503, 'All configured NIN/BVN verification providers are currently disabled.', 'PROVIDERS_DISABLED');
    primaryProvider = firstAvailable;
  }
  if (primaryProvider === 'manual') {
    const debit = await debitWallet({
      userId: params.userId, amount: price.unitPrice, type: params.transactionType, description: params.description,
      metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, manual_processing: true, pii: sealPII(params.pii) } as Prisma.InputJsonValue,
      idempotencyKey: params.idempotencyKey
    });
    const metadata = debit.transaction.metadata as Record<string, unknown> | null;
    if (!debit.transaction.providerRef) {
      const ticketId = `MANUAL-${debit.reference}`;
      await prisma.transaction.update({ where: { id: debit.transaction.id }, data: { provider: 'manual', providerRef: ticketId,
        metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, ticket_id: ticketId, manual_processing: true, pii: mergeSealedPII(metadata?.pii, params.pii) } as Prisma.InputJsonValue } });
    }
    return { status: true, message: 'Request received and queued for manual admin processing.', reference: debit.reference, transactionId: debit.transaction.id, balanceAfter: debit.balanceAfter };
  }
  const call = providerCalls[primaryProvider] ?? params.retryNoRecordWith?.[primaryProvider];
  if (!call) {
    // Admin pointed this service at a provider that has no implementation
    // for it yet (e.g. NIN Personalization has no FranceVerified
    // equivalent - see franceverified/nin.service.ts) - fail loud rather
    // than silently falling back to a provider the admin didn't choose.
    throw new ApiError(
      500,
      'This verification service is temporarily unavailable. Please try again later.',
      'PROVIDER_NOT_IMPLEMENTED'
    );
  }

  const hubbuHash = primaryProvider === 'hubbu' ? hubbuRequestHash(params.userId, params.service, { ...params.operational, ...params.pii }) : undefined;
  if (hubbuHash) {
    const prior = await findPendingHubbuRequest(params.userId, params.transactionType, hubbuHash);
    if (prior) {
      const metadata = prior.metadata as Record<string, unknown> | null;
      if (metadata?.slip_processing === 'running' || metadata?.slip_processing === 'unknown') {
        return {
          status: false,
          pending: true,
          processing: metadata.slip_processing === 'running',
          message: 'A matching verification request is already being processed. Please do not submit it again.',
          reference: prior.reference,
          transactionId: prior.id,
          balanceAfter: koboToNaira(prior.balanceAfterKobo)
        };
      }
      if (Date.now() - prior.createdAt.getTime() < VERIFICATION_REPLAY_GRACE_MS) {
        throw new ApiError(409, 'This verification request is still being submitted. Wait for its original response before retrying.', 'VERIFICATION_REQUEST_IN_PROGRESS');
      }
      const message = 'The provider did not return a completed verification result. Your payment has been refunded.';
      const balanceAfterKobo = await failSlipAndRefund({ transactionId: prior.id, userId: params.userId, provider: 'hubbu', message, metadata });
      return { status: false, message, reference: prior.reference, transactionId: prior.id, balanceAfter: koboToNaira(balanceAfterKobo) };
    }
  }

  const debit = await debitWallet({
    userId: params.userId,
    amount: price.unitPrice,
    type: params.transactionType,
    description: params.description,
    metadata: {
      service: params.service,
      ...params.operational,
      unit_price: price.unitPrice,
      ...(params.background ? { slip_processing: 'running' } : {}),
      ...(hubbuHash ? { hubbu_request_hash: hubbuHash, hubbu_submission_state: 'queued' } : {}),
      pii: sealPII(params.pii)
    } as Prisma.InputJsonValue,
    idempotencyKey: params.idempotencyKey ?? (hubbuHash ? hubbuIdempotencyKey(hubbuHash) : undefined),
    // Both providers quote one flat rate per slip family (see the DEFAULTS
    // comment above) - fixed and known up front, no balance-delta correction
    // needed either way.
    costKobo: primaryProvider === 'monnify'
      ? nairaToKobo(env.MONNIFY_NIN_VERIFICATION_COST_NAIRA)
      : price.providerCostKobo,
    provider: params.background || primaryProvider === 'hubbu' ? primaryProvider : undefined
  });

  if (debit.reused && debit.transaction.status !== TransactionStatus.PENDING) {
    const metadata = debit.transaction.metadata as Record<string, unknown> | null;
    const pii = openPII<{ user_data?: Record<string, unknown>; pdf_base64?: string; pdf_url?: string }>(metadata?.pii);
    const slipExpired = isVerificationSlipExpired(metadata, debit.transaction.updatedAt);
    return {
      status: debit.transaction.status === TransactionStatus.SUCCESS,
      message: 'Transaction already processed',
      reference: debit.reference,
      transactionId: debit.transaction.id,
      userData: compactVerificationUserData(pii?.user_data),
      pdfBase64: slipExpired ? undefined : pii?.pdf_base64,
      pdfUrl: slipExpired ? undefined : pii?.pdf_url,
      balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo)
    };
  }

  // Verification lookups are synchronous customer products. A replay must
  // never leave the customer waiting on a ticket or send the same lookup to
  // the provider a second time.
  if (debit.reused) {
    const metadata = debit.transaction.metadata as Record<string, unknown> | null;
    if (metadata?.slip_processing === 'running' || metadata?.slip_processing === 'unknown') {
      return {
        status: false,
        pending: true,
        processing: metadata.slip_processing === 'running',
        message: metadata.slip_processing === 'running'
          ? 'This verification is still processing. Please wait for the result.'
          : 'This verification is being reconciled. Please do not submit it again.',
        reference: debit.reference,
        transactionId: debit.transaction.id,
        balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo)
      };
    }
    if (Date.now() - debit.transaction.createdAt.getTime() < VERIFICATION_REPLAY_GRACE_MS) {
      throw new ApiError(409, 'This verification request is still being submitted. Wait for its original response before retrying.', 'VERIFICATION_REQUEST_IN_PROGRESS');
    }
    const message = 'The previous verification attempt did not save a completed result. Your payment has been refunded; please submit a new request.';
    const balanceAfterKobo = await failSlipAndRefund({ transactionId: debit.transaction.id, userId: params.userId, provider: primaryProvider, message, metadata });
    return { status: false, message, reference: debit.reference, transactionId: debit.transaction.id, balanceAfter: koboToNaira(balanceAfterKobo) };
  }

  const settle = async (): Promise<SlipPurchaseResult> => {
  const hubbuReconciliationRef = `HUBBU-RECONCILE-${debit.reference}`;
  if (primaryProvider === 'hubbu') {
    const existingMetadata = debit.transaction.metadata as Record<string, unknown> | null;
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      provider: 'hubbu', providerRef: hubbuReconciliationRef,
      metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, ...(params.background ? { slip_processing: 'running' } : {}), hubbu_submission_state: 'submitting', ...(hubbuHash ? { hubbu_request_hash: hubbuHash } : {}), pii: existingMetadata?.pii ?? sealPII(params.pii) } as Prisma.InputJsonValue
    } });
  }

  let actualProvider = primaryProvider;
  const callProvider = async (provider: Exclude<VerificationProvider, 'manual'>, providerCall: () => Promise<TechhubSlipResult>): Promise<TechhubSlipResult> => {
    try {
      const result = await timedVerificationCall(params.service, 'lookup', providerCall, {
        provider,
        succeeded: (response) => typeof response === 'object' && response !== null && 'ok' in response && response.ok === true
      });
      return adaptUnsupportedSlip(params.service, provider, result);
    } catch (error) {
      // These are read-only identity lookups. A timeout or transport failure
      // from one provider should not prevent trying the next provider in the
      // configured lookup chain.
      const message = error instanceof Error ? error.message : 'The provider could not complete the request.';
      console.warn('[verification] ' + params.service + ' lookup failed at ' + provider + '; trying fallback when available:', message);
      return { ok: false, pending: false, message, raw: { error: message } };
    }
  };
  let result: TechhubSlipResult = await callProvider(primaryProvider, call);
  const failureMessages: string[] = result.ok ? [] : [result.message];

  // A provider's explicit failure is a definitive response, so try the next
  // configured provider regardless of the failure message. A pending result
  // is different: the upstream may still complete it, so never duplicate it.
  const canFallback = (response: { ok?: boolean; pending?: boolean; stopFallback?: boolean }) =>
    response.ok !== true && response.stopFallback !== true && (params.fallbackOnPending === true || response.pending !== true);
  let canTryFallback = canFallback(result);
  const fallbackProviders = providerPriority.filter((provider) => provider !== primaryProvider
    && Boolean(params.retryNoRecordWith?.[provider] || providerCalls[provider]) && enabledProviders.has(provider));
  for (const fallbackProvider of fallbackProviders) {
    if (!canTryFallback) break;
    const fallbackCall = params.retryNoRecordWith?.[fallbackProvider] ?? providerCalls[fallbackProvider];
    if (!fallbackCall) continue;
    console.info('[verification] ' + params.service + ' returned a definitive failure from ' + actualProvider + '; retrying ' + fallbackProvider);
    if (result.pending) {
      console.warn('[verification] ' + params.service + ' response from ' + actualProvider + ' was uncertain (ref ' + debit.reference + '); trying ' + fallbackProvider + '. Check ' + actualProvider + ' billing if needed.');
    }
    actualProvider = fallbackProvider;
    result = await callProvider(fallbackProvider, fallbackCall);
    if (!result.ok) failureMessages.push(result.message);
    if (result.ok || (result.pending && params.fallbackOnPending !== true)) break;
    canTryFallback = canFallback(result);
  }

  if (result.pending) {
    if (result.stopFallback) {
      const message = 'The provider confirmed verification, but the slip needs review. Please do not submit it again.';
      const metadata = (debit.transaction.metadata as Record<string, unknown> | null) ?? {};
      await prisma.transaction.updateMany({
        where: { id: debit.transaction.id, status: TransactionStatus.PENDING },
        data: { provider: actualProvider, metadata: { ...metadata, slip_processing: 'unknown', provider_outcome: 'success_missing_document' } as Prisma.InputJsonValue }
      });
      await flagPendingReconciliation({ transactionId: debit.transaction.id, provider: actualProvider, providerRef: result.providerRef, providerMessage: message });
      return { status: false, pending: true, processing: false, message, reference: debit.reference,
        transactionId: debit.transaction.id, balanceAfter: debit.balanceAfter };
    }
    const reason = verificationFailureReason(failureMessages);
    const message = `${reason} Your payment has been refunded.`;
    const balanceAfterKobo = await failSlipAndRefund({ transactionId: debit.transaction.id, userId: params.userId, provider: actualProvider, providerRef: result.providerRef, message, metadata: debit.transaction.metadata as Record<string, unknown> | null, raw: result.raw });
    return {
      status: false,
      pending: false,
      message,
      reference: debit.reference,
      transactionId: debit.transaction.id,
      balanceAfter: koboToNaira(balanceAfterKobo)
    };
  }

  if (result.ok) {
    const recognisedFieldCount = Object.keys(result.userData ?? {}).filter((k) => k !== 'photo').length;
    if (recognisedFieldCount <= 2) {
      // Not necessarily a bug on our side - some providers (FranceVerified's
      // by-phone lookup especially) genuinely return fewer fields than
      // their own docs sample for a given number, e.g. for privacy reasons
      // on a reverse phone->identity lookup. Log the count without retaining
      // the raw identity response or its duplicate PDF.
      console.warn(
        `[verification] ${params.service} slip rendered with only ${recognisedFieldCount} recognised field(s) - provider may have returned less data than expected; raw provider payload is not retained with successful slips.`
      );
    }
    const existingMetadata = debit.transaction.metadata as Record<string, unknown> | null;
    const storedUserData = compactVerificationUserData(result.userData);
    const compactedPii = compactVerificationSlipPii(existingMetadata?.pii, {
      ...params.pii,
      // Extract a provider PDF nested in user_data before sanitizing it for
      // storage as the customer-facing identity fields.
      user_data: result.userData,
      pdf_base64: result.pdfBase64,
      pdf_url: result.pdfUrl
    });
    const slipExpiresAt = new Date(Date.now() + VERIFICATION_SLIP_RETENTION_MS);
    // Commit the paid provider result before attempting notification work.
    // If notification queueing fails, rolling this update back leaves the
    // wallet debited and the provider successful while the user only sees
    // "Contact support" on a PENDING transaction.
    const completedMetadata = {
      service: params.service,
      ...params.operational,
      unit_price: price.unitPrice,
      ...(params.background ? { slip_processing: 'completed' } : {}),
      verification_pii_compacted: true,
      verification_slip_expires_at: slipExpiresAt.toISOString(),
      pii: compactedPii.sealed
    } as Prisma.InputJsonValue;
    let resultSaved = false;
    let saveError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const claim = await prisma.transaction.updateMany({
          where: { id: debit.transaction.id, status: TransactionStatus.PENDING },
          data: {
            status: TransactionStatus.SUCCESS,
            provider: actualProvider,
            metadata: completedMetadata
          }
        });
        if (claim.count > 0) {
          resultSaved = true;
          break;
        }
        const latest = await prisma.transaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
        if (latest.status === TransactionStatus.SUCCESS) {
          resultSaved = true;
          break;
        }
        throw new ApiError(409, 'This verification request was already finalized before its provider result could be saved.', 'TRANSACTION_ALREADY_FINALIZED');
      } catch (error) {
        if (error instanceof ApiError) throw error;
        saveError = error;
        if (attempt === 2) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
    }
    if (!resultSaved) {
      if (saveError) throw saveError;
      throw new ApiError(503, 'Could not persist the completed provider response. Please retry using the same idempotency key.', 'VERIFICATION_RESULT_SAVE_FAILED');
    }

    void prisma.$transaction(async (tx) => {
      const notification = await tx.notification.create({ data: { id: nanoid(), userId: params.userId, type: 'TRANSACTION', title: 'Request completed', body: `${params.description} has been completed successfully.`, data: { transactionId: debit.transaction.id, reference: debit.reference }, dedupeKey: `verification:${debit.transaction.id}:success` } });
      await enqueueUserNotificationDelivery(tx, notification.id);
    }).catch((error) => {
      console.error('[verification] result saved but success notification could not be queued for', debit.transaction.id, error);
    });

    // Both providers quote one flat rate per slip family, already stored as
    // price.providerCostKobo above - no balance-delta correction available
    // or needed (unlike Alrahuz data/airtime).
    //
    // Intentionally NOT awaited: this ledger write is best-effort bookkeeping
    // (already just logged on failure, never surfaced to the caller) and was
    // sitting on the response critical path right after a slow upstream
    // provider call. With FranceVerified/Techhub already able to take up to
    // TECHHUB_REQUEST_TIMEOUT_MS/PROVIDER_TIMEOUT_MS (90s) and the web
    // client's own slip timeout is 120s, this extra DB round trip was
    // eating into an already thin margin and contributed to the frontend's
    // "request is taking too long" timeout even on responses that had, in
    // fact, succeeded.
    void recordProviderDebit({
      provider: actualProvider,
      amountKobo: price.providerCostKobo,
      relatedTransactionId: debit.transaction.id,
      description: params.description
    }).catch((error) => {
      console.error('[provider-ledger] failed to record debit for', debit.transaction.id, error);
    });

    return {
      status: true,
      message: result.message,
      reference: debit.reference,
      transactionId: debit.transaction.id,
      userData: storedUserData,
      pdfBase64: compactedPii.pii.pdf_base64 as string | undefined,
      pdfUrl: compactedPii.pii.pdf_url as string | undefined,
      balanceAfter: debit.balanceAfter
    };
  }

  const existingMetadata = debit.transaction.metadata as Record<string, unknown> | null;
  const failureReason = verificationFailureReason(failureMessages);
  await prisma.transaction.update({
    where: { id: debit.transaction.id },
    data: {
      status: TransactionStatus.FAILED,
      provider: actualProvider,
      metadata: {
        service: params.service,
        ...params.operational,
        unit_price: price.unitPrice,
        ...(params.background ? { slip_processing: 'failed' } : {}),
        failure_reason: failureReason,
        pii: mergeSealedPII(existingMetadata?.pii, {
          ...params.pii,
          response: { message: failureReason },
          provider_raw_response: result.raw
        })
      } as Prisma.InputJsonValue
    }
  });
  await refundWallet({ transactionId: debit.transaction.id, userId: params.userId, reason: failureReason });
  const refunded = await prisma.transaction.findFirstOrThrow({ where: { relatedTransactionId: debit.transaction.id, type: TransactionType.REFUND } });

  return {
    status: false,
    message: failureReason,
    reference: debit.reference,
    transactionId: debit.transaction.id,
    balanceAfter: koboToNaira(refunded.balanceAfterKobo)
  };
  };

  if (!params.background) return settle();
  void settle().catch((error) => settleUnexpectedSlipFailure({
    transactionId: debit.transaction.id,
    userId: params.userId,
    provider: primaryProvider,
    reference: debit.reference,
    error
  }));
  return {
    status: false,
    pending: true,
    processing: true,
    message: 'Verification is being processed. Please wait for the result.',
    reference: debit.reference,
    transactionId: debit.transaction.id,
    balanceAfter: debit.balanceAfter
  };
}

async function settleUnexpectedSlipFailure(params: { transactionId: string; userId: string; provider: VerificationProvider; reference: string; error: unknown }) {
  console.error('[verification] background slip processing failed', params.reference, params.error);
  try {
    const transaction = await prisma.transaction.findUnique({ where: { id: params.transactionId } });
    if (!transaction || transaction.status !== TransactionStatus.PENDING) return;
    const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
    if (params.error instanceof ApiError && /NOT_CONFIGURED$/.test(params.error.code ?? '')) {
      const message = 'The verification provider is not configured. Your payment has been refunded.';
      await failSlipAndRefund({ transactionId: params.transactionId, userId: params.userId, provider: params.provider, message, metadata });
      return;
    }
    const message = 'We could not confirm whether the provider completed this request. It needs manual reconciliation.';
    await prisma.transaction.update({
      where: { id: params.transactionId },
      data: { provider: params.provider, metadata: { ...metadata, slip_processing: 'unknown', provider_outcome: 'unknown' } as Prisma.InputJsonValue }
    });
    await flagPendingReconciliation({ transactionId: params.transactionId, provider: params.provider, providerMessage: message });
  } catch (error) {
    console.error('[verification] could not record background slip failure', params.reference, error);
  }
}

export type SlipStatusResult =
  | { state: 'processing' }
  | { state: 'review'; message: string }
  | { state: 'success'; reference: string; transactionId: string; userData?: Record<string, unknown>; documentAvailable: boolean }
  | { state: 'failed'; message: string };

/** True only when the authenticated service-document route has PDF bytes or
 * a supported remote PDF URL to serve. Provider responses may put the slip
 * inside user_data instead of beside it. */
export function hasDownloadableSlipDocument(value: unknown): boolean {
  const artifact = findVerificationSlipArtifact(value);
  return Boolean(artifact.pdfBase64 || artifact.pdfUrl);
}

export async function getSlipStatus(params: { userId: string; reference: string }): Promise<SlipStatusResult> {
  const transaction = await prisma.transaction.findFirst({
    where: {
      userId: params.userId,
      reference: params.reference,
      type: { in: [TransactionType.NIN_VERIFICATION, TransactionType.BVN_VERIFICATION] }
    }
  });
  if (!transaction) throw new ApiError(404, 'Verification request not found.', 'TRANSACTION_NOT_FOUND');

  const metadata = transaction.metadata as Record<string, unknown> | null;
  if (transaction.status === TransactionStatus.PENDING) {
    if (metadata?.slip_processing === 'unknown' || metadata?.reconciliation) {
      return {
        state: 'review',
        message: 'We could not confirm the provider result yet. Our team has been alerted; please do not submit this request again.'
      };
    }
    return { state: 'processing' };
  }
  if (transaction.status === TransactionStatus.SUCCESS) {
    const pii = openPII<{ user_data?: Record<string, unknown>; pdf_base64?: string; pdfBase64?: string; pdf_url?: string; pdfUrl?: string }>(metadata?.pii);
    const slipExpired = isVerificationSlipExpired(metadata, transaction.updatedAt);
    return {
      state: 'success',
      reference: transaction.reference,
      transactionId: transaction.id,
      userData: compactVerificationUserData(pii?.user_data),
      documentAvailable: !slipExpired && hasDownloadableSlipDocument({ ...pii, ...findVerificationSlipArtifact(pii) })
    };
  }
  const fulfillment = metadata?.fulfillment && typeof metadata.fulfillment === 'object'
    ? metadata.fulfillment as Record<string, unknown>
    : null;
  const message = typeof metadata?.failure_reason === 'string'
    ? metadata.failure_reason
    : typeof fulfillment?.message === 'string'
      ? fulfillment.message
      : 'The verification could not be completed. Your payment has been refunded.';
  return { state: 'failed', message };
}

const NIN_SLIP_SERVICE_BY_TIER: Record<TechhubSlipTier | 'basic', VerificationServiceKey> = {
  premium: 'NIN_SLIP_PREMIUM',
  standard: 'NIN_SLIP_STANDARD',
  regular: 'NIN_SLIP_REGULAR',
  vnin: 'NIN_SLIP_VNIN',
  basic: 'NIN_SLIP_BASIC'
};

type NinSlipChoice = TechhubSlipTier | 'personal';
type ManagedNinSlipChoice = NinSlipChoice | 'basic';
type NinPhoneSlipChoice = Exclude<TechhubSlipTier, 'vnin'> | 'personal';
/** FranceVerified supports two layouts Techhub and AbjikTech don't: smart and portrait. */
type NinV3SlipChoice = NinSlipChoice | 'smart' | 'portrait';

/**
 * FranceVerified returns data only, so we draw the PDF ourselves and the tier
 * decides which layout (premium / standard / regular / vnin - see
 * identity-slip-layouts.ts). 'personal' has its own report renderer, which
 * takes no tier.
 */
function franceSlipTier(tier: NinV3SlipChoice): IdentitySlipTier | undefined {
  return tier === 'personal' ? undefined : tier;
}

const NIN_PHONE_SLIP_SERVICE_BY_TIER: Record<Exclude<TechhubSlipTier, 'vnin'>, VerificationServiceKey> = {
  premium: 'NIN_PHONE_SLIP_PREMIUM',
  standard: 'NIN_PHONE_SLIP_STANDARD',
  regular: 'NIN_PHONE_SLIP_REGULAR'
};

const NIN_PHONE_SLIP_V1_SERVICE_BY_TIER: Record<NinPhoneSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_PHONE_SLIP_V1_PREMIUM',
  standard: 'NIN_PHONE_SLIP_V1_STANDARD',
  regular: 'NIN_PHONE_SLIP_V1_REGULAR',
  personal: 'NIN_PHONE_SLIP_V1_PERSONAL'
};

const NIN_PHONE_SLIP_V2_SERVICE_BY_TIER: Record<NinPhoneSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_PHONE_SLIP_V2_PREMIUM',
  standard: 'NIN_PHONE_SLIP_V2_STANDARD',
  regular: 'NIN_PHONE_SLIP_V2_REGULAR',
  personal: 'NIN_PHONE_SLIP_V2_PERSONAL'
};
const NIN_PHONE_SLIP_V3_SERVICE_BY_TIER: Record<NinPhoneSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_PHONE_SLIP_V3_PREMIUM', standard: 'NIN_PHONE_SLIP_V3_STANDARD',
  regular: 'NIN_PHONE_SLIP_V3_REGULAR', personal: 'NIN_PHONE_SLIP_V3_PERSONAL'
};
const NIN_PHONE_SLIP_V4_SERVICE_BY_TIER: Record<NinPhoneSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_PHONE_SLIP_V4_PREMIUM', standard: 'NIN_PHONE_SLIP_V4_STANDARD',
  regular: 'NIN_PHONE_SLIP_V4_REGULAR', personal: 'NIN_PHONE_SLIP_V4_PERSONAL'
};

const BVN_SLIP_SERVICE_BY_TIER: Record<TechhubBvnTier, VerificationServiceKey> = {
  premium: 'BVN_SLIP_PREMIUM',
  standard: 'BVN_SLIP_STANDARD'
};

type SlipRequestOptions = { idempotencyKey?: string; background?: boolean };

export function purchaseNinByNin(params: { userId: string; nin: string; tier: ManagedNinSlipChoice } & SlipRequestOptions) {
  const otherProviderTier: TechhubSlipTier = params.tier === 'personal' || params.tier === 'basic' ? 'regular' : params.tier;
  return purchaseSlip({
    userId: params.userId,
    service: params.tier === 'personal' ? 'NIN_PERSONAL_INFO_SLIP' : NIN_SLIP_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN slip (${params.tier}) by NIN`,
    operational: { mode: 'by_nin', tier: params.tier },
    pii: { nin: params.nin },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    // FranceVerified's /nin/verify/nin has no premium/standard/regular/vnin
    // concept of its own - whichever tier's ServicePricing row is pointed at
    // franceverified calls the same underlying endpoint, and the tier picks
    // which slip layout we render from the result. Admin can still price
    // each tier differently.
    callByProvider: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByNin(params.nin) : techhubService.ninByNin(params.nin, otherProviderTier as TechhubSlipTier),
      abjiktech: () => abjikTechService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : otherProviderTier as TechhubSlipTier, params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'nin', nin: params.nin, slip_type: params.tier === 'personal' ? 'standard' : otherProviderTier as TechhubSlipTier }),
      monnify: () => params.tier === 'personal'
        ? monnifyVerificationService.ninPersonalInfoByNin(params.nin)
        : monnifyVerificationService.ninByNin(params.nin, otherProviderTier as TechhubSlipTier),
      // Same data for every tier; only the rendered layout differs.
      franceverified: () => franceverifiedSlipAdapter.ninByNin(params.nin, params.tier === 'basic' ? 'regular' : franceSlipTier(params.tier), params.tier === 'personal'),
      verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : otherProviderTier),
      hkverify: () => hkVerifyService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier)
    },
    // The regular admin-routed tile can use the same provider coverage as
    // V1/V2 if one provider's dataset cannot find an otherwise valid NIN.
    // Only a no-record response triggers this; provider outages and other
    // errors keep their original message and never fan out a second lookup.
    retryNoRecordWith: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByNin(params.nin) : techhubService.ninByNin(params.nin, otherProviderTier as TechhubSlipTier),
      abjiktech: () => abjikTechService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : otherProviderTier as TechhubSlipTier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByNin(params.nin, params.tier === 'basic' ? 'regular' : franceSlipTier(params.tier), params.tier === 'personal'),
      verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : otherProviderTier)
    }
  });
}

/**
 * "NIN Verification V1" - the user-facing tile that is always Techhub. These
 * provider-pinned versions let customers route around outages by choice.
 * around a provider outage themselves (pick the other tile) instead of
 * waiting on an admin to notice and flip ServicePricing.provider on the
 * shared by-NIN service. Only the 'techhub' branch is implemented on
 * purpose - if this row's provider is ever misconfigured to
 * 'franceverified', purchaseSlip's existing PROVIDER_NOT_IMPLEMENTED guard
 * fails loudly rather than silently doing the wrong thing.
 */
const NIN_VERIFICATION_V1_SERVICE_BY_TIER: Record<NinSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_VERIFICATION_V1_PREMIUM',
  standard: 'NIN_VERIFICATION_V1_STANDARD',
  regular: 'NIN_VERIFICATION_V1_REGULAR',
  vnin: 'NIN_VERIFICATION_V1_VNIN',
  personal: 'NIN_VERIFICATION_V1_PERSONAL'
};

const NIN_VERIFICATION_V2_SERVICE_BY_TIER: Record<NinSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_VERIFICATION_V2_PREMIUM',
  standard: 'NIN_VERIFICATION_V2_STANDARD',
  regular: 'NIN_VERIFICATION_V2_REGULAR',
  vnin: 'NIN_VERIFICATION_V2_VNIN',
  personal: 'NIN_VERIFICATION_V2_PERSONAL'
};
const NIN_VERIFICATION_V3_SERVICE_BY_TIER: Record<NinV3SlipChoice, VerificationServiceKey> = {
  premium: 'NIN_VERIFICATION_V3_PREMIUM', standard: 'NIN_VERIFICATION_V3_STANDARD',
  regular: 'NIN_VERIFICATION_V3_REGULAR', vnin: 'NIN_VERIFICATION_V3_VNIN',
  smart: 'NIN_VERIFICATION_V3_SMART', portrait: 'NIN_VERIFICATION_V3_PORTRAIT', personal: 'NIN_VERIFICATION_V3_PERSONAL'
};
const NIN_VERIFICATION_V4_SERVICE_BY_TIER: Record<NinSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_VERIFICATION_V4_PREMIUM', standard: 'NIN_VERIFICATION_V4_STANDARD',
  regular: 'NIN_VERIFICATION_V4_REGULAR', vnin: 'NIN_VERIFICATION_V4_VNIN', personal: 'NIN_VERIFICATION_V4_PERSONAL'
};
const NIN_VERIFICATION_V5_SERVICE_BY_TIER: Record<NinSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_VERIFICATION_V5_PREMIUM', standard: 'NIN_VERIFICATION_V5_STANDARD',
  regular: 'NIN_VERIFICATION_V5_REGULAR', vnin: 'NIN_VERIFICATION_V5_VNIN', personal: 'NIN_VERIFICATION_V5_PERSONAL'
};

export function purchaseNinVerificationV1(params: { userId: string; nin: string; tier: NinSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: NIN_VERIFICATION_V1_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN Verification (V1, ${params.tier})`,
    operational: { mode: 'by_nin', tier: params.tier },
    pii: { nin: params.nin },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOverride: 'techhub',
    callByProvider: {
      techhub: () => params.tier === 'personal'
        ? techhubService.ninPersonalInfoByNin(params.nin)
        : techhubService.ninByNin(params.nin, params.tier),
      hubbu: () => hubbuService.verifyNin({ method: 'nin', nin: params.nin, slip_type: params.tier === 'personal' ? 'standard' : params.tier }),
      verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier)
    }
  });
}

/** V2 uses AbjikTech; FranceVerified moved to V3. */
export function purchaseNinVerificationV2(params: { userId: string; nin: string; tier: NinSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: NIN_VERIFICATION_V2_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN Verification (V2, ${params.tier})`,
    operational: { mode: 'by_nin', tier: params.tier },
    pii: { nin: params.nin },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOverride: 'abjiktech',
    callByProvider: {
      abjiktech: () => abjikTechService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier)
    }
  });
}

/** V3 retains FranceVerified tiers, including its smart/portrait layouts. */
export function purchaseNinVerificationV3(params: { userId: string; nin: string; tier: NinV3SlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: NIN_VERIFICATION_V3_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN Verification (V3, ${params.tier})`,
    operational: { mode: 'by_nin', tier: params.tier }, pii: { nin: params.nin }, idempotencyKey: params.idempotencyKey, background: params.background,
    providerOverride: 'franceverified',
    callByProvider: {
      franceverified: () => franceverifiedSlipAdapter.ninByNin(params.nin, franceSlipTier(params.tier), params.tier === 'personal'),
      verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier === 'smart' || params.tier === 'portrait' ? 'premium' : params.tier)
    }
  });
}

/** V4 routes synchronous NIN lookups to Hubbu. */
export function purchaseNinVerificationV4(params: { userId: string; nin: string; tier: NinSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: NIN_VERIFICATION_V4_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN Verification (V4, ${params.tier})`,
    operational: { mode: 'by_nin', tier: params.tier }, pii: { nin: params.nin }, idempotencyKey: params.idempotencyKey, background: params.background,
    providerOverride: 'hubbu',
    // Hubbu is asked first. If it fails or cannot confirm, the same read-only lookup moves on
    // (same idea as V4 by phone): Techhub, AbjikTech, then FranceVerified.
    providerOrder: ['hubbu', 'techhub', 'abjiktech', 'franceverified'],
    fallbackOnPending: true,
    callByProvider: {
      hubbu: () => hubbuService.verifyNin({ method: 'nin', nin: params.nin, slip_type: params.tier === 'personal' ? 'standard' : params.tier }),
      verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier)
    },
    retryNoRecordWith: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByNin(params.nin) : techhubService.ninByNin(params.nin, params.tier),
      abjiktech: () => abjikTechService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByNin(params.nin, franceSlipTier(params.tier), params.tier === 'personal'),
      verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier)
    }
  });
}

export function purchaseNinVerificationV5(params: { userId: string; nin: string; tier: NinSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: NIN_VERIFICATION_V5_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION, description: `NIN Verification V5 (${params.tier})`,
    operational: { mode: 'by_nin', tier: params.tier, version: 'v5' }, pii: { nin: params.nin },
    idempotencyKey: params.idempotencyKey, background: params.background, providerOverride: 'verifyplatform',
    callByProvider: { verifyplatform: () => verifyPlatformService.ninByNin(params.nin, params.tier === 'personal' ? 'regular' : params.tier) },
    retryNoRecordWith: { techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByNin(params.nin) : techhubService.ninByNin(params.nin, params.tier) }
  });
}

const NIN_PHONE_SLIP_V5_SERVICE_BY_TIER: Record<NinPhoneSlipChoice, VerificationServiceKey> = {
  premium: 'NIN_PHONE_SLIP_V5_PREMIUM', standard: 'NIN_PHONE_SLIP_V5_STANDARD',
  regular: 'NIN_PHONE_SLIP_V5_REGULAR', personal: 'NIN_PHONE_SLIP_V5_PERSONAL'
};
export function purchaseNinByPhoneV5(params: { userId: string; phone: string; tier: NinPhoneSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: NIN_PHONE_SLIP_V5_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION, description: `NIN Verification V5 (${params.tier}) by phone`,
    operational: { mode: 'by_phone', tier: params.tier, version: 'v5' }, pii: { phone: params.phone },
    idempotencyKey: params.idempotencyKey, background: params.background, providerOverride: 'verifyplatform',
    callByProvider: { verifyplatform: () => verifyPlatformService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier) },
    retryNoRecordWith: { techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier) }
  });
}

export function purchaseNinByDemographicV5(params: { userId: string; firstname: string; lastname: string; dob: string; gender?: string } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: 'NIN_DEMOGRAPHIC_V5', transactionType: TransactionType.NIN_VERIFICATION,
    description: 'NIN Verification V5 by demographic', operational: { mode: 'by_demographic', version: 'v5' },
    pii: { firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender },
    idempotencyKey: params.idempotencyKey, background: params.background, providerOverride: 'verifyplatform',
    callByProvider: { verifyplatform: () => verifyPlatformService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }) },
    retryNoRecordWith: { techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }) }
  });
}

export function purchaseNinByPhone(params: {
  userId: string;
  phone: string;
  tier: NinPhoneSlipChoice;
} & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: params.tier === 'personal' ? 'NIN_PHONE_PERSONAL_INFO_SLIP' : NIN_PHONE_SLIP_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN slip (${params.tier}) by Phone`,
    operational: { mode: 'by_phone', tier: params.tier },
    pii: { phone: params.phone },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOrder: ['techhub', 'abjiktech', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier }),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      verifyplatform: () => verifyPlatformService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier)
    },
    retryNoRecordWith: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    }
  });
}

/**
 * Versioned customer pricing routes all use the same provider lookup order
 * for phone searches: Techhub, AbjikTech, then Hubbu. The version only
 * selects the corresponding configured customer price.
 */
export function purchaseNinByPhoneV1(params: { userId: string; phone: string; tier: NinPhoneSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: NIN_PHONE_SLIP_V1_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN slip (V1, ${params.tier}) by Phone`,
    operational: { mode: 'by_phone', tier: params.tier },
    pii: { phone: params.phone },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOverride: 'techhub',
    providerOrder: ['techhub', 'abjiktech', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    },
    retryNoRecordWith: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    }
  });
}

export function purchaseNinByPhoneV2(params: { userId: string; phone: string; tier: NinPhoneSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: NIN_PHONE_SLIP_V2_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN slip (V2, ${params.tier}) by Phone`,
    operational: { mode: 'by_phone', tier: params.tier },
    pii: { phone: params.phone },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOverride: 'abjiktech',
    providerOrder: ['techhub', 'abjiktech', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    },
    retryNoRecordWith: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    }
  });
}

export function purchaseNinByPhoneV3(params: { userId: string; phone: string; tier: NinPhoneSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: NIN_PHONE_SLIP_V3_SERVICE_BY_TIER[params.tier], transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN slip (V3, ${params.tier}) by Phone`, operational: { mode: 'by_phone', tier: params.tier },
    pii: { phone: params.phone }, idempotencyKey: params.idempotencyKey, background: params.background, providerOverride: 'franceverified',
    providerOrder: ['techhub', 'abjiktech', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    },
    retryNoRecordWith: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    }
  });
}

export function purchaseNinByPhoneV4(params: { userId: string; phone: string; tier: NinPhoneSlipChoice } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: NIN_PHONE_SLIP_V4_SERVICE_BY_TIER[params.tier], transactionType: TransactionType.NIN_VERIFICATION,
    description: `NIN slip (V4, ${params.tier}) by Phone`, operational: { mode: 'by_phone', tier: params.tier },
    pii: { phone: params.phone }, idempotencyKey: params.idempotencyKey, background: params.background, providerOverride: 'hubbu',
    providerOrder: ['hubbu', 'techhub', 'abjiktech', 'franceverified'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    },
    retryNoRecordWith: {
      techhub: () => params.tier === 'personal' ? techhubService.ninPersonalInfoByPhone(params.phone) : techhubService.ninByPhone(params.phone, params.tier),
      abjiktech: () => abjikTechService.ninByPhone(params.phone, params.tier === 'personal' ? 'regular' : params.tier, params.tier === 'personal'),
      franceverified: () => franceverifiedSlipAdapter.ninByPhone(params.phone, franceSlipTier(params.tier), params.tier === 'personal'),
      hubbu: () => hubbuService.verifyNin({ method: 'phone', phone: params.phone, slip_type: params.tier === 'personal' ? 'standard' : params.tier })
    }
  });
}

export function purchaseNinByDemographic(params: {
  userId: string;
  firstname: string;
  lastname: string;
  dob: string;
  gender?: string;
} & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: 'NIN_DEMOGRAPHIC',
    transactionType: TransactionType.NIN_VERIFICATION,
    description: 'NIN slip by demographic details',
    operational: { mode: 'by_demographic' },
    pii: {
      firstname: params.firstname,
      lastname: params.lastname,
      dob: params.dob,
      gender: params.gender
    },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOrder: ['techhub', 'abjiktech', 'franceverified', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () =>
        techhubService.ninByDemographic({
          firstname: params.firstname,
          lastname: params.lastname,
          dob: params.dob,
          gender: params.gender
        }),
      franceverified: () =>
        franceverifiedSlipAdapter.ninByDemographic({
          firstname: params.firstname,
          lastname: params.lastname,
          dob: params.dob,
          gender: params.gender
        }),
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender }),
      verifyplatform: () => verifyPlatformService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender })
    },
    retryNoRecordWith: {
      techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      franceverified: () => franceverifiedSlipAdapter.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender })
    }
  });
}

/** "NIN by Demographic V1"/"V2" - same user-picked-provider pattern as above. */
export function purchaseNinByDemographicV1(params: { userId: string; firstname: string; lastname: string; dob: string; gender?: string } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: 'NIN_DEMOGRAPHIC_V1',
    transactionType: TransactionType.NIN_VERIFICATION,
    description: 'NIN slip by demographic details (V1)',
    operational: { mode: 'by_demographic' },
    pii: { firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOverride: 'techhub',
    providerOrder: ['techhub', 'abjiktech', 'franceverified', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      franceverified: () => franceverifiedSlipAdapter.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender })
    },
    retryNoRecordWith: {
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      franceverified: () => franceverifiedSlipAdapter.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender })
    }
  });
}

export function purchaseNinByDemographicV2(params: { userId: string; firstname: string; lastname: string; dob: string; gender?: string } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: 'NIN_DEMOGRAPHIC_V2',
    transactionType: TransactionType.NIN_VERIFICATION,
    description: 'NIN slip by demographic details (V2)',
    operational: { mode: 'by_demographic' },
    pii: { firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    providerOverride: 'abjiktech',
    providerOrder: ['abjiktech', 'techhub', 'franceverified', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      franceverified: () => franceverifiedSlipAdapter.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender })
    },
    retryNoRecordWith: {
      techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      franceverified: () => franceverifiedSlipAdapter.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender })
    }
  });
}

export function purchaseNinByDemographicV3(params: { userId: string; firstname: string; lastname: string; dob: string; gender?: string } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: 'NIN_DEMOGRAPHIC_V3', transactionType: TransactionType.NIN_VERIFICATION,
    description: 'NIN slip by demographic details (V3)', operational: { mode: 'by_demographic' },
    pii: { firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }, idempotencyKey: params.idempotencyKey, background: params.background,
    providerOverride: 'franceverified',
    providerOrder: ['franceverified', 'techhub', 'abjiktech', 'hubbu'], fallbackOnPending: true,
    callByProvider: {
      franceverified: () => franceverifiedSlipAdapter.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender })
    },
    retryNoRecordWith: {
      techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender })
    }
  });
}

export function purchaseNinByDemographicV4(params: { userId: string; firstname: string; lastname: string; dob: string; gender?: string } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId, service: 'NIN_DEMOGRAPHIC_V4', transactionType: TransactionType.NIN_VERIFICATION,
    description: 'NIN slip by demographic details (V4)', operational: { mode: 'by_demographic' },
    pii: { firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }, idempotencyKey: params.idempotencyKey, background: params.background,
    providerOverride: 'hubbu',
    providerOrder: ['hubbu', 'techhub', 'abjiktech', 'franceverified'],
    fallbackOnPending: true,
    callByProvider: { hubbu: () => hubbuService.verifyNin({ method: 'demo', first_name: params.firstname, last_name: params.lastname, dob: params.dob, gender: params.gender }) },
    retryNoRecordWith: {
      techhub: () => techhubService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      abjiktech: () => abjikTechService.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender }),
      franceverified: () => franceverifiedSlipAdapter.ninByDemographic({ firstname: params.firstname, lastname: params.lastname, dob: params.dob, gender: params.gender })
    }
  });
}

export function purchaseBvnSlip(params: { userId: string; bvn: string; tier: TechhubBvnTier } & SlipRequestOptions) {
  return purchaseSlip({
    userId: params.userId,
    service: BVN_SLIP_SERVICE_BY_TIER[params.tier],
    transactionType: TransactionType.BVN_VERIFICATION,
    description: `BVN slip (${params.tier})`,
    operational: { tier: params.tier },
    pii: { bvn: params.bvn },
    idempotencyKey: params.idempotencyKey,
    background: params.background,
    // Retail BVN requests always start at VerifyPlatform, then follow this order.
    providerOverride: 'verifyplatform',
    providerOrder: ['techhub', 'franceverified', 'abjiktech', 'hubbu'],
    fallbackOnPending: true,
    callByProvider: {
      techhub: () => techhubService.bvnSlip(params.bvn, params.tier),
      abjiktech: () => abjikTechService.bvnSlip(params.bvn, params.tier),
      franceverified: () => franceverifiedSlipAdapter.bvnSlip(params.bvn, params.tier),
      hubbu: () => hubbuService.verifyBvn(params.bvn, params.tier),
      verifyplatform: () => verifyPlatformService.bvnSlip(params.bvn, params.tier),
    },
    retryNoRecordWith: {
      techhub: () => techhubService.bvnSlip(params.bvn, params.tier),
      abjiktech: () => abjikTechService.bvnSlip(params.bvn, params.tier),
      franceverified: () => franceverifiedSlipAdapter.bvnSlip(params.bvn, params.tier),
      hubbu: () => hubbuService.verifyBvn(params.bvn, params.tier)
    }
  });
}

// ── Async services (submit + poll) ──────────────────────────────

export type AsyncSubmitResult = { reference: string; ticketId: string; balanceAfter: number };
export type AsyncStatusResult = { ticketId: string; status: 'pending' | 'success' | 'failed'; response: Record<string, unknown> | null };
const hubbuPendingStatus = async (ticketId: string): Promise<TechhubAsyncStatusResult> => ({ ticketId, status: 'pending', response: null, raw: { status_endpoint_documented: false } });

async function findPendingHubbuRequest(userId: string, type: TransactionType, requestHash: string) {
  const pending = await prisma.transaction.findMany({
    where: { userId, type, provider: 'hubbu', status: TransactionStatus.PENDING },
    orderBy: { createdAt: 'desc' }, take: 100
  });
  return pending.find((transaction) => (transaction.metadata as Record<string, unknown> | null)?.hubbu_request_hash === requestHash);
}

/**
 * Shared by all five async flows. Debits immediately (the wallet charge
 * happens at submit time, same as Techhub's own docs describe for THEIR
 * balance), submits to whichever provider this service's ServicePricing row
 * is currently pointed at (same callByProvider dispatch purchaseSlip() uses
 * above - only techhub has an implementation for most of these five so far;
 * franceverified is only wired for NIN Validation's mapped supported
 * sub-types, see franceverified-nin-validation-adapter.service.ts), and
 * refunds right away if the provider rejects the submission outright. If
 * accepted, the transaction stays PENDING with providerRef = the provider's
 * own ticket_id/reference - the eventual success/failure (and any refund
 * for a failure) only happens later, when checkAsyncServiceStatus() below
 * is polled and the provider reports an outcome.
 *
 * Same PII split as purchaseSlip() above: `operational` metadata (service,
 * ticket_id) stays plaintext; `pii` (nin/email/tracking_id/names/phone, plus
 * the provider's submit_raw once it responds) is sealed with sealPII().
 */
async function submitAsyncService(params: {
  userId: string;
  service: VerificationServiceKey;
  description: string;
  operational: Record<string, unknown>;
  pii: Record<string, unknown>;
  idempotencyKey?: string;
  forceManual?: boolean;
  callByProvider: Partial<Record<VerificationProvider, () => Promise<TechhubAsyncSubmitResult>>>;
}): Promise<AsyncSubmitResult> {
  const price = await getVerificationPrice(params.service);
  if (price.provider !== 'manual' && !await isProviderEnabled(price.provider)) throw new ApiError(503, 'This verification provider is currently disabled.', 'PROVIDER_DISABLED');
  const hubbuHash = price.provider === 'hubbu' ? hubbuRequestHash(params.userId, params.service, { ...params.operational, ...params.pii }) : undefined;
  if (hubbuHash) {
    const prior = await findPendingHubbuRequest(params.userId, TransactionType.IDENTITY_SERVICE_REQUEST, hubbuHash);
    if (prior) {
      const metadata = prior.metadata as Record<string, unknown> | null;
      const ticketId = realProviderTicket(metadata);
      if (ticketId) return { reference: prior.reference, ticketId, balanceAfter: koboToNaira(prior.balanceAfterKobo) };
      await prisma.transaction.update({ where: { id: prior.id }, data: { status: TransactionStatus.FAILED, metadata: { ...(metadata ?? {}), provider_outcome: 'failed', fulfillment: { state: 'failed', message: 'Provider did not return a ticket ID.' } } as Prisma.InputJsonValue } });
      await refundWallet({ transactionId: prior.id, userId: params.userId, reason: 'Provider did not return a ticket ID.' });
      throw new ApiError(502, 'The provider did not return a ticket ID; your payment has been refunded.', 'VERIFICATION_SUBMIT_FAILED');
    }
  }
  // Manual routing deliberately does not call an upstream. The paid request
  // remains PENDING for an authorised admin to fulfil from the transaction
  // ledger (where its submitted PII is still encrypted at rest).
  if (params.forceManual || price.provider === 'manual') {
    const debit = await debitWallet({
      userId: params.userId, amount: price.unitPrice, type: TransactionType.IDENTITY_SERVICE_REQUEST,
      description: params.description,
      metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, manual_processing: true, pii: sealPII(params.pii) } as Prisma.InputJsonValue,
      idempotencyKey: params.idempotencyKey
    });
    const existingMetadata = debit.transaction.metadata as Record<string, unknown> | null;
    const existingTicket = existingMetadata?.ticket_id?.toString();
    if (existingTicket) return { reference: debit.reference, ticketId: existingTicket, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
    const ticketId = `MANUAL-${debit.reference}`;
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      provider: 'manual', providerRef: ticketId,
      metadata: { service: params.service, ...params.operational, unit_price: price.unitPrice, ticket_id: ticketId, manual_processing: true,
        pii: mergeSealedPII(existingMetadata?.pii, params.pii) } as Prisma.InputJsonValue
    }});
    return { reference: debit.reference, ticketId, balanceAfter: debit.balanceAfter };
  }
  const call = params.callByProvider[price.provider];
  if (!call) {
    // Same "fail loud" reasoning as purchaseSlip() above - an admin pointed
    // this service at a provider with no implementation for it (e.g. NIN
    // Delinking has no FranceVerified equivalent at all yet).
    throw new ApiError(
      500,
      'This verification service is temporarily unavailable. Please try again later.',
      'PROVIDER_NOT_IMPLEMENTED'
    );
  }

  const debit = await debitWallet({
    userId: params.userId,
    amount: price.unitPrice,
    type: TransactionType.IDENTITY_SERVICE_REQUEST,
    description: params.description,
    metadata: {
      service: params.service,
      ...params.operational,
      unit_price: price.unitPrice,
      ...(hubbuHash ? { hubbu_request_hash: hubbuHash, hubbu_submission_state: 'queued' } : {}),
      pii: sealPII(params.pii)
    } as Prisma.InputJsonValue,
    idempotencyKey: params.idempotencyKey ?? (hubbuHash ? hubbuIdempotencyKey(hubbuHash) : undefined),
    costKobo: price.providerCostKobo,
    provider: price.provider === 'hubbu' ? 'hubbu' : undefined
  });

  if (debit.reused) {
    const metadata = debit.transaction.metadata as Record<string, unknown> | null;
    const ticketId = realProviderTicket(metadata);
    if (ticketId) return { reference: debit.reference, ticketId, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
    if (debit.transaction.status === TransactionStatus.PENDING) {
      await prisma.transaction.update({ where: { id: debit.transaction.id }, data: { status: TransactionStatus.FAILED, metadata: { ...(metadata ?? {}), provider_outcome: 'failed', fulfillment: { state: 'failed', message: 'Provider did not return a ticket ID.' } } as Prisma.InputJsonValue } });
      await refundWallet({ transactionId: debit.transaction.id, userId: params.userId, reason: 'Provider did not return a ticket ID.' });
    }
    throw new ApiError(502, 'The provider did not return a ticket ID; your payment has been refunded.', 'VERIFICATION_SUBMIT_FAILED');
  }

  const hubbuReconciliationRef = `HUBBU-RECONCILE-${debit.reference}`;
  if (price.provider === 'hubbu') {
    const previous = debit.transaction.metadata as Record<string, unknown> | null;
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      provider: 'hubbu', providerRef: hubbuReconciliationRef,
      metadata: { ...(previous ?? {}), hubbu_submission_state: 'submitting', ...(hubbuHash ? { hubbu_request_hash: hubbuHash } : {}) } as Prisma.InputJsonValue
    } });
  }

  let result: TechhubAsyncSubmitResult;
  try { result = await timedVerificationCall(params.service, 'submit', call); }
  catch (error) {
    const previous = debit.transaction.metadata as Record<string, unknown> | null;
    const message = error instanceof Error ? error.message : 'Provider response could not be confirmed.';
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      status: TransactionStatus.FAILED, provider: price.provider,
      metadata: { ...(previous ?? {}), provider_outcome: 'failed', provider_error: message } as Prisma.InputJsonValue
    } });
    await refundWallet({ transactionId: debit.transaction.id, userId: params.userId, reason: message });
    throw new ApiError(502, 'The provider could not return a ticket; your payment has been refunded.', 'VERIFICATION_SUBMIT_FAILED');
  }

  if (!result.ok || !result.ticketId || result.pending) {
    const existing = debit.transaction.metadata as Record<string, unknown> | null;
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: {
      status: TransactionStatus.FAILED, provider: price.provider,
      metadata: { ...(existing ?? {}), provider_outcome: 'failed', provider_message: result.message,
        pii: mergeSealedPII(existing?.pii, { submit_raw: result.raw }) } as Prisma.InputJsonValue
    } });
    await refundWallet({ transactionId: debit.transaction.id, userId: params.userId, reason: result.message });
    throw new ApiError(502, 'The provider did not return a ticket ID; your payment has been refunded.', 'VERIFICATION_SUBMIT_FAILED');
  }

  const existingMetadata = debit.transaction.metadata as Record<string, unknown> | null;
  await prisma.transaction.update({
    where: { id: debit.transaction.id },
    data: {
      provider: price.provider,
      providerRef: result.ticketId,
      metadata: {
        service: params.service,
        ...params.operational,
        unit_price: price.unitPrice,
        ticket_id: result.ticketId,
        ...(hubbuHash ? { hubbu_request_hash: hubbuHash, hubbu_submission_state: 'accepted' } : {}),
        pii: mergeSealedPII(existingMetadata?.pii, { ...params.pii, submit_raw: result.raw })
      } as Prisma.InputJsonValue
      // status intentionally left PENDING - see checkAsyncServiceStatus below.
    }
  });

  return { reference: debit.reference, ticketId: result.ticketId, balanceAfter: debit.balanceAfter };
}

/**
 * Polls whichever provider originally accepted this ticket (read back off
 * the transaction's own `provider` column - set by submitAsyncService()
 * above) for a ticket this user already submitted. Settles (and, on
 * failure, refunds) the underlying Transaction the first time the provider
 * reports success/failed; safe to call repeatedly after that since it reads
 * straight back from our own DB once a ticket is no longer PENDING.
 */
async function checkAsyncServiceStatus(params: {
  userId: string;
  ticketId: string;
  force?: boolean;
  callByProvider: Partial<Record<VerificationProvider, (ticketId: string) => Promise<TechhubAsyncStatusResult>>>;
}): Promise<AsyncStatusResult> {
  const transaction = await prisma.transaction.findFirst({
    where: { userId: params.userId, providerRef: params.ticketId }
  });
  if (!transaction) {
    throw new ApiError(404, 'Unknown ticket_id', 'TICKET_NOT_FOUND');
  }

  if (transaction.status === TransactionStatus.SUCCESS || transaction.status === TransactionStatus.FAILED) {
    const metadata = transaction.metadata as Record<string, unknown> | null;
    const pii = openPII<{ response?: Record<string, unknown> | null }>(metadata?.pii);
    return {
      ticketId: params.ticketId,
      status: transaction.status === TransactionStatus.SUCCESS ? 'success' : 'failed',
      response: transaction.status === TransactionStatus.FAILED ? { message: publicVerificationMessage((pii?.response as Record<string, unknown> | null)?.message, 'Your request could not be completed. Please check the details and try again.') } : pii?.response ?? null
    };
  }

  const provider = (transaction.provider ?? 'techhub') as VerificationProvider;
  if (provider === 'manual') {
    return { ticketId: params.ticketId, status: 'pending', response: null };
  }
  const call = params.callByProvider[provider];
  if (!call) {
    throw new ApiError(500, 'This verification service is temporarily unavailable. Please try again later.', 'PROVIDER_NOT_IMPLEMENTED');
  }

  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const manualDispatch = metadata.manual_dispatch as Record<string, unknown> | undefined;
  const failureReview = metadata.manual_failure_review as Record<string, unknown> | undefined;
  if (manualDispatch?.status === 'submitted') {
    if (failureReview?.status === 'awaiting_admin' && !(transaction.provider === 'hkverify' && params.force)) return { ticketId: params.ticketId, status: 'pending', response: null };
    const lastChecked = Date.parse(String(metadata.provider_status_checked_at ?? ''));
    if (!params.force && Number.isFinite(lastChecked) && Date.now() - lastChecked < 20 * 60_000) return { ticketId: params.ticketId, status: 'pending', response: null };
  }
  const existingMetadata = { ...metadata };
  if (provider === 'hkverify' && params.force && failureReview?.status === 'awaiting_admin') delete existingMetadata.manual_failure_review;
  const service = typeof metadata.service === 'string' ? metadata.service : transaction.type.toLowerCase();
  if (metadata.provider_outcome === 'unconfirmed' && !realProviderTicket(metadata)) {
    await prisma.transaction.update({ where: { id: transaction.id }, data: { status: TransactionStatus.FAILED, metadata: {
      ...existingMetadata,
      provider_outcome: 'failed',
      fulfillment: { state: 'failed', message: 'The provider did not return a ticket ID.', recordedAt: new Date().toISOString() }
    } as Prisma.InputJsonValue } });
    await refundWallet({ transactionId: transaction.id, userId: params.userId, reason: 'The provider did not return a ticket ID.' });
    return { ticketId: params.ticketId, status: 'failed', response: { message: 'The provider did not return a ticket ID; your payment has been refunded.' } };
  }
  if (metadata.provider_outcome === 'unconfirmed') return { ticketId: params.ticketId, status: 'pending', response: null };
  let result: TechhubAsyncStatusResult;
  try {
    result = await timedVerificationCall(service, 'status', () => call(params.ticketId));
  } catch (error) {
    await prisma.transaction.update({ where: { id: transaction.id }, data: { metadata: {
      ...existingMetadata, provider_status_error: error instanceof Error ? error.message : 'Provider status could not be confirmed', provider_status_checked_at: new Date().toISOString()
    } as Prisma.InputJsonValue } });
    return { ticketId: params.ticketId, status: 'pending', response: null };
  }

  if (result.status === 'pending') {
    await prisma.transaction.update({ where: { id: transaction.id }, data: { metadata: { ...existingMetadata, provider_status_checked_at: new Date().toISOString() } as Prisma.InputJsonValue } });
    return { ticketId: result.ticketId, status: 'pending', response: null };
  }

  if (result.status === 'failed' && manualDispatch?.status === 'submitted') {
    const checkedAt = new Date().toISOString();
    await prisma.transaction.update({ where: { id: transaction.id }, data: { metadata: {
      ...existingMetadata,
      provider_status_checked_at: checkedAt,
      manual_failure_review: { status: 'awaiting_admin', detected_at: checkedAt },
      pii: mergeSealedPII(existingMetadata.pii, { response: result.response, check_raw: result.raw })
    } as Prisma.InputJsonValue } });
    await notifyUser({ userId: params.userId, type: 'TRANSACTION', title: 'Request needs review', body: 'The request could not be completed. Our team is reviewing it; no refund decision has been made yet.', data: { transactionId: transaction.id, reference: transaction.reference, status: 'pending' }, dedupeKey: `verification:${transaction.id}:failure-review` });
    return { ticketId: result.ticketId, status: 'pending', response: null };
  }

  if (result.status === 'success') {
    await prisma.$transaction(async (tx) => {
      await tx.transaction.update({
      where: { id: transaction.id },
      data: {
        status: TransactionStatus.SUCCESS,
        metadata: {
          ...existingMetadata,
          pii: mergeSealedPII(existingMetadata.pii, { response: result.response, check_raw: result.raw })
        } as Prisma.InputJsonValue
      }
      });
      const notification = await tx.notification.upsert({ where: { dedupeKey: `verification:${transaction.id}:success` }, create: {
        id: nanoid(), userId: params.userId, type: 'TRANSACTION', title: 'Request completed', body: `${transaction.description} has been completed successfully.`,
        data: { transactionId: transaction.id, reference: transaction.reference }, dedupeKey: `verification:${transaction.id}:success`
      }, update: {} });
      await enqueueUserNotificationDelivery(tx, notification.id);
    });

    // costKobo was captured at submit time in submitAsyncService() above
    // (the provider charges our balance on submit, same as Techhub's own
    // docs describe for theirs) - reuse it here rather than re-deriving the
    // price, since pricing could have changed between submit and this
    // eventual outcome.
    if (transaction.costKobo) {
      await recordProviderDebit({
        provider,
        amountKobo: transaction.costKobo,
        relatedTransactionId: transaction.id,
        description: transaction.description
      }).catch((error) => {
        console.error('[provider-ledger] failed to record debit for', transaction.id, error);
      });
    }

    return { ticketId: result.ticketId, status: 'success', response: result.response };
  }

  // Personalization is non-refundable by upstream policy. Keep it as a
  // failed transaction without reversing the customer's wallet.
  if (service === 'NIN_PERSONALIZATION') {
    await prisma.transaction.update({ where: { id: transaction.id }, data: {
      status: TransactionStatus.FAILED,
      metadata: { ...existingMetadata, failure_reason: 'Personalization failed; this service is non-refundable.', pii: mergeSealedPII(existingMetadata.pii, { response: result.response, check_raw: result.raw }) } as Prisma.InputJsonValue
    } });
    await notifyUser({ userId: params.userId, type: 'TRANSACTION', title: 'Personalization failed', body: `${transaction.description} could not be completed. This service is non-refundable.`, data: { transactionId: transaction.id, reference: transaction.reference, status: 'failed' }, dedupeKey: `verification:${transaction.id}:failure-no-refund` });
    return { ticketId: result.ticketId, status: 'failed', response: result.response };
  }

  // Other async services continue to follow their existing refund policy.
  await prisma.$transaction(async (tx) => {
    await tx.transaction.update({
    where: { id: transaction.id },
    data: {
      status: TransactionStatus.FAILED,
      metadata: {
        ...existingMetadata,
        pii: mergeSealedPII(existingMetadata.pii, { response: result.status === 'failed' ? { message: publicVerificationMessage(result.response?.message, 'Your request could not be completed. Please check the details and try again.') } : result.response, check_raw: result.raw })
      } as Prisma.InputJsonValue
    }
    });
    const notification = await tx.notification.upsert({ where: { dedupeKey: `verification:${transaction.id}:failure` }, create: {
      id: nanoid(), userId: params.userId, type: 'TRANSACTION', title: 'Request failed and was refunded',
      body: `${transaction.description} could not be completed. Your wallet refund is being processed.`,
      data: { transactionId: transaction.id, reference: transaction.reference, status: 'reversed' }, dedupeKey: `verification:${transaction.id}:failure`
    }, update: {} });
    await enqueueUserNotificationDelivery(tx, notification.id);
  });
  await refundWallet({ transactionId: transaction.id, userId: params.userId });
  await notifyUser({ userId: params.userId, type: 'TRANSACTION', title: 'Request failed and was refunded',
    body: `${transaction.description} could not be completed. Your wallet has been refunded.`,
    data: { transactionId: transaction.id, reference: transaction.reference, status: 'reversed' }, dedupeKey: `verification:${transaction.id}:failure` });
  return { ticketId: result.ticketId, status: 'failed', response: { message: publicVerificationMessage(result.response?.message, 'Your request could not be completed. Please check the details and try again.') } };
}

const MANUAL_STATUS_POLL_MS = 20 * 60_000;
/** Background polling for provider tickets submitted from Admin manual dispatch. */
export async function reconcilePendingManualCustomerTickets(limit = 20, force = false) {
  const cutoff = new Date(Date.now() - MANUAL_STATUS_POLL_MS);
  const transactions = await prisma.transaction.findMany({
    where: {
      status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] },
      provider: { in: ['hkverify', 'techhub', 'abjiktech', 'franceverified', 'verifyplatform'] },
      providerRef: { not: null },
      ...(force ? {} : { updatedAt: { lte: cutoff } }),
      metadata: { path: ['manual_dispatch', 'status'], equals: 'submitted' },
      NOT: { provider: { not: 'hkverify' }, metadata: { path: ['manual_failure_review', 'status'], equals: 'awaiting_admin' } }
    }, orderBy: { updatedAt: 'asc' }, take: limit
  });
  await Promise.allSettled(transactions.map(async (tx) => {
    const service = String((tx.metadata as Record<string, unknown> | null)?.service ?? '');
    const args = { userId: tx.userId, ticketId: tx.providerRef! };
    if (service === 'NIN_PERSONALIZATION') return checkPersonalizationStatus(args);
    if (service === 'BVN_RETRIEVAL') return checkBvnRetrievalStatus(args);
    if (service === 'IPE_CLEARANCE') return checkIpeClearanceStatus({ ...args, force: force || (tx.provider === 'hkverify' && ((tx.metadata as Record<string, unknown> | null)?.manual_failure_review as Record<string, unknown> | undefined)?.status === 'awaiting_admin') });
    if (service.startsWith('NIN_VALIDATION_')) return checkNinValidationStatus(args);
    if (service === 'NIN_DELINKING') return checkDelinkingStatus(args);
  }));
}

export function submitDelinking(params: { userId: string; nin: string; email: string; idempotencyKey?: string }) {
  return submitAsyncService({
    userId: params.userId,
    service: 'NIN_DELINKING',
    description: 'NIN delinking request',
    operational: {},
    pii: { nin: params.nin, email: params.email },
    idempotencyKey: params.idempotencyKey,
    callByProvider: { techhub: () => techhubService.submitDelinking(params.nin, params.email) }
  });
}
export function checkDelinkingStatus(params: { userId: string; ticketId: string }) {
  return checkAsyncServiceStatus({
    userId: params.userId,
    ticketId: params.ticketId,
    callByProvider: { techhub: (id) => techhubService.checkDelinking(id) }
  });
}

export function submitNinValidation(params: { userId: string; nin: string; validationType?: string; idempotencyKey?: string }) {
  const service = NIN_VALIDATION_SERVICE_BY_TYPE[params.validationType ?? 'nin_validation'] ?? 'NIN_VALIDATION_GENERAL';
  return submitAsyncService({
    userId: params.userId,
    service,
    description: `NIN validation request (${params.validationType ?? 'nin_validation'})`,
    operational: { validation_type: params.validationType ?? 'nin_validation' },
    pii: { nin: params.nin },
    idempotencyKey: params.idempotencyKey,
    callByProvider: {
      techhub: () => techhubService.submitNinValidation(params.nin, params.validationType),
      franceverified: () => submitNinValidationFV(params.nin, params.validationType),
      verifyplatform: () => verifyPlatformService.submitNinValidation(params.nin, params.validationType ?? 'nin_validation'),
      hkverify: () => hkVerifyService.submitNinValidation(params.nin, params.validationType)
    }
  });
}
export function checkNinValidationStatus(params: { userId: string; ticketId: string }) {
  return checkAsyncServiceStatus({
    userId: params.userId,
    ticketId: params.ticketId,
    callByProvider: {
      techhub: (id) => techhubService.checkNinValidation(id),
      abjiktech: (id) => abjikTicketService.checkNinValidation(id),
      franceverified: (id) => checkNinValidationFV(id),
      verifyplatform: (id) => verifyPlatformService.checkNinValidation(id),
      hkverify: (id) => hkVerifyService.checkNinValidation(id)
    }
  });
}

export function submitPersonalization(params: { userId: string; trackingId: string; idempotencyKey?: string }) {
  return submitAsyncService({
    userId: params.userId,
    service: 'NIN_PERSONALIZATION',
    description: 'NIN personalization request',
    operational: {},
    pii: { tracking_id: params.trackingId },
    idempotencyKey: params.idempotencyKey,
    callByProvider: {
      techhub: () => techhubService.submitPersonalization(params.trackingId),
      hubbu: () => hubbuService.submit('/nin/personalization', { nin: params.trackingId, payload: { tracking_id: params.trackingId } }),
      verifyplatform: () => verifyPlatformService.submitPersonalization(params.trackingId)
    }
  });
}
export function checkPersonalizationStatus(params: { userId: string; ticketId: string }) {
  return checkAsyncServiceStatus({
    userId: params.userId,
    ticketId: params.ticketId,
    callByProvider: { techhub: (id) => techhubService.checkPersonalization(id), abjiktech: (id) => abjikTicketService.checkPersonalization(id), hubbu: hubbuPendingStatus, verifyplatform: (id) => verifyPlatformService.checkPersonalization(id) }
  });
}

export function submitBvnRetrieval(params: {
  userId: string;
  firstName: string;
  lastName: string;
  phoneNumber: string;
  idempotencyKey?: string;
}) {
  return submitAsyncService({
    userId: params.userId,
    service: 'BVN_RETRIEVAL',
    description: 'BVN retrieval request',
    operational: {},
    pii: { first_name: params.firstName, last_name: params.lastName, phone_number: params.phoneNumber },
    idempotencyKey: params.idempotencyKey,
    callByProvider: { verifyplatform: () => verifyPlatformService.submitBvnRetrieval(params.phoneNumber, params.firstName, params.lastName) }
  });
}
export function checkBvnRetrievalStatus(params: { userId: string; ticketId: string }) {
  return checkAsyncServiceStatus({
    userId: params.userId,
    ticketId: params.ticketId,
    callByProvider: { techhub: (id) => techhubService.checkBvnRetrieval(id), abjiktech: (id) => abjikTicketService.checkBvnRetrieval(id), hubbu: hubbuPendingStatus, verifyplatform: (id) => verifyPlatformService.checkBvnRetrieval(id) }
  });
}

export function submitIpeClearance(params: {
  userId: string;
  trackingId: string;
  ipeType: 'get_old_tracking_id' | 'inprocessing_error' | 'tracking_is_being_processed' | 'modification_ipe' | 'hit_blocked';
  idempotencyKey?: string;
}) {
  return submitAsyncService({
    userId: params.userId,
    service: 'IPE_CLEARANCE',
    description: `IPE clearance request (${params.ipeType.replace(/_/g, ' ')})`,
    operational: { ipe_type: params.ipeType },
    pii: { tracking_id: params.trackingId },
    idempotencyKey: params.idempotencyKey,
    callByProvider: {
      techhub: () => techhubService.submitIpeClearance(params.trackingId, params.ipeType),
      franceverified: () => submitIpeClearanceFV(params.trackingId, params.ipeType),
      hubbu: () => hubbuService.submit('/ipe/clearance', { payload: { tracking_id: params.trackingId, ipe_type: params.ipeType } }),
      verifyplatform: () => params.ipeType === 'modification_ipe'
        ? verifyPlatformService.submitIpeModification(params.trackingId)
        : verifyPlatformService.submitIpe(params.trackingId),
      hkverify: () => hkVerifyService.submitIpe(params.trackingId)
    }
  });
}
export function checkIpeClearanceStatus(params: { userId: string; ticketId: string; force?: boolean }) {
  return checkAsyncServiceStatus({
    userId: params.userId,
    ticketId: params.ticketId,
    force: params.force,
    callByProvider: { techhub: (id) => techhubService.checkIpeClearance(id), abjiktech: (id) => abjikTicketService.checkIpeClearance(id), franceverified: (id) => checkIpeClearanceFV(id), hubbu: hubbuPendingStatus, verifyplatform: (id) => verifyPlatformService.checkIpe(id), hkverify: (id) => hkVerifyService.checkIpe(id) }
  });
}

/**
 * Decrypts the PII sealed on a verification Transaction's metadata. The ONE
 * place this is ever called from is the "View PII" admin action on the
 * Transaction resource (src/admin/resources/transaction.resource.ts), which
 * is SUPER_ADMIN-gated and writes an AdminAuditLog row every time it's used -
 * see that file for the access-control and audit-trail side of this.
 */
export function decryptTransactionPII(metadata: unknown): Record<string, unknown> | null {
  const parsed = metadata as Record<string, unknown> | null;
  return openPII(parsed?.pii);
}
