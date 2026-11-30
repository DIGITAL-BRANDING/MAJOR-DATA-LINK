import { env } from '../config/env.js';
import { ApiError } from '../middleware/error.js';
import { prisma } from '../lib/prisma.js';
import { publicVerificationMessage } from '../lib/public-verification-message.js';
import { renderPersonalInformationSlipPdf, type IdentitySlipField } from '../lib/render-identity-slip-pdf.js';
import { extractPhotoFromPdf } from '../lib/pdf-photo-extract.js';
import { collectObjects, findEmbeddedImage, findEmbeddedPdf } from '../lib/provider-response-scan.js';

// No upstream verification call may wait indefinitely.
// Identity lookups can take over a minute while the upstream provider queues
// and renders a slip. Keep the client timeout longer than this so the backend
// can persist the final provider result before the request is abandoned.
const TECHHUB_REQUEST_TIMEOUT_MS = 90_000;

/**
 * Techhubltd — NIN / BVN identity verification provider.
 *
 * Completely independent of provider.service.ts (Alrahuz, which handles
 * VTU: data/airtime/result pins). Two providers, two services, matching
 * the split the app is built around:
 *   - Alrahuz  -> data / airtime / recharge card / result pins
 *   - Techhub  -> NIN / BVN identity verification
 *
 * Two families of endpoint here, both documented at
 * https://techhubltd.co/documentation.php:
 *
 *  1. Slip lookups (synchronous) - one POST, one PDF back immediately.
 *     Response: {"status":"success"|"error", "response_code", "message",
 *     "user_data"?, "pdf_base64"?, "error_code"?}.
 *
 *  2. Async services (Delinking, NIN Validation, Personalization,
 *     BVN Retrieval, IPE Clearance) - submit now, an admin at Techhub
 *     processes it later, poll for the outcome with the returned ticket_id.
 *     Submit response: {"success":true, "ticket_id", "status":"pending",
 *     "amount_charged", "balance", ...}.
 *     Status response: {"success":true, "ticket_id", "status", "response",
 *     "created_at"}.
 *
 * Note the inconsistent field name Techhub itself uses: slip endpoints key
 * their success flag off `status` (a *string*, "success"/"error"); the five
 * async endpoints key it off `success` (a *boolean*). Not a typo here -
 * mirrors their actual API, see the Error Handling section of the docs.
 */

export type TechhubSlipTier = 'premium' | 'standard' | 'regular' | 'vnin';
export type TechhubBvnTier = 'premium' | 'standard';

type TechhubSlipResponse = {
  status?: string | boolean;
  success?: boolean;
  response_code?: string;
  message?: string;
  error_code?: string;
  user_data?: Record<string, unknown>;
  pdf_base64?: string;
  pdf_url?: string;
  slip_url?: string;
  data?: {
    user_data?: Record<string, unknown>;
    pdf_base64?: string;
    pdf_url?: string;
    slip_url?: string;
    [key: string]: unknown;
  };
};

type TechhubAsyncSubmitResponse = {
  success?: boolean;
  message?: string;
  transaction_id?: string;
  ticket_id?: string;
  status?: string;
  amount_charged?: number;
  balance?: number;
};

type TechhubAsyncStatusResponse = {
  success?: boolean;
  message?: string;
  ticket_id?: string;
  status?: string;
  response?: Record<string, unknown> | null;
  created_at?: string;
};

export type TechhubSlipResult = {
  ok: boolean;
  providerRef?: string;
  /** True only when the provider is still processing; callers retain the
   * debit only when providerRef contains a provider-issued ticket ID. */
  pending?: boolean;
  message: string;
  userData?: Record<string, unknown>;
  pdfBase64?: string;
  pdfUrl?: string;
  raw: unknown;
};

export type TechhubDataVerifyResult = {
  ok: boolean;
  message: string;
  responseCode?: string;
  data?: Record<string, unknown>;
  raw: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function firstNonEmptyString(records: Array<Record<string, unknown> | undefined>, keys: string[]) {
  const normalise = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const record of records) {
    if (!record) continue;
    for (const key of keys) {
      const direct = record[key];
      const actualKey = typeof direct === 'string'
        ? key
        : Object.keys(record).find((candidate) => normalise(candidate) === normalise(key));
      const value = actualKey ? record[actualKey] : undefined;
      if (typeof value === 'string' && value.trim().length > 0) return value.trim();
    }
  }
  return undefined;
}

function stringValue(records: Array<Record<string, unknown> | undefined>, keys: string[]) {
  return firstNonEmptyString(records, keys);
}

