import type { Request, Router } from 'express';
import { logAdminAction } from './audit.js';
import type { AdminSessionUser } from './auth.js';
import { prisma } from '../lib/prisma.js';
import { dataPlanPricingService } from '../services/data-plan-pricing.service.js';
import * as vtpass from '../services/vtpass.service.js';
import { getPricingSettings, updatePricingSettings } from '../services/pricing-settings.service.js';
import { listServicePricesForAdmin, updateServicePrice } from '../services/result-pin.service.js';
import { listVerificationPricesForAdmin } from '../services/verification.service.js';
import { listCacPricesForAdmin } from '../services/cac.service.js';
import { listTinPricesForAdmin } from '../services/tin.service.js';
import { listBvnModificationPricesForAdmin } from '../services/bvn-modification.service.js';
import { listModificationPricesForAdmin } from '../services/nin-modification.service.js';
import { listNewspaperPublicationPriceForAdmin } from '../services/newspaper-publication.service.js';
import { listBirthAttestationPriceForAdmin } from '../services/birth-attestation.service.js';
import { listBvnCrmPriceForAdmin } from '../services/bvn-crm.service.js';
import { listJambPricesForAdmin } from '../services/jamb-pricing.service.js';
import { listBvnLicensePriceForAdmin } from '../services/bvn-license-onboarding.service.js';
import { listSchoolWebsitePricesForAdmin } from '../services/school-website.service.js';

// @adminjs/express stores the logged-in admin as `req.session.adminUser`
// (see buildAuthenticatedRouter's sessionOptions in setup.ts) but doesn't
// itself export a SessionData augmentation for it, so TypeScript doesn't
// know that field exists without this.
declare module 'express-session' {
  interface SessionData {
    adminUser?: AdminSessionUser;
  }
}

// AdminJSExpress's buildAuthenticatedRouter() mounts `express-formidable` as
// router-level middleware (`router.use(formidableMiddleware(...))` inside
// buildAuthenticatedRouter.js) - BEFORE any route registered on this same
// router, including these custom ones. That means the request body has
// already been read off the socket and parsed into `req.fields` (formidable's
// own property, NOT Express's `req.body`) by the time a handler here runs.
// Adding a second body parser (e.g. express.urlencoded()) to try and read
// `req.body` throws "stream is not readable" - the stream was already
// consumed - which is why POST forms here must read `req.fields`, not
// `req.body`, and must NOT chain their own body-parsing middleware.
type FormidableFields = Record<string, string | string[] | undefined>;
function fields(req: Request): FormidableFields {
  return ((req as unknown as { fields?: FormidableFields }).fields ?? {}) as FormidableFields;
}
function field(req: Request, name: string): string {
  const v = fields(req)[name];
  return typeof v === 'string' ? v : '';
}

/**
 * A single page for bulk-repricing everything, instead of an admin hand-
 * editing sellingPriceKobo on ~250+ DataPlanPricing rows one at a time
 * through AdminJS's per-record edit form (the "wahala da bata lokaci" this
 * was built to fix). Deliberately plain server-rendered HTML - not an
 * AdminJS custom React action component - so there's nothing here that
 * depends on AdminJS's frontend bundle: it's a handful of <form> tags on
 * the SAME authenticated session/router AdminJS itself uses (see
 * buildAdminRouter() in setup.ts, which mounts this), reusing
 * req.session.adminUser the exact way @adminjs/express does internally.
 *
 * Six tools on one page:
 *  1. Data plan availability - enable or disable each customer-facing plan source.
 *  2. Provider switch - the default used for airtime and partner API data, plus
 *     Cable/Electricity markup %.
 *  3. Default markup (PricingSettings) - the fallback used for any data
 *     plan with no price override of its own.
 *  4. Bulk reprice Data Plans by formula - set sellingPrice = cost + % + ₦
 *     for every plan in a network (or all networks) in one click. Still
 *     the only practical way to touch all 250+ rows at once; for that many
 *     rows a formula beats hand-typing every price.
 *  5 & 6. Manual exact prices - Data Plans / Services - tick a row (or just
 *     start typing its new price, which ticks it automatically) and set
 *     its exact Naira price, then save. This is what an admin reaches for
 *     when they know precisely what a handful of services or plans should
 *     cost, rather than deriving it from a markup formula.
 */
