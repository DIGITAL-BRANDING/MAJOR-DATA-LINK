import AdminJS from 'adminjs';
import AdminJSExpress from '@adminjs/express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import pg from 'pg';
import { Database, Resource } from '@adminjs/prisma';
import { env } from '../config/env.js';
import { authenticateAdmin } from './auth.js';
import { registerBulkPricingRoutes } from './bulk-pricing.js';
import { registerPartnerPricingRoutes } from './partner-pricing.js';
import { registerPartnerApplicationRoutes } from './partner-applications.js';
import { registerNinBvnProviderRoutes } from './nin-bvn-provider.js';
import { registerServiceStatusRoutes } from './service-status.js';
import { registerCompanyWalletRoutes } from './company-wallet.js';
import { registerProviderLedgerRoutes } from './provider-ledger.js';
import { registerProviderReconciliationRoutes } from './provider-reconciliation.js';
import { registerUserWalletRoutes } from './user-wallet.js';
import { registerWalletDriftRoutes } from './wallet-drift.js';
import { registerPartnerLookupRoutes } from './partner-lookup.js';
import { registerPartnerSubscriptionRoutes } from './partner-subscriptions.js';
import { registerCustomerActivityRoutes } from './customer-activity.js';
import { registerLoginActivityRoutes } from './login-activity.js';
import { registerNinModificationRoutes } from './nin-modification.js';
import { registerBvnLicenseRoutes } from './bvn-license-onboarding.js';
import { registerJambRoutes } from './jamb.js';
import { registerNewspaperPublicationRoutes } from './newspaper-publication.js';
import { registerBirthAttestationRoutes } from './birth-attestation.js';
import { registerCacRoutes } from './cac.js';
import { registerBvnModificationRoutes } from './bvn-modification.js';
import { registerPendingSummaryRoutes } from './pending-summary.js';
import { componentLoader, Components } from './component-loader.js';
import { userResource } from './resources/user.resource.js';
import { transactionResource } from './resources/transaction.resource.js';
import { adminUserResource } from './resources/admin-user.resource.js';
import { adminAuditLogResource } from './resources/audit-log.resource.js';
import { dataPlanPricingResource } from './resources/data-plan-pricing.resource.js';
import { servicePricingResource } from './resources/service-pricing.resource.js';
import { couponResource } from './resources/coupon.resource.js';
import { providerBalanceResource } from './resources/provider-balance.resource.js';
import { referralSettingsResource } from './resources/referral-settings.resource.js';
import { appConfigResource } from './resources/app-config.resource.js';
import { supportTicketResource, supportTicketMessageResource } from './resources/support-ticket.resource.js';
import { notificationBroadcastResource } from './resources/notification-broadcast.resource.js';
import { partnerNotificationBroadcastResource } from './resources/partner-notification-broadcast.resource.js';
import { userDeliveryResource } from './resources/user-delivery.resource.js';
import { partnerApiKeyResource, partnerResource, partnerTransactionResource, partnerWebhookDeliveryResource } from './resources/partner.resource.js';
import { registerUserDeliveryRoutes } from './user-deliveries.js';
import { registerResultPinStockRoutes } from './result-pin-stock.js';
import { registerPartnerManualRequestRoutes } from './partner-manual-request.js';
import { registerManualRequestRoutes } from './manual-requests.js';
import { registerManualVerificationRoutes } from './manual-verification.js';
import { registerManualProviderDispatchRoutes } from './manual-provider-dispatch.js';
import { registerLiveChatRoutes } from './live-chat.js';
import { registerEmailComposerRoutes } from './email-composer.js';
import { mobileShell } from './mobile-shell.js';
import { createMfaRouter } from './mfa.js';

AdminJS.registerAdapter({ Database, Resource });

export const ADMIN_ROOT_PATH = '/admin';
// Shared with src/realtime/chat-socket.ts (see adminSessionStore above).
export const ADMIN_SESSION_COOKIE_NAME = 'imam_admin_sid';

