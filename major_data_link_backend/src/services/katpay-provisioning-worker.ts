import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { katpayGatewayCoolingDown, katpayProvisioningEnabled, provisionAdditionalKatpayAccount } from './user-virtual-account.service.js';

// Small batches keep live wallet traffic and the gateway within reasonable limits.
export async function provisionKatpayBatch() {
  if (!katpayProvisioningEnabled() || katpayGatewayCoolingDown()) return;
  const now = new Date();
  const users = await prisma.user.findMany({
    where: {
      accountStatus: 'ACTIVE',
      OR: [{ katpayProvisionNextAt: null }, { katpayProvisionNextAt: { lte: now } }],
      AND: [
        { OR: [{ virtualAccountProvider: null }, { virtualAccountProvider: { not: 'katpay' } }, { virtualAccountNumber: null }] },
        { virtualAccounts: { none: { provider: 'katpay' } } },
        { OR: [{ katpayProvisionLeaseUntil: null }, { katpayProvisionLeaseUntil: { lte: now } }] }
      ]
    },
    select: { id: true },
    orderBy: [{ katpayProvisionNextAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
    take: 20
  });
  const counts: Record<string, number> = {};
  // Bound concurrency so a large backlog does not overwhelm KatPay.
  for (let offset = 0; offset < users.length; offset += 4) {
    const results = await Promise.all(users.slice(offset, offset + 4)
      .map((user) => provisionAdditionalKatpayAccount(user.id)));
    for (const result of results) counts[result] = (counts[result] ?? 0) + 1;
  }
  if (users.length) console.info('[katpay-provisioning] batch complete', counts);
}

export function startKatpayProvisioningWorker() {
  if (!katpayProvisioningEnabled()) {
    if (env.VIRTUAL_ACCOUNT_FUNDING_ENABLED && env.KATPAY_INSTANT_VA_ENABLED) {
      console.warn('[katpay-provisioning] disabled: configure KATPAY_FUNDING_SECRET_KEY, KATPAY_FUNDING_PUBLIC_KEY and KATPAY_FUNDING_MERCHANT_ID (or the legacy shared KATPAY keys)');
    }
    return () => {};
  }
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void provisionKatpayBatch().catch(() => console.error('[katpay-provisioning] batch failed'))
      .finally(() => { running = false; });
  };
  run();
  const timer = setInterval(run, 10_000);
  timer.unref();
  return () => clearInterval(timer);
}