export function registerBulkPricingRoutes(router: Router) {
  router.get('/bulk-pricing', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');

    try {
      const [settings, networkRows] = await Promise.all([
        getPricingSettings(),
        prisma.dataPlanPricing.findMany({
          distinct: ['network'],
          select: { network: true },
          orderBy: { network: 'asc' }
        })
      ]);
      const networks = networkRows.map((n: { network: string }) => n.network);

      // Manual data-plan editor: a network must be picked to keep the table
      // to a manageable size (250+ rows across all networks at once is
      // unusable to scroll/edit) - defaults to the first network so the
      // section isn't empty on a first visit, but a GET-triggered <select>
      // (see renderPage) lets the admin switch without needing any JS
      // framework, consistent with the rest of this plain-HTML page.
      const selectedNetworkRaw = typeof req.query.dpNetwork === 'string' ? req.query.dpNetwork : '';
      const selectedNetwork = selectedNetworkRaw || networks[0] || '';
      const [manualDataPlans, resultPinPrices, verificationPrices, cacPrices, tinPrices, bvnModPrices, ninModPrices, newspaperPrices, birthPrices, bvnCrmPrices, jambPrices, bvnLicensePrices, schoolWebsitePrices] = await Promise.all([
        selectedNetwork ? dataPlanPricingService.getPricingRows(selectedNetwork) : Promise.resolve([]),
        listServicePricesForAdmin(),
        listVerificationPricesForAdmin(),
        listCacPricesForAdmin(),
        listTinPricesForAdmin(),
        listBvnModificationPricesForAdmin(),
        listModificationPricesForAdmin(),
        listNewspaperPublicationPriceForAdmin(),
        listBirthAttestationPriceForAdmin(),
        listBvnCrmPriceForAdmin(),
        listJambPricesForAdmin(),
        listBvnLicensePriceForAdmin(),
        listSchoolWebsitePricesForAdmin()
      ]);
      // Every ServicePricing-backed service the app sells, so nothing has to be
      // priced through the raw AdminJS record editor. `group` only drives the
      // small badge under each name.
      const manualServices = [
        ...resultPinPrices.map((s) => ({ ...s, group: 'Result Pin' })),
        ...verificationPrices.map((s) => ({ ...s, group: s.service.startsWith('TECHHUB_DATA_') ? 'Techhub Verify' : 'NIN/BVN' })),
        ...cacPrices.map((s) => ({ ...s, group: 'CAC' })),
        ...tinPrices.map((s) => ({ ...s, group: 'TIN' })),
        ...bvnModPrices.map((s) => ({ ...s, group: 'BVN Modification' })),
        ...ninModPrices.map((s) => ({ ...s, group: 'NIN Modification' })),
        ...newspaperPrices.map((s) => ({ ...s, group: 'Newspaper' })),
        ...birthPrices.map((s) => ({ ...s, group: 'Birth Attestation' })),
        ...bvnCrmPrices.map((s) => ({ ...s, group: 'BVN CRM' })),
        ...jambPrices.map((s) => ({ ...s, group: 'JAMB' })),
        ...bvnLicensePrices.map((s) => ({ ...s, group: 'BVN' })),
        ...schoolWebsitePrices.map((s) => ({ ...s, group: 'School Website' }))
      ];

      res.type('html').send(renderPage({
        admin,
        settings,
        networks,
        flash: flashFromQuery(req.query),
        selectedNetwork,
        manualDataPlans,
        manualServices
      }));
    } catch (error) {
      // Never let this fall through to the app-wide JSON error handler
      // (src/middleware/error.js) - that handler always responds with
      // `res.json(...)`, and this route is loaded as a normal full-page
      // browser navigation, not fetch/XHR. A raw JSON body rendered as a
      // full page looks, to an admin, exactly like "the page came up
      // blank" - confusing and with no way back to the form they were on.
      console.error('[bulk-pricing] failed to load page:', error);
      res.status(500).type('html').send(
        `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px;max-width:560px;margin:0 auto">` +
        `<h2>Bulk Pricing couldn't load</h2>` +
        `<p>Something went wrong reading pricing data. Nothing was changed. Check the server logs for details, or try again.</p>` +
        `<p><a href="/admin/bulk-pricing">&larr; Try again</a> &nbsp; <a href="/admin/resources/DataPlanPricing">Back to admin panel</a></p>` +
        `</body></html>`
      );
    }
  });

  router.post('/bulk-pricing/default-markup', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');

    const percent = parseNonNegativeNumber(field(req, 'dataPlanMarkupPercent'));
    const naira = parseNonNegativeNumber(field(req, 'dataPlanMarkupNaira'));
    if (percent === null || naira === null) {
      return res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Markup % and ₦ must both be valid numbers ≥ 0.'));
    }

    try {
      await updatePricingSettings({ dataPlanMarkupPercent: percent, dataPlanMarkupNaira: naira });
      await logAdminAction({
        adminId: admin.id,
        action: 'UPDATE_DEFAULT_MARKUP',
        targetType: 'PricingSettings',
        targetId: 'default',
        metadata: { dataPlanMarkupPercent: percent, dataPlanMarkupNaira: naira }
      });
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('success', `Default markup updated: ${percent}% + ₦${naira}.`));
    } catch (error) {
      console.error('[bulk-pricing] default-markup update failed:', error);
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Something went wrong updating the default markup. Check the server logs.'));
    }
  });

  router.post('/bulk-pricing/provider-switch', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');

    const dataAirtimeProviderRaw = field(req, 'dataAirtimeProvider');
    const cableMarkupPercent = parseNonNegativeNumber(field(req, 'cableMarkupPercent'));
    const electricityMarkupPercent = parseNonNegativeNumber(field(req, 'electricityMarkupPercent'));

    const dataAirtimeProvider = dataAirtimeProviderRaw === 'bilalsadasub' || dataAirtimeProviderRaw === 'vtpass' ? dataAirtimeProviderRaw : 'alrahuz';

    if (dataAirtimeProvider === 'vtpass' && !vtpass.isConfigured()) {
      return res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Configure VTPASS_API_KEY, VTPASS_PUBLIC_KEY and VTPASS_SECRET_KEY before selecting VTpass.'));
    }

    if (cableMarkupPercent === null || electricityMarkupPercent === null) {
      return res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Cable and electricity markup % must both be valid numbers ≥ 0.'));
    }

    try {
      await updatePricingSettings({ dataAirtimeProvider, cableMarkupPercent, electricityMarkupPercent });
      await logAdminAction({
        adminId: admin.id,
        action: 'UPDATE_PROVIDER_SWITCH',
        targetType: 'PricingSettings',
        targetId: 'default',
        metadata: { dataAirtimeProvider, resultPinSource: 'inventory', cableMarkupPercent, electricityMarkupPercent }
      });
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('success', `Providers updated - Data/Airtime: ${dataAirtimeProvider}. Result PINs are fulfilled from your local stock.`));
    } catch (error) {
      console.error('[bulk-pricing] provider-switch update failed:', error);
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Something went wrong updating the provider switch. Check the server logs.'));
    }
  });

  router.post('/bulk-pricing/data-provider-availability', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');
    const flexyDataEnabled = field(req, 'flexyDataEnabled') === 'on';
    const promoDataEnabled = field(req, 'promoDataEnabled') === 'on';
    const speedyDataEnabled = field(req, 'speedyDataEnabled') === 'on';
    if (speedyDataEnabled && !vtpass.isConfigured()) {
      return res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Configure VTpass credentials before making Speedy Data Plan available.'));
    }
    try {
      await updatePricingSettings({ flexyDataEnabled, promoDataEnabled, speedyDataEnabled });
      await logAdminAction({
        adminId: admin.id,
        action: 'UPDATE_DATA_PROVIDER_AVAILABILITY',
        targetType: 'PricingSettings',
        targetId: 'default',
        metadata: { flexyDataEnabled, promoDataEnabled, speedyDataEnabled }
      });
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('success', 'Data plan availability updated.'));
    } catch (error) {
      console.error('[bulk-pricing] provider availability update failed:', error);
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Could not update data provider availability. Check server logs.'));
    }
  });

  router.post('/bulk-pricing/data-plans', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');

    const percent = parseNonNegativeNumber(field(req, 'markupPercent'));
    const naira = parseNonNegativeNumber(field(req, 'markupNaira'));
    const networkRaw = field(req, 'network').trim();
    const network = networkRaw ? networkRaw : undefined;
    const providerRaw = field(req, 'dataPlanProvider');
    const provider = providerRaw === 'bilalsadasub' ? 'bilalsadasub' : providerRaw === 'vtpass' ? 'vtpass' : providerRaw === 'alrahuz' ? 'alrahuz' : undefined;
    if (percent === null || naira === null) {
      return res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Markup % and ₦ must both be valid numbers ≥ 0.'));
    }

    try {
      const result = await dataPlanPricingService.applyMarkup({ network, provider, markupNaira: naira, markupPercent: percent });
      await logAdminAction({
        adminId: admin.id,
        action: 'BULK_REPRICE_DATA_PLANS',
        targetType: 'DataPlanPricing',
        metadata: { network: network ?? 'ALL', provider: provider ?? 'ALL', markupPercent: percent, markupNaira: naira, updated: result.updated }
      });

      const scope = network ? `${network} plans` : 'ALL networks';
      const providerScope = provider ? ` (${provider} only)` : '';
      const skippedNote = result.skipped > 0 ? ` (${result.skipped} skipped - non-positive computed price, check their provider cost)` : '';
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('success', `Repriced ${result.updated} data plan(s) (${scope}${providerScope}) at cost + ${percent}% + ₦${naira}.${skippedNote}`));
    } catch (error) {
      console.error('[bulk-pricing] data-plans bulk markup failed:', error);
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Something went wrong repricing data plans. Some rows may already be updated - check the server logs.'));
    }
  });

  router.post('/bulk-pricing/data-plans-manual', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');
    const network = field(req, 'network');

    try {
      const selections = extractManualSelections(fields(req));
      if (selections.length === 0) {
        return res.redirect(
          `/admin/bulk-pricing?dpNetwork=${encodeURIComponent(network)}&flash=` +
            encodeFlash('error', 'No rows were selected - tick the checkbox next to each plan you want to reprice.')
        );
      }

      let updated = 0;
      const skipped: string[] = [];
      // Sequential, same reason as every other bulk loop in this file:
      // DATABASE_URL's connection_limit=1 (see applyMarkup() above).
      for (const { id, priceNaira } of selections) {
        try {
          await dataPlanPricingService.updatePricing(id, { sellingPrice: priceNaira });
          updated += 1;
        } catch (rowError) {
          // A single blank/zero/invalid price must not abort the rest of
          // an admin's batch - this is exactly the class of bug that used
          // to reach the app-wide JSON error handler and look like a blank
          // page (see the GET handler's comment above and
          // updatePricing()/nairaToKobo() in data-plan-pricing.service.ts,
          // which throws a plain Error on amount <= 0).
          console.warn(`[bulk-pricing] manual data-plan update skipped for ${id}:`, rowError);
          skipped.push(id);
        }
      }

      await logAdminAction({
        adminId: admin.id,
        action: 'BULK_MANUAL_REPRICE_DATA_PLANS',
        targetType: 'DataPlanPricing',
        metadata: { network, updated, skipped: skipped.length, selectedCount: selections.length }
      });

      const skippedNote =
        skipped.length > 0 ? ` Skipped (blank/zero/invalid price): ${skipped.slice(0, 8).join(', ')}${skipped.length > 8 ? `, +${skipped.length - 8} more` : ''}.` : '';
      res.redirect(
        `/admin/bulk-pricing?dpNetwork=${encodeURIComponent(network)}&flash=` +
          encodeFlash('success', `Updated ${updated} data plan price(s).${skippedNote}`)
      );
    } catch (error) {
      console.error('[bulk-pricing] manual data-plan save failed:', error);
      res.redirect(
        `/admin/bulk-pricing?dpNetwork=${encodeURIComponent(network)}&flash=` +
          encodeFlash('error', 'Something went wrong saving prices. Check the server logs.')
      );
    }
  });

  router.post('/bulk-pricing/services-manual', async (req, res) => {
    const admin = requireFinanceOrSuper(req);
    if (!admin) return res.redirect('/admin/login');

    try {
      const selections = extractManualSelections(fields(req));
      const sharedPrice = parsePositiveNumber(field(req, 'sharedPrice'));
      if (selections.length === 0) {
        return res.redirect(
          '/admin/bulk-pricing?flash=' +
            encodeFlash('error', 'No rows were selected - tick the checkbox next to each service you want to reprice.')
        );
      }

      let updated = 0;
      const skipped: string[] = [];
      for (const { id, priceNaira } of selections) {
        try {
          const effectivePrice = sharedPrice ?? priceNaira;
          if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) throw new Error('price must be > 0');
          await updateServicePrice(id, { sellingPrice: effectivePrice });
          updated += 1;
        } catch (rowError) {
          console.warn(`[bulk-pricing] manual service update skipped for ${id}:`, rowError);
          skipped.push(id);
        }
      }

      await logAdminAction({
        adminId: admin.id,
        action: 'BULK_MANUAL_REPRICE_SERVICES',
        targetType: 'ServicePricing',
        metadata: { updated, skipped: skipped.length, selectedCount: selections.length }
      });

      const skippedNote =
        skipped.length > 0 ? ` Skipped (blank/zero/invalid price): ${skipped.slice(0, 8).join(', ')}${skipped.length > 8 ? `, +${skipped.length - 8} more` : ''}.` : '';
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('success', `Updated ${updated} service price(s).${skippedNote}`));
    } catch (error) {
      console.error('[bulk-pricing] manual service save failed:', error);
      res.redirect('/admin/bulk-pricing?flash=' + encodeFlash('error', 'Something went wrong saving prices. Check the server logs.'));
    }
  });
}

