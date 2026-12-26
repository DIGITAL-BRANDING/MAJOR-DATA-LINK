import { nanoid } from 'nanoid';
import { renderIdentitySlipPdf, type IdentitySlipField, type IdentitySlipTier } from '../lib/render-identity-slip-pdf.js';
import { findVerificationSlipArtifact } from '../lib/verification-slip.js';
import { verifyNin, verifyNinByPhone, verifyNinByDemographic } from './franceverified/nin.service.js';
import { verifyBvn, verifyBvnByPhone } from './franceverified/bvn.service.js';
import type { TechhubSlipResult } from './techhub.service.js';

/**
 * Adapts FranceVerified's raw JSON-only nin.service.ts/bvn.service.ts calls
 * to look exactly like a Techhub slip call (TechhubSlipResult: ok/message/
 * userData/pdfBase64/raw) by rendering the PDF ourselves from the returned
 * fields - see the "PDF vs JSON-only" decision this implements.
 *
 * Every function here returns Promise<TechhubSlipResult>, matching
 * techhubService's method signatures 1:1, so verification.service.ts's
 * dispatch can pick either { ok: () => techhubService.ninByNin(nin, tier),
 * franceverified: () => franceverifiedSlipAdapter.ninByNin(nin) } and treat
 * the result identically either way.
 *
 * Field-name mapping note: FranceVerified's /nin/verify/nin and
 * /nin/verify/phone responses use DIFFERENT casing/keys for the same thing
 * (image vs photo, nin vs idNumber, birthdate vs dateOfBirth, gender m/f vs
 * Male/Female) - each function below reads whichever key that specific
 * endpoint actually returns, per its own doc sample.
 */

function titleCaseGender(value: unknown): string | undefined {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (v === 'm' || v === 'male') return 'Male';
  if (v === 'f' || v === 'female') return 'Female';
  return typeof value === 'string' && value ? value : undefined;
}

function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  // FranceVerified masks unavailable private fields with ****. Treat those
  // as absent so neither the customer preview nor generated slip presents a
  // misleading row.
  return trimmed.length > 0 && trimmed !== '****' ? trimmed : undefined;
}

function normalizedKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** FranceVerified uses different casing and separators across endpoints. */
function firstString(source: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const direct = str(source[key]);
    if (direct) return direct;
    const normalized = normalizedKey(key);
    const match = Object.keys(source).find((candidate) => normalizedKey(candidate) === normalized);
    if (match) {
      const value = str(source[match]);
      if (value) return value;
    }
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/**
 * FranceVerified sometimes wraps identity fields in `data`, `response`, or
 * another endpoint-specific object. Pick the deepest record with the most
 * recognizable identity fields without exposing provider metadata in a slip.
 */
function identityPayload(value: unknown, depth = 0): Record<string, unknown> {
  if (depth >= 5) return asRecord(value) ?? {};
  if (Array.isArray(value)) {
    let best: Record<string, unknown> = {};
    let bestScore = 0;
    for (const child of value) {
      if (!asRecord(child)) continue;
      const candidate = identityPayload(child, depth + 1);
      const candidateScore = Object.keys(candidate).filter((key) => [
        'firstname', 'middlename', 'lastname', 'surname', 'fullname', 'name', 'bvn',
        'idnumber', 'gender', 'birthday', 'birthdate', 'dateofbirth', 'phone',
        'phonenumber', 'photo', 'image', 'nameoncard'
      ].includes(normalizedKey(key))).length;
      if (candidateScore > bestScore) {
        best = candidate;
        bestScore = candidateScore;
      }
    }
    return best;
  }
  const source = asRecord(value);
  if (!source) return {};
  const identityKeys = new Set([
    'firstname', 'middlename', 'lastname', 'surname', 'fullname', 'name', 'bvn',
    'idnumber', 'gender', 'birthday', 'birthdate', 'dateofbirth', 'phone',
    'phonenumber', 'photo', 'image', 'nameoncard'
  ]);
  const score = (record: Record<string, unknown>) => Object.keys(record)
    .reduce((total, key) => total + (identityKeys.has(normalizedKey(key)) ? 1 : 0), 0);
  let best = source;
  let bestScore = score(source);
  for (const child of Object.values(source)) {
    if (!asRecord(child) && !Array.isArray(child)) continue;
    const candidate = identityPayload(child, depth + 1);
    const candidateScore = score(candidate);
    if (candidateScore > bestScore) {
      best = candidate;
      bestScore = candidateScore;
    }
  }
  return best;
}

function embeddedPhoto(source: Record<string, unknown>): string | undefined {
  const value = firstString(source, 'image', 'photo', 'passport', 'imageBase64');
  // PDFKit accepts bytes/base64, not a remote URL. Keep a URL out of the
  // renderer so a provider-hosted photo can never break PDF generation.
  return value?.startsWith('http://') || value?.startsWith('https://') ? undefined : value;
}

/**
 * Provider schemas vary between endpoints. Only the recognised identity
 * fields are approved for a customer-facing slip and preview; provider
 * operational metadata and nested response objects stay private.
 */
function fieldsFromRaw(
  _data: Record<string, unknown>,
  preferred: IdentitySlipField[]
): IdentitySlipField[] {
  const seen = new Set<string>();
  return preferred.filter((field) => {
    const key = field.label.toLowerCase();
    if (seen.has(key) || field.value === undefined || field.value === null || field.value.trim() === '') return false;
    seen.add(key);
    return true;
  });
}

function hasPersonalInfoFields(fields: IdentitySlipField[]) {
  const values = new Map(fields.map(({ label, value }) => [label.toLowerCase(), value?.trim() ?? '']));
  // At least one name is enough; everything else is optional (see Techhub's equivalent).
  const present = (label: string) => {
    const value = values.get(label)?.toLowerCase();
    return Boolean(value) && value !== 'not returned';
  };
  return present('first name') || present('last name');
}

function previewData(fields: IdentitySlipField[], photo?: string): Record<string, string> {
  const data = Object.fromEntries(fields
    .filter((field): field is IdentitySlipField & { value: string } => typeof field.value === 'string' && field.value.trim() !== '')
    .map((field) => [field.label, field.value]));
  if (photo) data.photo = photo;
  return data;
}

function providerSlip(raw: Record<string, unknown>, fields: IdentitySlipField[], photoBase64?: string) {
  return { ...findVerificationSlipArtifact(raw), userData: previewData(fields, photoBase64) };
}

export const franceverifiedSlipAdapter = {
  async ninByNin(nin: string, tier?: IdentitySlipTier, personalInfo = false): Promise<TechhubSlipResult> {
    const result = await verifyNin(nin);
    if (!result.ok || !result.data) {
      return { ok: false, message: result.message, raw: result.raw };
    }
    const d = result.data as Record<string, unknown>;
    const reference = str(d.trackingId) ?? `FV-${Date.now()}`;
    const residence = [
      firstString(d, 'residence_AdressLine1', 'residence_address', 'addressLine', 'address_line'),
      firstString(d, 'residence_lga', 'lga', 'localGovernment'),
      firstString(d, 'residence_state', 'state')
    ].filter(Boolean).join(', ');
    const regularFields: IdentitySlipField[] = [
      { label: 'First Name', value: firstString(d, 'firstname', 'firstName') },
      { label: 'Middle Name', value: firstString(d, 'middlename', 'middleName') },
      { label: 'Surname', value: firstString(d, 'surname', 'lastName') },
      { label: 'NIN', value: firstString(d, 'nin', 'idNumber', 'id_number') ?? nin },
      { label: 'Gender', value: titleCaseGender(d.gender) },
      { label: 'Date of Birth', value: str(d.birthdate) },
      { label: 'Phone', value: str(d.telephoneno) },
      { label: 'State of Residence', value: str(d.residence_state) },
      { label: 'LGA of Residence', value: str(d.residence_lga) },
      { label: 'Address', value: str(d.residence_AdressLine1) }
    ];
    const personalInfoFields: IdentitySlipField[] = [
      { label: 'National Identification Number (NIN)', value: firstString(d, 'nin', 'idNumber', 'id_number') ?? nin },
      { label: 'First Name', value: firstString(d, 'firstname', 'firstName') },
      { label: 'Middle Name', value: firstString(d, 'middlename', 'middleName') ?? 'Not returned' },
      { label: 'Last Name', value: firstString(d, 'surname', 'lastName', 'lastname') ?? 'Not returned' },
      { label: 'Maiden Name', value: firstString(d, 'maidenName', 'maiden_name', 'maidenname') ?? 'Not returned' },
      { label: 'Gender', value: titleCaseGender(d.gender) ?? 'Not returned' },
      { label: 'Date of Birth', value: firstString(d, 'birthdate', 'dateOfBirth', 'date_of_birth', 'dob') ?? 'Not returned' },
      { label: 'Phone Number', value: firstString(d, 'telephoneno', 'phoneNumber', 'phone', 'mobile') ?? 'Not returned' },
      { label: 'Residence', value: residence || 'Not returned' }
    ];
    // The provider has already answered (and billed us): only an empty reply is a
    // failure. A missing photograph or phone number prints as N/A / a placeholder.
    if (personalInfo && !hasPersonalInfoFields(personalInfoFields)) {
      return { ok: false, message: 'The provider did not return enough identity details to prepare a Personal Info report. Please try again later.', raw: result.raw };
    }
    const fields = fieldsFromRaw(d, personalInfo ? personalInfoFields : regularFields);
    const slip = providerSlip(d, fields, embeddedPhoto(d));
    if (!slip.pdfBase64 && !slip.pdfUrl) return { ok: true, message: result.message, userData: slip.userData, raw: result.raw };
    return { ok: true, message: result.message, userData: slip.userData, pdfBase64: slip.pdfBase64, pdfUrl: slip.pdfUrl, raw: result.raw };
  },

  async ninByPhone(phone: string, tier?: IdentitySlipTier, personalInfo = false): Promise<TechhubSlipResult> {
    const result = await verifyNinByPhone(phone);
    if (!result.ok || !result.data) {
      return { ok: false, message: result.message, raw: result.raw };
    }
    const d = result.data as Record<string, unknown>;
    const address = (d.address as Record<string, unknown> | undefined) ?? {};
    const reference = str(d.trackingId) ?? `FV-${Date.now()}`;
    const fields = fieldsFromRaw(d, [
        { label: 'First Name', value: firstString(d, 'firstName', 'firstname') },
        { label: 'Middle Name', value: firstString(d, 'middleName', 'middlename') },
        { label: 'Surname', value: firstString(d, 'lastName', 'surname') },
        // The public FranceVerified phone sample does not promise a NIN.
        // Show it whenever the account returns one, but never invent it.
        { label: 'NIN', value: firstString(d, 'idNumber', 'nin', 'id_number') },
        { label: 'Gender', value: titleCaseGender(d.gender) },
        { label: 'Date of Birth', value: firstString(d, 'dateOfBirth', 'birthdate') },
        { label: 'Phone', value: firstString(d, 'mobile', 'phone', 'phoneNumber') ?? phone },
        { label: 'State', value: firstString(address, 'state') },
        { label: 'Town / LGA', value: firstString(address, 'town', 'lga', 'localGovernment') },
        { label: 'Address', value: firstString(address, 'addressLine', 'address_line', 'line1') },
        { label: 'Birth Country', value: firstString(d, 'birthCountry') },
        { label: 'Birth State', value: firstString(d, 'birthState') },
        { label: 'Birth LGA', value: firstString(d, 'birthLGA') },
        { label: 'Title', value: firstString(d, 'title') },
        { label: 'Education', value: firstString(d, 'educationallevel', 'educationalLevel') },
        { label: 'Employment Status', value: firstString(d, 'employmentstatus', 'employmentStatus') },
        { label: 'Height', value: firstString(d, 'height') },
        { label: 'Marital Status', value: firstString(d, 'maritalstatus', 'maritalStatus') }
      ]);
    const slip = providerSlip(d, fields, embeddedPhoto(d));
    if (!slip.pdfBase64 && !slip.pdfUrl) return { ok: true, message: result.message, userData: slip.userData, raw: result.raw };
    return { ok: true, message: result.message, userData: slip.userData, pdfBase64: slip.pdfBase64, pdfUrl: slip.pdfUrl, raw: result.raw };
  },

  async ninByDemographic(params: { firstname: string; lastname: string; dob: string; gender?: string }): Promise<TechhubSlipResult> {
    const result = await verifyNinByDemographic(params);
    if (!result.ok || !result.data) {
      return { ok: false, message: result.message, raw: result.raw };
    }
    const d = result.data as Record<string, unknown>;
    const fields = fieldsFromRaw(d, [
        { label: 'First Name', value: str(d.firstname ?? d.firstName) ?? params.firstname },
        { label: 'Middle Name', value: str(d.middlename ?? d.middleName) },
        { label: 'Surname', value: str(d.surname ?? d.lastName) ?? params.lastname },
        { label: 'NIN', value: str(d.nin ?? d.idNumber) },
        { label: 'Gender', value: titleCaseGender(d.gender) ?? titleCaseGender(params.gender) },
        { label: 'Date of Birth', value: str(d.birthdate ?? d.dateOfBirth) ?? params.dob }
      ]);
    const slip = providerSlip(d, fields, str(d.image ?? d.photo));
    if (!slip.pdfBase64 && !slip.pdfUrl) return { ok: true, message: result.message, userData: slip.userData, raw: result.raw };
    return { ok: true, message: result.message, userData: slip.userData, pdfBase64: slip.pdfBase64, pdfUrl: slip.pdfUrl, raw: result.raw };
  },

  async bvnSlip(bvn: string, tier?: IdentitySlipTier): Promise<TechhubSlipResult> {
    const result = await verifyBvn(bvn);
    if (!result.ok || !result.data) {
      return { ok: false, message: result.message, raw: result.raw };
    }
    const d = identityPayload(result.data);
    const returnedName = firstString(d, 'fullName', 'customerName', 'name');
    const nameParts = returnedName?.split(/\s+/).filter(Boolean) ?? [];
    const firstName = firstString(d, 'firstName', 'firstname') ?? nameParts[0];
    const lastName = firstString(d, 'lastName', 'surname', 'lastname') ?? (nameParts.length > 1 ? nameParts[nameParts.length - 1] : undefined);
    const middleName = firstString(d, 'middleName', 'middlename') ?? (nameParts.length > 2 ? nameParts.slice(1, -1).join(' ') : undefined);
    const fields = fieldsFromRaw(d, [
        { label: 'First Name', value: firstName },
        { label: 'Middle Name', value: middleName },
        { label: 'Surname', value: lastName },
        { label: 'BVN', value: firstString(d, 'bvn', 'idNumber') ?? bvn },
        { label: 'Gender', value: titleCaseGender(firstString(d, 'gender', 'sex')) },
        { label: 'Date of Birth', value: firstString(d, 'birthday', 'dateOfBirth', 'dob') },
        { label: 'Phone', value: firstString(d, 'phoneNumber', 'phone', 'mobile') },
        { label: 'Name on Card', value: firstString(d, 'nameOnCard') ?? returnedName }
      ]);
    const slip = providerSlip(d, fields, embeddedPhoto(d));
    const native = findVerificationSlipArtifact(result.raw);
    if (native.pdfBase64 || native.pdfUrl) return { ok: true, message: result.message, ...slip, ...native, raw: result.raw };
    const photo = embeddedPhoto(d);
    const photoMatch = photo?.match(/^(?:data:image\/(png|jpe?g);base64,)?([A-Za-z0-9+/=]+)$/i);
    try {
      const pdfBase64 = await renderIdentitySlipPdf({
        title: 'BVN Slip', subtitle: 'BVN identity verification',
        reference: `BVN-${nanoid(10).toUpperCase()}`, fields, issuedAt: new Date(), tier,
        photo: photoMatch ? { base64: photoMatch[2], format: photoMatch[1]?.toLowerCase() === 'png' ? 'png' : 'jpeg' } : undefined
      });
      return { ok: true, message: result.message, userData: slip.userData, pdfBase64, raw: result.raw };
    } catch (error) {
      // PDF rendering is a delivery problem, not a failed provider lookup.
      // Preserve the confirmed result so callers cannot refund a successful BVN.
      console.warn('[franceverified] BVN slip rendering failed after confirmed lookup', error instanceof Error ? error.message : 'unknown rendering error');
      return { ok: true, message: result.message, userData: slip.userData, raw: result.raw };
    }
  },

  /** FranceVerified's /bvn/verify/phone doc doesn't publish a full sample body - field names are best-effort from their "Returned Information" list; confirm against a live response and adjust if any come back empty. */
  async bvnSlipByPhone(phone: string): Promise<TechhubSlipResult> {
    const result = await verifyBvnByPhone(phone);
    if (!result.ok || !result.data) {
      return { ok: false, message: result.message, raw: result.raw };
    }
    const d = result.data as Record<string, unknown>;
    const fields = fieldsFromRaw(d, [
        { label: 'First Name', value: str(d.firstName) },
        { label: 'Middle Name', value: str(d.middleName) },
        { label: 'Surname', value: str(d.lastName) },
        { label: 'BVN', value: str(d.bvn) },
        { label: 'Date of Birth', value: str(d.birthday ?? d.dateOfBirth) },
        { label: 'Phone', value: str(d.phoneNumber) ?? phone }
      ]);
    const slip = providerSlip(d, fields, str(d.photo));
    if (!slip.pdfBase64 && !slip.pdfUrl) return { ok: true, message: result.message, userData: slip.userData, raw: result.raw };
    return { ok: true, message: result.message, userData: slip.userData, pdfBase64: slip.pdfBase64, pdfUrl: slip.pdfUrl, raw: result.raw };
  }
};
