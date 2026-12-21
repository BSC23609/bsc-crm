// Quotation PDF on the Bharat Steel letterhead (A4). Fonts with the ₹ sign are bundled in /fonts (vercel.json includeFiles).
import PDFDocument from 'pdfkit';
import fs from 'node:fs';
import path from 'node:path';

const NAVY = '#0A2B66', BLUE = '#01578C', INK = '#1E1D1D', MUTED = '#5B6475', LINE = '#D5DCE6', SHADE = '#F4F6F8';
const root = process.cwd();
const fontR = path.join(root, 'fonts/DejaVuSansCondensed.ttf'), fontB = path.join(root, 'fonts/DejaVuSansCondensed-Bold.ttf');
const logo = path.join(root, 'public/img/bsc-logo.png'), mark = path.join(root, 'public/img/bsc-mark.png');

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

// Layout copied from the SAP Business One quotation print (Proforma_Quotation): framed A4 page, centred letterhead,
// billing / shipping / document boxes, item grid, charges + GST + net amount, commercial terms, signatures;
// page 2 carries the standard terms of sales.
export function quotePdf(cfg, q, { ownerName = '', ownerMobile = '' } = {}) {
  const C = cfg.quote, CT = C.cterms || {}, X = q.extra || {};
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, autoFirstPage: true,
      info: { Title: `Quotation ${q.ref}`, Author: C.companyName, Subject: `Quotation for ${q.company}` } });
    const out = []; doc.on('data', b => out.push(b)); doc.on('end', () => resolve(Buffer.concat(out))); doc.on('error', reject);
    const hasFont = fs.existsSync(fontR) && fs.existsSync(fontB);
    if (hasFont) { doc.registerFont('R', fontR); doc.registerFont('B', fontB); } else { doc.registerFont('R', 'Helvetica'); doc.registerFont('B', 'Helvetica-Bold'); }
    const K = '#000000', G = '#444444';
    const F = 24, L = F, R = doc.page.width - F, T = F, B = doc.page.height - 30, W = R - L;   // the frame
    // Indian grouping (1,89,00,000.00) without relying on the server's locale data
    const indian = (n, d) => { const v = Number(n) || 0, [i, f] = Math.abs(v).toFixed(d).split('.'); const g = i.length > 3 ? i.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + i.slice(-3) : i; return (v < 0 ? '-' : '') + g + (f ? '.' + f : ''); };
    const amt = n => indian(n, 2), qty3 = n => indian(n, 3);
    const dmyS = d => dmy(d).replace(/-/g, '/');
    const line = (x1, y1, x2, y2, w = 0.6) => doc.moveTo(x1, y1).lineTo(x2, y2).lineWidth(w).strokeColor(K).stroke();
    const txt = (t, x, y, o = {}) => doc.font(o.b ? 'B' : 'R').fontSize(o.s || 7.6).fillColor(o.c || K).text(String(t ?? ''), x, y, { width: o.w, align: o.a || 'left', lineGap: o.lg ?? 0.5, ...(o.h ? { height: o.h, ellipsis: true } : {}) });
    const FOOT = 74;   // signature block height at the bottom of every page

    // ---- every page: frame, letterhead, signatures ----
    const letterhead = () => {
      doc.rect(L, T, W, B - T).lineWidth(0.8).strokeColor(K).stroke();
      const lg = fs.existsSync(mark) ? mark : logo;   // the round bsc mark only, as on the SAP print
      if (fs.existsSync(lg)) doc.image(lg, L + 14, T + 6, { fit: [70, 60] });
      txt(C.companyName, L, T + 9, { b: 1, s: 15, w: W, a: 'center' });
      txt(C.regdOffice, L, T + 30, { s: 8.2, w: W, a: 'center' });
      txt(`Contact Details : ${[C.phone, C.email, C.website].filter(Boolean).join(' | ')}`, L, T + 42, { s: 8.2, w: W, a: 'center' });
      if (C.companyGstin) txt(`GSTIN No: ${C.companyGstin}`, L, T + 54, { s: 8.2, w: W, a: 'center' });
      line(L + 100, T + 70, R, T + 70);
      return T + 70;
    };
    const signatures = () => {
      const y = B - FOOT;
      line(L, y, R, y); line(L, y + 6, R, y + 6);
      doc.font('R').fontSize(8).fillColor(K).text('For ', R - 250, y + 16, { continued: true, width: 240 }).font('B').text(C.companyName);
      if (ownerName) txt(ownerName, L + 60, B - 30, { s: 8, w: 120, a: 'center' });
      txt('Prepared By', L + 60, B - 16, { s: 8, w: 120, a: 'center' });
      txt('Checked', L + 210, B - 16, { s: 8, w: 100, a: 'center' });
      txt('Authorised Signatory', R - 160, B - 16, { s: 8, w: 150, a: 'center' });
    };

    // ================= page 1 =================
    let y = letterhead();
    line(L, y + 4, R, y + 4);
    txt(q.doc_type === 'proforma' ? 'PROFORMA INVOICE' : 'QUOTATION', L, y + 9, { b: 1, s: 10, w: W, a: 'center' });
    line(L, y + 23, R, y + 23);
    y += 23;
    if (C.tagline) { txt(C.tagline, L, y + 5, { b: 1, s: 7.4, w: W, a: 'center' }); y += 17; line(L, y, R, y); }

    // billing | shipping | document details
    const c1 = L + W * 0.355, c2 = L + W * 0.705, boxTop = y, boxH = 112;
    line(c1, boxTop, c1, boxTop + boxH); line(c2, boxTop, c2, boxTop + boxH); line(L, boxTop + boxH, R, boxTop + boxH);
    const sh = X.ship && X.ship.same === false ? X.ship : null;
    const party = (x, w, title, name, addrLines, gstin, state) => {
      txt(title, x + 5, boxTop + 4, { b: 1, s: 7.4 });
      txt(name, x + 5, boxTop + 14, { b: 1, s: 7.4, w: w - 10 });
      txt(addrLines.filter(Boolean).join('\n'), x + 5, doc.y + 1, { s: 7.2, w: w - 10, h: 52 });
      txt('GSTIN No', x + 5, boxTop + boxH - 22, { s: 7.4 }); txt(`:  ${gstin || ''}`, x + 70, boxTop + boxH - 22, { s: 7.4, w: w - 75 });
      txt('State', x + 5, boxTop + boxH - 11, { s: 7.4 }); txt(`:  ${state || ''}`, x + 70, boxTop + boxH - 11, { s: 7.4, w: w - 75 });
      line(x, boxTop + boxH - 25, x + w, boxTop + boxH - 25, 0.3);
    };
    const billAddr = [q.address, [q.city, q.pincode].filter(Boolean).join('-')];
    party(L, c1 - L, 'Bill-to Address :', (q.company || '').toUpperCase(), billAddr, q.gstin, q.state);
    party(c1, c2 - c1, 'Ship-to Address :', (sh ? sh.name || q.company : q.company || '').toUpperCase(), sh ? [sh.address, [sh.city, sh.pincode].filter(Boolean).join('-')] : billAddr, sh ? sh.gstin : q.gstin, sh ? sh.state : q.state);
    const kv = [['Number', q.ref], ['Date', dmyS(q.quote_date)], ['Validity', dmyS(q.valid_until)], ['Mobile No', ownerMobile], ['Contact Person', (ownerName || '').toUpperCase()]];
    kv.forEach(([k, v], i) => { const yy = boxTop + 8 + i * 16; txt(k, c2 + 6, yy, { s: 8 }); txt(`:  ${v || ''}`, c2 + 80, yy, { s: 8, w: R - c2 - 84 }); });
    y = boxTop + boxH;
    txt('Dear Sir,', L + 10, y + 8, { s: 8 });
    txt(C.greeting || '', L + 30, y + 20, { s: 8, w: W - 40 });
    y += 38; line(L, y, R, y);

    // item grid
    const cols = [['S.No', 30, 'center'], ['Product Description', 0, 'left'], ['Nos', 46, 'right'], ['HSN Code', 58, 'center'], ['Quantity', 60, 'center'],
      ['UOM', 52, 'center'], ['Rate', 60, 'right'], ['Amount', 76, 'right']];
    cols[1][1] = W - cols.reduce((a, c) => a + c[1], 0);
    const xs = []; { let x = L; for (const c of cols) { xs.push(x); x += c[1]; } }
    const gridHead = () => {
      cols.forEach((c, i) => txt(c[0], xs[i] + 3, y + 6, { b: 1, s: 7.8, w: c[1] - 6, a: c[2] === 'left' ? 'center' : c[2] === 'right' ? 'center' : 'center' }));
      y += 20; line(L, y, R, y);
    };
    gridHead();
    let gridTop = y - 20;
    const vlines = (y1, y2) => xs.slice(1).forEach(x => line(x, y1, x, y2, 0.5));
    const lines = q.lines || [];
    const REST = 300;   // room needed after the grid (charges box + commercial terms + signatures)
    lines.forEach((l, i) => {
      const desc = [l.description || '', l.ftext || ''].filter(Boolean).join(' ').toUpperCase();   // item + free text (Form is not printed)
      doc.font('R').fontSize(7.4);
      const h = Math.max(17, doc.heightOfString(desc, { width: cols[1][1] - 8 }) + 7);
      if (y + h > B - FOOT - 30) {   // next page: close this grid, start again under the letterhead
        vlines(gridTop, y); signatures(); doc.addPage(); y = letterhead(); line(L, y + 4, R, y + 4); y += 4; gridTop = y; gridHead();
      }
      const c = (k, v) => txt(v, xs[k] + 4, y + 5, { s: 7.4, w: cols[k][1] - 8, a: cols[k][2] });
      c(0, String(i + 1)); txt(desc, xs[1] + 4, y + 4, { s: 7.4, w: cols[1][1] - 8 });
      c(2, l.nos ? String(l.nos) : ''); c(3, String(l.hsn || '').replace(/[^0-9A-Za-z]/g, '')); c(4, qty3(l.qty)); c(5, /^(mt|mts|ton|tons|tonne|tonnes|tonnage|t)$/i.test(String(l.uom || '').trim()) ? 'MT' : (l.uom || '').toUpperCase()); c(6, amt(l.rate)); c(7, amt(l.amount));
      y += h;
    });
    y += 2; line(L, y, R, y);
    txt('Total', xs[3] + 3, y + 4, { b: 1, s: 7.8, w: cols[3][1] - 6, a: 'center' });
    txt(Number(q.total_qty) ? qty3(q.total_qty) : '', xs[4] + 3, y + 4, { b: 1, s: 7.8, w: cols[4][1] - 6, a: 'center' });
    txt(amt(q.subtotal), xs[7] + 3, y + 4, { b: 1, s: 7.8, w: cols[7][1] - 6, a: 'right' });
    vlines(gridTop, y + 15); y += 15; line(L, y, R, y, 0.9);

    // charges, GST, net amount | PO, LC, remark, amount in words
    if (y + REST > B - FOOT) { signatures(); doc.addPage(); y = letterhead(); line(L, y + 4, R, y + 4); y += 4; }
    const mid = xs[4], sumTop = y;
    const charges = Array.isArray(q.charges) && q.charges.length ? q.charges : (Number(q.freight) ? [{ label: `Transport charges${q.freight_note ? ' (' + q.freight_note + ')' : ''}`, amount: q.freight }] : []);
    let ry = y + 8;
    for (const ch of charges) { txt(String(ch.label).toUpperCase() + (ch.basis === 'mt' && ch.rate ? ` @ ${amt(ch.rate)}/MT × ${qty3(ch.qty)}` : ''), mid + 6, ry, { s: 7.6, w: R - mid - 90 }); txt(amt(ch.amount), R - 90, ry, { s: 7.6, w: 84, a: 'right' }); ry += 13; }
    ry = Math.max(ry + 18, y + 70);
    const half = (Number(q.gst_pct) / 2).toFixed(2);
    const gst = q.gst_mode === 'inter' ? [[`IGST @ ${Number(q.gst_pct).toFixed(2)}%`, q.igst]] : [[`CGST @ ${half}%`, q.cgst], [`SGST @ ${half}%`, q.sgst]];
    for (const [k, v] of gst) { txt(k, mid + 6, ry, { s: 7.6 }); txt(amt(v), R - 90, ry, { s: 7.6, w: 84, a: 'right' }); ry += 13; }
    if (Number(q.round_off)) { txt('Round off', mid + 6, ry, { s: 7.6 }); txt(amt(q.round_off), R - 90, ry, { s: 7.6, w: 84, a: 'right' }); ry += 13; }
    ry += 14; txt('Net Amount', mid + 6, ry, { b: 1, s: 8 }); txt(amt(q.total), R - 90, ry, { s: 8, w: 84, a: 'right' });
    const sumBottom = Math.max(ry + 26, sumTop + 150);
    txt(`LC No : ${X.lc_no || ''}`, L + 6, sumTop + 8, { s: 7.8, w: mid - L - 12 });
    txt(`Customer PO No : ${X.po_no || ''}`, L + 6, sumTop + 26, { s: 7.8, w: mid - L - 12 });
    txt('Note:Please refer terms and Conditions on next page', L + 6, sumTop + 44, { b: 1, s: 7.8, w: mid - L - 12 });
    if (X.remark) txt(X.remark, L + 6, sumTop + 62, { s: 10, w: mid - L - 12, h: 40 });
    txt(inWords(q.total).toUpperCase(), L + 6, sumBottom - 34, { s: 7.8, w: mid - L - 40 });
    line(mid, sumTop, mid, sumBottom); line(L, sumBottom, R, sumBottom);
    y = sumBottom;

    // commercial terms
    txt('Commercial Terms & Conditions', L, y + 6, { b: 1, s: 8.4, w: W, a: 'center' });
    y += 22;
    const bk = C.bank || {};
    // v2 quotations print exactly what is in the editor (pre-filled, a cleared field is left out); older ones fall back to the standard text
    const lit = (v, d) => X.v ? v : (v || d);
    const rows = [['Tax', CT.tax], ['Make', lit(X.make, CT.make)], ['Payment Terms', lit(q.payment, C.payment)], ['Handling', lit(X.handling, CT.handling)],
      ['Transport', lit(X.transport, q.delivery || '')], ['Inspection', CT.inspection],
      ['Bank', bk.account ? `Bank : ${bk.name || ''}, A/C No : ${bk.account}, IFSC : ${bk.ifsc || ''}, Branch : ${bk.branch || ''}` : ''],
      ['Price Validity', CT.priceValidity], ['Weightment', CT.weightment], ['Others', [CT.others, q.notes, q.terms].filter(Boolean).join('\n')]];
    for (const [k, v] of rows) {
      if (!v) continue;
      doc.font('R').fontSize(7.6);
      const h = doc.heightOfString(String(v), { width: W - 190 });
      if (y + h > B - FOOT - 6) { signatures(); doc.addPage(); y = letterhead() + 10; }
      txt(k, L + 36, y, { s: 7.6 }); txt(':', L + 158, y, { b: 1, s: 7.6 }); txt(v, L + 166, y, { s: 7.6, w: W - 190 });
      y += h + 3;
    }
    signatures();

    // ================= page 2: terms of sales =================
    doc.addPage(); y = letterhead();
    line(L, y + 2, R, y + 2);
    txt('TERMS OF SALES:', L + 8, y + 8, { b: 1, s: 8 });
    y += 24;
    for (const t of C.salesTerms || []) {
      if (!t) { y += 6; continue; }
      const head = /:$/.test(t) && t.length < 40;
      doc.font(head ? 'B' : 'R').fontSize(head ? 7.8 : 7.4);
      const h = doc.heightOfString(t, { width: W - 24 });
      if (y + h > B - FOOT - 6) { signatures(); doc.addPage(); y = letterhead() + 10; }
      if (head) y += 5;
      txt(t, L + 10, y, { b: head, s: head ? 7.8 : 7.4, w: W - 24 });
      y += h + (head ? 3 : 1.5);
    }
    signatures();

    // page numbers under the frame
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      txt(String(i - range.start + 1), L, B + 6, { s: 8, w: W, a: 'center' });
    }
    doc.end();
  });
}
