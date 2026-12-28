import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { katpayService } from './katpay.service.js';
import { ApiError } from '../middleware/error.js';
import { randomUUID } from 'node:crypto';

type PrimaryAccount = {
  virtualAccountNumber: string | null;
  virtualAccountBank: string | null;
  virtualAccountName: string | null;
  virtualAccountProvider: string | null;
};

const retryDelay = 5 * 60_000;
const leaseDuration = 90_000;
export type KatpayProvisionResult = 'created' | 'existing' | 'deferred' | 'failed' | 'disabled';
const inFlightResults = new Map<string, Promise<KatpayProvisionResult>>();
let gatewayCooldownUntil = 0;

export function katpayProvisioningEnabled() {
  return Boolean(env.VIRTUAL_ACCOUNT_FUNDING_ENABLED && env.KATPAY_INSTANT_VA_ENABLED &&
    env.KATPAY_SECRET_KEY?.trim() && env.KATPAY_PUBLIC_KEY?.trim() && env.KATPAY_MERCHANT_ID?.trim());
}

export function katpayGatewayCoolingDown() {
  return Date.now() < gatewayCooldownUntil;
}

export async function userFundingAccounts(userId: string, primary: PrimaryAccount) {
  if (!env.VIRTUAL_ACCOUNT_FUNDING_ENABLED) return [];
  const extra = await prisma.userVirtualAccount.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' }
  });
  const accounts = [
    ...(primary.virtualAccountNumber ? [{
      provider: primary.virtualAccountProvider ?? 'paystack',
      account_number: primary.virtualAccountNumber,
      bank_name: primary.virtualAccountBank,
      account_name: primary.virtualAccountName
    }] : []),
    ...extra.map((account) => ({
      provider: account.provider,
      account_number: account.accountNumber,
      bank_name: account.bankName,
      account_name: account.accountName
    }))
  ];
  const seen = new Set<string>();
  return accounts.filter((account) => {
    const key = account.provider + ':' + account.account_number;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => {
    const rank = (provider: string) => provider === 'zenithpay' ? 0 : provider === 'katpay' ? 1 : 2;
    return rank(a.provider) - rank(b.provider);
  });
}

/** Best effort. Existing primary accounts remain available even when KatPay is down. */
export async function provisionAdditionalKatpayAccount(userId: string): Promise<KatpayProvisionResult> {
  if (!katpayProvisioningEnabled()) return 'disabled';
  if (katpayGatewayCoolingDown()) return 'deferred';
  const pending = inFlightResults.get(userId);
  if (pending) return pending;
  const work = (async (): Promise<KatpayProvisionResult> => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.accountStatus !== 'ACTIVE') return 'deferred';
    if (user.virtualAccountProvider === 'katpay' && user.virtualAccountNumber) return 'existing';
    const existing = await prisma.userVirtualAccount.findFirst({ where: { userId, provider: 'katpay' } });
    if (existing) return 'existing';
    // A database lease also protects against concurrent requests and multiple replicas.
    const token = randomUUID();
    const now = new Date();
    const claimed = await prisma.user.updateMany({
      where: { id: userId, accountStatus: 'ACTIVE',
        AND: [
          { OR: [{ katpayProvisionNextAt: null }, { katpayProvisionNextAt: { lte: now } }] },
          { OR: [{ katpayProvisionLeaseUntil: null }, { katpayProvisionLeaseUntil: { lte: now } }] }
        ] },
      data: { katpayProvisionLeaseToken: token, katpayProvisionLeaseUntil: new Date(now.getTime() + leaseDuration),
        katpayProvisionAttempts: { increment: 1 } }
    });
    if (!claimed.count) return 'deferred';
    let completed = false;
    try {
    const result = await katpayService.createVirtualAccount({
      email: user.email, name: user.fullName, phoneNumber: user.phone
    });
    const issued = result.accounts?.length ? result.accounts : [result];
    const accounts = issued.filter((account) =>
      (!account.status || account.status.toLowerCase() === 'active') &&
      /^\d{10}$/.test(String(account.account_number)) &&
      typeof account.bank_name === 'string' && !!account.bank_name.trim() &&
      typeof account.account_name === 'string' && !!account.account_name.trim()
    );
    if (!accounts.length) throw new Error('No active KatPay account returned');
    let saved = 0;
    for (const account of accounts) {
      const number = String(account.account_number).trim();
      // Check legacy accounts too, since they predate the additional accounts table.
      const [legacy, partner, stored] = await Promise.all([
        prisma.user.findFirst({ where: { virtualAccountNumber: number }, select: { id: true } }),
        prisma.partner.findFirst({ where: { virtualAccountNumber: number }, select: { id: true } }),
        prisma.userVirtualAccount.findUnique({ where: { provider_accountNumber: { provider: 'katpay', accountNumber: number } } })
      ]);
      if ((legacy && legacy.id !== userId) || partner || (stored && stored.userId !== userId)) {
        console.error('[katpay] account ownership conflict; account not added', { userId });
        continue;
      }
      const result = await prisma.userVirtualAccount.createMany({
        data: [{ userId, provider: 'katpay', accountNumber: number, bankName: account.bank_name.trim(), accountName: account.account_name.trim() }],
        skipDuplicates: true
      });
      saved += result.count;
    }
    completed = saved > 0;
    return completed ? 'created' : 'failed';
    } finally {
      // On failure, back off across restarts. KatPay documents repeated creation
      // for the same customer as returning the existing accounts.
      const attempts = (await prisma.user.findUniqueOrThrow({ where: { id: userId },
        select: { katpayProvisionAttempts: true } })).katpayProvisionAttempts;
      await prisma.user.updateMany({ where: { id: userId, katpayProvisionLeaseToken: token }, data: {
        katpayProvisionLeaseToken: null, katpayProvisionLeaseUntil: null,
        katpayProvisionNextAt: completed ? null : new Date(Date.now() + Math.min(60 * 60_000, retryDelay * 2 ** Math.min(attempts - 1, 4))),
        ...(completed ? { katpayProvisionAttempts: 0 } : {})
      } });
    }
  })().catch((error): KatpayProvisionResult => {
    if (error instanceof ApiError && ['KATPAY_HTTP_401', 'KATPAY_HTTP_403', 'KATPAY_HTTP_429'].includes(error.code)) {
      gatewayCooldownUntil = Date.now() + 60_000;
    }
    // Gateway messages and request bodies can contain customer details or keys.
    console.warn('[katpay] account provisioning failed', {
      userId, code: error instanceof ApiError ? error.code : error instanceof Error ? error.name : 'unknown'
    });
    return 'failed';
  }).finally(() => { inFlightResults.delete(userId); });
  inFlightResults.set(userId, work);
  return work;
}
