import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  calls: [] as string[],
  outcomes: {} as Record<string, unknown>,
  price: { provider: 'techhub' as string, unitPrice: 120, label: 'NIN Slip', providerCostKobo: 12000n },
  getVerificationPrice: vi.fn(),
  debit: vi.fn(), complete: vi.fn(), reverse: vi.fn(), update: vi.fn()
}));

vi.mock('@prisma/client', () => ({
  Prisma: {},
  TransactionStatus: { PENDING: 'PENDING', SUCCESS: 'SUCCESS', FAILED: 'FAILED' },
  TransactionType: { NIN_VERIFICATION: 'NIN_VERIFICATION', BVN_VERIFICATION: 'BVN_VERIFICATION', IDENTITY_SERVICE_REQUEST: 'IDENTITY_SERVICE_REQUEST' }
}));
vi.mock('../../config/env.js', () => ({ env: { ABJIKTECH_API_KEY: 'k', FRANCEVERIFIED_API_KEY: 'k', HUBBU_API_KEY: 'k' } }));
vi.mock('../../lib/prisma.js', () => ({ prisma: { partnerTransaction: { update: m.update } } }));
vi.mock('../verification.service.js', () => ({ getVerificationPrice: m.getVerificationPrice }));
vi.mock('../partner-wallet.service.js', () => ({ debitPartnerWallet: m.debit, completePartnerPurchase: m.complete, reversePartnerPurchase: m.reverse }));
vi.mock('../partner-reconciliation.service.js', () => ({ flagPartnerPendingReconciliation: vi.fn() }));
const provider = (name: string) => vi.fn(async () => { m.calls.push(name); return m.outcomes[name] ?? { ok: false, message: `${name}: no record` }; });
vi.mock('../techhub.service.js', () => ({ techhubService: new Proxy({}, { get: () => provider('techhub') }) }));
vi.mock('../abjiktech.service.js', () => ({ abjikTechService: new Proxy({}, { get: () => provider('abjiktech') }), abjikTicketService: {} }));
vi.mock('../hubbu.service.js', () => ({ hubbuIsConfigured: () => true, hubbuService: new Proxy({}, { get: () => provider('hubbu') }) }));
vi.mock('../franceverified-slip-adapter.service.js', () => ({ franceverifiedSlipAdapter: new Proxy({}, { get: () => provider('franceverified') }) }));
vi.mock('../monnify-verification.service.js', () => ({ monnifyVerificationService: new Proxy({}, { get: () => provider('monnify') }) }));
vi.mock('../franceverified-nin-validation-adapter.service.js', () => ({ submitNinValidationFV: vi.fn(), checkNinValidationFV: vi.fn() }));
vi.mock('../franceverified-ipe-adapter.service.js', () => ({ checkIpeClearanceFV: vi.fn(), submitIpeClearanceFV: vi.fn() }));
vi.mock('../../middleware/error.js', () => ({ ApiError: class extends Error {} }));
vi.mock('../../lib/pii.js', () => ({ sealPII: (v: unknown) => v, openPII: () => undefined, mergeSealedPII: (_a: unknown, b: unknown) => b }));

import { partnerVerification, PARTNER_LOOKUP_ORDER } from '../partner-verification.service.js';

const outcomes = m.outcomes;
const OK = { ok: true, message: 'done', userData: { first_name: 'AMINA' }, pdfBase64: 'JVBERi0x' };

beforeEach(() => {
  vi.clearAllMocks();
  m.calls.length = 0;
  for (const k of Object.keys(outcomes)) delete outcomes[k];
  m.price.provider = 'techhub';
  m.getVerificationPrice.mockResolvedValue(m.price);
  m.debit.mockResolvedValue({ reused: false, transaction: { id: 't1', reference: 'REF1', status: 'PENDING', amountKobo: 12000n, balanceAfterKobo: 88000n, metadata: {} } });
  m.complete.mockResolvedValue({ reference: 'REF1', balanceAfterKobo: 88000n, status: 'SUCCESS' });
  m.reverse.mockResolvedValue({ reference: 'REF1', balanceAfterKobo: 100000n });
});

describe('partner lookup provider order: Techhub, AbjikTech, Hubbu, FranceVerified', () => {
  it('is declared once, in that order', () => {
    expect([...PARTNER_LOOKUP_ORDER]).toEqual(['techhub', 'verifyplatform', 'abjiktech', 'hubbu', 'franceverified']);
  });

  for (const [name, run] of [
    ['by NIN', () => partnerVerification.ninByNin('p1', '12345678901', 'standard', 'idem-1')],
    ['by NIN (v2 price)', () => partnerVerification.ninByNin('p1', '12345678901', 'standard', 'idem-2', 'v2')],
    ['by phone (no version)', () => partnerVerification.ninByPhone('p1', '08012345678', 'standard', 'idem-3')],
    ['by phone v1', () => partnerVerification.ninByPhone('p1', '08012345678', 'standard', 'idem-4', false, 'v1')],
    ['by phone v2', () => partnerVerification.ninByPhone('p1', '08012345678', 'standard', 'idem-5', false, 'v2')],
    ['by phone v3', () => partnerVerification.ninByPhone('p1', '08012345678', 'standard', 'idem-6', false, 'v3')],
    ['by phone v4', () => partnerVerification.ninByPhone('p1', '08012345678', 'standard', 'idem-7', false, 'v4')],
    ['demographic', () => partnerVerification.ninByDemographic('p1', { firstname: 'A', lastname: 'B', dob: '1990-01-01' }, 'idem-8')],
    ['BVN slip', () => partnerVerification.bvnSlip('p1', '12345678901', 'standard', 'idem-9')]
  ] as const) {
    it(`${name}: after each confirmed failure asks Techhub, AbjikTech, Hubbu, then FranceVerified`, async () => {
      const r = await run();
      expect(m.calls).toEqual(['techhub', 'abjiktech', 'hubbu', 'franceverified']);
      expect(r).toMatchObject({ status: false });
      expect(m.reverse).toHaveBeenCalledTimes(1); // all four failed: partner refunded once
    });
  }

  it('stops at Hubbu when Hubbu succeeds, so FranceVerified is never called', async () => {
    outcomes.hubbu = OK;
    const r = await partnerVerification.ninByNin('p1', '12345678901', 'standard', 'idem-10');
    expect(m.calls).toEqual(['techhub', 'abjiktech', 'hubbu']);
    expect(r).toMatchObject({ status: true });
    // the purchase is recorded against the provider that actually fulfilled it
    expect(m.complete).toHaveBeenCalledTimes(1);
    expect(m.complete.mock.calls[0].slice(0, 2)).toEqual(['t1', 'hubbu']);
  });

  it('FranceVerified is the last resort and fulfils when it is the only one that finds the record', async () => {
    outcomes.franceverified = OK;
    const r = await partnerVerification.ninByPhone('p1', '08012345678', 'premium', 'idem-11', false, 'v4');
    expect(m.calls).toEqual(['techhub', 'abjiktech', 'hubbu', 'franceverified']);
    expect(r).toMatchObject({ status: true });
  });

  it('a managed service pointed at Hubbu by the admin asks Hubbu first, then the usual order', async () => {
    m.price.provider = 'hubbu';
    await partnerVerification.ninByPhone('p1', '08012345678', 'standard', 'idem-12');
    expect(m.calls).toEqual(['hubbu', 'techhub', 'abjiktech', 'franceverified']);
  });
});