function personalInfoFields(data: Record<string, unknown> | undefined, fallback: Record<string, unknown>, outer: Array<Record<string, unknown> | undefined> = []): IdentitySlipField[] {
  const records = [data, ...outer, fallback];
  const addresses = records.flatMap((record) => [record?.address, record?.residence])
    .filter((value): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value));
  const allRecords = [...records, ...addresses];
  const residence = [
    stringValue(allRecords, ['residence_AdressLine1', 'residence_address', 'addressLine', 'address_line', 'address']),
    stringValue(allRecords, ['residence_lga', 'lga', 'localGovernment']),
    stringValue(allRecords, ['residence_state', 'state'])
  ].filter(Boolean).join(', ');
  const fields: IdentitySlipField[] = [
    { label: 'National Identification Number (NIN)', value: stringValue(allRecords, ['nin', 'idNumber', 'id_number']) },
    { label: 'Tracking ID', value: stringValue(allRecords, ['trackingId', 'tracking_id', 'trackingid']) },
    { label: 'First Name', value: stringValue(allRecords, ['firstName', 'first_name', 'firstname', 'givenName', 'forename', 'fname']) },
    { label: 'Middle Name', value: stringValue(allRecords, ['middleName', 'middle_name', 'middlename', 'otherNames', 'middleNames']) },
    { label: 'Last Name', value: stringValue(allRecords, ['lastName', 'last_name', 'surname', 'lastname', 'familyName', 'lname']) },
    { label: 'Maiden Name', value: stringValue(allRecords, ['maidenName', 'maiden_name', 'maidenname']) },
    { label: 'Phone Number', value: stringValue(allRecords, ['phoneNumber', 'phone', 'mobile', 'mobileNumber', 'telephoneno']) },
    { label: 'Date of Birth', value: stringValue(allRecords, ['dateOfBirth', 'date_of_birth', 'birthdate', 'birthday', 'dob']) },
    { label: 'Gender', value: stringValue(allRecords, ['gender', 'sex']) },
    { label: 'Residence', value: residence || undefined }
  ];
  return fields;
}

function previewData(fields: IdentitySlipField[], photo?: string): Record<string, string> {
  const result = Object.fromEntries(fields.filter((field): field is IdentitySlipField & { value: string } => typeof field.value === 'string' && field.value.trim() !== '').map((field) => [field.label, field.value]));
  if (photo) result.photo = photo;
  return result;
}

// Enough to build a meaningful slip: at least one name. Everything else
// (phone, DOB, address, photograph...) is optional and prints as N/A when the
// provider didn't send it - NIMC's own Personal Information slip leaves many
// of those blank too. Demanding more made perfectly good, already-billed
// lookups fail and get refunded while the provider had charged us.
function hasPersonalInfoFields(fields: IdentitySlipField[]) {
  const values = new Map(fields.map(({ label, value }) => [label.toLowerCase(), value?.trim() ?? '']));
  return Boolean(values.get('first name') || values.get('last name'));
}

export type TechhubAsyncSubmitResult = {
  ok: boolean;
  /** The provider accepted the request but did not return a pollable ticket. */
  pending?: boolean;
  /** The provider accepted the paid request but did not return a pollable ticket. */
  accepted?: boolean;
  ticketId?: string;
  message: string;
  raw: unknown;
};

export type TechhubAsyncStatus = 'pending' | 'success' | 'failed';

export type TechhubAsyncStatusResult = {
  ticketId: string;
  status: TechhubAsyncStatus;
  response: Record<string, unknown> | null;
  raw: unknown;
};

// Tier -> filename, exactly as documented. VNIN has no "by phone" equivalent
// (frontend already reflects this - see SlipTier.availableFor in
// verification_provider.dart) and BVN only ever had two tiers.
const NIN_BY_NIN_PATH: Record<TechhubSlipTier, string> = {
  premium: 'nin_by_nin.php',
  standard: 'nin_standard_slip.php',
  regular: 'nin_regular_slip.php',
  vnin: 'vnin_slip.php'
};

const NIN_BY_PHONE_PATH: Record<Exclude<TechhubSlipTier, 'vnin'>, string> = {
  premium: 'nin_by_phone_premium.php',
  standard: 'nin_by_phone_standard.php',
  regular: 'nin_by_phone_regular.php'
};

// BVN Slip endpoint filenames from Techhub's current API documentation.
const BVN_SLIP_PATH: Record<TechhubBvnTier, string> = {
  premium: 'bvn_premium_slip.php',
  standard: 'bvn_full_details_slip.php'
};

function mockPdfBase64() {
  // Not a real PDF - just enough for MOCK_TECHHUB=true dev/staging runs to
  // exercise the save/share/print code paths without a live Techhub key.
  return Buffer.from('%PDF-1.4\n% MAJOR DATA-LINK mock slip - MOCK_TECHHUB is on\n').toString('base64');
}

type SlipTransport = 'json' | 'form' | 'form_query';
const ALL_TRANSPORTS: SlipTransport[] = ['json', 'form', 'form_query'];
// Remembers, per endpoint path, which transport Techhub actually accepted.
const preferredTransport = new Map<string, SlipTransport>();
// Same idea for the request-field spelling (index into the endpoint's body variants).
const preferredVariant = new Map<string, number>();

