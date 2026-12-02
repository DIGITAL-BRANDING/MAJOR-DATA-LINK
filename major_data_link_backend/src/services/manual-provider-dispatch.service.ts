import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { mergeSealedPII, openPII } from '../lib/pii.js';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/error.js';
import { env } from '../config/env.js';
import { techhubService } from './techhub.service.js';
import { abjikTicketService } from './abjiktech.service.js';
import { getVerificationPrice, type IpeClearanceType, type VerificationServiceKey } from './verification.service.js';
import { submitNinValidationFV } from './franceverified-nin-validation-adapter.service.js';
import { submitIpeClearanceFV } from './franceverified-ipe-adapter.service.js';
import { hubbuIsConfigured, hubbuService } from './hubbu.service.js';

export type ManualDispatchProvider = 'techhub' | 'abjiktech' | 'franceverified' | 'hubbu';
type Capabilities = Partial<Record<ManualDispatchProvider, true>>;

const SERVICE_PROVIDERS: Record<string, Capabilities> = {
  NIN_DELINKING: { techhub: true },
  NIN_VALIDATION_GENERAL: { techhub: true, franceverified: true },
  NIN_VALIDATION_NO_RECORD: { techhub: true, abjiktech: true, franceverified: true },
  NIN_VALIDATION_BANK: { techhub: true, abjiktech: true, franceverified: true },
  NIN_VALIDATION_MODIFICATION: { techhub: true, abjiktech: true, franceverified: true },
  NIN_VALIDATION_PHOTO_ERROR: { techhub: true, abjiktech: true, franceverified: true },
  NIN_VALIDATION_VNIN: { techhub: true, franceverified: true },
  NIN_VALIDATION_SIM: { techhub: true },
  NIN_VALIDATION_UPDATE_RECORDS: { techhub: true },
  NIN_PERSONALIZATION: { techhub: true, abjiktech: true },
  BVN_RETRIEVAL: { techhub: true, abjiktech: true },
  IPE_CLEARANCE: { techhub: true, abjiktech: true, franceverified: true, hubbu: true }
};

export function manualDispatchProviders(service: string): ManualDispatchProvider[] {
  const supported = SERVICE_PROVIDERS[service];
  const providers: ManualDispatchProvider[] = [];
  if (supported?.techhub) providers.push('techhub');
  if (supported?.abjiktech) providers.push('abjiktech');
  if (supported?.franceverified) providers.push('franceverified');
  if (supported?.hubbu) providers.push('hubbu');
  return providers;
}

export function manualDispatchProviderConfigured(service: string, provider: ManualDispatchProvider): boolean {
  if (!manualDispatchProviders(service).includes(provider)) return false;
  if (provider === 'franceverified') return Boolean(env.FRANCEVERIFIED_API_KEY);
  if (provider === 'abjiktech') return Boolean(env.ABJIKTECH_API_KEY);
  if (provider === 'hubbu') return hubbuIsConfigured();
  const serviceNeedsBvn = service.startsWith('BVN_');
  return Boolean(serviceNeedsBvn
    ? env.TECHHUB_BVN_API_KEY || env.TECHHUB_API_KEY
    : env.TECHHUB_NIN_API_KEY || env.TECHHUB_API_KEY);
}

function providerDisplayName(provider: ManualDispatchProvider) {
  return provider === 'techhub' ? 'Techhub'
    : provider === 'abjiktech' ? 'AbjikTech'
      : provider === 'franceverified' ? 'FranceVerified' : 'Hubbu';
}

function serviceAndOperational(metadata: Record<string, unknown>) {
  const service = typeof metadata.service === 'string' ? metadata.service : '';
  if (!manualDispatchProviders(service).length) throw new ApiError(422, 'This manual service has no configured ticket-based provider endpoint.', 'MANUAL_PROVIDER_UNAVAILABLE');
  return { service, validationType: typeof metadata.validation_type === 'string' ? metadata.validation_type : 'nin_validation', ipeType: typeof metadata.ipe_type === 'string' ? metadata.ipe_type as IpeClearanceType : 'inprocessing_error' };
}

function requiredString(pii: Record<string, unknown>, key: string) {
  const value = pii[key];
  if (typeof value !== 'string' || !value.trim()) throw new ApiError(422, `The saved request is missing ${key.replace(/_/g, ' ')}.`, 'MANUAL_REQUEST_DATA_MISSING');
  return value.trim();
}

