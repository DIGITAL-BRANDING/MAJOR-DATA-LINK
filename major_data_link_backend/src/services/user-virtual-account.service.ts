import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { katpayService } from './katpay.service.js';

type PrimaryAccount = {
  virtualAccountNumber: string | null;
  virtualAccountBank: string | null;
  virtualAccountName: string | null;
  virtualAccountProvider: string | null;
};

// Avoid repeated gateway calls on every balance refresh when provisioning fails.
const attempts = new Map<string, number>();
const inFlight = new Map<string, Promise<void>>();
const retryDelay = 5 * 60_000;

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
export async function provisionAdditionalKatpayAccount(userId: string): Promise<void> {
  if (!env.VIRTUAL_ACCOUNT_FUNDING_ENABLED || !env.KATPAY_INSTANT_VA_ENABLED ||
      !env.KATPAY_SECRET_KEY || !env.KATPAY_PUBLIC_KEY || !env.KATPAY_MERCHANT_ID) return;
  const pending = inFlight.get(userId);
  if (pending) return pending;
  if (Date.now() - (attempts.get(userId) ?? 0) < retryDelay) return;

  const work = (async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const existing = await prisma.userVirtualAccount.findFirst({ where: { userId, provider: 'katpay' } });
    if (existing) return;
    attempts.set(userId, Date.now());
    if (attempts.size > 10000) {
      for (const [id, time] of attempts) if (Date.now() - time >= retryDelay) attempts.delete(id);
    }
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
      await prisma.userVirtualAccount.createMany({
        data: [{ userId, provider: 'katpay', accountNumber: number, bankName: account.bank_name.trim(), accountName: account.account_name.trim() }],
        skipDuplicates: true
      });
    }
  })().catch(() => {
    console.warn('[katpay] additional account provisioning failed', { userId });
  }).finally(() => { inFlight.delete(userId); });
  inFlight.set(userId, work);
  return work;
}
