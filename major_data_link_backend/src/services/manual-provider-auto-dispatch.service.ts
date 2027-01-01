import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/error.js';
import { emailAdminsForAutoDispatchFailure } from './manual-request-admin-email.service.js';
import {
  dispatchManualRequestAutomatically,
  listManualTicketServices,
  manualDispatchProviderConfigured,
  manualDispatchProviders,
  type ManualDispatchProvider
} from './manual-provider-dispatch.service.js';
import { getPricingSettings } from './pricing-settings.service.js';

const GRACE_PERIOD_MS = 3 * 60_000;
const WORKER_INTERVAL_MS = 15_000;
const MAX_QUEUE_SCAN = 100;
type QueueSource = 'customer' | 'partner';
type Candidate = { id: string; reference: string; provider: string | null; createdAt: Date; metadata: unknown };

function metadataRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function preferredProvider(value: unknown): ManualDispatchProvider | null {
  if (value === 'none') return null;
  return value === 'hkverify' || value === 'abjiktech' || value === 'franceverified' || value === 'hubbu' || value === 'verifyplatform' || value === 'techhub' ? value : 'techhub';
}

async function fetchCandidates(source: QueueSource, cutoff: Date, service: string): Promise<Candidate[]> {
  const where = {
    type: TransactionType.IDENTITY_SERVICE_REQUEST,
    status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] },
    createdAt: { lte: cutoff },
    AND: [
      { OR: [
        { provider: 'manual' },
        { provider: null, metadata: { path: ['manual_processing'], equals: true } }
      ] },
      { metadata: { path: ['service'], equals: service } }
    ]
  };
  if (source === 'partner') {
    return prisma.partnerTransaction.findMany({ where, select: { id: true, reference: true, provider: true, createdAt: true, metadata: true }, orderBy: { createdAt: 'asc' }, take: MAX_QUEUE_SCAN });
  }
  return prisma.transaction.findMany({ where, select: { id: true, reference: true, provider: true, createdAt: true, metadata: true }, orderBy: { createdAt: 'asc' }, take: MAX_QUEUE_SCAN });
}

async function markAutomaticDispatchUnavailable(source: QueueSource, row: Candidate, service: string, provider: ManualDispatchProvider, reason: string) {
  const metadata = metadataRecord(row.metadata);
  const data = { metadata: { ...metadata, auto_dispatch: { status: 'not_sent', attempted_at: new Date().toISOString(), preferred_provider: provider, provider, error: reason } } as Prisma.InputJsonValue };
  const where = { id: row.id, provider: row.provider, status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] } };
  const updated = source === 'partner'
    ? await prisma.partnerTransaction.updateMany({ where, data })
    : await prisma.transaction.updateMany({ where, data });
  if (!updated.count) return;
  await emailAdminsForAutoDispatchFailure({
    source: source === 'customer' ? 'Customer' : 'Partner',
    reference: row.reference,
    service,
    provider,
    reason,
    outcomeUncertain: false,
    attempted: false
  });
}

async function dispatchDueRequests() {
  const settings = await getPricingSettings();
  const services = listManualTicketServices().filter((service) => service === 'IPE_CLEARANCE' || service === 'NIN_PERSONALIZATION' || service.startsWith('NIN_VALIDATION_'));
  const cutoff = new Date(Date.now() - GRACE_PERIOD_MS);
  const [customerGroups, partnerGroups] = await Promise.all([
    Promise.all(services.map((service) => fetchCandidates('customer', cutoff, service))),
    Promise.all(services.map((service) => fetchCandidates('partner', cutoff, service)))
  ]);
  const customerRows = customerGroups.flat();
  const partnerRows = partnerGroups.flat();
  const preferredIpe = preferredProvider(settings.manualIpeAutoProvider);
  const preferredValidation = preferredProvider(settings.manualValidationAutoProvider);
  const preferredPersonalization = preferredProvider(settings.manualPersonalizationAutoProvider);
  let submitted = 0;

  for (const [source, rows] of [['customer', customerRows], ['partner', partnerRows]] as const) {
    for (const row of rows) {
      const metadata = metadataRecord(row.metadata);
      const service = typeof metadata.service === 'string' ? metadata.service : '';
      const isIpe = service === 'IPE_CLEARANCE';
      const isValidation = service.startsWith('NIN_VALIDATION_');
      const isPersonalization = service === 'NIN_PERSONALIZATION';
      if ((!isIpe && !isValidation && !isPersonalization) || metadata.auto_dispatch) continue;

      const preferred = isIpe ? preferredIpe : isPersonalization ? preferredPersonalization : preferredValidation;
      if (!preferred) continue; // An explicit None setting keeps the request in the admin queue.
      if (!manualDispatchProviders(service).includes(preferred)) {
        await markAutomaticDispatchUnavailable(source, row, service, preferred, `The selected provider ${preferred} does not support ${service}.`);
        continue;
      }
      if (!await manualDispatchProviderConfigured(service, preferred)) {
        await markAutomaticDispatchUnavailable(source, row, service, preferred, `The selected provider ${preferred} is not configured for ${service}.`);
        continue;
      }

      try {
        await dispatchManualRequestAutomatically(source, row.id, preferred, preferred);
        submitted += 1;
        console.info('[manual-auto-dispatch] request submitted after admin grace period', JSON.stringify({ source, reference: row.id, service, provider: preferred }));
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Unknown provider error';
        console.error('[manual-auto-dispatch] selected provider did not complete submission; admin action is required', JSON.stringify({ source, request_id: row.id, service, provider: preferred, error: reason }));
        await emailAdminsForAutoDispatchFailure({
          source: source === 'customer' ? 'Customer' : 'Partner',
          reference: row.reference,
          service,
          provider: preferred,
          reason,
          outcomeUncertain: error instanceof ApiError && error.code === 'MANUAL_PROVIDER_OUTCOME_UNKNOWN'
        });
      }
    }
  }
  return submitted;
}

export function startManualProviderAutoDispatchWorker() {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    void dispatchDueRequests()
      .catch((error) => console.error('[manual-auto-dispatch] worker run failed', error))
      .finally(() => { running = false; });
  };
  run();
  const timer = setInterval(run, WORKER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export function manualAutoDispatchProviderOptions(family: 'ipe' | 'validation' | 'personalization') {
  const services = listManualTicketServices();
  const providers = new Set<ManualDispatchProvider>();
  for (const service of services) {
    if ((family === 'ipe' && service === 'IPE_CLEARANCE') || (family === 'validation' && service.startsWith('NIN_VALIDATION_')) || (family === 'personalization' && service === 'NIN_PERSONALIZATION')) {
      for (const provider of manualDispatchProviders(service)) providers.add(provider);
    }
  }
  return [...providers];
}