/**
 * Techhub's NIN-by-phone endpoints have answered "Missing parameter" to a body
 * holding only `phone`, while their BVN Retrieval endpoint documents the same
 * value as `phone_number`. A "missing parameter" answer proves nothing was
 * processed or billed, so it is safe to retry the same lookup under the other
 * spelling. `phone` stays first (the documented name); the combined variant is
 * the last resort.
 */
function phoneBodyVariants(phone: string): Record<string, unknown>[] {
  return [{ phone }, { phone_number: phone }, { phone, phone_number: phone }];
}

function providerMessageText(data: unknown): string {
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return ['message', 'error', 'msg', 'detail', 'error_message']
    .map((key) => record[key])
    .filter((value): value is string => typeof value === 'string')
    .join(' | ');
}

/**
 * True when the provider says it never saw our fields. Deliberately matches by
 * wording only (not HTTP status): Techhub has answered this with 400, 422 and
 * even 200. Never true for a success payload.
 */
function isMissingParameterResponse(status: number, data: unknown): boolean {
  const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  if (record.success === true || record.response_code === '00') return false;
  const state = typeof record.status === 'string' ? record.status.toLowerCase() : record.status;
  if (state === 'success' || state === 'successful' || state === true) return false;
  const text = providerMessageText(data);
  if (!text) return false;
  return /miss(ing)?\b.*\bparam|param(eter)?s?\b.*\b(miss|required)|required\s+(field|param)|(api[_ ]?key|phone)\b.*\b(required|missing|not\s+provided|is\s+empty)/i.test(text);
}

export class TechhubService {
  private transportLadder(path: string): SlipTransport[] {
    const first = preferredTransport.get(path);
    return first ? [first, ...ALL_TRANSPORTS.filter((t) => t !== first)] : ALL_TRANSPORTS;
  }


  /** Every (field spelling x transport) combination to try, remembered winner first. */
  private attemptLadder(path: string, variantCount: number): { variant: number; transport: SlipTransport }[] {
    const firstVariant = Math.min(preferredVariant.get(path) ?? 0, variantCount - 1);
    const variantOrder = [firstVariant, ...Array.from({ length: variantCount }, (_, i) => i).filter((i) => i !== firstVariant)];
    const transports = this.transportLadder(path);
    return variantOrder.flatMap((variant) => transports.map((transport) => ({ variant, transport })));
  }

  private baseUrl() {
    return env.TECHHUB_BASE_URL.replace(/\/$/, '');
  }