async function submitToProvider(service: string, provider: ManualDispatchProvider, metadata: Record<string, unknown>, pii: Record<string, unknown>, reference: string) {
  const { validationType, ipeType } = serviceAndOperational(metadata);
  if (!manualDispatchProviderConfigured(service, provider)) throw new ApiError(422, `${providerDisplayName(provider)} is not configured or does not support this service.`, 'MANUAL_PROVIDER_UNAVAILABLE');
  switch (service) {
    case 'NIN_DELINKING':
      return techhubService.submitDelinking(requiredString(pii, 'nin'), requiredString(pii, 'email'));
    case 'NIN_VALIDATION_NO_RECORD':
    case 'NIN_VALIDATION_BANK':
    case 'NIN_VALIDATION_MODIFICATION':
    case 'NIN_VALIDATION_PHOTO_ERROR':
      if (provider === 'abjiktech') {
        const errorType = service === 'NIN_VALIDATION_NO_RECORD' ? 'no_record'
          : service === 'NIN_VALIDATION_BANK' ? 'simbank_validation'
            : service === 'NIN_VALIDATION_MODIFICATION' ? 'modification' : 'photo_error';
        return abjikTicketService.submitNinValidation(requiredString(pii, 'nin'), errorType);
      }
      return provider === 'franceverified'
        ? submitNinValidationFV(requiredString(pii, 'nin'), validationType)
        : techhubService.submitNinValidation(requiredString(pii, 'nin'), validationType);
    case 'NIN_VALIDATION_GENERAL':
    case 'NIN_VALIDATION_SIM':
    case 'NIN_VALIDATION_UPDATE_RECORDS':
    case 'NIN_VALIDATION_VNIN':
      return provider === 'franceverified'
        ? submitNinValidationFV(requiredString(pii, 'nin'), validationType)
        : techhubService.submitNinValidation(requiredString(pii, 'nin'), validationType);
    case 'NIN_PERSONALIZATION':
      return provider === 'abjiktech' ? abjikTicketService.submitPersonalization(requiredString(pii, 'tracking_id')) : techhubService.submitPersonalization(requiredString(pii, 'tracking_id'));
    case 'BVN_RETRIEVAL': {
      const bvnRetrievalParams = {
        first_name: requiredString(pii, 'first_name'),
        last_name: requiredString(pii, 'last_name'),
        phone_number: requiredString(pii, 'phone_number')
      };
      return provider === 'abjiktech'
        ? abjikTicketService.submitBvnRetrieval(bvnRetrievalParams)
        : techhubService.submitBvnRetrieval(bvnRetrievalParams);
    }
    case 'IPE_CLEARANCE':
      return provider === 'abjiktech'
        ? abjikTicketService.submitIpeClearance(requiredString(pii, 'tracking_id'))
        : provider === 'franceverified'
        ? submitIpeClearanceFV(requiredString(pii, 'tracking_id'), ipeType)
        : provider === 'hubbu'
        ? hubbuService.submit('/ipe/clearance', { reference, payload: { tracking_id: requiredString(pii, 'tracking_id'), ipe_type: ipeType } })
        : techhubService.submitIpeClearance(requiredString(pii, 'tracking_id'), ipeType);
    default:
      throw new ApiError(422, 'This service has no supported ticket-based provider endpoint.', 'MANUAL_PROVIDER_UNAVAILABLE');
  }
}

