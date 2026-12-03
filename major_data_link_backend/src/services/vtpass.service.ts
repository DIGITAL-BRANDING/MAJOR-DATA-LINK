import { env } from '../config/env.js';
import { ApiError } from '../middleware/error.js';
import { dataPlanPricingService } from './data-plan-pricing.service.js';
import type { DataPlan } from './data-plans.data.js';
import type { NormalizedProviderResponse } from './provider-types.js';

const PROVIDER = 'vtpass';
const NETWORKS: Record<string, { airtime: string; data: string; networkId: number }> = {
  MTN: { airtime: 'mtn', data: 'mtn-data', networkId: 1 },
  AIRTEL: { airtime: 'airtel', data: 'airtel-data', networkId: 2 },
  GLO: { airtime: 'glo', data: 'glo-data', networkId: 3 },
  '9MOBILE': { airtime: 'etisalat', data: 'etisalat-data', networkId: 4 }
};

type VtpassBody = {
  code?: string;
  response_description?: string;
  requestId?: string;
  content?: { transactions?: { status?: string; transactionId?: string; total_amount?: number | string } };
  [key: string]: unknown;
};
type Variation = { variation_code?: string; name?: string; variation_amount?: string | number; fixedPrice?: string };

function formatValidity(value?: string) {
  if (!value) return 'Validity varies';
  const duration = value.trim().match(/^(\d+)\s*(hours?|hrs?|days?|weeks?|months?)$/i);
  if (duration) {
    const count = Number(duration[1]);
    const unit = duration[2].toLowerCase().startsWith('h') ? 'hour'
      : duration[2].toLowerCase().startsWith('d') ? 'day'
        : duration[2].toLowerCase().startsWith('w') ? 'week' : 'month';
    return `${count} ${unit}${count === 1 ? '' : 's'}`;
  }
  const normalized = value.trim().toLowerCase();
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function vtpassDisplayCategory(name: string, validity?: string) {
  const details = `${name} ${validity ?? ''}`.toLowerCase();
  if (/\b(broadband\s*router|router)\b/.test(details)) return 'Broadband router';
  if (/\bdaily\b/.test(details)) return 'Daily';
  if (/\bweekly\b/.test(details)) return 'Weekly';
  if (/\bmonthly\b/.test(details)) return 'Monthly';

  const duration = validity?.trim().match(/^(\d+)\s*(hours?|days?|weeks?|months?)$/i);
  if (duration) {
    const count = Number(duration[1]);
    const unit = duration[2].toLowerCase().startsWith('h') ? 'hour'
      : duration[2].toLowerCase().startsWith('d') ? 'day'
        : duration[2].toLowerCase().startsWith('w') ? 'week' : 'month';
    if (unit === 'month') return count === 1 ? 'Monthly' : `${count} months`;
    if (unit === 'week') return count === 1 ? 'Weekly' : `${count} weeks`;
    if (unit === 'day') {
      if (count === 7) return 'Weekly';
      if (count === 30 || count === 31) return 'Monthly';
      return `${count} ${count === 1 ? 'day' : 'days'}`;
    }
    if (unit === 'hour' && count >= 24) return '1 day';
    return `${count} ${count === 1 ? 'hour' : 'hours'}`;
  }
  if (/\b(promo|awoof|special offer)\b/.test(details)) return 'Promo';
  if (/\bsme\b/.test(details)) return 'SME';
  if (/\bcorporate(?:\s+gifting)?\b/.test(details)) return 'Corporate gifting';
  return 'Data';
}
const variationCache = new Map<string, { expiresAt: number; plans: DataPlan[] }>();
const VARIATION_CACHE_MS = 15 * 60_000;
const VTPASS_CATEGORY_ORDER = ['DAILY', 'WEEKLY', 'MONTHLY', 'BROADBAND ROUTER', '3 MONTHS', '1 DAY', '2 DAYS'];

export function isConfigured() {
  return Boolean(env.VTPASS_API_KEY && env.VTPASS_PUBLIC_KEY && env.VTPASS_SECRET_KEY);
}
export function assertConfigured() {
  if (!isConfigured()) throw new ApiError(503, 'VTpass is not configured. Add VTpass API, public and secret keys.', 'VTPASS_NOT_CONFIGURED');
}

function serviceId(network: string, type: 'airtime' | 'data') {
  const entry = NETWORKS[network.trim().toUpperCase()];
  if (!entry) throw new ApiError(422, `Unsupported network: ${network}`, 'UNSUPPORTED_NETWORK');
  return entry[type];
}

function getHeaders() {
  assertConfigured();
  return { Accept: 'application/json', 'Content-Type': 'application/json', 'api-key': env.VTPASS_API_KEY!, 'public-key': env.VTPASS_PUBLIC_KEY! };
}
function postHeaders() {
  assertConfigured();
  return { Accept: 'application/json', 'Content-Type': 'application/json', 'api-key': env.VTPASS_API_KEY!, 'secret-key': env.VTPASS_SECRET_KEY! };
}
function baseUrl() { return env.VTPASS_BASE_URL.replace(/\/$/, ''); }

async function fetchJson(url: string, init: RequestInit): Promise<{ response: Response; body: VtpassBody }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(env.VTPASS_TIMEOUT_MS) });
  return { response, body: (await response.json().catch(() => ({}))) as VtpassBody };
}

