import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();
beforeEach(() => {
  vi.resetModules();
  process.env.FRANCEVERIFIED_API_KEY = 'test-key';
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

const bvn = '12345678901';
const identity = {
  bvn, firstName: 'TEST', middleName: 'EXAMPLE', lastName: 'PERSON',
  gender: 'Male', birthday: '2000-09-23', photo: '/9j/invalid-image',
  nameOnCard: 'TEST EXAMPLE PERSON', phoneNumber: '08012345678', phoneNumber2: ''
};
async function lookup(body: unknown) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
  const { franceverifiedSlipAdapter } = await import('../franceverified-slip-adapter.service.js');
  return franceverifiedSlipAdapter.bvnSlip(bvn, 'standard');
}

describe('FranceVerified BVN slips', () => {
  it('renders the documented JSON response without a provider PDF or a second lookup', async () => {
    const result = await lookup({ status: 'success', message: 'Validation Successful', data: identity, meta: { amount: 200 } });
    expect(result.ok).toBe(true);
    expect(result.userData).toMatchObject({ BVN: bvn, 'First Name': 'TEST', Surname: 'PERSON', Phone: '08012345678' });
    expect(Buffer.from(result.pdfBase64!, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/bvn/verify/bvn');
  });

  it('handles nested snake-case fields and numeric identifiers', async () => {
    const result = await lookup({ status: 'success', data: { result: [{ bvn: Number(bvn), first_name: 'TEST', last_name: 'PERSON', date_of_birth: '2000-01-01' }] } });
    expect(result.ok).toBe(true);
    expect(result.userData).toMatchObject({ BVN: bvn, 'First Name': 'TEST', Surname: 'PERSON', 'Date of Birth': '2000-01-01' });
    expect(result.pdfBase64).toBeTruthy();
  });

  it('holds a confirmed but incomplete or mismatched response for review without a second paid lookup', async () => {
    for (const data of [{ bvn }, { ...identity, bvn: '99999999999' }]) {
      fetchMock.mockClear();
      const result = await lookup({ status: 'success', data });
      expect(result).toMatchObject({ ok: false, pending: true, stopFallback: true });
      expect(result.pdfBase64).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('does not turn an explicit provider failure into a successful slip', async () => {
    const result = await lookup({ status: 'error', message: 'No record found', data: {} });
    expect(result.ok).toBe(false);
    expect(result.pdfBase64).toBeUndefined();
  });
});
