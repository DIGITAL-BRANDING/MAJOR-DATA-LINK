import { openPII, sealPII, type SealedPII } from './pii.js';

export const VERIFICATION_SLIP_RETENTION_MS = 48 * 60 * 60 * 1000;

const PDF_VALUE_KEYS = new Set([
  'pdf_base64', 'pdfbase64', 'pdf', 'pdf_data', 'pdfdata', 'slip_base64', 'slipbase64', 'document_base64', 'documentbase64'
]);
const PDF_URL_KEYS = new Set([
  'pdf_url', 'pdfurl', 'slip_url', 'slipurl', 'download_url', 'downloadurl', 'download_link', 'downloadlink', 'file_url', 'fileurl'
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function normalizeKey(key: string) {
  return key.replace(/[-\s]/g, '_').toLowerCase();
}

function findString(value: unknown, keys: Set<string>, depth = 0): string | undefined {
  if (depth > 12) return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findString(item, keys, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  const object = asRecord(value);
  if (!object) return undefined;
  for (const [key, child] of Object.entries(object)) {
    if (keys.has(normalizeKey(key)) && typeof child === 'string' && child.trim()) return child.trim();
  }
  for (const child of Object.values(object)) {
    const found = findString(child, keys, depth + 1);
    if (found) return found;
  }
  return undefined;
}

function findRootString(value: Record<string, unknown>, keys: Set<string>): string | undefined {
  for (const [key, child] of Object.entries(value)) {
    if (keys.has(normalizeKey(key)) && typeof child === 'string' && child.trim()) return child.trim();
  }
  return findString(value, keys);
}

/** Locate a provider document wherever an older provider response nested it. */
export function findVerificationSlipArtifact(value: unknown): { pdfBase64?: string; pdfUrl?: string } {
  const object = asRecord(value);
  if (!object) return {};
  return {
    pdfBase64: findRootString(object, PDF_VALUE_KEYS),
    pdfUrl: findRootString(object, PDF_URL_KEYS)
  };
}

/** Removes PDF bytes/links from nested provider data while keeping identity fields/photos. */
export function stripEmbeddedSlipArtifacts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripEmbeddedSlipArtifacts);
  const object = asRecord(value);
  if (!object) return value;
  const compact: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(object)) {
    const normalized = normalizeKey(key);
    if (PDF_VALUE_KEYS.has(normalized) || PDF_URL_KEYS.has(normalized)) continue;
    compact[key] = stripEmbeddedSlipArtifacts(child);
  }
  return compact;
}

export function compactVerificationSlipPii(
  existing: unknown,
  additions: Record<string, unknown> = {},
  options: { expired?: boolean } = {}
): { sealed: SealedPII; pii: Record<string, unknown> } {
  const previous = openPII<Record<string, unknown>>(existing) ?? {};
  const source = { ...previous, ...additions };
  const { pdfBase64, pdfUrl } = findVerificationSlipArtifact(source);
  const userData = asRecord(source.user_data);
  const hasNormalizedUserData = Boolean(userData && Object.keys(userData).length > 0);
  const compact: Record<string, unknown> = { ...source };

  // Keep one canonical copy of a slip. Provider payloads commonly repeat the
  // same PDF in raw, user_data, and top-level fields.
  for (const key of [...PDF_VALUE_KEYS, ...PDF_URL_KEYS]) delete compact[key];
  if (userData) compact.user_data = stripEmbeddedSlipArtifacts(userData);
  if (hasNormalizedUserData) {
    // Normalized identity data and the canonical PDF are enough for history,
    // status checks, and support; the raw response duplicated both and often
    // contained another multi-megabyte base64 PDF.
    delete compact.provider_raw_response;
    delete compact.providerRawResponse;
  } else if (compact.provider_raw_response) {
    compact.provider_raw_response = stripEmbeddedSlipArtifacts(compact.provider_raw_response);
  }

  if (!options.expired) {
    if (pdfBase64) compact.pdf_base64 = pdfBase64;
    if (pdfUrl) compact.pdf_url = pdfUrl;
  }

  return { pii: compact, sealed: sealPII(compact) };
}

export function isNinBvnVerificationSlipService(service: unknown): service is string {
  if (typeof service !== 'string') return false;
  return /^(?:NIN|BVN)_(?:VERIFICATION(?:_|$)|SLIP(?:_|$)|PHONE_SLIP(?:_|$)|PERSONAL_INFO_SLIP$|DEMOGRAPHIC(?:_|$)|VALIDATION(?:_|$)|RETRIEVAL$)/i.test(service);
}

export function verificationSlipExpiry(metadata: unknown, updatedAt: Date): Date {
  const record = asRecord(metadata);
  const expiryValue = record?.verification_slip_expires_at;
  if (typeof expiryValue === 'string') {
    const parsed = new Date(expiryValue);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date(updatedAt.getTime() + VERIFICATION_SLIP_RETENTION_MS);
}

export function isVerificationSlipExpired(metadata: unknown, updatedAt: Date, now = new Date()): boolean {
  const record = asRecord(metadata);
  if (record?.verification_slip_expired_at) return true;
  return verificationSlipExpiry(metadata, updatedAt).getTime() <= now.getTime();
}

export function compactVerificationUserData(value: Record<string, unknown> | undefined) {
  return value ? stripEmbeddedSlipArtifacts(value) as Record<string, unknown> : undefined;
}
