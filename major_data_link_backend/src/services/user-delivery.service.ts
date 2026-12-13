import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { env } from '../config/env.js';
import { openPII, sealPII } from '../lib/pii.js';
import { notifyUser } from './notification.service.js';

const allowed = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);
const maxBytes = 10 * 1024 * 1024;
const downloadLifetimeSeconds = 300;
type StoredDelivery = { base64?: string };

function safeName(name: string) { return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'delivery'; }
function signature(userId: string, id: string, expires: number) {
  return crypto.createHmac('sha256', env.AUTH_TOKEN_SECRET).update(`delivery:${userId}:${id}:${expires}`).digest('base64url');
}

export async function createUserDelivery(input: { userId: string; adminId: string; title: string; description?: string; fileName: string; mimeType: string; base64: string; reference?: string; sendNotification?: boolean }) {
  const bytes = Buffer.from(input.base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (!bytes.length || bytes.length > maxBytes) throw new Error('File must be between 1 byte and 10MB');
  const mimeType = resolveDeliveryMimeType(input.fileName, input.mimeType, bytes);
  const fileName = safeName(input.fileName);
  // Files are AES-GCM sealed in our Postgres database. No Supabase Storage
  // bucket or public object URL is used for new deliveries.
  const delivery = await prisma.userDelivery.create({ data: {
    userId: input.userId, createdByAdminId: input.adminId, title: input.title,
    description: input.description, fileName, mimeType,
    filePath: `internal:${crypto.randomUUID()}`,
    inlineData: sealPII({ base64: bytes.toString('base64') }),
    fileSize: bytes.length, reference: input.reference
  } });
  if (input.sendNotification !== false) {
    const referenceText = input.reference ? ` Reference: ${input.reference}.` : '';
    try {
      await notifyUser({
        userId: input.userId,
        type: 'SYSTEM',
        title: 'New result delivered',
        body: `“${input.title}” is now available in My Deliveries.${referenceText} Open it to view or download your file.`,
        data: { deliveryId: delivery.id, delivery_id: delivery.id, reference: input.reference ?? '' },
        dedupeKey: `user-delivery:${delivery.id}`,
        showAsPopup: true
      });
    } catch (error) {
      console.error('[user-deliveries] could not notify user about delivery', delivery.id, error);
    }
  }
  return delivery;
}

function resolveDeliveryMimeType(fileName: string, declaredType: string, bytes: Buffer) {
  const name = fileName.toLowerCase();
  const type = declaredType.toLowerCase().split(';', 1)[0].trim();
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (name.endsWith('.docx') && ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream'].includes(type) && bytes.subarray(0, 4).toString('ascii') === 'PK\u0003\u0004') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (name.endsWith('.doc') && ['application/msword', 'application/octet-stream'].includes(type) && bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'application/msword';
  if ((name.endsWith('.txt') || type === 'text/plain') && !bytes.includes(0)) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return 'text/plain'; } catch { /* reject invalid text */ }
  }
  if (allowed.has(type)) throw new Error('The uploaded file content does not match its file type. Please upload a valid PDF, PNG, JPEG, TXT, DOC, or DOCX file.');
  throw new Error('Unsupported delivery file type. Please upload a valid PDF, PNG, JPEG, TXT, DOC, or DOCX file.');
}

export async function listUserDeliveries(userId: string) {
  return prisma.userDelivery.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 100 });
}

export async function signedDeliveryUrl(userId: string, id: string) {
  const row = await prisma.userDelivery.findFirst({ where: { id, userId } });
  if (!row) return null;
  // Do not silently fall back to old Supabase objects. Re-upload legacy files
  // through Admin so every active delivery uses the protected in-system store.
  if (!row.inlineData) throw new Error('This legacy delivery must be re-uploaded securely by an administrator');
  const expires = Math.floor(Date.now() / 1000) + downloadLifetimeSeconds;
  return { row, path: `/api/deliveries/${row.id}/content?expires=${expires}&signature=${signature(userId, row.id, expires)}`, expires };
}

export function isValidDeliverySignature(userId: string, id: string, expiresRaw: string | undefined, provided: string | undefined) {
  const expires = Number(expiresRaw);
  if (!Number.isSafeInteger(expires) || expires < Math.floor(Date.now() / 1000) || !provided) return false;
  const expected = signature(userId, id, expires);
  try { return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected)); } catch { return false; }
}

export async function readUserDeliveryContent(userId: string, id: string) {
  const row = await prisma.userDelivery.findFirst({ where: { id, userId } });
  if (!row || !row.inlineData) return null;
  const stored = openPII<StoredDelivery>(row.inlineData);
  if (!stored?.base64) return null;
  const bytes = Buffer.from(stored.base64, 'base64');
  if (!bytes.length || bytes.length > maxBytes) return null;
  return { row, bytes };
}
