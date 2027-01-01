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
import { isProviderEnabled } from './provider-settings.service.js';
import { verifyPlatformService } from './verifyplatform.service.js';
import { hkVerifyService } from './hkverify.service.js';

export type ManualDispatchProvider = 'hkverify' | 'techhub' | 'abjiktech' | 'franceverified' | 'hubbu' | 'verifyplatform';
type Capabilities = Partial<Record<ManualDispatchProvider, true>>;

const SERVICE_PROVIDERS: Record<string, Capabilities> = {
  NIN_DELINKING: { techhub: true },
  NIN_VALIDATION_GENERAL: { techhub: true, franceverified: true, verifyplatform: true },
  NIN_VALIDATION_NO_RECORD: { techhub: true, abjiktech: true, franceverified: true, verifyplatform: true },
  NIN_VALIDATION_BANK: { techhub: true, abjiktech: true, franceverified: true, verifyplatform: true },
  NIN_VALIDATION_MODIFICATION: { techhub: true, abjiktech: true, franceverified: true, verifyplatform: true },
  NIN_VALIDATION_PHOTO_ERROR: { techhub: true, abjiktech: true, franceverified: true, verifyplatform: true },
  NIN_VALIDATION_VNIN: { techhub: true, franceverified: true, verifyplatform: true },
  NIN_VALIDATION_JAMB: { franceverified: true },
  NIN_VALIDATION_SIM: { techhub: true, verifyplatform: true },
  NIN_VALIDATION_UPDATE_RECORDS: { techhub: true, verifyplatform: true },
  NIN_PERSONALIZATION: { techhub: true, abjiktech: true, verifyplatform: true },
  BVN_RETRIEVAL: { techhub: true, abjiktech: true, verifyplatform: true },
  IPE_CLEARANCE: { hkverify: true, techhub: true, abjiktech: true, franceverified: true, hubbu: true, verifyplatform: true }
};

export function manualDispatchProviders(service: string): ManualDispatchProvider[] {
  const supported = SERVICE_PROVIDERS[service];
  const providers: ManualDispatchProvider[] = [];
  if (supported?.hkverify) providers.push('hkverify');
  if (supported?.techhub) providers.push('techhub');
  if (supported?.abjiktech) providers.push('abjiktech');
  if (supported?.franceverified) providers.push('franceverified');
  if (supported?.hubbu) providers.push('hubbu');
  if (supported?.verifyplatform) providers.push('verifyplatform');
  return providers;
}

export async function manualDispatchProviderConfigured(service: string, provider: ManualDispatchProvider): Promise<boolean> {
  if (!manualDispatchProviders(service).includes(provider)) return false;
  if (!await isProviderEnabled(provider)) return false;
  if (provider === 'hkverify') return hkVerifyService.isConfigured();
  if (provider === 'franceverified') return Boolean(env.FRANCEVERIFIED_API_KEY);
  if (provider === 'abjiktech') return Boolean(env.ABJIKTECH_API_KEY);
  if (provider === 'hubbu') return hubbuIsConfigured();
  if (provider === 'verifyplatform') return verifyPlatformService.isConfigured();
  const serviceNeedsBvn = service.startsWith('BVN_');
  return Boolean(serviceNeedsBvn
    ? env.TECHHUB_BVN_API_KEY || env.TECHHUB_API_KEY
    : env.TECHHUB_NIN_API_KEY || env.TECHHUB_API_KEY);
}

function providerDisplayName(provider: ManualDispatchProvider) {
  return provider === 'hkverify' ? 'HK Verify'
    : provider === 'techhub' ? 'Techhub'
    : provider === 'abjiktech' ? 'AbjikTech'
      : provider === 'franceverified' ? 'FranceVerified' : provider === 'verifyplatform' ? 'VerifyPlatform' : 'Hubbu';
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

function definitiveProviderRejection(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const root = raw as Record<string, unknown>;
  if (root.__classifiedState === 'failure') return true;
  if (root.__classifiedState === 'unknown' || root.pending === true) return false;
  const httpStatus = Number(root.__httpStatus);
  if (Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 409) return true;
  const layers = [root, root.data, root.result, root.response].filter((value): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value)));
  const statuses = layers.flatMap((layer) => [layer.status, layer.state, layer.outcome]).filter((value): value is string => typeof value === 'string').map((value) => value.trim().toLowerCase());
  if (statuses.some((status) => ['pending', 'processing', 'in_progress', 'in progress', 'queued', 'accepted', 'submitted'].includes(status))) return false;
  if (layers.some((layer) => layer.success === true || layer.ok === true)) return false;
  if (layers.some((layer) => layer.success === false || layer.ok === false)) return true;
  if (statuses.some((status) => ['failed', 'failure', 'error', 'rejected', 'declined'].includes(status))) return true;
  const messages = layers.flatMap((layer) => [layer.message, layer.error, layer.detail, layer.response_description]).filter((value): value is string => typeof value === 'string').join(' ').toLowerCase();
  return /insufficient|low balance|not enough balance|balance too low|no record found|not accepted|rejected|invalid|failed|declined|unauthori[sz]ed|forbidden/.test(messages);
}