// VTpass requires Lagos date/time in the first 12 chars, then a unique
// alphanumeric suffix. Internal transaction references are unique and make
// this deterministic across retries.
function requestId(reference: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const stamp = `${value('year')}${value('month')}${value('day')}${value('hour')}${value('minute')}`;
  const suffix = reference.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(-24).padStart(8, '0');
  return `${stamp}${suffix}`;
}

function normalize(body: VtpassBody, request: string, httpOk: boolean): NormalizedProviderResponse {
  const code = String(body.code ?? '').trim();
  const state = String(body.content?.transactions?.status ?? '').toLowerCase();
  const message = String(body.response_description ?? (body as Record<string, unknown>).response ?? 'VTpass response received');
  const providerRef = String(body.requestId ?? request);
  if (code === '000' && state === 'delivered') {
    const amount = Number(body.content?.transactions?.total_amount);
    return { status: true, providerRef, message: 'Transaction delivered successfully', ...(Number.isFinite(amount) && amount > 0 ? { costKobo: BigInt(Math.round(amount * 100)) } : {}), raw: body };
  }
  const definitiveFailureCodes = new Set(['091', '016', '040', '010', '011', '012', '013', '014', '015', '017', '018', '019', '021', '022', '023', '024', '025', '026', '027', '028', '030', '031', '032', '034', '035', '085', '087']);
  if (definitiveFailureCodes.has(code)) return { status: false, providerRef, message, raw: body };
  // 000 initiated/pending, 099, timeouts, and undocumented states are all
  // ambiguous: keep the debit and requery; never risk double-vending/refund.
  if (!httpOk || ['000', '001', '099', '044', '089', ''].includes(code) || ['initiated', 'pending'].includes(state) || !definitiveFailureCodes.has(code)) {
    return { status: false, pending: true, providerRef, message, raw: body };
  }
  // Documented validation, credentials, and low-wallet failures are a firm
  // rejection. They did not accept a transaction for fulfilment.
  return { status: false, providerRef, message, raw: body };
}

