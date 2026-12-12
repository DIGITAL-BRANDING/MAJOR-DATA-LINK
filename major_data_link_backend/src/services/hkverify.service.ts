import { env } from '../config/env.js';
import { renderIdentitySlipPdf, type IdentitySlipField, type IdentitySlipTier } from '../lib/render-identity-slip-pdf.js';
import type {
  TechhubAsyncStatusResult,
  TechhubAsyncSubmitResult,
  TechhubBvnTier,
  TechhubSlipResult,
  TechhubSlipTier
} from './techhub.service.js';

const API_ROOT = 'https://www.hkverify.com/api/verification';
const NIN_PATH: Record<TechhubSlipTier | 'basic', string> = {
  premium: 'nin_premium_slip.php', standard: 'nin_standard_slip.php',
  regular: 'nin_regular_slip.php', vnin: 'vnin_slip.php', basic: 'nin_basic_slip.php'
};

type ApiObject = Record<string, unknown>;

function asObject(value: unknown): ApiObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ApiObject : undefined;
}

function firstString(record: ApiObject, ...keys: string[]): string | undefined {
  const normalized = new Map(Object.entries(record).map(([key, value]) => [key.toLowerCase().replace(/[^a-z0-9]/g, ''), value]));
  for (const key of keys) {
    const value = normalized.get(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function messageOf(body: ApiObject, fallback: string) {
  return typeof body.message === 'string' && body.message.trim() ? body.message.trim() : fallback;
}

function image(value: string | undefined) {
  if (!value) return undefined;
  const match = value.match(/^data:image\/(png|jpe?g);base64,(.*)$/i);
  const base64 = match ? match[2] : value;
  if (!base64 || base64.length > 8_000_000) return undefined;
  return { base64, format: match?.[1].toLowerCase() === 'png' ? 'png' as const : 'jpeg' as const };
}

async function post(path: string, fields: Record<string, string>) {
  if (!env.HKVERIFY_API_KEY) throw new Error('HK Verify API key is not configured.');
  const response = await fetch(`${API_ROOT}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: env.HKVERIFY_API_KEY, ...fields }),
    signal: AbortSignal.timeout(35_000)
  });
  let body: ApiObject;
  try {
    body = asObject(await response.json()) ?? {};
  } catch {
    throw new Error(`HK Verify returned an invalid response (HTTP ${response.status}).`);
  }
  return { response, body };
}

function normalizedSlipData(raw: unknown, kind: 'nin' | 'bvn', identifier: string) {
  const data = asObject(asObject(raw)?.data) ?? {};
  const get = (...keys: string[]) => firstString(data, ...keys);
  const fields: IdentitySlipField[] = kind === 'nin' ? [
    { label: 'NIN', value: get('nin') ?? identifier },
    { label: 'First Name', value: get('firstname', 'first_name', 'firstName') },
    { label: 'Middle Name', value: get('middlename', 'middle_name', 'middleName') },
    { label: 'Surname', value: get('surname', 'lastname', 'last_name') },
    { label: 'Gender', value: get('gender') },
    { label: 'Date of Birth', value: get('birthdate', 'date_of_birth', 'dateOfBirth') },
    { label: 'Phone Number', value: get('telephoneno', 'phone', 'phone_number', 'phoneNumber') },
    { label: 'Address', value: get('residence_address', 'address') }
  ] : [
    { label: 'BVN', value: get('bvn') ?? identifier },
    { label: 'First Name', value: get('firstName', 'firstname', 'first_name') },
    { label: 'Middle Name', value: get('middleName', 'middlename', 'middle_name') },
    { label: 'Last Name', value: get('lastName', 'lastname', 'last_name', 'surname') },
    { label: 'Date of Birth', value: get('dateOfBirth', 'date_of_birth', 'birthdate') },
    { label: 'Phone Number', value: get('phoneNumber1', 'phone_number', 'phone') },
    { label: 'Gender', value: get('gender') },
    { label: 'Enrollment Bank', value: get('enrollmentBank', 'enrollment_bank') }
  ];
  const userData = Object.fromEntries(fields.filter((field) => field.value).map((field) => [field.label, field.value!])) as Record<string, string>;
  const photoValue = get('photo', 'base64Image', 'base64_image', 'image');
  const photo = image(photoValue);
  if (photo) userData.photo = photo.base64;
  return { data, fields, userData, photo };
}

async function slip(path: string, kind: 'nin' | 'bvn', tier: IdentitySlipTier, identifierName: 'nin' | 'bvn', identifier: string): Promise<TechhubSlipResult> {
  const { response, body } = await post(path, { [identifierName]: identifier });
  const success = body.success === true;
  if (!response.ok || !success) return { ok: false, message: messageOf(body, `HK Verify could not complete the ${kind.toUpperCase()} lookup.`), raw: body };
  const normalized = normalizedSlipData(body, kind, identifier);
  const pdfBase64 = await renderIdentitySlipPdf({
    title: kind === 'nin' ? 'NIN Slip' : 'BVN Slip',
    subtitle: `${kind.toUpperCase()} verification report`,
    reference: typeof body.transaction_id === 'string' ? body.transaction_id : `${kind.toUpperCase()}-${Date.now()}`,
    fields: normalized.fields,
    photo: normalized.photo,
    issuedAt: new Date(),
    tier
  });
  return { ok: true, message: messageOf(body, 'Verification completed successfully.'), userData: normalized.userData,
    pdfBase64, raw: body };
}

function ticket(body: ApiObject, ...keys: string[]) {
  return keys.map((key) => body[key]).find((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

function submitResult(responseOk: boolean, body: ApiObject, ticketId: string | undefined): TechhubAsyncSubmitResult {
  const ok = responseOk && body.success === true && Boolean(ticketId);
  return { ok, ...(ticketId ? { ticketId } : {}), message: messageOf(body, ok ? 'Request submitted.' : 'HK Verify could not accept the request.'), raw: body };
}

function duplicateTicket(kind: 'ipe' | 'validation', identifier: string) {
  return `${kind === 'ipe' ? 'HKTRACK' : 'HKNIN'}:${identifier}`;
}

function statusResult(body: ApiObject, key: 'ipe' | 'validation', suppliedTicket: string): TechhubAsyncStatusResult {
  const status = typeof body.status === 'string' ? body.status.toLowerCase() : '';
  const pendingStatuses = ['pending', 'processing', 'queued'];
  const successStatuses = key === 'ipe' ? ['completed', 'success'] : ['validated', 'completed', 'success'];
  const state = pendingStatuses.includes(status) ? 'pending' : successStatuses.includes(status) ? 'success' : 'failed';
  const response = state === 'success'
    ? Object.fromEntries(Object.entries(body).filter(([name]) => !['success', 'status', 'message', 'transaction_id', 'ticket_id', 'price', 'balance'].includes(name)))
    : null;
  return { ticketId: ticket(body, 'transaction_id', 'ticket_id') ?? suppliedTicket, status: state, response, raw: body };
}

const VALIDATION_TYPES: Record<string, string> = {
  no_record: 'no_record_found', no_record_found: 'no_record_found',
  update_records: 'update_record', update_record: 'update_record',
  modification: 'modification_validation', modification_validation: 'modification_validation',
  self_service_modification: 'self_service_modification',
  'v.nin_validation': 'self_service_modification',
  photo_error: 'photographic_error', photographic_error: 'photographic_error'
};

export const hkVerifyService = {
  isConfigured: () => Boolean(env.HKVERIFY_API_KEY),
  async ninByNin(nin: string, tier: TechhubSlipTier | 'basic'): Promise<TechhubSlipResult> {
    const layout = tier === 'vnin' ? 'vnin' : tier === 'premium' ? 'premium' : tier === 'standard' ? 'standard' : 'regular';
    return slip(NIN_PATH[tier], 'nin', layout, 'nin', nin);
  },
  async bvnSlip(bvn: string, tier: TechhubBvnTier): Promise<TechhubSlipResult> {
    return slip(`bvn_${tier}_slip.php`, 'bvn', tier, 'bvn', bvn);
  },
  async submitIpe(trackingId: string): Promise<TechhubAsyncSubmitResult> {
    const { response, body } = await post('ipe.php', { trackingID: trackingId });
    if (response.status === 409) return { ok: true, ticketId: duplicateTicket('ipe', trackingId), message: messageOf(body, 'This tracking ID is already queued.'), raw: body };
    return submitResult(response.ok, body, ticket(body, 'transaction_id'));
  },
  async checkIpe(ticketId: string): Promise<TechhubAsyncStatusResult> {
    const byTrackingId = ticketId.startsWith('HKTRACK:');
    const identifier = ticketId.replace(/^HKTRACK:/, '');
    const { response, body } = await post('ipe_status.php', byTrackingId ? { trackingID: identifier } : { transaction_id: identifier });
    return response.ok && body.success === true
      ? statusResult(body, 'ipe', ticketId)
      : { ticketId, status: response.status === 404 ? 'failed' : 'pending', response: null, raw: body };
  },
  async submitNinValidation(nin: string, validationType?: string): Promise<TechhubAsyncSubmitResult> {
    const errorType = VALIDATION_TYPES[validationType ?? ''];
    if (!errorType) return { ok: false, message: 'HK Verify does not support this NIN validation category.', raw: { unsupported: validationType ?? 'nin_validation' } };
    const { response, body } = await post('validation.php', { nin, error_type: errorType });
    if (response.status === 409) return { ok: true, ticketId: duplicateTicket('validation', nin), message: messageOf(body, 'This NIN validation is already queued.'), raw: body };
    return submitResult(response.ok, body, ticket(body, 'ticket_id'));
  },
  async checkNinValidation(ticketId: string): Promise<TechhubAsyncStatusResult> {
    const byNin = ticketId.startsWith('HKNIN:');
    const identifier = ticketId.replace(/^HKNIN:/, '');
    const { response, body } = await post('validation_status.php', byNin ? { nin: identifier } : { ticket_id: identifier });
    return response.ok && body.success === true
      ? statusResult(body, 'validation', ticketId)
      : { ticketId, status: response.status === 404 ? 'failed' : 'pending', response: null, raw: body };
  },
};
