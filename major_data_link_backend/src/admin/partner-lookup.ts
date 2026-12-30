import type { Request, Router } from 'express';
import { logAdminAction } from './audit.js';
import type { AdminSessionUser } from './auth.js';
import { prisma } from '../lib/prisma.js';
import { koboToNaira } from '../lib/money.js';
import { ApiError } from '../middleware/error.js';
import { getPartnerActivitySummary, manualPartnerWalletAdjustment } from '../services/partner-wallet.service.js';
import { reconcilePartnerPendingFundingByAdmin } from '../services/partner-funding.service.js';
import { clearPartnerSubscriptionAssignment, createPartnerSubscriptionCheckout, listPartnerSubscriptionPlans } from '../services/partner-subscription.service.js';
import { notifyPartnerSafely } from '../services/notification.service.js';

declare module 'express-session' {
  interface SessionData {
    adminUser?: AdminSessionUser;
  }
}

// Same req.fields/req.body caveat as admin/user-wallet.ts: AdminJSExpress's
// buildAuthenticatedRouter() already mounts express-formidable ahead of
// every route on this router, so POST bodies here arrive on req.fields, not
// req.body - and this file must not chain its own body parser.
type FormidableFields = Record<string, string | string[] | undefined>;
function fields(req: Request): FormidableFields {
  return ((req as unknown as { fields?: FormidableFields }).fields ?? {}) as FormidableFields;
}
function field(req: Request, name: string): string {
  const v = fields(req)[name];
  return typeof v === 'string' ? v : '';
}

/**
 * Answers "who is this partner, what have they actually called, and what's
 * in their wallet" in one place - the API Partner equivalent of
 * admin/user-wallet.ts. Search by business name, email, phone, or partner
 * id, then see call totals (today/all-time/success/fail), total spend, wallet
 * balance, and a recent activity list, without an admin needing the
 * partner's internal id up front to filter the PartnerTransaction resource
 * (that resource's own `partner` filter still works for the FULL ledger once
 * you're here; this page is the fast lookup + summary in front of it).
 *
 * Call/spend numbers come from getPartnerActivitySummary() (see
 * partner-wallet.service.ts), the exact same aggregation the partner's own
 * portal dashboard (/api/partner-portal/summary) uses - so this page and
 * what the partner sees when they log in always agree.
 *
 * The search + summary is visible to any logged-in admin role (including
 * SUPPORT) - it's the kind of account-activity lookup support staff field
 * partner questions with routinely. The Credit/Debit form is real money
 * movement, so that part is gated to FINANCE/SUPER_ADMIN, same as the User
 * Wallet and Bulk Pricing tools.
 *
 * Manual credits/debits go through manualPartnerWalletAdjustment(), which
 * records a MANUAL_ADJUSTMENT PartnerTransaction with its own generated
 * `MDL-ADJ-...` reference, separate from any commercial-API-driven or
 * webhook-driven transaction reference.
 */
