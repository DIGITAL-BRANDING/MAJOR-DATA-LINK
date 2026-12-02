import { createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { ApiError } from '../middleware/error.js';
import { renderPersonalInformationSlipPdf, type IdentitySlipField } from '../lib/render-identity-slip-pdf.js';
import type { TechhubAsyncSubmitResult, TechhubSlipResult } from './techhub.service.js';

// Keep synchronous identity lookups alive long enough for the provider to
// finish its verification and render the slip. The web client allows 120s.
const LOOKUP_TIMEOUT_MS = 90_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const MAX_PDF_BYTES = 12 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
type Json = Record<string, unknown>;
type HubbuResponse = Json & { __httpStatus: number; __rawBody: string; __jsonValid: boolean };
const record = (value: unknown): Json => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function apiKey() {
  return env.HUBBU_API_KEY?.trim().replace(/^[\"']+|[\"']+$/g, '').trim() || undefined;
}

export function hubbuIsConfigured() {
  return Boolean(apiKey());
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value as Json).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

/** Stable one-way fingerprint to deduplicate unresolved retries without storing identifiers in clear text. */
export function hubbuRequestHash(userId: string, service: string, input: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical({ userId, service, input }))).digest('hex');
}

/** Stable for overlapping HTTP retries while allowing a later intentional purchase. */
export function hubbuIdempotencyKey(requestHash: string, now = Date.now()): string {
  return `hubbu-${requestHash}-${Math.floor(now / 30_000)}`;
}

function responseLayers(raw: HubbuResponse): Json[] {
  const envelopeKeys = ['data', 'result', 'response', 'payload', 'output'];
  const layers: Json[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown, depth: number) => {
    const current = record(value);
    if (!Object.keys(current).length || seen.has(current) || depth > 5) return;
    seen.add(current);
    for (const key of envelopeKeys) visit(current[key], depth + 1);
    layers.push(current);
  };
  visit(raw, 0);
  return layers;
}

/** Every nested object, so identity data is found wherever the provider puts it (nin_data, details, user ...). */
function deepLayers(raw: Json, maxDepth = 6): Json[] {
  const layers: Json[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown, depth: number) => {
    if (depth > maxDepth) return;
    if (Array.isArray(value)) { for (const item of value.slice(0, 5)) visit(item, depth + 1); return; }
    const current = record(value);
    if (!Object.keys(current).length || seen.has(current)) return;
    seen.add(current);
    layers.push(current);
    for (const [key, child] of Object.entries(current)) {
      if (key.startsWith('__')) continue; // our own envelope fields (raw body etc.)
      if (child && typeof child === 'object') visit(child, depth + 1);
    }
  };
  visit(raw, 0);
  return layers;
}

function firstValue(layers: Json[], keys: string[]) {
  for (const layer of layers) for (const key of keys) if (layer[key] !== undefined && layer[key] !== null && layer[key] !== '') return layer[key];
  return undefined;
}

function stringValue(value: unknown) { return value === undefined || value === null ? undefined : String(value); }

const normKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');

/** First non-empty value whose key matches any alias, ignoring case, underscores and camelCase. */
function pick(value: Json, aliases: string[]): string | undefined {
  const wanted = new Set(aliases.map(normKey));
  for (const [key, item] of Object.entries(value)) {
    if (!wanted.has(normKey(key))) continue;
    if (item === undefined || item === null || typeof item === 'object') continue;
    const text = String(item).trim();
    if (text) return text;
  }
  return undefined;
}

function identityFields(value: Json): IdentitySlipField[] {
  const first = pick(value, ['first_name', 'firstName', 'firstname', 'given_name', 'givenName', 'forename']);
  const middle = pick(value, ['middle_name', 'middleName', 'other_names', 'otherNames', 'other_name']);
  const last = pick(value, ['last_name', 'lastName', 'surname', 'family_name', 'familyName']);
  const nin = pick(value, ['nin', 'nin_number', 'ninNumber', 'id_number', 'idNumber', 'vnin']);
  const phone = pick(value, ['phone', 'phone_number', 'phoneNumber', 'mobile', 'mobile_number', 'telephone', 'telephone_no']);
  const dob = pick(value, ['date_of_birth', 'dateOfBirth', 'dob', 'birthdate', 'birth_date', 'birthday']);
  const gender = pick(value, ['gender', 'sex']);
  return [
    { label: 'First Name', value: first },
    { label: 'Middle Name', value: middle },
    { label: 'Last Name', value: last },
    { label: 'NIN', value: nin },
    { label: 'Phone Number', value: phone },
    { label: 'Date of Birth', value: dob },
    { label: 'Gender', value: gender }
  ];
}

function isIdentityData(value: Json) {
  return identityFields(value).some(({ label, value: fieldValue }) =>
    (label === 'First Name' || label === 'Last Name' || label === 'NIN') && fieldValue !== undefined && String(fieldValue).trim() !== ''
  );
}

function successState(raw: HubbuResponse): 'success' | 'failure' | 'pending' | 'unknown' {
  // A 4xx means Hubbu refused the request before doing any work (wrong address -> 404/405, bad key
  // -> 401/403, rate limited -> 429, malformed -> 400/422): nothing was processed or charged, so it is a
  // definite failure that can be refunded and passed to the next provider. Only a timeout (408), a
  // conflict (409), a 5xx, or a 2xx we cannot read leave the outcome genuinely unknown. Before this,
  // a plain-text/HTML 404 counted as "unknown" and left the customer's money stuck PENDING for manual review.
  const rejectedBeforeProcessing = raw.__httpStatus >= 400 && raw.__httpStatus < 500 && raw.__httpStatus !== 408 && raw.__httpStatus !== 409;
  if (!raw.__jsonValid) return rejectedBeforeProcessing ? 'failure' : 'unknown';
  const layers = responseLayers(raw);
  const status = firstValue(layers, ['status', 'state', 'outcome']);
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (status === true || status === 1 || ['true', '1', 'success', 'successful', 'completed', 'complete', 'verified', 'ok'].includes(normalized)) return 'success';
  if (typeof status === 'number' && status >= 200 && status < 300) return 'success';
  if (['200', '201', '00'].includes(normalized)) return 'success';
  if (['pending', 'queued', 'processing', 'in_progress', 'in progress', 'accepted'].includes(normalized)) return 'pending';
  if (['failed', 'failure', 'error', 'rejected', 'declined'].includes(normalized)) return 'failure';
  if (firstValue(layers, ['success']) === true) return 'success';
  if (firstValue(layers, ['success']) === false) return 'failure';
  const code = firstValue(layers, ['code', 'response_code', 'responseCode']);
  if (typeof code === 'string' && ['OK', '00', '0', '200'].includes(code.trim().toUpperCase())) return 'success';
  const responseText = layers.flatMap((layer) => ['message', 'detail', 'error_description', 'error'].map((key) => layer[key]))
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join(' ').toLowerCase();
  if (/no\s+(?:record|data|match)\s+(?:was\s+)?found|(?:nin|bvn|record|data)\s+(?:was\s+)?not\s+found|insufficient\s+(?:(?:account|wallet)\s+)?balance|low\s+balance|balance\s+too\s+low|\b(?:failed|failure|error|rejected|declined|unsuccessful)\b/.test(responseText)) return 'failure';
  if (raw.__httpStatus >= 500 || raw.__httpStatus === 0) return 'unknown';
  return raw.__httpStatus >= 200 && raw.__httpStatus < 300 ? 'unknown' : 'failure';
}

function safeMessage(raw: HubbuResponse, fallback: string) {
  const value = firstValue(responseLayers(raw), ['message', 'detail', 'error_description', 'error']);
  return nonEmpty(value) ? value.trim().slice(0, 500) : fallback;
}

/**
 * Full URL for an endpoint path, keeping any path that is part of HUBBU_BASE_URL.
 * `new URL('/nin/verify', 'https://host/api/v1/')` would silently DROP "/api/v1";
 * joining relative to the base keeps it. With a plain host as the base the result
 * is the same as before.
 */
function endpoint(path: string): URL {
  const base = env.HUBBU_BASE_URL.endsWith('/') ? env.HUBBU_BASE_URL : `${env.HUBBU_BASE_URL}/`;
  return new URL(path.replace(/^\/+/, ''), base);
}

async function request(path: string, body?: Json): Promise<HubbuResponse> {
  const key = apiKey();
  if (!key) throw new ApiError(503, 'Hubbu provider is not configured.', 'PROVIDER_NOT_CONFIGURED');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(endpoint(path), {
      method: body ? 'POST' : 'GET',
      headers: { 'X-API-KEY': key, ...(body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' }) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal, redirect: 'error'
    });
  } catch (error) {
    clearTimeout(timer);
    console.warn('[hubbu] request ended before a response', JSON.stringify({ path, error_name: error instanceof Error ? error.name : 'UnknownError' }));
    // A timeout or socket reset does not prove Hubbu failed to receive the
    // request. Callers keep the wallet debit pending for reconciliation.
    throw new ApiError(502, error instanceof Error && error.name === 'AbortError' ? 'Hubbu response timed out; request outcome is unknown.' : 'Hubbu connection ended before a response; request outcome is unknown.', 'HUBBU_OUTCOME_UNKNOWN');
  }

  try {
    const rawBody = await readTextBounded(response, MAX_RESPONSE_BYTES);
    let parsed: unknown;
    let jsonValid = false;
    try { parsed = JSON.parse(rawBody); jsonValid = true; } catch { parsed = undefined; }
    const parsedRecord = record(parsed);
    const envelope: HubbuResponse = {
      ...parsedRecord,
      ...(parsed !== undefined && (Array.isArray(parsed) || parsed === null || typeof parsed !== 'object') ? { __parsedBody: parsed } : {}),
      __httpStatus: response.status,
      __rawBody: rawBody.slice(0, MAX_PDF_BYTES),
      __jsonValid: jsonValid
    };
    console.info('[hubbu] API response', JSON.stringify({ path, url: `${endpoint(path).origin}${endpoint(path).pathname}`, http_status: response.status, json_valid: jsonValid, provider_state: successState(envelope), response_keys: Object.keys(parsedRecord) }));
    if (!jsonValid && (response.status === 404 || response.status === 405)) {
      console.error('[hubbu] ENDPOINT NOT FOUND - Hubbu does not serve this address. Check HUBBU_BASE_URL (and any path it needs, e.g. /api/v1) against the base URL in the Hubbu dashboard docs.', JSON.stringify({
        url: `${endpoint(path).origin}${endpoint(path).pathname}`,
        http_status: response.status,
        body_preview: previewNonJson(rawBody)
      }));
    }
    if (successState(envelope) === 'unknown') {
      // Say WHY we could not classify it, using shapes only (key names and value types, never values),
      // so one log line is enough to see what Hubbu actually sent.
      console.warn('[hubbu] UNCLASSIFIED response', JSON.stringify({
        path,
        http_status: response.status,
        content_type: response.headers.get('content-type'),
        json_valid: jsonValid,
        shape: jsonValid ? describeShape(parsed) : undefined,
        body_preview: jsonValid ? undefined : previewNonJson(rawBody)
      }));
    }
    return envelope;
  } finally { clearTimeout(timer); }
}

/** Key names and value types only, to a limited depth. Never includes values (they can be personal data). */
export function describeShape(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return depth >= 3 ? 'array' : [value.length ? describeShape(value[0], depth + 1) : 'empty'];
  if (value && typeof value === 'object') {
    if (depth >= 3) return 'object';
    return Object.fromEntries(Object.entries(value as Json).slice(0, 40).map(([k, v]) => [k, describeShape(v, depth + 1)]));
  }
  return value === null ? 'null' : typeof value;
}

/** First part of a non-JSON body (HTML error page, gateway message), with long digit runs masked. */
export function previewNonJson(body: string): string {
  return body.replace(/\s+/g, ' ').replace(/\d{8,}/g, '#').slice(0, 200);
}

async function readTextBounded(response: Response, limit: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > limit) throw new ApiError(502, 'Hubbu response exceeded the allowed size; request outcome is unknown.', 'HUBBU_RESPONSE_TOO_LARGE');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ApiError(502, 'Hubbu response exceeded the allowed size; request outcome is unknown.', 'HUBBU_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
}

function downloadToken(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length > 4096) return null;
  try {
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
      const url = new URL(trimmed, env.HUBBU_BASE_URL);
      const base = new URL(env.HUBBU_BASE_URL);
      if (url.protocol !== 'https:' || url.origin !== base.origin || url.pathname !== endpoint('/slips/download').pathname) return null;
      return url.searchParams.get('file');
    }
    // Docs may return the download token directly rather than a URL.
    return /^[A-Za-z0-9_-]+$/.test(trimmed) ? trimmed : null;
  } catch { return null; }
}

