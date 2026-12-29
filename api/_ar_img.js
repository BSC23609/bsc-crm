// Statement of overdue bills as a PNG picture (WhatsApp image header of the payment reminder).
// Same content as the PDF (api/_ar_pdf.js), drawn as SVG and rendered with resvg using the bundled DejaVu fonts.
import fs from 'node:fs';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { inWords } from './_quote_pdf.js';

const NAVY = '#0A2B66', INK = '#1E1D1D', MUTED = '#5B6475', LINE = '#D5DCE6', SHADE = '#F4F6F8', RED = '#B42318';
const root = process.cwd();
const fonts = ['fonts/DejaVuSansCondensed.ttf', 'fonts/DejaVuSansCondensed-Bold.ttf'].map(f => path.join(root, f)).filter(f => fs.existsSync(f));
const logoFile = path.join(root, 'public/img/bsc-logo.png');
let _logo;
const logoUri = () => _logo ?? (_logo = fs.existsSync(logoFile) ? 'data:image/png;base64,' + fs.readFileSync(logoFile).toString('base64') : '');
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inr0 = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
const titleCase = t => String(t).toLowerCase().replace(/\b\w/g, c => c.toUpperCase()).replace(/\(chennai\)/i, '(Chennai)');
const dmy = s => {
  if (!s) return '';
  const iso = s instanceof Date ? new Date(s.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10) : String(s).slice(0, 10);
  const d = iso.split('-'); return d.length === 3 ? `${d[2]}-${d[1]}-${d[0]}` : String(s);
};
// word wrap by an average glyph width (DejaVu Sans Condensed ≈ 0.52 em, bold ≈ 0.56 em)
const wrap = (t, size, width, bold) => {
  const max = Math.max(8, Math.floor(width / (size * (bold ? 0.6 : 0.56))));
  const out = []; let line = '';
  for (const w of String(t || '').split(/\s+/).filter(Boolean)) {
    if ((line + ' ' + w).trim().length > max && line) { out.push(line); line = w; } else line = (line + ' ' + w).trim();
  }
  if (line) out.push(line);
  return out;
};