export function registerPartnerLookupRoutes(router: Router) {
  router.get('/partner-lookup', async (req, res) => {
    const admin = req.session?.adminUser;
    if (!admin) return res.redirect('/admin/login');

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    let partner: PartnerLookupPartner | null = null;
    let summary: Awaited<ReturnType<typeof getPartnerActivitySummary>> | null = null;
    let serviceCounts: Awaited<ReturnType<typeof getPartnerServiceCounts>> | null = null;
    let apiKeyCounts: { active: number; revoked: number } | null = null;
    let recentTransactions: Awaited<ReturnType<typeof recentTransactionsFor>> = [];
    let subscriptionPlans: Awaited<ReturnType<typeof listPartnerSubscriptionPlans>> = [];
    let subscriptionStorageReady = true;
    let notFound = false;

    if (q) {
      const foundPartner = await findPartner(q);
      if (foundPartner) {
        const [partnerSummary, partnerApiKeyCounts, partnerTransactions, partnerServiceCounts, subscriptionData] = await Promise.all([
          getPartnerActivitySummary(foundPartner.id),
          apiKeyCountsFor(foundPartner.id),
          recentTransactionsFor(foundPartner.id),
          getPartnerServiceCounts(foundPartner.id),
          loadPartnerSubscriptionAdminData(foundPartner.id)
        ]);
        partner = { ...foundPartner, ...subscriptionData.state };
        summary = partnerSummary;
        apiKeyCounts = partnerApiKeyCounts;
        recentTransactions = partnerTransactions;
        serviceCounts = partnerServiceCounts;
        subscriptionPlans = subscriptionData.plans;
        subscriptionStorageReady = subscriptionData.available;
      } else {
        notFound = true;
      }
    }

    res.type('html').send(
      renderPage({ admin, q, partner, summary, serviceCounts, apiKeyCounts, recentTransactions, subscriptionPlans, subscriptionStorageReady, notFound, flash: flashFromQuery(req.query) })
    );
  });

  router.post('/partner-lookup/subscription', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');
    const q = field(req, 'q');
    const partnerId = field(req, 'partner_id');
    const planId = field(req, 'subscription_plan_id').trim();
    const backTo = (message: string, type: 'success' | 'error') => `/admin/partner-lookup?q=${encodeURIComponent(q)}&flash=${encodeURIComponent(`${type}:${message}`)}`;
    if (!partnerId) return res.redirect(backTo('Select a partner before assigning a subscription type.', 'error'));
    try {
      if (!planId) {
        await clearPartnerSubscriptionAssignment(partnerId);
        await logAdminAction({ adminId: admin.id, action: 'PARTNER_SUBSCRIPTION_ASSIGNMENT_CLEARED', targetType: 'Partner', targetId: partnerId, metadata: { by: admin.id } });
        return res.redirect(backTo('Subscription assignment cleared. This partner is back on the standard wallet-funding model.', 'success'));
      }
      const checkout = await createPartnerSubscriptionCheckout(partnerId, planId);
      await notifyPartnerSafely({ partnerId, type: 'SYSTEM', title: 'Subscription plan assigned',
        body: `${checkout.plan_name ?? 'Your subscription plan'} was assigned by an administrator. Open Partner Portal → Subscriptions to view the exact KatPay transfer details.`,
        data: { reference: checkout.reference, route: '/partner-dashboard?view=subscriptions' }, dedupeKey: `partner-subscription-assigned:${checkout.reference}` });
      await logAdminAction({ adminId: admin.id, action: 'PARTNER_SUBSCRIPTION_PLAN_ASSIGNED', targetType: 'Partner', targetId: partnerId,
        metadata: { planId, paymentReference: checkout.reference, amount: checkout.amount } });
      return res.redirect(backTo(`Subscription plan assigned. The partner can pay the exact ₦${checkout.amount.toLocaleString('en-NG', { minimumFractionDigits: 2 })} KatPay amount from their portal; the plan activates after payment confirmation.`, 'success'));
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Could not assign this subscription type.';
      console.error('[partner-lookup] subscription assignment failed:', error);
      return res.redirect(backTo(message, 'error'));
    }
  });

  router.post('/partner-lookup/api-access', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');

    const identity = field(req, 'partner_identity').trim();
    const mode = field(req, 'mode');
    const backTo = (flash: string) => `/admin/partner-lookup?q=${encodeURIComponent(identity)}&flash=${flash}`;
    if (!identity || identity.length > 255 || (mode !== 'activate' && mode !== 'clear')) {
      return res.redirect(backTo(encodeFlash('error', 'Enter a partner email or enterprise offer code and choose a valid action.')));
    }

    try {
      const partner = await prisma.partner.findFirst({
        where: {
          OR: [
            { email: { equals: identity, mode: 'insensitive' } },
            { enterpriseOfferCode: { equals: identity, mode: 'insensitive' } }
          ]
        },
        select: { id: true, email: true, businessName: true, enterpriseOfferCode: true, status: true, apiAccessManualOverride: true }
      });
      if (!partner) {
        return res.redirect(backTo(encodeFlash('error', 'No partner matched that email or enterprise offer code.')));
      }

      const enabled = mode === 'activate';
      await prisma.partner.update({
        where: { id: partner.id },
        data: { apiAccessManualOverride: enabled }
      });
      await logAdminAction({
        adminId: admin.id,
        action: enabled ? 'PARTNER_API_ACCESS_OVERRIDE_ENABLED' : 'PARTNER_API_ACCESS_OVERRIDE_CLEARED',
        targetType: 'Partner',
        targetId: partner.id,
        metadata: {
          email: partner.email,
          enterpriseOfferCode: partner.enterpriseOfferCode,
          previousValue: partner.apiAccessManualOverride,
          newValue: enabled
        }
      });

      const message = enabled
        ? `Full API access override enabled for ${partner.businessName}. The partner account must still be ACTIVE and the wallet needs enough balance for each request.`
        : `Manual API access override removed for ${partner.businessName}; the standard funding thresholds apply again.`;
      return res.redirect(backTo(encodeFlash('success', message)));
    } catch (error) {
      console.error('[partner-lookup] API access override failed:', error);
      return res.redirect(backTo(encodeFlash('error', 'Could not update API access. Check the server logs and try again.')));
    }
  });

  router.post('/partner-lookup/:partnerId/adjust', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    const q = field(req, 'q');
    const backTo = (flash: string) => `/admin/partner-lookup?q=${encodeURIComponent(q)}&flash=${flash}`;

    if (!admin) return res.redirect('/admin/login');

    const { partnerId } = req.params;
    const directionRaw = field(req, 'direction');
    const direction = directionRaw === 'debit' ? 'debit' : directionRaw === 'credit' ? 'credit' : null;
    const amount = parsePositiveAmount(field(req, 'amount'));
    const reason = field(req, 'reason').trim();

    if (!direction || amount === null || reason.length < 4) {
      return res.redirect(backTo(encodeFlash('error', 'Enter a valid amount and a reason (min 4 characters) before submitting.')));
    }

    try {
      const { transaction, balanceAfter } = await manualPartnerWalletAdjustment({
        partnerId,
        direction,
        amount,
        reason,
        adminId: admin.id
      });

      await logAdminAction({
        adminId: admin.id,
        action: direction === 'credit' ? 'MANUAL_PARTNER_WALLET_CREDIT' : 'MANUAL_PARTNER_WALLET_DEBIT',
        targetType: 'Partner',
        targetId: partnerId,
        metadata: { transactionId: transaction.id, amount, reason, balanceAfterKobo: balanceAfter.toString() }
      });

      return res.redirect(
        backTo(
          encodeFlash(
            'success',
            `Partner wallet ${direction === 'credit' ? 'credited' : 'debited'} with NGN${amount.toLocaleString('en-NG', { minimumFractionDigits: 2 })}. New balance: NGN${koboToNaira(balanceAfter).toLocaleString('en-NG', { minimumFractionDigits: 2 })}.`
          )
        )
      );
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Something went wrong applying this adjustment. Check the server logs.';
      console.error('[partner-lookup] manual adjustment failed:', error);
      return res.redirect(backTo(encodeFlash('error', message)));
    }
  });

  router.post('/partner-lookup/:partnerId/funding/:transactionId/reconcile', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    const q = field(req, 'q');
    const backTo = (flash: string) => `/admin/partner-lookup?q=${encodeURIComponent(q)}&flash=${flash}`;
    if (!admin) return res.redirect('/admin/login');
    const resolution = field(req, 'resolution');
    if (!['success', 'failed', 'ignored', 'declined'].includes(resolution)) {
      return res.redirect(backTo(encodeFlash('error', 'Choose a valid funding resolution.')));
    }
    try {
      const transaction = await reconcilePartnerPendingFundingByAdmin({
        transactionId: req.params.transactionId,
        partnerId: req.params.partnerId,
        resolution: resolution as 'success' | 'failed' | 'ignored' | 'declined',
        adminId: admin.id,
        note: field(req, 'note').trim()
      });
      await logAdminAction({
        adminId: admin.id,
        action: `PARTNER_FUNDING_${resolution.toUpperCase()}`,
        targetType: 'PartnerTransaction',
        targetId: transaction.id,
        metadata: { partnerId: req.params.partnerId, reference: transaction.reference, resolution, amountKobo: transaction.amountKobo.toString() }
      });
      const result = resolution === 'success'
        ? `Funding marked successful and partner wallet credited with ${naira(koboToNaira(transaction.amountKobo))}.`
        : `Funding marked ${resolution}. No wallet credit was made.`;
      return res.redirect(backTo(encodeFlash('success', result)));
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Something went wrong resolving this funding transaction.';
      console.error('[partner-lookup] funding reconciliation failed:', error);
      return res.redirect(backTo(encodeFlash('error', message)));
    }
  });
}

