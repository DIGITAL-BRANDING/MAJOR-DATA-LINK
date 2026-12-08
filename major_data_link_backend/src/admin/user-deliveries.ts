import { readFile } from 'node:fs/promises';
import type { Request, Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { createUserDelivery } from '../services/user-delivery.service.js';
import { createManualResultSlip } from '../services/manual-result-slip.service.js';
import { notifyUser } from '../services/notification.service.js';
import { sendAdminEmail } from '../lib/email.js';
import { logAdminAction } from './audit.js';
import type { AdminSessionUser } from './auth.js';

declare module 'express-session' { interface SessionData { adminUser?: AdminSessionUser; } }
type Upload = { filepath?: string; path?: string; originalFilename?: string; name?: string; mimetype?: string; type?: string };
const value = (req: Request, name: string) => { const v = (req as unknown as { fields?: Record<string, string | string[]> }).fields?.[name]; return typeof v === 'string' ? v.trim() : ''; };
const upload = (req: Request) => { const v = (req as unknown as { files?: Record<string, Upload | Upload[]> }).files?.file; return Array.isArray(v) ? v[0] : v; };

export function registerUserDeliveryRoutes(router: Router) {
  router.get('/user-deliveries', async (req, res) => {
    const admin = req.session?.adminUser; if (!admin) return res.redirect('/admin/login');
    const rows = await prisma.userDelivery.findMany({ take: 30, orderBy: { createdAt: 'desc' }, include: { user: { select: { fullName: true, email: true } } } });
    res.type('html').send(`<!doctype html><html><head><title>User Deliveries</title><style>body{font:14px Arial;background:#f6f3ea;color:#201708;max-width:900px;margin:32px auto;padding:0 16px}section{background:#fff;border:1px solid #d4af37;border-radius:14px;padding:22px;margin:16px 0}input,textarea,select{width:100%;box-sizing:border-box;padding:10px;margin:5px 0 14px}button{background:#171106;color:#ffe9a3;border:0;border-radius:8px;padding:11px 16px;font-weight:bold}table{width:100%;border-collapse:collapse}td,th{padding:9px;border-bottom:1px solid #eadfb9;text-align:left}.hint{color:#6c5a2a}</style></head><body><p><a href="/admin">← Admin panel</a></p><h1>User Deliveries</h1><section><h2>Send a result or file to a user</h2><p class="hint">Use their email, phone number, or User ID. PDF, PNG, JPEG, or TXT up to 10MB. File is optional: when omitted, the system creates a branded PDF from the title and message. The result is also emailed to the user.</p><form method="post" enctype="multipart/form-data"><label>User email / phone / ID</label><input name="user" required><label>Title</label><input name="title" required maxlength="120"><label>Message / result details</label><textarea name="description" maxlength="500"></textarea><label>Result status (used on generated PDF)</label><select name="result_status"><option value="SUCCESS">Successful</option><option value="FAILED">Failed</option><option value="INFORMATION">Update only</option></select><label>Transaction/reference (optional)</label><input name="reference" maxlength="120"><label>Attachment (optional)</label><input type="file" name="file" accept="application/pdf,image/png,image/jpeg,text/plain"><button>Send delivery and email user</button></form></section><section><h2>Recent deliveries</h2><table><tr><th>User</th><th>File</th><th>Sent</th></tr>${rows.map(r => `<tr><td>${escape(r.user.fullName)}<br><small>${escape(r.user.email)}</small></td><td>${escape(r.title)}<br><small>${escape(r.fileName)}</small></td><td>${r.createdAt.toLocaleString()}</td></tr>`).join('')}</table></section></body></html>`);
  });
  router.post('/user-deliveries', async (req, res) => {
    const admin = req.session?.adminUser; if (!admin) return res.redirect('/admin/login');
    const userQuery = value(req, 'user'); const file = upload(req); const filePath = file?.filepath ?? file?.path;
    const user = await prisma.user.findFirst({ where: { OR: [{ id: userQuery }, { email: { equals: userQuery, mode: 'insensitive' } }, { phone: userQuery }] } });
    if (!user) return res.status(400).send('User was not found. Go back and try again.');
    const title = value(req, 'title'); const description = value(req, 'description'); const reference = value(req, 'reference') || undefined;
    if (!title) return res.status(400).send('A delivery title is required.');
    const resultText = description || title;
    const requestedStatus = value(req, 'result_status');
    const failure = /\b(fail(?:ed|ure)?|unsuccessful|declined|rejected|not found)\b/i.test(`${title} ${description}`);
    const slipStatus = requestedStatus === 'FAILED' ? 'FAILED' : requestedStatus === 'INFORMATION' ? 'INFORMATION' : requestedStatus === 'SUCCESS' ? 'SUCCESS' : failure ? 'FAILED' : 'SUCCESS';
    const bytes = filePath ? await readFile(filePath) : await createManualResultSlip({ title, reference: reference ?? 'Not provided', message: description, status: slipStatus });
    const mime = filePath ? file?.mimetype ?? file?.type ?? 'application/octet-stream' : 'application/pdf';
    const fileName = filePath ? file?.originalFilename ?? file?.name ?? 'delivery' : `result-${(reference ?? 'message').replace(/[^a-zA-Z0-9_-]/g, '-')}.pdf`;
    const delivery = await createUserDelivery({ userId: user.id, adminId: admin.id, title, description: description || undefined, reference, fileName, mimeType: mime, base64: bytes.toString('base64') });
    await notifyUser({ userId: user.id, type: 'SYSTEM', title: delivery.title, body: 'A result has been delivered. Open My Deliveries to read or download it.', data: { deliveryId: delivery.id, delivery_id: delivery.id, reference }, showAsPopup: true });
    const emailSubject = slipStatus === 'FAILED' ? `Request result: ${title} (failed)` : slipStatus === 'INFORMATION' ? `Request update: ${title}` : `Your result is ready: ${title}`;
    const email = await sendAdminEmail({ recipients: [user.email], subject: emailSubject, message: `Hello ${user.fullName},\n\n${resultText}${reference ? `\n\nReference: ${reference}` : ''}\n\nYour result is attached and is also available in My Deliveries.`, attachments: [{ filename: fileName, content: bytes, contentType: mime }] });
    if (!email.sent) console.error('[user-deliveries] result email failed', delivery.id, email.error);
    await logAdminAction({ adminId: admin.id, action: 'CREATE_USER_DELIVERY', targetType: 'UserDelivery', targetId: delivery.id, metadata: { userId: user.id, fileName: delivery.fileName, reference: delivery.reference, generated: !filePath, emailed: email.sent } });
    res.redirect('/admin/user-deliveries');
  });
}
function escape(value: string) { return value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)); }