async function claimManualDispatch(params: { source: 'customer' | 'partner'; id: string; provider: ManualDispatchProvider; automatic?: boolean; preferredProvider?: ManualDispatchProvider }) {
  const isPartner = params.source === 'partner';
  const current = isPartner
    ? await prisma.partnerTransaction.findUnique({ where: { id: params.id } })
    : await prisma.transaction.findUnique({ where: { id: params.id } });
  const metadata = (current?.metadata as Record<string, unknown> | null) ?? {};
  const activeStatus = current?.status === TransactionStatus.PENDING || current?.status === TransactionStatus.PROCESSING;
  const manualQueueProvider = current?.provider === 'manual'
    || (current?.provider === null && metadata.manual_processing === true);
  if (!current || current.type !== TransactionType.IDENTITY_SERVICE_REQUEST || !activeStatus || !manualQueueProvider) {
    throw new ApiError(409, 'This request is no longer waiting for manual provider dispatch.', 'MANUAL_REQUEST_NOT_PENDING');
  }
  const { service } = serviceAndOperational(metadata);
  if (!manualDispatchProviderConfigured(service, params.provider)) {
    throw new ApiError(422, 'The selected provider is not configured or has no endpoint for this service.', 'MANUAL_PROVIDER_UNAVAILABLE');
  }
  const pii = openPII<Record<string, unknown>>(metadata.pii);
  if (!pii) throw new ApiError(422, 'The saved request details could not be decrypted.', 'MANUAL_REQUEST_DATA_MISSING');

  const startedAt = new Date().toISOString();
  const automaticMetadata = params.automatic ? {
    auto_dispatch: { status: 'sending', attempted_at: startedAt, preferred_provider: params.preferredProvider ?? params.provider, provider: params.provider }
  } : {};
  // Validate current pricing before contacting a paid provider, so a missing
  // pricing row cannot turn a successful upstream submission into an orphan.
  const price = await getVerificationPrice(service as VerificationServiceKey, { forPartner: isPartner, ...(service === 'IPE_CLEARANCE' ? { ipeType: typeof metadata.ipe_type === 'string' ? metadata.ipe_type as IpeClearanceType : 'inprocessing_error' } : {}) });
  const claimMetadata = { ...metadata, ...automaticMetadata, manual_dispatch: { provider: params.provider, status: 'sending', started_at: startedAt, ...(params.automatic ? { source: 'automatic' } : {}) } } as Prisma.InputJsonValue;
  const claimWhere = { id: params.id, status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] }, provider: current.provider };
  const claimed = isPartner
    ? await prisma.partnerTransaction.updateMany({ where: claimWhere, data: { provider: 'manual_dispatching', metadata: claimMetadata } })
    : await prisma.transaction.updateMany({ where: claimWhere, data: { provider: 'manual_dispatching', metadata: claimMetadata } });
  if (claimed.count !== 1) throw new ApiError(409, 'Another admin is already dispatching this request.', 'MANUAL_REQUEST_DISPATCHING');

  let accepted = false;
  try {
    const result = await submitToProvider(service, params.provider, metadata, pii, current.reference);
    accepted = result.ok || result.accepted === true;
    if (!result.ok || !result.ticketId) throw new ApiError(502, result.message || 'The provider did not accept this request.', 'MANUAL_PROVIDER_SUBMIT_FAILED');
    const abjikTransactionId = 'transactionId' in result && typeof result.transactionId === 'string' ? result.transactionId : undefined;
    const history = Array.isArray(metadata.manual_dispatch_history) ? metadata.manual_dispatch_history : [];
    const updatedMetadata = {
      ...metadata,
      ...(params.automatic ? { auto_dispatch: { status: 'submitted', attempted_at: startedAt, submitted_at: new Date().toISOString(), preferred_provider: params.preferredProvider ?? params.provider, provider: params.provider } } : {}),
      ticket_id: result.ticketId,
      manual_processing: false,
      manual_dispatch: { provider: params.provider, status: 'submitted', started_at: startedAt, submitted_at: new Date().toISOString() },
      manual_dispatch_history: [...history, { provider: params.provider, status: 'submitted', ticket_id: result.ticketId, started_at: startedAt, submitted_at: new Date().toISOString() }],
      pii: mergeSealedPII(metadata.pii, { submit_raw: result.raw, ...(abjikTransactionId ? { abjik_transaction_id: abjikTransactionId } : {}) })
    } as Prisma.InputJsonValue;
    if (isPartner) {
      await prisma.partnerTransaction.update({ where: { id: params.id }, data: { provider: params.provider, providerRef: result.ticketId, costKobo: price.providerCostKobo, metadata: updatedMetadata } });
    } else {
      await prisma.transaction.update({ where: { id: params.id }, data: { provider: params.provider, providerRef: result.ticketId, costKobo: price.providerCostKobo, metadata: updatedMetadata } });
    }
    return { service, provider: params.provider, ticketId: result.ticketId };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not dispatch this request.';
    if (accepted) {
      // Keep the dispatch lock if the provider accepted but the local ticket
      // could not be recorded. This prevents a second paid submission.
      const recoveryMetadata = { ...metadata, ...automaticMetadata, manual_dispatch: { provider: params.provider, status: 'accepted_unrecorded', started_at: startedAt, error: message } } as Prisma.InputJsonValue;
      if (isPartner) await prisma.partnerTransaction.update({ where: { id: params.id }, data: { provider: 'manual_dispatching', metadata: recoveryMetadata } });
      else await prisma.transaction.update({ where: { id: params.id }, data: { provider: 'manual_dispatching', metadata: recoveryMetadata } });
    } else {
      const failedMetadata = { ...metadata, ...(params.automatic ? { auto_dispatch: { status: 'failed', attempted_at: startedAt, preferred_provider: params.preferredProvider ?? params.provider, provider: params.provider, error: message } } : {}), manual_dispatch: { provider: params.provider, status: 'failed', started_at: startedAt, error: message } } as Prisma.InputJsonValue;
      if (isPartner) await prisma.partnerTransaction.update({ where: { id: params.id }, data: { provider: 'manual', metadata: failedMetadata } });
      else await prisma.transaction.update({ where: { id: params.id }, data: { provider: 'manual', metadata: failedMetadata } });
    }
    throw error;
  }
}

export function dispatchManualCustomerRequest(id: string, provider: ManualDispatchProvider) {
  return claimManualDispatch({ source: 'customer', id, provider });
}

export function dispatchManualPartnerRequest(id: string, provider: ManualDispatchProvider) {
  return claimManualDispatch({ source: 'partner', id, provider });
}

export function dispatchManualRequestAutomatically(source: 'customer' | 'partner', id: string, provider: ManualDispatchProvider, preferredProvider: ManualDispatchProvider) {
  return claimManualDispatch({ source, id, provider, preferredProvider, automatic: true });
}

export function listManualTicketServices() {
  return Object.keys(SERVICE_PROVIDERS);
}