function requireFinanceOrSuper(req: Request): AdminSessionUser | null {
  const admin = req.session?.adminUser;
  if (!admin || admin.role === 'SUPPORT') return null;
  return admin;
}

function parseNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function parsePositiveNumber(value: unknown): number | null {
  const number = parseNonNegativeNumber(value);
  return number !== null && number > 0 ? number : null;
}

/**
 * The manual price-editor tables render one checkbox `selected_<id>` and
 * one number input `price_<id>` per row (see renderManualRow() below),
 * rather than a same-named `selected[]` array - express-formidable's
 * handling of repeated field names isn't something this file controls or
 * has verified (see the top-of-file comment on req.fields vs req.body), so
 * per-row unique keys avoid the question entirely. Only rows whose
 * checkbox is present are returned; an edited-but-unchecked price is
 * deliberately ignored, matching "select what you want, then set its
 * price" rather than "every visible price field is live".
 */
function extractManualSelections(f: FormidableFields): { id: string; priceNaira: number }[] {
  const out: { id: string; priceNaira: number }[] = [];
  for (const key of Object.keys(f)) {
    if (!key.startsWith('selected_')) continue;
    const id = key.slice('selected_'.length);
    const priceRaw = f[`price_${id}`];
    const priceNaira = Number(typeof priceRaw === 'string' ? priceRaw : Array.isArray(priceRaw) ? priceRaw[0] : NaN);
    out.push({ id, priceNaira });
  }
  return out;
}

