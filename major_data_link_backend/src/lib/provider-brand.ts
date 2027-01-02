/**
 * Customers must never learn which upstream providers K-TECH buys from.
 * This module is the single place that knows the provider brand names and
 * how to hide them. It is applied (1) to every JSON response sent to
 * customers and partners (middleware/brand-scrub.ts), which also covers text
 * already stored in the database, and (2) at the few places that build
 * non-JSON output such as PDF slips.
 *
 * Only unambiguous brand names are listed. Common first names (e.g. "Bilal")
 * are deliberately NOT matched, so a customer's own name is never rewritten.
 */
export const PUBLIC_BRAND = 'K-TECH';

const BRAND_PATTERN = [
  String.raw`techhub[\s_-]?ltd(?:\.co(?:\.ng|m)?)?`,
  String.raw`tech[\s_-]?hub`,
  String.raw`france[\s_-]?verified(?:\.com|\.ng)?`,
  String.raw`abjik[\s_-]?tech`,
  String.raw`hubbu`,
  String.raw`hk[\s_-]?verify(?:\.com|\.ng)?`,
  String.raw`verify[\s_-]?platform`,
  String.raw`alrahuz(?:[\s_-]?data)?`,
  String.raw`bilal[\s_-]?sada[\s_-]?sub`,
  String.raw`monnify`
].join('|');

// Letters, digits or an underscore on either side mean it is part of a longer
// word or of a machine identifier (TECHHUB_DATA_TIN, a price/service key the
// apps look rows up by), so leave it alone. Rewriting those broke every
// "Loading price..." lookup, because the key came back as K-TECH_DATA_TIN.
const BRAND_RE = new RegExp(String.raw`(?<![A-Za-z0-9_])(?:${BRAND_PATTERN})(?![A-Za-z0-9_])`, 'gi');
// Same names, but allowed to touch an underscore: only used for error `code` values.
const BRAND_IN_CODE_RE = new RegExp(String.raw`(?<![A-Za-z0-9])(?:${BRAND_PATTERN})(?![A-Za-z0-9])`, 'gi');
// App-internal buy-data provider keys that the customer apps themselves send and read back.
const APP_PROVIDER_KEYS = new Set(['alrahuz', 'bilalsadasub']);
// A possessive or the old "V2 - AbjikTech" style suffix reads badly once renamed, so tidy those.
const TIDY_RE = [
  [/\s*[—–-]\s*K-TECH(?=\s*[,)\]]|\s*$)/g, ''], // "NIN Verification V2 - K-TECH" -> "NIN Verification V2"
  [/\(\s*V(\d)\s*[—–-]\s*K-TECH\s*,/g, '(V$1,'], // "(V2 - K-TECH, premium)" -> "(V2, premium)"
  [/\(\s*V(\d)\s*[—–-]\s*K-TECH\s*\)/g, '(V$1)'],
  [/K-TECH(?:['’]s)/g, "K-TECH's"]
] as const;

export function scrubProviderBrand(text: string): string {
  if (!text || text.length > 20_000) return text; // never scan big blobs (base64 PDFs, images)
  BRAND_RE.lastIndex = 0;
  if (!BRAND_RE.test(text)) return text;
  BRAND_RE.lastIndex = 0;
  let out = text.replace(BRAND_RE, PUBLIC_BRAND);
  for (const [re, rep] of TIDY_RE) out = out.replace(re, rep);
  return out;
}

/** Deep copy with every string value scrubbed. Keys, numbers, dates and Buffers are left untouched. */
export function scrubProviderBrandDeep<T>(value: T, depth = 0): T {
  if (depth > 12) return value;
  if (typeof value === 'string') return scrubProviderBrand(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => scrubProviderBrandDeep(v, depth + 1)) as unknown as T;
  if (value && typeof value === 'object') {
    if (value instanceof Date || Buffer.isBuffer(value)) return value;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value; // class instances: leave to their own toJSON
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === 'string' && k === 'code' && /^[A-Z0-9_]+$/.test(v)) {
        // Error codes such as HUBBU_OUTCOME_UNKNOWN: keep them stable and machine-readable, minus the brand.
        out[k] = v.replace(BRAND_IN_CODE_RE, 'PROVIDER');
      } else if (typeof v === 'string' && k === 'provider' && APP_PROVIDER_KEYS.has(v.toLowerCase())) {
        out[k] = v;
      } else {
        out[k] = scrubProviderBrandDeep(v, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}
