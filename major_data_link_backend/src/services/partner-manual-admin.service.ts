import { Prisma, TransactionStatus, TransactionType } from '@prisma/client';
import { notifyPartnerSafely } from './notification.service.js';
import { prisma } from '../lib/prisma.js';
import { openPII, mergeSealedPII } from '../lib/pii.js';
import { ApiError } from '../middleware/error.js';
import { completePartnerPurchase, reversePartnerPurchase } from './partner-wallet.service.js';
import { enqueuePartnerRequestUpdateWebhook, deliverDuePartnerWebhooks, resendPartnerTransactionWebhook } from './partner-webhook.service.js';
import { emailManualRequestStatus } from './manual-request-status-email.service.js';
import { createManualResultSlip } from './manual-result-slip.service.js';

/**
 * Every manual/non-instant service a partner can submit (see
 * partner-manual-services.service.ts's eight submit* functions) lands here
 * as a PENDING PartnerTransaction of one of these types. WALLET_FUNDING is
 * excluded on purpose - that has its own dedicated review flow with
 * different semantics (crediting money in, not delivering a service).
 * IDENTITY_SERVICE_REQUEST/NIN_VERIFICATION/BVN_VERIFICATION are also
 * excluded from this list because only manual requests and explicitly
 * manual-dispatched identity tickets are actionable by an admin (see
 * isAdminManageablePartnerRequest below).
 */
export const MANUAL_SERVICE_TRANSACTION_TYPES: TransactionType[] = [
  TransactionType.NIN_MODIFICATION,
  TransactionType.BVN_MODIFICATION,
  TransactionType.BVN_CRM,
  TransactionType.BVN_LICENSE_ONBOARDING,
  TransactionType.NEWSPAPER_PUBLICATION,
  TransactionType.BIRTH_ATTESTATION,
  TransactionType.CAC_SERVICE_REQUEST,
  TransactionType.JAMB_SERVICE_REQUEST,
  TransactionType.TIN_SERVICE_REQUEST
];

const MANUAL_VERIFICATION_TYPES: TransactionType[] = [
  TransactionType.IDENTITY_SERVICE_REQUEST,
  TransactionType.NIN_VERIFICATION,
  TransactionType.BVN_VERIFICATION
];

/** Requests an admin may complete directly, including explicitly dispatched manual tickets. */
export function isAdminManageablePartnerRequest(transaction: { type: TransactionType; provider?: string | null; metadata?: unknown }) {
  if (MANUAL_SERVICE_TRANSACTION_TYPES.includes(transaction.type)) return true;
  if (MANUAL_VERIFICATION_TYPES.includes(transaction.type) && transaction.provider === 'manual') return true;
  if (transaction.type !== TransactionType.IDENTITY_SERVICE_REQUEST || !['techhub', 'abjiktech', 'franceverified', 'hubbu', 'verifyplatform'].includes(transaction.provider ?? '')) return false;

  const metadata = transaction.metadata as Record<string, unknown> | null | undefined;
  const dispatch = metadata?.manual_dispatch as Record<string, unknown> | undefined;
  return dispatch?.status === 'submitted';
}

export function decryptPartnerManualPII(transaction: { metadata: unknown }) {
  const metadata = transaction.metadata as Record<string, unknown> | null;
  return openPII<Record<string, unknown>>(metadata?.pii);
}

/**
 * Marks a pending manual-service request done. A delivered file is
 * OPTIONAL: NIN/BVN Modification, BVN CRM, and BVN License Onboarding have
 * nothing further to hand back (the submission PDF already generated at
 * submit time *is* the deliverable an admin acts on externally) - for
 * those, leave file fields undefined and this just flips the status.
 * Newspaper Publication, Birth Attestation, CAC, and JAMB genuinely produce
 * a final document (a certificate, a gazette clipping, a JAMB printout) -
 * attach it and it is stored on the transaction's own sealed metadata,
 * retrievable by the partner from GET /identity/requests/:reference, and a
 * webhook fires either way so the partner does not have to poll.
 */
export async function completePartnerManualRequest(params: {
  transactionId: string;
  fileBase64?: string;
  fileName?: string;
  fileMime?: string;
  note?: string;
}) {
  const transaction = await prisma.partnerTransaction.findUnique({ where: { id: params.transactionId } });
  if (!transaction || !isAdminManageablePartnerRequest(transaction)) {
    throw new ApiError(404, 'Manual service request not found', 'MANUAL_REQUEST_NOT_FOUND');
  }
  if (transaction.status !== TransactionStatus.PENDING && transaction.status !== TransactionStatus.PROCESSING) {
    throw new ApiError(422, 'Only an active request can be marked complete', 'INVALID_STATUS');
  }

  const existingMetadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const requestDetails = decryptPartnerManualPII(transaction);
  const title = `${transaction.description} result`;
  const fileBytes = params.fileBase64
    ? Buffer.from(params.fileBase64.replace(/^data:[^;]+;base64,/, ''), 'base64')
    : await createManualResultSlip({ title, reference: transaction.reference, message: params.note, status: 'SUCCESS', details: requestDetails });
  const fileBase64 = fileBytes.toString('base64');
  const fileName = params.fileBase64 ? params.fileName ?? 'document' : `result-${transaction.reference}.pdf`;
  const fileMime = params.fileBase64 ? params.fileMime ?? 'application/octet-stream' : 'application/pdf';
  const sealed = mergeSealedPII(existingMetadata.pii, {
    delivered_file_base64: fileBase64,
    delivered_file_name: fileName,
    delivered_file_mime: fileMime,
    ...(params.note ? { admin_note: params.note } : {})
  });
  const completionMetadata: Record<string, unknown> = { pii: sealed };

  // No real upstream provider for any of these - 'manual' plus whatever
  // costKobo was already captured at submit time (NIN/BVN Modification, CAC,
  // Newspaper Publication and Birth Attestation all set it then) so the
  // Provider Ledger still reflects what these requests actually cost,
  // recorded once, here.
  // Retain the MANUAL-* ticket issued at submission so the partner's
  // completion webhook and subsequent status checks can identify this row.
  await completePartnerPurchase(transaction.id, 'manual', transaction.providerRef ?? undefined, transaction.costKobo ?? undefined, undefined, completionMetadata, true);
  notifyPartnerSafely({
    partnerId: transaction.partnerId,
    type: 'TRANSACTION',
    title: 'Request completed',
    body: `${transaction.description} (${transaction.reference}) is complete. Open Transactions in your portal to view the result.`,
    data: { reference: transaction.reference, status: 'success' }
  });
  await emailManualRequestStatus({ source: 'partner', requesterId: transaction.partnerId, reference: transaction.reference, description: transaction.description, status: 'SUCCESS', note: params.note, attachment: { filename: fileName, content: fileBytes, contentType: fileMime } });
  return prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
}