/** s = { ref, code, company, amount, notDue, bills:[{bill_no,bill_date,due_date,days,amount}], at } → PNG Buffer */
export function arStatementPng(cfg, s) {
  const C = cfg.quote || {}, bk = C.bank || {};
  const W = 1080, L = 54, R = W - 54, IW = R - L;
  const el = [];
  const T = (t, x, y, o = {}) => el.push(`<text x="${x}" y="${y}" font-size="${o.s || 22}" font-weight="${o.b ? 700 : 400}" fill="${o.c || INK}" text-anchor="${o.a === 'right' ? 'end' : o.a === 'center' ? 'middle' : 'start'}">${esc(t)}</text>`);
  const hr = (y, c = LINE, w = 1.5) => el.push(`<rect x="${L}" y="${y}" width="${IW}" height="${w}" fill="${c}"/>`);
  const para = (t, y, o = {}) => { for (const ln of wrap(t, o.s || 22, o.w || IW, o.b)) { T(ln, o.x || L, y, o); y += (o.s || 22) * 1.45; } return y; };

  // letterhead
  el.push(`<rect x="0" y="0" width="${W}" height="10" fill="${NAVY}"/>`);
  if (logoUri()) el.push(`<image href="${logoUri()}" x="${L}" y="34" width="250" height="78" preserveAspectRatio="xMinYMid meet"/>`);
  T(C.companyName || 'BHARAT STEEL (CHENNAI) PRIVATE LIMITED', R, 56, { b: 1, s: 24, a: 'right', c: NAVY });
  let hy = 84;
  for (const ln of [...wrap(C.regdOffice || '', 16, IW - 290), [C.phone, C.email, C.website].filter(Boolean).join(' | '), C.companyGstin ? 'GSTIN: ' + C.companyGstin : ''].filter(Boolean)) { T(ln, R, hy, { s: 16, a: 'right', c: MUTED }); hy += 22; }
  let y = Math.max(130, hy + 6);
  hr(y, NAVY, 3); y += 42;

  T(s.mode === 'due' ? 'STATEMENT OF OUTSTANDING BILLS' : 'STATEMENT OF OVERDUE BILLS', L, y, { b: 1, s: 28, c: NAVY });
  T(dmy(s.at), R, y, { s: 20, a: 'right', c: MUTED }); y += 48;
  T(`Dear ${s.company},`, L, y, { b: 1, s: 23 }); y += 40;
  y = para(`This is a gentle reminder that an amount of ${inr0(s.amount)} is ${s.mode === 'due' ? 'outstanding' : 'overdue'} in your account with ${(C.companyName ? titleCase(C.companyName) : 'Bharat Steel (Chennai) Pvt. Ltd.').replace(/\.$/, '')}. ${s.mode === 'due' ? 'The open bills and their due dates are listed below.' : 'The bills past their due date are listed below.'}`, y, { s: 22 });
  y += 14;

  // bills table
  const cols = [['Invoice no.', 0.16, 'left'], ['Inv. date', 0.13, 'left'], ['Inv. amount', 0.155, 'right'], ['Paid', 0.145, 'right'], ['Due amount', 0.155, 'right'], ['Due date', 0.13, 'left'], [s.mode === 'due' ? 'Due' : 'Overdue', 0.125, 'right']].map(([h, f, a]) => [h, IW * f, a]);
  const cell = (v, i, x, yy, o) => T(v, cols[i][2] === 'right' ? x + cols[i][1] - 8 : x + 8, yy, { ...o, a: cols[i][2] });
  el.push(`<rect x="${L}" y="${y}" width="${IW}" height="46" fill="${NAVY}"/>`);
  { let x = L; cols.forEach(([h, w], i) => { cell(h, i, x, y + 30, { b: 1, s: 16, c: '#FFFFFF' }); x += w; }); }
  y += 46;
  s.bills.forEach((bl, n) => {
    if (n % 2) el.push(`<rect x="${L}" y="${y}" width="${IW}" height="44" fill="#FAFBFD"/>`);
    let x = L;
    [[bl.bill_no], [dmy(bl.bill_date)], [bl.inv_total ? inr0(bl.inv_total) : '-'], [bl.paid != null ? inr0(bl.paid) : '-'], [inr0(bl.amount), { b: 1 }], [dmy(bl.due_date)], s.mode === 'due' ? [bl.days === 0 ? 'today' : bl.days < 0 ? `in ${-bl.days}d` : `${bl.days}d late`] : [bl.days, { b: 1, c: RED }]].forEach(([v, o = {}], i) => { cell(v, i, x, y + 29, { s: 17, ...o }); x += cols[i][1]; });
    y += 44; hr(y, '#E3E8F0', 1.2);
  });
  el.push(`<rect x="${L}" y="${y}" width="${IW}" height="52" fill="${SHADE}"/>`);
  T(s.mode === 'due' ? 'Total outstanding' : 'Total overdue', L + 14, y + 34, { b: 1, s: 22 });
  T(inr0(s.amount), L + cols.slice(0, 5).reduce((a, c) => a + c[1], 0) - 8, y + 34, { b: 1, s: 22, a: 'right', c: RED });
  y += 84;
  y = para(inWords(s.amount), y, { s: 18, c: MUTED });
  if (s.notDue > 0) y = para(`Bills not yet due (not included above): ${inr0(s.notDue)}`, y + 4, { s: 18, c: MUTED });
  y = para((s.mode === 'due' ? 'Kindly arrange the payment on or before the due date.' : 'Kindly arrange the payment at the earliest.') + ' Please ignore this reminder if the payment has already been made.', y + 14, { s: 21 });
  y += 10;

  // bank details + sign-off
  if (bk.account) {
    const bw = IW * 0.56, lines = [`Account name: ${C.companyName || ''}`, `Bank: ${bk.name || ''}${bk.branch ? ', ' + bk.branch : ''}`, `A/c no.: ${bk.account}`, `IFSC: ${bk.ifsc || ''}`];
    el.push(`<rect x="${L}" y="${y}" width="${bw}" height="170" rx="8" fill="none" stroke="${LINE}" stroke-width="1.5"/>`);
    T('Bank details for payment', L + 20, y + 36, { b: 1, s: 20, c: NAVY });
    lines.forEach((t, i) => T(t, L + 20, y + 72 + i * 26, { s: 18 }));
  }
  T(`For ${C.companyName || 'BHARAT STEEL (CHENNAI) PRIVATE LIMITED'}`, R, y + 36, { b: 1, s: 15, a: 'right' });
  T('Accounts Department', R, y + 120, { s: 18, a: 'right' });
  if (C.phone || C.email) T(`For queries: ${[C.phone, C.email].filter(Boolean).join(' | ')}`, R, y + 148, { s: 15, a: 'right', c: MUTED });
  y += 200;
  hr(y); y += 30;
  y = para(`This is a computer-generated statement from our accounts (SAP) as on ${dmy(s.at)}. Please ignore it if the payment has already been made.`, y, { s: 15, c: MUTED });
  const H = Math.ceil(y + 20);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans Condensed, DejaVu Sans, sans-serif">
<rect width="${W}" height="${H}" fill="#FFFFFF"/>${el.join('\n')}</svg>`;
  return new Resvg(svg, { font: { fontFiles: fonts, loadSystemFonts: !fonts.length, defaultFontFamily: 'DejaVu Sans Condensed' }, fitTo: { mode: 'width', value: W } }).render().asPng();
}