async function downloadPdf(token: string): Promise<string | undefined> {
  if (!env.HUBBU_API_KEY) return undefined;
  const url = endpoint('/slips/download');
  url.searchParams.set('file', token);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { 'X-API-KEY': env.HUBBU_API_KEY, Accept: 'application/pdf' }, signal: controller.signal, redirect: 'error' });
    if (!response.ok || !response.body) return undefined;
    const type = response.headers.get('content-type')?.toLowerCase() ?? '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_PDF_BYTES) { await reader.cancel(); return undefined; }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const pdf = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
    if (!(type.includes('pdf') || pdf.subarray(0, 5).toString('ascii') === '%PDF-') || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') return undefined;
    return pdf.toString('base64');
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

async function extractSlipResult(raw: HubbuResponse, fallback: string, title: 'NIN Slip' | 'BVN Slip'): Promise<TechhubSlipResult> {
  const layers = responseLayers(raw);
  let state = successState(raw);
  const rawData = firstValue(layers, ['result', 'user_data', 'userData', 'profile', 'record', 'response', 'payload']);
  const userData = (isIdentityData(record(rawData)) ? record(rawData) : undefined)
    ?? layers.find(isIdentityData)
    ?? deepLayers(raw).find(isIdentityData);
  const everyLayer = [...layers, ...deepLayers(raw)];
  const pdf = firstValue(everyLayer, ['pdf_base64', 'pdf', 'pdfBase64', 'slip_base64', 'slip', 'document_base64', 'pdf_data', 'pdfData']);
  const downloadUrl = firstValue(everyLayer, ['download_url', 'pdf_url', 'slip_url', 'downloadUrl', 'download_link', 'slip_download_url', 'file_url']);
  let base64 = nonEmpty(pdf) && typeof pdf === 'string' ? pdf.replace(/^data:application\/pdf;base64,/i, '').replace(/\s/g, '') : undefined;
  if (base64 && (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || Buffer.from(base64, 'base64').subarray(0, 5).toString('ascii') !== '%PDF-')) base64 = undefined;
  let downloadError: string | undefined;
  if (!base64 && nonEmpty(downloadUrl)) {
    const token = downloadToken(downloadUrl);
    if (token) base64 = await downloadPdf(token);
    if (!base64) downloadError = 'Hubbu PDF download was unavailable or failed validation';
  }
  if (!base64 && userData && isIdentityData(userData)) {
    try {
      base64 = await renderPersonalInformationSlipPdf({
        title,
        subtitle: 'Verified identity details',
        fields: identityFields(userData),
        issuedAt: new Date()
      });
    } catch (error) {
      console.error('[hubbu] could not render a report from verified identity data:', error);
    }
  }
  // Some Hubbu deployments return the verified identity payload without a
  // top-level success flag. A usable identity record is a completed result.
  if (state === 'unknown' && ((userData && isIdentityData(userData)) || base64)) state = 'success';
  if (state === 'success' && !userData && !base64) state = 'unknown';
  return {
    ok: state === 'success',
    pending: state === 'pending' || state === 'unknown',
    providerRef: (() => {
      const ticket = firstValue(layers, ['ticket_id', 'request_id', 'reference']);
      return nonEmpty(ticket) || typeof ticket === 'number' ? String(ticket) : undefined;
    })(),
    message: state === 'success'
      ? 'Verification completed successfully. Your document is ready.'
      : state === 'pending'
        ? 'Hubbu is still processing this verification. Please check the status shortly.'
        : state === 'unknown'
          ? 'We could not confirm Hubbu’s result yet. Your request is being checked; please do not submit it again.'
          : safeMessage(raw, fallback),
    userData, pdfBase64: base64,
    // Never pass an untrusted provider URL to the browser; PDF bytes are
    // fetched server-side from the documented same-origin download endpoint.
    raw: { ...raw, __classifiedState: state, ...(downloadError ? { __pdfDownloadError: downloadError } : {}) }
  };
}

export const hubbuService = {
  async verifyNin(input: { method: 'nin' | 'phone' | 'tracking' | 'demo'; nin?: string; phone?: string; tracking_id?: string; first_name?: string; last_name?: string; dob?: string; gender?: string; slip_type?: string }): Promise<TechhubSlipResult> {
    return extractSlipResult(await request('/nin/verify', input as Json), 'Hubbu could not verify this NIN.', 'NIN Slip');
  },
  async verifyBvn(bvn: string, slipType: string): Promise<TechhubSlipResult> {
    return extractSlipResult(await request('/bvn/verify', { bvn, slip_type: slipType }), 'Hubbu could not verify this BVN.', 'BVN Slip');
  },
  async submit(path: '/ipe/clearance' | '/bvn/retrieval' | '/nin/modification' | '/nin/personalization' | '/bvn/modification', body: Json): Promise<TechhubAsyncSubmitResult> {
    const raw = await request(path, body);
    const layers = responseLayers(raw);
    const state = successState(raw);
    const ticketId = firstValue(layers, ['request_id', 'ticket_id', 'reference', 'id']);
    const accepted = state === 'success' || state === 'pending';
    return {
      ok: accepted,
      accepted,
      ticketId: nonEmpty(ticketId) || typeof ticketId === 'number' ? String(ticketId) : undefined,
      message: safeMessage(raw, accepted ? 'Hubbu accepted the request.' : state === 'unknown' ? 'Hubbu response was incomplete; request outcome is unknown.' : 'Hubbu rejected the request.'),
      raw: { ...raw, __classifiedState: state }
    };
  },
  async balance(): Promise<Json> {
    const raw = await request('/balance');
    if (successState(raw) !== 'success') throw new ApiError(502, safeMessage(raw, 'Could not read Hubbu balance.'), 'HUBBU_BALANCE_FAILED');
    return raw;
  }
};
