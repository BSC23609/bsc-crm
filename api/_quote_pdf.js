// Quotation PDF on the Bharat Steel letterhead (A4). Fonts with the ₹ sign are bundled in /fonts (vercel.json includeFiles).
import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import path from 'node:path';

const NAVY = '#0A2B66', BLUE = '#01578C', INK = '#1E1D1D', MUTED = '#5B6475', LINE = '#D5DCE6', SHADE = '#F4F6F8';
const root = process.cwd();
const fontR = path.join(root, 'fonts/DejaVuSansCondensed.ttf'), fontB = path.join(root, 'fonts/DejaVuSansCondensed-Bold.ttf');
const logo = path.join(root, 'public/img/bsc-logo.png');

const inr = n => '₹' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (n, d = 3) => (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: d });
// dates come from Postgres as Date objects (DATE columns) or ISO strings; show dd-mm-yyyy in India time
const dmy = s => {
  if (!s) return '';
  const iso = s instanceof Date ? new Date(s.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : String(s).slice(0, 10);
  const d = iso.split('-'); return d.length === 3 ? `${d[2]}-${d[1]}-${d[0]}` : '';
};

// 1234567.5 -> "Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Fifty Paise Only"
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = n => n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`;
const three = n => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 ? two(n % 100) : ''].filter(Boolean).join(' ');
export function inWords(amount) {
  let n = Math.floor(Math.abs(Number(amount) || 0)); const paise = Math.round((Math.abs(Number(amount) || 0) - n) * 100);
  const parts = [];
  for (const [div, name] of [[1e7, 'Crore'], [1e5, 'Lakh'], [1e3, 'Thousand']]) { const q = Math.floor(n / div); if (q) { parts.push(`${q >= 100 ? inWords(q).replace(/^Rupees | Only$/g, '') : two(q)} ${name}`); n %= div; } }
  if (n) parts.push(three(n));
  return `Rupees ${parts.join(' ') || 'Zero'}${paise ? ` and ${two(paise)} Paise` : ''} Only`;
}

export function quotePdf(cfg, q, { ownerName = '' } = {}) {
  const C = cfg.quote;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margins: { top: 36, bottom: 50, left: 36, right: 36 }, bufferPages: true,
      info: { Title: `Quotation ${q.ref}`, Author: C.companyName, Subject: `Quotation for ${q.company}` } });
    const out = []; doc.on('data', b => out.push(b)); doc.on('end', () => resolve(Buffer.concat(out))); doc.on('error', reject);
    const hasFont = fs.existsSync(fontR) && fs.existsSync(fontB);
    if (hasFont) { doc.registerFont('R', fontR); doc.registerFont('B', fontB); } else { doc.registerFont('R', 'Helvetica'); doc.registerFont('B', 'Helvetica-Bold'); }
    const money = hasFont ? inr : n => 'Rs. ' + inr(n).slice(1);
    const L = 36, R = doc.page.width - 36, W = R - L;

    // ---- letterhead ----
    const header = () => {
      doc.rect(0, 0, doc.page.width, 6).fill(NAVY);
      if (fs.existsSync(logo)) doc.image(logo, L, 20, { height: 46 });
      doc.font('B').fontSize(13).fillColor(NAVY).text(C.companyName, L + 200, 20, { width: W - 200, align: 'right' });
      doc.font('R').fontSize(7.6).fillColor(MUTED);
      const lines = [`Regd. Office: ${C.regdOffice}`, C.branchOffice ? `Branch: ${C.branchOffice}` : '',
        [C.phone && `Ph: ${C.phone}`, C.email, C.website].filter(Boolean).join('  ·  '),
        [C.companyGstin && `GSTIN: ${C.companyGstin}`, C.companyPan && `PAN: ${C.companyPan}`, C.cin && `CIN: ${C.cin}`].filter(Boolean).join('  ·  ')].filter(Boolean);
      doc.text(lines.join('\n'), L + 150, 37, { width: W - 150, align: 'right', lineGap: 1 });
      doc.moveTo(L, 84).lineTo(R, 84).lineWidth(1).strokeColor(NAVY).stroke();
    };
    header();
    doc.on('pageAdded', () => { header(); doc.y = 96; });

    // ---- title and parties ----
    doc.rect(L, 92, W, 22).fill(NAVY);
    doc.font('B').fontSize(12).fillColor('#FFFFFF').text(q.status === 'draft' ? 'QUOTATION (DRAFT)' : 'QUOTATION', L, 97, { width: W, align: 'center', characterSpacing: 1.5 });
    const top = 122, half = W * 0.6;
    doc.rect(L, top, W, 96).lineWidth(0.6).strokeColor(LINE).stroke();
    doc.moveTo(L + half, top).lineTo(L + half, top + 96).stroke();
    doc.font('R').fontSize(7.5).fillColor(MUTED).text('TO', L + 8, top + 6);
    doc.font('B').fontSize(10.5).fillColor(INK).text(q.company || '', L + 8, top + 17, { width: half - 16 });
    const addr = [q.contact && `Kind attn: ${q.contact}`, q.address, [q.city, q.state, q.pincode].filter(Boolean).join(', '),
      [q.phone && `Ph: ${q.phone}`, q.email].filter(Boolean).join('  ·  '), q.gstin && `GSTIN: ${q.gstin}`].filter(Boolean).join('\n');
    doc.font('R').fontSize(8.5).fillColor(INK).text(addr, L + 8, doc.y + 2, { width: half - 16, height: 60, lineGap: 1 });
    const kv = [['Quotation No.', q.ref], ['Date', dmy(q.quote_date)], ['Valid until', dmy(q.valid_until)], q.enquiry_ref ? ['Your enquiry', q.enquiry_ref] : null,
      ownerName ? ['Contact person', ownerName] : null].filter(Boolean);
    let ky = top + 8;
    for (const [k, v] of kv) {
      doc.font('R').fontSize(8).fillColor(MUTED).text(k, L + half + 8, ky, { width: 80 });
      doc.font('B').fontSize(9).fillColor(INK).text(String(v || ''), L + half + 90, ky - 0.5, { width: W - half - 98 });
      ky += 16;
    }
    doc.y = top + 106;
    doc.font('R').fontSize(9).fillColor(INK).text('Dear Sir / Madam, with reference to your enquiry, we are pleased to quote our best prices as below:', L, doc.y, { width: W });
    doc.moveDown(0.5);

    // ---- item table ----
    const cols = [['S.No', 28, 'center'], ['Description', 0, 'left'], ['HSN', 58, 'center'], ['Qty', 50, 'right'], ['Unit', 32, 'center'],
      ['Rate', 70, 'right'], ['Disc %', 36, 'right'], ['Amount', 78, 'right']];
    cols[1][1] = W - cols.reduce((a, c) => a + c[1], 0);
    const xs = []; { let x = L; for (const c of cols) { xs.push(x); x += c[1]; } }
    const headRow = () => {
      const y = doc.y;
      doc.rect(L, y, W, 18).fill(BLUE);
      doc.font('B').fontSize(8).fillColor('#FFFFFF');
      cols.forEach((c, i) => doc.text(c[0], xs[i] + 4, y + 5, { width: c[1] - 8, align: c[2] }));
      doc.y = y + 18;
    };
    headRow();
    (q.lines || []).forEach((l, i) => {
      const desc = l.description || '', sub = [l.item_code && `Item ${l.item_code}`, l.note].filter(Boolean).join(' · ');
      doc.font('R').fontSize(8.6);
      const hDesc = doc.heightOfString(desc, { width: cols[1][1] - 8 }) + (sub ? doc.font('R').fontSize(7).heightOfString(sub, { width: cols[1][1] - 8 }) + 1 : 0);
      const h = Math.max(18, hDesc + 8);
      if (doc.y + h > doc.page.height - 190) { doc.addPage(); headRow(); }
      const y = doc.y;
      if (i % 2) doc.rect(L, y, W, h).fill(SHADE);
      doc.fillColor(INK).font('R').fontSize(8.6);
      const cell = (k, v, f = 'R') => doc.font(f).fontSize(8.6).fillColor(INK).text(v, xs[k] + 4, y + 5, { width: cols[k][1] - 8, align: cols[k][2] });
      cell(0, String(i + 1));
      doc.font('B').fontSize(8.6).text(desc, xs[1] + 4, y + 4, { width: cols[1][1] - 8 });
      if (sub) doc.font('R').fontSize(7).fillColor(MUTED).text(sub, xs[1] + 4, doc.y + 1, { width: cols[1][1] - 8 });
      cell(2, l.hsn || ''); cell(3, num(l.qty)); cell(4, l.uom || ''); cell(5, money(l.rate)); cell(6, l.disc ? num(l.disc, 2) : '-'); cell(7, money(l.amount), 'B');
      doc.moveTo(L, y + h).lineTo(R, y + h).lineWidth(0.4).strokeColor(LINE).stroke();
      doc.y = y + h;
    });

    // ---- totals ----
    const half2 = Number(q.gst_pct) / 2;
    const tot = [['Sub total', money(q.subtotal)], Number(q.freight) ? [`Freight${q.freight_note ? ' (' + q.freight_note + ')' : ''}`, money(q.freight)] : null,
      q.gst_mode === 'inter' ? [`IGST @ ${num(q.gst_pct, 2)}%`, money(q.igst)] : [`CGST @ ${num(half2, 2)}%`, money(q.cgst)],
      q.gst_mode === 'inter' ? null : [`SGST @ ${num(half2, 2)}%`, money(q.sgst)],
      Number(q.round_off) ? ['Round off', (Number(q.round_off) > 0 ? '+' : '-') + money(Math.abs(q.round_off))] : null].filter(Boolean);
    if (doc.y + 30 + tot.length * 15 + 40 > doc.page.height - 60) doc.addPage();
    let ty = doc.y + 6; const tx = L + W * 0.55, tw = W * 0.45;
    if (Number(q.total_qty)) doc.font('R').fontSize(8.4).fillColor(MUTED).text(`Total quantity: ${num(q.total_qty)} MT`, L, ty, { width: W * 0.5 });
    doc.font('R').fontSize(8.6);
    for (const [k, v] of tot) { doc.fillColor(MUTED).text(k, tx, ty, { width: tw * 0.6 }); doc.fillColor(INK).text(v, tx + tw * 0.6, ty, { width: tw * 0.4 - 4, align: 'right' }); ty += 14; }
    doc.rect(tx, ty + 1, tw, 20).fill(NAVY);
    doc.font('B').fontSize(10).fillColor('#FFFFFF').text('GRAND TOTAL', tx + 6, ty + 6, { width: tw * 0.5 });
    doc.text(money(q.total), tx + tw * 0.4, ty + 6, { width: tw * 0.6 - 6, align: 'right' });
    doc.y = ty + 26;
    doc.font('B').fontSize(8.4).fillColor(INK).text(`Amount in words: ${inWords(q.total)}`, L, doc.y, { width: W });
    doc.moveDown(0.6);

    // ---- terms, notes, bank, signature ----
    const block = (title, body) => {
      if (!body) return;
      if (doc.y + 40 > doc.page.height - 60) doc.addPage();
      doc.font('B').fontSize(9).fillColor(NAVY).text(title, L, doc.y, { width: W });
      doc.font('R').fontSize(8.2).fillColor(INK).text(body, L, doc.y + 2, { width: W, lineGap: 1.5 });
      doc.moveDown(0.5);
    };
    block('Delivery & payment', [q.delivery && `Delivery: ${q.delivery}`, q.payment && `Payment: ${q.payment}`].filter(Boolean).join('\n'));
    block('Notes', q.notes);
    const terms = String(q.terms || '').split('\n').map(s => s.trim()).filter(Boolean);
    block('Terms & conditions', terms.map((t, i) => `${i + 1}. ${t}`).join('\n'));
    const b = C.bank || {};
    if (b.account) block('Bank details', [`${C.companyName}`, b.name && `Bank: ${b.name}${b.branch ? ', ' + b.branch : ''}`, `A/c No.: ${b.account}`, b.ifsc && `IFSC: ${b.ifsc}`].filter(Boolean).join('\n'));
    if (doc.y + 60 > doc.page.height - 60) doc.addPage();
    const sy = doc.y + 10;
    doc.font('R').fontSize(8.4).fillColor(INK).text('We look forward to your valued order.', L, sy, { width: W * 0.5 });
    doc.font('B').fontSize(9).text(C.signatory, L + W * 0.5, sy, { width: W * 0.5, align: 'right' });
    doc.font('R').fontSize(8).fillColor(MUTED).text('Authorised Signatory', L + W * 0.5, sy + 34, { width: W * 0.5, align: 'right' });
    doc.text('This is a computer-generated quotation.', L, sy + 34, { width: W * 0.5 });

    // ---- footer on every page ----
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;   // the footer sits in the bottom margin; without this pdfkit would start a new page
      const fy = doc.page.height - 34;
      doc.moveTo(L, fy - 4).lineTo(R, fy - 4).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.font('R').fontSize(7.2).fillColor(MUTED).text(`${q.ref}  ·  ${q.company}`, L, fy, { width: W * 0.7, lineBreak: false });
      doc.text(`Page ${i - range.start + 1} of ${range.count}`, L + W * 0.7, fy, { width: W * 0.3, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}
