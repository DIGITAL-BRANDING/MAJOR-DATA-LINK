import { Prisma, TransactionStatus, TransactionType, type PartnerTransaction } from '@prisma/client';
import { env } from '../config/env.js';
import { koboToNaira } from '../lib/money.js';
import { decryptPII } from '../lib/pii-encryption.js';
import { encryptPII } from '../lib/pii-encryption.js';
import { openPII, sealPII } from '../lib/pii.js';
import { prisma } from '../lib/prisma.js';
import { ApiError } from '../middleware/error.js';
import { debitWallet, refundWallet } from './wallet.service.js';
import { debitPartnerWallet, reversePartnerPurchase } from './partner-wallet.service.js';
import { resolvePartnerServicePrice } from './partner-service-pricing.service.js';
import { discountPartnerServicePrice, getPartnerSubscriptionDiscounts } from './partner-service-pricing.service.js';

export type ExamPinType = 'WAEC' | 'NECO' | 'NABTEB' | 'NBAIS';
const DEFAULTS: Record<ExamPinType, { service: string; label: string; price: number }> = {
  WAEC: { service: 'WAEC_PIN', label: 'WAEC Result Checker PIN', price: env.RESULT_PIN_WAEC_DEFAULT_PRICE_NAIRA },
  NECO: { service: 'NECO_PIN', label: 'NECO Result Checker Token', price: env.RESULT_PIN_NECO_DEFAULT_PRICE_NAIRA },
  NABTEB: { service: 'NABTEB_PIN', label: 'NABTEB Result Checker PIN', price: env.RESULT_PIN_NABTEB_DEFAULT_PRICE_NAIRA },
  NBAIS: { service: 'NBAIS_PIN', label: 'NBAIS Result Checker Token', price: env.RESULT_PIN_NBAIS_DEFAULT_PRICE_NAIRA }
};
function priceToKobo(amount: number) { return BigInt(Math.round(amount * 100)); }

async function getOrCreateServicePricingRow(examType: ExamPinType) {
  const defaults = DEFAULTS[examType];
  const existing = await prisma.servicePricing.findUnique({ where: { service: defaults.service } });
  if (existing) return existing;
  try { return await prisma.servicePricing.create({ data: { service: defaults.service, label: defaults.label, provider: 'inventory', providerCostKobo: priceToKobo(defaults.price) } }); }
  catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return prisma.servicePricing.findUniqueOrThrow({ where: { service: defaults.service } });
    throw error;
  }
}

export async function getResultPinPrice(examType: ExamPinType) {
  const row = await getOrCreateServicePricingRow(examType);
  if (!row.isActive) throw new ApiError(422, `${DEFAULTS[examType].label} is currently unavailable`, 'SERVICE_INACTIVE');
  const unitKobo = row.sellingPriceKobo ?? row.providerCostKobo;
  return { service: row.service, label: row.label, unitPrice: koboToNaira(unitKobo), providerCost: koboToNaira(row.providerCostKobo), sellingPrice: row.sellingPriceKobo ? koboToNaira(row.sellingPriceKobo) : null, isActive: row.isActive };
}
export async function listResultPinPrices() { return Promise.all((Object.keys(DEFAULTS) as ExamPinType[]).map(getResultPinPrice)); }
export async function listServicePricesForAdmin() {
  const rows = await Promise.all((Object.keys(DEFAULTS) as ExamPinType[]).map(getOrCreateServicePricingRow));
  return rows.map((row) => ({ service: row.service, label: row.label, provider_cost: koboToNaira(row.providerCostKobo), selling_price: row.sellingPriceKobo ? koboToNaira(row.sellingPriceKobo) : null, partner_selling_price: row.partnerSellingPriceKobo ? koboToNaira(row.partnerSellingPriceKobo) : null, is_active: row.isActive }));
}
export async function updateServicePrice(service: string, input: { sellingPrice?: number | null; partnerSellingPrice?: number | null; providerCost?: number; isActive?: boolean; provider?: string }) {
  // Result PINs are always delivered from stock. Keep the provider label
  // pinned to inventory even if a generic admin pricing form submits a stale
  // Alrahuz/Bilal value from an older browser tab.
  const isResultPin = Object.values(DEFAULTS).some((item) => item.service === service);
  return prisma.servicePricing.update({ where: { service }, data: {
    ...(input.sellingPrice !== undefined && { sellingPriceKobo: input.sellingPrice === null ? null : priceToKobo(input.sellingPrice) }),
    ...(input.partnerSellingPrice !== undefined && { partnerSellingPriceKobo: input.partnerSellingPrice === null ? null : priceToKobo(input.partnerSellingPrice) }),
    ...(input.providerCost !== undefined && { providerCostKobo: priceToKobo(input.providerCost) }),
    ...(input.isActive !== undefined && { isActive: input.isActive }), ...(isResultPin ? { provider: 'inventory' } : input.provider !== undefined ? { provider: input.provider } : {})
  } });
}
export async function applyServiceMarkup(params: { provider: 'techhub' | 'inventory'; markupNaira: number; markupPercent: number }) {
  const rows = await prisma.servicePricing.findMany({ where: { provider: params.provider } }); let updated = 0; let skipped = 0;
  for (const row of rows) { const cost = koboToNaira(row.providerCostKobo); const price = Math.ceil(cost + cost * params.markupPercent / 100 + params.markupNaira); if (price <= 0) { skipped++; continue; } await prisma.servicePricing.update({ where: { id: row.id }, data: { sellingPriceKobo: priceToKobo(price) } }); updated++; }
  return { updated, skipped };
}
type Delivered = { pins: string[]; serials: string[] };
function delivered(metadata: unknown): Delivered { const pii = openPII<Delivered>((metadata as Record<string, unknown> | null)?.pii); return { pins: pii?.pins ?? [], serials: pii?.serials ?? [] }; }

