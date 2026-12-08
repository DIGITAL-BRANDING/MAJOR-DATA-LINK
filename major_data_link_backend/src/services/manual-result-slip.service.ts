import PDFDocument from 'pdfkit';

type SlipStatus = 'SUCCESS' | 'FAILED' | 'INFORMATION';

/** Creates a compact branded PDF so a text-only admin result is still a real delivery. */
export async function createManualResultSlip(params: {
  title: string;
  reference: string;
  message?: string;
  status?: SlipStatus;
  details?: Record<string, unknown> | null;
}) {
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: params.title, Author: 'K-Tech Solutions' } });
  const chunks: Buffer[] = [];
  const output = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const status = params.status ?? 'INFORMATION';
  const color = status === 'FAILED' ? '#b42318' : status === 'SUCCESS' ? '#137547' : '#0b2f73';
  const label = status === 'FAILED' ? 'REQUEST FAILED' : status === 'SUCCESS' ? 'REQUEST COMPLETED' : 'REQUEST UPDATE';

  doc.rect(0, 0, 595.28, 112).fill('#0b2f73');
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(20).text('K-TECH SOLUTIONS', 48, 34);
  doc.fillColor('#f6d36b').fontSize(9).text('OFFICIAL SERVICE RESULT', 48, 67, { characterSpacing: 1.2 });
  doc.fillColor(color).font('Helvetica-Bold').fontSize(16).text(label, 48, 138);
  doc.fillColor('#172033').fontSize(14).text(params.title, 48, 169, { width: 499 });
  doc.fillColor('#64748b').font('Helvetica').fontSize(9).text(`Reference: ${params.reference}`, 48, 198, { width: 499 });
  doc.moveTo(48, 220).lineTo(547, 220).strokeColor('#d8e0eb').stroke();

  const detailRows = Object.entries(params.details ?? {})
    .map(([key, value]): readonly [string, string] | null => {
      const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
      const label = normalized === 'nin' || normalized === 'ninnumber' ? 'NIN'
        : normalized === 'bvn' || normalized === 'bvnnumber' ? 'BVN'
        : normalized.includes('tracking') && normalized.includes('new') ? 'New Tracking ID'
        : normalized.includes('tracking') ? 'Tracking ID'
        : normalized === 'ticketid' ? 'Ticket ID' : null;
      return label && typeof value === 'string' && value.trim() ? [label, value.trim()] as const : null;
    })
    .filter((row): row is readonly [string, string] => row !== null);
  let y = 238;
  for (const [labelText, value] of detailRows) {
    doc.fillColor('#64748b').font('Helvetica').fontSize(10).text(labelText, 48, y, { width: 145 });
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(10).text(value, 193, y, { width: 354 });
    y += 26;
  }
  if (detailRows.length) y += 4;
  doc.fillColor('#0b2f73').font('Helvetica-Bold').fontSize(11).text('ADMIN MESSAGE', 48, y);
  y += 22;
  doc.fillColor('#172033').font('Helvetica').fontSize(11).text(params.message?.trim() || (status === 'SUCCESS' ? 'Your request has been completed successfully.' : status === 'FAILED' ? 'Your request could not be completed.' : 'Please review this update about your request.'), 48, y, { width: 499, lineGap: 5 });
  y = doc.y + 34;
  if (y > 680) { doc.addPage(); y = 70; }
  doc.moveTo(48, y).lineTo(547, y).strokeColor('#d8e0eb').stroke();
  doc.fillColor('#0b2f73').font('Times-Italic').fontSize(21).text('K-Tech Solutions', 48, y + 18);
  doc.fillColor('#334155').font('Helvetica-Bold').fontSize(9).text('Administration', 48, y + 47);
  doc.fillColor('#64748b').font('Helvetica').fontSize(8).text('Official Admin Office', 48, y + 61);
  const sealX = 502; const sealY = y + 52;
  doc.save().lineWidth(2).strokeColor('#0b2f73').circle(sealX, sealY, 34).stroke();
  doc.lineWidth(1).circle(sealX, sealY, 29).stroke();
  doc.fillColor('#0b2f73').font('Helvetica-Bold').fontSize(6.5).text('K-TECH', sealX - 23, sealY - 13, { width: 46, align: 'center' });
  doc.fontSize(7.5).text('OFFICIAL', sealX - 24, sealY - 2, { width: 48, align: 'center' });
  doc.fontSize(5).text('ADMIN OFFICE', sealX - 25, sealY + 9, { width: 50, align: 'center' }).restore();
  doc.end();
  return output;
}