function requireFinanceOrSuper(req: Request): AdminSessionUser | null {
  const admin = req.session?.adminUser;
  if (!admin || !canFinance(admin)) return null;
  return admin;
}

function parsePositiveAmount(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function encodeFlash(type: 'success' | 'error', message: string): string {
  return encodeURIComponent(`${type}:${message}`);
}

function flashFromQuery(query: Request['query']): { type: 'success' | 'error'; message: string } | null {
  const raw = query.flash;
  if (typeof raw !== 'string') return null;
  const [type, ...rest] = raw.split(':');
  if (type !== 'success' && type !== 'error') return null;
  return { type, message: rest.join(':') };
}

async function findPartner(q: string) {
  return prisma.partner.findFirst({
    where: {
      OR: [
        { id: q },
        { email: { equals: q, mode: 'insensitive' } },
        { enterpriseOfferCode: { equals: q, mode: 'insensitive' } },
        { phone: { contains: q } },
        { businessName: { contains: q, mode: 'insensitive' } },
        { virtualAccountNumber: { contains: q } }
      ]
    },
    select: {
      id: true,
      businessName: true,
      email: true,
      phone: true,
      walletBalanceKobo: true,
      status: true,
      virtualAccountNumber: true,
      virtualAccountBank: true,
      virtualAccountProvider: true,
      webhookUrl: true,
      enterpriseOfferCode: true,
      apiAccessManualOverride: true,
      lastPortalLoginAt: true,
      createdAt: true
    }
  });
}

type PartnerSubscriptionState = {
  subscriptionPlanId: string | null;
  subscriptionActivatedAt: Date | null;
  pendingSubscriptionPlanId: string | null;
  subscriptionPlan: { id: string; code: string; name: string; priceKobo: bigint; isActive: boolean } | null;
};
type PartnerLookupPartner = NonNullable<Awaited<ReturnType<typeof findPartner>>> & PartnerSubscriptionState;

/**
 * Keep the core partner lookup usable while a deployment is still applying
 * the subscription migration. Subscription fields are read separately so a
 * missing new column/table cannot turn the whole lookup into a generic 500.
 */
async function loadPartnerSubscriptionAdminData(partnerId: string) {
  const emptyState: PartnerSubscriptionState = {
    subscriptionPlanId: null,
    subscriptionActivatedAt: null,
    pendingSubscriptionPlanId: null,
    subscriptionPlan: null
  };
  try {
    const [subscription, plans] = await Promise.all([
      prisma.partner.findUnique({
        where: { id: partnerId },
        select: {
          subscriptionPlanId: true,
          subscriptionActivatedAt: true,
          pendingSubscriptionPlanId: true,
          subscriptionPlan: { select: { id: true, code: true, name: true, priceKobo: true, isActive: true } }
        }
      }),
      listPartnerSubscriptionPlans()
    ]);
    return { available: true, plans, state: subscription ?? emptyState };
  } catch (error) {
    console.error('[partner-lookup] subscription data unavailable; check the partner subscription migration:', error);
    return { available: false, plans: [], state: emptyState };
  }
}

/**
 * JSON twin of the GET /admin/partner-lookup page, for the Flutter admin app
 * (GET /api/admin/partner-lookup?q=...). Same finder, same activity summary,
 * same "last 25 transactions" list as the web page - so the app and the web
 * admin panel can never disagree about a partner.
 */
export async function partnerLookupPayload(q: string) {
  const partner = await findPartner(q);
  if (!partner) return null;
  const [summary, apiKeys, transactions, serviceCounts, subscriptionData] = await Promise.all([
    getPartnerActivitySummary(partner.id),
    apiKeyCountsFor(partner.id),
    recentTransactionsFor(partner.id),
    getPartnerServiceCounts(partner.id),
    loadPartnerSubscriptionAdminData(partner.id)
  ]);
  const subscriptionPartner = { ...partner, ...subscriptionData.state };
  return {
    partner: {
      id: partner.id,
      business_name: partner.businessName,
      email: partner.email,
      phone: partner.phone,
      status: partner.status,
      wallet_balance: koboToNaira(partner.walletBalanceKobo),
      virtual_account_number: partner.virtualAccountNumber,
      virtual_account_bank: partner.virtualAccountBank,
      virtual_account_provider: partner.virtualAccountProvider,
      webhook_url: partner.webhookUrl,
      enterprise_offer_code: partner.enterpriseOfferCode,
      api_access_manual_override: partner.apiAccessManualOverride,
      subscription: subscriptionPartner.subscriptionPlan ? {
        id: subscriptionPartner.subscriptionPlan.id,
        code: subscriptionPartner.subscriptionPlan.code,
        name: subscriptionPartner.subscriptionPlan.name,
        activated_at: subscriptionPartner.subscriptionActivatedAt?.toISOString() ?? null,
        active: subscriptionPartner.subscriptionPlan.isActive
      } : null,
      last_portal_login_at: partner.lastPortalLoginAt?.toISOString() ?? null,
      created_at: partner.createdAt.toISOString()
    },
    summary: {
      today_calls: summary.todayCalls,
      total_calls: summary.totalCalls,
      total_spend: summary.totalSpend,
      successful_calls: summary.successfulCalls,
      failed_calls: summary.failedCalls
    },
    service_counts: serviceCounts,
    api_keys: apiKeys,
    recent_transactions: transactions.map((t) => ({
      id: t.id,
      reference: t.reference,
      type: t.type,
      status: t.status,
      amount: koboToNaira(t.amountKobo),
      description: t.description,
      created_at: t.createdAt.toISOString()
    }))
  };
}

async function apiKeyCountsFor(partnerId: string) {
  const [active, revoked] = await Promise.all([
    prisma.partnerApiKey.count({ where: { partnerId, revokedAt: null } }),
    prisma.partnerApiKey.count({ where: { partnerId, revokedAt: { not: null } } })
  ]);
  return { active, revoked };
}

async function recentTransactionsFor(partnerId: string) {
  return prisma.partnerTransaction.findMany({
    where: { partnerId },
    orderBy: { createdAt: 'desc' },
    take: 25,
    select: { id: true, type: true, status: true, amountKobo: true, description: true, createdAt: true, reference: true }
  });
}

async function getPartnerServiceCounts(partnerId: string) {
  const rows = await prisma.$queryRaw<Array<{
    transaction_type: string;
    service: string | null;
    total: bigint;
    successful: bigint;
  }>>`
    SELECT
      "type"::text AS transaction_type,
      "metadata"->>'service' AS service,
      COUNT(*)::bigint AS total,
      COUNT(*) FILTER (WHERE "status" = 'SUCCESS')::bigint AS successful
    FROM "PartnerTransaction"
    WHERE "partnerId" = ${partnerId}
      AND "type" IN ('NIN_VERIFICATION', 'BVN_VERIFICATION', 'IDENTITY_SERVICE_REQUEST')
    GROUP BY "type", "metadata"->>'service'
  `;

  const counts = {
    successful_nin_verifications: 0,
    ipe_clearance: 0,
    validations: 0,
    personalizations: 0,
    bvn_verifications: 0,
    bvn_retrieval: 0
  };
  for (const row of rows) {
    const total = Number(row.total);
    if (row.transaction_type === 'NIN_VERIFICATION') counts.successful_nin_verifications += Number(row.successful);
    if (row.transaction_type === 'BVN_VERIFICATION') counts.bvn_verifications += total;
    if (row.service === 'IPE_CLEARANCE') counts.ipe_clearance += total;
    if (row.service?.startsWith('NIN_VALIDATION_')) counts.validations += total;
    if (row.service === 'NIN_PERSONALIZATION') counts.personalizations += total;
    if (row.service === 'BVN_RETRIEVAL') counts.bvn_retrieval += total;
  }
  return counts;
}

function naira(amount: number): string {
  return `₦${amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function canFinance(admin: AdminSessionUser): boolean {
  return admin.role === 'SUPER_ADMIN' || admin.role === 'FINANCE';
}

const STATUS_COLOR: Record<string, string> = {
  SUCCESS: '#1E7B34',
  PENDING: '#9C7A17',
  FAILED: '#B3261E',
  IGNORED: '#6B6248',
  DECLINED: '#B3261E',
  REVERSED: '#6B6248'
};

const PARTNER_STATUS_COLOR: Record<string, string> = {
  ACTIVE: '#1E7B34',
  PENDING_REVIEW: '#9C7A17',
  REJECTED: '#B3261E',
  SUSPENDED: '#B3261E'
};

function renderPage(params: {
  admin: AdminSessionUser;
  q: string;
  partner: PartnerLookupPartner | null;
  summary: Awaited<ReturnType<typeof getPartnerActivitySummary>> | null;
  serviceCounts: Awaited<ReturnType<typeof getPartnerServiceCounts>> | null;
  apiKeyCounts: { active: number; revoked: number } | null;
  recentTransactions: Awaited<ReturnType<typeof recentTransactionsFor>>;
  subscriptionPlans: Awaited<ReturnType<typeof listPartnerSubscriptionPlans>>;
  subscriptionStorageReady: boolean;
  notFound: boolean;
  flash: { type: 'success' | 'error'; message: string } | null;
}) {
  const { admin, q, partner, summary, serviceCounts, apiKeyCounts, recentTransactions, subscriptionPlans, subscriptionStorageReady, notFound, flash } = params;

  const flashHtml = flash
    ? `<div class="banner ${flash.type === 'success' ? 'banner-success' : ''}">${escape(flash.message)}</div>`
    : '';

  const adjustFormHtml =
    partner && canFinance(admin)
      ? `
    <div class="card">
      <h2>Credit / Debit wallet</h2>
      <p class="hint">For manual corrections - e.g. a bank transfer the partner made outside their virtual account, or a negotiated adjustment. Be specific in the reason; it's kept in the audit log and shown in this partner's transaction history.</p>
      <form method="POST" action="/admin/partner-lookup/${encodeURIComponent(partner.id)}/adjust" class="adjust-form">
        <input type="hidden" name="q" value="${escape(q)}">
        <label>Direction
          <select name="direction" required>
            <option value="credit">Credit (add money)</option>
            <option value="debit">Debit (remove money)</option>
          </select>
        </label>
        <label>Amount (₦)
          <input type="number" name="amount" min="0.01" step="0.01" required placeholder="e.g. 20000.00">
        </label>
        <label class="reason-label">Reason (kept in the audit log and the partner's transaction history)
          <textarea name="reason" required minlength="4" rows="2" placeholder="e.g. Bank transfer ref XXXX confirmed, virtual account funding delayed"></textarea>
        </label>
        <button type="submit">Apply adjustment</button>
      </form>
    </div>`
      : '';

  const apiAccessOverrideHtml = canFinance(admin)
    ? `
    <div class="card">
      <h2>Manual API activation</h2>
      <p class="hint">Activate a partner below the normal funding threshold by entering their email or enterprise offer code. This grants the full API tier; the partner must still be ACTIVE and needs wallet balance to pay for requests. This does not add wallet funds.</p>
      <form method="POST" action="/admin/partner-lookup/api-access" class="override-form">
        <input type="text" name="partner_identity" maxlength="255" required placeholder="Partner email or enterprise offer code" value="${escape(q)}">
        <button type="submit" name="mode" value="activate">Activate API access</button>
        <button type="submit" name="mode" value="clear" class="secondary">Restore funding threshold</button>
      </form>
    </div>`
    : '';

  const subscriptionHtml = partner && canFinance(admin)
    ? `<div class="card">
      <h2>Partner subscription</h2>
      ${subscriptionStorageReady ? `<p class="hint">${partner.subscriptionPlan ? `Active type <b>${escape(partner.subscriptionPlan.name)}</b> (${escape(partner.subscriptionPlan.code)})${partner.subscriptionActivatedAt ? ` · activated ${partner.subscriptionActivatedAt.toLocaleDateString('en-NG')}` : ''}` : 'No active subscription type; standard wallet funding remains in effect.'}${partner.pendingSubscriptionPlanId ? ` · Payment pending for the admin-assigned plan.` : ''}</p>
      <form class="override-form" method="POST" action="/admin/partner-lookup/subscription" onsubmit="return confirm(this.subscription_plan_id.value ? 'Assign this plan and create its exact KatPay payment for the partner? It activates after payment confirmation.' : 'Clear this partner subscription and return them to standard wallet funding?')">
        <input type="hidden" name="partner_id" value="${escape(partner.id)}"><input type="hidden" name="q" value="${escape(q)}">
        <select name="subscription_plan_id" aria-label="Partner subscription type">
          <option value="">Standard wallet funding (no subscription)</option>
          ${subscriptionPlans.map((plan) => `<option value="${escape(plan.id)}" ${partner.subscriptionPlanId === plan.id || partner.pendingSubscriptionPlanId === plan.id ? 'selected' : ''} ${!plan.isActive && partner.subscriptionPlanId !== plan.id && partner.pendingSubscriptionPlanId !== plan.id ? 'disabled' : ''}>${escape(plan.name)} · KatPay ₦${koboToNaira(plan.priceKobo).toLocaleString('en-NG', { minimumFractionDigits: 2 })}${plan.isActive ? '' : ' · inactive'}</option>`).join('')}
        </select><button type="submit">Assign plan to partner</button>
        <a class="link" href="/admin/partner-subscriptions">Manage subscription types and service prices &rarr;</a>
      </form>` : `<p class="banner">The app's runtime database is missing partner-subscription schema, even though the migration runner reported no pending migrations. Check that Railway's DATABASE_URL and DIRECT_URL point to the same Supabase project and postgres database, then reload this page. Partner lookup and wallet details remain available.</p>`}
    </div>`
    : '';

  const resultHtml = notFound
    ? `<div class="banner">No partner found matching "${escape(q)}". Try their business name, email, phone number, virtual account number, or partner id.</div>`
    : partner && summary && serviceCounts && apiKeyCounts
      ? `
    <div class="card">
      <h2>${escape(partner.businessName)} <span class="status" style="color:${PARTNER_STATUS_COLOR[partner.status] ?? '#1A1508'}">${escape(partner.status)}</span></h2>
      <p class="hint">${escape(partner.email)} &middot; ${escape(partner.phone ?? 'no phone on file')} &middot; joined ${partner.createdAt.toLocaleDateString('en-NG')}${partner.lastPortalLoginAt ? ` &middot; last portal login ${partner.lastPortalLoginAt.toLocaleString('en-NG')}` : ' &middot; has never logged into the portal'}</p>
      <p class="hint">Private enterprise offer code: <code>${escape(partner.enterpriseOfferCode ?? 'not issued yet')}</code></p>
      <p class="hint">API funding gate: <span class="status" style="color:${partner.apiAccessManualOverride ? '#1E7B34' : '#9C7A17'}">${partner.apiAccessManualOverride ? 'Admin override active — full API tier' : 'Standard funding thresholds apply'}</span></p>
      <p class="hint">Subscription: <span class="status">${partner.subscriptionPlan ? escape(partner.subscriptionPlan.name) : 'Not assigned'}</span></p>
      ${partner.virtualAccountNumber ? `<p class="hint">Virtual account: ${escape(partner.virtualAccountNumber)} (${escape(partner.virtualAccountBank ?? '')}, via ${escape(partner.virtualAccountProvider ?? 'paystack')})</p>` : '<p class="hint">No virtual account provisioned yet.</p>'}
      <p class="hint">API keys: ${apiKeyCounts.active} active, ${apiKeyCounts.revoked} revoked. ${partner.webhookUrl ? `Webhook configured: ${escape(partner.webhookUrl)}` : 'No webhook URL configured.'}</p>
      <a class="link" href="/admin/resources/Partner/records/${encodeURIComponent(partner.id)}/show">Open full Partner record (approve, suspend, generate/reset keys) &rarr;</a><br>
      <a class="link" href="/admin/resources/PartnerTransaction?filters.partner=${encodeURIComponent(partner.id)}">View full API call ledger for this partner &rarr;</a>
    </div>

    <div class="stats">
      <div class="stat"><div class="label">Current wallet balance</div><div class="value">${naira(koboToNaira(partner.walletBalanceKobo))}</div></div>
      <div class="stat"><div class="label">Total API calls (all-time)</div><div class="value">${summary.totalCalls}</div></div>
      <div class="stat"><div class="label">API calls today</div><div class="value">${summary.todayCalls}</div></div>
      <div class="stat"><div class="label">Successful calls</div><div class="value">${summary.successfulCalls}</div></div>
      <div class="stat"><div class="label">Failed calls</div><div class="value">${summary.failedCalls}</div></div>
      <div class="stat"><div class="label">Total spend (successful)</div><div class="value">${naira(summary.totalSpend)}</div></div>
    </div>

    <div class="service-stats">
      <div class="service-stat"><div class="label">Total successful NIN verifications</div><div class="value">${serviceCounts.successful_nin_verifications}</div><div class="note">Successful requests</div></div>
      <div class="service-stat"><div class="label">Total IPE clearance</div><div class="value">${serviceCounts.ipe_clearance}</div><div class="note">All request statuses</div></div>
      <div class="service-stat"><div class="label">Total validations</div><div class="value">${serviceCounts.validations}</div><div class="note">All request statuses</div></div>
      <div class="service-stat"><div class="label">Total personalizations</div><div class="value">${serviceCounts.personalizations}</div><div class="note">All request statuses</div></div>
      <div class="service-stat"><div class="label">Total BVN verifications</div><div class="value">${serviceCounts.bvn_verifications}</div><div class="note">All request statuses</div></div>
      <div class="service-stat"><div class="label">Total BVN retrieval</div><div class="value">${serviceCounts.bvn_retrieval}</div><div class="note">All request statuses</div></div>
    </div>

    ${adjustFormHtml}

    <div class="card">
      <h2>Recent activity</h2>
      <p class="hint">Last ${recentTransactions.length} transaction(s)/call(s). Full history via the link above.</p>
      <table>
        <thead><tr><th>When</th><th>Type</th><th>Description</th><th class="num">Amount</th><th>Status</th></tr></thead>
        <tbody>${recentTransactions
          .map(
            (t: (typeof recentTransactions)[number]) => `<tr>
          <td>${t.createdAt.toLocaleString('en-NG')}</td>
          <td>${escape(t.type)}</td>
          <td>${escape(t.description)}</td>
          <td class="num">${naira(koboToNaira(t.amountKobo))}</td>
          <td><span class="status" style="color:${STATUS_COLOR[t.status] ?? '#1A1508'}">${escape(t.status)}</span>${canFinance(admin) && t.type === 'WALLET_FUNDING' && t.status === 'PENDING' ? `<form method="POST" action="/admin/partner-lookup/${encodeURIComponent(partner.id)}/funding/${encodeURIComponent(t.id)}/reconcile" class="resolve-form"><input type="hidden" name="q" value="${escape(q)}"><select name="resolution" aria-label="Funding resolution"><option value="success">Mark successful</option><option value="failed">Mark failed</option><option value="ignored">Mark ignored</option><option value="declined">Mark declined</option></select><input name="note" maxlength="300" placeholder="Optional reconciliation note"><button type="submit">Resolve</button></form>` : ''}</td>
        </tr>`
          )
          .join('')}</tbody>
      </table>
    </div>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Partner Lookup — Admin</title>
<style>
  :root { --gold: #D4AF37; --gold-dark: #9C7A17; --bg: #FAF7EF; --card: #FFFFFF; --text: #1A1508; --muted: #6B6248; --border: #E9E1C8; --green: #1E7B34; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--bg); color: var(--text); padding: 24px; }
  .wrap { max-width: 980px; margin: 0 auto; }
  header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 20px; }
  header h1 { font-size: 20px; margin: 0; }
  header a.back { color: var(--gold-dark); text-decoration: none; font-size: 14px; }
  .search { display: flex; gap: 10px; margin-bottom: 20px; }
  .search input { flex: 1; padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px; font-size: 14px; background: #FFFDF5; }
  .search button { background: var(--gold); color: #1A1508; border: none; padding: 0 22px; border-radius: 8px; font-weight: 700; font-size: 14px; cursor: pointer; }
  .search button:hover { background: var(--gold-dark); color: #fff; }
  .override-form { display: flex; flex-wrap: wrap; gap: 10px; }
  .override-form input { flex: 1 1 280px; min-width: 0; padding: 11px 12px; border: 1px solid var(--border); border-radius: 8px; font-size: 14px; background: #FFFDF5; }
  .override-form button { border: 0; padding: 10px 14px; border-radius: 8px; background: var(--green); color: #fff; font-weight: 700; cursor: pointer; }
  .override-form button.secondary { background: #EEE9DC; color: var(--text); }
  .override-form button:hover { filter: brightness(.94); }
  .banner { background: #FDECEC; border: 1px solid #F3C6C4; color: #B3261E; padding: 12px 16px; border-radius: 10px; font-size: 13px; margin-bottom: 20px; }
  .banner-success { background: #EAF6EC; border-color: #B9E0BF; color: #1E7B34; }
  .adjust-form { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 16px; }
  .adjust-form label { display: flex; flex-direction: column; gap: 6px; font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.03em; }
  .adjust-form select, .adjust-form input, .adjust-form textarea { font-size: 14px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; font-family: inherit; text-transform: none; color: var(--text); background: #FFFDF5; }
  .adjust-form .reason-label { grid-column: 1 / -1; }
  .adjust-form button { grid-column: 1 / -1; justify-self: start; background: var(--gold); color: #1A1508; border: none; padding: 10px 22px; border-radius: 8px; font-weight: 700; font-size: 14px; cursor: pointer; }
  .adjust-form button:hover { background: var(--gold-dark); color: #fff; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 14px; margin-bottom: 20px; }
  .stat { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
  .stat .label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 6px; }
  .stat .value { font-size: 19px; font-weight: 700; }
  .service-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin: -4px 0 20px; }
  .service-stat { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
  .service-stat .label { min-height: 30px; font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.035em; margin-bottom: 7px; }
  .service-stat .value { font-size: 23px; line-height: 1.1; font-weight: 750; }
  .service-stat .note { margin-top: 5px; color: var(--muted); font-size: 11px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 20px 24px; margin-bottom: 20px; }
  .card h2 { font-size: 16px; margin: 0 0 4px; }
  .card p.hint { color: var(--muted); font-size: 13px; margin: 0 0 8px; }
  .link { color: var(--gold-dark); text-decoration: none; font-size: 13px; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.03em; color: var(--muted); padding: 8px 10px; border-bottom: 2px solid var(--border); }
  td { padding: 9px 10px; border-bottom: 1px solid var(--border); }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .status { font-weight: 700; font-size: 12px; }
  .resolve-form { display: flex; align-items: center; gap: 6px; margin-top: 7px; }
  .resolve-form select, .resolve-form input { font: inherit; font-size: 12px; padding: 5px 6px; border: 1px solid var(--border); border-radius: 6px; background: #FFFDF5; }
  .resolve-form input { min-width: 155px; }
  .resolve-form button { font: inherit; font-size: 12px; padding: 5px 8px; border: 0; border-radius: 6px; background: var(--gold); color: var(--text); font-weight: 700; cursor: pointer; }
  .current { font-size: 13px; color: var(--muted); margin-top: 4px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Partner Lookup</h1>
    <a class="back" href="/admin">&larr; Back to admin panel</a>
  </header>

  <form class="search" method="GET" action="/admin/partner-lookup">
    <input type="text" name="q" placeholder="Search by business name, email, offer code, phone, virtual account, or partner id..." value="${escape(q)}" autofocus>
    <button type="submit">Search</button>
  </form>

  ${flashHtml}

  ${apiAccessOverrideHtml}

  ${resultHtml}

  ${subscriptionHtml}

  <p class="current">Signed in as ${escape(admin.fullName)} (${escape(admin.role)})</p>
</div>
</body>
</html>`;
}
