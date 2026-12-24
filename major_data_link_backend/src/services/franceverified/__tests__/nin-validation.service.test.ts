import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('../client.js', () => ({ franceVerifiedPost: m.post, franceVerifiedGet: m.get }));

import { NIN_VALIDATION_TYPES, submitNinValidation } from '../nin-validation.service.js';

describe('FranceVerified NIN validation endpoint payload', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(NIN_VALIDATION_TYPES)('sends supported provider type %s unchanged to the documented endpoint', async (type) => {
    m.post.mockResolvedValue({ ok: true, message: 'accepted', data: { reference: 'FV-123' }, raw: {} });

    await submitNinValidation('12345678901', type);

    expect(m.post).toHaveBeenCalledWith('/nin/validate', { nin: '12345678901', type });
  });
});
