// Statement of overdue bills (A4 PDF on the Bharat Steel letterhead), sent with the payment reminder
// as the WhatsApp document header and as the email attachment. Letterhead details come from Admin → Quotation settings.
import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import path from 'node:path';
import { inWords } from './_quote_pdf.js';

const NAVY = '#0A2B66', INK = '#1E1D1D', MUTED = '#5B6475', LINE = '#D5DCE6', SHADE = '#F4F6F8', RED = '#B42318';
const root = process.cwd();
const fontR = path.join(root, 'fonts/DejaVuSansCondensed.ttf'), fontB = path.join(root, 'fonts/DejaVuSansCondensed-Bold.ttf');
const logo = path.join(root, 'public/img/bsc-logo.png');
const inr = n => '₹' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const titleCase = t => String(t).toLowerCase().replace(/\b\w/g, c => c.toUpperCase()).replace(/\bPvt\b/, 'Pvt').replace(/\(chennai\)/i, '(Chennai)');
const dmy = s => {
  if (!s) return '';
  const iso = s instanceof Date ? new Date(s.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : String(s).slice(0, 10);
  const d = iso.split('-'); return d.length === 3 ? `${d[2]}-${d[1]}-${d[0]}` : String(s);
};

/** s = { ref, code, company, amount, notDue, bills:[{bill_no,bill_date,due_date,days,amount}], at } */
export function arStatementPdf(cfg, s) {
  const C = cfg.quote || {}, bk = C.bank || {};
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true,
      info: { Title: `Statement of ${s.mode === 'due' ? 'outstanding' : 'overdue'} bills - ${s.company}`, Author: C.companyName || 'Bharat Steel (Chennai) Pvt. Ltd.' } });
    const out = []; doc.on('data', b => out.push(b)); doc.on('end', () => resolve(Buffer.concat(out))); doc.on('error', reject);
    if (fs.existsSync(fontR) && fs.existsSync(fontB)) { doc.registerFont('R', fontR); doc.registerFont('B', fontB); }
    else { doc.registerFont('R', 'Helvetica'); doc.registerFont('B', 'Helvetica-Bold'); }
    const L = 40, R = doc.page.width - 40, W = R - L, BOTTOM = doc.page.height - 60;
    const txt = (t, x, y, o = {}) => doc.font(o.b ? 'B' : 'R').fontSize(o.s || 9).fillColor(o.c || INK).text(String(t ?? ''), x, y, { width: o.w, align: o.a || 'left', lineGap: 1 });
    const hr = (y, c = LINE, w = 0.7) => doc.moveTo(L, y).lineTo(R, y).lineWidth(w).strokeColor(c).stroke();

    const head = () => {
      doc.rect(0, 0, doc.page.width, 6).fill(NAVY);
      if (fs.existsSync(logo)) doc.image(logo, L, 22, { fit: [150, 46] });
      txt(C.companyName || 'BHARAT STEEL (CHENNAI) PRIVATE LIMITED', L + 160, 24, { b: 1, s: 11, w: W - 160, a: 'right', c: NAVY });
      txt(C.regdOffice || '', L + 160, 40, { s: 7.6, w: W - 160, a: 'right', c: MUTED });
      txt([C.phone, C.email, C.website].filter(Boolean).join(' | '), L + 160, 51, { s: 7.6, w: W - 160, a: 'right', c: MUTED });
      if (C.companyGstin) txt(`GSTIN: ${C.companyGstin}`, L + 160, 62, { s: 7.6, w: W - 160, a: 'right', c: MUTED });
      hr(80, NAVY, 1.2);
      return 90;
    };
    const foot = () => {
      const pages = doc.bufferedPageRange();
      for (let i = 0; i < pages.count; i++) {
        doc.switchToPage(i);
        hr(doc.page.height - 44);
        txt(`This is a computer-generated statement from our accounts (SAP) as on ${dmy(s.at)}. Please ignore it if the payment has already been made.`, L, doc.page.height - 38, { s: 7, w: W - 60, c: MUTED });
        txt(`Page ${i + 1} of ${pages.count}`, R - 60, doc.page.height - 38, { s: 7, w: 60, a: 'right', c: MUTED });
      }
    };

    let y = head();
    // same wording and table as the reminder email
    txt(`Payment reminder · ${dmy(s.at)}`, L, y, { s: 8, w: W, a: 'right', c: MUTED });
    y += 14;
    doc.font('R').fontSize(10).fillColor(INK).text('Dear ', L, y, { continued: true }).font('B').text(`${s.company},`);
    y = doc.y + 8;
    doc.font('R').fontSize(10).fillColor(INK).text('This is a gentle reminder that an amount of ', L, y, { width: W, continued: true, lineGap: 2 })
      .font('B').fillColor(RED).text(inr0(s.amount), { continued: true })
      .font('R').fillColor(INK).text(` is ${s.mode === 'due' ? 'outstanding' : 'overdue'} in your account with ${(C.companyName ? titleCase(C.companyName) : 'Bharat Steel (Chennai) Pvt. Ltd.').replace(/\.$/, '')}. ${s.mode === 'due' ? 'The open bills and their due dates are listed below.' : 'The bills past their due date are listed below.'}`);
    y = doc.y + 12;

    const cols = [['Invoice no.', 0.15, 'left'], ['Invoice date', 0.13, 'left'], ['Invoice amount', 0.16, 'right'], ['Already paid', 0.15, 'right'], ['Due amount', 0.15, 'right'], ['Due date', 0.13, 'left'], [s.mode === 'due' ? 'Due' : 'Days overdue', 0.13, 'right']].map(([h, f, a]) => [h, W * f, a]);
    const thead = () => { doc.rect(L, y, W, 20).fill(NAVY); let x = L; cols.forEach(([h, w, a]) => { txt(h, x + 6, y + 6, { b: 1, s: 7.8, w: w - 12, a, c: '#FFFFFF' }); x += w; }); y += 20; };
    thead();
    for (const bl of s.bills) {
      if (y > BOTTOM - 40) { doc.addPage(); y = head() + 6; thead(); }
      let x = L;
      [[bl.bill_no], [dmy(bl.bill_date)], [bl.inv_total ? inr0(bl.inv_total) : '-'], [bl.paid != null ? inr0(bl.paid) : '-'], [inr0(bl.amount), { b: 1 }], [dmy(bl.due_date)], s.mode === 'due' ? [bl.days === 0 ? 'today' : bl.days < 0 ? `in ${-bl.days}d` : `${bl.days}d late`] : [bl.days, { b: 1, c: RED }]].forEach(([v, o = {}], i) => {
        txt(v, x + 6, y + 6, { s: 8.4, w: cols[i][1] - 12, a: cols[i][2], ...o }); x += cols[i][1]; });
      y += 20; hr(y, '#E3E8F0', 0.6);
    }
    if (y > BOTTOM - 40) { doc.addPage(); y = head() + 6; }
    doc.rect(L, y, W, 22).fill(SHADE);
    txt(s.mode === 'due' ? 'Total outstanding' : 'Total overdue', L + 8, y + 6, { b: 1, s: 9.5 });
    txt(inr0(s.amount), L, y + 6, { b: 1, s: 10, w: cols.slice(0, 5).reduce((a, c) => a + c[1], 0) - 6, a: 'right', c: RED });
    y += 28;
    txt(inWords(s.amount), L, y, { s: 8.2, w: W, c: MUTED }); y = doc.y + 6;
    if (s.notDue > 0) { txt(`Bills not yet due (not included above): ${inr0(s.notDue)}`, L, y, { s: 8.2, w: W, c: MUTED }); y = doc.y + 6; }
    y += 6;
    txt((s.mode === 'due' ? 'Kindly arrange the payment on or before the due date.' : 'Kindly arrange the payment at the earliest.') + ' Please ignore this reminder if the payment has already been made.', L, y, { s: 9.5, w: W }); y = doc.y + 4;

    // bank details + sign-off
    if (y > BOTTOM - 110) { doc.addPage(); y = head() + 6; }
    y += 8;
    if (bk.account) {
      doc.roundedRect(L, y, W * 0.55, 70, 4).lineWidth(0.7).strokeColor(LINE).stroke();
      txt('Bank details for payment', L + 10, y + 8, { b: 1, s: 9, c: NAVY });
      txt(`Account name: ${C.companyName || ''}\nBank: ${bk.name || ''}${bk.branch ? ', ' + bk.branch : ''}\nA/c no.: ${bk.account}\nIFSC: ${bk.ifsc || ''}`, L + 10, y + 22, { s: 8.3, w: W * 0.55 - 20 });
    }
    txt(`For ${C.companyName || 'BHARAT STEEL (CHENNAI) PRIVATE LIMITED'}`, L + W * 0.58, y + 8, { b: 1, s: 8.5, w: W * 0.42, a: 'right' });
    txt('Accounts Department', L + W * 0.58, y + 52, { s: 8.5, w: W * 0.42, a: 'right' });
    txt(`For queries: ${[C.phone, C.email].filter(Boolean).join(' | ')}`, L + W * 0.58, y + 64, { s: 7.6, w: W * 0.42, a: 'right', c: MUTED });
    foot();
    doc.end();
  });
}
