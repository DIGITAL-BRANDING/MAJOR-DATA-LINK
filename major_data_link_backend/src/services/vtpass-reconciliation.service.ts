import { TransactionStatus, TransactionType } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { isConfigured, requery } from './vtpass.service.js';
import { resolveReconciliationAsFailed, resolveReconciliationAsSuccess } from './provider-reconciliation.service.js';
import { resolvePartnerReconciliationAsFailed, resolvePartnerReconciliationAsSuccess } from './partner-reconciliation.service.js';

const LIMIT = 10;
const INTERVAL_MS = 60_000;

/** Requery ambiguous VTpass airtime/data requests. VTpass explicitly instructs
 * merchants to requery timeouts and unclear responses; only delivered or a
 * documented final failure can release/settle the wallet debit. */
export async function reconcileVtpassTransactions() {
  if (!isConfigured()) return 0;
  const types = [TransactionType.DATA_PURCHASE, TransactionType.AIRTIME_PURCHASE];
  const [customers, partners] = await Promise.all([
    prisma.transaction.findMany({ where: { provider: 'vtpass', status: TransactionStatus.PENDING, type: { in: types }, providerRef: { not: null } }, orderBy: { updatedAt: 'asc' }, take: LIMIT }),
    prisma.partnerTransaction.findMany({ where: { provider: 'vtpass', status: TransactionStatus.PENDING, type: { in: types }, providerRef: { not: null } }, orderBy: { updatedAt: 'asc' }, take: LIMIT })
  ]);

  for (const transaction of customers) {
    const requestId = transaction.providerRef;
    if (!requestId || requestId.startsWith('RECONCILE-')) continue;
    try {
      const result = await requery(requestId);
      if (result.status) await resolveReconciliationAsSuccess({ transactionId: transaction.id, adminId: 'system:vtpass-requery', providerRef: result.providerRef, costKobo: result.costKobo, note: 'Confirmed by automated VTpass requery' });
      else if (!result.pending) await resolveReconciliationAsFailed({ transactionId: transaction.id, adminId: 'system:vtpass-requery', reason: result.message ?? 'VTpass confirmed the transaction failed' });
    } catch (error) {
      console.error('[vtpass-reconcile] customer requery failed', transaction.reference, error instanceof Error ? error.message : error);
    }
  }

  for (const transaction of partners) {
    const requestId = transaction.providerRef;
    if (!requestId || requestId.startsWith('RECONCILE-')) continue;
    try {
      const result = await requery(requestId);
      if (result.status) await resolvePartnerReconciliationAsSuccess({ transactionId: transaction.id, adminId: 'system:vtpass-requery', providerRef: result.providerRef, costKobo: result.costKobo, note: 'Confirmed by automated VTpass requery' });
      else if (!result.pending) await resolvePartnerReconciliationAsFailed({ transactionId: transaction.id, adminId: 'system:vtpass-requery', reason: result.message ?? 'VTpass confirmed the transaction failed' });
    } catch (error) {
      console.error('[vtpass-reconcile] partner requery failed', transaction.reference, error instanceof Error ? error.message : error);
    }
  }

  return customers.length + partners.length;
}

export function startVtpassReconciliationWorker() {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void reconcileVtpassTransactions().catch((error) => console.error('[vtpass-reconcile] worker failed', error)).finally(() => { running = false; });
  };
  run();
  const timer = setInterval(run, INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