function partnerResultPinReplay(transaction: PartnerTransaction, params: { examType: ExamPinType; quantity: number }) {
  const metadata = (transaction.metadata as Record<string, unknown> | null) ?? {};
  if (metadata.exam_type !== params.examType || Number(metadata.quantity) !== params.quantity) {
    throw new ApiError(409, 'This Idempotency-Key was already used for a different order.', 'IDEMPOTENCY_KEY_CONFLICT');
  }
  if (transaction.status === TransactionStatus.SUCCESS) {
    const secrets = delivered(transaction.metadata);
    const amount = koboToNaira(transaction.amountKobo);
    return { status: true as const, message: 'Transaction already processed', reference: transaction.reference, examType: params.examType, quantity: params.quantity, unitPrice: Number(metadata.unit_price) || amount / params.quantity, amount, pin: secrets.pins[0], pins: secrets.pins, serial: secrets.serials[0], serials: secrets.serials, balanceAfter: koboToNaira(transaction.balanceAfterKobo) };
  }
  if (transaction.status === TransactionStatus.PENDING || transaction.status === TransactionStatus.PROCESSING) {
    throw new ApiError(409, 'This purchase is already being processed. Retry later with the same Idempotency-Key.', 'RESULT_PIN_PURCHASE_PENDING');
  }
  throw new ApiError(409, 'This purchase was already reversed. Submit a new order with a new Idempotency-Key.', 'RESULT_PIN_PURCHASE_REVERSED');
}

export async function addResultPinStock(params: { examType: ExamPinType; entries: { pin: string; serial?: string }[]; purchaseCostNaira: number; sourceReference?: string; adminId: string }) {
  if (!params.entries.length) throw new ApiError(422, 'Add at least one PIN', 'INVALID_STOCK');
  await prisma.resultPinInventory.createMany({ data: params.entries.map((entry) => ({
    examType: params.examType, pinEncrypted: encryptPII(entry.pin), serialEncrypted: entry.serial ? encryptPII(entry.serial) : null,
    purchaseCostKobo: priceToKobo(params.purchaseCostNaira), sourceReference: params.sourceReference || null, addedByAdminId: params.adminId
  })) });
  return { added: params.entries.length };
}

export async function getResultPinStockSummary() {
  const grouped = await prisma.resultPinInventory.groupBy({ by: ['examType', 'status'], _count: { _all: true }, _sum: { purchaseCostKobo: true } });
  return grouped.map((row) => ({ examType: row.examType, status: row.status, count: row._count._all, totalCost: koboToNaira(row._sum.purchaseCostKobo ?? 0n) }));
}