// A separate, small pg Pool just for session storage - deliberately not routed
// through Prisma, since connect-pg-simple needs a raw pg client to manage its
// own `session` table (auto-created below via createTableIfMissing). This
// pool is cheap: session reads/writes are infrequent compared to API traffic.
//
// IMPORTANT: we rewrite `sslmode` to `no-verify` directly in the connection
// string rather than passing a separate `ssl: { rejectUnauthorized: false }`
// config object. Passing both `connectionString` and `ssl` together looks
// like it should work, but node-postgres's ConnectionParameters does:
//   config = Object.assign({}, config, parse(config.connectionString))
// - which re-parses the connection string and merges the result IN LAST,
// silently clobbering any explicit `ssl` property with whatever `sslmode`
// in the URL parses to. Our DATABASE_URL carries `sslmode=require`, which
// pg-connection-string treats as full certificate-chain verification and
// rejects Supabase's pooler cert with "self-signed certificate in
// certificate chain". Putting `sslmode=no-verify` in the string itself
// means pg-connection-string sets `rejectUnauthorized: false` inside the
// very object that wins the merge, so it actually takes effect. Prisma's
// connection to this same DATABASE_URL is unaffected since it uses its own
// TLS stack. The connection itself is still encrypted; this only skips
// validating the CA chain, which is the standard accepted workaround for
// this node-postgres/Supabase combination.
function withNoVerifySsl(connectionString: string): string {
  const url = new URL(connectionString);
  url.searchParams.set('sslmode', 'no-verify');
  return url.toString();
}

const sessionPool = new pg.Pool({
  connectionString: withNoVerifySsl(env.DATABASE_URL)
});
const PgSession = connectPgSimple(session);
// Exported so src/realtime/chat-socket.ts can build its own express-session
// reader middleware against this exact same store/cookie - a Socket.IO
// connection from the admin Live Chat page authenticates by decoding the
// same `imam_admin_sid` session cookie the browser already sent for the
// page itself, rather than needing a separate login step. Sharing the
// store (instead of opening a second pg.Pool) means both middlewares read
// literally the same session row.
export const adminSessionStore = new PgSession({
  pool: sessionPool,
  tableName: 'admin_session',
  createTableIfMissing: true,
  // Prunes expired rows periodically instead of on every request.
  pruneSessionInterval: 60 * 15
});

