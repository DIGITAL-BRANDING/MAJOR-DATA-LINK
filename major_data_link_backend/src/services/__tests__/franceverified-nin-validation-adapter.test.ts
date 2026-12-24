import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ submit: vi.fn(), check: vi.fn() }));
vi.mock('../franceverified/nin-validation.service.js', () => ({
  submitNinValidation: m.submit,
  checkNinValidation: m.check
}));

import { submitNinValidationFV } from '../franceverified-nin-validation-adapter.service.js';

describe('FranceVerified validation type adapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.submit.mockResolvedValue({ ok: true, message: 'accepted', data: { reference: 'FV-123' }, raw: { status: 'success' } });
  });

  it.each([
    ['nin_validation', 'bypass_nin'],
    ['no_record', 'no_record'],
    ['bank_validation', 'bank_validation'],
    ['modification', 'modification_validation'],
    ['photo_error', 'photography_error'],
    ['v.nin_validation', 'vnin_validation'],
    ['jamb_validation', 'jamb_validation']
  ])('maps internal %s into the provider type %s', async (internalType, providerType) => {
    await expect(submitNinValidationFV('12345678901', internalType)).resolves.toMatchObject({ ok: true, ticketId: 'FV-123' });
    expect(m.submit).toHaveBeenCalledWith('12345678901', providerType);
  });

  it.each(['sim', 'update_records'])('refuses unsupported type %s without making a provider call', async (type) => {
    await expect(submitNinValidationFV('12345678901', type)).resolves.toMatchObject({ ok: false });
    expect(m.submit).not.toHaveBeenCalled();
  });
});
