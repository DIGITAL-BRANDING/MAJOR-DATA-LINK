import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: { VIRTUAL_ACCOUNT_FUNDING_ENABLED: true, KATPAY_INSTANT_VA_ENABLED: true,
    KATPAY_SECRET_KEY: 'secret', KATPAY_PUBLIC_KEY: 'public', KATPAY_MERCHANT_ID: 'merchant' },
  findUsers: vi.fn(), findUser: vi.fn(), updateUser: vi.fn(), findAccount: vi.fn(),
  findUniqueAccount: vi.fn(), createAccounts: vi.fn(), legacyUser: vi.fn(), partner: vi.fn(), create: vi.fn()
}));
vi.mock('../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../../lib/prisma.js', () => ({ prisma: {
  user: { findMany: mocks.findUsers, findUniqueOrThrow: mocks.findUser, updateMany: mocks.updateUser, findFirst: mocks.legacyUser },
  userVirtualAccount: { findFirst: mocks.findAccount, findUnique: mocks.findUniqueAccount, createMany: mocks.createAccounts },
  partner: { findFirst: mocks.partner }
} }));
vi.mock('../katpay.service.js', () => ({ katpayService: { createVirtualAccount: mocks.create } }));

import { provisionKatpayBatch } from '../katpay-provisioning-worker.js';
import { provisionAdditionalKatpayAccount } from '../user-virtual-account.service.js';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findUser.mockResolvedValue({ id: 'u1', accountStatus: 'ACTIVE', email: 'a@example.test', fullName: 'A User',
    phone: '08012345678', virtualAccountProvider: 'zenithpay', virtualAccountNumber: '1111111111', katpayProvisionAttempts: 1 });
  mocks.findAccount.mockResolvedValue(null);
  mocks.findUniqueAccount.mockResolvedValue(null);
  mocks.legacyUser.mockResolvedValue(null);
  mocks.partner.mockResolvedValue(null);
  mocks.updateUser.mockResolvedValue({ count: 1 });
  mocks.createAccounts.mockResolvedValue({ count: 1 });
  mocks.create.mockResolvedValue({ accounts: [{ account_number: '1234567890', account_name: 'A User', bank_name: 'Wema', status: 'active' }] });
});

describe('KatPay backfill', () => {
  it('provisions an active user with a ZenithPay account and stores KatPay separately', async () => {
    mocks.findUsers.mockResolvedValue([{ id: 'u1' }]);
    await provisionKatpayBatch();
    expect(mocks.findUsers).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ accountStatus: 'ACTIVE' }) }));
    expect(mocks.create).toHaveBeenCalledWith({ email: 'a@example.test', name: 'A User', phoneNumber: '08012345678' });
    expect(mocks.createAccounts).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ userId: 'u1', provider: 'katpay', accountNumber: '1234567890' })] }));
  });
  it('does not issue a duplicate account or call the gateway without a lease', async () => {
    mocks.findAccount.mockResolvedValueOnce({ id: 'existing' });
    expect(await provisionAdditionalKatpayAccount('u1')).toBe('existing');
    mocks.updateUser.mockResolvedValueOnce({ count: 0 });
    expect(await provisionAdditionalKatpayAccount('u2')).toBe('deferred');
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('backs off on provider failure', async () => {
    mocks.create.mockRejectedValueOnce(new Error('unavailable'));
    expect(await provisionAdditionalKatpayAccount('u1')).toBe('failed');
    expect(mocks.updateUser).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ katpayProvisionNextAt: expect.any(Date), katpayProvisionLeaseToken: null }) }));
    expect(mocks.createAccounts).not.toHaveBeenCalled();
  });
});