/** Marks a manually handled partner request as in progress and notifies the partner via API/webhook. */
export async function markPartnerManualRequestProcessing(params: { transactionId: string; note?: string }) {
  const transaction = await prisma.partnerTransaction.findUnique({ where: { id: params.transactionId } });
  if (!transaction || !isAdminManageablePartnerRequest(transaction)) {
    throw new ApiError(404, 'Manual service request not found', 'MANUAL_REQUEST_NOT_FOUND');
  }
  if (transaction.status !== TransactionStatus.PENDING && transaction.status !== TransactionStatus.PROCESSING) {
    throw new ApiError(422, 'Only an active request can be marked processing', 'INVALID_STATUS');
  }
  const claim = await prisma.partnerTransaction.updateMany({
    where: { id: transaction.id, status: transaction.status },
    data: { status: TransactionStatus.PROCESSING }
  });
  if (claim.count === 0) {
    throw new ApiError(409, 'This request changed while you were updating it. Refresh and try again.', 'MANUAL_REQUEST_STATUS_CHANGED');
  }
  const updated = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
  const message = params.note?.trim() || 'Your request is now being processed.';
  const update = await prisma.partnerRequestUpdate.create({
    data: { partnerId: updated.partnerId, partnerTransactionId: updated.id, message }
  });
  await enqueuePartnerRequestUpdateWebhook({
    partnerId: updated.partnerId,
    reference: updated.reference,
    updateId: update.id,
    message,
    status: TransactionStatus.PROCESSING
  });
  void deliverDuePartnerWebhooks(1).catch((error) => console.error('[partner-webhooks] could not deliver processing update', error));
  notifyPartnerSafely({
    partnerId: updated.partnerId,
    type: 'TRANSACTION',
    title: 'Request is processing',
    body: `${updated.description} (${updated.reference}) is now being processed.`,
    data: { reference: updated.reference, status: 'processing' }
  });
  await emailManualRequestStatus({ source: 'partner', requesterId: updated.partnerId, reference: updated.reference, description: updated.description, status: 'PROCESSING', note: message });
  return updated;
}

/** Declines a pending manual-service request and refunds the partner's wallet, via the exact same reversePartnerPurchase() every async verification submit failure already uses. */
export async function declinePartnerManualRequest(params: { transactionId: string; reason: string }) {
  const transaction = await prisma.partnerTransaction.findUnique({ where: { id: params.transactionId } });
  if (!transaction || !isAdminManageablePartnerRequest(transaction)) {
    throw new ApiError(404, 'Manual service request not found', 'MANUAL_REQUEST_NOT_FOUND');
  }
  if (transaction.status !== TransactionStatus.PENDING && transaction.status !== TransactionStatus.PROCESSING) {
    throw new ApiError(422, 'Only an active request can be declined', 'INVALID_STATUS');
  }
  await reversePartnerPurchase(transaction.id, params.reason);
  const transactionMetadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  const requestDetails = decryptPartnerManualPII(transaction);
  const fileBytes = await createManualResultSlip({ title: `${transaction.description} result`, reference: transaction.reference, message: params.reason, status: 'FAILED', details: requestDetails });
  const fileName = `result-${transaction.reference}.pdf`;
  const sealed = mergeSealedPII(transactionMetadata.pii, { delivered_file_base64: fileBytes.toString('base64'), delivered_file_name: fileName, delivered_file_mime: 'application/pdf', admin_note: params.reason });
  await prisma.partnerTransaction.update({ where: { id: transaction.id }, data: { metadata: { ...transactionMetadata, pii: sealed } as Prisma.InputJsonValue } });
  try {
    const updatedTransaction = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
    await resendPartnerTransactionWebhook(updatedTransaction);
  } catch (error) {
    console.error('[partner-manual-request] failure result webhook could not be queued', transaction.reference, error);
  }
  notifyPartnerSafely({
    partnerId: transaction.partnerId,
    type: 'TRANSACTION',
    title: 'Request declined and refunded',
    body: `${transaction.description} (${transaction.reference}) was declined: ${params.reason}. The amount has been refunded to your wallet.`,
    data: { reference: transaction.reference, status: 'reversed' }
  });
  await emailManualRequestStatus({ source: 'partner', requesterId: transaction.partnerId, reference: transaction.reference, description: transaction.description, status: 'REVERSED', note: params.reason, attachment: { filename: fileName, content: fileBytes, contentType: 'application/pdf' } });
  return prisma.partnerTransaction.findUniqueOrThrow({ where: { id: transaction.id } });
}