/** Locks and consumes stock in one database transaction, preventing duplicate PIN delivery. */
async function allocateStock(params: { examType: ExamPinType; quantity: number; userId?: string; partnerId?: string; transactionId: string; unitPrice: number }) {
  return prisma.$transaction(async (tx) => {
    // PostgreSQL requires LIMIT before the row-locking clause. With FOR UPDATE
    // before LIMIT, every purchase fails during allocation and is refunded.
    const ids = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "ResultPinInventory" WHERE "examType" = ${params.examType} AND "status" = 'AVAILABLE' ORDER BY "createdAt" ASC LIMIT ${params.quantity} FOR UPDATE SKIP LOCKED`;
    if (ids.length !== params.quantity) return null;
    const rows = await tx.resultPinInventory.findMany({ where: { id: { in: ids.map((r) => r.id) } } });
    const pins = rows.map((row) => decryptPII(row.pinEncrypted));
    // Preserve one serial slot per PIN so the client can pair each printed
    // card with its own serial even when some inventory entries omit one.
    const serials = rows.map((row) => row.serialEncrypted ? decryptPII(row.serialEncrypted) : '');
    const costKobo = rows.reduce((sum, row) => sum + row.purchaseCostKobo, 0n);
    await tx.resultPinInventory.updateMany({ where: { id: { in: ids.map((r) => r.id) }, status: 'AVAILABLE' }, data: { status: 'SOLD', soldToUserId: params.userId, soldToPartnerId: params.partnerId, transactionId: params.transactionId, soldAt: new Date() } });
    const metadata = { service: DEFAULTS[params.examType].service, exam_type: params.examType, quantity: params.quantity, unit_price: params.unitPrice, inventory_ids: ids.map((r) => r.id), pii: sealPII({ pins, serials }) } as Prisma.InputJsonValue;
    if (params.partnerId) await tx.partnerTransaction.update({ where: { id: params.transactionId }, data: { status: TransactionStatus.SUCCESS, provider: 'inventory', costKobo, metadata } });
    else await tx.transaction.update({ where: { id: params.transactionId }, data: { status: TransactionStatus.SUCCESS, provider: 'inventory', costKobo, metadata } });
    return { pins, serials };
  });
}

export async function getPartnerResultPinPrices(partnerId: string) {
  const discounts = await getPartnerSubscriptionDiscounts(partnerId);
  const rows = await Promise.all((Object.keys(DEFAULTS) as ExamPinType[]).map(async (examType) => {
    const pricing = await getOrCreateServicePricingRow(examType);
    const partnerPrice = await prisma.partnerServicePrice.findUnique({ where: { partnerId_service: { partnerId, service: pricing.service } }, select: { priceKobo: true } });
    const partnerRate = pricing.partnerSellingPriceKobo;
    const access = await prisma.partnerServiceAccess.findUnique({ where: { partnerId_service: { partnerId, service: pricing.service } }, select: { isEnabled: true } });
    const available = await prisma.resultPinInventory.count({ where: { examType, status: 'AVAILABLE' } });
    const sharedPrice = pricing.sellingPriceKobo ?? pricing.providerCostKobo;
    const unitPrice = koboToNaira(discountPartnerServicePrice(partnerPrice?.priceKobo ?? partnerRate ?? sharedPrice, discounts.get(pricing.service) ?? 0));
    return { exam_type: examType, service: pricing.service, label: pricing.label, unit_price: unitPrice, in_stock: available, is_active: access?.isEnabled !== false && pricing.isActive };
  }));
  return rows;
}

export async function purchasePartnerResultPin(params: { partnerId: string; examType: ExamPinType; quantity: number; idempotencyKey: string }) {
  const previous = await prisma.partnerTransaction.findUnique({ where: { partnerId_idempotencyKey: { partnerId: params.partnerId, idempotencyKey: params.idempotencyKey } } });
  if (previous) return partnerResultPinReplay(previous, params);
  const price = await getResultPinPrice(params.examType);
  const service = price.service;
  const pricing = await prisma.servicePricing.findUnique({ where: { service }, select: { partnerSellingPriceKobo: true } });
  const sharedPartnerPrice = pricing?.partnerSellingPriceKobo ? koboToNaira(pricing.partnerSellingPriceKobo) : price.unitPrice;
  const unitPrice = await resolvePartnerServicePrice(params.partnerId, service, sharedPartnerPrice);
  const debit = await debitPartnerWallet({ partnerId: params.partnerId, amount: unitPrice * params.quantity, type: TransactionType.RESULT_PIN, description: `${params.examType} result checker token x${params.quantity}`, metadata: { pricing_service: service, exam_type: params.examType, quantity: params.quantity, provider: 'inventory' } as Prisma.InputJsonValue, idempotencyKey: params.idempotencyKey });
  if (debit.reused) {
    return partnerResultPinReplay(debit.transaction, params);
  }
  try {
    const stock = await allocateStock({ examType: params.examType, quantity: params.quantity, partnerId: params.partnerId, transactionId: debit.transaction.id, unitPrice });
    if (!stock) throw new ApiError(409, `There is not enough ${params.examType} stock to complete this order. Your wallet has been refunded.`, 'RESULT_PIN_OUT_OF_STOCK');
    void import('./partner-webhook.service.js')
      .then(async ({ enqueuePartnerTransactionWebhook, deliverDuePartnerWebhooks }) => {
        const transaction = await prisma.partnerTransaction.findUniqueOrThrow({ where: { id: debit.transaction.id } });
        await enqueuePartnerTransactionWebhook(transaction);
        return deliverDuePartnerWebhooks(1);
      })
      .catch((error) => console.error('[partner-webhooks] result token purchase completed but event could not be queued', debit.transaction.id, error));
    return { status: true, message: 'Purchase successful', reference: debit.transaction.reference, examType: params.examType, quantity: params.quantity, unitPrice, amount: koboToNaira(debit.transaction.amountKobo), pin: stock.pins[0], pins: stock.pins, serial: stock.serials[0], serials: stock.serials, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
  } catch (error) {
    await reversePartnerPurchase(debit.transaction.id, error instanceof Error ? error.message : 'Exam token allocation failed');
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, 'Token delivery failed and your wallet has been refunded.', 'RESULT_PIN_DELIVERY_FAILED');
  }
}

export async function purchaseResultPin(params: { userId: string; examType: ExamPinType; quantity: number; idempotencyKey?: string }) {
  const price = await getResultPinPrice(params.examType);
  const debit = await debitWallet({ userId: params.userId, amount: price.unitPrice * params.quantity, type: TransactionType.RESULT_PIN, description: `${params.examType} result checker PIN x${params.quantity}`, metadata: { exam_type: params.examType, quantity: params.quantity, unit_price: price.unitPrice, provider: 'inventory' } as Prisma.InputJsonValue, idempotencyKey: params.idempotencyKey });
  if (debit.reused) {
    if (debit.transaction.status === TransactionStatus.PENDING) {
      // The first request owns fulfilment. A simultaneous retry must not
      // reserve a second set of cards for the same idempotency key.
      return { status: false as const, message: 'This PIN purchase is already being processed. Please retry shortly using the same request.', reference: debit.reference, pin: undefined, pins: [], serial: undefined, serials: [], balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
    }
    const secrets = delivered(debit.transaction.metadata);
    return { status: debit.transaction.status === TransactionStatus.SUCCESS ? ('success' as const) : false, message: 'Transaction already processed', reference: debit.reference, pin: secrets.pins[0], pins: secrets.pins, serial: secrets.serials[0], serials: secrets.serials, balanceAfter: koboToNaira(debit.transaction.balanceAfterKobo) };
  }
  try {
    const stock = await allocateStock({ examType: params.examType, quantity: params.quantity, userId: params.userId, transactionId: debit.transaction.id, unitPrice: price.unitPrice });
    if (!stock) throw new ApiError(409, 'The last available PIN was just sold. Your wallet will be refunded.', 'RESULT_PIN_OUT_OF_STOCK');
    return { status: 'success' as const, message: 'PIN purchase successful', reference: debit.reference, pin: stock.pins[0], pins: stock.pins, serial: stock.serials[0], serials: stock.serials, balanceAfter: debit.balanceAfter };
  } catch (error) {
    console.error('[result-pin] stock allocation failed; refunding purchase', error);
    await prisma.transaction.update({ where: { id: debit.transaction.id }, data: { status: TransactionStatus.FAILED, provider: 'inventory' } });
    await refundWallet({ transactionId: debit.transaction.id, userId: params.userId });
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, 'PIN delivery failed and your wallet has been refunded. Please try again.', 'RESULT_PIN_DELIVERY_FAILED');
  }
}