function encodeFlash(type: 'success' | 'error', message: string): string {
  return encodeURIComponent(`${type}:${message}`);
}

function flashFromQuery(query: Record<string, unknown>): { type: 'success' | 'error'; message: string } | null {
  const raw = query.flash;
  if (typeof raw !== 'string') return null;
  const [type, ...rest] = raw.split(':');
  if (type !== 'success' && type !== 'error') return null;
  return { type, message: rest.join(':') };
}

type ManualDataPlanRow = {
  id: string;
  name: string;
  network: string;
  provider_cost: number;
  selling_price: number;
  is_active: boolean;
};

type ManualServiceRow = {
  service: string;
  label: string;
  group: string;
  provider_cost: number;
  selling_price: number | null;
  is_active: boolean;
};

function renderPage(params: {
  admin: AdminSessionUser;
  settings: {
    dataPlanMarkupPercent: number;
    dataPlanMarkupNaira: number;
    dataAirtimeProvider: string;
    flexyDataEnabled: boolean;
    promoDataEnabled: boolean;
    speedyDataEnabled: boolean;
    cableMarkupPercent: number;
    electricityMarkupPercent: number;
  };
  networks: string[];
  flash: { type: 'success' | 'error'; message: string } | null;
  selectedNetwork: string;
  manualDataPlans: ManualDataPlanRow[];
  manualServices: ManualServiceRow[];
}) {
  const { admin, settings, networks, flash, selectedNetwork, manualDataPlans, manualServices } = params;
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const networkOptions = networks.map((n) => `<option value="${escape(n)}">${escape(n)}</option>`).join('');
  const dpNetworkOptions = networks
    .map((n) => `<option value="${escape(n)}" ${n === selectedNetwork ? 'selected' : ''}>${escape(n)}</option>`)
    .join('');

  const flashHtml = flash
    ? `<div class="flash ${flash.type}">${escape(flash.message)}</div>`
    : '';

  const manualDataPlanRows = manualDataPlans
    .map(
      (p) => `<tr>
        <td><input type="checkbox" name="selected_${escape(p.id)}"></td>
        <td><b>${escape(p.name)}</b><div class="muted">${escape(p.network)} &middot; cost NGN ${p.provider_cost.toFixed(2)}${p.is_active ? '' : ' &middot; <span style="color:#B3261E">inactive</span>'}</div></td>
        <td><input type="number" step="0.01" min="0" name="price_${escape(p.id)}" value="${p.selling_price.toFixed(2)}" oninput="this.closest('tr').querySelector('input[type=checkbox]').checked = true"></td>
      </tr>`
    )
    .join('');

  const manualServiceRows = manualServices
    .map(
      (s) => `<tr>
        <td><input type="checkbox" name="selected_${escape(s.service)}"></td>
        <td><b>${escape(s.label)}</b><div class="muted">${escape(s.group)} &middot; cost NGN ${s.provider_cost.toFixed(2)}${s.is_active ? '' : ' &middot; <span style="color:#B3261E">inactive</span>'}</div></td>
        <td><input type="number" step="0.01" min="0" name="price_${escape(s.service)}" value="${s.selling_price?.toFixed(2) ?? ''}" placeholder="${s.selling_price === null ? 'Set price' : ''}" oninput="this.closest('tr').querySelector('input[type=checkbox]').checked = true"></td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bulk Pricing — K-Tech Solutions Admin</title>
<style>
  :root { --gold: #D4AF37; --gold-dark: #9C7A17; --bg: #FAF7EF; --card: #FFFFFF; --text: #1A1508; --muted: #6B6248; --border: #E9E1C8; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--bg); color: var(--text); padding: 24px; }
  .wrap { max-width: 720px; margin: 0 auto; }
  header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 24px; }
  header h1 { font-size: 20px; margin: 0; }
  header a { color: var(--gold-dark); text-decoration: none; font-size: 14px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 20px 24px; margin-bottom: 20px; }
  .card h2 { font-size: 16px; margin: 0 0 4px; }
  .card p.hint { color: var(--muted); font-size: 13px; margin: 0 0 16px; }
  label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; margin-top: 12px; }
  label.availability { display: flex; align-items: center; gap: 10px; margin: 12px 0; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: #FFFDF5; }
  label.availability input { width: 18px; height: 18px; accent-color: var(--gold-dark); }
  input[type=number], select { width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; font-size: 14px; background: #FFFDF5; }
  .row { display: flex; gap: 12px; }
  .row > div { flex: 1; }
  button { margin-top: 18px; background: var(--gold); color: #1A1508; border: none; padding: 11px 20px; border-radius: 8px; font-weight: 700; font-size: 14px; cursor: pointer; }
  button:hover { background: var(--gold-dark); color: #fff; }
  .flash { padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; font-size: 14px; }
  .flash.success { background: #EAF7EE; color: #1E7B34; border: 1px solid #BFE6C8; }
  .flash.error { background: #FDECEC; color: #B3261E; border: 1px solid #F3C6C4; }
  .current { font-size: 13px; color: var(--muted); margin-top: 4px; }
  .manual-table-wrap { max-height: 420px; overflow-y: auto; border: 1px solid var(--border); border-radius: 8px; }
  table.manual { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.manual th { position: sticky; top: 0; background: var(--card); text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); font-size: 12px; color: var(--muted); }
  table.manual td { padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: middle; }
  table.manual td:first-child { width: 34px; text-align: center; }
  table.manual input[type=checkbox] { width: 16px; height: 16px; }
  table.manual input[type=number] { width: 110px; padding: 6px 8px; }
  .select-all-row { display: flex; align-items: center; gap: 8px; margin: 10px 0; font-size: 13px; }
  .select-all-row input { width: 16px; height: 16px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Bulk Pricing</h1>
    <a href="/admin/resources/DataPlanPricing">&larr; Back to admin panel</a>
  </header>

  ${flashHtml}

  <div class="card">
    <h2>1. Customer data plan availability</h2>
    <p class="hint">Choose which plan sources customers can open. Disabled sources remain visible as “Not Available” on Buy Data and cannot be purchased through the API.</p>
    <form method="POST" action="/admin/bulk-pricing/data-provider-availability">
      <label class="availability"><input type="checkbox" name="flexyDataEnabled" ${settings.flexyDataEnabled ? 'checked' : ''}> Flexy Data Plan</label>
      <label class="availability"><input type="checkbox" name="promoDataEnabled" ${settings.promoDataEnabled ? 'checked' : ''}> Promo Data Plan</label>
      <label class="availability"><input type="checkbox" name="speedyDataEnabled" ${settings.speedyDataEnabled && vtpass.isConfigured() ? 'checked' : ''}> Speedy Data Plan</label>
      <button type="submit">Save data plan availability</button>
    </form>
  </div>

  <div class="card">
    <h2>2. Airtime and partner API default provider</h2>
    <p class="hint">This setting chooses the default for airtime and partner API data purchases. Customer Buy Data choices use the separate availability switches above. VTpass credentials and sandbox/live base URL are configured in the server environment; Cable TV and Electricity use BilalSadaSub.</p>
    <form method="POST" action="/admin/bulk-pricing/provider-switch">
      <label>Default provider</label>
      <select name="dataAirtimeProvider">
        <option value="alrahuz" ${settings.dataAirtimeProvider === 'alrahuz' ? 'selected' : ''}>Alrahuz</option>
        <option value="bilalsadasub" ${settings.dataAirtimeProvider === 'bilalsadasub' ? 'selected' : ''}>BilalSadaSub</option>
        <option value="vtpass" ${settings.dataAirtimeProvider === 'vtpass' ? 'selected' : ''}>VTpass</option>
      </select>
      <div class="row">
        <div>
          <label>Cable TV markup %</label>
          <input type="number" name="cableMarkupPercent" step="0.01" min="0" value="${settings.cableMarkupPercent}" required>
        </div>
        <div>
          <label>Electricity markup %</label>
          <input type="number" name="electricityMarkupPercent" step="0.01" min="0" value="${settings.electricityMarkupPercent}" required>
        </div>
      </div>
      <button type="submit">Save provider switch</button>
    </form>
  </div>

  <div class="card">
    <h2>3. Default markup</h2>
    <p class="hint">Applied automatically to any data plan that has no price set of its own. Takes effect immediately — no redeploy needed.</p>
    <p class="current">Current: ${settings.dataPlanMarkupPercent}% + ₦${settings.dataPlanMarkupNaira}</p>
    <form method="POST" action="/admin/bulk-pricing/default-markup">
      <div class="row">
        <div>
          <label>Markup %</label>
          <input type="number" name="dataPlanMarkupPercent" step="0.01" min="0" value="${settings.dataPlanMarkupPercent}" required>
        </div>
        <div>
          <label>Markup ₦ (flat)</label>
          <input type="number" name="dataPlanMarkupNaira" step="0.01" min="0" value="${settings.dataPlanMarkupNaira}" required>
        </div>
      </div>
      <button type="submit">Save default markup</button>
    </form>
  </div>

  <div class="card">
    <h2>4. Bulk reprice data plans</h2>
    <p class="hint">Sets selling price = provider cost + % + ₦ for every plan in the chosen network (or all networks). Overwrites any price already set on those plans.</p>
    <form method="POST" action="/admin/bulk-pricing/data-plans" onsubmit="return confirm('This overwrites the selling price on every matching data plan. Continue?');">
      <label>Network</label>
      <select name="network">
        <option value="">All networks</option>
        ${networkOptions}
      </select>
      <label>Provider</label>
      <select name="dataPlanProvider">
        <option value="">All providers</option>
        <option value="alrahuz">Alrahuz only</option>
        <option value="bilalsadasub">BilalSadaSub only</option>
        <option value="vtpass">VTpass only</option>
      </select>
      <div class="row">
        <div>
          <label>Markup %</label>
          <input type="number" name="markupPercent" step="0.01" min="0" value="0" required>
        </div>
        <div>
          <label>Markup ₦ (flat)</label>
          <input type="number" name="markupNaira" step="0.01" min="0" value="0" required>
        </div>
      </div>
      <button type="submit">Apply to data plans</button>
    </form>
  </div>

  <div class="card">
    <h2>4. Manual prices — Data Plans</h2>
    <p class="hint">Type the exact new price for whichever plans you want to change - typing into a price field automatically ticks that row for saving. Rows you never touch (checkbox stays unticked) are left exactly as they are.</p>
    <form method="GET" action="/admin/bulk-pricing">
      <label>Network</label>
      <select name="dpNetwork" onchange="this.form.submit()">
        ${dpNetworkOptions}
      </select>
      <noscript><button type="submit">Show network</button></noscript>
    </form>
    <form method="POST" action="/admin/bulk-pricing/data-plans-manual" onsubmit="return confirmManualSave(this, 'data plan')">
      <input type="hidden" name="network" value="${escape(selectedNetwork)}">
      <div class="select-all-row">
        <input type="checkbox" onclick="toggleAll(this, 'dp-manual-table')">
        <span>Select all shown</span>
      </div>
      <div class="manual-table-wrap">
        <table class="manual" id="dp-manual-table">
          <thead><tr><th></th><th>Plan</th><th>New price (₦)</th></tr></thead>
          <tbody>${manualDataPlanRows || `<tr><td colspan="3" style="padding:16px;text-align:center;color:var(--muted)">No data plans found for this network yet.</td></tr>`}</tbody>
        </table>
      </div>
      <button type="submit">Save selected prices</button>
    </form>
  </div>

  <div class="card">
    <h2>5. Manual prices — Services</h2>
    <p class="hint">Select any mix of NIN/BVN, Techhub identity, tax, CAC, vehicle, bank, JAMB, manual services and result pins. Enter one shared price to apply it to every selected service, or leave it blank to use each row's individual price.</p>
    <form method="POST" action="/admin/bulk-pricing/services-manual" onsubmit="return confirmManualSave(this, 'service')">
      <label>One price for all selected services (₦, optional)</label>
      <input type="number" name="sharedPrice" step="0.01" min="0.01" placeholder="e.g. 1500">
      <div class="select-all-row">
        <input type="checkbox" onclick="toggleAll(this, 'svc-manual-table')">
        <span>Select all shown</span>
      </div>
      <div class="manual-table-wrap">
        <table class="manual" id="svc-manual-table">
          <thead><tr><th></th><th>Service</th><th>New price (₦)</th></tr></thead>
          <tbody>${manualServiceRows || `<tr><td colspan="3" style="padding:16px;text-align:center;color:var(--muted)">No services found.</td></tr>`}</tbody>
        </table>
      </div>
      <button type="submit">Save selected prices</button>
    </form>
  </div>

  <script>
    function toggleAll(source, tableId) {
      document.querySelectorAll('#' + tableId + ' input[type=checkbox]').forEach(function (cb) { cb.checked = source.checked; });
    }
    function confirmManualSave(form, label) {
      var checked = form.querySelectorAll('input[type=checkbox]:checked').length;
      if (checked === 0) {
        alert('Tick at least one ' + label + ' to save - nothing is selected yet.');
        return false;
      }
      return confirm('Save the new price for ' + checked + ' selected ' + label + '(s)? Unticked rows are left untouched.');
    }
  </script>

  <p class="current">Signed in as ${escape(admin.fullName)} (${escape(admin.role)})</p>
</div>
</body>
</html>`;
}