  // `service` picks between two independently configured Techhub accounts
  // (e.g. one account's key dedicated to NIN, another's dedicated to BVN -
  // see the comment on TECHHUB_NIN_API_KEY/TECHHUB_BVN_API_KEY in env.ts).
  // Falls back to the single shared TECHHUB_API_KEY when the per-service
  // one isn't set, so an installation using just one Techhub account for
  // everything needs no changes.
  private apiKey(service: 'nin' | 'bvn') {
    // Railway/Heroku-style dashboards happily store "" or a pasted value with
    // surrounding quotes/newlines. `??` only falls back on null/undefined, so
    // an empty TECHHUB_NIN_API_KEY used to shadow a valid TECHHUB_API_KEY, and
    // a quoted/whitespace-padded key reached Techhub malformed.
    const clean = (value?: string) => value?.trim().replace(/^["']+|["']+$/g, '').trim() || undefined;
    const key = service === 'nin'
      ? clean(env.TECHHUB_NIN_API_KEY) ?? clean(env.TECHHUB_API_KEY)
      : clean(env.TECHHUB_BVN_API_KEY) ?? clean(env.TECHHUB_API_KEY);
    if (!key) {
      throw new ApiError(500, 'Techhub API key is not configured', 'TECHHUB_NOT_CONFIGURED');
    }
    return key;
  }

  /** Techhub's shared TIN/CAC/ID/vehicle/bank verification endpoint. */
  async dataVerify(serviceCode: string, fields: Record<string, string>): Promise<TechhubDataVerifyResult> {
    const response = await fetch(`${this.baseUrl()}/dataverify.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ api_key: this.apiKey('nin'), service: serviceCode, ...fields }),
      signal: AbortSignal.timeout(TECHHUB_REQUEST_TIMEOUT_MS)
    });
    let raw: unknown;
    try { raw = await response.json(); } catch { raw = null; }
    const record = asRecord(raw);
    const code = typeof record?.response_code === 'string' ? record.response_code : undefined;
    const message = typeof record?.message === 'string' && record.message.trim()
      ? record.message.trim()
      : response.ok ? 'The provider could not complete this verification.' : `Techhub returned HTTP ${response.status}.`;
    const payload = asRecord(record?.data) ?? record;
    return {
      ok: response.ok && record?.success === true && (code === undefined || code === '00'),
      message,
      responseCode: code,
      data: payload,
      raw
    };
  }

  // ---- Slip lookups (synchronous) ----

  async ninByNin(nin: string, tier: TechhubSlipTier) {
    return this.postSlip(NIN_BY_NIN_PATH[tier], { nin }, { service: 'nin' });
  }

  // Techhub has no "Personal Info" product. We buy their cheapest full-data
  // lookup - the REGULAR slip - and draw our own Personal Information slip
  // from its identity fields and the photograph inside its PDF (see the
  // personalInfoSlip branch in postSlip). It used to call the PREMIUM
  // endpoint, so Techhub billed and logged a premium slip for every one.
  async ninPersonalInfoByNin(nin: string) {
    return this.postSlip(NIN_BY_NIN_PATH.regular, { nin }, { personalInfoSlip: true, service: 'nin' });
  }

  async ninByPhone(phone: string, tier: Exclude<TechhubSlipTier, 'vnin'>) {
    // Techhub's published request schema is `{ api_key, phone }`, but live
    // endpoints have rejected it as "Missing parameter". Only after such a
    // rejection (which proves nothing was processed) does postSlip retry with
    // `phone_number`, then with both - see phoneBodyVariants.
    return this.postSlip(NIN_BY_PHONE_PATH[tier], { phone }, { service: 'nin', bodyVariants: phoneBodyVariants(phone) });
  }

  async ninPersonalInfoByPhone(phone: string) {
    return this.postSlip(NIN_BY_PHONE_PATH.regular, { phone }, { personalInfoSlip: true, service: 'nin', bodyVariants: phoneBodyVariants(phone) });
  }

  async ninByDemographic(params: { firstname: string; lastname: string; dob: string; gender?: string }) {
    return this.postSlip('nin_by_demo.php', params, { service: 'nin' });
  }

  async bvnSlip(bvn: string, tier: TechhubBvnTier) {
    return this.postSlip(BVN_SLIP_PATH[tier], { bvn }, { service: 'bvn' });
  }

  // `redirect: 'manual'` so we can see and re-issue a 3xx ourselves. Node's
  // fetch (undici), by default (`redirect: 'follow'`), would otherwise
  // convert a POST into a GET and drop the request body on a 301/302 - the
  // WHATWG fetch spec's legacy-browser-compatible behaviour. Techhub's shared
  // hosting redirecting the bare host to "www." (see TECHHUB_BASE_URL's
  // comment in env.ts) turned every such request into a bodyless GET, which
  // the upstream PHP script reported as "missing required parameters" even
  // though api_key/phone were sent correctly. Re-POSTing to the redirect
  // target preserves the method and body so this class of bug can't recur
  // even if a base-URL env override drifts from the documented host again.
  private async requestSlip(path: string, payload: Record<string, unknown>, transport: SlipTransport = 'json'): Promise<Response> {
    const fields = Object.entries(payload)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key, String(value)] as [string, string]);
    const form = new URLSearchParams(fields).toString();
    const body = transport === 'json' ? JSON.stringify(Object.fromEntries(fields)) : form;
    const headers = {
      'Content-Type': transport === 'json' ? 'application/json' : 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      // Some shared-hosting WAFs (mod_security) drop or mangle bodies from
      // anonymous/default client user-agents.
      'User-Agent': 'MajorDataLink/1.0 (+https://majordatalink.com)'
    };
    // 'form_query' also mirrors the fields into the query string so scripts
    // that read $_GET / $_REQUEST instead of $_POST still see them.
    const requestUrl = `${this.baseUrl()}/${path}${transport === 'form_query' ? `?${form}` : ''}`;
    const response = await fetch(requestUrl, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TECHHUB_REQUEST_TIMEOUT_MS)
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        console.error(`[techhub] redirect (${response.status}) from ${path} had no Location header`);
        return response;
      }
      const redirectUrl = new URL(location, requestUrl).toString();
      // Never log the full URL: in 'form_query' mode it carries the api_key.
      console.warn(`[techhub] following redirect for ${path} -> ${new URL(redirectUrl).origin} (preserving POST + body)`);
      return fetch(redirectUrl, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TECHHUB_REQUEST_TIMEOUT_MS)
      });
    }

    return response;
  }

  private async postSlip(path: string, body: Record<string, unknown>, options: { personalInfoSlip?: boolean; service: 'nin' | 'bvn'; bodyVariants?: Record<string, unknown>[] }): Promise<TechhubSlipResult> {
    const startedAt = Date.now();
    if (env.MOCK_TECHHUB) {
      const userData = { first_name: 'JOHN', last_name: 'DOE', gender: 'MALE', ...body };
      if (options?.personalInfoSlip) {
        const fields = personalInfoFields(userData, body);
        if (!hasPersonalInfoFields(fields)) {
          return { ok: false, message: 'The provider did not return enough identity details to prepare a Personal Info slip. No charge was made.', raw: { mock: true } };
        }
        const pdfBase64 = await renderPersonalInformationSlipPdf({ title: 'NIN Slip', subtitle: 'Identity details', fields, issuedAt: new Date() });
        return { ok: true, message: 'Personal information slip generated (mock)', userData: previewData(fields), pdfBase64, raw: { mock: true } };
      }
      return {
        ok: true,
        message: 'PDF generated successfully (mock)',
        userData,
        pdfBase64: mockPdfBase64(),
        raw: { mock: true }
      };
    }

    const apiKey = this.apiKey(options.service);
    let response: Response;
    let data: TechhubSlipResponse;
    try {
      // Techhub documents JSON, but several live PHP endpoints read only
      // $_POST (form body) or $_REQUEST (query string) and answer with a
      // "missing parameter" error for an otherwise valid JSON request. That
      // answer proves nothing was processed, so walking down the ladder is
      // safe and cannot double-bill (the wallet debit lives outside this
      // transport method). The ladder is field-spelling x transport; the first
      // combination the endpoint accepts is remembered so later calls skip the
      // failed attempts.
      const variants = options.bodyVariants?.length ? options.bodyVariants : [body];
      const attempts = this.attemptLadder(path, variants.length);
      response = undefined as unknown as Response;
      data = {} as TechhubSlipResponse;
      for (const { variant, transport } of attempts) {
        response = await this.requestSlip(path, { api_key: apiKey, ...variants[variant] }, transport);
        data = (await response.json().catch(() => ({}))) as TechhubSlipResponse;
        if (!isMissingParameterResponse(response.status, data)) {
          preferredTransport.set(path, transport);
          preferredVariant.set(path, variant);
          break;
        }
        console.warn(`[techhub] ${transport} body rejected as missing parameters (path=${path}, http=${response.status}, fields=${Object.keys(variants[variant]).join(',')}, provider_message=${JSON.stringify(providerMessageText(data))})`);
      }
    } catch (error) {
      console.error(`[techhub] network error calling ${path}:`, error);
      // A timeout/reset does not prove that Techhub did not process the POST.
      // Refunding here allowed the partner to retry while Techhub had already
      // completed and billed the first request.
      return { ok: false, pending: true, message: 'The provider response is uncertain. The request is being held for status reconciliation.', raw: null };
    }

    // Techhub has returned both "success" and "successful" from its
    // dashboard/API over time.  Treat either spelling (and a boolean
    // `success: true`) as a completed, chargeable request.  A mismatch here
    // used to trigger a wallet refund even when Techhub had already produced
    // and charged for a Premium slip.
    // Techhub has returned its completed status at several envelope depths
    // (`data.status`, `response.status`, `result.status`, and nested payloads).
    // The API dashboard records these as successful even when the outer JSON
    // only says `success: true`; inspect all provider objects before treating
    // an already-billed lookup as uncertain and sending the user to support.
    const responseRecords = collectObjects(data);
    const isSuccess = responseRecords.some((record) => {
      const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : record.status;
      const responseCode = typeof record.response_code === 'string' ? record.response_code.trim() : record.response_code;
      const successFlag = record.success === true || (typeof record.success === 'string' && /^(?:true|1|yes|success|successful)$/i.test(record.success.trim()));
      return successFlag || status === true || status === 'success' || status === 'successful' || status === 'complete' || status === 'completed' || responseCode === '00';
    });
    const providerStatus = typeof data.status === 'string' ? data.status.trim().toLowerCase() : data.status;

    const providerMessages = responseRecords
      .flatMap((record) => ['message', 'error', 'error_message', 'description', 'detail'].map((key) => record[key]))
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    const failureMessage = providerMessages.join(' ').toLowerCase();
    const failureStates = new Set(['error', 'failed', 'failure', 'rejected', 'declined', 'unsuccessful', 'not_found', 'not found']);
    const nestedFailure = responseRecords.some((record) => {
      const status = typeof record.status === 'string' ? record.status.trim().toLowerCase() : record.status;
      const state = typeof record.state === 'string' ? record.state.trim().toLowerCase() : record.state;
      return record.success === false || record.error_code !== undefined || record.errorCode !== undefined ||
        (typeof status === 'string' && failureStates.has(status)) || (typeof state === 'string' && failureStates.has(state));
    });
    const lookupFailurePattern = /no\s+(?:record|data|match)\s+(?:was\s+)?found|(?:nin|bvn|record|data)\s+(?:was\s+)?not\s+found|insufficient\s+(?:(?:account|wallet)\s+)?balance|low\s+balance|balance\s+too\s+low|\b(?:error|failed|failure|rejected|declined|unsuccessful|could not be completed|unable to process|not successful)\b/;
    const knownLookupFailure = lookupFailurePattern.test(failureMessage);
    const explicitFailure = nestedFailure || knownLookupFailure ||
      (providerStatus === 'error' || providerStatus === 'failed' || data.success === false || Boolean(data.error_code)) ||
      (response.status >= 400 && response.status < 500);
    console.info('[techhub] slip response', JSON.stringify({ endpoint: path, http_status: response.status, duration_ms: Date.now() - startedAt, outcome: explicitFailure ? 'failed' : isSuccess ? 'success' : 'unconfirmed' }));

    // A few provider responses mark the envelope successful while the nested
    // lookup message says no record was found and echoes the submitted ID.
    // Treat that as a miss so fallback providers can try their own dataset.
    if (knownLookupFailure) {
      return { ok: false, message: providerMessages.find((message) => lookupFailurePattern.test(message.toLowerCase())) ?? 'The provider returned an unsuccessful verification response.', raw: data };
    }

    // An explicit provider success is authoritative even if its web server
    // returned an unusual HTTP status after completing the lookup.
    if (!isSuccess) {
      console.error(`[techhub] slip lookup failed (path=${path}, http=${response.status}):`, JSON.stringify(data));
      if (!explicitFailure) {
        return { ok: false, pending: true, message: 'The provider response is uncertain. The request is being held for status reconciliation.', raw: data };
      }
      return {
        ok: false,
        message: publicVerificationMessage(data.message, 'Your request could not be completed. Please check the details and try again.'),
        raw: data
      };
    }

    const nested = data.data;
    const nestedRecord = asRecord(nested);
    const responseRecord = asRecord((data as Record<string, unknown>).response)
      ?? asRecord((data as Record<string, unknown>).result)
      ?? asRecord(nestedRecord?.response)
      ?? asRecord(nestedRecord?.result);
    // Premium-slip responses have appeared in both shapes below:
    // { pdf_base64: ... } and { user_data: { pdf_base64: ... } }. The latter
    // must become a downloadable document, not a raw field in the UI.
    const userData = responseRecords.map((record) => asRecord(record.user_data)).find(Boolean)
      ?? responseRecords.find((record) => hasPersonalInfoFields(personalInfoFields(record, body)))
      ?? responseRecord
      ?? nestedRecord
      ?? data.user_data;
    const userDataRecord = asRecord(userData);
    const records = [...responseRecords, userDataRecord];
    // Key names have varied, so also accept any base64 PDF found anywhere in the reply.
    let pdfBase64 = firstNonEmptyString(records, ['pdf_base64', 'pdf', 'pdf_data']) ?? findEmbeddedPdf(data);
    // Some Techhub slip variants return a ready-to-download URL instead of
    // embedding the PDF.  Preserve it for the user dashboard rather than
    // showing a misleading success without a document.
    const pdfUrl = firstNonEmptyString(records, ['pdf_url', 'slip_url', 'download_url']);

    if (options?.personalInfoSlip) {
      // Look through the WHOLE reply (any nesting, any key name), not just the
      // handful of places a field has appeared before.
      const fields = personalInfoFields(userDataRecord, body, [data as Record<string, unknown>, nestedRecord, responseRecord, ...collectObjects(data)]);
      const fieldsOk = hasPersonalInfoFields(fields);

      // Photograph: a base64 image anywhere in the JSON (found by its bytes, not
      // its key name) or, failing that, the largest picture inside the slip PDF.
      const jsonImage = findEmbeddedImage(data);
      let photo = jsonImage ? { base64: jsonImage.base64, format: jsonImage.format } : undefined;
      let photoSource = jsonImage ? `json:${jsonImage.key}` : 'none';
      let imagesInPdf = 0;
      if (!photo && pdfBase64) {
        const extracted = await extractPhotoFromPdf(pdfBase64);
        imagesInPdf = extracted.imagesInPdf;
        if (extracted.image) {
          photo = { base64: extracted.image.base64, format: extracted.image.format };
          photoSource = `pdf:${extracted.method}`;
        }
      }
      // Keys only (never values) so this is safe to keep in logs.
      const shape = `identity_fields=${fieldsOk ? 'ok' : 'MISSING'}, photo=${photo ? `ok(${photoSource})` : 'MISSING'}, pdf_returned=${Boolean(pdfBase64)}, images_in_pdf=${imagesInPdf}, ` +
        `response_keys=${Object.keys(data as Record<string, unknown>).join(',')}, user_data_keys=${Object.keys(userDataRecord ?? {}).join(',')}`;

      // The provider has already answered (and billed us). Whenever there is
      // anything to hand the customer, do that rather than fail and refund:
      //   1. identity details present -> our Personal Info slip, with the photo
      //      if we found one and a "no photograph" box if we did not;
      //   2. our slip could not be built -> the provider's own Regular slip PDF;
      //   3. nothing usable at all -> only then fail (and the caller refunds).
      if (fieldsOk) {
        if (!photo) console.warn(`[techhub] personal info built WITHOUT a photograph (path=${path}): ${shape}`);
        else console.info(`[techhub] personal info built from ${path}: ${shape}`);
        try {
          const generatedPdf = await renderPersonalInformationSlipPdf({ title: 'NIN Slip', subtitle: 'Identity details', fields, photo, issuedAt: new Date() });
          return {
            ok: true,
            message: publicVerificationMessage(data.message, 'Personal information slip generated successfully'),
            userData: previewData(fields, photo?.base64),
            pdfBase64: generatedPdf,
            raw: data
          };
        } catch (error) {
          console.error(`[techhub] could not render the Personal Info slip (path=${path}):`, error);
        }
      }
      if (pdfBase64 || pdfUrl) {
        console.error(`[techhub] personal info not buildable, delivering the provider's slip instead (path=${path}): ${shape}`);
        return {
          ok: true,
          message: 'Your Personal Info slip could not be prepared from the provider data, so the provider\'s Regular slip is attached instead.',
          userData: userDataRecord,
          pdfBase64,
          pdfUrl,
          raw: data
        };
      }
      console.error(`[techhub] personal info failed, nothing to deliver (path=${path}): ${shape}`);
      return { ok: false, message: 'The provider did not return enough information to prepare a Personal Info slip. Please try again later.', raw: data };
    }

    let message = publicVerificationMessage(data.message, 'Verification completed successfully');
    if (!pdfBase64 && !pdfUrl && userDataRecord) {
      const fields = personalInfoFields(userDataRecord, body, responseRecords);
      if (hasPersonalInfoFields(fields)) {
        try {
          pdfBase64 = await renderPersonalInformationSlipPdf({
            title: options.service === 'bvn' ? 'BVN Slip' : 'NIN Slip',
            subtitle: 'Verified identity details',
            fields,
            issuedAt: new Date()
          });
          message = 'Verification completed successfully. A report was generated from the verified provider details.';
        } catch (error) {
          console.error(`[techhub] could not render a report from verified identity data (path=${path}):`, error);
        }
      }
    }

    return {
      ok: true,
      message,
      userData: userDataRecord,
      pdfBase64,
      pdfUrl,
      raw: data
    };
  }

  // ---- Async services (submit + poll) ----

  async submitDelinking(nin: string, email: string) {
    return this.postAsync('delinking.php', { nin, email }, 'nin');
  }
  async checkDelinking(ticketId: string) {
    return this.getAsync('delinking.php', ticketId, 'nin');
  }

  async submitNinValidation(nin: string, validationType?: string) {
    return this.postAsync('nin_validation.php', {
      nin,
      ...(validationType ? { validation_type: validationType } : {})
    }, 'nin');
  }
  async checkNinValidation(ticketId: string) {
    return this.getAsync('nin_validation.php', ticketId, 'nin');
  }

  async submitPersonalization(trackingId: string) {
    return this.postAsync('personalization.php', { tracking_id: trackingId }, 'nin');
  }
  async checkPersonalization(ticketId: string) {
    return this.getAsync('personalization.php', ticketId, 'nin');
  }

  async submitBvnRetrieval(params: { first_name: string; last_name: string; phone_number: string }) {
    return this.postAsync('bvn_retrieval.php', params, 'bvn');
  }
  async checkBvnRetrieval(ticketId: string) {
    return this.getAsync('bvn_retrieval.php', ticketId, 'bvn');
  }

  async submitIpeClearance(
    trackingId: string,
    // Partner API clients predating the category selector still use the
    // provider's standard in-processing clearance path.
    ipeType = 'inprocessing_error'
  ) {
    return this.postAsync('ipe_clearance.php', {
      tracking_id: trackingId,
      verification_type: ipeType
    }, 'nin');
  }
  async checkIpeClearance(ticketId: string) {
    return this.getAsync('ipe_clearance.php', ticketId, 'nin');
  }

  /**
   * Returns a boolean-flagged result rather than throwing on failure -
   * mirrors provider.service.ts's normalize()/normalizeResultPin(), since
   * the caller (verification.service.ts) needs to decide whether to refund
   * the user's wallet, not just propagate an exception.
   */
  private async postAsync(path: string, body: Record<string, unknown>, service: 'nin' | 'bvn'): Promise<TechhubAsyncSubmitResult> {
    if (env.MOCK_TECHHUB) {
      return { ok: true, ticketId: `MOCK-${Date.now()}`, message: 'Request submitted successfully (mock)', raw: { mock: true } };
    }

    // Same redirect-safe request + transport ladder as the slip endpoints: a
    // bare-host -> www redirect would otherwise turn this POST into a bodyless
    // GET (Techhub then says "missing parameters"), and a "missing parameter"
    // answer proves nothing was submitted, so retrying another encoding of the
    // same body cannot create a second ticket.
    const payload = { api_key: this.apiKey(service), ...body };
    let response: Response;
    let data: TechhubAsyncSubmitResponse = {};
    try {
      response = undefined as unknown as Response;
      for (const transport of this.transportLadder(path)) {
        response = await this.requestSlip(path, payload, transport);
        data = (await response.json().catch(() => ({}))) as TechhubAsyncSubmitResponse;
        if (!isMissingParameterResponse(response.status, data)) {
          preferredTransport.set(path, transport);
          break;
        }
        console.warn(`[techhub] ${transport} body rejected as missing parameters (path=${path}, http=${response.status}, fields=${Object.keys(body).join(',')}, provider_message=${JSON.stringify(providerMessageText(data))})`);
      }
    } catch (error) {
      console.error(`[techhub] network error calling ${path}:`, error);
      return { ok: false, message: 'Could not reach the verification provider - please try again shortly', raw: null };
    }

    if (data.balance !== undefined) {
      this.recordProviderBalance(data.balance).catch((err) =>
        console.error('[techhub-balance] failed to record balance:', err)
      );
    }

    if (!response.ok || data.success !== true || !data.ticket_id) {
      console.error(`[techhub] async submit failed (path=${path}, http=${response.status}):`, JSON.stringify(data));
      return {
        ok: false,
        message: publicVerificationMessage(data.message, 'Your request could not be completed. Please check the details and try again.'),
        raw: data
      };
    }

    return { ok: true, ticketId: data.ticket_id, message: publicVerificationMessage(data.message, 'Request submitted successfully'), raw: data };
  }

  /**
   * Persists Techhub's own reported balance (returned on every async-submit
   * call — see TechhubAsyncSubmitResponse.balance above) and fires a
   * low-balance alert, same pattern and same reasoning as
   * provider.service.ts's recordProviderBalance for Alrahuz. Visible in the
   * admin panel via ProviderBalanceStatus, keyed by provider: 'techhub' so
   * it shows up alongside the existing Alrahuz row rather than overwriting
   * it. Never throws — a failure to record this must never break an actual
   * verification request.
   */
  private async recordProviderBalance(rawBalance: unknown) {
    const balance =
      typeof rawBalance === 'number'
        ? rawBalance
        : typeof rawBalance === 'string'
          ? Number(rawBalance)
          : undefined;
    if (balance === undefined || !Number.isFinite(balance)) return null;

    const status = await prisma.providerBalanceStatus.upsert({
      where: { provider: 'techhub' },
      create: { provider: 'techhub', lastKnownBalance: balance },
      update: { lastKnownBalance: balance }
    });

    if (balance >= env.TECHHUB_LOW_BALANCE_THRESHOLD) return status;

    const cooldownMs = env.TECHHUB_LOW_BALANCE_ALERT_COOLDOWN_MINUTES * 60 * 1000;
    const alreadyAlerted =
      status.lowBalanceAlertSentAt && Date.now() - status.lowBalanceAlertSentAt.getTime() < cooldownMs;
    if (alreadyAlerted) return status;

    console.error(
      `[techhub-balance] LOW BALANCE ALERT: only NGN${balance} left at Techhub ` +
        `(threshold NGN${env.TECHHUB_LOW_BALANCE_THRESHOLD}) - top up now to avoid failed verification requests.`
    );
    return prisma.providerBalanceStatus.update({
      where: { provider: 'techhub' },
      data: { lowBalanceAlertSentAt: new Date() }
    });
  }

  /**
   * Unlike submit, a failed status check IS thrown as an ApiError - it can
   * only fail here because of a bad/unknown ticket_id or a transient
   * provider error, neither of which involves a wallet debit/refund
   * decision, so there's nothing for the caller to conditionally do with a
   * boolean result. The route handler's express-async-errors + errorHandler
   * turns this straight into the right HTTP response.
   */
  private async getAsync(path: string, ticketId: string, service: 'nin' | 'bvn'): Promise<TechhubAsyncStatusResult> {
    if (env.MOCK_TECHHUB) {
      return {
        ticketId,
        status: 'success',
        response: { note: 'Auto-approved - MOCK_TECHHUB is on' },
        raw: { mock: true }
      };
    }

    const url = new URL(`${this.baseUrl()}/${path}`);
    url.searchParams.set('api_key', this.apiKey(service));
    url.searchParams.set('ticket_id', ticketId);

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(TECHHUB_REQUEST_TIMEOUT_MS)
      });
    } catch (error) {
      console.error(`[techhub] network error checking ${path} (ticket=${ticketId}):`, error);
      throw new ApiError(502, 'Could not reach the verification provider - please try again shortly', 'TECHHUB_UNREACHABLE');
    }

    const data = (await response.json().catch(() => ({}))) as TechhubAsyncStatusResponse;

    if (response.status === 404) {
      throw new ApiError(404, 'Unknown ticket_id', 'TICKET_NOT_FOUND');
    }
    if (!response.ok) {
      console.error(`[techhub] status check failed (path=${path}, ticket=${ticketId}, http=${response.status}):`, JSON.stringify(data));
      throw new ApiError(502, publicVerificationMessage(data.message, 'We could not check your request status. Please try again shortly.'), 'TECHHUB_STATUS_FAILED');
    }

    const providerStatus = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';
    const status: TechhubAsyncStatus = ['success', 'successful', 'complete', 'completed', 'resolved'].includes(providerStatus)
      ? 'success'
      : ['failed', 'failure', 'rejected', 'declined', 'cancelled', 'canceled'].includes(providerStatus)
        ? 'failed'
        : 'pending';
    return { ticketId: data.ticket_id ?? ticketId, status, response: data.response ?? null, raw: data };
  }
}

export const techhubService = new TechhubService();