export async function buildAdminRouter() {
  const admin = new AdminJS({
    rootPath: ADMIN_ROOT_PATH,
    componentLoader,
    dashboard: {
      component: Components.Dashboard
    },
    branding: {
      companyName: 'K-Tech Solutions',
      logo: '/branding/logo.png',
      favicon: '/branding/favicon.png',
      withMadeWithLove: false,
      theme: {
        colors: {
          // Matches the app's brand palette (lib/core/constants/app_colors.dart):
          // Gold primary + Vivid Orange accent.
          primary100: '#D4AF37',
          primary80: '#F7C948',
          primary60: '#FADB5F',
          primary40: '#FCE588',
          primary20: '#FFF3C4',
          accent: '#FF6B35',
          love: '#FF6B35'
        }
      }
    },
    resources: [
      userResource,
      transactionResource,
      dataPlanPricingResource,
      servicePricingResource,
      couponResource,
      providerBalanceResource,
      referralSettingsResource,
      appConfigResource,
      supportTicketResource,
      supportTicketMessageResource,
      notificationBroadcastResource,
      partnerNotificationBroadcastResource,
      userDeliveryResource,
      partnerResource,
      partnerApiKeyResource,
      partnerTransactionResource,
      partnerWebhookDeliveryResource,
      adminUserResource,
      adminAuditLogResource
    ]
  });

  if (env.NODE_ENV !== 'production') {
    // Live-rebuilds the frontend bundle on file changes during local development.
    void admin.watch();
  } else {
    // AdminJSExpress.buildAuthenticatedRouter() below also calls admin.initialize()
    // internally, but WITHOUT awaiting it (fire-and-forget) - so the router it
    // returns can start serving requests before the bundle has finished writing
    // to disk. On a fresh deploy that raced against a stale/partial .adminjs/bundle.js
    // (or a corrupt in-progress write), which is what produced "Unexpected token"
    // in the browser: the first request(s) got served whatever was on disk at
    // that instant, not the freshly-built bundle. Awaiting it here ourselves,
    // before this function's promise resolves, guarantees a complete, valid
    // bundle exists before app.ts starts routing any request to this router.
    console.log('[admin] Building AdminJS frontend bundle...');
    await admin.initialize();
    console.log('[admin] AdminJS frontend bundle ready');
  }

  const adminSessionOptions: session.SessionOptions = {
    resave: false,
    saveUninitialized: false,
    secret: env.ADMIN_SESSION_SECRET,
    // Was express-session's default in-memory store, which loses every active
    // session on a restart/redeploy and can't be shared across more than one
    // instance — either of which reproduces exactly "login succeeds, next
    // request bounces back to /admin/login". Persisting sessions in the same
    // Postgres database Prisma already talks to fixes that: a redeploy (or a
    // second instance, if this ever scales beyond one) shares the same
    // session table instead of each holding its own private, empty one.
    store: adminSessionStore,
    cookie: {
      // Explicit rather than left to express-session's default, since without
      // `app.set('trust proxy', ...)` upstream (see app.ts), auto-detecting
      // "is this request secure" behind Railway's proxy is unreliable — this
      // makes the intent unambiguous instead of depending on that detection.
      secure: env.NODE_ENV === 'production',
      httpOnly: true,
      // Lax: the cookie is not sent on cross-site POSTs, sub-requests or
      // WebSocket handshakes, which removes the main CSRF / cross-site
      // WebSocket route into an admin session. Normal links to /admin from
      // other sites still work (top-level GET).
      sameSite: 'lax',
      maxAge: 8 * 60 * 60 * 1000 // 8 hours
    }
  };

  // Two-factor authentication. This router is handed to AdminJS as its
  // "predefined" router, so its session loader and gate run BEFORE every
  // AdminJS route and every custom admin page (see admin/mfa.ts).
  const mfaRouter = createMfaRouter({
    rootPath: ADMIN_ROOT_PATH,
    sessionMiddleware: session({
      ...adminSessionOptions,
      secret: env.ADMIN_SESSION_SECRET,
      name: ADMIN_SESSION_COOKIE_NAME
    })
  });

  const router = AdminJSExpress.buildAuthenticatedRouter(
    admin,
    {
      authenticate: async (email: string, password: string, context?: { req?: { ip?: string } }) =>
        authenticateAdmin(email, password, { ip: context?.req?.ip }),
      cookiePassword: env.ADMIN_SESSION_SECRET,
      cookieName: ADMIN_SESSION_COOKIE_NAME
    },
    mfaRouter,
    adminSessionOptions
  );

  // Must come before the custom page routes below: adds the viewport tag +
  // mobile-only CSS to every server-rendered admin page (see mobile-shell.ts).
  router.use(mobileShell);

  registerBulkPricingRoutes(router);
  registerPartnerPricingRoutes(router);
  registerPartnerApplicationRoutes(router);
  registerNinBvnProviderRoutes(router);
  registerServiceStatusRoutes(router);
  registerCompanyWalletRoutes(router);
  registerProviderLedgerRoutes(router);
  registerProviderReconciliationRoutes(router);
  registerUserWalletRoutes(router);
  registerWalletDriftRoutes(router);
  registerPartnerLookupRoutes(router);
  registerPartnerSubscriptionRoutes(router);
  registerCustomerActivityRoutes(router);
  registerLoginActivityRoutes(router);
  registerNinModificationRoutes(router);
  registerBvnLicenseRoutes(router);
  registerJambRoutes(router);
  registerNewspaperPublicationRoutes(router);
  registerBirthAttestationRoutes(router);
  registerCacRoutes(router);
  registerBvnModificationRoutes(router);
  registerPendingSummaryRoutes(router);
  registerUserDeliveryRoutes(router);
  registerResultPinStockRoutes(router);
  registerPartnerManualRequestRoutes(router);
  registerManualRequestRoutes(router);
  registerManualVerificationRoutes(router);
  registerManualProviderDispatchRoutes(router);
  registerLiveChatRoutes(router);
  registerEmailComposerRoutes(router);

  return { admin, router };
}

