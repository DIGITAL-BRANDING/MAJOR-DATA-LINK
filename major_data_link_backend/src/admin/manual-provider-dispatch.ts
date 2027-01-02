import type { Request, Router } from 'express';
import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { openPII } from '../lib/pii.js';
import { authorizeUnknownManualDispatchRetry, dispatchManualCustomerRequest, dispatchManualPartnerRequest, manualDispatchProviderConfigured, manualDispatchProviders } from '../services/manual-provider-dispatch.service.js';
import type { ManualDispatchProvider } from '../services/manual-provider-dispatch.service.js';
import { logAdminAction } from './audit.js';
import type { AdminSessionUser } from './auth.js';
import { checkBvnRetrievalStatus, checkDelinkingStatus, checkIpeClearanceStatus, checkNinValidationStatus, checkPersonalizationStatus } from '../services/verification.service.js';
import { partnerVerification } from '../services/partner-verification.service.js';
import { createPartnerRequestUpdate } from '../services/partner-request-update.service.js';
import { recoverRefundedFranceVerification } from '../services/partner-verification-recovery.service.js';
import { koboToNaira } from '../lib/money.js';
import { resendPartnerTransactionWebhook } from '../services/partner-webhook.service.js';
import { enqueuePartnerTransactionWebhook, deliverDuePartnerWebhooks } from '../services/partner-webhook.service.js';
import { refundWallet } from '../services/wallet.service.js';
import { reversePartnerPurchase } from '../services/partner-wallet.service.js';
import { notifyUser } from '../services/notification.service.js';
import { reconcilePendingPartnerVerificationTickets } from '../services/partner-verification.service.js';
import { reconcilePendingManualCustomerTickets } from '../services/verification.service.js';
import { getPricingSettings, updatePricingSettings } from '../services/pricing-settings.service.js';
import { manualAutoDispatchProviderOptions } from '../services/manual-provider-auto-dispatch.service.js';
import { getVerificationFallbackOrder, listProviderAvailability, MANAGED_PROVIDERS, PROVIDER_LABELS, updateProviderAvailability, updateVerificationFallbackOrders, type ManagedProvider } from '../services/provider-settings.service.js';

function escapeHtml(value: string) { return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!); }
type FormidableFields = Record<string, string | string[] | undefined>;
function formFields(req: Request): FormidableFields {
  return ((req as unknown as { fields?: FormidableFields }).fields ?? {}) as FormidableFields;
}
function field(req: Request, name: string) {
  const body = req.body as Record<string, unknown> | undefined;
  const fields = (req as unknown as { fields?: Record<string, unknown> }).fields;
  const value = body?.[name] ?? fields?.[name];
  return typeof value === 'string' ? value.trim() : '';
}
function displayIdentifier(pii: Record<string, unknown> | null) {
  if (!pii) return '—';
  if (typeof pii.business_reg_no === 'string') {
    return `Business: ${typeof pii.business_type === 'string' ? pii.business_type : 'Company'} · Reg: ${pii.business_reg_no}`;
  }
  if (typeof pii.first_name === 'string' || typeof pii.last_name === 'string') {
    const name = [pii.first_name, pii.middle_name, pii.last_name].filter((part): part is string => typeof part === 'string' && Boolean(part.trim())).join(' ');
    const phone = typeof pii.phone_number === 'string' ? ` · Phone: ${pii.phone_number.trim()}` : '';
    return `${name}${phone}${typeof pii.nin === 'string' ? ` · NIN: ${pii.nin}` : ''}${typeof pii.date_of_birth === 'string' ? ` · DOB: ${pii.date_of_birth}` : ''}`;
  }
  for (const [key, label] of [['nin', 'NIN'], ['tracking_id', 'Tracking ID']] as const) {
    const value = pii[key];
    if (typeof value === 'string' && value.trim()) return `${label}: ${value.trim()}`;
  }
  // Phone numbers are shown in full: the admin must type/forward them to the
  // provider when processing manually. BVN stays masked.
  for (const [key, label] of [['phone_number', 'Phone'], ['phone', 'Phone']] as const) {
    const value = pii[key];
    if (typeof value === 'string' && value.trim()) return `${label}: ${value.trim()}`;
  }
  {
    const bvn = pii.bvn;
    if (typeof bvn === 'string' && bvn.trim()) return `BVN: ••••••${bvn.slice(-4)}`;
  }
  return '—';
}
function serviceName(metadata: unknown) {
  const value = typeof metadata === 'object' && metadata !== null ? (metadata as Record<string, unknown>).service : undefined;
  return typeof value === 'string' ? value : '';
}
async function providersFor(service: string) {
  return Promise.all(manualDispatchProviders(service).map(async (provider) => ({ provider, enabled: await manualDispatchProviderConfigured(service, provider) })));
}
function providerLabel(provider: ManualDispatchProvider) {
  return provider === 'hkverify' ? 'HK Verify' : provider === 'techhub' ? 'Techhub' : provider === 'abjiktech' ? 'AbjikTech' : provider === 'franceverified' ? 'FranceVerified' : provider === 'verifyplatform' ? 'VerifyPlatform' : 'Hubbu';
}

