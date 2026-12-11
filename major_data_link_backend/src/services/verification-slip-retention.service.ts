import { TransactionStatus } from '@prisma/client';
import { isSealedPII, openPII } from '../lib/pii.js';
import {
  compactVerificationSlipPii,
  isNinBvnVerificationSlipService,
  VERIFICATION_SLIP_RETENTION_MS
} from '../lib/verification-slip.js';
import { prisma } from '../lib/prisma.js';

const RETENTION_BATCH_SIZE = 10;
const RETENTION_INTERVAL_MS = 60_000;

type CandidateId = { id: string };
type RetentionRow = { id: string; status: TransactionStatus; updatedAt: Date; metadata: unknown };
type TableName = 'Transaction' | 'PartnerTransaction';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

async function candidateIds(table: TableName, now: Date, limit: number): Promise<CandidateId[]> {
  // These are lookup/slip services only. Application/modification documents,
  // admin-delivered files, wallet history, and all balances are excluded.
  const servicePattern = '^(NIN_VERIFICATION|NIN_SLIP|NIN_PHONE_SLIP|NIN_PERSONAL_INFO_SLIP|NIN_DEMOGRAPHIC|NIN_VALIDATION|BVN_VERIFICATION|BVN_SLIP|BVN_RETRIEVAL)(_|$)';
  const cutoff = new Date(now.getTime() - VERIFICATION_SLIP_RETENTION_MS);
  if (table === 'Transaction') {
    return prisma.$queryRaw<CandidateId[]>`
      SELECT "id" FROM "Transaction"
      WHERE "status" IN ('SUCCESS', 'REVERSED')
        AND "metadata"->>'service' ~* ${servicePattern}
        AND "metadata"->>'verification_slip_expired_at' IS NULL
        AND (
          "metadata"->>'verification_pii_compacted' IS DISTINCT FROM 'true'
          OR ("metadata"->>'verification_slip_expires_at' IS NOT NULL
              AND "metadata"->>'verification_slip_expires_at' <= ${now.toISOString()})
          OR ("metadata"->>'verification_slip_expires_at' IS NULL AND "updatedAt" <= ${cutoff})
        )
      ORDER BY "updatedAt" ASC
      LIMIT ${limit}`;
  }
  return prisma.$queryRaw<CandidateId[]>`
    SELECT "id" FROM "PartnerTransaction"
    WHERE "status" IN ('SUCCESS', 'REVERSED')
      AND "metadata"->>'service' ~* ${servicePattern}
      AND "metadata"->>'verification_slip_expired_at' IS NULL
      AND (
        "metadata"->>'verification_pii_compacted' IS DISTINCT FROM 'true'
        OR ("metadata"->>'verification_slip_expires_at' IS NOT NULL
            AND "metadata"->>'verification_slip_expires_at' <= ${now.toISOString()})
        OR ("metadata"->>'verification_slip_expires_at' IS NULL AND "updatedAt" <= ${cutoff})
      )
    ORDER BY "updatedAt" ASC
    LIMIT ${limit}`;
}

async function rowsFor(table: TableName, ids: string[]): Promise<RetentionRow[]> {
  if (table === 'Transaction') {
    return prisma.transaction.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, updatedAt: true, metadata: true } });
  }
  return prisma.partnerTransaction.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, updatedAt: true, metadata: true } });
}

async function updateMetadata(table: TableName, id: string, metadata: Record<string, unknown>) {
  if (table === 'Transaction') {
    await prisma.transaction.update({ where: { id }, data: { metadata: metadata as never } });
  } else {
    await prisma.partnerTransaction.update({ where: { id }, data: { metadata: metadata as never } });
  }
}

async function processTable(table: TableName, now: Date) {
  const ids = await candidateIds(table, now, RETENTION_BATCH_SIZE);
  if (!ids.length) return { compacted: 0, expired: 0, skipped: 0 };

  const rows = await rowsFor(table, ids.map(({ id }) => id));
  let compacted = 0;
  let expired = 0;
  let skipped = 0;

  for (const row of rows) {
    if (row.status !== TransactionStatus.SUCCESS && row.status !== TransactionStatus.REVERSED) continue;
    const metadata = asRecord(row.metadata);
    if (!metadata || !isNinBvnVerificationSlipService(metadata.service)) {
      skipped += 1;
      continue;
    }

    const expiryValue = metadata.verification_slip_expires_at;
    const parsedExpiry = typeof expiryValue === 'string' ? new Date(expiryValue) : null;
    const expiresAt = parsedExpiry && Number.isFinite(parsedExpiry.getTime())
      ? parsedExpiry
      : new Date(row.updatedAt.getTime() + VERIFICATION_SLIP_RETENTION_MS);
    const isExpired = Boolean(metadata.verification_slip_expired_at) || expiresAt.getTime() <= now.getTime();
    const existingPii = metadata.pii;
    let nextPii = existingPii;

    if (isSealedPII(existingPii)) {
      // Never overwrite a blob that cannot be decrypted: keep it intact and
      // let a later run retry after the key/configuration problem is fixed.
      const opened = openPII<Record<string, unknown>>(existingPii);
      if (!opened) {
        skipped += 1;
        continue;
      }
      nextPii = compactVerificationSlipPii(existingPii, {}, { expired: isExpired }).sealed;
    } else if (existingPii && !asRecord(existingPii)?._purged) {
      skipped += 1;
      continue;
    }

    const nextMetadata: Record<string, unknown> = {
      ...metadata,
      verification_pii_compacted: true,
      verification_slip_expires_at: expiresAt.toISOString(),
      ...(nextPii === undefined ? {} : { pii: nextPii })
    };
    if (isExpired) nextMetadata.verification_slip_expired_at = now.toISOString();

    await updateMetadata(table, row.id, nextMetadata);
    compacted += 1;
    if (isExpired) expired += 1;
  }

  return { compacted, expired, skipped };
}

/** Compacts duplicate PDFs and expires NIN/BVN lookup slips after 48 hours.
 * Only transaction metadata changes; transaction rows, wallet balances,
 * ledger entries, references, and status are preserved. */
export async function processVerificationSlipRetentionBatch(now = new Date()) {
  const retail = await processTable('Transaction', now);
  const partners = await processTable('PartnerTransaction', now);
  return {
    compacted: retail.compacted + partners.compacted,
    expired: retail.expired + partners.expired,
    skipped: retail.skipped + partners.skipped
  };
}

export function startVerificationSlipRetentionWorker() {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void processVerificationSlipRetentionBatch()
      .then((result) => {
        if (result.compacted || result.skipped) {
          console.info('[verification-slip-retention] batch complete', result);
        }
      })
      .catch((error) => console.error('[verification-slip-retention] batch failed', error instanceof Error ? error.message : 'unknown error'))
      .finally(() => { running = false; });
  };
  run();
  const timer = setInterval(run, RETENTION_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
