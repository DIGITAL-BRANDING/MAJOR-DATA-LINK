import { env } from '../config/env.js';
import { findVerificationSlipArtifact } from '../lib/verification-slip.js';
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
  const userData = kind === 'nin' ? {
    NIN: get('nin') ?? identifier,
    first_name: get('firstname', 'first_name', 'firstName'), middle_name: get('middlename', 'middle_name', 'middleName'),
    surname: get('surname', 'lastname', 'last_name'), gender: get('gender'), date_of_birth: get('birthdate', 'date_of_birth', 'dateOfBirth'),
    phone_number: get('telephoneno', 'phone', 'phone_number', 'phoneNumber'), address: get('residence_address', 'address')
  } : {
    BVN: get('bvn') ?? identifier, first_name: get('firstName', 'firstname', 'first_name'),
    middle_name: get('middleName', 'middlename', 'middle_name'), last_name: get('lastName', 'lastname', 'last_name', 'surname'),
    date_of_birth: get('dateOfBirth', 'date_of_birth', 'birthdate'), phone_number: get('phoneNumber1', 'phone_number', 'phone'),
    gender: get('gender'), enrollment_bank: get('enrollmentBank', 'enrollment_bank')
  };
  const cleanedUserData = Object.fromEntries(Object.entries(userData).filter(([, value]) => typeof value === 'string')) as Record<string, string>;
  const photoValue = get('photo', 'base64Image', 'base64_image', 'image');
  const photo = image(photoValue);
  if (photo) cleanedUserData.photo = photo.base64;
  return { data, userData: cleanedUserData };
}

async function slip(path: string, kind: 'nin' | 'bvn', identifierName: 'nin' | 'bvn', identifier: string): Promise<TechhubSlipResult> {
  const { response, body } = await post(path, { [identifierName]: identifier });
  // HK's API uses `success: true` for its documented response, while some
  // deployed versions wrap the same successful response as `status: success`.
  const success = body.success === true || (typeof body.status === 'string' && body.status.toLowerCase() === 'success');
  if (!response.ok || !success) return { ok: false, message: messageOf(body, `HK Verify could not complete the ${kind.toUpperCase()} lookup.`), raw: body };
  const normalized = normalizedSlipData(body, kind, identifier);
  const artifact = findVerificationSlipArtifact(body);
  if (!artifact.pdfBase64 && !artifact.pdfUrl) return { ok: false, message: 'HK Verify returned identity data without an original downloadable slip.', raw: body };
  return { ok: true, message: messageOf(body, 'Verification completed successfully.'), userData: normalized.userData,
    ...artifact, raw: body };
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
  const data = asObject(body.data) ?? {};
  const result = asObject(body.result) ?? {};
  const status = (firstString(data, 'status', 'state', 'outcome') ?? firstString(result, 'status', 'state', 'outcome') ?? firstString(body, 'status', 'state', 'outcome') ?? '')
    .toLowerCase().replace(/[_-]+/g, ' ').trim();
  const successStatuses = key === 'ipe' ? ['completed', 'success'] : ['validated', 'completed', 'success'];
  // An unfamiliar or absent state cannot establish that a paid request failed.
  const state = successStatuses.includes(status) || status === 'successful' ? 'success'
    : ['failed', 'failure', 'rejected', 'declined'].includes(status) ? 'failed' : 'pending';
  const response = state === 'success'
    ? (Object.keys(data).length ? data : Object.keys(result).length ? result : Object.fromEntries(Object.entries(body).filter(([name]) => !['success', 'status', 'message', 'transaction_id', 'ticket_id', 'price', 'balance'].includes(name))))
    : state === 'failed' ? { message: messageOf(data, messageOf(body, 'The provider reported a failed request.')) } : null;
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
    return slip(NIN_PATH[tier], 'nin', 'nin', nin);
  },
  async bvnSlip(bvn: string, tier: TechhubBvnTier): Promise<TechhubSlipResult> {
    return slip(`bvn_${tier}_slip.php`, 'bvn', 'bvn', bvn);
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
    // A missing status record or an unsuccessful lookup does not prove that
    // the original submission failed. The provider may still be processing it.
    if (!response.ok) return { ticketId, status: 'pending', response: null, raw: body };
    return statusResult(body, 'ipe', ticketId);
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