export async function getDataPlans(network: string, category?: string) {
  const id = serviceId(network, 'data');
  const cacheKey = network.trim().toUpperCase();
  const cached = variationCache.get(cacheKey);
  let raw = cached && cached.expiresAt > Date.now() ? cached.plans : undefined;
  if (!raw) {
    const { response, body } = await fetchJson(`${baseUrl()}/service-variations?serviceID=${encodeURIComponent(id)}`, { method: 'GET', headers: getHeaders() });
    const content = body.content as { variations?: Variation[] } | undefined;
    if (!response.ok || !Array.isArray(content?.variations)) {
      console.error('[vtpass] variation list failed', { service: id, http: response.status, code: body.code });
      throw new ApiError(502, 'Could not load VTpass data plans. Please try again.', 'VTPASS_PLANS_UNAVAILABLE');
    }
    raw = content.variations.flatMap((item) => {
    const planId = String(item.variation_code ?? '').trim();
    const amount = Number(item.variation_amount);
    if (!planId || !Number.isFinite(amount) || amount <= 0) return [];
    const baseName = String(item.name ?? planId).trim();
    const validityMatch = baseName.match(/\b(?:\d+\s*(?:hours?|hrs?|days?|weeks?|months?)|daily|weekly|monthly)\b/i);
    const categoryName = vtpassDisplayCategory(baseName, validityMatch?.[0]);
    const cleanName = baseName
      .replace(validityMatch?.[0] ?? '\u0000', '')
      .replace(/^\s*(?:DATA|PROMO|SME|CORPORATE(?:\s+GIFTING)?)\s*[-:|]?\s*/i, '')
      // VTpass may include the provider's listed Naira denomination in the
      // plan name. The card separately shows our final selling price, so keep
      // the plan identity here and avoid displaying two unexplained prices.
      .replace(/\b(?:NGN|₦|N)\s*[\d,]+(?:\.\d+)?\b/gi, '')
      .replace(/\s*[-|:]+\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Data bundle';
    const name = `${categoryName} - ${cleanName}`;
    return [{ id: planId, name, amount, networkId: NETWORKS[network.trim().toUpperCase()]!.networkId, validity: formatValidity(validityMatch?.[0]) }];
    });
    variationCache.set(cacheKey, { expiresAt: Date.now() + VARIATION_CACHE_MS, plans: raw });
  }
  const priced = await dataPlanPricingService.applyPricing(raw, network.toUpperCase(), PROVIDER);
  if (!category) return priced;
  const selected = category.trim().toUpperCase();
  return priced.filter((plan) => (plan.planType ?? '').toUpperCase() === selected);
}

export async function getDataPlan(network: string, planId: string) {
  const plans = await getDataPlans(network);
  const plan = plans.find((item) => item.id === planId);
  if (!plan) throw new ApiError(404, 'VTpass data plan not found or unavailable', 'PLAN_NOT_FOUND');
  return plan;
}

export async function getDataPlanCategories(network: string) {
  const plans = await getDataPlans(network);
  const counts = new Map<string, number>();
  for (const plan of plans) {
    const category = plan.planType ?? 'DATA';
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts]
    .sort(([left], [right]) => {
      const leftIndex = VTPASS_CATEGORY_ORDER.indexOf(left.toUpperCase());
      const rightIndex = VTPASS_CATEGORY_ORDER.indexOf(right.toUpperCase());
      return (leftIndex === -1 ? Number.MAX_SAFE_INTEGER : leftIndex) -
        (rightIndex === -1 ? Number.MAX_SAFE_INTEGER : rightIndex) || left.localeCompare(right);
    })
    .map(([category, count]) => ({ category, count }));
}

export async function buyData(input: { network: string; planId: string; phone: string; reference: string }) {
  const request = requestId(input.reference);
  const headers = postHeaders();
  try {
    const { response, body } = await fetchJson(`${baseUrl()}/pay`, { method: 'POST', headers, body: JSON.stringify({
      request_id: request, serviceID: serviceId(input.network, 'data'), billersCode: input.phone,
      variation_code: input.planId, phone: input.phone
    }) });
    return normalize(body, request, response.ok);
  } catch (error) {
    console.error('[vtpass] data purchase response uncertain', { request, error: error instanceof Error ? error.message : 'unknown' });
    return { status: false, pending: true, providerRef: request, message: 'VTpass is still confirming the data purchase', raw: { transport_error: true } };
  }
}

export async function buyAirtime(input: { network: string; phone: string; amount: number; reference: string }) {
  const request = requestId(input.reference);
  const headers = postHeaders();
  try {
    const { response, body } = await fetchJson(`${baseUrl()}/pay`, { method: 'POST', headers, body: JSON.stringify({
      request_id: request, serviceID: serviceId(input.network, 'airtime'), amount: input.amount, phone: input.phone
    }) });
    return normalize(body, request, response.ok);
  } catch (error) {
    console.error('[vtpass] airtime purchase response uncertain', { request, error: error instanceof Error ? error.message : 'unknown' });
    return { status: false, pending: true, providerRef: request, message: 'VTpass is still confirming the airtime purchase', raw: { transport_error: true } };
  }
}

export async function requery(request: string) {
  const { response, body } = await fetchJson(`${baseUrl()}/requery`, { method: 'POST', headers: postHeaders(), body: JSON.stringify({ request_id: request }) });
  return normalize(body, request, response.ok);
}
