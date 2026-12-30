import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.string().default('development'),
  WEB_ALLOWED_ORIGINS: z.string().default(''),
  PORT: z.coerce.number().default(8787),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DIRECT_URL: z.string().optional(),
  FIREBASE_SERVICE_ACCOUNT_BASE64: z.string().optional(),
  // Browser Web Push (VAPID) for live-chat reply alerts when the site is closed.
  // Generate once with `npx web-push generate-vapid-keys`. All optional: with no
  // keys the feature is simply off (in-page alerts keep working as before).
  // VAPID_SUBJECT must be a mailto: address or an https:// URL you control.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  ALRAHUZ_BASE_URL: z.string().url().default('https://alrahuzdata.com.ng/api'),
  ALRAHUZ_API_TOKEN: z.string().optional(),

  // BilalSadaSub - second data/airtime/cable/electricity
  // provider (see bilalsadasub.service.ts). Auth is username+password (not
  // a static token like Alrahuz) - the service exchanges these for an
  // AccessToken at runtime and caches it in memory, re-generating on a 401.
  // Both optional so a deploy with no BilalSadaSub account configured yet
  // doesn't fail startup - PricingSettings.dataAirtimeProvider/
  // dataAirtimeProvider just can't be switched to 'bilalsadasub' (and cable/
  // electricity purchases will fail with a clear error) until they're set.
  BILALSADASUB_BASE_URL: z.string().url().default('https://bilalsadasub.com'),
  BILALSADASUB_USERNAME: z.string().optional(),
  BILALSADASUB_PASSWORD: z.string().optional(),
  BILALSADASUB_LOW_BALANCE_THRESHOLD: z.coerce.number().positive().default(2000),
  BILALSADASUB_LOW_BALANCE_ALERT_COOLDOWN_MINUTES: z.coerce.number().int().positive().default(60),

  // VTpass airtime and data. Defaults to sandbox until an admin deliberately
  // switches to VTpass and production credentials are configured.
  VTPASS_BASE_URL: z.string().url().default('https://sandbox.vtpass.com/api'),
  VTPASS_API_KEY: z.string().optional(),
  VTPASS_PUBLIC_KEY: z.string().optional(),
  VTPASS_SECRET_KEY: z.string().optional(),
  VTPASS_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  ALRAHUZ_DATA_PLANS_PATH: z.string().default('/data/'),
  ALRAHUZ_BALANCE_PATH: z.string().default('/user/'),
  ALRAHUZ_FUNDING_ACCOUNT_NUMBER: z.string().default('6651219714'),
  ALRAHUZ_FUNDING_ACCOUNT_NAME: z.string().default('ALRAHUZDATA - IMAM-DATASUB'),
  ALRAHUZ_FUNDING_BANK_NAME: z.string().default('Palmpay Automated Bank Transfer'),
  ALRAHUZ_EXAM_PIN_PATH: z.string().default('/exam/'),
  ALRAHUZ_WAEC_EXAM_ID: z.string().default('1'),
  ALRAHUZ_NECO_EXAM_ID: z.string().default('2'),
  ALRAHUZ_NABTEB_EXAM_ID: z.string().default('3'),
  RESULT_PIN_WAEC_DEFAULT_PRICE_NAIRA: z.coerce.number().positive().default(5150),
  RESULT_PIN_NECO_DEFAULT_PRICE_NAIRA: z.coerce.number().positive().default(2150),
  RESULT_PIN_NABTEB_DEFAULT_PRICE_NAIRA: z.coerce.number().positive().default(900),
  RESULT_PIN_NBAIS_DEFAULT_PRICE_NAIRA: z.coerce.number().positive().default(900),
  // Percentage deducted from every successful wallet funding, regardless of
  // gateway. Set to 0 to disable the fee; changing this environment value and
  // redeploying is all that is needed to change the rate.
  WALLET_FUNDING_FEE_PERCENT: z.coerce.number().min(0).max(100).default(2),
  ALRAHUZ_DATA_PLANS_CACHE_SECONDS: z.coerce.number().int().positive().default(900),
  // Alert threshold for YOUR OWN balance at Alrahuz (not any customer's wallet).
  // Below this, customer purchases will start failing even though their in-app
  // wallets are fine Ã¢â‚¬â€ see provider.service.ts's recordProviderBalance.
  ALRAHUZ_LOW_BALANCE_THRESHOLD: z.coerce.number().positive().default(2000),
  ALRAHUZ_LOW_BALANCE_ALERT_COOLDOWN_MINUTES: z.coerce.number().int().positive().default(60),

  // Techhubltd — NIN / BVN identity verification provider. Fully independent
  // of Alrahuz above: Alrahuz handles VTU (data/airtime/result pins), Techhub
  // handles identity verification (NIN/BVN slips + the five async services).
  // See src/services/techhub.service.ts.
  // Techhub's own documentation (techhubltd.co/documentation.php) shows every
  // endpoint under the "www" host, e.g.
  // https://www.techhubltd.co/api/verification/nin_by_phone_premium.php.
  // The previous default omitted "www.". If the bare domain 301/302-redirects
  // to the www host (common shared-hosting setup), Node's fetch follows that
  // redirect per the WHATWG spec by turning the POST into a GET and DROPPING
  // the request body - the upstream PHP script then sees no api_key/phone at
  // all and returns its generic "Missing required parameters" error. This
  // was the root cause of NIN-by-Phone failing while looking like a payload
  // problem. See also the defensive redirect handling in
  // techhub.service.ts#requestSlip, which now re-POSTs to the redirect target
  // instead of trusting fetch's default GET-downgrade behavior, so this stays
  // correct even if an env override on Railway still points at the bare host.
  TECHHUB_BASE_URL: z.string().url().default('https://www.techhubltd.co/api/verification'),
  TECHHUB_API_KEY: z.string().optional(),
  // Optional per-service override: when you run two separate Techhub
  // accounts (e.g. one account's balance/subscription dedicated to NIN
  // services, another dedicated to BVN services), set these instead of (or
  // alongside) TECHHUB_API_KEY. techhub.service.ts picks the matching one
  // for each call - TECHHUB_NIN_API_KEY for every NIN-domain endpoint (NIN
  // slips, Delinking, NIN Validation, Personalization, IPE Clearance) and
  // TECHHUB_BVN_API_KEY for every BVN-domain endpoint (BVN slip, BVN
  // Retrieval) - and falls back to TECHHUB_API_KEY when the specific one is
  // unset, so a single-account setup keeps working unchanged.
  TECHHUB_NIN_API_KEY: z.string().optional(),
  TECHHUB_BVN_API_KEY: z.string().optional(),
  // FranceVerified is an optional alternate NIN/BVN provider. These values
  // are optional so installations that only use Techhub keep starting normally.
  // Base URL is FranceVerified's documented API root - confirmed against
  // their own Authentication doc's cURL example
  // (https://www.franceverified.com/api-docs/authentication), which calls
  // "https://franceverified.com/api/v1/bills/pricing-data". A previous
  // value here ("https://api.franceverified.com") pointed at a domain that
  // doesn't match the docs and would have made every FranceVerified call
  // fail outright - fixed.
  FRANCEVERIFIED_BASE_URL: z.string().url().default('https://franceverified.com/api/v1'),
  FRANCEVERIFIED_API_KEY: z.string().optional(),
  // AbjikTech is a synchronous NIN/BVN slip provider authenticated with a
  // server-side API key in JSON request bodies.
  ABJIKTECH_BASE_URL: z.string().url().default('https://abjiktech.com.ng/api/verification/'),
  ABJIKTECH_API_KEY: z.string().optional(),
  // Hubbu identity verification API. Keep credentials server-side; endpoints
  // are rooted at HUBBU_BASE_URL and authenticated with X-API-KEY.
  HUBBU_BASE_URL: z.string().url().default('https://hubbu.com.ng/api/v1'),
  HUBBU_API_KEY: z.string().optional(),
  // Monnify live-only identity verification API. Keep credentials server-side.
  MONNIFY_BASE_URL: z.string().url().default('https://api.monnify.com'),
  MONNIFY_API_KEY: z.string().optional(),
  MONNIFY_SECRET_KEY: z.string().optional(),
  MONNIFY_NIN_VERIFICATION_COST_NAIRA: z.coerce.number().positive().default(60),
  // VerifyPlatform NIN/BVN slips, retrieval, validation, personalisation, IPE and lookups.
  VERIFYPLATFORM_API_KEY: z.string().optional(),
  // HKVerify API key; requests POST JSON to www.hkverify.com/api/verification.
  HKVERIFY_API_KEY: z.string().optional(),
  // Shared bearer token placed in the FranceVerified webhook URL path.
  // Generate a long random value and use the same value in their dashboard.
  FRANCEVERIFIED_WEBHOOK_SECRET: z.preprocess((value) => value === '' ? undefined : value, z.string().min(32).optional()),
  // Same reasoning as ALRAHUZ_LOW_BALANCE_THRESHOLD above — YOUR balance at
  // Techhub, reported back on every async-service submit call (see
  // TechhubAsyncSubmitResponse.balance in techhub.service.ts). Techhub's
  // slip endpoints don't report a balance, so this only updates on
  // Delinking/NIN Validation/Personalization/BVN Retrieval/IPE Clearance
  // calls — still enough for ongoing visibility since those five run
  // through this app regularly.
  TECHHUB_LOW_BALANCE_THRESHOLD: z.coerce.number().positive().default(2000),
  TECHHUB_LOW_BALANCE_ALERT_COOLDOWN_MINUTES: z.coerce.number().int().positive().default(60),
  // Same string-boolean footgun as MOCK_PROVIDER above — see that comment.
  MOCK_TECHHUB: z
    .string()
    .default('false')
    .transform((value) => value.toLowerCase() !== 'false' && value !== '0'),
  DATA_PLAN_MARKUP_PERCENT: z.coerce.number().min(0).default(0),
  DATA_PLAN_MARKUP_NAIRA: z.coerce.number().min(0).default(0),
  AUTH_TOKEN_SECRET: z.string().min(32).default('dev-only-insecure-auth-token-secret-32'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(2_592_000),

  // Resend — sends the welcome email, the 6-digit "forgot password" code and
  // admin announcements (see src/lib/email.ts). No other email provider is
  // configured anywhere in this codebase, so leaving RESEND_API_KEY unset
  // makes sends fail closed with a clear error rather than silently pretending
  // to send an email nobody gets.
  RESEND_API_KEY: z.string().optional(),
  PARTNER_WALLET_LOW_BALANCE_THRESHOLD_NAIRA: z.coerce.number().positive().default(2000),
  // The sender must be on a domain verified in the Resend dashboard
  // (k-tech.com.ng). Resend's shared onboarding@resend.dev address only ever
  // delivers to the account owner, so it cannot be used for real customers.
  RESEND_FROM_EMAIL: z.string().default('K-TECH SOLUTIONS COMPANY <support@k-tech.com.ng>'),
  // Public address of the customer web app, used for links inside emails.
  PUBLIC_WEB_URL: z.string().url().default('https://k-tech.com.ng'),
  // Resend Contacts/Audience sync (see src/lib/resend-contacts.ts). The two
  // IDs are each Audience's id from the Resend dashboard (Audience >
  // Settings) - leave either unset to skip pushing that side's contacts;
  // registration never fails or waits on this either way.
  RESEND_AUDIENCE_CUSTOMERS_ID: z.string().optional(),
  RESEND_AUDIENCE_PARTNERS_ID: z.string().optional(),
  // Signing secret for the webhook Resend sends contact.* events to
  // (/api/webhooks/resend) - copy it from the Resend dashboard's Webhooks
  // page (shown once, under "Signing secret", format "whsec_..."). Verified
  // with resend.webhooks.verify(), same idea as PAYSTACK_SECRET_KEY above.
  // Left unset, the route 400s every delivery rather than trusting an
  // unverifiable payload.
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  // NOTE: z.coerce.boolean() would parse the STRING "false" as true (JS's
  // Boolean("false") === true Ã¢â‚¬â€ any non-empty string is truthy). This explicit
  // string comparison is what actually respects MOCK_PROVIDER=false in .env.
  MOCK_PROVIDER: z
    .string()
    .default('false')
    .transform((value) => value.toLowerCase() !== 'false' && value !== '0'),
  PAYSTACK_SECRET_KEY: z.string().optional(),
  PAYSTACK_CALLBACK_URL: z.string().url().optional(),
  // Bank slug Paystack uses when creating a Dedicated Virtual Account for a
  // newly-validated customer. 'wema-bank' and 'titan-paystack' are the two
  // providers Paystack supports for DVAs as of this writing - check the
  // Fetch Providers endpoint (GET /dedicated_account/available_providers)
  // if this ever needs to change.
  PAYSTACK_DVA_PREFERRED_BANK: z.string().default('wema-bank'),
  // Whether to create a Dedicated Virtual Account for every user immediately at
  // signup, with no BVN. Paystack only requires BVN/customer validation for
  // businesses under the Financial Services / Betting / General Services
  // categories - if this account isn't one of those, leave this on and users get
  // a funding account the moment they log in. If Paystack rejects the call
  // (unvalidated customer), it fails silently and users fall back to the
  // BVN-based Static Account flow in kyc.service.ts. Set to 'false' if you'd
  // rather every user go through BVN verification first.
  PAYSTACK_INSTANT_DVA_ENABLED: z
    .string()
    .default('true')
    .transform((value) => value.toLowerCase() !== 'false' && value !== '0'),

  // Which gateway provisions permanent virtual accounts and supplies the KYC
  // bank list. Dynamic transfer funding has its own DYNAMIC_FUNDING_PROVIDER
  // switch below. ZenithPay provisions accounts only after BVN/KYC because its
  // documented endpoint requires a BVN.
  // See src/services/payment-provider.service.ts.
  PAYMENT_PROVIDER: z
    .string()
    .default('paystack')
    .transform((value) => value.toLowerCase())
    .pipe(z.enum(['paystack', 'katpay', 'zenithpay'])),

  // Dedicated provider for one-time, amount-locked Dynamic Account transfers.
  // Kept separate from PAYMENT_PROVIDER so moving these transfers to KatPay
  // does not silently change permanent virtual-account provisioning.
  DYNAMIC_FUNDING_PROVIDER: z
    .string()
    .default('katpay')
    .transform((value) => value.toLowerCase())
    .pipe(z.enum(['paystack', 'katpay'])),

  // --- ZenithPay - dedicated virtual accounts. Its API key is a bearer token
  // and must remain server-side. The current gateway documentation specifies
  // only this account-assignment API and a public source IP for webhooks.
  ZENITHPAY_BASE_URL: z.string().url().default('https://zenithpay.ng'),
  ZENITHPAY_API_KEY: z.string().min(16).optional(),
  // ZenithPay signs every delivery using sha256(timestamp.rawBody, secret).
  // IP addresses can rotate between their webhook workers, so authentication
  // must rely on this merchant-specific secret rather than an IP allowlist.
  ZENITHPAY_WEBHOOK_SECRET: z.string().min(16).optional(),
  // Subscription-only ZenithPay credentials for PWT checkout and the BVN-based
  // dedicated-account fallback. These never fall back to funding credentials.
  ZENITHPAY_SUBSCRIPTION_BASE_URL: z.string().url().default('https://zenithpay.ng'),
  ZENITHPAY_SUBSCRIPTION_API_KEY: z.string().min(16).optional(),
  ZENITHPAY_SUBSCRIPTION_WEBHOOK_SECRET: z.string().min(16).optional(),
  ZENITHPAY_SUBSCRIPTION_CALLBACK_URL: z.string().url().optional(),
  PARTNER_SUBSCRIPTION_PAYMENT_PROVIDER: z.string().default('katpay').transform((value) => value.toLowerCase()).pipe(z.enum(['katpay', 'zenithpay'])),

  // --- KatPay (https://katpay.co/docs) - kept side-by-side with Paystack above as a
  // swappable alternative. Same "must never throw / never block signup" philosophy as
  // Paystack's instant DVA - see tryProvisionInstantVirtualAccount in kyc.service.ts.
  KATPAY_SECRET_KEY: z.string().optional(),
  KATPAY_PUBLIC_KEY: z.string().optional(),
  KATPAY_MERCHANT_ID: z.string().optional(),
  // Product-specific credentials take precedence over the legacy shared keys.
  // Funding includes static accounts and wallet top-ups; subscription credentials
  // are only used for exact-fee partner subscription payments.
  KATPAY_FUNDING_SECRET_KEY: z.string().optional(),
  KATPAY_FUNDING_PUBLIC_KEY: z.string().optional(),
  KATPAY_FUNDING_MERCHANT_ID: z.string().optional(),
  KATPAY_SUBSCRIPTION_SECRET_KEY: z.string().optional(),
  KATPAY_SUBSCRIPTION_PUBLIC_KEY: z.string().optional(),
  KATPAY_SUBSCRIPTION_WEBHOOK_SECRET: z.string().optional(),
  // Used as the callback_url when creating a /v1/transfer-payments (dynamic funding)
  // order - KatPay POSTs the signed confirmation here once the customer's transfer lands.
  KATPAY_CALLBACK_URL: z.string().url().optional(),
  KATPAY_FUNDING_CALLBACK_URL: z.string().url().optional(),
  KATPAY_SUBSCRIPTION_CALLBACK_URL: z.string().url().optional(),
  // HMAC key used to verify X-Katpay-Signature on inbound webhooks (see
  // webhook.routes.ts). KatPay's docs don't show a separate webhook-only secret, so
  // this defaults to KATPAY_SECRET_KEY unless you're given a distinct one.
  KATPAY_WEBHOOK_SECRET: z.string().optional(),
  KATPAY_FUNDING_WEBHOOK_SECRET: z.string().optional(),
  // Bank code(s) passed as the `bankCode` array when creating a static virtual account
  // (POST /v1/virtual-accounts). KatPay lists WEMA and TITAN as active codes.
  KATPAY_VIRTUAL_ACCOUNT_BANK_CODE: z.string().default('WEMA'),
  // Mirrors PAYSTACK_INSTANT_DVA_ENABLED - whether to provision a KatPay virtual
  // account for every new user immediately, with no BVN gate (KatPay's virtual-account
  // endpoint doesn't require one - just email/name/phone).
  KATPAY_INSTANT_VA_ENABLED: z
    .string()
    .default('true')
    .transform((value) => value.toLowerCase() !== 'false' && value !== '0'),

  // Kill switch for the KatPay virtual-account webhook crediting bug (Aug 2026 -
  // some deposits into a user's permanent VA aren't landing in their wallet
  // balance). Set to 'false' in Railway to instantly stop showing/provisioning
  // virtual account numbers on every surface (app + web) while that's being
  // fixed, without a redeploy. Does NOT touch existing users' stored
  // virtualAccountNumber or any KatPay-side account - purely hides it from API
  // responses (see lib/public-user.ts and wallet.routes.ts) so nobody funds into
  // an account that currently might not get credited. Flip back to 'true' (or
  // unset - defaults true) once the webhook fix is confirmed working.
  VIRTUAL_ACCOUNT_FUNDING_ENABLED: z
    .string()
    .default('true')
    .transform((value) => value.toLowerCase() !== 'false' && value !== '0'),

  ADMIN_SESSION_SECRET: z.string().min(16).default('dev-only-insecure-admin-secret-change-me'),

  // WhatsApp Cloud API (Meta Business Platform) - lets a user buy data by chatting
  // with our WhatsApp Business number instead of opening the app. Optional: if
  // WHATSAPP_TOKEN is unset, the webhook route still mounts but every call to Meta's
  // API will fail fast rather than silently do nothing - see whatsapp-session.service.ts.
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  // Chosen by us and entered into the Meta App Dashboard webhook config - proves the
  // GET verification handshake request actually came from Meta, not a random caller.
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  // Meta App Secret, used to verify the X-Hub-Signature-256 header on every inbound
  // POST the same way PAYSTACK_SECRET_KEY verifies x-paystack-signature above.
  WHATSAPP_APP_SECRET: z.string().optional(),

  // Encrypts NIN/BVN/names/DOB/phone and the generated slip PDFs stored in
  // Transaction.metadata.pii - see src/lib/pii-encryption.ts. Generate a real
  // one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  PII_ENCRYPTION_KEY: z.string().min(16).default('dev-only-insecure-pii-key-change-me'),
  SUPABASE_JWT_SECRET: z.string().optional()
});