export function registerManualProviderDispatchRoutes(router: Router) {
  router.get('/providers', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    const [enabled, ninFallbackOrder, bvnFallbackOrder] = await Promise.all([
      listProviderAvailability(), getVerificationFallbackOrder('nin'), getVerificationFallbackOrder('bvn')
    ]);
    const flash = typeof req.query.flash === 'string' ? escapeHtml(req.query.flash) : '';
    const rows = MANAGED_PROVIDERS.map((provider) => `<label class="provider"><span><b>${PROVIDER_LABELS[provider]}</b><small>${provider === 'verifyplatform' ? 'NIN/BVN lookups, personalization, validation, BVN retrieval and IPE' : provider === 'hkverify' ? 'NIN/BVN slips by number, IPE Clearance and supported NIN Validation categories' : 'Enable or pause this provider across supported services'}</small></span><input type="checkbox" name="provider_${provider}" value="true" ${enabled[provider] ? 'checked' : ''}></label>`).join('');
    const orderFields = (name: string, title: string, selected: ManagedProvider[]) => `<fieldset class="order"><legend>${title} fallback priority</legend><p class="hint">Providers are tried in this order. Disabled or unsupported providers are skipped.</p>${MANAGED_PROVIDERS.map((_, index) => `<label>${index === 0 ? 'First' : index === 1 ? 'Second' : `Priority ${index + 1}`}<select name="${name}_${index}"><option value="">Stop here</option>${MANAGED_PROVIDERS.map((provider) => `<option value="${provider}" ${selected[index] === provider ? 'selected' : ''}>${PROVIDER_LABELS[provider]}</option>`).join('')}</select></label>`).join('')}</fieldset>`;
    const fallbackSettings = `<section class="card"><h2>NIN and BVN fallback order</h2><p>These priorities apply to retail and partner lookups. FranceVerified and Hubbu remain available in the system; add either to a list if you want it used as a fallback.</p><form method="post" action="/admin/providers/fallback">${orderFields('ninFallbackOrder', 'NIN', ninFallbackOrder)}${orderFields('bvnFallbackOrder', 'BVN', bvnFallbackOrder)}<button type="submit">Save fallback order</button></form></section>`;
    return res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Providers</title><style>body{font:14px Arial,sans-serif;background:#f5f6f8;color:#18212f;margin:0;padding:28px}a{color:#0756b8;font-weight:600;text-decoration:none}.top,.provider{display:flex;justify-content:space-between;align-items:center;gap:16px}.wrap{max-width:900px;margin:auto}.card{background:#fff;padding:20px;border:1px solid #dbe3ee;border-radius:12px;margin-top:18px}.provider{padding:15px 4px;border-bottom:1px solid #e7edf4}.provider:last-child{border:0}small{display:block;color:#64748b;margin-top:4px}.provider input{width:20px;height:20px;accent-color:#0b2f73}.flash{background:#e6f4ea;color:#155724;padding:12px;border-radius:8px}.hint{color:#64748b;font-size:13px}fieldset.order{border:1px solid #dbe3ee;border-radius:8px;margin:14px 0;padding:14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}fieldset.order label{display:grid;gap:5px;color:#334155;font-weight:600}select{padding:8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff}button{margin-top:16px;background:#0b2f73;color:white;border:0;border-radius:7px;padding:11px 18px;font-weight:bold;cursor:pointer}</style></head><body><main class="wrap"><div class="top"><h1>PROVIDERS</h1><a href="/admin">← Admin Dashboard</a></div>${flash ? `<p class="flash">${flash}</p>` : ''}<section class="card"><p>Turn providers on or off globally. Disabled providers will not appear as dispatch options and will be skipped by NIN/BVN fallback routing.</p><form method="post" action="/admin/providers">${rows}<button type="submit">Save provider availability</button></form><p><a href="/admin/manual-provider-dispatch">Manual Provider Dispatch & automatic submission settings →</a></p><p><a href="/admin/nin-bvn-provider">NIN/BVN service provider routing →</a></p></section>${fallbackSettings}</main></body></html>`);
  });
  router.post('/providers', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can manage providers.');
    const body = formFields(req);
    const next = Object.fromEntries(MANAGED_PROVIDERS.map((provider) => [provider, body[`provider_${provider}`] === 'true'])) as Record<ManagedProvider, boolean>;
    await updateProviderAvailability(next);
    const parseOrder = (prefix: string) => [...new Set(MANAGED_PROVIDERS.map((_, index) => {
      const value = body[`${prefix}_${index}`];
      return Array.isArray(value) ? value[0] : value;
    }).filter((value): value is ManagedProvider => typeof value === 'string' && MANAGED_PROVIDERS.includes(value as ManagedProvider)))];
    const ninOrder = parseOrder('ninFallbackOrder');
    const bvnOrder = parseOrder('bvnFallbackOrder');
    if (ninOrder.length || bvnOrder.length) {
      const currentNin = await getVerificationFallbackOrder('nin');
      const currentBvn = await getVerificationFallbackOrder('bvn');
      await updateVerificationFallbackOrders({ nin: ninOrder.length ? ninOrder : currentNin, bvn: bvnOrder.length ? bvnOrder : currentBvn });
    }
    await logAdminAction({ adminId: admin.id, action: 'UPDATE_PROVIDER_AVAILABILITY', targetType: 'PricingSettings', targetId: 'default', metadata: next });
    return res.redirect('/admin/providers?flash=Provider+availability+saved.');
  });

  router.post('/providers/fallback', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can manage providers.');
    const body = formFields(req);
    const parseOrder = (prefix: string): ManagedProvider[] => {
      const selected = MANAGED_PROVIDERS.map((_, index) => {
        const submitted = body[`${prefix}_${index}`];
        const value = Array.isArray(submitted) ? submitted.at(-1) : submitted;
        return typeof value === 'string' && MANAGED_PROVIDERS.includes(value as ManagedProvider)
          ? value as ManagedProvider
          : undefined;
      }).filter((value): value is ManagedProvider => value !== undefined);
      return [...new Set(selected)];
    };
    const nin = parseOrder('ninFallbackOrder');
    const bvn = parseOrder('bvnFallbackOrder');
    if (!nin.length || !bvn.length) return res.redirect('/admin/providers?flash=Both+NIN+and+BVN+need+at+least+one+provider.');
    await updateVerificationFallbackOrders({ nin, bvn });
    await logAdminAction({ adminId: admin.id, action: 'UPDATE_VERIFICATION_FALLBACK_ORDER', targetType: 'PricingSettings', targetId: 'default', metadata: { nin, bvn } });
    return res.redirect('/admin/providers?flash=Fallback+orders+saved.');
  });

  router.get('/manual-provider-dispatch', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    const activeStatuses = [TransactionStatus.PENDING, TransactionStatus.PROCESSING];
    const where = {
      status: { in: activeStatuses }, type: TransactionType.IDENTITY_SERVICE_REQUEST,
      OR: [
        { provider: { in: ['manual', 'manual_dispatching'] } },
        { provider: null, metadata: { path: ['manual_processing'], equals: true } }
      ]
    };
    const partnerWhere = { status: { in: activeStatuses }, OR: [where, { type: TransactionType.TIN_SERVICE_REQUEST, provider: null }] };
    const recentWhere = { type: TransactionType.IDENTITY_SERVICE_REQUEST, provider: { in: ['hkverify', 'techhub', 'abjiktech', 'franceverified', 'hubbu', 'verifyplatform'] }, createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } };
    const [customers, partners, recentCustomers, recentPartners, autoSettings] = await Promise.all([
      prisma.transaction.findMany({ where, include: { user: { select: { fullName: true, email: true } } }, orderBy: { createdAt: 'desc' } }),
      prisma.partnerTransaction.findMany({ where: partnerWhere, include: { partner: { select: { businessName: true, email: true } } }, orderBy: { createdAt: 'desc' } }),
      prisma.transaction.findMany({ where: recentWhere, include: { user: { select: { fullName: true, email: true } } }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.partnerTransaction.findMany({ where: recentWhere, include: { partner: { select: { businessName: true, email: true } }, requestUpdates: { orderBy: { createdAt: 'desc' }, take: 3 } }, orderBy: { createdAt: 'desc' }, take: 50 }),
      getPricingSettings()
    ]);
    const rows = [
      ...customers.map((row) => ({ ...row, source: 'Customer', owner: row.user.fullName, email: row.user.email, kind: 'customer' as const })),
      ...partners.map((row) => ({ ...row, source: 'Partner API', owner: row.partner.businessName, email: row.partner.email, kind: 'partner' as const })),
      ...recentCustomers.map((row) => ({ ...row, source: 'Customer', owner: row.user.fullName, email: row.user.email, kind: 'customer' as const })),
      ...recentPartners.map((row) => ({ ...row, source: 'Partner API', owner: row.partner.businessName, email: row.partner.email, kind: 'partner' as const }))
    ].filter((row, index, all) => (row.type === TransactionType.TIN_SERVICE_REQUEST || manualDispatchProviders(serviceName(row.metadata)).length > 0) && all.findIndex((candidate) => candidate.id === row.id && candidate.kind === row.kind) === index).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const flash = typeof req.query.flash === 'string' ? escapeHtml(req.query.flash) : '';
    const ipeProviderOptions = [`<option value="none" ${autoSettings.manualIpeAutoProvider === 'none' ? 'selected' : ''}>None — leave for admin</option>`, ...manualAutoDispatchProviderOptions('ipe').map((provider) => `<option value="${provider}" ${provider === autoSettings.manualIpeAutoProvider ? 'selected' : ''}>${providerLabel(provider)}</option>`)].join('');
    const validationProviderOptions = [`<option value="none" ${autoSettings.manualValidationAutoProvider === 'none' ? 'selected' : ''}>None — leave for admin</option>`, ...manualAutoDispatchProviderOptions('validation').map((provider) => `<option value="${provider}" ${provider === autoSettings.manualValidationAutoProvider ? 'selected' : ''}>${providerLabel(provider)}</option>`)].join('');
    const personalizationProviderOptions = [`<option value="none" ${autoSettings.manualPersonalizationAutoProvider === 'none' ? 'selected' : ''}>None — leave for admin</option>`, ...manualAutoDispatchProviderOptions('personalization').map((provider) => `<option value="${provider}" ${provider === autoSettings.manualPersonalizationAutoProvider ? 'selected' : ''}>${providerLabel(provider)}</option>`)].join('');
    const autoDispatchSettings = `<section class="settings"><h2>Automatic dispatch after 3 minutes</h2><p class="hint">Choose None to keep requests in the admin queue. Otherwise, after 3 minutes the system sends the request only to the selected provider. If it rejects the request or cannot accept it, the system alerts Super Admins and leaves the request for manual review.</p><form method="post" action="/admin/manual-provider-dispatch/auto-settings"><label>IPE provider<select name="ipeProvider" required>${ipeProviderOptions}</select></label><label>NIN Validation provider<select name="validationProvider" required>${validationProviderOptions}</select></label><label>NIN Personalization provider<select name="personalizationProvider" required>${personalizationProviderOptions}</select></label><button type="submit">Save automatic providers</button></form></section>`;
    const table = rows.length ? (await Promise.all(rows.map(async (row) => {
      const metadata = (row.metadata as Record<string, unknown> | null) ?? {};
      const service = serviceName(metadata);
      const isTin = row.type === TransactionType.TIN_SERVICE_REQUEST;
      const dispatch = metadata.manual_dispatch as Record<string, unknown> | undefined;
      const failureReview = metadata.manual_failure_review as Record<string, unknown> | undefined;
      const pii = openPII<Record<string, unknown>>(metadata.pii);
      const providerResult = pii?.response && typeof pii.response === 'object' ? pii.response as Record<string, unknown> : {};
      const rawCheck = pii?.check_raw && typeof pii.check_raw === 'object' ? pii.check_raw as Record<string, unknown> : {};
      const rawData = rawCheck.data && typeof rawCheck.data === 'object' ? rawCheck.data as Record<string, unknown> : {};
      const inRecovery = row.provider === 'manual_dispatching';
      const dispatched = row.provider === 'hkverify' || row.provider === 'techhub' || row.provider === 'abjiktech' || row.provider === 'franceverified' || row.provider === 'hubbu' || row.provider === 'verifyplatform';
      const active = row.status === TransactionStatus.PENDING || row.status === TransactionStatus.PROCESSING;
      const legacyFailureReview = failureReview ?? {};
      const recheckableHkIpe = row.kind === 'partner' && row.provider === 'hkverify' && row.status === TransactionStatus.FAILED && service === 'IPE_CLEARANCE' &&
        (legacyFailureReview.resolution === 'automatic_non_refundable_service' || metadata.failure_reason === 'Personalization failed; this service is non-refundable.');
      const canRetryUnknown = active && row.provider === 'manual_dispatching' && dispatch?.status === 'outcome_unknown' && !isTin;
      const checkable = (active && dispatched && row.provider !== 'hubbu' && (service === 'IPE_CLEARANCE' || service === 'NIN_PERSONALIZATION' || service === 'BVN_RETRIEVAL' || service === 'NIN_DELINKING' || service.startsWith('NIN_VALIDATION_'))) || recheckableHkIpe;
      const canRecover = row.kind === 'partner' && row.provider === 'franceverified' && row.status === TransactionStatus.REVERSED && (service.startsWith('NIN_VALIDATION_') || service === 'IPE_CLEARANCE');
      const dispatchError = typeof dispatch?.error === 'string' ? `<small class="recovery">Last dispatch failed: ${escapeHtml(dispatch.error)}</small>` : '';
      const lastUpdate = recheckableHkIpe
        ? '<small class="recovery">The previous failure message was incorrect: this is an IPE request. Recheck HK Verify before taking action.</small>'
        : row.kind === 'partner' && 'requestUpdates' in row && Array.isArray(row.requestUpdates) && row.requestUpdates[0]
        ? `<small>Latest partner update: ${escapeHtml(row.requestUpdates[0].message)}</small>` : '';
      const providerChoices = (await providersFor(service)).map(({ provider, enabled }) => `<option value="${provider}" ${enabled ? '' : 'disabled'}>${providerLabel(provider)}${enabled ? '' : ' (disabled or not configured)'}</option>`).join('');
      const failureMessage = [providerResult.message, providerResult.error, providerResult.reason, rawCheck.message, rawData.message, rawData.error, rawData.reason].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
      const reviewMessage = failureMessage ? `<small class="failure-detail">${escapeHtml(failureMessage)}</small>` : '';
      const reviewActions = failureReview?.status === 'awaiting_admin' ? `<div class="review"><b>Provider status: FAILED · Admin decision required</b><small>${service === 'NIN_PERSONALIZATION' ? 'Personalization is non-refundable. Close this request without refund.' : 'No refund has been issued. Review the result and choose an action.'}</small>${reviewMessage}${service !== 'NIN_PERSONALIZATION' ? `<form method="post" action="/admin/manual-provider-dispatch/review-failure/${row.kind}/${encodeURIComponent(row.id)}" onsubmit="return confirm('Refund this failed request?')"><input type="hidden" name="decision" value="refund"><button class="refund" type="submit">Refund requester</button></form>` : ''}<form method="post" action="/admin/manual-provider-dispatch/review-failure/${row.kind}/${encodeURIComponent(row.id)}" onsubmit="return confirm('Mark failed without refund? This decision may be irreversible.')"><input type="hidden" name="decision" value="no_refund"><button type="submit">Close without refund</button></form></div>` : '';
      const statusTag = row.status === TransactionStatus.SUCCESS ? `<span class="status success">SUCCESS</span>` : recheckableHkIpe ? `<span class="status failed">FAILED · RECHECK</span>` : row.status === TransactionStatus.FAILED ? `<span class="status failed">FAILED</span>` : failureReview?.status === 'awaiting_admin' ? `<span class="status failed">FAILED · REVIEW</span>` : `<span class="status pending">${escapeHtml(row.status)}</span>`;
      const form = isTin
        ? `<strong>TIN is a manual provider service</strong><small>No automated TIN provider endpoint is configured. Review the request details and process it from the partner request queue.</small><a href="/admin/partner-manual-requests">Open partner request queue</a>`
        : dispatched
        ? `<div class="dispatch-status">${statusTag}<small>${escapeHtml(row.provider === 'hkverify' ? 'HK Verify' : row.provider === 'franceverified' ? 'FranceVerified' : row.provider === 'abjiktech' ? 'AbjikTech' : row.provider === 'hubbu' ? 'Hubbu' : row.provider === 'verifyplatform' ? 'VerifyPlatform' : 'Techhub')} · ${escapeHtml(row.status.toLowerCase())}</small></div>${row.providerRef || metadata.ticket_id ? `<small>Ticket: ${escapeHtml(row.providerRef ?? String(metadata.ticket_id))}</small>` : ''}${reviewActions}${row.provider === 'hubbu' && active ? `<small>Hubbu does not document a status endpoint. Check the Hubbu dashboard, then complete this request from the ${row.kind === 'partner' ? '<a href="/admin/partner-manual-requests">partner request queue</a>' : '<a href="/admin/manual-requests">manual requests</a>'} page.</small>` : ''}${lastUpdate}${canRecover ? `<form method="post" action="/admin/manual-provider-dispatch/recover/${encodeURIComponent(row.id)}" onsubmit="return confirm('This will debit ₦${koboToNaira(row.amountKobo).toLocaleString('en-NG')} again and resume polling the existing FranceVerified ticket. Continue?')"><button type="submit">Restore request · debit ₦${koboToNaira(row.amountKobo).toLocaleString('en-NG')}</button></form>` : ''}${checkable ? `<form method="post" action="/admin/manual-provider-dispatch/status/${row.kind}/${encodeURIComponent(row.id)}"><button type="submit">${recheckableHkIpe ? 'Recheck HK Verify status' : 'Check status'}</button></form>${recheckableHkIpe ? '<small>No new request will be submitted and the partner wallet will not be charged again.</small>' : ''}` : ''}${row.kind === 'partner' && active ? `<form method="post" action="/admin/manual-provider-dispatch/update/${encodeURIComponent(row.id)}"><input name="message" required maxlength="1000" placeholder="Progress update for API partner"><button type="submit">Send update</button></form>` : ''}${row.kind === 'partner' && (row.status === TransactionStatus.SUCCESS || row.status === TransactionStatus.FAILED || row.status === TransactionStatus.REVERSED) ? `<form method="post" action="/admin/manual-provider-dispatch/resend-completion/${encodeURIComponent(row.id)}"><button type="submit">${row.status === TransactionStatus.SUCCESS ? 'Resend success update to partner' : 'Resend failure update to partner'}</button></form>` : ''}${row.kind === 'partner' && !active ? `<form method="post" action="/admin/manual-provider-dispatch/update/${encodeURIComponent(row.id)}"><input name="message" required maxlength="1000" placeholder="Completion/update note for API partner"><button type="submit">Send update</button></form>` : ''}`
        : inRecovery
        ? `<strong class="recovery">Provider may have accepted this request. Reconcile it manually before retrying.</strong><small>State: ${escapeHtml(String(dispatch?.status ?? 'unknown'))}</small>${typeof dispatch?.error === 'string' ? `<small>${escapeHtml(dispatch.error)}</small>` : ''}${canRetryUnknown ? `<form method="post" action="/admin/manual-provider-dispatch/retry-unknown/${row.kind}/${encodeURIComponent(row.id)}" onsubmit="return confirm('Only continue after confirming the previous provider did not process this request. Retrying can create a duplicate if it was accepted. Continue?')"><select name="provider" required><option value="">Choose provider</option>${providerChoices}</select><label><input type="checkbox" name="confirm_unknown" value="yes" required> I confirmed the previous provider did not process it.</label><button type="submit">Retry / choose another provider</button></form><small class="recovery">Use only after confirming the old provider did not accept or process it. No second user/partner wallet debit is made.</small>` : ''}`
        : `<form method="post" action="/admin/manual-provider-dispatch/${row.kind}/${encodeURIComponent(row.id)}"><select name="provider" required><option value="">Choose provider</option>${providerChoices}</select><button type="submit">Send request</button></form>${dispatchError}`;
      const ipe = typeof metadata.ipe_type === 'string' ? `<small>IPE type: ${escapeHtml(metadata.ipe_type.replace(/_/g, ' '))}</small>` : '';
      return `<tr><td>${escapeHtml(row.source)}</td><td><strong>${escapeHtml(service.replace(/_/g, ' '))}</strong>${ipe}<small>${escapeHtml(row.reference)}</small></td><td>${escapeHtml(row.owner)}<small>${escapeHtml(row.email)}</small></td><td class="identifier">${escapeHtml(displayIdentifier(pii))}</td><td>${escapeHtml(row.createdAt.toLocaleString())}</td><td>${form}</td></tr>`;
    }))).join('') : '<tr><td colspan="6" class="empty">No eligible ticket-based requests are waiting for provider dispatch.</td></tr>';
    return res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Manual Provider Dispatch</title><style>body{font:14px Arial,sans-serif;background:#f5f6f8;color:#18212f;margin:0;padding:28px}a{color:#0756b8;font-weight:600;text-decoration:none}.top{display:flex;justify-content:space-between;align-items:center;gap:16px}.hint{color:#536273}.flash{background:#e6f4ea;color:#155724;padding:12px;border-radius:8px}.notice{background:#fff8df;border:1px solid #e7d28a;padding:12px;border-radius:8px}.settings{background:#fff;padding:16px;border:1px solid #dbe3ee;border-radius:10px;margin:18px 0}.settings form{display:flex;gap:12px;align-items:end;flex-wrap:wrap;min-width:0}.settings label{display:grid;gap:6px;font-weight:700}.settings select{min-width:180px}table{border-collapse:collapse;width:100%;min-width:1000px;background:#fff;box-shadow:0 1px 4px #0001}th,td{text-align:left;padding:12px;border-bottom:1px solid #e7edf4;vertical-align:top}th{background:#0b2f73;color:#fff}.identifier{font-weight:700;white-space:nowrap;font-family:monospace}small{display:block;color:#5b6878;margin-top:4px}form{display:flex;gap:8px;min-width:240px}select,button{font:inherit;border:1px solid #bdc9d8;border-radius:6px;padding:8px}button{background:#0b2f73;color:white;border:0;font-weight:bold;cursor:pointer}.recovery{color:#9a3412}.empty{text-align:center;padding:30px}.status{display:inline-block;padding:5px 9px;border-radius:16px;font-size:11px;font-weight:700}.status.success{background:#dcfce7;color:#166534}.status.failed{background:#fee2e2;color:#991b1b}.status.pending{background:#fef3c7;color:#92400e}.review{background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:10px;margin:8px 0}.review b,.failure-detail{color:#9a3412}.review form{margin-top:8px}.review .refund{background:#15803d}.bulk-check{display:flex;align-items:center;gap:12px;margin:14px 0}.bulk-check button{background:#0f766e}</style></head><body><div class="top"><div><h1>Manual Provider Dispatch</h1><p class="hint">Choose a supported provider for manual ticket-based requests such as NIN Validation, BVN Retrieval, IPE Clearance, and Personalization. Partner TIN requests are listed here for manual handling.</p></div><a href="/admin">← Admin Dashboard</a></div>${flash ? `<p class="flash">${flash}</p>` : ''}<p class="notice">Dispatch sends a live request to the selected provider. Requests marked for recovery were accepted upstream or have an uncertain outcome; do not submit them again. TIN currently has no automated provider adapter.</p><form class="bulk-check" method="post" action="/admin/manual-provider-dispatch/check-all" onsubmit="return confirm('Check all eligible pending customer and partner requests with providers now?')"><button type="submit">Check all pending provider requests now</button><span class="hint">Runs status checks immediately, without the 20 minute wait.</span></form>${autoDispatchSettings}<div style="overflow-x:auto"><table><thead><tr><th>Source</th><th>Service / reference</th><th>Account</th><th>Identifier</th><th>Submitted</th><th>Provider action / status</th></tr></thead><tbody>${table}</tbody></table></div></body></html>`);
  });

  router.post('/manual-provider-dispatch/auto-settings', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can change automatic provider settings.');
    const ipeProvider = field(req, 'ipeProvider');
    const validationProvider = field(req, 'validationProvider');
    const personalizationProvider = field(req, 'personalizationProvider');
    if ((ipeProvider !== 'none' && !manualAutoDispatchProviderOptions('ipe').some((provider) => provider === ipeProvider)) || (validationProvider !== 'none' && !manualAutoDispatchProviderOptions('validation').some((provider) => provider === validationProvider)) || (personalizationProvider !== 'none' && !manualAutoDispatchProviderOptions('personalization').some((provider) => provider === personalizationProvider))) {
      return res.redirect('/admin/manual-provider-dispatch?flash=Choose+a+valid+automatic+provider.');
    }
    try {
      await updatePricingSettings({ manualIpeAutoProvider: ipeProvider, manualValidationAutoProvider: validationProvider, manualPersonalizationAutoProvider: personalizationProvider });
      await logAdminAction({ adminId: admin.id, action: 'UPDATE_MANUAL_AUTO_DISPATCH_PROVIDERS', targetType: 'PricingSettings', targetId: 'default', metadata: { ipeProvider, validationProvider, personalizationProvider, gracePeriodMinutes: 3 } });
      return res.redirect('/admin/manual-provider-dispatch?flash=Automatic+providers+saved.');
    } catch (error) {
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(error instanceof Error ? error.message : 'Could not save automatic providers.')}`);
    }
  });

  router.post('/manual-provider-dispatch/retry-unknown/:source(customer|partner)/:id', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can retry provider requests.');
    const source = String(req.params.source) as 'customer' | 'partner';
    const id = String(req.params.id);
    const provider = field(req, 'provider') as ManualDispatchProvider;
    if (field(req, 'confirm_unknown') !== 'yes') return res.redirect('/admin/manual-provider-dispatch?flash=Confirm+that+the+previous+provider+did+not+process+the+request.');
    if (!['hkverify', 'techhub', 'abjiktech', 'franceverified', 'hubbu', 'verifyplatform'].includes(provider)) return res.redirect('/admin/manual-provider-dispatch?flash=Choose+a+valid+provider.');
    try {
      const released = await authorizeUnknownManualDispatchRetry(source, id);
      const result = source === 'customer'
        ? await dispatchManualCustomerRequest(id, provider)
        : await dispatchManualPartnerRequest(id, provider);
      await logAdminAction({ adminId: admin.id, action: 'RETRY_UNCONFIRMED_MANUAL_PROVIDER_REQUEST', targetType: source === 'partner' ? 'PartnerTransaction' : 'Transaction', targetId: id, metadata: { service: released.service, previousProvider: released.previousProvider, provider, ...(result.ticketId ? { ticketId: result.ticketId } : {}) } });
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(`${released.service} retried with ${provider}${result.ticketId ? `. Ticket: ${result.ticketId}` : '.'}`)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not retry this provider request.';
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(message)}`);
    }
  });

  router.post('/manual-provider-dispatch/:source(customer|partner)/:id', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can dispatch provider requests.');
    const sourceValue = req.params.source;
    const source = Array.isArray(sourceValue) ? sourceValue[0] : sourceValue;
    const idValue = req.params.id;
    const id = Array.isArray(idValue) ? idValue[0] : idValue;
    const provider = field(req, 'provider') as ManualDispatchProvider;
    if (!['hkverify', 'techhub', 'abjiktech', 'franceverified', 'hubbu', 'verifyplatform'].includes(provider)) return res.redirect('/admin/manual-provider-dispatch?flash=Choose+a+valid+provider.');
    try {
      const result = source === 'customer'
        ? await dispatchManualCustomerRequest(id, provider)
        : source === 'partner'
          ? await dispatchManualPartnerRequest(id, provider)
          : null;
      if (!result) return res.status(400).send('Invalid request source.');
      await logAdminAction({ adminId: admin.id, action: 'DISPATCH_MANUAL_PROVIDER_REQUEST', targetType: source === 'partner' ? 'PartnerTransaction' : 'Transaction', targetId: id, metadata: { service: result.service, provider, ...(result.ticketId ? { ticketId: result.ticketId } : {}) } });
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(result.ticketId ? `${result.service} sent to ${provider}. Ticket: ${result.ticketId}` : `${result.service} completed via ${provider}.`)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not dispatch this request.';
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(message)}`);
    }
  });

  router.post('/manual-provider-dispatch/status/:source/:id', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can check provider status.');
    const source = String(req.params.source); const id = String(req.params.id);
    try {
      if (source === 'partner') {
        const tx = await prisma.partnerTransaction.findUnique({ where: { id } });
        const service = serviceName(tx?.metadata);
        const metadata = (tx?.metadata as Record<string, unknown> | null) ?? {};
        const failureReview = metadata.manual_failure_review as Record<string, unknown> | undefined;
        const recheckableHkIpe = Boolean(tx && tx.status === TransactionStatus.FAILED && tx.provider === 'hkverify' && service === 'IPE_CLEARANCE' &&
          (failureReview?.resolution === 'automatic_non_refundable_service' || metadata.failure_reason === 'Personalization failed; this service is non-refundable.'));
        if (!tx || (tx.status !== TransactionStatus.PENDING && tx.status !== TransactionStatus.PROCESSING && !recheckableHkIpe) || !['hkverify', 'techhub', 'abjiktech', 'franceverified', 'verifyplatform'].includes(tx.provider ?? '') || !['IPE_CLEARANCE', 'NIN_PERSONALIZATION', 'BVN_RETRIEVAL', 'NIN_DELINKING'].includes(service) && !service.startsWith('NIN_VALIDATION_')) throw new Error('Request is not an active or eligible HK Verify IPE request.');
        const result = service === 'IPE_CLEARANCE' ? await partnerVerification.checkIpeClearance(tx.partnerId, tx.providerRef ?? '', true)
          : service === 'NIN_PERSONALIZATION' ? await partnerVerification.checkPersonalization(tx.partnerId, tx.providerRef ?? '')
             : service === 'BVN_RETRIEVAL' ? await partnerVerification.checkBvnRetrieval(tx.partnerId, tx.providerRef ?? '')
               : service === 'NIN_DELINKING' ? await partnerVerification.checkDelinking(tx.partnerId, tx.providerRef ?? '')
               : await partnerVerification.checkNinValidation(tx.partnerId, tx.providerRef ?? '');
        await logAdminAction({ adminId: admin.id, action: 'CHECK_MANUAL_PROVIDER_STATUS', targetType: 'PartnerTransaction', targetId: id, metadata: { provider: tx.provider, status: result.status } });
        const latest = await prisma.partnerTransaction.findUnique({ where: { id }, select: { metadata: true } });
        const review = (latest?.metadata as Record<string, unknown> | null)?.manual_failure_review as Record<string, unknown> | undefined;
        const shownStatus = review?.status === 'awaiting_admin' ? 'failed; admin decision required' : result.status;
        return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(`Request status for ${tx.reference}: ${shownStatus}`)}`);
      }
      if (source === 'customer') {
        const tx = await prisma.transaction.findUnique({ where: { id } });
        const service = serviceName(tx?.metadata);
        if (!tx || (tx.status !== TransactionStatus.PENDING && tx.status !== TransactionStatus.PROCESSING) || !['hkverify', 'techhub', 'abjiktech', 'franceverified', 'verifyplatform'].includes(tx.provider ?? '') || !['IPE_CLEARANCE', 'NIN_PERSONALIZATION', 'BVN_RETRIEVAL', 'NIN_DELINKING'].includes(service) && !service.startsWith('NIN_VALIDATION_')) throw new Error('Request is not an active ticket-based provider request.');
        const result = service === 'IPE_CLEARANCE' ? await checkIpeClearanceStatus({ userId: tx.userId, ticketId: tx.providerRef ?? '', force: true })
          : service === 'NIN_PERSONALIZATION' ? await checkPersonalizationStatus({ userId: tx.userId, ticketId: tx.providerRef ?? '' })
             : service === 'BVN_RETRIEVAL' ? await checkBvnRetrievalStatus({ userId: tx.userId, ticketId: tx.providerRef ?? '' })
               : service === 'NIN_DELINKING' ? await checkDelinkingStatus({ userId: tx.userId, ticketId: tx.providerRef ?? '' })
               : await checkNinValidationStatus({ userId: tx.userId, ticketId: tx.providerRef ?? '' });
        await logAdminAction({ adminId: admin.id, action: 'CHECK_MANUAL_PROVIDER_STATUS', targetType: 'Transaction', targetId: id, metadata: { provider: tx.provider, status: result.status } });
        const latest = await prisma.transaction.findUnique({ where: { id }, select: { metadata: true } });
        const review = (latest?.metadata as Record<string, unknown> | null)?.manual_failure_review as Record<string, unknown> | undefined;
        const shownStatus = review?.status === 'awaiting_admin' ? 'failed; admin decision required' : result.status;
        return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(`Request status for ${tx.reference}: ${shownStatus}`)}`);
      }
      return res.status(400).send('Invalid request source.');
    } catch (error) {
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(error instanceof Error ? error.message : 'Could not check provider status.')}`);
    }
  });

  router.post('/manual-provider-dispatch/review-failure/:source(customer|partner)/:id', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can decide failure refunds.');
    const source = String(req.params.source);
    const id = String(req.params.id);
    const decision = field(req, 'decision');
    if (decision !== 'refund' && decision !== 'no_refund') return res.redirect('/admin/manual-provider-dispatch?flash=Choose+a+valid+failure+decision.');
    try {
      if (source === 'customer') {
        const tx = await prisma.transaction.findUnique({ where: { id } });
        const metadata = (tx?.metadata as Record<string, unknown> | null) ?? {};
        const review = metadata.manual_failure_review as Record<string, unknown> | undefined;
        if (!tx || (tx.status !== TransactionStatus.PENDING && tx.status !== TransactionStatus.PROCESSING) || review?.status !== 'awaiting_admin') throw new Error('This customer request no longer needs a failure decision.');
        if (metadata.service === 'NIN_PERSONALIZATION' && decision === 'refund') throw new Error('Personalization requests cannot be refunded. Close the request without refund.');
        if (decision === 'refund') {
          await refundWallet({ transactionId: tx.id, userId: tx.userId, reason: 'Admin approved a refund after reviewing the provider failure.' });
          const current = await prisma.transaction.findUniqueOrThrow({ where: { id } });
          await prisma.transaction.update({ where: { id }, data: { metadata: { ...(current.metadata as Record<string, unknown>), manual_failure_review: { ...review, status: 'resolved_refund', decided_at: new Date().toISOString(), decided_by: admin.id } } as Prisma.InputJsonValue } });
        } else {
          const decidedAt = new Date().toISOString();
          const claim = await prisma.transaction.updateMany({ where: { id, status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] }, metadata: { path: ['manual_failure_review', 'status'], equals: 'awaiting_admin' } }, data: { status: TransactionStatus.FAILED, metadata: { ...metadata, failure_reason: 'Provider reported failure; admin reviewed with no refund.', manual_failure_review: { ...review, status: 'resolved_no_refund', decided_at: decidedAt, decided_by: admin.id } } as Prisma.InputJsonValue } });
          if (!claim.count) throw new Error('Another admin action already resolved this request.');
          await notifyUser({ userId: tx.userId, type: 'TRANSACTION', title: 'Request failed', body: 'Your request could not be completed. It has been reviewed; no refund was issued for this service.', data: { transactionId: tx.id, reference: tx.reference, status: 'failed' }, dedupeKey: `verification:${tx.id}:failure-no-refund` });
        }
        await logAdminAction({ adminId: admin.id, action: decision === 'refund' ? 'REFUND_MANUAL_PROVIDER_FAILURE' : 'CLOSE_MANUAL_PROVIDER_FAILURE_NO_REFUND', targetType: 'Transaction', targetId: id, metadata: { reference: tx.reference } });
      } else {
        const tx = await prisma.partnerTransaction.findUnique({ where: { id } });
        const metadata = (tx?.metadata as Record<string, unknown> | null) ?? {};
        const review = metadata.manual_failure_review as Record<string, unknown> | undefined;
        if (!tx || (tx.status !== TransactionStatus.PENDING && tx.status !== TransactionStatus.PROCESSING) || review?.status !== 'awaiting_admin') throw new Error('This partner request no longer needs a failure decision.');
        if (metadata.service === 'NIN_PERSONALIZATION' && decision === 'refund') throw new Error('Personalization requests cannot be refunded. Close the request without refund.');
        if (decision === 'refund') {
          await reversePartnerPurchase(tx.id, 'Admin approved a refund after reviewing the provider failure.');
          const current = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id } });
          await prisma.partnerTransaction.update({ where: { id }, data: { metadata: { ...(current.metadata as Record<string, unknown>), manual_failure_review: { ...review, status: 'resolved_refund', decided_at: new Date().toISOString(), decided_by: admin.id } } as Prisma.InputJsonValue } });
        } else {
          const decidedAt = new Date().toISOString();
          const claim = await prisma.partnerTransaction.updateMany({ where: { id, status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] }, metadata: { path: ['manual_failure_review', 'status'], equals: 'awaiting_admin' } }, data: { status: TransactionStatus.FAILED, metadata: { ...metadata, failure_reason: 'Provider reported failure; admin reviewed with no refund.', manual_failure_review: { ...review, status: 'resolved_no_refund', decided_at: decidedAt, decided_by: admin.id } } as Prisma.InputJsonValue } });
          if (!claim.count) throw new Error('Another admin action already resolved this request.');
          const finalTx = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id } });
          await createPartnerRequestUpdate({ transactionId: id, message: 'The request has been reviewed and marked as failed. No refund was issued for this service.' });
          await enqueuePartnerTransactionWebhook(finalTx);
          void deliverDuePartnerWebhooks(1).catch((error) => console.error('[partner-webhooks] failure decision delivery failed', error));
        }
        await logAdminAction({ adminId: admin.id, action: decision === 'refund' ? 'REFUND_MANUAL_PROVIDER_FAILURE' : 'CLOSE_MANUAL_PROVIDER_FAILURE_NO_REFUND', targetType: 'PartnerTransaction', targetId: id, metadata: { reference: tx.reference } });
      }
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(decision === 'refund' ? 'Refund decision applied.' : 'Request closed without refund.')}`);
    } catch (error) {
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(error instanceof Error ? error.message : 'Could not resolve failed request.')}`);
    }
  });

  router.post('/manual-provider-dispatch/update/:id', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can send partner updates.');
    const id = String(req.params.id); const message = field(req, 'message');
    try {
      const tx = await prisma.partnerTransaction.findUnique({ where: { id } });
      if (!tx || !['hkverify', 'techhub', 'abjiktech', 'franceverified', 'hubbu', 'verifyplatform'].includes(tx.provider ?? '')) throw new Error('Only a provider request can receive an update.');
      await createPartnerRequestUpdate({ transactionId: id, message });
      await logAdminAction({ adminId: admin.id, action: 'SEND_MANUAL_PROVIDER_PARTNER_UPDATE', targetType: 'PartnerTransaction', targetId: id, metadata: { provider: tx.provider, message } });
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(`Update sent to partner for ${tx.reference}.`)}`);
    } catch (error) {
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(error instanceof Error ? error.message : 'Could not send partner update.')}`);
    }
  });

  router.post('/manual-provider-dispatch/resend-completion/:id', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can resend partner completion events.');
    const id = String(req.params.id);
    try {
      const tx = await prisma.partnerTransaction.findUnique({ where: { id } });
      const metadata = tx?.metadata as Record<string, unknown> | null;
      const service = serviceName(metadata);
      const dispatchedProvider = tx?.provider ?? ((metadata?.manual_dispatch as Record<string, unknown> | undefined)?.provider as string | undefined);
      if (!tx || (tx.status !== TransactionStatus.SUCCESS && tx.status !== TransactionStatus.FAILED && tx.status !== TransactionStatus.REVERSED) || !manualDispatchProviders(service).includes(dispatchedProvider as ManualDispatchProvider)) throw new Error('Only a completed or failed provider request can resend its result update.');
      const delivery = await resendPartnerTransactionWebhook(tx);
      if (!delivery) throw new Error('The partner has not configured a webhook URL and secret yet.');
      await logAdminAction({ adminId: admin.id, action: 'RESEND_PROVIDER_RESULT_TO_PARTNER', targetType: 'PartnerTransaction', targetId: id, metadata: { provider: tx.provider, status: tx.status, deliveryStatus: delivery?.status ?? null } });
      const message = delivery.status === 'DELIVERED'
        ? `Result update delivered to partner for ${tx.reference}.`
        : `Result update queued for ${tx.reference}. Delivery status: ${delivery.status}.`;
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(message)}`);
    } catch (error) {
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(error instanceof Error ? error.message : 'Could not resend partner completion.')}`);
    }
  });

  router.post('/manual-provider-dispatch/check-all', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can check provider statuses.');
    try {
      const [partners, customers] = await Promise.all([
        reconcilePendingPartnerVerificationTickets(200, true),
        reconcilePendingManualCustomerTickets(200, true)
      ]);
      await logAdminAction({ adminId: admin.id, action: 'FORCE_CHECK_PENDING_PROVIDER_REQUESTS', targetType: 'ProviderRequests', metadata: { requested: true } });
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent('Status check started for all eligible pending provider requests. Refresh shortly to see updates.')}`);
    } catch (error) {
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(error instanceof Error ? error.message : 'Could not check pending provider requests.')}`);
    }
  });

  router.post('/manual-provider-dispatch/recover/:id', async (req: Request, res) => {
    const admin = req.session?.adminUser as AdminSessionUser | undefined;
    if (!admin) return res.redirect('/admin/login');
    if (admin.role === 'SUPPORT') return res.status(403).send('Only Finance and Super Admin can restore a refunded request.');
    const id = String(req.params.id);
    try {
      const result = await recoverRefundedFranceVerification(id);
      if (!result.alreadyRecovered) {
        await logAdminAction({ adminId: admin.id, action: 'RECOVER_REFUNDED_FRANCE_VERIFICATION', targetType: 'PartnerTransaction', targetId: id, metadata: { recoveredTransactionId: result.transaction.id, ticketId: result.transaction.providerRef } });
        await createPartnerRequestUpdate({ transactionId: result.transaction.id, message: `Request restored after an erroneous refund. FranceVerified ticket ${result.transaction.providerRef} is still being checked.` }).catch((error) => console.error('[manual-provider-dispatch] recovered request but could not notify partner', error));
      }
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(`FranceVerified ticket ${result.transaction.providerRef} restored as pending. Partner wallet debited for this request.`)}`);
    } catch (error) {
      return res.redirect(`/admin/manual-provider-dispatch?flash=${encodeURIComponent(error instanceof Error ? error.message : 'Could not restore this request.')}`);
    }
  });
}
