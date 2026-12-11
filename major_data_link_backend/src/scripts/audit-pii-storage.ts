import 'dotenv/config';
import { TransactionStatus } from '@prisma/client';
import { isSealedPII } from '../lib/pii.js';
import { decryptPII } from '../lib/pii-encryption.js';
import { prisma } from '../lib/prisma.js';

type Metadata = Record<string, unknown>;
type Row = {
  status: TransactionStatus;
  createdAt: Date;
  type: string;
  metadata: unknown;
};

type ServiceStats = {
  rowsWithPii: number;
  encryptedBytes: number;
  decryptFailures: number;
  candidates: Record<number, { rows: number; encryptedBytes: number }>;
};

type FieldStats = { occurrences: number; bytes: number };

const RETENTION_SCENARIOS_DAYS = [2, 7, 30, 90] as const;
const MAX_FIELD_PATHS = 60;
const BATCH_SIZE = 10;

function record(value: unknown): Metadata | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Metadata : null;
}

function readableBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
}

function serviceName(metadata: Metadata, fallback: string): string {
  for (const key of ['service', 'pricing_service']) {
    const value = metadata[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return fallback;
}

/** Collect sizes of leaf values only; no PII values are returned or logged. */
function collectLeafSizes(value: unknown, path: string, output: Map<string, number>, depth = 0): void {
  if (depth >= 10) {
    const bytes = Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
    output.set(path || '(root)', (output.get(path || '(root)') ?? 0) + bytes);
    return;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) output.set(path || '(empty array)', output.get(path || '(empty array)') ?? 0);
    for (const item of value) collectLeafSizes(item, `${path}[]`, output, depth + 1);
    return;
  }

  const object = record(value);
  if (object) {
    const entries = Object.entries(object);
    if (entries.length === 0) output.set(path || '(empty object)', output.get(path || '(empty object)') ?? 0);
    for (const [key, child] of entries) {
      collectLeafSizes(child, path ? `${path}.${key}` : key, output, depth + 1);
    }
    return;
  }

  const bytes = typeof value === 'string'
    ? Buffer.byteLength(value, 'utf8')
    : Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  output.set(path || '(root)', (output.get(path || '(root)') ?? 0) + bytes);
}

async function main() {
  await prisma.$connect();
  const tables = [
    {
      name: 'Transaction',
      total: await prisma.transaction.count(),
      readBatch: (skip: number) => prisma.transaction.findMany({
        skip,
        take: BATCH_SIZE,
        orderBy: { id: 'asc' },
        select: { status: true, createdAt: true, type: true, metadata: true }
      })
    },
    {
      name: 'PartnerTransaction',
      total: await prisma.partnerTransaction.count(),
      readBatch: (skip: number) => prisma.partnerTransaction.findMany({
        skip,
        take: BATCH_SIZE,
        orderBy: { id: 'asc' },
        select: { status: true, createdAt: true, type: true, metadata: true }
      })
    }
  ];
  const serviceStats = new Map<string, ServiceStats>();
  const fieldStats = new Map<string, FieldStats>();
  const now = Date.now();
  let scanned = 0;
  let sealedRows = 0;
  let alreadyPurged = 0;
  let unsealedOrMissing = 0;
  let decryptFailures = 0;

  for (const tableSource of tables) {
    console.log(`[audit:pii-storage] Reading ${tableSource.name}: ${tableSource.total} rows in batches of ${BATCH_SIZE}...`);
    for (let offset = 0; offset < tableSource.total; offset += BATCH_SIZE) {
      const batch = await tableSource.readBatch(offset) as Row[];
      for (const row of batch) {
        scanned += 1;
        const table = tableSource.name;
      const metadata = record(row.metadata);
      const sealed = metadata?.pii;
      if (!sealed) {
        unsealedOrMissing += 1;
        continue;
      }
      if (record(sealed)?._purged === true) {
        alreadyPurged += 1;
        continue;
      }
      if (!isSealedPII(sealed)) {
        unsealedOrMissing += 1;
        continue;
      }

      sealedRows += 1;
      const encryptedBytes = Buffer.byteLength(sealed.data, 'utf8');
      const service = serviceName(metadata ?? {}, row.type);
      const groupKey = `${table}\t${service}`;
      const stats = serviceStats.get(groupKey) ?? {
        rowsWithPii: 0,
        encryptedBytes: 0,
        decryptFailures: 0,
        candidates: Object.fromEntries(RETENTION_SCENARIOS_DAYS.map((days) => [days, { rows: 0, encryptedBytes: 0 }]))
      };
      stats.rowsWithPii += 1;
      stats.encryptedBytes += encryptedBytes;

      const ageDays = Math.floor((now - row.createdAt.getTime()) / 86_400_000);
      if (row.status === TransactionStatus.SUCCESS || row.status === TransactionStatus.FAILED) {
        for (const days of RETENTION_SCENARIOS_DAYS) {
          if (ageDays >= days) {
            stats.candidates[days].rows += 1;
            stats.candidates[days].encryptedBytes += encryptedBytes;
          }
        }
      }

      let pii: Record<string, unknown> | null = null;
      try {
        const decrypted = JSON.parse(decryptPII(sealed.data)) as unknown;
        pii = record(decrypted);
      } catch {
        // Keep this audit private: report counts only, never the error payload.
      }
      if (!pii) {
        stats.decryptFailures += 1;
        decryptFailures += 1;
        serviceStats.set(groupKey, stats);
        continue;
      }

      const leafSizes = new Map<string, number>();
      collectLeafSizes(pii, '', leafSizes);
      for (const [path, bytes] of leafSizes) {
        const key = `${table}\t${service}\t${path}`;
        const field = fieldStats.get(key) ?? { occurrences: 0, bytes: 0 };
        field.occurrences += 1;
        field.bytes += bytes;
        fieldStats.set(key, field);
      }
      serviceStats.set(groupKey, stats);
      }
      console.log(`[audit:pii-storage] ${tableSource.name}: ${Math.min(offset + batch.length, tableSource.total)}/${tableSource.total} rows scanned`);
    }
  }

  console.log('PII STORAGE AUDIT — READ ONLY (no database rows were changed)');
  console.log(`Rows scanned: ${scanned}; encrypted PII: ${sealedRows}; already purged: ${alreadyPurged}`);
  console.log(`Missing/unsealed PII: ${unsealedOrMissing}; decryption failures: ${decryptFailures}`);
  console.log('\nBy table and service (encrypted PII bytes are logical payload estimates):');
  console.log('table | service | rows | PII payload | candidates 2d | 7d | 30d | 90d');
  for (const [groupKey, stats] of [...serviceStats.entries()].sort((a, b) => b[1].encryptedBytes - a[1].encryptedBytes)) {
    const [table, service] = groupKey.split('\t');
    const candidates = RETENTION_SCENARIOS_DAYS.map((days) => {
      const candidate = stats.candidates[days];
      return `${days}d ${candidate.rows}/${readableBytes(candidate.encryptedBytes)}`;
    }).join(' | ');
    console.log(`${table} | ${service} | ${stats.rowsWithPii} | ${readableBytes(stats.encryptedBytes)} | ${candidates} | decrypt failures ${stats.decryptFailures}`);
  }

  console.log('\nLargest decrypted PII leaf paths (names and sizes only; values are never printed):');
  console.log('table | service | field path | occurrences | value bytes');
  const largestFields = [...fieldStats.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, MAX_FIELD_PATHS);
  for (const [key, stats] of largestFields) {
    const [table, service, path] = key.split('\t');
    console.log(`${table} | ${service} | ${path} | ${stats.occurrences} | ${readableBytes(stats.bytes)}`);
  }
  console.log('\nCandidate sizes estimate PII payload eligible at each age only; they do not estimate immediate disk space reclaimed.');
}

main()
  .catch((error) => {
    console.error('[audit:pii-storage] failed; no writes were performed:', error instanceof Error ? error.message : 'unknown error');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