// Parse environment variables with enhanced error handling
let env: z.infer<typeof EnvSchema>;

try {
  env = EnvSchema.parse(process.env);
} catch (error) {
  if (error instanceof z.ZodError) {
    console.error('Ã¢Å“â€” Environment variable validation failed:');
    error.errors.forEach((err) => {
      const path = err.path.join('.');
      console.error(`  - ${path}: ${err.message}`);
    });
    console.error('\nÃ¢Å“â€” Please check your .env file or environment variables');
    process.exit(1);
  }
  throw error;
}

// Production security checks
if (env.NODE_ENV === 'production') {
  const securityIssues: string[] = [];

  if (env.ADMIN_SESSION_SECRET === 'dev-only-insecure-admin-secret-change-me') {
    securityIssues.push('ADMIN_SESSION_SECRET is still the default dev value');
  }

  if (env.AUTH_TOKEN_SECRET === 'dev-only-insecure-auth-token-secret-32') {
    securityIssues.push('AUTH_TOKEN_SECRET is still the default dev value');
  }

  if (env.PII_ENCRYPTION_KEY === 'dev-only-insecure-pii-key-change-me') {
    securityIssues.push(
      'PII_ENCRYPTION_KEY is still the default dev value - NIN/BVN data would be encrypted with a key ' +
        'published in this source file. Generate a real one (see the comment above its definition in env.ts).'
    );
  }

  if (securityIssues.length > 0) {
    console.error('Ã¢Å“â€” Production security violations detected:');
    securityIssues.forEach((issue) => {
      console.error(`  - ${issue}`);
    });
    console.error('\nÃ¢Å“â€” Set strong random secrets before running in production');
    process.exit(1);
  }

  console.log('Ã¢Å“â€œ All production security checks passed');
}

export { env };

