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
      info: { Title: `Statement of overdue bills - ${s.company}`, Author: C.companyName || 'Bharat Steel (Chennai) Pvt. Ltd.' } });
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
    txt('STATEMENT OF OVERDUE BILLS', L, y + 4, { b: 1, s: 14, w: W, a: 'center', c: NAVY });
    y += 30;
    // party + statement box
    doc.roundedRect(L, y, W, 54, 4).fill(SHADE);
    txt('To', L + 12, y + 8, { s: 7.6, c: MUTED });
    txt(s.company, L + 12, y + 19, { b: 1, s: 11, w: W * 0.6 });
    txt(`Customer code: ${s.code}`, L + 12, y + 36, { s: 8, c: MUTED });
    txt(`Statement date: ${dmy(s.at)}`, L + W * 0.6, y + 12, { s: 8.5, w: W * 0.4 - 12, a: 'right' });
    txt(`Ref: ${s.ref}`, L + W * 0.6, y + 26, { s: 8.5, w: W * 0.4 - 12, a: 'right', c: MUTED });
    y += 68;
    txt('Dear Sir / Madam,', L, y, { s: 9.5 }); y += 16;
    txt(`As per our accounts, the following bills are past their due date. The total overdue amount is ${inr(s.amount)}. Kindly arrange the payment at the earliest.`, L, y, { s: 9.5, w: W });
    y = doc.y + 12;

    // bills table
    const cols = [['#', 26, 'center'], ['Bill no.', 110, 'left'], ['Bill date', 85, 'left'], ['Due date', 85, 'left'], ['Days overdue', 80, 'right'], ['Amount', W - 386, 'right']];
    const row = (vals, yy, o = {}) => { let x = L; vals.forEach((v, i) => { txt(v, x + 6, yy, { s: o.s || 8.8, b: o.b, w: cols[i][1] - 12, a: cols[i][2], c: o.c && o.c[i] }); x += cols[i][1]; }); };
    const thead = () => { doc.rect(L, y, W, 20).fill(NAVY); let x = L; cols.forEach(([h, w, a]) => { txt(h, x + 6, y + 6, { b: 1, s: 8.2, w: w - 12, a, c: '#FFFFFF' }); x += w; }); y += 20; };
    thead();
    s.bills.forEach((b, i) => {
      if (y > BOTTOM - 120) { doc.addPage(); y = head() + 6; thead(); }
      if (i % 2) doc.rect(L, y, W, 18).fill(SHADE);
      row([i + 1, b.bill_no, dmy(b.bill_date), dmy(b.due_date), b.days, inr(b.amount)], y + 5, { c: [null, null, null, null, b.days > 60 ? RED : null, null] });
      y += 18;
    });
    hr(y, NAVY, 1);
    doc.rect(L, y, W, 24).fill('#FDECEC');
    txt('Total overdue', L + 12, y + 7, { b: 1, s: 10 });
    txt(inr(s.amount), L, y + 7, { b: 1, s: 11, w: W - 6, a: 'right', c: RED });
    y += 30;
    txt(inWords(s.amount), L, y, { s: 8.5, w: W, c: MUTED }); y = doc.y + 6;
    if (s.notDue > 0) { txt(`Bills not yet due (not included above): ${inr(s.notDue)}`, L, y, { s: 8.5, w: W, c: MUTED }); y = doc.y + 6; }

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
