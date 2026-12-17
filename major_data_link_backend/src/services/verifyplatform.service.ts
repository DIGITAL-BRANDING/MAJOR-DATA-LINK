import { env } from '../config/env.js';
import { ApiError } from '../middleware/error.js';
import { findVerificationSlipArtifact } from '../lib/verification-slip.js';
import type { TechhubAsyncStatusResult, TechhubAsyncSubmitResult, TechhubSlipResult } from './techhub.service.js';

const ROOT = 'https://verifyplatform.com/api/verification';
let lookupCatalogCache: { expiresAt: number; value: unknown } | undefined;
type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue { return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}; }
function text(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value.trim() : typeof value === 'number' ? String(value) : undefined; }

/** VerifyPlatform identity and lookup API adapter. API key is always server-side. */
export class VerifyPlatformService {
  isConfigured() { return Boolean(env.VERIFYPLATFORM_API_KEY?.trim()); }

  private async post(path: string, payload: RecordValue, allowFailure = false) {
    const key = env.VERIFYPLATFORM_API_KEY?.trim();
    if (!key) throw new ApiError(500, 'VerifyPlatform API key is not configured', 'VERIFYPLATFORM_NOT_CONFIGURED');
    const response = await fetch(`${ROOT}/${path}.php`, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: key, ...payload }), signal: AbortSignal.timeout(90_000)
    });
    const raw = await response.json().catch(() => ({}));
    const body = record(raw);
    if (!allowFailure && (!response.ok || body.success === false || body.status === 'error')) {
      const error = new ApiError(502, text(body.message) ?? `VerifyPlatform returned HTTP ${response.status}`, 'VERIFYPLATFORM_REQUEST_FAILED');
      Object.assign(error, { providerRaw: raw, providerHttpStatus: response.status });
      throw error;
    }
    return { body, raw };
  }

  private async slip(path: string, payload: RecordValue): Promise<TechhubSlipResult> {
    const { body, raw } = await this.post(path, payload);
    const responseData = record(body.data);
    const data = record(body.user_data ?? responseData.user_data ?? responseData.data ?? responseData);
    const responseCode = text(body.response_code ?? responseData.response_code);
    const status = text(body.status ?? responseData.status)?.toLowerCase();
    const ok = status === 'success' || body.success === true || responseCode === '00';
    const artifact = findVerificationSlipArtifact(raw);
    const pdfBase64 = artifact.pdfBase64?.replace(/^data:application\/pdf;base64,/i, '').replace(/\s/g, '');
    if (ok && !pdfBase64 && !artifact.pdfUrl) {
      // Keep values (NIN, identity fields, API key and any photo) out of logs.
      const layers = [body, responseData, record(responseData.data), record(responseData.result), record(body.result), record(body.response)];
      const documentKeys = [...new Set(layers.flatMap((layer) => Object.keys(layer).filter((key) => /pdf|slip|document|download|file/i.test(key))))];
      console.warn('[verifyplatform] confirmed slip lookup without a recognized document', JSON.stringify({ endpoint: path, status, responseCode, topLevelKeys: Object.keys(body), dataKeys: Object.keys(responseData), documentKeys }));
    }
    return {
      ok,
      message: text(body.message ?? responseData.message) ?? (ok ? 'Verification completed' : 'No matching record found'),
      userData: data,
      pdfBase64,
      pdfUrl: artifact.pdfUrl,
      providerRef: text(body.transaction_id ?? responseData.transaction_id ?? body.reference ?? responseData.reference),
      raw
    };
  }

  ninByNin(nin: string, tier: 'premium'|'standard'|'regular'|'vnin'|'basic') {
    const paths = { premium: 'nin_by_nin', standard: 'nin_standard_slip', regular: 'nin_regular_slip', vnin: 'vnin_slip', basic: 'nin_basic_slip' };
    return this.slip(paths[tier], { nin });
  }
  ninByPhone(phone: string, tier: 'premium'|'standard'|'regular') {
    const paths = { premium: 'nin_by_phone_premium', standard: 'nin_by_phone_standard', regular: 'nin_by_phone_regular' };
    return this.slip(paths[tier], { nin: phone });
  }
  ninByDemographic(input: { firstname: string; lastname: string; dob: string; gender?: string }) {
    const dob = /^\d{4}-\d{2}-\d{2}$/.test(input.dob) ? `${input.dob.slice(8, 10)}-${input.dob.slice(5, 7)}-${input.dob.slice(0, 4)}` : input.dob;
    return this.slip('nin_by_demo', { ...input, dob, ...(input.gender ? { gender: input.gender.toUpperCase() } : {}) });
  }
  bvnSlip(bvn: string, tier: 'premium'|'standard') {
    return this.slip(tier === 'premium' ? 'bvn_premium_slip' : 'bvn_full_details_slip', { bvn });
  }

  async lookup(service: string, fields: RecordValue = {}) {
    return (await this.post('lookup', { service, ...fields }, true)).body;
  }
  async listLookupServices() {
    if (lookupCatalogCache && lookupCatalogCache.expiresAt > Date.now()) return lookupCatalogCache.value;
    const value = await this.lookup('list');
    lookupCatalogCache = { value, expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
    return value;
  }

  private async submit(path: string, payload: RecordValue, ticketKey: string): Promise<TechhubAsyncSubmitResult> {
    const { body, raw } = await this.post(path, payload);
    const data = record(body.data);
    const ticketId = text(data[ticketKey]) ?? text(data.transaction_id) ?? text(data.tracking_id) ?? text(data.trackingID);
    const status = String(data.status ?? body.status ?? '').toLowerCase();
    return { ok: body.success === true && Boolean(ticketId), accepted: body.success === true, pending: ['pending','processing','queued'].includes(status), ticketId, message: text(body.message) ?? 'Request submitted', raw };
  }
  private async check(path: string, identifier: string, key: 'transaction_id'|'ticket_id'|'trackingID' = 'transaction_id'): Promise<TechhubAsyncStatusResult> {
    // Status endpoints can return a valid failed job in an HTTP 200 envelope
    // with success:false. Do not throw that away as a transport error: manual
    // dispatch needs the failure reason for admin review and refund choice.
    const { body, raw } = await this.post(path, { [key]: identifier }, true);
    const data = record(body.data);
    const state = String(data.status ?? body.status ?? record(body.result).status ?? '').toLowerCase();
    const status = ['completed','success','successful'].includes(state) ? 'success' : ['failed','failure','rejected','blocked','incompleted','invalid nin'].includes(state) ? 'failed' : 'pending';
    const response = Object.keys(data).length ? data : body;
    return { ticketId: identifier, status, response, raw };
  }

  submitBvnRetrieval(phone: string, firstName: string, lastName: string) { return this.submit('bvn_retrieval', { phone, first_name: firstName, last_name: lastName }, 'transaction_id'); }
  checkBvnRetrieval(id: string) { return this.check('bvn_retrieval_status', id); }
  submitIpe(trackingID: string) { return this.submit('ipe', { trackingID }, 'tracking_id'); }
  async submitIpeModification(trackingID: string) {
    const result = await this.submit('ipe_modification', { trackingID }, 'tracking_id');
    return { ...result, ticketId: result.ticketId ? `IPMOD-${result.ticketId}` : undefined };
  }
  checkIpe(id: string) {
    return id.startsWith('IPMOD-')
      ? this.check('ipe_modification_status', id.slice('IPMOD-'.length), 'trackingID')
      : this.check('ipe_status', id, 'trackingID');
  }
  submitNinValidation(nin: string, errorType: string) {
    const types: Record<string, string> = { nin_validation: 'no_record', general: 'no_record', simbank_validation: 'sim', sim_validation: 'sim' };
    return this.submit('validation', { nin, error_type: types[errorType] ?? errorType }, 'ticket_id');
  }
  checkNinValidation(ticketId: string) { return this.check('validation_status', ticketId, 'ticket_id'); }
  submitPersonalization(trackingID: string) { return this.submit('personalization', { trackingID }, 'transaction_id'); }
  checkPersonalization(id: string) { return this.check('personalization_status', id); }
}

export const verifyPlatformService = new VerifyPlatformService();
