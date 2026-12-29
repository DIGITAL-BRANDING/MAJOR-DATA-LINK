import type { Request, Router } from 'express';
import { koboToNaira } from '../lib/money.js';
import { ApiError } from '../middleware/error.js';
import type { AdminSessionUser } from './auth.js';
import { logAdminAction } from './audit.js';
import { listPartnerSubscriptionPlans, savePartnerSubscriptionPlan } from '../services/partner-subscription.service.js';
import { listPartnerDiscountableServices } from '../services/partner-enterprise-catalog.service.js';

type FormFields = Record<string, string | string[] | undefined>;
function fields(req: Request): FormFields { return ((req as unknown as { fields?: FormFields }).fields ?? {}) as FormFields; }
function field(req: Request, name: string) { const value = fields(req)[name]; return typeof value === 'string' ? value : ''; }
function escape(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function flash(type: 'success' | 'error', message: string) { return encodeURIComponent(`${type}:${message}`); }

function adminForRoute(req: Request): AdminSessionUser | null {
  const admin = req.session?.adminUser;
  return admin && admin.role !== 'SUPPORT' ? admin : null;
}

export function registerPartnerSubscriptionRoutes(router: Router) {
  router.get('/partner-subscriptions', async (req, res) => {
    const admin = adminForRoute(req);
    if (!admin) return res.redirect('/admin/login');
    try {
      const [plans, services] = await Promise.all([
        listPartnerSubscriptionPlans(),
        listPartnerDiscountableServices()
      ]);
      const selectedId = typeof req.query.planId === 'string' ? req.query.planId : '';
      const selected = plans.find((plan) => plan.id === selectedId);
      const queryFlash = typeof req.query.flash === 'string' ? req.query.flash : '';
      const [kind, ...messageParts] = queryFlash.split(':');
      const message = kind === 'success' || kind === 'error' ? decodeURIComponent(messageParts.join(':')) : '';
      const selectedDiscounts = new Map((selected?.discounts ?? []).map((row) => [row.service, row.discountBasisPoints]));
      const rows = services.map((service) => {
        const bps = selectedDiscounts.get(service.service) ?? 0;
        return `<tr><td><b>${escape(service.label)}</b><small>${escape(service.service)}${service.is_active ? '' : ' · inactive'}</small></td><td><input type="number" name="discount_${escape(service.service)}" min="0" max="100" step="0.01" value="${(bps / 100).toFixed(2)}" aria-label="${escape(service.label)} discount"></td></tr>`;
      }).join('');
      const planRows = plans.map((plan) => `<tr><td><a href="/admin/partner-subscriptions?planId=${encodeURIComponent(plan.id)}">${escape(plan.name)}</a><small>${escape(plan.code)}</small></td><td>₦${koboToNaira(plan.priceKobo).toLocaleString('en-NG', { minimumFractionDigits: 2 })}</td><td>${plan.discounts.length} service discounts</td><td>${plan._count.partners} partners</td><td>${plan.isActive ? 'Active' : 'Inactive'}</td></tr>`).join('');
      res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Partner subscriptions</title><style>
        *{box-sizing:border-box}body{margin:0;padding:24px;background:#f5f7fb;color:#14213d;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}.wrap{max-width:1120px;margin:0 auto}header,.actions,.row{display:flex;align-items:center;justify-content:space-between;gap:16px}header{margin-bottom:20px}h1{margin:0;font-size:26px}h2{font-size:19px;margin:0 0 4px}.muted{color:#64748b;font-size:13px}.card{background:white;border:1px solid #dbe3ee;border-radius:16px;padding:22px;margin:16px 0;box-shadow:0 6px 18px #1725540a}.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.grid label{display:grid;gap:6px;font-size:13px;font-weight:650}.grid input,.grid textarea,.grid select{width:100%;padding:10px 12px;border:1px solid #cbd5e1;border-radius:9px;font:inherit}.wide{grid-column:1/-1}.actions{justify-content:flex-start;margin:16px 0}.button{display:inline-block;border:0;background:#123b7a;color:white;font-weight:700;text-decoration:none;border-radius:9px;padding:11px 17px;cursor:pointer}.secondary{background:#e8edf5;color:#14213d}.table-wrap{max-height:440px;overflow:auto;border:1px solid #e2e8f0;border-radius:10px;margin-top:12px}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid #e9eef5}th{position:sticky;top:0;background:#eef4fc;font-size:12px;text-transform:uppercase}td small{display:block;color:#64748b;font-size:11px}td input[type=number]{width:110px;padding:8px;border:1px solid #cbd5e1;border-radius:8px}.banner{padding:12px 16px;border-radius:10px;margin-bottom:16px}.success{background:#eaf7ee;color:#176b32}.error{background:#fff0ef;color:#a12b22}a{color:#1458a0}@media(max-width:680px){body{padding:14px}.grid{grid-template-columns:1fr}.wide{grid-column:auto}header{align-items:flex-start;flex-direction:column}}
      </style></head><body><main class="wrap"><header><div><h1>Partner subscription types</h1><div class="muted">One-time enrollment from the partner wallet. No monthly or annual renewal.</div></div><a href="/admin/partner-lookup">Partner lookup</a></header>
      ${message ? `<div class="banner ${kind === 'success' ? 'success' : 'error'}">${escape(message)}</div>` : ''}
      <section class="card"><h2>${selected ? 'Edit subscription type' : 'Create subscription type'}</h2><p class="muted">Admin assigns a type to each partner. Discounts are applied to that partner's negotiated service price and shown in the partner pricing list.</p>
      <form method="post" action="/admin/partner-subscriptions/save"><input type="hidden" name="plan_id" value="${escape(selected?.id ?? '')}"><div class="grid">
      <label>Subscription type name<input name="name" maxlength="80" required value="${escape(selected?.name ?? '')}" placeholder="e.g. Gold Partner"></label>
      <label>Type code<input name="code" maxlength="40" pattern="[A-Za-z0-9_-]{2,40}" required value="${escape(selected?.code ?? '')}" placeholder="e.g. GOLD"></label>
      <label>One-time subscription price (₦)<input name="price" type="number" min="0" max="10000000" step="0.01" required value="${selected ? koboToNaira(selected.priceKobo).toFixed(2) : '0.00'}"></label>
      <label>Availability<select name="is_active"><option value="true" ${!selected || selected.isActive ? 'selected' : ''}>Active</option><option value="false" ${selected && !selected.isActive ? 'selected' : ''}>Inactive</option></select></label>
      <label class="wide">Description<textarea name="description" rows="2" maxlength="300">${escape(selected?.description ?? '')}</textarea></label></div>
      <div class="table-wrap"><table><thead><tr><th>Service</th><th>Discount percent</th></tr></thead><tbody>${rows || '<tr><td colspan="2">No service prices are configured.</td></tr>'}</tbody></table></div>
      <div class="actions"><button class="button" type="submit">Save subscription type</button><a class="button secondary" href="/admin/partner-subscriptions">New type</a></div></form></section>
      <section class="card"><h2>Configured types</h2><div class="table-wrap"><table><thead><tr><th>Subscription</th><th>One-time price</th><th>Discounts</th><th>Assigned partners</th><th>Status</th></tr></thead><tbody>${planRows || '<tr><td colspan="5">No subscription types have been created.</td></tr>'}</tbody></table></div></section>
      <p class="muted">Signed in as ${escape(admin.fullName)} (${escape(admin.role)})</p></main></body></html>`);
    } catch (error) {
      console.error('[partner-subscriptions] page load failed', error);
      res.status(500).type('text').send('Could not load partner subscription settings.');
    }
  });

  router.post('/partner-subscriptions/save', async (req, res) => {
    const admin = adminForRoute(req);
    if (!admin) return res.redirect('/admin/login');
    try {
      const name = field(req, 'name').trim();
      const rawCode = field(req, 'code').trim() || name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
      const priceNaira = Number(field(req, 'price'));
      const services = await listPartnerDiscountableServices();
      const discounts = services.map((row) => ({
        service: row.service,
        discountBasisPoints: Math.round(Number(field(req, `discount_${row.service}`) || 0) * 100)
      }));
      const plan = await savePartnerSubscriptionPlan({
        id: field(req, 'plan_id') || undefined,
        code: rawCode,
        name,
        description: field(req, 'description'),
        priceNaira,
        isActive: field(req, 'is_active') !== 'false',
        discounts
      });
      await logAdminAction({ adminId: admin.id, action: 'PARTNER_SUBSCRIPTION_PLAN_SAVED', targetType: 'PartnerSubscriptionPlan', targetId: plan.id,
        metadata: { code: plan.code, name: plan.name, priceKobo: plan.priceKobo.toString(), active: plan.isActive, serviceDiscountCount: discounts.filter((item) => item.discountBasisPoints > 0).length } });
      return res.redirect(`/admin/partner-subscriptions?planId=${encodeURIComponent(plan.id)}&flash=${flash('success', 'Subscription type and service discounts saved.')}`);
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Could not save the subscription type.';
      console.error('[partner-subscriptions] save failed', error);
      return res.redirect('/admin/partner-subscriptions?flash=' + flash('error', message));
    }
  });
}
