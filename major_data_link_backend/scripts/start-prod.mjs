import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ADMIN_JS_TMP_DIR ??= join(tmpdir(), 'adminjs');

// A deployed Prisma client may select a newly-added column before the API can
// serve any request. Run `migrate deploy` before every production start so
// the database and generated client are always in lockstep. The command is
// idempotent: it only applies migrations that have not already been recorded.
const migrationTimeoutMs = Number(process.env.MIGRATION_TIMEOUT_MS ?? 120_000);

function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    console.log(`[start] Running: ${command} ${args.join(' ')}`);
    const child = spawn(command, args, {
      stdio: 'inherit',
      shell: process.platform === 'win32'
    });

    const timeout = setTimeout(() => {
      console.error(`[start] ${command} timed out after ${timeoutMs}ms`);
      child.kill('SIGTERM');
      reject(new Error(`${command} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    child.on('exit', (code, signal) => {
      clearTimeout(timeout);
      if (code === 0) {
        console.log(`[start] ${command} completed successfully`);
        return resolve();
      }

      const exitInfo = code !== null ? `code ${code}` : `signal ${signal}`;
      reject(new Error(`${command} exited with ${exitInfo}`));
    });
  });
}

async function assertRuntimeDatabaseSchema() {
  if (!process.env.DATABASE_URL) {
    console.warn('[start] DATABASE_URL is unavailable for the optional partner-subscription schema check; continuing startup');
    return false;
  }

  try {
    const { PrismaClient } = await import('@prisma/client');
    const client = new PrismaClient({ log: ['error'] });
    try {
      const rows = await client.$queryRaw`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (
            (table_name = 'Partner' AND column_name IN ('subscriptionPlanId', 'pendingSubscriptionPlanId'))
            OR (table_name = 'PartnerSubscriptionPlan' AND column_name = 'id')
            OR (table_name = 'PartnerSubscriptionServiceRule' AND column_name = 'planId')
          )
      `;
      const found = new Set(rows.map((row) => `${row.table_name}.${row.column_name}`));
      const required = [
        'Partner.subscriptionPlanId',
        'Partner.pendingSubscriptionPlanId',
        'PartnerSubscriptionPlan.id',
        'PartnerSubscriptionServiceRule.planId'
      ];
      const missing = required.filter((item) => !found.has(item));
      if (missing.length) {
        console.warn(
          `[start] Partner-subscription schema is incomplete in the runtime database (${missing.join(', ')}). ` +
          'Starting the rest of the API; subscription-specific features may be unavailable. Check that DIRECT_URL and DATABASE_URL target the same database.'
        );
        return false;
      }
      console.log('[start] Runtime database schema matches the generated Prisma client');
      return true;
    } finally {
      await client.$disconnect().catch((error) => {
        console.warn('[start] Could not disconnect the optional schema-check client cleanly:', error);
      });
    }
  } catch (error) {
    console.warn('[start] Optional partner-subscription schema check failed; continuing startup:', error);
    return false;
  }
}

process.on('uncaughtException', (error) => {
  console.error('[start] uncaught exception', error);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[start] unhandled rejection', reason);
  process.exit(1);
});

console.log('[start] Starting production deployment sequence');
console.log('[start] Running Prisma migrations before starting the API');
await run('npx', ['prisma', 'migrate', 'deploy'], migrationTimeoutMs);
// Diagnostic only: a partner-subscription schema mismatch must not prevent
// unrelated retail, admin, or partner services from starting.
void assertRuntimeDatabaseSchema();

console.log('[start] Starting API server');
await import('../dist/server.js');
