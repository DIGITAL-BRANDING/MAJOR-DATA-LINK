import { nanoid } from 'nanoid';
import { renderIdentitySlipPdf, renderPersonalInformationSlipPdf, type IdentitySlipField } from '../lib/render-identity-slip-pdf.js';
import type { TechhubSlipResult } from './techhub.service.js';

/**
 * Only the legacy Personal Info and Basic products may use our adapter when a
 * provider returns verified fields but has no matching downloadable slip.
 * Native provider PDFs are passed through before this adapter is considered.
 */
export async function adaptUnsupportedSlip(service: string, provider: string, result: TechhubSlipResult): Promise<TechhubSlipResult> {
  if (result.ok !== true) return result;
  const personal = service === 'NIN_PERSONAL_INFO_SLIP' || service === 'NIN_PHONE_PERSONAL_INFO_SLIP';
  const basic = service === 'NIN_SLIP_BASIC';
  if (!personal && !basic) {
    return result.pdfBase64 || result.pdfUrl
      ? result
      : {
          ...result,
          ok: false,
          // The provider reported success and may already have charged us.
          // Stop fallback here to avoid paying a second provider for the same
          // lookup; the caller refunds the customer and logs the provider ref.
          pending: result.ok === true,
          stopFallback: result.ok === true,
          message: result.ok === true
            ? `${provider} confirmed the verification but the original slip was not returned. The request has been stopped to prevent a second provider charge; support will review the provider result.`
            : `${provider} did not return its original downloadable slip.`
        };
  }
  // These providers have native Basic endpoints. Keep their PDFs untouched.
  if (basic && (provider === 'hkverify' || provider === 'verifyplatform') && (result.pdfBase64 || result.pdfUrl)) return result;

  const data = result.userData ?? {};
  const fields: IdentitySlipField[] = Object.entries(data)
    .filter(([key, value]) => key.toLowerCase() !== 'photo' && value !== null && value !== undefined && String(value).trim())
    .map(([key, value]) => ({ label: key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), value: String(value) }));
  if (!fields.length) return { ...result, ok: false, pending: false, message: `${provider} did not return enough identity details to prepare this slip.` };

  const photoValue = data.photo;
  const photoText = typeof photoValue === 'string' ? photoValue : undefined;
  const photoMatch = photoText?.match(/^(?:data:image\/(png|jpe?g);base64,)?([A-Za-z0-9+/=]+)$/i);
  const photo = photoMatch ? { base64: photoMatch[2], format: photoMatch[1]?.toLowerCase() === 'png' ? 'png' as const : 'jpeg' as const } : undefined;
  const pdfBase64 = personal
    ? await renderPersonalInformationSlipPdf({ title: 'NIN Slip', subtitle: 'Identity details', fields, photo, issuedAt: new Date() })
    : await renderIdentitySlipPdf({ title: 'NIN Slip', subtitle: 'Basic identity details', reference: `BASIC-${nanoid(10).toUpperCase()}`, fields, photo, issuedAt: new Date(), tier: 'regular' });
  return { ...result, ok: true, pdfBase64, message: personal ? 'Personal information slip prepared from provider details.' : 'Basic slip prepared from provider details.' };
}
