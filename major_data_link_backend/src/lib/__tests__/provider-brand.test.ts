import { describe, expect, it } from 'vitest';
import { scrubProviderBrand, scrubProviderBrandDeep } from '../provider-brand.js';

describe('scrubProviderBrand', () => {
  it('replaces every provider brand, in any case or spacing', () => {
    expect(scrubProviderBrand('Techhub returned HTTP 500.')).toBe('K-TECH returned HTTP 500.');
    expect(scrubProviderBrand('TECHHUB VERIFICATION')).toBe('K-TECH VERIFICATION');
    expect(scrubProviderBrand('Tech Hub, FranceVerified, france-verified, AbjikTech, Hubbu, Monnify')).toBe('K-TECH, K-TECH, K-TECH, K-TECH, K-TECH, K-TECH');
    expect(scrubProviderBrand('Alrahuz Data and BilalSadaSub')).toBe('K-TECH and K-TECH');
    expect(scrubProviderBrand('see techhubltd.co/nin_modifications.php')).toBe('see K-TECH/nin_modifications.php');
  });

  it('tidies the old "V2 - Provider" descriptions already stored in the database', () => {
    expect(scrubProviderBrand('NIN Verification (V2 - AbjikTech, premium)')).toBe('NIN Verification (V2, premium)');
    expect(scrubProviderBrand('NIN slip by demographic details (V3 - FranceVerified)')).toBe('NIN slip by demographic details (V3)');
    expect(scrubProviderBrand('NIN Verification V4 — Hubbu')).toBe('NIN Verification V4');
    expect(scrubProviderBrand("Hubbu’s result is ready")).toBe("K-TECH’s result is ready".replace('’', "'"));
  });

  it('never touches ordinary words or customer names', () => {
    for (const text of ['Bilal Musa', 'Sunusi Usama Musa', 'Hubble telescope', 'Techhubs of Lagos'.replace('Techhubs', 'Atechhubx'), 'DANKOSHE AGRO LTD']) {
      expect(scrubProviderBrand(text)).toBe(text);
    }
  });

  it('keeps machine identifiers such as service/price keys intact', () => {
    for (const key of ['TECHHUB_DATA_TIN', 'TECHHUB_DATA_CAC_BASIC', 'TECHHUB_DATA_BANK_ACCOUNT_MATCH', 'hubbu_download_token']) {
      expect(scrubProviderBrand(key)).toBe(key);
    }
  });

  it('leaves large blobs (base64 PDFs) alone and untouched', () => {
    const blob = 'JVBERi0x'.repeat(5000) + 'techhub';
    expect(scrubProviderBrand(blob)).toBe(blob);
  });
});

describe('scrubProviderBrandDeep', () => {
  it('scrubs string values at any depth but keeps keys, numbers, dates and buffers', () => {
    const when = new Date('2026-01-01T00:00:00Z');
    const buf = Buffer.from('techhub');
    const input = {
      message: 'Techhub says no',
      data: { company_name: 'DANKOSHE AGRO LTD', source: 'FranceVerified', rows: [{ note: 'via Hubbu' }, 7, null, true] },
      createdAt: when,
      pdf: buf
    };
    const out = scrubProviderBrandDeep(input);
    expect(out.message).toBe('K-TECH says no');
    expect(out.data.company_name).toBe('DANKOSHE AGRO LTD');
    expect(out.data.source).toBe('K-TECH');
    expect(out.data.rows).toEqual([{ note: 'via K-TECH' }, 7, null, true]);
    expect(out.createdAt).toBe(when);
    expect(out.pdf).toBe(buf);
    expect(input.message).toBe('Techhub says no'); // original not mutated
  });
});

describe('scrubProviderBrandDeep - identifiers the apps depend on', () => {
  it('keeps price rows addressable by their service key', () => {
    const rows = [{ service: 'TECHHUB_DATA_CAC_BASIC', label: 'CAC Basic', unitPrice: 150, isActive: true }];
    expect(scrubProviderBrandDeep(rows)).toEqual(rows);
  });

  it('keeps service-status keys intact', () => {
    const rows = [{ service: 'TECHHUB_DATA_TCC', is_active: false }];
    expect(scrubProviderBrandDeep(rows)).toEqual(rows);
  });

  it('rewrites the brand inside error codes to PROVIDER_', () => {
    expect(scrubProviderBrandDeep({ status: false, code: 'HUBBU_OUTCOME_UNKNOWN' }).code).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expect(scrubProviderBrandDeep({ code: 'TECHHUB_UNREACHABLE' }).code).toBe('PROVIDER_UNREACHABLE');
    expect(scrubProviderBrandDeep({ code: 'PIN_INCORRECT' }).code).toBe('PIN_INCORRECT');
  });

  it('does not rewrite the buy-data provider keys the apps send and read back', () => {
    expect(scrubProviderBrandDeep({ provider: 'alrahuz' }).provider).toBe('alrahuz');
    expect(scrubProviderBrandDeep({ provider: 'bilalsadasub' }).provider).toBe('bilalsadasub');
    expect(scrubProviderBrandDeep({ note: 'via Alrahuz' }).note).toBe('via K-TECH');
  });
});