async function submitToProvider(service: string, provider: ManualDispatchProvider, metadata: Record<string, unknown>, pii: Record<string, unknown>, reference: string) {
  const { validationType, ipeType } = serviceAndOperational(metadata);
  if (!await manualDispatchProviderConfigured(service, provider)) throw new ApiError(422, `${providerDisplayName(provider)} is not configured or does not support this service.`, 'MANUAL_PROVIDER_UNAVAILABLE');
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
      return provider === 'verifyplatform'
        ? verifyPlatformService.submitNinValidation(requiredString(pii, 'nin'), validationType)
        : provider === 'franceverified'
          ? submitNinValidationFV(requiredString(pii, 'nin'), validationType)
          : techhubService.submitNinValidation(requiredString(pii, 'nin'), validationType);
    case 'NIN_VALIDATION_GENERAL':
    case 'NIN_VALIDATION_SIM':
    case 'NIN_VALIDATION_UPDATE_RECORDS':
    case 'NIN_VALIDATION_VNIN':
    case 'NIN_VALIDATION_JAMB':
      return provider === 'verifyplatform'
        ? verifyPlatformService.submitNinValidation(requiredString(pii, 'nin'), validationType)
        : provider === 'franceverified'
          ? submitNinValidationFV(requiredString(pii, 'nin'), validationType)
          : techhubService.submitNinValidation(requiredString(pii, 'nin'), validationType);
    case 'NIN_PERSONALIZATION':
      return provider === 'verifyplatform' ? verifyPlatformService.submitPersonalization(requiredString(pii, 'tracking_id'))
        : provider === 'abjiktech' ? abjikTicketService.submitPersonalization(requiredString(pii, 'tracking_id')) : techhubService.submitPersonalization(requiredString(pii, 'tracking_id'));
    case 'BVN_RETRIEVAL': {
      const bvnRetrievalParams = {
        first_name: requiredString(pii, 'first_name'),
        last_name: requiredString(pii, 'last_name'),
        phone_number: requiredString(pii, 'phone_number')
      };
      return provider === 'verifyplatform'
        ? verifyPlatformService.submitBvnRetrieval(bvnRetrievalParams.phone_number, bvnRetrievalParams.first_name, bvnRetrievalParams.last_name)
        : provider === 'abjiktech'
        ? abjikTicketService.submitBvnRetrieval(bvnRetrievalParams)
        : techhubService.submitBvnRetrieval(bvnRetrievalParams);
    }
    case 'IPE_CLEARANCE':
      return provider === 'hkverify'
        ? hkVerifyService.submitIpe(requiredString(pii, 'tracking_id'))
        : provider === 'verifyplatform'
        ? ipeType === 'modification_ipe' ? verifyPlatformService.submitIpeModification(requiredString(pii, 'tracking_id')) : verifyPlatformService.submitIpe(requiredString(pii, 'tracking_id'))
        : provider === 'abjiktech'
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
  if (!await manualDispatchProviderConfigured(service, params.provider)) {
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
  let outcomeUnknown = false;
  try {
    const result = await submitToProvider(service, params.provider, metadata, pii, current.reference);
    accepted = result.ok || result.accepted === true || result.pending === true;
    if (!result.ok || !result.ticketId) {
      const rejected = !accepted && definitiveProviderRejection(result.raw);
      outcomeUnknown = !accepted && !rejected;
      throw new ApiError(502, result.message || 'The provider did not accept this request.', rejected ? 'MANUAL_PROVIDER_REJECTED' : 'MANUAL_PROVIDER_OUTCOME_UNKNOWN');
    }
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
    // VerifyPlatform explicitly rejects rate-limited personalization requests
    // with a message confirming that processing did not start and no provider
    // charge was made. Treat that response as a safe rejection so the original
    // customer/partner request returns to the manual queue and can be retried.
    const verifyPlatformSafeRejection = params.provider === 'verifyplatform'
      && error instanceof ApiError
      && error.code === 'VERIFYPLATFORM_REQUEST_FAILED'
      && /too many requests|rate.?limit|not processed|not been charged|no charge/i.test(message)
      && (() => {
        const raw = (error as ApiError & { providerRaw?: unknown }).providerRaw;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
        const root = raw as Record<string, unknown>;
        const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : {};
        const response = root.response && typeof root.response === 'object' ? root.response as Record<string, unknown> : {};
        const ticket = root.transaction_id ?? root.ticket_id ?? root.tracking_id ?? data.transaction_id ?? data.ticket_id ?? data.tracking_id ?? response.transaction_id;
        return !ticket && definitiveProviderRejection(raw);
      })();
    const definitiveRejection = error instanceof ApiError
      && (error.code === 'MANUAL_PROVIDER_REJECTED' || verifyPlatformSafeRejection);
    if (!accepted && !outcomeUnknown && !definitiveRejection) {
      outcomeUnknown = true;
    }
    if (accepted || outcomeUnknown) {
      // Keep the dispatch lock if the provider accepted but the local ticket
      // could not be recorded, or if its response left acceptance uncertain.
      // Neither case is safe to retry against another paid provider.
      const recoveryStatus = accepted ? 'accepted_unrecorded' : 'outcome_unknown';
      const recoveryMetadata = { ...metadata, ...(params.automatic ? { auto_dispatch: { status: recoveryStatus, attempted_at: startedAt, preferred_provider: params.preferredProvider ?? params.provider, provider: params.provider, error: message } } : {}), manual_dispatch: { provider: params.provider, status: recoveryStatus, started_at: startedAt, error: message } } as Prisma.InputJsonValue;
      if (isPartner) await prisma.partnerTransaction.update({ where: { id: params.id }, data: { provider: 'manual_dispatching', metadata: recoveryMetadata } });
      else await prisma.transaction.update({ where: { id: params.id }, data: { provider: 'manual_dispatching', metadata: recoveryMetadata } });
    } else {
      const history = Array.isArray(metadata.manual_dispatch_history) ? metadata.manual_dispatch_history : [];
      const failedMetadata = { ...metadata, ...(params.automatic ? { auto_dispatch: { status: 'provider_rejected', attempted_at: startedAt, preferred_provider: params.preferredProvider ?? params.provider, provider: params.provider, error: message } } : {}), manual_dispatch: { provider: params.provider, status: 'failed', started_at: startedAt, error: message }, manual_dispatch_history: [...history, { provider: params.provider, status: 'rejected', started_at: startedAt, error: message }] } as Prisma.InputJsonValue;
      if (isPartner) await prisma.partnerTransaction.update({ where: { id: params.id }, data: { provider: 'manual', metadata: failedMetadata } });
      else await prisma.transaction.update({ where: { id: params.id }, data: { provider: 'manual', metadata: failedMetadata } });
    }
    if (accepted || outcomeUnknown) throw new ApiError(502, message, 'MANUAL_PROVIDER_OUTCOME_UNKNOWN');
    if (verifyPlatformSafeRejection) {
      throw new ApiError(502, 'The provider rejected this request before processing it. It is back in the manual dispatch queue and can be retried.', 'MANUAL_PROVIDER_REJECTED');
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

/** Releases only an active dispatch whose previous provider outcome is
 * explicitly unknown and has no recorded ticket, so an admin can retry or
 * switch providers after reconciling the previous attempt. */
export async function authorizeUnknownManualDispatchRetry(source: 'customer' | 'partner', id: string) {
  const isPartner = source === 'partner';
  const current = isPartner
    ? await prisma.partnerTransaction.findUnique({ where: { id } })
    : await prisma.transaction.findUnique({ where: { id } });
  const metadata = (current?.metadata as Record<string, unknown> | null) ?? {};
  const dispatch = metadata.manual_dispatch as Record<string, unknown> | undefined;
  if (!current || current.type !== TransactionType.IDENTITY_SERVICE_REQUEST
    || (current.status !== TransactionStatus.PENDING && current.status !== TransactionStatus.PROCESSING)
    || current.provider !== 'manual_dispatching'
    || dispatch?.status !== 'outcome_unknown') {
    throw new ApiError(409, 'This request is not eligible for an uncertain-outcome retry. Refresh the queue and review its current provider status.', 'MANUAL_RETRY_NOT_ALLOWED');
  }
  const service = serviceAndOperational(metadata).service;
  const history = Array.isArray(metadata.manual_dispatch_history) ? metadata.manual_dispatch_history : [];
  const updatedMetadata = {
    ...metadata,
    manual_dispatch: { ...dispatch, status: 'retry_authorized', authorized_at: new Date().toISOString() },
    manual_dispatch_history: [...history, { provider: dispatch.provider, status: 'outcome_unknown_retry_authorized', authorized_at: new Date().toISOString(), error: dispatch.error, ...(current.providerRef ? { previous_provider_ref: current.providerRef } : {}), ...(typeof metadata.ticket_id === 'string' ? { previous_ticket_id: metadata.ticket_id } : {}) }]
  } as Prisma.InputJsonValue;
  const where = {
    id,
    status: { in: [TransactionStatus.PENDING, TransactionStatus.PROCESSING] },
    provider: 'manual_dispatching',
    metadata: { path: ['manual_dispatch', 'status'], equals: 'outcome_unknown' }
  };
  const changed = isPartner
    ? await prisma.partnerTransaction.updateMany({ where, data: { provider: 'manual', metadata: updatedMetadata } })
    : await prisma.transaction.updateMany({ where, data: { provider: 'manual', metadata: updatedMetadata } });
  if (changed.count !== 1) throw new ApiError(409, 'Another admin updated this request. Refresh the dispatch queue before retrying.', 'MANUAL_RETRY_RACE');
  return { service, previousProvider: String(dispatch.provider ?? 'unknown') };
}

export function dispatchManualRequestAutomatically(source: 'customer' | 'partner', id: string, provider: ManualDispatchProvider, preferredProvider: ManualDispatchProvider) {
  return claimManualDispatch({ source, id, provider, preferredProvider, automatic: true });
}

export function listManualTicketServices() {
  return Object.keys(SERVICE_PROVIDERS);
}
