/* Customer CRM — Bharat Steel (Chennai) Pvt. Ltd.   Single-page app, no build step. */
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { me: null, meta: null, customers: null, sync: null, cache: {} };

/* ---------------- formatting ---------------- */
const num = v => Number(v) || 0;
const inr = v => '₹' + Math.round(num(v)).toLocaleString('en-IN');
function inrShort(v) {
  v = num(v); const a = Math.abs(v), s = v < 0 ? '-' : '';
  if (a >= 1e7) return s + '₹' + (a / 1e7).toFixed(a >= 1e9 ? 0 : 2) + ' Cr';
  if (a >= 1e5) return s + '₹' + (a / 1e5).toFixed(a >= 1e7 ? 0 : 1) + ' L';
  if (a >= 1e3) return s + '₹' + (a / 1e3).toFixed(0) + 'K';
  return s + '₹' + Math.round(a);
}
const mt = v => (v == null || v === '' ? '—' : num(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' MT');
const d10 = v => (v ? String(v).slice(0, 10) : '');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fdate(v) { const s = d10(v); if (!s) return '—'; const [y, m, d] = s.split('-'); return `${+d} ${MON[+m - 1]} ${y}`; }
function fdt(v) { if (!v) return '—'; const d = new Date(v); return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); }
const ym = m => { const [y, mo] = String(m).split('-'); return MON[+mo - 1] + ' ' + y.slice(2); };
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);   // IST date
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/* ---- list filters: a date-range picker shared by Leads, Follow-ups, Enquiries and Quotations ---- */
const dIST = v => { if (!v) return ''; const t = String(v); if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t; const x = new Date(t); return isNaN(x) ? t.slice(0, 10) : new Date(x.getTime() + 330 * 60000).toISOString().slice(0, 10); };
const DR_PAST = [['', 'Any date'], ['today', 'Today'], ['yday', 'Yesterday'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['month', 'This month'], ['lmonth', 'Last month'], ['custom', 'Custom dates…']];
const DR_DUE = [['', 'Any due date'], ['overdue', 'Overdue'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['next7', 'Next 7 days'], ['month', 'This month'], ['custom', 'Custom dates…']];
function drRange(f) {   // → [from, to] (inclusive, IST dates) or null for no filter
  const t = today(), m0 = t.slice(0, 8) + '01';
  switch (f.dr) {
    case 'today': return [t, t];
    case 'yday': return [addDays(t, -1), addDays(t, -1)];
    case 'tomorrow': return [addDays(t, 1), addDays(t, 1)];
    case '7': return [addDays(t, -6), t];
    case '30': return [addDays(t, -29), t];
    case 'next7': return [t, addDays(t, 7)];
    case 'overdue': return ['0000-01-01', addDays(t, -1)];
    case 'month': { const n = new Date(m0 + 'T00:00:00Z'); n.setUTCMonth(n.getUTCMonth() + 1); return [m0, addDays(n.toISOString().slice(0, 10), -1)]; }
    case 'lmonth': { const p = new Date(m0 + 'T00:00:00Z'); p.setUTCMonth(p.getUTCMonth() - 1); return [p.toISOString().slice(0, 10), addDays(m0, -1)]; }
    case 'custom': return f.from || f.to ? [f.from || '0000-01-01', f.to || '9999-12-31'] : null;
    default: return null;
  }
}
const inDr = (f, v) => { const r = drRange(f); if (!r) return true; const x = dIST(v); return !!x && x >= r[0] && x <= r[1]; };
const drBox = (id, f, choices, label) => `<span class="nowrap" title="${esc(label)}"><select id="${id}">${opts(choices, f.dr || '', null)}</select>
  <span id="${id}C" class="${f.dr === 'custom' ? '' : 'hidden'}"><input type="date" id="${id}F" value="${esc(f.from || '')}" title="From"> – <input type="date" id="${id}T" value="${esc(f.to || '')}" title="To"></span></span>`;
function drBind(id, f, draw) {
  $('#' + id).onchange = () => { f.dr = $('#' + id).value; $('#' + id + 'C').classList.toggle('hidden', f.dr !== 'custom'); draw(); };
  $('#' + id + 'F').onchange = () => { f.from = $('#' + id + 'F').value; draw(); };
  $('#' + id + 'T').onchange = () => { f.to = $('#' + id + 'T').value; draw(); };
}

const daysSince = v => (v ? Math.floor((Date.parse(today()) - Date.parse(d10(v))) / 864e5) : null);
const canEdit = () => S.me && (S.me.role === 'admin' || S.me.role === 'sales' || S.me.role === 'fieldvisit');   // fieldvisit only ever sees the Field visits screen
const isAdmin = () => S.me && S.me.role === 'admin';
const waLink = (phone, text) => { let p = String(phone || '').replace(/\D/g, ''); if (p.length === 10) p = '91' + p; return `https://wa.me/${p}?text=${encodeURIComponent(text)}`; };
// Public address used in every link given to customers (APP_URL, default https://crm.bharatsteels.in)
const origin = () => (S.meta && S.meta.appUrl) || 'https://crm.bharatsteels.in';

/* ---------------- api / ui helpers ---------------- */
async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.includes('/api/auth')) { showLogin(); throw new Error('Please sign in'); }
  if (!r.ok) { const e = new Error(d.error || 'Request failed'); e.data = d; throw e; }
  return d;
}
let toastT;
function toast(m, ms = 3200) { const t = $('#toast'); t.textContent = m; t.classList.remove('hidden'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms); }
function modal(html, cls = '') {
  S.mctx = null; S.mBase = null; S.mTyped = false; try { localStorage.removeItem('crmDraft'); } catch {} setTimeout(() => { if ($('#modalRoot .modal')) S.mBase = JSON.stringify(snapModal()); }, 400);   // what the window held when it opened
  $('#modalRoot').innerHTML = `<div class="modal-bg" id="mbg"><div class="modal ${cls}">${html}</div></div>`;
  // A click on the dark background closes the window — but not a click on the background's own scroll bar (dragging it to scroll a long
  // quotation used to close it), and never for a quotation / enquiry / lead window or anything already typed in: those close only by ✕ / Close / Save
  $('#mbg').addEventListener('mousedown', e => {
    const bg = e.currentTarget; if (e.target !== bg) return;
    if (e.offsetX >= bg.clientWidth || e.offsetY >= bg.clientHeight) return;   // on the scroll bar
    if (['quote', 'enq', 'lead', 'visit'].includes(S.mctx?.k) || S.mTyped || modalDirty()) return;
    closeModal();
  });
  return $('#modalRoot .modal');
}
const closeModal = () => { $('#modalRoot').innerHTML = ''; S.mctx = null; try { localStorage.removeItem('crmDraft'); } catch {} if (newVersion) setTimeout(() => { if (!$('#modalRoot').children.length) location.reload(); }, 1500); };   // a waiting update is applied only once the window is closed   // saved or closed: no draft to bring back
// every box in the open window, as [selector, nth, value, isCheck] — to keep unsaved work across an app update
function snapModal() {
  const root = $('#modalRoot .modal'); if (!root) return null;
  const out = [], n = {};
  root.querySelectorAll('input, select, textarea').forEach(el => {
    if (el.type === 'file' || el.type === 'hidden' || el.type === 'password') return;
    const k = el.id ? '#' + el.id : el.dataset.f ? `[data-f="${el.dataset.f}"]` : el.dataset.c ? `[data-c="${el.dataset.c}"]` : el.classList[0] ? '.' + el.classList[0] : el.tagName.toLowerCase();
    n[k] = (n[k] || 0) + 1; const chk = el.type === 'checkbox' || el.type === 'radio';
    out.push([k, n[k] - 1, chk ? el.checked : el.value, chk]);
  });
  return out;
}
function fillModal(snap) {
  const root = $('#modalRoot .modal'); if (!root || !snap) return;
  for (const [k, i, v, chk] of snap) {
    const el = root.querySelectorAll(k)[i]; if (!el) continue;
    if (chk) el.checked = v; else el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  }
}
const modalDirty = () => { const s = snapModal(); return !!s && S.mBase !== null && JSON.stringify(s) !== S.mBase; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
const loading = () => { if (!S.quiet) $('#main').innerHTML = '<div class="empty">Loading…</div>'; };
const opts = (list, cur, blank = '') => (blank !== null ? `<option value="">${esc(blank)}</option>` : '') + list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`; }).join('');
function copy(text) { navigator.clipboard.writeText(text).then(() => toast('Copied'), () => prompt('Copy this:', text)); }

/* tooltip for any element with data-tip */
document.addEventListener('mouseover', e => {
  const el = e.target.closest('[data-tip]'); const tip = $('#tip');
  if (!el) { tip.classList.add('hidden'); return; }
  tip.innerHTML = el.dataset.tip; tip.classList.remove('hidden');
});
document.addEventListener('mousemove', e => {
  const tip = $('#tip'); if (tip.classList.contains('hidden')) return;
  const w = tip.offsetWidth, x = e.clientX + 14 + w > innerWidth ? e.clientX - w - 14 : e.clientX + 14;
  tip.style.left = x + 'px'; tip.style.top = (e.clientY + 14) + 'px';
});

/* ---------------- charts (plain SVG, single axis, hover tooltips) ---------------- */
function niceMax(v) { if (v <= 0) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p; return 10 * p; }
// Vertical bars. data: [{label, value, tip}]
function barChart(data, { h = 200, fmt = inrShort, color = 'var(--s1)', max } = {}) {
  if (!data.length) return '<div class="empty">No data yet</div>';
  const W = 640, L = 54, B = 26, T = 10, top = max || niceMax(Math.max(...data.map(d => num(d.value))));
  const iw = W - L - 8, ih = h - B - T, bw = Math.min(42, iw / data.length - 6);
  let g = '';
  for (let i = 0; i <= 4; i++) { const y = T + ih - (ih * i) / 4; g += `<line x1="${L}" x2="${W - 4}" y1="${y}" y2="${y}" stroke="#e8ecf2"/><text x="${L - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#5b6475">${esc(fmt((top * i) / 4))}</text>`; }
  data.forEach((d, i) => {
    const cx = L + (iw / data.length) * (i + 0.5), v = Math.max(0, num(d.value)), bh = (ih * v) / top, y = T + ih - bh;
    const r = Math.min(4, bh / 2, bw / 2);
    g += `<rect x="${cx - iw / data.length / 2}" y="${T}" width="${iw / data.length}" height="${ih}" fill="transparent" data-tip="${esc(d.tip || `<b>${esc(d.label)}</b><br>${esc(fmt(d.value))}`)}"/>`;
    if (bh > 0) g += `<path d="M${cx - bw / 2},${T + ih} V${y + r} q0,-${r} ${r},-${r} H${cx + bw / 2 - r} q${r},0 ${r},${r} V${T + ih} Z" fill="${d.color || color}" pointer-events="none"/>`;
    if (data.length <= 14 || i % 2 === 0) g += `<text x="${cx}" y="${h - 8}" text-anchor="middle" font-size="11" fill="#5b6475">${esc(d.label)}</text>`;
  });
  g += `<line x1="${L}" x2="${W - 4}" y1="${T + ih}" y2="${T + ih}" stroke="#b9c2cf"/>`;
  return `<svg viewBox="0 0 ${W} ${h}" width="100%" role="img">${g}</svg>`;
}
// Line with points on a fixed scale (e.g. score 1–5)
function lineChart(data, { h = 200, min = 1, max = 5, fmt = v => num(v).toFixed(2) } = {}) {
  const pts = data.filter(d => d.value != null);
  if (!pts.length) return '<div class="empty">No data yet</div>';
  const W = 640, L = 40, B = 26, T = 12, iw = W - L - 30, ih = h - B - T;
  const x = i => L + (data.length === 1 ? iw / 2 : (iw * i) / (data.length - 1)), y = v => T + ih - (ih * (v - min)) / (max - min);
  let g = '';
  for (let v = min; v <= max; v++) g += `<line x1="${L}" x2="${W - 6}" y1="${y(v)}" y2="${y(v)}" stroke="#e8ecf2"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#5b6475">${v}</text>`;
  const path = data.map((d, i) => d.value == null ? null : `${x(i)},${y(d.value)}`).filter(Boolean);
  g += `<polyline points="${path.join(' ')}" fill="none" stroke="var(--s1)" stroke-width="2" stroke-linejoin="round"/>`;
  data.forEach((d, i) => {
    if (d.value != null) g += `<circle cx="${x(i)}" cy="${y(d.value)}" r="4.5" fill="var(--s1)" stroke="#fff" stroke-width="2"/>`;
    g += `<rect x="${x(i) - iw / data.length / 2}" y="${T}" width="${iw / data.length}" height="${ih}" fill="transparent" data-tip="${esc(d.tip || `<b>${esc(d.label)}</b><br>${d.value == null ? 'No responses' : fmt(d.value)}`)}"/>`;
    g += `<text x="${x(i)}" y="${h - 8}" text-anchor="middle" font-size="11" fill="#5b6475">${esc(d.label)}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${h}" width="100%" role="img">${g}</svg>`;
}
// One horizontal stacked bar with a legend that carries the values. parts: [{label, value, color}]
function stackBar(parts, fmt = inrShort) {
  const tot = parts.reduce((a, p) => a + Math.max(0, num(p.value)), 0);
  if (!tot) return '<div class="muted small">Nothing outstanding</div>';
  return `<div class="stack">${parts.filter(p => num(p.value) > 0).map(p => `<span style="width:${(100 * num(p.value)) / tot}%;background:${p.color}" data-tip="<b>${esc(p.label)}</b><br>${esc(fmt(p.value))} · ${Math.round((100 * num(p.value)) / tot)}%"></span>`).join('')}</div>
    <div class="lg">${parts.map(p => `<span><i style="background:${p.color}"></i>${esc(p.label)} <b style="color:var(--ink)">${esc(fmt(p.value))}</b></span>`).join('')}</div>`;
}
const AGE_COLORS = ['#b6d5f8', '#6aabf1', '#2370cd', '#1757ac', '#0e3d7e'];   // ordinal: further overdue = darker
const agingParts = a => [
  { label: 'Not due', value: a.notDue ?? a.NotDue, color: AGE_COLORS[0] }, { label: '1–30 days', value: a.d1_30 ?? a.D1_30, color: AGE_COLORS[1] },
  { label: '31–60', value: a.d31_60 ?? a.D31_60, color: AGE_COLORS[2] }, { label: '61–90', value: a.d61_90 ?? a.D61_90, color: AGE_COLORS[3] },
  { label: '90+ days', value: a.d90plus ?? a.D90Plus, color: AGE_COLORS[4] }];
const last13 = () => { const out = []; const d = new Date(today() + 'T00:00:00Z'); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 12); for (let i = 0; i < 13; i++) { out.push(d.toISOString().slice(0, 7)); d.setUTCMonth(d.getUTCMonth() + 1); } return out; };

/* ---------------- Excel ---------------- */
let _xl = null;
async function excel() { if (!_xl) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/exceljs.min.js'; s.onload = ok; s.onerror = no; document.head.appendChild(s); }); _xl = window.ExcelJS; return _xl; }
// cols: [{h, k|v(row), w, fmt:'inr'|'mt'|'date'|'num'}]
async function downloadXlsx(name, sheet, cols, rows, title) {
  const X = await excel(); const wb = new X.Workbook(); const ws = wb.addWorksheet(sheet, { views: [{ state: 'frozen', ySplit: title ? 2 : 1 }] });
  let r0 = 1;
  if (title) { ws.mergeCells(1, 1, 1, cols.length); const c = ws.getCell(1, 1); c.value = title; c.font = { bold: true, size: 13, color: { argb: 'FF0A2B66' } }; ws.getRow(1).height = 22; r0 = 2; }
  const hr = ws.getRow(r0); cols.forEach((c, i) => { const cell = hr.getCell(i + 1); cell.value = c.h; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0A2B66' } }; cell.alignment = { vertical: 'middle', wrapText: true }; cell.border = { bottom: { style: 'thin', color: { argb: 'FF01578C' } } }; ws.getColumn(i + 1).width = c.w || 16; });
  hr.height = 30;
  rows.forEach((row, ri) => {
    const xr = ws.getRow(r0 + 1 + ri);
    cols.forEach((c, i) => {
      let v = c.v ? c.v(row) : row[c.k]; const cell = xr.getCell(i + 1);
      if (c.fmt === 'date') { v = d10(v) ? new Date(d10(v) + 'T00:00:00Z') : null; cell.numFmt = 'dd-mmm-yyyy'; }
      else if (c.fmt === 'inr') { v = v == null || v === '' ? null : num(v); cell.numFmt = '#,##,##0;[Red]-#,##,##0'; }
      else if (c.fmt === 'mt') { v = v == null || v === '' ? null : num(v); cell.numFmt = '#,##0.000'; }
      else if (c.fmt === 'days') { v = v == null || v === '' ? null : num(v); cell.numFmt = '0;[Color10]-0'; }
      else if (c.fmt === 'num') { v = v == null || v === '' ? null : num(v); cell.numFmt = '0.00'; }
      else if (Array.isArray(v)) v = v.join(', ');
      cell.value = v ?? null;
      if (ri % 2) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F6F8' } };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFD9DEE6' } } };
    });
  });
  ws.autoFilter = { from: { row: r0, column: 1 }, to: { row: r0, column: cols.length } };
  const last = r0 + rows.length, colL = i => ws.getColumn(i + 1).letter;
  cols.forEach((c, i) => {
    if (c.fmt === 'days' && rows.length) ws.addConditionalFormatting({ ref: `${colL(i)}${r0 + 1}:${colL(i)}${last}`, rules: [
      { type: 'cellIs', operator: 'greaterThan', formulae: ['60'], priority: 1, style: { font: { bold: true, color: { argb: 'FFB42318' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFDE8E7' } } } },
      { type: 'cellIs', operator: 'greaterThan', formulae: ['30'], priority: 2, style: { font: { color: { argb: 'FFB54708' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFEF4E6' } } } }] });
  });
  if (cols.some(c => c.total) && rows.length) {
    const tr = ws.getRow(last + 1); tr.getCell(1).value = 'Total';
    cols.forEach((c, i) => { const cell = tr.getCell(i + 1); cell.font = { bold: true }; cell.border = { top: { style: 'thin', color: { argb: 'FF0A2B66' } } };
      if (c.total) { cell.value = { formula: `SUBTOTAL(9,${colL(i)}${r0 + 1}:${colL(i)}${last})` }; cell.numFmt = '#,##,##0;[Red]-#,##,##0'; } });
  }
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
// Read the first sheet of an .xlsx or a .csv into {headers, rows}
async function readTable(file) {
  if (/\.csv$/i.test(file.name)) {
    const text = await file.text(); const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    const clean = rows.filter(r => r.some(x => String(x).trim()));
    return { headers: clean[0] || [], rows: clean.slice(1) };
  }
  const X = await excel(); const wb = new X.Workbook(); await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets[0]; const out = [];
  const val = v => v == null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? (v.text ?? v.hyperlink ?? (v.richText ? v.richText.map(t => t.text).join('') : v.result ?? '')) : v;
  ws.eachRow({ includeEmpty: false }, r => { const a = []; for (let i = 1; i <= ws.columnCount; i++) a.push(val(r.getCell(i).value)); out.push(a); });
  return { headers: (out[0] || []).map(String), rows: out.slice(1) };
}

/* ---------------- QR / share ---------------- */
// QR images come from the CRM itself (with the BSC mark in the centre): /qr/ledger-form.png, /qr/feedback.png?inv=...
function qrSrc(url) {
  const u = new URL(url);
  if (u.pathname.startsWith('/feedback')) return '/qr/feedback.png' + (u.searchParams.get('inv') ? '?inv=' + encodeURIComponent(u.searchParams.get('inv')) : '');
  return '/qr/ledger-form.png';
}
function shareBox(url, label, waText) {
  const src = qrSrc(url), file = label.replace(/\W+/g, '-').toLowerCase() + '-qr.png';
  return `<div class="share"><div class="qr"><img src="${esc(src)}" alt="QR code" width="120" height="120" style="display:block"></div><div style="flex:1;min-width:240px"><div class="b" style="margin-bottom:6px">${esc(label)}</div><code>${esc(url)}</code>
    <div class="toolbar" style="margin:10px 0 0"><button class="btn sm sec" data-copy="${esc(url)}">Copy link</button>
    <a class="btn sm sec" href="${esc(src)}" download="${esc(file)}">Download QR</a>
    ${waText ? `<a class="btn sm wa" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(waText)}">Share on WhatsApp</a>` : ''}</div></div></div>`;
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-copy]'); if (c) { copy(c.dataset.copy); return; }
});
const fbText = (inv) => `Dear Customer,\nWe value your feedback. Please take 1 minute to share your experience${inv ? ' for invoice ' + inv : ''}:\n${origin()}/feedback${inv ? '?inv=' + encodeURIComponent(inv) : ''}\n${S.meta?.discountPerTon ? `As a token of appreciation, you will receive an additional discount of Rs.${S.meta.discountPerTon} per ton on your next purchase.\n` : ''}- Bharat Steel (Chennai) Pvt. Ltd.`;
const kycText = (url, company) => `Dear ${company || 'Customer'},\nTo open / update your ledger with Bharat Steel (Chennai) Pvt. Ltd., please fill in this form and upload your GST certificate and a cancelled cheque:\n${url}\nThank you.`;

/* ---------------- auth ---------------- */
function showLogin(msg) {
  $('#shell').classList.add('hidden'); const L = $('#login'); L.classList.remove('hidden');
  L.innerHTML = `<div class="loginbox"><img src="/img/bsc-logo.png" alt="Bharat Steel"><h1>Customer CRM</h1><p class="muted" style="margin:0 0 18px">Sign in with your email, employee code or mobile number.</p>
    <form id="lf"><div class="f"><label>Email, employee code or mobile</label><input name="email" autocomplete="username" required placeholder="e.g. BSC/017"></div>
    <div class="f"><label>Password</label><input name="password" type="password" autocomplete="current-password" required></div>
    <div class="err" id="lerr">${esc(msg || '')}</div><button class="btn" style="width:100%;justify-content:center;margin-top:8px">Sign in</button></form>
    <p style="margin:14px 0 0;text-align:center"><a href="#" id="forgot">Forgot password?</a></p>
    <p class="small muted" style="margin-top:16px">Or open the CRM from the <a href="${esc(S.hub || 'https://app.thebharatsteelgroup.com')}">Bharat Steel Group portal</a> to sign in automatically.</p></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try { const d = await api('/api/auth', { action: 'login', email: f.get('email'), password: f.get('password') }); S.me = d.user; d.user.must_change ? showChange(f.get('password')) : start(); }
    catch (err) { $('#lerr').textContent = err.message; }
  };
  $('#forgot').onclick = e => { e.preventDefault(); showForgot($('#lf [name=email]').value); };
}
// Forgot password: code by WhatsApp, then a new password
function showForgot(id) {
  const L = $('#login');
  L.innerHTML = `<div class="loginbox"><img src="/img/bsc-logo.png" alt="Bharat Steel"><h1>Reset password</h1><p class="muted" style="margin:0 0 18px">We'll send a 6-digit code to the WhatsApp number on your account.</p>
    <div id="fs1"><div class="f"><label>Email, employee code or mobile</label><input id="fId" value="${esc(id || '')}" placeholder="e.g. BSC/017"></div>
      <div class="err" id="ferr"></div><button class="btn" id="fSend" style="width:100%;justify-content:center;margin-top:8px">Send code on WhatsApp</button></div>
    <div id="fs2" class="hidden"><div class="banner ok" id="fTo"></div>
      <div class="f"><label>6-digit code</label><input id="fCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></div>
      <div class="f"><label>New password</label><input id="fP1" type="password" autocomplete="new-password"></div>
      <div class="f"><label>Repeat new password</label><input id="fP2" type="password" autocomplete="new-password"></div>
      <div class="err" id="ferr2"></div><button class="btn" id="fSet" style="width:100%;justify-content:center;margin-top:8px">Set password &amp; sign in</button>
      <p class="small" style="text-align:center"><a href="#" id="fAgain">Send the code again</a></p></div>
    <p style="margin:14px 0 0;text-align:center"><a href="#" id="fBack">Back to sign in</a></p></div>`;
  const send = async () => {
    $('#ferr').textContent = ''; $('#fSend').disabled = true;
    try { const r = await api('/api/auth', { action: 'forgot', id: $('#fId').value }); $('#fs1').classList.add('hidden'); $('#fs2').classList.remove('hidden'); $('#fTo').textContent = `Code sent on WhatsApp to ${r.to}. It works for 10 minutes.`; $('#fCode').focus(); }
    catch (e) { ($('#fs2').classList.contains('hidden') ? $('#ferr') : $('#ferr2')).textContent = e.message; } finally { $('#fSend').disabled = false; }
  };
  $('#fSend').onclick = send;
  $('#fAgain').onclick = e => { e.preventDefault(); send(); };
  $('#fBack').onclick = e => { e.preventDefault(); showLogin(); };
  $('#fSet').onclick = async () => {
    if ($('#fP1').value !== $('#fP2').value) { $('#ferr2').textContent = 'The two passwords do not match'; return; }
    try { const d = await api('/api/auth', { action: 'reset', id: $('#fId').value, code: $('#fCode').value, password: $('#fP1').value }); S.me = d.user; start(); }
    catch (e) { $('#ferr2').textContent = e.message; }
  };
}
// First sign-in with the common starting password: choose your own
function showChange(current) {
  $('#shell').classList.add('hidden'); const L = $('#login'); L.classList.remove('hidden');
  L.innerHTML = `<div class="loginbox"><img src="/img/bsc-logo.png" alt="Bharat Steel"><h1>Choose your password</h1><p class="muted" style="margin:0 0 18px">Welcome${S.me?.name ? ', ' + esc(S.me.name.split(' ')[0]) : ''}. Please set your own password to continue.</p>
    ${current ? '' : '<div class="f"><label>Current password</label><input id="cOld" type="password" autocomplete="current-password"></div>'}
    <div class="f"><label>New password</label><input id="cP1" type="password" autocomplete="new-password"></div>
    <div class="f"><label>Repeat new password</label><input id="cP2" type="password" autocomplete="new-password"></div>
    <p class="small muted">At least 8 characters, with letters and numbers.</p>
    <div class="err" id="cerr"></div><button class="btn" id="cGo" style="width:100%;justify-content:center;margin-top:8px">Save &amp; continue</button></div>`;
  $('#cGo').onclick = async () => {
    if ($('#cP1').value !== $('#cP2').value) { $('#cerr').textContent = 'The two passwords do not match'; return; }
    try { await api('/api/auth', { action: 'change_password', current: current || $('#cOld').value, next: $('#cP1').value }); S.me.must_change = false; start(); }
    catch (e) { $('#cerr').textContent = e.message; }
  };
}
async function start() {
  $('#login').classList.add('hidden'); $('#shell').classList.remove('hidden');
  $('#who').innerHTML = `${esc(S.me.name || S.me.email || S.me.emp_code)} · ${esc(S.me.role === 'broker' ? 'own leads' : S.me.role === 'fieldvisit' ? 'field visits' : S.me.role)} · <a href="#" id="chpw" style="color:inherit">Change password</a>`;
  $('#chpw').onclick = e => { e.preventDefault(); changePwModal(); };
  $('#navAdmin').classList.toggle('hidden', !isAdmin());
  if ($('#navCamp')) $('#navCamp').classList.toggle('hidden', !isAdmin());
  // "Own leads only" (VB): the normal Leads / Enquiries / Quotation screens, read-only, with only his own records (the server filters them)
  const bk = S.me.role === 'broker', fvo = S.me.role === 'fieldvisit';   // fvo: "Field visits only" account — that one screen
  $$('#nav a').forEach(a => a.classList.toggle('hidden', fvo ? a.dataset.r !== 'visits' : bk ? !BROKER_ROUTES.includes(a.dataset.r) : ['navAdmin', 'navCamp'].includes(a.id) && !isAdmin()));
  $('.gsearch').classList.toggle('hidden', bk || fvo);
  if (bk && !BROKER_ROUTES.includes(location.hash.replace(/^#\/?/, '').split(/[/?]/)[0])) location.hash = '#/leads';
  if (fvo && location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] !== 'visits') location.hash = '#/visits';
  S.meta = await api('/api/crm', { action: 'meta' });
  route();
  refreshBadges();
  restoreDraft();
  restoreViewAfterReload();
}
function changePwModal() {
  modal(`<h2>Change password</h2><div class="f"><label>Current password</label><input id="mOld" type="password"></div>
    <div class="f"><label>New password</label><input id="mP1" type="password"></div><div class="f"><label>Repeat new password</label><input id="mP2" type="password"></div>
    <div class="err" id="mErr"></div><div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="mGo">Save</button></div>`);
  $('#mGo').onclick = async () => {
    if ($('#mP1').value !== $('#mP2').value) { $('#mErr').textContent = 'The two passwords do not match'; return; }
    try { await api('/api/auth', { action: 'change_password', current: $('#mOld').value, next: $('#mP1').value }); closeModal(); toast('Password changed'); } catch (e) { $('#mErr').textContent = e.message; }
  };
}
$('#logout').onclick = async () => { await api('/api/auth', { action: 'logout' }); S.me = null; showLogin(); };
async function refreshBadges() {
  if (S.me?.role === 'broker' || S.me?.role === 'fieldvisit') return;
  try {
    const [fu, k, fb] = await Promise.all([api('/api/crm', { action: 'activities', due: true, mine: S.me.role === 'sales' }), api('/api/kyc', { action: 'list' }), api('/api/feedback', { action: 'list' })]);
    const due = fu.rows.filter(a => d10(a.follow_up_at) <= today()).length;
    $('#nbFu').textContent = due || ''; $('#nbKyc').textContent = k.rows.filter(r => r.status === 'submitted').length || '';
    $('#nbFb').textContent = fb.rows.filter(r => r.status === 'followup').length || '';
    S.cache.kyc = k; S.cache.fb = fb;
  } catch (_) { /* badges are optional */ }
}
function setSap(sync) {
  S.sync = sync || S.sync; const s = S.sync || {}; const el = $('#sapState');
  if (!s.connected) { el.className = 'sapst'; el.innerHTML = '<i></i>No SAP data yet'; el.dataset.tip = 'The scheduled task on the SAP server has not sent data yet (README, step 1).'; return; }
  const ok = s.ok !== false && !s.stale;
  el.className = 'sapst ' + (ok ? 'ok' : 'bad');
  el.innerHTML = `<i></i>SAP ${fdt(s.at).split(', ')[1] || ''}`;
  el.dataset.tip = esc(`SAP data as of ${fdt(s.at)} (pushed every 15 min by the SAP server).${s.ok === false ? ' Last run failed: ' + (s.message || '') : s.stale ? ' No update for a while — check the scheduled task.' : ' ' + (s.message || '')}`);
}
// Banner when the SAP task failed or has stopped sending
function sapWarn(s) {
  if (!s || !s.connected) return '';
  if (s.ok === false) return `<div class="banner bad">The last SAP update failed: ${esc(s.message || '')}. Showing data from ${fdt(s.at)}.</div>`;
  if (s.stale) return `<div class="banner warn">No SAP update since ${fdt(s.at)} — check the “BSC CRM Refresh” scheduled task on the SAP server. Figures below are from that time.</div>`;
  return '';
}

/* ---------------- router ---------------- */
const ROUTES = { '': viewDash, customers: viewCustomers, c: viewCustomer, followups: viewFollowups, enq: viewEnquiries, quotes: viewQuotes, conversion: viewConversion, master: viewMaster, leads: viewLeads, leadteam: viewLeadTeam, kyc: viewKyc, feedback: viewFeedback, ar: viewAR, mail: viewMail, admin: viewAdmin, visits: viewVisits, campaigns: viewCampaigns, stock: viewStock, sapout: viewSapOrders };
const BROKER_ROUTES = ['leads', 'enq', 'quotes'];
function route() {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  if (S.me?.role === 'broker' && !BROKER_ROUTES.includes(path.split('/')[0])) { location.hash = '#/leads'; return; }
  if (S.me?.role === 'fieldvisit' && path.split('/')[0] !== 'visits') { location.hash = '#/visits'; return; }
  S.hq = new URLSearchParams(qs || '');
  const parts = path.split('/');
  const fn = ROUTES[parts[0]] || viewDash;
  const navKey = { '': 'dash', c: 'customers', leadteam: 'leads' }[parts[0]] ?? parts[0];
  $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.r === (navKey || 'dash')));
  $('#modalRoot').innerHTML = ''; S.mctx = null; window.scrollTo(0, 0);   // (not closeModal: an unsaved draft is kept for restoreDraft)
  fn(...parts.slice(1).map(decodeURIComponent)).catch(e => { $('#main').innerHTML = `<div class="banner bad">${esc(e.message)}</div>`; });
}
window.addEventListener('hashchange', route);

/* ---------------- auto refresh ----------------
   1. New version deployed → the page reloads by itself (or shows a bar if someone is typing / has a window open).
   2. Lists (dashboard, leads, enquiries, quotations, mail, follow-ups, team) reload their data every 2 minutes, keeping the scroll position.
   Never while a window (quotation editor, lead…) is open or a box has the cursor, so nothing typed is lost. */
const APP_V = ((document.querySelector('script[src*="app.js?v="]') || {}).src || '').match(/v=([^&]+)/)?.[1] || '';
const AUTO_VIEWS = ['', 'visits', 'leads', 'enq', 'quotes', 'mail', 'followups', 'leadteam', 'kyc', 'feedback'];
const busy = () => !!$('#modalRoot').children.length || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
let newVersion = false, lastAct = Date.now();
['keydown', 'mousedown', 'input', 'touchstart', 'wheel'].forEach(ev => document.addEventListener(ev, () => { lastAct = Date.now(); }, { capture: true, passive: true }));
// A new version is out: reload by itself. Unsaved work in an open quotation / enquiry / lead window is kept as a draft
// (in this browser) and the window opens again after the reload with everything typed. Waits until nobody has typed for 15 s.
const DRAFT_KEY = 'crmDraft';
// What the person has on screen (search boxes, filters, dates, ticks, open sections, scroll) — kept across the background
// refresh of a list and across a reload for an app update, so they never have to search again for what they were viewing.
function snapView() {
  const main = $('#main'); if (!main) return null;
  const f = [...main.querySelectorAll('input[id], select[id], textarea[id]')].filter(el => !['file', 'password', 'button', 'submit'].includes(el.type))
    .map(el => [el.id, el.type === 'checkbox' || el.type === 'radio' ? !!el.checked : el.value]);
  const det = [...main.querySelectorAll('details')].map(d => d.open);
  return { hash: location.hash, f, det, y: window.scrollY, focus: document.activeElement?.closest?.('#main') ? document.activeElement.id || '' : '' };
}
function restoreView(v) {
  if (!v || v.hash !== location.hash) return;
  const changed = [];
  for (const [id, val] of v.f || []) {
    const el = document.getElementById(id); if (!el || !el.closest('#main')) continue;
    if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked !== val) { el.checked = val; changed.push(el); } }
    else if (el.value !== val && (el.tagName !== 'SELECT' || [...el.options].some(o => o.value === val))) { el.value = val; changed.push(el); }
  }
  changed.forEach(el => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
  const det = [...$('#main').querySelectorAll('details')]; (v.det || []).forEach((o, i) => { if (det[i] && o) det[i].open = true; });
  if (v.focus) { const el = document.getElementById(v.focus); if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length); } catch {} } }
  requestAnimationFrame(() => window.scrollTo(0, v.y || 0));
}
function reloadKeepingView() { try { sessionStorage.setItem('crmView', JSON.stringify({ ...snapView(), at: Date.now() })); } catch {} location.reload(); }
function restoreViewAfterReload() {
  let v; try { v = JSON.parse(sessionStorage.getItem('crmView') || 'null'); sessionStorage.removeItem('crmView'); } catch { return; }
  if (!v || Date.now() - v.at > 10 * 60e3) return;
  let n = 0; const t = setInterval(() => { if ($('#main')?.children.length && !/^Loading…$/.test(($('#main').innerText || '').trim())) { clearInterval(t); restoreView(v); } else if (++n > 40) clearInterval(t); }, 250);
}
function applyUpdate() {
  if (Date.now() - lastAct < 60000) return false;
  // a window (quotation, enquiry, lead, visit …) is open: never refresh under it — however long it stays open.
  // The update waits until the window is saved or closed; the bar on top says so.
  if ($('#modalRoot').children.length) { saveDraft(); return false; }
  reloadKeepingView(); return true;
}
// The open quotation / enquiry / lead window is kept in this browser while it is being typed in (every few seconds,
// and the moment the page is hidden, refreshed or closed), so a refresh — by hand, by the phone, or by an app update —
// never loses what was entered: the window opens again with everything in it. Saving or closing the window drops it.
function saveDraft(force) {
  const c = S.mctx; if (!c || !['quote', 'enq', 'lead'].includes(c.k) || !$('#modalRoot .modal')) return false;
  if (!force && !modalDirty() && !S.mTyped) return false;
  const d = { at: Date.now(), hash: location.hash, k: c.k, id: c.id ?? null, pre: c.pre || null, l: c.l || null, snap: snapModal() };
  if (c.k === 'quote') { try { d.q = JSON.parse(JSON.stringify(c.get())); } catch { return false; } }
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); return true; } catch { return false; }
}
let _dT;
['input', 'change'].forEach(ev => document.addEventListener(ev, e => {
  if (!e.isTrusted || !e.target.closest?.('#modalRoot .modal')) return;
  S.mTyped = true; clearTimeout(_dT); _dT = setTimeout(() => saveDraft(), 1500);
}, true));
document.addEventListener('click', e => { if (e.isTrusted && e.target.closest?.('#modalRoot .modal')) { clearTimeout(_dT); _dT = setTimeout(() => saveDraft(), 1500); } }, true);   // + line, ✕ line, item picked
addEventListener('pagehide', () => saveDraft());
addEventListener('beforeunload', () => saveDraft());
document.addEventListener('visibilitychange', () => { if (document.hidden) saveDraft(); });
async function restoreDraft() {
  let d; try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return; }
  if (!d || Date.now() - d.at > 24 * 3600e3) { try { localStorage.removeItem(DRAFT_KEY); } catch {} return; }
  try {
    if (d.k === 'quote' && d.q) quoteEditor(d.q);
    else if (d.k === 'enq') {
      await enquiryModal(d.id, await api('/api/crm', { action: 'enq_list' }), d.pre || {});
      const need = (d.snap || []).filter(x => x[0] === '.iP').length, add = $('#eAdd');
      for (let n = $$('#eItems .iP').length; add && n < need; n++) add.click();
      fillModal(d.snap);
    } else if (d.k === 'lead' && d.l) { const ld = await api('/api/crm', { action: 'leads' }); await leadModal(ld.rows.find(x => x.id === d.l.id) || d.l, ld); const need = (d.snap || []).filter(x => x[0] === '[data-k="name"]').length; for (let n = $$('#lcons .lcon').length; $('#lconAdd') && n < need; n++) $('#lconAdd').click(); fillModal(d.snap); }
    else return;
    S.mTyped = true; saveDraft(true);
    toast(d.id || d.q?.id || d.l?.id ? 'The page was refreshed — your unsaved changes are back on screen. Save when ready.' : 'The page was refreshed — what you typed is back on screen. It is NOT saved yet: check it and click Save (or Close to drop it).', 9000);
  } catch { /* the record may be gone: nothing to bring back */ }
}
// Is a newer version deployed? (fetches the page itself, never from a cache)
async function checkVersion() {
  if (!S.me || !APP_V) return false;
  try {
    const t = await (await fetch('/?v=' + Date.now(), { cache: 'no-store' })).text();
    const v = t.match(/app\.js\?v=([^"&]+)/)?.[1];
    if (v && v !== APP_V) newVersion = true;
  } catch { /* offline: try again later */ }
  return newVersion;
}
function showUpdBar() {
  if ($('#updBar')) return;
  document.body.insertAdjacentHTML('afterbegin', `<div id="updBar" style="position:fixed;left:50%;top:8px;transform:translateX(-50%);z-index:9999;background:#0A2B66;color:#fff;padding:8px 14px;border-radius:8px;font-size:13px;box-shadow:0 4px 14px rgba(0,0,0,.2);max-width:92vw">The CRM was updated — it will refresh after you Save or Close this window. What you are typing is safe. <a href="#" onclick="location.reload();return false" style="color:#fff;font-weight:700;text-decoration:underline">Refresh now</a></div>`);
}
let _vChk = 0;   // the version itself is fetched once a minute; the 10 s tick only retries a pending update
setInterval(async () => {
  if (newVersion) { applyUpdate(); return; }
  if (document.hidden || (_vChk++ % 6)) return;
  if (await checkVersion() && !applyUpdate()) showUpdBar();
}, 10000);
// Lists reload their data (keeping the scroll position)
async function refreshList() {
  if (!S.me || busy() || S.me.role === 'broker' || S.me.role === 'fieldvisit') return;
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?'); const p0 = path.split('/')[0];
  if (!AUTO_VIEWS.includes(p0) || new URLSearchParams(qs || '').get('id')) return;
  // someone using the screen right now (typed, clicked or scrolled in the last 3 minutes, or in a search box): leave it alone —
  // only the counters refresh; the list catches up once they pause
  if (Date.now() - lastAct < 180000 || document.activeElement?.closest?.('#main')) { refreshBadges(); return; }
  const v = snapView(); S.quiet = true;
  try { await (ROUTES[p0] || viewDash)(...path.split('/').slice(1).map(decodeURIComponent)); refreshBadges(); restoreView(v); } catch { /* keep what is on screen */ }
  finally { S.quiet = false; }
}
let _lastList = Date.now();
setInterval(() => { if (!document.hidden) { _lastList = Date.now(); refreshList(); } }, 120000);
// Phones pause the page while the CRM is in the background (other app, screen off, tab switched), so the timers above
// stop. The moment it is back on screen: check for a new version straight away and reload if one is out (nothing is
// being typed after being away), otherwise bring the list up to date if it is over a minute old.
let _hiddenAt = 0;
async function onResume() {
  if (!S.me) return;
  const away = _hiddenAt ? Date.now() - _hiddenAt : 0; _hiddenAt = 0; _vChk = 1;
  navigator.serviceWorker?.getRegistration?.().then(r => r && r.update()).catch(() => {});
  if (await checkVersion()) {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) && Date.now() - lastAct < 15000;
    if (!typing && !$('#modalRoot').children.length) { reloadKeepingView(); return; }   // nothing open: safe to refresh now
    if (!applyUpdate()) showUpdBar();
    return;
  }
  if (away > 60000 || Date.now() - _lastList > 60000) { _lastList = Date.now(); refreshList(); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) _hiddenAt = Date.now(); else onResume(); });
addEventListener('pageshow', e => { if (e.persisted) onResume(); });   // phone browser brought back a saved copy of the page
addEventListener('online', () => onResume());
addEventListener('focus', () => { if (_hiddenAt || Date.now() - _lastList > 120000) onResume(); });

/* ---------------- customer list cache + global search ---------------- */
async function loadCustomers(force) {
  if (S.customers && !force && Date.now() - S.customersAt < 120000) return S.customers;
  const d = await api('/api/customers'); S.customers = d.customers; S.customersAt = Date.now(); setSap(d.sync); return S.customers;
}
const norm = s => String(s || '').toLowerCase();
function matchCustomer(c, q) {
  const t = norm(q).trim(); if (!t) return true;
  const digits = t.replace(/\D/g, '');
  return norm(c.name).includes(t) || norm(c.card_code).includes(t) || norm(c.gstin).includes(t) || norm(c.city).includes(t) || norm(c.email).includes(t) || (digits.length >= 4 && String(c.phone || '').replace(/\D/g, '').includes(digits));
}
(() => {
  const inp = $('#gq'), box = $('#gres'); let sel = 0, list = [];
  const draw = () => { box.innerHTML = list.length ? list.map((c, i) => `<a href="#/c/${encodeURIComponent(c.card_code)}" class="${i === sel ? 'on' : ''}">${esc(c.name)}<small>${esc(c.card_code)} · ${esc(c.city || '')} ${c.gstin ? '· ' + esc(c.gstin) : ''}</small></a>`).join('') : '<div class="empty">No match</div>'; box.classList.remove('hidden'); };
  inp.addEventListener('input', async () => { if (!inp.value.trim()) { box.classList.add('hidden'); return; } const all = await loadCustomers(); list = all.filter(c => matchCustomer(c, inp.value)).slice(0, 12); sel = 0; draw(); });
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { sel = Math.min(list.length - 1, sel + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && list[sel]) { location.hash = '#/c/' + encodeURIComponent(list[sel].card_code); inp.value = ''; box.classList.add('hidden'); }
  });
  document.addEventListener('click', e => { if (!e.target.closest('.gsearch')) box.classList.add('hidden'); else if (e.target.closest('a')) { inp.value = ''; box.classList.add('hidden'); } });
})();

/* ================================================================= DASHBOARD */
// Dashboard date filter: this month so far by default; kept while the app is open
const DF = { preset: 'month', from: '', to: '' };
function dfRange(p) {
  const t = today(), y = +t.slice(0, 4), m = +t.slice(5, 7), pad = n => String(n).padStart(2, '0'), iso = d => d.toISOString().slice(0, 10);
  const fyY = m < 4 ? y - 1 : y;
  if (p === 'month') return [t.slice(0, 8) + '01', t];
  if (p === 'last') { const a = new Date(Date.UTC(y, m - 2, 1)), z = new Date(Date.UTC(y, m - 1, 0)); return [iso(a), iso(z)]; }
  if (p === 'q') { const qm = Math.floor((m - 1) / 3) * 3 + 1; return [`${y}-${pad(qm)}-01`, t]; }
  if (p === 'fy') return [`${fyY}-04-01`, t];
  if (p === 'd30') return [iso(new Date(Date.parse(t) - 29 * 864e5)), t];
  if (p === 'd90') return [iso(new Date(Date.parse(t) - 89 * 864e5)), t];
  return [DF.from || t.slice(0, 8) + '01', DF.to || t];
}
async function viewDash() {
  loading();
  if (DF.preset !== 'custom') [DF.from, DF.to] = dfRange(DF.preset);
  const d = await api('/api/crm', { action: 'dashboard', from: DF.from, to: DF.to }); setSap(d.sync);
  const P = d.period || {}, PC = P.crm || {}, pLbl = `${fdate(P.from)} – ${fdate(P.to)}`;
  const pg = P.prev_sales ? Math.round(100 * (P.sales - P.prev_sales) / P.prev_sales) : null;
  const s = d.sap?.sales || {}, kyc = Object.fromEntries(d.kyc.map(k => [k.status, k.n]));
  const months = last13(); const sm = Object.fromEntries((d.sap?.monthly || []).map(m => [m.M, m]));
  const growth = s.SalesLastMonth ? Math.round((100 * (num(s.SalesMTD) - num(s.SalesLastMonth))) / num(s.SalesLastMonth)) : null;
  const leadOpen = d.leads.filter(l => !['won', 'lost'].includes(l.stage));
  $('#main').innerHTML = `
    <h1 class="pg">Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${esc((S.me.name || '').split(' ')[0] || 'there')}</h1>
    <p class="pgsub">${d.sync.connected ? `SAP data as of ${fdt(d.sync.at)} · refreshed every 15 minutes` : 'No SAP data yet — set up the scheduled task on the SAP server (README, step 1).'}</p>
    ${sapWarn(d.sync)}
    <div class="card" style="padding:10px 14px"><div class="toolbar" style="margin:0;flex-wrap:wrap;gap:8px">
      <b style="margin-right:4px">📅 Period</b>
      <div class="seg">${[['month', 'This month'], ['last', 'Last month'], ['q', 'This quarter'], ['fy', 'This FY'], ['d30', '30 days'], ['d90', '90 days']].map(([k, l]) => `<button data-df="${k}" class="${DF.preset === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <label class="small">From <input type="date" id="dfF" value="${esc(P.from || '')}"></label><label class="small">To <input type="date" id="dfT" value="${esc(P.to || '')}"></label>
      <button class="btn sm" id="dfGo">Apply</button><span class="sp"></span><span class="small muted">${pLbl} · ${P.days} day${P.days === 1 ? '' : 's'}</span></div>
      ${P.oldest && P.from < d10(P.oldest) ? `<div class="small" style="color:var(--bad);margin-top:6px">SAP invoices in the CRM start from ${fdate(P.oldest)} — sales before that date are not included.</div>` : ''}</div>
    <h2 style="margin:6px 0 8px;font-size:15px">In this period <small class="muted">${pLbl}</small></h2>
    <div class="kpis">
      ${d.sap ? `<div class="kpi"><div class="l">Sales (taxable)</div><div class="v">${inrShort(P.sales)}</div><div class="s">${pg == null ? '' : `${pg >= 0 ? '▲' : '▼'} ${Math.abs(pg)}% vs previous ${P.days} days (${inrShort(P.prev_sales)})`}</div></div>
      <div class="kpi"><div class="l">Quantity invoiced</div><div class="v">${mt(P.qty)}</div><div class="s">${P.invoices.toLocaleString('en-IN')} invoices · ${P.customers} customers</div></div>` : ''}
      <a class="kpi" href="#/leads"><div class="l">New leads</div><div class="v">${PC.leads}</div><div class="s">created in the period</div></a>
      <a class="kpi" href="#/feedback"><div class="l">Feedback</div><div class="v">${PC.fb_avg != null ? PC.fb_avg.toFixed(2) + '<span class="muted" style="font-size:14px"> / 5</span>' : '—'}</div><div class="s">${PC.feedback} responses</div></a>
    </div>
    <div id="dashMaster"></div>
    <h2 style="margin:6px 0 8px;font-size:15px">Today <small class="muted">live figures</small></h2>
    <div class="kpis">
      ${d.sap ? `<div class="kpi"><div class="l">Sales this month (taxable)</div><div class="v">${inrShort(s.SalesMTD)}</div><div class="s">Last month ${inrShort(s.SalesLastMonth)}</div></div>
      <div class="kpi"><div class="l">Sales this financial year</div><div class="v">${inrShort(s.SalesFYTD)}</div><div class="s">from 1 April</div></div>` : ''}
      <a class="kpi" href="#/customers"><div class="l">Customers in SAP</div><div class="v">${d.cust.total.toLocaleString('en-IN')}</div><div class="s">${d.cust.active90} bought in last 90 days</div></a>
      <a class="kpi ${d.cust.dormant ? 'alert' : ''}" href="#/customers?f=dormant"><div class="l">Dormant customers</div><div class="v">${d.cust.dormant}</div><div class="s">no invoice for ${d.dormantDays}+ days</div></a>
      <div class="kpi"><div class="l">Receivables (SAP balance)</div><div class="v">${inrShort(d.cust.receivable)}</div><div class="s">${d.cust.over_credit} customers over credit limit</div></div>
      <a class="kpi ${d.fu.overdue ? 'alert' : ''}" href="#/followups"><div class="l">Follow-ups due</div><div class="v">${d.fu.overdue + d.fu.today}</div><div class="s">${d.fu.overdue} overdue · ${d.fu.week} next 7 days</div></a>
      <a class="kpi" href="#/kyc"><div class="l">Ledger forms to review</div><div class="v">${(kyc.submitted || 0) + (kyc.review || 0)}</div><div class="s">${kyc.approved || 0} approved, waiting for SAP</div></a>
      <a class="kpi" href="#/feedback"><div class="l">Feedback score (90 days)</div><div class="v">${d.fb.avg != null ? d.fb.avg.toFixed(2) + '<span class="muted" style="font-size:14px"> / 5</span>' : '—'}</div><div class="s">${d.fb.n} responses · ${d.fbOpen.open_issues} open issues</div></a>
      <a class="kpi" href="#/leads"><div class="l">Open leads</div><div class="v">${leadOpen.reduce((a, l) => a + l.n, 0)}</div><div class="s">${Math.round(leadOpen.reduce((a, l) => a + l.mt, 0))} MT/month potential</div></a>
    </div>
    <div class="row">
      ${d.sap ? `<div class="card" style="flex:2"><h2>Monthly sales (taxable value) <span class="sp"></span><small>${growth == null ? '' : `This month so far: ${growth >= 0 ? '+' : ''}${growth}% vs last month`}</small></h2>
        ${barChart(months.map(m => ({ label: ym(m), value: sm[m]?.Sales || 0, tip: `<b>${ym(m)}</b><br>${inr(sm[m]?.Sales || 0)}<br>${sm[m]?.Customers || 0} customers invoiced` })))}</div>` : ''}
      <div class="card"><h2>Receivable ageing <span class="sp"></span><small>open invoices, by days past due</small></h2>
        ${d.sap ? stackBar(agingParts(d.sap.aging)) : '<div class="muted small">Needs the live SAP connection.</div>'}
        <h2 style="margin-top:22px">Over credit limit</h2>
        ${d.overCredit.length ? `<table><tr><th>Customer</th><th class="n">Balance</th><th class="n">Limit</th></tr>${d.overCredit.slice(0, 6).map(c => `<tr class="click" data-go="#/c/${encodeURIComponent(c.card_code)}"><td>${esc(c.name)}</td><td class="n">${inrShort(c.balance)}</td><td class="n muted">${inrShort(c.credit_line)}</td></tr>`).join('')}</table>` : '<div class="muted small">None</div>'}
      </div>
    </div>
    <div class="row">
      <div class="card"><h2>Top customers <small>${pLbl}</small></h2>
        <table><tr><th>Customer</th><th class="n">Sales</th><th class="n">Qty</th><th>Last invoice</th></tr>
        ${(P.top || []).length ? P.top.map(c => `<tr class="click" data-go="#/c/${encodeURIComponent(c.card_code)}"><td>${esc(c.name)}<div class="small muted">${c.n} invoice${c.n === 1 ? '' : 's'}</div><div class="ibar" style="width:${(100 * c.sales) / (P.top[0]?.sales || 1)}%"></div></td><td class="n">${inrShort(c.sales)}</td><td class="n">${mt(c.qty)}</td><td class="nowrap">${fdate(c.last_invoice)}</td></tr>`).join('') + '</table>' : '<tr><td colspan="4" class="muted small">No invoices in this period.</td></tr></table>'}</div>
      <div class="card"><h2>Win back <small>regular buyers who went quiet</small></h2>
        ${d.winback.length ? `<table><tr><th>Customer</th><th>Last invoice</th><th class="n">365-day sales</th><th></th></tr>${d.winback.map(c => `<tr><td><a href="#/c/${encodeURIComponent(c.card_code)}">${esc(c.name)}</a><div class="small muted">${esc(c.slp_name || '')}</div></td><td class="nowrap">${fdate(c.last_invoice)}<div class="small muted">${daysSince(c.last_invoice)} days</div></td><td class="n">${inrShort(c.sales365)}</td><td>${canEdit() ? `<button class="btn sm sec" data-log="${esc(c.card_code)}">Log call</button>` : ''}</td></tr>`).join('')}</table>` : '<div class="muted small">Nobody — good.</div>'}</div>
    </div>
    <div class="row">
      <div class="card"><h2>Sales by industry segment <small>${pLbl} · segment from ledger forms / profiles</small></h2>
        ${segTable(P.segments || [])}
        ${d.cust.no_segment ? `<div class="small muted" style="margin-top:8px">${d.cust.no_segment} customers have no segment yet — it fills in from approved ledger forms, or set it on the customer page.</div>` : ''}</div>
      <div class="card"><h2>Feedback score by month <small>average of all answers, 1–5</small></h2>
        ${lineChart(lastN(12).map(m => { const f = d.fbMonthly.find(x => x.m === m); return { label: ym(m), value: f ? f.avg : null, tip: `<b>${ym(m)}</b><br>${f ? `Average ${f.avg.toFixed(2)} · ${f.n} responses` : 'No responses'}` }; }))}</div>
    </div>`;
  bindRowLinks();
  $$('[data-log]').forEach(b => b.onclick = () => activityModal({ card_code: b.dataset.log, type: 'call', subject: 'Win-back call' }, () => toast('Saved')));
  $$('[data-df]').forEach(b => b.onclick = () => { DF.preset = b.dataset.df; viewDash(); });
  $('#dfGo').onclick = () => { const f = $('#dfF').value, t = $('#dfT').value; if (!f || !t) return toast('Pick both dates'); DF.preset = 'custom'; DF.from = f; DF.to = t; viewDash(); };
  if (S.me.role !== 'broker') masterBlock($('#dashMaster'), P.from || DF.from, P.to || DF.to).catch(e => { $('#dashMaster').innerHTML = `<div class="err small">Enquiry master: ${esc(e.message)}</div>`; });
}
const lastN = n => last13().slice(13 - n);
function segTable(rows) {
  const top = rows.filter(r => r.segment !== 'Not captured').slice(0, 10), max = Math.max(1, ...top.map(r => r.sales));
  if (!top.length) return '<div class="muted small">No segments captured yet.</div>';
  return `<table><tr><th>Segment</th><th class="n">Customers</th><th class="n">Sales</th></tr>${top.map(r => `<tr><td>${esc(r.segment)}<div class="ibar" style="width:${(100 * r.sales) / max}%"></div></td><td class="n">${r.n}</td><td class="n">${inrShort(r.sales)}</td></tr>`).join('')}</table>`;
}
function bindRowLinks(root = document) { root.querySelectorAll('[data-go]').forEach(r => r.onclick = e => { if (!e.target.closest('a,button,input,select')) location.hash = r.dataset.go; }); }

/* ================================================================= CUSTOMERS */
const CF = { q: '', f: 'all', slp: '', seg: '', sort: 'sales365', dir: -1, limit: 200 };
async function viewCustomers() {
  loading();
  if (S.hq.get('f')) CF.f = S.hq.get('f');
  const all = await loadCustomers(true);
  const dd = S.meta.dormantDays;
  const slps = [...new Map(all.filter(c => c.slp_code != null).map(c => [String(c.slp_code), c.slp_name || 'Code ' + c.slp_code])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const segs = [...new Set(all.map(c => c.segment).filter(Boolean))].sort();
  const FILTERS = [['all', 'All'], ['mine', 'My customers'], ['active', 'Active (90 days)'], ['dormant', `Dormant (${dd}+ days)`], ['over', 'Over credit limit'], ['nokyc', 'No segment / KYC'], ['frozen', 'Frozen in SAP'], ['followup', 'Has open follow-up']];
  const test = {
    all: () => true, mine: c => (S.me.slp_code != null && c.slp_code === S.me.slp_code) || c.owner_email === S.me.key,
    active: c => daysSince(c.last_invoice) != null && daysSince(c.last_invoice) <= 90, dormant: c => daysSince(c.last_invoice) > dd,
    over: c => c.credit_line > 0 && c.balance > c.credit_line, nokyc: c => !c.segment, frozen: c => c.frozen, followup: c => c.open_followups > 0
  };
  $('#main').innerHTML = `<h1 class="pg">Customers</h1>${sapWarn(S.sync)}<p class="pgsub">${all.length.toLocaleString('en-IN')} customers from SAP Business One · SAP data as of ${fdt(S.sync?.at)} (updated every 15 minutes)</p>
    <div class="toolbar"><input type="search" id="cq" placeholder="Search name, code, GSTIN, city, phone" value="${esc(CF.q)}">
      <select id="cf">${opts(FILTERS, CF.f, null)}</select>
      <select id="cslp">${opts(slps, CF.slp, 'All salespersons')}</select>
      <select id="cseg">${opts(segs, CF.seg, 'All segments')}</select>
      <span class="sp"></span><span class="muted small" id="ccount"></span>
<button class="btn sm sec" id="cxl">Export Excel</button></div>
    <div class="tw" id="ctab"></div><div id="cmore" style="margin-top:10px"></div>`;
  const COLS = [['name', 'Customer'], ['phone', 'Phone'], ['email', 'Email'], ['city', 'City'], ['slp_name', 'Salesperson'], ['segment', 'Segment'], ['sales365', 'Sales 365d', 1], ['qty365', 'Qty 365d', 1], ['last_invoice', 'Last invoice'], ['balance', 'Balance', 1], ['fb_avg', 'Feedback', 1]];
  let rows = [];
  const draw = () => {
    rows = all.filter(c => test[CF.f](c) && matchCustomer(c, CF.q) && (!CF.slp || String(c.slp_code) === CF.slp) && (!CF.seg || c.segment === CF.seg));
    rows.sort((a, b) => { const x = a[CF.sort], y = b[CF.sort]; if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * CF.dir; });
    $('#ccount').textContent = `${rows.length.toLocaleString('en-IN')} shown`;
    $('#ctab').innerHTML = `<table><tr>${COLS.map(([k, l, n]) => `<th class="sort ${n ? 'n' : ''}" data-s="${k}">${l}${CF.sort === k ? (CF.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr>
      ${rows.slice(0, CF.limit).map(c => {
        const ds = daysSince(c.last_invoice), over = c.credit_line > 0 && c.balance > c.credit_line;
        return `<tr class="click" data-go="#/c/${encodeURIComponent(c.card_code)}"><td><b>${esc(c.name)}</b> ${c.frozen ? '<span class="chip bad">Frozen</span>' : ''} ${c.open_followups ? `<span class="chip warn">${c.open_followups} follow-up</span>` : ''}<div class="small muted">${esc(c.card_code)}${c.gstin ? ' · ' + esc(c.gstin) : ''}</div></td>
        <td class="small nowrap">${c.phone ? String(c.phone).split(/[,\/;]+/).map(x => x.trim()).filter(Boolean).map(x => { const d = x.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); return d.length === 10 ? `<a href="tel:${d}" onclick="event.stopPropagation()">${esc(x)}</a>` : esc(x); }).join('<br>') : '<span class="muted">—</span>'}</td>
        <td class="small nowrap">${c.email ? String(c.email).split(/[,;\s]+/).filter(Boolean).map(x => `<a href="mailto:${esc(x)}" onclick="event.stopPropagation()">${esc(x)}</a>`).join('<br>') : '<span class="muted">—</span>'}</td>
        <td>${esc(c.city || '')}<div class="small muted">${esc(c.state || '')}</div></td><td>${esc(c.slp_name || '—')}</td><td>${esc(c.segment || '—')}</td>
        <td class="n">${c.sales365 ? inrShort(c.sales365) : '—'}</td><td class="n">${c.qty365 ? mt(c.qty365) : '—'}</td>
        <td class="nowrap">${fdate(c.last_invoice)}${ds != null ? `<div class="small ${ds > dd ? '' : 'muted'}" style="${ds > dd ? 'color:var(--bad)' : ''}">${ds} days ago</div>` : ''}</td>
        <td class="n" style="${over ? 'color:var(--bad);font-weight:600' : ''}">${inrShort(c.balance)}${c.credit_line ? `<div class="small muted">limit ${inrShort(c.credit_line)}</div>` : ''}</td>
        <td class="n">${c.fb_avg != null ? `${c.fb_avg.toFixed(1)}<div class="small muted">${c.fb_count} resp.</div>` : '—'}</td></tr>`;
      }).join('')}</table>${rows.length ? '' : '<div class="empty">No customers match.</div>'}`;
    $('#cmore').innerHTML = rows.length > CF.limit ? `<button class="btn sec sm" id="cm">Show ${Math.min(500, rows.length - CF.limit)} more</button>` : '';
    if ($('#cm')) $('#cm').onclick = () => { CF.limit += 500; draw(); };
    $$('#ctab th.sort').forEach(th => th.onclick = () => { if (CF.sort === th.dataset.s) CF.dir *= -1; else { CF.sort = th.dataset.s; CF.dir = ['name', 'city', 'slp_name', 'segment'].includes(th.dataset.s) ? 1 : -1; } draw(); });
    bindRowLinks($('#ctab'));
  };
  $('#cq').oninput = e => { CF.q = e.target.value; CF.limit = 200; draw(); };
  $('#cf').onchange = e => { CF.f = e.target.value; draw(); };
  $('#cslp').onchange = e => { CF.slp = e.target.value; draw(); };
  $('#cseg').onchange = e => { CF.seg = e.target.value; draw(); };
  $('#cxl').onclick = () => downloadXlsx(`BSC-customers-${today()}.xlsx`, 'Customers', [
    { h: 'SAP Code', k: 'card_code', w: 12 }, { h: 'Customer', k: 'name', w: 38 }, { h: 'GSTIN', k: 'gstin', w: 18 }, { h: 'City', k: 'city', w: 16 }, { h: 'State', k: 'state', w: 14 },
    { h: 'Salesperson', k: 'slp_name', w: 16 }, { h: 'Segment', k: 'segment', w: 20 }, { h: 'Phone', k: 'phone', w: 14 }, { h: 'Email', k: 'email', w: 26 },
    { h: 'Sales 365 days (₹)', k: 'sales365', fmt: 'inr', w: 16 }, { h: 'Qty 365 days (MT)', k: 'qty365', fmt: 'mt', w: 14 }, { h: 'Last invoice', k: 'last_invoice', fmt: 'date', w: 13 },
    { h: 'Balance (₹)', k: 'balance', fmt: 'inr', w: 15 }, { h: 'Credit limit (₹)', k: 'credit_line', fmt: 'inr', w: 15 }, { h: 'Open orders (₹)', k: 'orders_bal', fmt: 'inr', w: 15 },
    { h: 'Feedback avg', k: 'fb_avg', fmt: 'num', w: 11 }, { h: 'Frozen', v: r => r.frozen ? 'Yes' : '', w: 8 }], rows, `Bharat Steel (Chennai) Pvt. Ltd. — Customers (${FILTERS.find(f => f[0] === CF.f)[1]}) — ${fdate(today())}`);
  draw();
}

/* ================================================================= RECEIVABLES (same file as the MIS portal AR page) */
const ARF = { q: '', branch: '', exe: '', overdue: true, bucket: '', sort: 'amt', open: new Set() };
const arBucket = d => d <= 0 ? 0 : d <= 30 ? 1 : d <= 60 ? 2 : d <= 90 ? 3 : 4;
const AR_BUCKETS = ['Not due', '1–30 days', '31–60', '61–90', '90+ days'];
const arDays = d => d <= 0 ? `<span class="muted">${d === 0 ? 'due today' : 'in ' + -d + 'd'}</span>` : `<b style="color:${d > 60 ? 'var(--bad)' : d > 30 ? 'var(--warn)' : 'var(--ink)'}">${d}</b>`;
// Payment reminder by WhatsApp (WATI template) + email from info@bharatsteels.in. pre: codes ticked at start.
// Receivables: one column per channel — Send button plus the last send's result.
function arChCell(g, ch, d) {
  const wa = ch === 'wa', rm = ((wa ? d.remWa : d.remEm) || {})[g.code];
  const extra = (d.contacts && d.contacts[g.code] && d.contacts[g.code][wa ? 'phones' : 'emails'] || []).length;
  const has = wa ? g.inv.some(r => arTen(r.mobile) || arTen(r.phone)) : g.inv.some(r => /@/.test(r.email || ''));
  const btn = canEdit() ? `<button class="btn sm ${has || extra ? '' : 'sec'}" data-arsend="${esc(g.code)}|${ch}" title="${has || extra ? '' : wa ? 'No mobile in SAP — add numbers in the dialog' : 'No email in SAP — add emails in the dialog'}">${wa ? '💬 Send message' : '✉️ Send mail'}</button>` : '';
  const tag = extra ? `<span class="chip" title="Extra ${wa ? 'numbers' : 'emails'} saved">+${extra} saved</span>` : '';
  const last = rm ? `<span style="color:${rm.ok ? 'var(--muted)' : 'var(--bad)'}" data-tip="${esc(`${fdt(rm.sent_at)} by ${rm.sent_by || ''}<br>To: ${rm.sent_to || ''}<br>${rm.message || ''}`)}">${rm.ok ? 'Sent' : '⚠️ Failed'} ${fdate(rm.sent_at)}</span>` : '';
  const below = [last, tag].filter(Boolean).join(' ');
  return btn + (below ? `<div class="small" style="margin-top:3px">${below}</div>` : '');
}
// Confirm prompt before a payment reminder: overdue amount read fresh from SAP, bill by bill, with a warning if SAP's open invoices differ.
function arPromptHtml(pv, what) {
  const many = pv.items.length > 1, tot = pv.items.reduce((a, x) => a + x.amount, 0);
  const warn = pv.items.filter(x => x.differs);
  return `<div class="card" style="margin:10px 0 0;padding:12px 14px;border:2px solid var(--brand,#0A2B66)">
    <b>Confirm — amount checked in SAP just now</b>
    <div class="small muted">SAP receivables read ${fdt(pv.checkedAt)}${pv.sapSyncedAt ? ` · SAP invoices last synced ${fdt(pv.sapSyncedAt)}${pv.sapStale ? ' <span style="color:var(--bad)">(sync late)</span>' : ''}` : ''}</div>
    ${many ? `<div class="tw" style="max-height:220px;margin-top:8px"><table class="small"><tr><th>Company</th><th class="n">Bills</th><th class="n">Amount (SAP)</th></tr>
        ${pv.items.map(x => `<tr><td>${esc(x.company)}${x.differs ? ` <span style="color:var(--bad)">⚠️ SAP open invoices: ${inr(x.sapOverdue)}</span>` : ''}</td><td class="n">${x.bills.length}</td><td class="n" style="${x.amount ? '' : 'color:var(--muted)'}">${x.amount ? inr(x.amount) : 'nothing overdue — skipped'}</td></tr>`).join('')}
        </table></div><div style="margin-top:8px;font-size:15px">Total <b style="color:var(--bad)">${inr(tot)}</b> · ${pv.items.filter(x => x.amount > 0).length} compan${pv.items.filter(x => x.amount > 0).length === 1 ? 'y' : 'ies'}</div>`
      : (x => `<div style="margin-top:8px;font-size:16px">${x.mode === 'due' ? 'Outstanding (nothing overdue yet)' : 'Overdue'} <b style="color:var(--bad)">${inr(x.amount)}</b> · ${x.bills.length} bill(s)${x.notDue ? ` <span class="small muted">(not yet due ${inr(x.notDue)} — not included)</span>` : ''}</div>
        ${x.bills.length ? `<table class="small" style="margin-top:6px"><tr><th>Invoice no.</th><th class="n">Invoice amt</th><th class="n">Paid</th><th class="n">Due amount</th><th>Due date</th><th class="n">${x.mode === 'due' ? 'Due in (days)' : 'Days overdue'}</th></tr>${x.bills.map(i => `<tr><td>${esc(i.bill_no)}</td><td class="n">${i.inv_total ? inr(i.inv_total) : '—'}</td><td class="n">${i.paid != null ? inr(i.paid) : '—'}</td><td class="n"><b>${inr(i.amount)}</b></td><td>${fdate(i.due_date)}</td><td class="n">${x.mode === 'due' ? (i.days === 0 ? 'today' : i.days < 0 ? -i.days : i.days + ' late') : i.days}</td></tr>${i.on_account ? `<tr><td colspan="6" class="small muted" style="padding-top:0">↳ bill ${esc(i.bill_no)} is ${inr(i.bill_amount)} in SAP; ${inr(i.on_account)} of it is covered by a payment received on account (not yet matched to this bill in SAP)</td></tr>` : ''}${i.bill_executive && i.bill_executive.toUpperCase() !== String(i.executive || '').toUpperCase() ? `<tr><td colspan="6" class="small muted" style="padding-top:0">↳ bill ${esc(i.bill_no)} was raised under ${esc(i.bill_executive)} in SAP</td></tr>` : ''}`).join('')}</table>` : '<div class="banner warn" style="margin:6px 0 0">Nothing is overdue in SAP now — no reminder will be sent.</div>'}
        ${x.differs ? `<div class="banner warn" style="margin:8px 0 0">⚠️ SAP open invoices show ${inr(x.sapOverdue)} overdue — a payment may have been booked after the receivables report. Check in SAP before sending.</div>` : ''}`)(pv.items[0])}
    <div class="small" style="margin-top:8px">${what}</div>
    <div class="small muted" style="margin-top:4px">📄 A PDF statement of these bills on our letterhead goes with the message (WhatsApp document and email attachment).</div></div>`;
}
// One company, one channel: tick the SAP / saved numbers (or emails) and add more, comma separated.
const arTen = p => { const d = String(p || '').replace(/\D/g, '').replace(/^(91|0)(?=[6-9]\d{9}$)/, ''); return /^[6-9]\d{9}$/.test(d) ? d : ''; };
const arPhones = list => [...new Set(list.flatMap(x => String(x || '').split(/[,;\/\n]+/)).map(arTen).filter(Boolean))];
const arEmails = list => [...new Set(list.flatMap(x => String(x || '').split(/[,;\s]+/)).map(e => e.trim().toLowerCase()).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))];
function remindOneModal(g, ch, contacts, done) {
  const wa = ch === 'wa', ready = wa ? S.meta.whatsappReady : S.meta.emailReady;
  const sap = wa ? arPhones(g.inv.flatMap(r => [r.mobile, r.phone])) : arEmails(g.inv.map(r => r.email));
  const kept = ((contacts && contacts[wa ? 'phones' : 'emails']) || []).filter(x => !sap.includes(x));
  const due = g.inv.filter(i => i.days > 0);
  modal(`<h2>${wa ? '💬 WhatsApp' : '✉️ Mail'} payment reminder</h2>
    <div class="card" style="margin:0 0 10px;padding:12px 14px"><b>${esc(g.name)}</b> <span class="muted small">${esc(g.code)}</span>
      ${g.over > 0 ? `<div style="margin-top:4px">Overdue <b style="color:var(--bad)">${inr(g.over)}</b> · ${due.length} bill(s) past due${g.amt > g.over ? ` <span class="muted small">(not yet due ${inrShort(g.amt - g.over)} — not included)</span>` : ''}</div>`
        : `<div style="margin-top:4px">Nothing overdue — the reminder lists all open bills: outstanding <b>${inr(g.amt)}</b> · ${g.inv.filter(i => num(i.amount) > 0).length} bill(s), worded as <i>due on …</i></div>`}</div>
    ${ready ? '' : `<div class="banner warn">${wa ? 'WhatsApp (WATI) is not set up yet.' : 'Email (SMTP) is not set up yet.'}</div>`}
    <div class="f"><label>${wa ? 'Send to these numbers' : 'Send to these emails'}</label>
      ${sap.length || kept.length ? [...sap.map(x => [x, 'from SAP']), ...kept.map(x => [x, 'saved earlier'])].map(([x, why]) => `<label style="display:block;font-weight:500;color:var(--ink);margin:3px 0"><input type="checkbox" data-to="${esc(x)}" checked> ${esc(x)} <span class="muted small">${why}</span></label>`).join('')
        : `<div class="small muted">${wa ? 'No mobile number in SAP' : 'No email in SAP'} — add one below.</div>`}</div>
    <div class="f"><label>${wa ? 'Additional numbers' : 'Additional emails'} <span class="muted small">(comma separated, as many as you need)</span></label>
      <textarea id="oX" rows="2" placeholder="${wa ? '9876543210, 9123456780, 9000000000' : 'accounts@company.com, md@company.com'}"></textarea>
      <div class="small muted" id="oN"></div></div>
    <label style="display:block;font-weight:500;color:var(--ink);margin:2px 0 6px"><input type="checkbox" id="oSave" checked> Remember the extra ${wa ? 'numbers' : 'emails'} for this customer (used again next time and by "Send reminders")</label>
    <div class="err" id="oErr"></div><div id="oOut"></div>
    <div class="acts"><button class="btn sec" onclick="closeModal()">Close</button><button class="btn" id="oGo" ${ready && g.amt > 0 ? '' : 'disabled'}>Send ${wa ? 'WhatsApp' : 'mail'}</button></div>`);
  const pick = () => {
    const extra = wa ? arPhones([$('#oX').value]) : arEmails([$('#oX').value]);
    const ticked = $$('[data-to]').filter(c => c.checked).map(c => c.dataset.to);
    const bad = $('#oX').value.split(/[,;\n]+/).map(x => x.trim()).filter(x => x && !(wa ? arTen(x) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)));
    return { extra, ticked, all: [...new Set([...ticked, ...extra])], bad };
  };
  const show = () => { const p = pick(); $('#oN').innerHTML = `${p.all.length} ${wa ? 'number' : 'email'}${p.all.length === 1 ? '' : 's'} will get it${p.bad.length ? ` · <span style="color:var(--bad)">not valid: ${esc(p.bad.join(', '))}</span>` : ''}`; };
  $('#oX').oninput = show; $$('[data-to]').forEach(c => c.onchange = show); show();
  $('#oGo').onclick = async () => {
    const p = pick();
    if (p.bad.length) { $('#oErr').textContent = `Fix these first: ${p.bad.join(', ')}` + (wa ? ' (10-digit Indian mobile)' : ''); return; }
    if (!p.all.length) { $('#oErr').textContent = wa ? 'Tick or add at least one number' : 'Tick or add at least one email'; return; }
    // what to remember: the extras typed now plus the saved ones still ticked
    const keep = [...new Set([...kept.filter(x => p.ticked.includes(x)), ...p.extra.filter(x => !sap.includes(x))])];
    const t = wa ? { phones: p.all, extraPhones: keep } : { emails: p.all, extraEmails: keep };
    t.save = $('#oSave').checked;
    $('#oGo').disabled = true; $('#oGo').textContent = 'Checking SAP…'; $('#oErr').textContent = '';
    let pv;
    try { pv = await api('/api/customers', { action: 'ar_preview', codes: [g.code] }); }
    catch (e) { $('#oErr').textContent = e.message; $('#oGo').disabled = false; $('#oGo').textContent = `Send ${wa ? 'WhatsApp' : 'mail'}`; return; }
    const x = pv.items[0];
    $('#oGo').style.display = 'none';
    $('#oOut').innerHTML = arPromptHtml(pv, `${wa ? '💬 WhatsApp to' : '✉️ Mail to'} <b>${esc(p.all.join(', '))}</b>`)
      + `<div class="acts" style="margin-top:8px"><button class="btn sec" id="oBack">Back</button>${x.amount > 0 ? `<button class="btn" id="oOk">Confirm &amp; send ${inr(x.amount)}</button>` : ''}</div>`;
    $('#oBack').onclick = () => { $('#oOut').innerHTML = ''; $('#oGo').style.display = ''; $('#oGo').disabled = false; $('#oGo').textContent = `Send ${wa ? 'WhatsApp' : 'mail'}`; };
    if (!$('#oOk')) return;
    $('#oOk').onclick = async () => {
      $('#oOk').disabled = true; $('#oOk').textContent = 'Sending…';
      try {
        const r = await api('/api/customers', { action: 'ar_remind', codes: [g.code], whatsapp: wa, email: !wa, targets: { [g.code]: t }, expect: { [g.code]: x.amount } });
        const y = r.results[0] || {}, m = wa ? y.wa : y.email;
        $('#oGo').remove();
        $('#oOut').innerHTML = y.message ? `<div class="banner bad">${esc(y.message)}</div>`
          : `<div class="banner ${m && m.ok ? (wa && m.sent < m.total ? 'warn' : 'ok') : 'bad'}" style="margin:8px 0">${m && m.ok ? (wa ? `${inr(y.amount)} reminder sent to ${m.sent} of ${m.total} number${m.total === 1 ? '' : 's'}` : `${inr(y.amount)} reminder mailed`) : 'Not sent'}</div>
             <div class="small">${esc(m ? m.message : '').split(' · ').map(l => `<div>${/:\s*(WhatsApp )?sent/i.test(l) ? '✓' : wa ? '✗' : ''} ${l}</div>`).join('')}</div>
             ${y.statement ? `<div class="small" style="margin-top:6px">📄 <a href="${esc(y.statement)}" target="_blank" rel="noopener">View the statement PDF that was sent</a></div>` : ''}`;
        done && done();
      } catch (e) { $('#oErr').textContent = e.message; $('#oOk').disabled = false; $('#oOk').textContent = 'Confirm & send'; }
    };
  };
}
function remindModal(groups, pre, done) {
  const sel = new Set(pre);
  const one = pre.length === 1 ? groups.find(g => g.code === pre[0]) : null;
  const waOk = S.meta.whatsappReady, emOk = S.meta.emailReady;
  modal(`<h2>${one ? 'Send payment reminder' : 'Send payment reminders'}</h2>
    <p class="small muted" style="margin-top:-8px">Sends each company a WhatsApp message (to the SAP number and any extra numbers saved for it) and an email from info@bharatsteels.in with the company name, the <b>overdue</b> amount and the bills past their due date. Bills not yet due are left out. Before anything is sent, the overdue amount is checked in SAP and shown for you to confirm.</p>
    ${one ? `<div class="card" style="margin:0 0 10px;padding:12px 14px"><b>${esc(one.name)}</b> <span class="muted small">${esc(one.code)}</span>
        <div style="margin-top:4px">Overdue <b style="color:var(--bad)">${inr(one.over)}</b> · ${one.inv.filter(i => i.days > 0).length} bill(s) past due${one.amt > one.over ? ` <span class="muted small">(not yet due ${inrShort(one.amt - one.over)} — not included)</span>` : ''}</div>
        ${one.over ? '' : '<div class="banner" style="margin:8px 0 0">Nothing is overdue for this company — the reminder will list all its open bills as outstanding, with their due dates.</div>'}
        <div class="small muted" style="margin-top:4px">💬 ${esc(one.mobile || 'no mobile')} · ✉️ ${esc(one.email || 'no email')}</div></div>`
      : `<div class="toolbar" style="margin:0 0 6px"><input type="search" id="rq" placeholder="Search company"><button class="btn sm sec" id="rAll">Select all shown</button><button class="btn sm sec" id="rNone">Clear</button><span class="sp"></span><b id="rCount"></b></div>
        <div class="tw" style="max-height:340px"><table id="rList"></table></div>`}
    <div class="f" style="margin-top:10px"><label>Send by</label>
      <label style="display:inline-block;margin-right:18px;font-weight:500;color:var(--ink)"><input type="checkbox" id="rWA" ${waOk ? 'checked' : 'disabled'}> WhatsApp${waOk ? '' : ' (WATI not set up)'}</label>
      <label style="display:inline-block;font-weight:500;color:var(--ink)"><input type="checkbox" id="rEM" ${emOk ? 'checked' : 'disabled'}> Email${emOk ? '' : ' (SMTP not set up)'}</label></div>
    <div class="err" id="rErr"></div><div id="rOut"></div>
    <div class="acts"><button class="btn sec" onclick="closeModal()">Close</button><button class="btn" id="rGo">Send</button></div>`, one ? '' : 'wide');
  const list = () => {
    if (one) return;
    const q = norm($('#rq').value).trim();
    const shown = groups.filter(g => !q || norm(g.name).includes(q) || norm(g.code).includes(q));
    $('#rList').innerHTML = `<tr><th></th><th>Company</th><th class="n">Overdue</th><th class="n">Outstanding</th><th class="n">Max days</th><th>Mobile / email</th></tr>` + shown.map(g => `<tr>
      <td><input type="checkbox" data-rc="${esc(g.code)}" ${sel.has(g.code) ? 'checked' : ''} ${(g.mobile || g.email || g.extra) && g.amt > 0 ? '' : 'disabled'}></td>
      <td><b>${esc(g.name)}</b><div class="small muted">${esc(g.code)} · ${esc(g.exe || '')}</div></td><td class="n" style="${g.over ? 'color:var(--bad);font-weight:600' : ''}">${g.over ? inrShort(g.over) : '—'}</td><td class="n muted">${inrShort(g.amt)}</td><td class="n">${arDays(g.days)}</td>
      <td class="small">${g.mobile ? '💬 ' + esc(g.mobile) : '<span class="muted">no mobile</span>'}${g.extra ? ` <span class="chip">+${g.extra} saved</span>` : ''}<br>${g.email ? '✉️ ' + esc(g.email) : '<span class="muted">no email</span>'}</td></tr>`).join('');
    $$('[data-rc]').forEach(c => c.onchange = () => { c.checked ? sel.add(c.dataset.rc) : sel.delete(c.dataset.rc); count(); });
    $('#rAll').onclick = () => { shown.forEach(g => { if ((g.mobile || g.email || g.extra) && g.amt > 0) sel.add(g.code); }); list(); };
    count();
  };
  const count = () => { if (!one) { const t = groups.filter(g => sel.has(g.code)).reduce((a, g) => a + (g.over > 0 ? g.over : g.amt), 0); $('#rCount').textContent = `${sel.size} selected · ${inrShort(t)}`; } };
  if (!one) { $('#rq').oninput = list; $('#rNone').onclick = () => { sel.clear(); list(); }; list(); }
  $('#rGo').onclick = async () => {
    const wa = $('#rWA').checked, em = $('#rEM').checked;
    if (!sel.size) { $('#rErr').textContent = 'Select at least one company'; return; }
    if (!wa && !em) { $('#rErr').textContent = 'Tick WhatsApp or Email'; return; }
    $('#rGo').disabled = true; $('#rGo').textContent = 'Checking SAP…'; $('#rErr').textContent = '';
    let pv;
    try { pv = await api('/api/customers', { action: 'ar_preview', codes: [...sel] }); }
    catch (e) { $('#rErr').textContent = e.message; $('#rGo').disabled = false; $('#rGo').textContent = 'Send'; return; }
    const go = pv.items.filter(x => x.amount > 0);
    $('#rGo').style.display = 'none';
    $('#rOut').innerHTML = arPromptHtml(pv, `Sending by ${[wa && '💬 WhatsApp (SAP number + saved extra numbers)', em && '✉️ email'].filter(Boolean).join(' and ')}`)
      + `<div class="acts" style="margin-top:8px"><button class="btn sec" id="rBack">Back</button>${go.length ? `<button class="btn" id="rOk">Confirm &amp; send to ${go.length}</button>` : ''}</div>`;
    $('#rBack').onclick = () => { $('#rOut').innerHTML = ''; $('#rGo').style.display = ''; $('#rGo').disabled = false; $('#rGo').textContent = 'Send'; };
    if (!$('#rOk')) return;
    $('#rOk').onclick = async () => {
      $('#rOk').disabled = true; $('#rOk').textContent = `Sending to ${go.length}…`;
      try {
        const r = await api('/api/customers', { action: 'ar_remind', codes: go.map(x => x.code), whatsapp: wa, email: em, expect: Object.fromEntries(go.map(x => [x.code, x.amount])) });
        const okN = r.results.filter(x => x.ok).length;
        $('#rGo').remove();
        $('#rOut').innerHTML = `<div class="banner ${okN === r.results.length ? 'ok' : okN ? 'warn' : 'bad'}" style="margin:8px 0">Sent to ${okN} of ${r.results.length} compan${r.results.length === 1 ? 'y' : 'ies'}.</div>
          <div class="tw" style="max-height:260px"><table class="small">${r.results.map(x => `<tr><td><b>${esc(x.company || x.code)}</b>${x.amount ? `<div class="muted">${inr(x.amount)}</div>` : ''}</td>
            <td>${x.message ? `<span style="color:var(--bad)">${esc(x.message)}</span>` : [x.wa, x.email].filter(Boolean).map(m => `<div style="color:${m.ok ? 'var(--ok)' : 'var(--bad)'}">${m.ok ? '✓' : '✗'} ${esc(m.message)}</div>`).join('')}${x.statement ? `<a class="small" href="${esc(x.statement)}" target="_blank" rel="noopener">📄 Statement PDF</a>` : ''}</td></tr>`).join('')}</table></div>`;
        done && done();
      } catch (e) { $('#rErr').textContent = e.message; $('#rOk').disabled = false; $('#rOk').textContent = 'Confirm & send'; }
    };
  };
}
// WhatsApp / email check for one kind of message: setup, a test send to your own number / email, and the log of recent sends.
const MSG_KIND = { kyc: 'Ledger form', ar: 'Payment reminder', feedback: 'Feedback form' };
async function msgTestModal(kind) {
  const d = await api('/api/crm', { action: 'msg_log', kind });
  const st = d.setup, F = { failed: false };
  modal(`<h2>${MSG_KIND[kind]} — WhatsApp &amp; email test and log</h2>
    <div class="row" style="gap:12px;margin:0 0 12px">
      <div class="card" style="flex:1;margin:0;padding:12px 14px"><b>WhatsApp</b> ${st.whatsapp ? '<span class="chip ok">Connected</span>' : '<span class="chip bad">Not set up</span>'}
        <div class="small muted" style="margin-top:4px">${st.whatsapp ? `WATI ${esc(st.wati)}<br>` : 'Add WATI_BASE_URL and WATI_TOKEN in Vercel, then redeploy.<br>'}Template <code>${esc(st.template)}</code> with variables ${st.params.map(p => `<code>{{${esc(p)}}}</code>`).join(' ')}</div></div>
      <div class="card" style="flex:1;margin:0;padding:12px 14px"><b>Email</b> ${st.email ? '<span class="chip ok">Connected</span>' : '<span class="chip bad">Not set up</span>'}
        <div class="small muted" style="margin-top:4px">${st.email ? `Sent from ${esc(st.from)}` : 'Add the SMTP_* settings in Vercel, then redeploy.'}</div></div></div>
    ${canEdit() ? `<h3>Send a test</h3><p class="small muted" style="margin-top:-6px">Sends the real ${MSG_KIND[kind].toLowerCase()} message with sample values (company "TEST – ABC Steels Pvt Ltd") to your own number / email — not to any customer.</p>
    <div class="fg"><div class="f"><label>Mobile (WhatsApp)</label><input id="tM" inputmode="tel" value="${esc(S.me.mobile || '')}" placeholder="10-digit mobile"></div>
      <div class="f"><label>Email</label><input id="tE" type="email" value="${esc(S.me.email || '')}" placeholder="you@bharatsteels.in"></div></div>
    <div class="err" id="tErr"></div><div id="tOut"></div>
    <div class="acts" style="margin-top:4px"><button class="btn" id="tGo">🧪 Send test</button></div>` : ''}
    <h3 style="display:flex;align-items:center;gap:10px">Log <span class="small muted" style="font-weight:400">tests and real sends, newest first</span><span class="sp" style="flex:1"></span>
      <label class="small" style="font-weight:500"><input type="checkbox" id="tF"> Failed only</label></h3>
    <div class="tw" style="max-height:320px" id="tLog"></div>
    <div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`, 'wide');
  const drawLog = log => {
    const rows = log.filter(x => !F.failed || !x.ok);
    $('#tLog').innerHTML = rows.length ? `<table class="small" style="width:100%"><tr><th>When</th><th>Company</th><th>Via</th><th>To</th><th>Result</th><th>By</th></tr>${rows.map(x => `<tr>
      <td class="nowrap">${fdt(x.at)}</td><td style="max-width:170px">${x.test ? '<span class="chip info">Test</span>' : esc(x.company || '')}</td><td class="nowrap">${x.via === 'whatsapp' ? '💬' : '✉️'}</td>
      <td style="max-width:150px;word-break:break-word">${esc(x.to || '')}</td><td style="max-width:300px;word-break:break-word;color:${x.ok ? 'var(--ok)' : 'var(--bad)'}">${x.ok ? '✓' : '✗'} ${esc(x.message || '')}</td><td class="muted">${esc(x.by || '')}</td></tr>`).join('')}</table>`
      : '<div class="empty">Nothing sent yet.</div>';
  };
  let log = d.log; drawLog(log);
  $('#tF').onchange = e => { F.failed = e.target.checked; drawLog(log); };
  if ($('#tGo')) $('#tGo').onclick = async () => {
    const phone = $('#tM').value.trim(), email = $('#tE').value.trim();
    if (!phone && !email) { $('#tErr').textContent = 'Enter a mobile number or an email'; return; }
    $('#tGo').disabled = true; $('#tGo').textContent = 'Sending…'; $('#tErr').textContent = '';
    try {
      const r = await api('/api/crm', { action: 'test_send', kind, phone, email });
      $('#tOut').innerHTML = r.results.map(m => `<div class="banner ${m.ok ? 'ok' : 'bad'}" style="margin:6px 0">${m.via === 'whatsapp' ? '💬' : '✉️'} ${m.ok ? '✓' : '✗'} ${esc(m.message)}</div>`).join('')
        + (r.results.some(m => m.via === 'whatsapp' && m.ok) ? '<p class="small muted">WATI accepted the message. If it does not arrive within a minute, check the template status in WATI (it must be Approved) and WATI → Broadcast history for the delivery error.</p>' : '');
      log = (await api('/api/crm', { action: 'msg_log', kind })).log; drawLog(log);
    } catch (e) { $('#tErr').textContent = e.message; }
    $('#tGo').disabled = false; $('#tGo').textContent = '🧪 Send test';
  };
}
async function viewAR() {
  loading();
  const d = await api('/api/customers?ar=1');
  const exes = [...new Set(d.rows.map(r => r.executive).filter(Boolean))].sort();
  const branches = [...new Set(d.rows.map(r => r.branch).filter(Boolean))].sort();
  if (S.me.role === 'sales' && S.me.name && !ARF._init) { const mine = exes.find(e => norm(e).includes(norm(S.me.name).split(' ')[0])); if (mine) ARF.exe = mine; }
  ARF._init = true;
  $('#main').innerHTML = `<h1 class="pg">Receivables</h1>
    <p class="pgsub">Open invoices from SAP — the same data as the MIS portal (the SAP server refreshes it every hour) ·
      ${d.made ? (() => { const h = (Date.now() - new Date(d.made)) / 36e5;
        return `<b>Last updated from SAP: ${fdt(d.made)}</b>${h > 2 ? ` <span class="chip bad">${h >= 24 ? Math.floor(h / 24) + ' day' + (h >= 48 ? 's' : '') : Math.floor(h) + ' hours'} old — the SAP refresh may have stopped; payments since then are not shown</span>` : ''}`; })() : `loaded ${fdt(d.fetched)}`}</p>
    <div class="kpis" id="arK"></div>
    <div class="card"><h2>Ageing <span class="muted small" style="font-weight:400">(click a bucket to filter)</span></h2><div id="arAge"></div></div>
    <div class="toolbar"><input type="search" id="arq" placeholder="Search customer, code or bill no." value="${esc(ARF.q)}">
      <select id="arb">${opts(branches, ARF.branch, 'All branches')}</select>
      <select id="are">${opts(exes, ARF.exe, 'All executives')}</select>
      <label class="small nowrap"><input type="checkbox" id="aro" ${ARF.overdue ? 'checked' : ''}> Overdue only</label>
      <select id="ars">${opts([['amt', 'Sort: outstanding'], ['days', 'Sort: days overdue'], ['name', 'Sort: name']], ARF.sort, null)}</select>
      <span class="sp"></span><span class="muted small" id="arc"></span>${canEdit() ? '<button class="btn sm" id="arRem">📨 Send reminder</button>' : ''}<button class="btn sm sec" id="arTest">🧪 Test &amp; log</button><button class="btn sm sec" id="arx">Export Excel</button></div>
    <div class="tw" id="arT"></div>
    <div class="card" style="margin-top:16px"><h2>By executive</h2><div id="arE"></div></div>`;
  let groups = [], rows = [];
  const draw = () => {
    const q = norm(ARF.q).trim();
    const base = d.rows.filter(r => (!ARF.branch || r.branch === ARF.branch) && (!ARF.exe || r.executive === ARF.exe)
      && (!q || norm(r.name).includes(q) || norm(r.card_code).includes(q) || norm(r.bill_no).includes(q)));
    rows = base.filter(r => (!ARF.overdue || r.days > 0) && (ARF.bucket === '' || arBucket(r.days) === +ARF.bucket));
    const m = new Map();
    rows.forEach(r => { let g = m.get(r.card_code); if (!g) m.set(r.card_code, g = { code: r.card_code, name: r.name, branch: r.branch, exe: r.executive, mobile: r.mobile || r.phone, email: r.email, extra: d.contacts && d.contacts[r.card_code] ? (d.contacts[r.card_code].phones || []).length + (d.contacts[r.card_code].emails || []).length : 0, amt: 0, over: 0, days: -1e9, inv: [] }); g.amt += r.amount; if (r.days > 0) g.over += r.amount; g.days = Math.max(g.days, r.days); g.inv.push(r); });
    groups = [...m.values()];
    groups.sort((a, b) => ARF.sort === 'name' ? a.name.localeCompare(b.name) : ARF.sort === 'days' ? b.days - a.days : b.amt - a.amt);
    groups.forEach(g => g.inv.sort((a, b) => b.days - a.days));
    // KPIs follow branch / executive / search but always show the whole book (not the overdue or bucket filter)
    const sum = f => base.filter(f).reduce((a, r) => a + r.amount, 0), tot = sum(() => true), over = sum(r => r.days > 0), o60 = sum(r => r.days > 60);
    const worst = base.reduce((w, r) => (!w || r.days > w.days ? r : w), null);
    $('#arK').innerHTML = `<div class="kpi"><div class="l">Total outstanding</div><div class="v">${inrShort(tot)}</div><div class="s">${base.length} open invoices · ${new Set(base.map(r => r.card_code)).size} customers</div></div>
      <div class="kpi ${over ? 'alert' : ''}"><div class="l">Overdue</div><div class="v">${inrShort(over)}</div><div class="s">${tot ? Math.round(100 * over / tot) : 0}% of outstanding · ${new Set(base.filter(r => r.days > 0).map(r => r.card_code)).size} customers</div></div>
      <div class="kpi ${o60 ? 'alert' : ''}"><div class="l">Over 60 days</div><div class="v">${inrShort(o60)}</div><div class="s">${new Set(base.filter(r => r.days > 60).map(r => r.card_code)).size} customers</div></div>
      <div class="kpi"><div class="l">Not yet due</div><div class="v">${inrShort(tot - over)}</div><div class="s">${base.filter(r => r.days <= 0).length} invoices</div></div>
      <div class="kpi"><div class="l">Most days overdue</div><div class="v">${worst && worst.days > 0 ? worst.days : '—'}</div><div class="s">${esc(worst && worst.days > 0 ? worst.name : '')}</div></div>`;
    // ageing ignores the bucket / overdue filters so it always shows the full spread
    const ag = [0, 0, 0, 0, 0]; base.forEach(r => { ag[arBucket(r.days)] += r.amount; });
    $('#arAge').innerHTML = stackBar(AR_BUCKETS.map((l, i) => ({ label: l, value: ag[i], color: AGE_COLORS[i] })))
      + `<div class="toolbar" style="margin:10px 0 0">${AR_BUCKETS.map((l, i) => `<button class="btn sm ${ARF.bucket === String(i) ? '' : 'sec'}" data-bk="${i}">${l}</button>`).join('')}${ARF.bucket !== '' ? '<button class="btn sm sec" data-bk="">Clear</button>' : ''}</div>`;
    $$('[data-bk]').forEach(b => b.onclick = () => { ARF.bucket = ARF.bucket === b.dataset.bk ? '' : b.dataset.bk; if (ARF.bucket === '0') { ARF.overdue = false; $('#aro').checked = false; } draw(); });
    $('#arc').textContent = `${groups.length} customers`;
    $('#arT').innerHTML = `<table><tr><th style="width:26px"></th><th>Customer</th><th>Branch</th><th>Executive</th><th class="n">Bills</th><th class="n">Max days</th><th class="n">Overdue</th><th class="n">Outstanding</th><th>WhatsApp</th><th>Mail</th><th></th></tr>
      ${groups.map(g => { const k = d.customers[g.code], open = ARF.open.has(g.code);
        return `<tr class="click" data-tg="${esc(g.code)}"><td>${open ? '▾' : '▸'}</td>
        <td>${k ? `<a href="#/c/${encodeURIComponent(g.code)}"><b>${esc(g.name)}</b></a>` : `<b>${esc(g.name)}</b>`}<div class="small muted">${esc(g.code)}${k && k.open_followups ? ` · <span class="chip warn">${k.open_followups} follow-up</span>` : ''}${k && k.last_activity ? ` · last contact ${fdate(k.last_activity)}` : ''}</div></td>
        <td>${esc(g.branch)}</td><td>${esc(g.exe)}</td><td class="n">${g.inv.length}</td><td class="n">${arDays(g.days)}</td>
        <td class="n" style="${g.over ? 'color:var(--bad);font-weight:600' : ''}">${g.over ? inrShort(g.over) : '—'}</td><td class="n"><b>${inrShort(g.amt)}</b>${k && k.credit_line ? `<div class="small muted">limit ${inrShort(k.credit_line)}</div>` : ''}</td>
        <td class="nowrap">${arChCell(g, 'wa', d)}</td><td class="nowrap">${arChCell(g, 'em', d)}</td>
        <td class="nowrap">${canEdit() && k ? `<button class="btn sm sec" data-arlog="${esc(g.code)}">📞 Log</button>` : ''}</td></tr>
        ${open ? `<tr><td></td><td colspan="10" style="background:#f8fafc"><table class="small"><tr><th>Invoice no.</th><th>Invoice date</th><th class="n">Invoice amount</th><th class="n">Already paid</th><th class="n">Due amount</th><th>Due date</th><th class="n">Days overdue</th></tr>
          ${g.inv.map(i => `<tr><td>${esc(i.bill_no)}</td><td>${fdate(i.bill_date)}</td><td class="n">${i.inv_total ? inr(i.inv_total) : '—'}</td><td class="n">${i.inv_total ? inr(Math.max(0, i.inv_total - i.amount)) : '—'}</td><td class="n"><b>${inr(i.amount)}</b></td><td>${fdate(i.due_date)}</td><td class="n">${arDays(i.days)}</td></tr>`).join('')}</table>
          <div class="small muted" style="margin-top:6px">${[g.mobile && '📱 ' + esc(g.mobile), g.email && '✉️ ' + esc(g.email)].filter(Boolean).join(' · ')}</div></td></tr>` : ''}`; }).join('')}</table>${groups.length ? '' : '<div class="empty">Nothing matches these filters.</div>'}`;
    $$('#arT [data-tg]').forEach(tr => tr.onclick = e => { if (e.target.closest('a,button')) return; const c = tr.dataset.tg; ARF.open.has(c) ? ARF.open.delete(c) : ARF.open.add(c); draw(); });
    $$('[data-arsend]').forEach(b => b.onclick = () => { const [c, ch] = b.dataset.arsend.split('|'); remindOneModal(groups.find(g => g.code === c), ch, d.contacts && d.contacts[c], reload); });
    $$('[data-arlog]').forEach(b => b.onclick = () => activityModal({ card_code: b.dataset.arlog, type: 'call', subject: 'Payment follow-up', follow_up_at: addDays(today(), 3) }, () => { api('/api/customers?ar=1').then(x => { d.customers = x.customers; draw(); }); }));
    // by executive (respects branch + search, shows all ageing)
    const em = new Map(); base.forEach(r => { const e = em.get(r.executive) || { n: new Set(), amt: 0, over: 0, o60: 0 }; e.n.add(r.card_code); e.amt += r.amount; if (r.days > 0) e.over += r.amount; if (r.days > 60) e.o60 += r.amount; em.set(r.executive, e); });
    const ex = [...em.entries()].sort((a, b) => b[1].amt - a[1].amt), mx = Math.max(1, ...ex.map(e => e[1].amt));
    $('#arE').innerHTML = `<table><tr><th>Executive</th><th class="n">Customers</th><th class="n">Outstanding</th><th class="n">Overdue</th><th class="n">Over 60 days</th></tr>${ex.map(([n, e]) => `<tr class="click" data-ex="${esc(n)}"><td>${esc(n)}<div class="ibar" style="width:${100 * e.amt / mx}%"></div></td><td class="n">${e.n.size}</td><td class="n">${inrShort(e.amt)}</td><td class="n">${inrShort(e.over)}</td><td class="n" style="${e.o60 ? 'color:var(--bad)' : ''}">${inrShort(e.o60)}</td></tr>`).join('')}</table>`;
    $$('[data-ex]').forEach(tr => tr.onclick = () => { ARF.exe = tr.dataset.ex; $('#are').value = ARF.exe; draw(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
  };
  $('#arq').oninput = e => { ARF.q = e.target.value; draw(); };
  $('#arb').onchange = e => { ARF.branch = e.target.value; draw(); };
  $('#are').onchange = e => { ARF.exe = e.target.value; draw(); };
  $('#aro').onchange = e => { ARF.overdue = e.target.checked; draw(); };
  $('#ars').onchange = e => { ARF.sort = e.target.value; draw(); };
  const reload = async () => { const x = await api('/api/customers?ar=1'); d.customers = x.customers; d.remWa = x.remWa; d.remEm = x.remEm; d.contacts = x.contacts; draw(); };
  $('#arTest').onclick = () => msgTestModal('ar');
  if ($('#arRem')) $('#arRem').onclick = () => remindModal(groups, [], reload);
  $('#arx').onclick = () => {
    const out = groups.flatMap(g => g.inv);
    downloadXlsx(`BSC-receivables-${today()}.xlsx`, 'Receivables', [
      { h: 'Branch', k: 'branch', w: 10 }, { h: 'SAP Code', k: 'card_code', w: 12 }, { h: 'Customer', k: 'name', w: 38 }, { h: 'Invoice No.', k: 'bill_no', w: 13 },
      { h: 'Invoice date', k: 'bill_date', fmt: 'date', w: 13 }, { h: 'Invoice amount (₹)', v: r => r.inv_total || '', fmt: 'inr', w: 16 }, { h: 'Already paid (₹)', v: r => r.inv_total ? Math.max(0, r.inv_total - r.amount) : '', fmt: 'inr', w: 15 },
      { h: 'Due amount (₹)', k: 'amount', fmt: 'inr', total: true, w: 16 }, { h: 'Due date', k: 'due_date', fmt: 'date', w: 13 }, { h: 'Days overdue', k: 'days', fmt: 'days', w: 11 },
      { h: 'Ageing', v: r => AR_BUCKETS[arBucket(r.days)], w: 11 }, { h: 'Executive', k: 'executive', w: 20 },
      { h: 'Mobile', k: 'mobile', w: 14 }, { h: 'Email', k: 'email', w: 26 }], out,
      `Bharat Steel (Chennai) Pvt. Ltd. — Receivables${ARF.overdue ? ' (overdue only)' : ''}${ARF.exe ? ' — ' + ARF.exe : ''}${ARF.branch ? ' — ' + ARF.branch : ''} — ${fdate(today())}`);
  };
  draw();
}

/* ================================================================= MAIL (info@bharatsteels.in read by Claude) */
const CAT_L = { customer_enquiry: 'Enquiry', customer_order: 'Order / PO', customer_payment_or_accounts: 'Payment / accounts', customer_complaint_or_quality: 'Complaint / quality',
  customer_documents_or_kyc: 'Documents / KYC', customer_other: 'Customer – other', vendor_or_supplier: 'Vendor / supplier', transporter_or_logistics: 'Transporter', bank_or_finance: 'Bank / finance',
  government_or_tax: 'Government / tax', job_application: 'Job application', marketing_or_spam: 'Marketing / spam', spam: 'Spam', other: 'Other' };
const catChip = c => `<span class="chip ${/complaint/.test(c || '') ? 'bad' : /order/.test(c || '') ? 'ok' : /enquiry/.test(c || '') ? 'info' : ''}">${esc(CAT_L[c] || c || '—')}</span>`;
const sapChip = p => p.sap_status === 'existing' ? `<span class="chip ok">In SAP</span>` : p.sap_status === 'possible' ? '<span class="chip warn">Check match</span>'
  : p.sap_status === 'ignored' ? '<span class="chip">Not a customer</span>' : '<span class="chip info">New customer</span>';
// products from a mail: normally a list, but one product can come as a single object or text
const asList = v => Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : typeof v === 'string' && v.trim() ? [{ item: v }] : [];
const prodText = list => asList(list).slice(0, 4).map(x => [x.item, x.grade, x.size, x.qty && (x.qty + ' ' + (x.unit || ''))].filter(Boolean).join(' ')).join(' · ');
function mailList(mails) {
  if (!mails.length) return '<div class="empty">No mails from this customer to info@bharatsteels.in yet.</div>';
  return `<table><tr><th>Received</th><th>From</th><th>Type</th><th>What it says</th><th>Attachments</th></tr>${mails.map(m => `<tr>
    <td class="nowrap">${fdt(m.received_at)}</td><td>${esc(m.from_name || '')}<div class="small muted">${esc(m.from_email || '')}</div></td><td>${catChip(m.category)}</td>
    <td><b>${esc(m.subject || '(no subject)')}</b><div class="small">${esc(m.summary || '')}</div>${prodText(m.products) ? `<div class="small muted">${esc(prodText(m.products))}</div>` : ''}${m.action_needed ? `<div class="small" style="color:var(--warn)">➜ ${esc(m.action_needed)}</div>` : ''}</td>
    <td class="small">${(m.attachments || []).map(a => `${a.read ? '📄' : '📎'} ${esc(a.name)}`).join('<br>') || '—'}</td></tr>`).join('')}</table>`;
}
// Mail enquiry → quotation (lines matched to the SAP item master) or a regret mail
async function quoteFromMail(id, again, mailId) {
  modal(`<h2>Reading the mail…</h2><p class="muted">Claude is reading the customer's latest mail, its PDF / photo attachments and any photos pasted in the mail, and matching each item to the SAP item master. This can take up to a minute.</p><div class="empty">⏳</div>`);
  try {
    const r = await api('/api/crm', { action: 'mail_quote_draft', id, again: !!again, mail_id: mailId || null });
    if (r.existing) {
      closeModal();
      if (confirm(`${r.existing.ref} (${QT_L[r.existing.status] || r.existing.status}) was already made for this request.\n\nOK = open ${r.existing.ref}\nCancel = make a new quotation`)) return openQuote(r.existing.id);
      return quoteFromMail(id, true, mailId);
    }
    const fs = r.draft._files || [];
    quoteEditor(r.draft);
    if (fs.length) toast('Read: ' + fs.map(f => f.error && !f.name ? f.error : `${f.inline ? 'photo in mail' : f.name} — ${f.error ? f.error : f.lines + ' item(s)'}`).join(' · '), 8000);
  } catch (e) { closeModal(); toast(e.message, 5000); }
}
const REGRET_WHY = { 'MOQ not met': 'the quantity is below our minimum order quantity', 'Product not available': 'this material is currently not available with us',
  'Grade / size not available': 'the required grade / size is currently not available with us', 'Requirement for Secondary make': 'we deal only in primary make material and do not supply secondary make', 'Price not matching': 'we are unable to match the expected price',
  'Delivery timeline not possible': 'we will not be able to meet the required delivery schedule', 'Credit / payment terms': 'we are unable to accept the requested credit / payment terms' };
// mark a mail as spam: optionally block the sender (address or, for a company domain, the whole domain)
function spamModal(id, m = {}, done) {
  const em = String(m.from_email || ''), dom = em.split('@')[1] || '', pub = /^(gmail|googlemail|yahoo|ymail|rediffmail|hotmail|outlook|live|msn|icloud|aol|zoho|proton(mail)?|gmx|mail)\./i.test(dom);
  modal(`<h2>Mark as spam</h2><p><b>${esc(m.subject || '(no subject)')}</b><br><span class="small muted">${esc(m.from_name || '')} &lt;${esc(em)}&gt;</span></p>
    <div class="f"><label>Future mails</label>
      <label style="display:block;font-weight:500;margin:4px 0"><input type="radio" name="spb" value="email" checked> Block this sender (${esc(em)})</label>
      ${dom && !pub ? `<label style="display:block;font-weight:500;margin:4px 0"><input type="radio" name="spb" value="domain"> Block the whole domain (@${esc(dom)})</label>` : ''}
      <label style="display:block;font-weight:500;margin:4px 0"><input type="radio" name="spb" value=""> Only this mail</label></div>
    <p class="small muted">An enquiry or lead the CRM created by itself from this mail, that nobody has worked on yet, is closed as “Spam”.</p>
    <div class="err" id="spErr"></div><div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn danger" id="spGo">🚫 Mark as spam</button></div>`);
  $('#spGo').onclick = async () => {
    try { const r = await api('/api/crm', { action: 'mail_spam', id, spam: true, block: (document.querySelector('[name="spb"]:checked') || {}).value || '' });
      closeModal(); toast(`Moved to Spam${r.blocked ? ' · ' + r.blocked + ' blocked' : ''}${r.undone && r.undone.length ? ' · ' + r.undone.join(', ') : ''}`, 5000); done && done(); }
    catch (e) { $('#spErr').textContent = e.message; }
  };
}
async function regretModal(id, done, mailId) {
  const { party: p, mails: all } = await api('/api/crm', { action: 'mail_party', id });
  // the mail picked in the list first: the regret answers that request (reply in its thread, its items in the message)
  const pick = mailId && all.find(m => String(m.id) === String(mailId)), mails = pick ? [pick, ...all.filter(m => m !== pick)] : all;
  if (pick && asList(pick.products).length) p.products = pick.products;
  const rs = S.meta.rejectReasons || ['Product not available', 'Grade / size not available', 'Other'];
  const req = prodText(p.products);
  const subj = mails[0] && mails[0].subject ? (/^re:/i.test(mails[0].subject) ? mails[0].subject : 'Re: ' + mails[0].subject) : 'Your enquiry – Bharat Steel (Chennai) Pvt. Ltd.';
  const msg = why => `Dear ${p.contact || 'Sir / Madam'},

Thank you for your enquiry${req ? ` for ${req.length > 160 ? req.slice(0, 157) + '…' : req}` : ''}.

We regret to inform you that we are unable to offer for this requirement at present, as ${why || '[reason]'}.

We value your interest in Bharat Steel (Chennai) Pvt. Ltd. and look forward to serving you for your future requirements.

Regards,
${[S.me.name, S.me.designation].filter(Boolean).join('\n')}
Bharat Steel (Chennai) Pvt. Ltd.${S.me.mobile ? '\nMobile: ' + S.me.mobile.replace(/^(\d{5})(\d{5})$/, '$1 $2') : ''}${S.me.landline ? '\nLandline: ' + S.me.landline : ''}`;
  modal(`<h2>🙏 Regret — ${esc(p.company || p.contact || p.email)}</h2>
    ${p.regret ? `<div class="banner warn">A regret was already recorded on ${fdt(p.regret.at)} by ${esc(p.regret.by_name || p.regret.by || '')} (${esc(p.regret.reason)}).</div>` : ''}
    ${req ? `<p class="small muted" style="margin-top:-6px">Requirement: ${esc(req)}</p>` : ''}
    <div class="fg"><div class="f"><label>Reason *</label><select id="gR"><option value="">—</option>${rs.map(r => `<option>${esc(r)}</option>`).join('')}</select></div>
      <div class="f"><label>Note <span class="muted small">(optional)</span></label><input id="gN" maxlength="300"></div>
      <div class="f" id="gOw" style="display:none;grid-column:1/-1"><label style="color:#B42318">Exact regret details * <span class="muted small">(what exactly — shown to the team and used in the mail)</span></label><textarea id="gO" rows="2" maxlength="300" placeholder="e.g. Customer wants SS 304 pipes 2 inch — we do not deal in stainless steel"></textarea></div></div>
    <label style="display:block;font-weight:500;color:var(--ink);margin:4px 0 8px"><input type="checkbox" id="gM" ${S.meta.emailReady ? 'checked' : 'disabled'}> Send the regret mail from info@bharatsteels.in${S.meta.emailReady ? '' : ' <span class="muted small">(email not set up — will only be recorded)</span>'}</label>
    <div id="gMail"><div class="fg"><div class="f"><label>To</label><input id="gTo" value="${esc((p.emails && p.emails.length ? p.emails : [p.email]).filter(Boolean).join(', '))}"></div>
      <div class="f"><label>Cc <span class="muted small">(optional)</span></label><input id="gCc" placeholder="${esc(S.me.email || '')}"></div></div>
      <div class="f"><label>Subject</label><input id="gS" value="${esc(subj)}"></div>
      ${mails[0] ? `<p class="small muted" style="margin:-4px 0 8px">↩ Goes as a reply in the customer's mail thread (${esc(fdt(mails[0].received_at))}), with their mail quoted below.</p>` : ''}
      <div class="f"><label>Message</label><textarea id="gT" rows="13">${esc(msg(''))}</textarea></div></div>
    <p class="small muted">The enquiry is recorded as <b>Rejected</b> with this reason in Enquiries.</p>
    <div class="err" id="gErr"></div>
    <div class="acts">${p.mobile ? `<a class="btn sec" id="gWa" target="_blank" rel="noopener" href="#">💬 Also on WhatsApp</a>` : ''}<span class="sp"></span><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="gGo">Send regret</button></div>`, 'wide');
  let edited = false;
  $('#gT').oninput = () => { edited = true; };
  const wa = () => { if ($('#gWa')) $('#gWa').href = waLink(p.mobile, $('#gT').value); };
  const othW = () => { $('#gOw').style.display = $('#gR').value === 'Other' ? '' : 'none'; };
  $('#gO').oninput = () => { if (!edited && $('#gR').value === 'Other') $('#gT').value = msg($('#gO').value.trim()); wa(); };
  $('#gR').addEventListener('change', () => { othW(); if ($('#gR').value === 'Other') $('#gO').focus(); });
  $('#gR').onchange = () => { const r = $('#gR').value; if (!edited || confirm('Replace the message with the wording for this reason?')) { $('#gT').value = msg(REGRET_WHY[r] || (r === 'Other' ? $('#gO').value : $('#gN').value || '').trim()); edited = false; } wa(); };
  $('#gN').oninput = () => { if (!edited && !REGRET_WHY[$('#gR').value]) $('#gT').value = msg($('#gN').value.trim()); wa(); };
  $('#gM').onchange = () => { $('#gMail').style.display = $('#gM').checked ? '' : 'none'; $('#gGo').textContent = $('#gM').checked ? 'Send regret' : 'Record regret'; };
  if (!S.meta.emailReady) $('#gM').onchange();
  wa();
  $('#gGo').onclick = async () => {
    const r = $('#gR').value, t = $('#gT').value;
    if (!r) return $('#gErr').textContent = 'Pick the reason';
    if (r === 'Other' && !$('#gO').value.trim()) { $('#gO').focus(); return $('#gErr').textContent = 'Type the exact regret details'; }
    if ($('#gM').checked && /\[reason\]/.test(t)) return $('#gErr').textContent = 'Write the reason in the message (replace [reason])';
    $('#gGo').disabled = true; $('#gGo').textContent = 'Sending…'; $('#gErr').textContent = '';
    try {
      const x = await api('/api/crm', { action: 'mail_regret', id, reason: r, note: r === 'Other' ? [$('#gO').value.trim(), $('#gN').value.trim()].filter(Boolean).join(' – ') : $('#gN').value, send_email: $('#gM').checked, to: $('#gTo').value, cc: $('#gCc').value, subject: $('#gS').value, message: t, reply_to: mails[0] ? mails[0].id : null });
      toast(x.message); closeModal(); done && done();
    } catch (e) { $('#gErr').textContent = e.message; $('#gGo').disabled = false; $('#gGo').textContent = $('#gM').checked ? 'Send regret' : 'Record regret'; }
  };
}
// Item list alone as a .txt file (no rates) — to get rates before the quotation is made. items: [{ name, grade, size, ftext, form, code, nos, qty, unit }]
function itemListTxt({ ref, cust, items }) {
  const ls = (items || []).filter(x => String(x.name || '').trim());
  if (!ls.length) return toast('No items to put in the list yet');
  const head = [`Item list${ref ? ' – ' + ref : ''}`, cust && `Customer: ${cust}`, `Date: ${new Date().toLocaleDateString('en-GB')}`, ''].filter(x => x !== '' || true).filter(x => x !== false && x != null);
  const body = ls.map((x, i) => [`${i + 1}. ${[x.name, x.grade, x.size].map(v => String(v || '').trim()).filter(Boolean).join(' · ')}`, x.code && `   SAP code: ${x.code}`,
    x.ftext && `   Free text: ${x.ftext}`, x.form && `   Form: ${x.form}`, Number(x.nos) && `   Nos: ${x.nos}`,
    Number(x.qty) ? `   Qty: ${+Number(x.qty).toFixed(3)} ${x.unit || ''}`.trimEnd() : (x.qty && isNaN(Number(x.qty)) ? `   Qty: ${x.qty} ${x.unit || ''}`.trimEnd() : ''), '   Rate: ________'].filter(Boolean).join('\n')).join('\n\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([[...head, body, ''].join('\n').replace(/\n/g, '\r\n')], { type: 'text/plain;charset=utf-8' }));
  a.download = `${String(ref || cust || 'items').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'items'} - item list.txt`;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const mailActs = p => `${p.quote_id ? `<div class="small"><a href="#" data-oq="${p.quote_id}">📄 ${esc(p.quote_ref || 'Quotation')}</a> <span class="muted">${esc(QT_L[p.quote_status] || '')}</span></div>` : ''}
  ${p.regret ? `<div class="small" style="color:var(--bad)" title="${esc(`${p.regret.reason}${p.regret.note ? ' – ' + p.regret.note : ''} · ${p.regret.by_name || p.regret.by || ''}`)}">🙏 Regret sent ${fdate(p.regret.at)}</div>` : ''}
  ${canEdit() && p.sap_status !== 'ignored' ? `<div style="margin-top:4px"><button class="btn sm" data-mq="${p.id}"${p.mail ? ` data-mm="${esc(p.mail)}"` : ''}>📄 Quotation</button><button class="btn sm sec" data-mtx="${p.id}"${p.mail ? ` data-mm="${esc(p.mail)}"` : ''} title="Download the item list (no rates) as .txt — to get rates before the quotation">⤓ Items</button><button class="btn sm sec" data-mr="${p.id}"${p.mail ? ` data-mm="${esc(p.mail)}"` : ''}>🙏 Regret</button></div>` : ''}`;
// item list (.txt) from the customer's mail: the products of this mail row if it has them, else everything asked by that customer
const bindMailTxt = () => $$('#mBody [data-mtx]').forEach(b => b.onclick = async e => { e.stopPropagation(); const pid = +b.dataset.mtx;
      const m = (b.dataset.mm && (MF.rows || []).find(x => String(x.id) === b.dataset.mm && asList(x.products).length)) || (MF.rows || []).find(x => x.party_id === pid && asList(x.products).length);
      const p = m ? null : (await api('/api/crm', { action: 'mail_party', id: pid })).party || {};
      const src = m || p;
      itemListTxt({ ref: src.enquiry_ref, cust: src.sap_name || src.company || src.from_name, items: asList(src.products).map(x => ({ name: x.item, grade: x.grade, size: x.size, qty: x.qty, unit: x.unit })) }); });
const MF = { tab: 'enq', q: '', logF: 'customer' };
// Which mailbox a mail came into: info@ (blank on older mails) or VB's vb@
const boxKey = b => { const x = String(b || '').toLowerCase(); return !x || x.startsWith('info@') ? 'info' : x.split('@')[0]; };
const boxChip = b => { const k = boxKey(b); return `<span class="chip ${k === 'info' ? '' : 'warn'}" title="${esc(b || 'info@bharatsteels.in')}">${esc(k === 'info' ? 'info@' : k + '@')}</span>`; };
const boxesChips = bs => [...new Set((bs || ['']).map(boxKey))].sort().map(k => boxChip(k === 'info' ? '' : k + '@')).join(' ');
async function viewMail() {
  loading();
  const d = await api('/api/crm', { action: 'mail_overview' });
  const st = d.status, k = d.k, P = d.parties;
  const cnt = s => P.filter(p => p.sap_status === s).length;
  const last = st.last;
  const conn = !st.graph || !st.ai ? `<div class="banner warn">Not connected yet: ${!st.graph ? 'add the mailbox app keys <b>MS_TENANT_ID</b>, <b>MS_CLIENT_ID</b>, <b>MS_CLIENT_SECRET</b>' : ''}${!st.graph && !st.ai ? ' and ' : ''}${!st.ai ? '<b>ANTHROPIC_API_KEY</b>' : ''} in Vercel → Settings → Environment Variables, then redeploy (README step 8).</div>` : '';
  $('#main').innerHTML = `<h1 class="pg">Mail</h1>
    <p class="pgsub">Mail to ${esc(st.mailbox)} is read by Claude every 15 minutes. Customer mails become a data sheet per company and are checked against SAP.
      ${last ? `<br>Last check ${fdt(last.at)}: ${last.ok ? `${last.read} read by Claude, ${last.skipped} filtered out, ${last.customers} from customers${last.more ? ' — more to go' : ''}` : `<span style="color:var(--bad)">failed — ${esc(last.error || '')}</span>`}` : ''}
      ${st.cursor ? ` · read up to ${fdt(st.cursor)}` : ''}
      ${(st.extra || []).map(b => `<br>Mailbox <b>${esc(b.email)}</b> (${esc(b.name || 'VB')}) is read too — his customers' enquiries go to Aarthi, tagged via ${esc(String(b.code || 'VB').toUpperCase().replace(/^BSC-/, ''))}: ${!b.last ? 'not read yet' : b.last.ok ? `last check ${b.last.listed} mail${b.last.listed === 1 ? '' : 's'}, ${b.last.enquiries} enquir${b.last.enquiries === 1 ? 'y' : 'ies'}` : `<span style="color:var(--bad)">${esc(b.last.error)}</span>`}`).join('')}</p>${conn}
    <div class="kpis">
      <a class="kpi" href="#/mail" data-mt="enq"><div class="l">Enquiry mails today</div><div class="v">${d.enq.today}</div><div class="s">${d.enq.n30} in the last 30 days</div></a>
      <a class="kpi" href="#/mail" data-mt="enq"><div class="l">From new customers</div><div class="v">${d.enq.new30}</div><div class="s">enquiries in 30 days, not in SAP</div></a>
      <a class="kpi" href="#/mail" data-mt="po"><div class="l">PO received</div><div class="v">${d.enq.po30}</div><div class="s">in the last 30 days</div></a>
      <div class="kpi ${k.errors ? 'alert' : ''}"><div class="l">Mails checked</div><div class="v">${k.mails.toLocaleString('en-IN')}</div><div class="s">${k.errors ? `<span style="color:var(--bad)">${k.errors} errors</span>` : 'no errors'}</div></div>
    </div>
    <div class="toolbar"><div class="seg">${[['enq', `Enquiries (${d.enq.n})`], ['po', `PO Received (${d.po || 0})`], ['spam', `🚫 Spam (${d.spam || 0})`]].map(([t, l]) => `<button data-mt="${t}" class="${MF.tab === t ? 'on' : ''}">${l}</button>`).join('')}</div>
      <input type="search" id="mq" placeholder="Search company, person, email, subject" value="${esc(MF.q)}"><span class="sp"></span>
      ${isAdmin() ? `<a href="#" class="small" id="mLog" style="margin-right:8px">${MF.tab === 'log' ? '← Back' : 'Mail log'}</a>` : ''}
      ${isAdmin() && st.graph && st.ai ? `<button class="btn sm sec" id="mSync" ${st.running ? 'disabled' : ''}>${st.running ? 'Checking mail…' : 'Check mail now'}</button>` : ''}<button class="btn sm sec" id="mX">Export Excel</button></div>
    <div id="mBody"></div>`;
  $$('[data-mt]').forEach(b => b.onclick = e => { e.preventDefault(); MF.tab = b.dataset.mt; viewMail(); });
  $('#mq').oninput = e => { MF.q = e.target.value; clearTimeout(MF._t); MF._t = setTimeout(draw, 300); };
  if ($('#mLog')) $('#mLog').onclick = e => { e.preventDefault(); MF.tab = MF.tab === 'log' ? 'enq' : 'log'; viewMail(); };
  if ($('#mSync')) $('#mSync').onclick = async () => {
    const b = $('#mSync'); b.disabled = true; b.textContent = 'Checking mail… (up to 1½ min)';
    try { const r = await api('/api/crm', { action: 'mail_sync' }); toast(r.ok ? `${r.read} read, ${r.customers} from customers${r.more ? ' — more next run' : ''}` : r.error); } catch (e) { toast(e.message); }
    viewMail();
  };
  const rowsNow = () => { const q = norm(MF.q).trim(); return P.filter(p => p.sap_status === MF.tab && (!q || [p.company, p.contact, p.email, p.mobile, p.phone, p.gstin, p.city, p.card_code, p.sap_name, p.last_summary, prodText(p.products)].some(v => norm(v).includes(q)))); };
  $('#mX').onclick = () => {
    if (MF.tab === 'enq' || MF.tab === 'po') return downloadXlsx(`BSC-mail-${MF.tab === 'po' ? 'PO-received' : 'enquiries'}-${today()}.xlsx`, MF.tab === 'po' ? 'PO received' : 'Enquiries', [
      { h: 'Received', k: 'received_at', fmt: 'date', w: 12 }, { h: 'Mailbox', v: r => boxKey(r.mailbox) + '@', w: 9 }, { h: 'Customer', v: r => r.sap_name || r.company || r.from_name, w: 32 }, { h: 'SAP', v: r => r.card_code ? 'Existing ' + r.card_code : r.sap_status === 'possible' ? 'Check match' : 'New', w: 14 },
      { h: 'Contact', k: 'contact', w: 18 }, { h: 'Email', k: 'from_email', w: 28 }, { h: 'Mobile', v: r => r.mobile || r.phone || '', w: 13 }, { h: 'Subject', k: 'subject', w: 40 },
      { h: 'Requirement', v: r => prodText(r.products), w: 45 }, { h: 'Summary', k: 'summary', w: 45 }, { h: 'Enquiry', k: 'enquiry_ref', w: 13 }, { h: 'Quotation', k: 'quote_ref', w: 14 }],
      MF.rows || [], `Bharat Steel (Chennai) Pvt. Ltd. — ${MF.tab === 'po' ? 'purchase orders' : 'enquiries'} received at ${st.mailbox} — ${fdate(today())}`);
    const rows = MF.tab === 'log' ? P : rowsNow();
    downloadXlsx(`BSC-mail-customers-${today()}.xlsx`, 'Customer data sheet', [
      { h: 'SAP status', v: r => ({ existing: 'In SAP', possible: 'Check match', new: 'New customer', ignored: 'Not a customer' })[r.sap_status], w: 13 }, { h: 'SAP code', k: 'card_code', w: 11 },
      { h: 'Company', k: 'company', w: 34 }, { h: 'Mailbox', v: r => [...new Set((r.boxes || ['']).map(boxKey))].sort().map(k => k + '@').join(', '), w: 11 }, { h: 'Contact', k: 'contact', w: 20 }, { h: 'Designation', k: 'designation', w: 16 }, { h: 'Mobile', k: 'mobile', w: 13 }, { h: 'Phone', k: 'phone', w: 13 },
      { h: 'Email', k: 'email', w: 28 }, { h: 'GSTIN', k: 'gstin', w: 17 }, { h: 'City', k: 'city', w: 14 }, { h: 'State', k: 'state', w: 12 }, { h: 'Business', k: 'segment', w: 16 },
      { h: 'Requirement', v: r => prodText(r.products), w: 40 }, { h: 'Latest mail', k: 'last_summary', w: 50 }, { h: 'Via', k: 'via_portal', w: 10 }, { h: 'Mails', k: 'mails', w: 7 },
      { h: 'First mail', k: 'first_at', fmt: 'date', w: 12 }, { h: 'Last mail', k: 'last_at', fmt: 'date', w: 12 }, { h: 'Lead', v: r => r.lead_id ? STAGE_L[r.lead_stage] || 'Lead' : '', w: 10 }],
      rows, `Bharat Steel (Chennai) Pvt. Ltd. — customers from ${st.mailbox} — ${fdate(today())}`);
  };
  const draw = async () => {
    if (MF.tab === 'log') return drawLog();
    if (MF.tab === 'po') return drawPo();
    if (MF.tab === 'spam') return drawSpam();
    if (MF.tab === 'enq') return drawEnq();
    const rows = rowsNow();
    $('#mBody').innerHTML = rows.length ? `<div class="tw flat"><table><colgroup><col style="width:16%"><col style="width:17%"><col style="width:8%"><col style="width:7%"><col><col style="width:9%"><col style="width:11%"><col style="width:140px"></colgroup>
      <tr><th>Company / contact</th><th>Phone / email</th><th>City</th><th>Mailbox</th><th>Wants</th><th>Last mail</th><th>SAP</th><th>Action</th></tr>
      ${rows.slice(0, 500).map(p => `<tr class="click" data-party="${p.id}"><td><b>${esc(p.company || p.contact || p.email)}</b>${p.via_portal ? ` <span class="chip">${esc(p.via_portal)}</span>` : ''}
        <div class="small muted">${esc([p.contact, p.designation].filter(Boolean).join(', '))}${p.gstin ? ' · ' + esc(p.gstin) : ''}</div></td>
        <td class="small">${esc(p.mobile || p.phone || '')}<div class="muted">${esc(p.email || '')}</div></td><td>${esc(p.city || '')}<div class="small muted">${esc(p.state || '')}</div></td><td>${boxesChips(p.boxes)}</td>
        <td class="small" style="max-width:320px">${catChip(p.last_category)} ${esc(p.last_summary || '')}${prodText(p.products) ? `<div class="muted">${esc(prodText(p.products))}</div>` : ''}</td>
        <td>${fdate(p.last_at)}<div class="small muted">${p.mails} mail${p.mails === 1 ? '' : 's'}</div></td>
        <td>${sapChip(p)}${p.card_code ? `<div class="small"><a href="#/c/${encodeURIComponent(p.card_code)}">${esc(p.card_code)}</a> · ${esc(p.match_basis || '')}</div>` : p.suggest_code ? `<div class="small muted">${esc(p.suggest_name || p.suggest_code)}?<br>${esc(p.match_basis || '')}</div>` : ''}
          ${p.lead_id ? `<div class="small"><a href="#/leads?id=${p.lead_id}">Lead · ${esc(STAGE_L[p.lead_stage] || '')}</a></div>` : ''}</td>
        <td class="acts-col">${mailActs(p)}</td></tr>`).join('')}</table></div>`
      : `<div class="card empty">${P.length ? 'Nothing here.' : 'No customer mails yet. They appear here after the first mail check.'}</div>`;
    $$('[data-party]').forEach(r => r.onclick = e => { if (!e.target.closest('a,button')) partyModal(+r.dataset.party, viewMail); });
    $$('#mBody [data-mq]').forEach(b => b.onclick = () => quoteFromMail(+b.dataset.mq, false, b.dataset.mm));
    bindMailTxt();
    $$('#mBody [data-mr]').forEach(b => b.onclick = () => regretModal(+b.dataset.mr, viewMail, b.dataset.mm));
    $$('#mBody [data-oq]').forEach(a => a.onclick = e => { e.preventDefault(); openQuote(+a.dataset.oq); });
  };
  // Enquiries: every enquiry mail, new or existing customer, newest first
  const drawEnq = async () => {
    $('#mBody').innerHTML = '<div class="card empty">Loading enquiries…</div>';
    const r = await api('/api/crm', { action: 'mail_enq', q: MF.q }); MF.rows = r.rows;
    const att = m => (m.attachments || []).map(a => typeof a === 'string' ? a : a.name).filter(Boolean);
    const sapOf = m => m.card_code ? `<span class="chip ok">Existing</span><div class="small"><a href="#/c/${encodeURIComponent(m.card_code)}">${esc(m.card_code)}</a></div>`
      : m.sap_status === 'possible' ? `<span class="chip warn">Check match</span>${m.suggest_code ? `<div class="small muted">${esc(m.suggest_code)}?</div>` : ''}` : '<span class="chip info">New customer</span>';
    $('#mBody').innerHTML = r.rows.length ? `<div class="tw flat"><table><colgroup><col style="width:105px"><col style="width:75px"><col style="width:20%"><col><col style="width:11%"><col style="width:12%"><col style="width:140px"></colgroup>
      <tr><th>Received</th><th>Mailbox</th><th>Customer</th><th>Enquiry</th><th>SAP</th><th>In CRM</th><th>Action</th></tr>
      ${r.rows.map(m => `<tr ${m.party_id ? `class="click" data-party="${m.party_id}"` : ''}><td class="nowrap">${fdate(m.received_at)}<div class="small muted">${new Date(m.received_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div></td><td>${boxChip(m.mailbox)}</td>
        <td><b>${esc(m.sap_name || m.company || m.from_name || m.from_email)}</b>${m.via_portal ? ` <span class="chip">${esc(m.via_portal)}</span>` : ''}<div class="small muted">${esc([m.contact || m.from_name, m.city].filter(Boolean).join(' · '))}</div>
          <div class="small muted">${esc(m.from_email || '')}${m.mobile || m.phone ? ' · ' + esc(m.mobile || m.phone) : ''}</div></td>
        <td class="small"><b>${esc(m.subject || '(no subject)')}</b><div>${esc(m.summary || '')}</div>${prodText(m.products) ? `<div class="muted">${esc(prodText(m.products))}</div>` : ''}
          ${att(m).length ? `<div class="muted">${att(m).map(n => `📎 ${esc(n)}`).join(' ')}</div>` : ''}</td>
        <td>${sapOf(m)}</td>
        <td class="small">${m.enquiry_ref ? `<div>📋 ${esc(m.enquiry_ref)} · ${esc(ENQ_L[m.enquiry_status] || m.enquiry_status || '')}</div>` : ''}${m.lead_id ? `<div><a href="#/leads?id=${m.lead_id}">Lead</a></div>` : ''}
          ${m.note_text ? `<div style="margin-top:4px;background:#FFF8E6;border:1px solid #F1E2B8;border-radius:6px;padding:3px 6px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(m.note_text)}">📝 ${esc(m.note_text)}</div>` : ''}
          ${m.note_text || canEdit() ? `<div style="margin-top:4px"><button class="btn sm sec" data-rnote="${m.enquiry_id ? 'enq:' + m.enquiry_id : 'mail:' + esc(m.id)}" title="${m.note_text ? 'View / edit the note' : 'Add a note — e.g. customer not reachable, or kept open on purpose'}">${m.note_text ? '👁 Note' : '＋ Note'}</button></div>` : ''}</td>
        <td class="acts-col">${m.party_id ? mailActs({ ...m, id: m.party_id, mail: m.id }) : ''}${canEdit() ? `<div style="margin-top:4px"><button class="btn sm sec" data-ms="${esc(m.id)}" title="Not a real enquiry: move it to Spam (and stop mails from this sender)">🚫 Spam</button></div>` : ''}</td></tr>`).join('')}</table></div>`
      : `<div class="card empty">${MF.q ? 'No enquiry mail matches your search.' : 'No enquiry mails yet.'}</div>`;
    $$('#mBody [data-party]').forEach(t => t.onclick = e => { if (!e.target.closest('a,button')) partyModal(+t.dataset.party, viewMail); });
    $$('#mBody [data-mq]').forEach(b => b.onclick = () => quoteFromMail(+b.dataset.mq, false, b.dataset.mm));
    bindMailTxt();
    $$('#mBody [data-mr]').forEach(b => b.onclick = () => regretModal(+b.dataset.mr, viewMail, b.dataset.mm));
    $$('#mBody [data-ms]').forEach(b => b.onclick = e => { e.stopPropagation(); spamModal(b.dataset.ms, r.rows.find(x => String(x.id) === b.dataset.ms), viewMail); });
    bindNoteBtns(() => drawEnq());
    $$('#mBody [data-oq]').forEach(a => a.onclick = e => { e.preventDefault(); openQuote(+a.dataset.oq); });
  };
  const drawSpam = async () => {
    $('#mBody').innerHTML = '<div class="card empty">Loading…</div>';
    const r = await api('/api/crm', { action: 'mail_spam_list' }); MF.rows = r.rows;
    const q = norm(MF.q).trim(), rows = r.rows.filter(m => !q || [m.from_email, m.from_name, m.subject].some(v => norm(v).includes(q)));
    $('#mBody').innerHTML = `<p class="small muted">Spam and sales pitches from the last 120 days: marked by Outlook's spam filter, recognised by Claude, or marked by the team. They are kept out of Enquiries. Earlier mails are checked again automatically, a batch after every mail check.${isAdmin() ? ' <button class="btn sm sec" id="mSw">🔍 Check earlier mails now</button>' : ''}${r.blocked.length ? ` · <a href="#" id="mBl">${r.blocked.length} blocked sender${r.blocked.length > 1 ? 's' : ''}</a>` : ''}</p>
      ${rows.length ? `<div class="tw flat"><table><colgroup><col style="width:110px"><col style="width:75px"><col style="width:24%"><col><col style="width:150px"></colgroup><tr><th>Received</th><th>Mailbox</th><th>From</th><th>Subject</th><th></th></tr>
      ${rows.map(m => `<tr><td class="nowrap">${fdate(m.received_at)}</td><td>${boxChip(m.mailbox)}</td><td>${esc(m.from_name || '')}<div class="small muted">${esc(m.from_email || '')}</div>${m.blocked ? `<span class="chip bad">blocked ${esc(m.blocked.startsWith('@') ? 'domain' : 'sender')}</span>` : ''}</td>
        <td><b>${esc(m.subject || '(no subject)')}</b><div class="small">${esc(m.summary || m.snippet || '').slice(0, 220)}</div><div class="small muted">${esc(m.category === 'marketing_or_spam' ? 'Claude: marketing / spam' : m.reason || 'spam')}</div></td>
        <td>${canEdit() ? `<button class="btn sm sec" data-ns="${esc(m.id)}" title="Unblock the sender and let Claude read the mail again">✓ Not spam</button>` : ''}</td></tr>`).join('')}</table></div>` : '<div class="card empty">No spam. 🎉</div>'}`;
    $$('#mBody [data-ns]').forEach(b => b.onclick = async () => { b.disabled = true; b.textContent = 'Reading again…';
      try { const x = await api('/api/crm', { action: 'mail_spam', id: b.dataset.ns, spam: false }); toast(x.reread ? `Not spam — read again: ${(CAT_L[x.reread.category] || x.reread.category || x.reread.reason || '').toString()}` : 'Not spam — it will be read again on the next mail check', 6000); }
      catch (e) { toast(e.message, 6000); } drawSpam(); });
    if ($('#mSw')) $('#mSw').onclick = async () => {
      const bt = $('#mSw'); bt.disabled = true; let found = 0, checked = 0, closed = [];
      try { for (let k = 0; k < 20; k++) { bt.textContent = `Checking… ${checked} mails, ${found} spam`; const x = await api('/api/crm', { action: 'mail_spam_sweep' });
          if (!x.ok) { toast(x.error, 6000); break; } found += x.found; checked += x.checked; closed.push(...(x.closed || [])); if (!x.left || !x.checked) break; }
        toast(`Checked ${checked} earlier mail${checked === 1 ? '' : 's'} — ${found} spam${closed.length ? ' · ' + closed.join(', ') : ''}`, 8000); }
      catch (e) { toast(e.message, 6000); }
      viewMail();
    };
    if ($('#mBl')) $('#mBl').onclick = e => { e.preventDefault(); modal(`<h2>Blocked senders</h2><p class="small muted">Mail from these addresses / domains goes straight to Spam. Click “Not spam” on one of their mails to unblock.</p>
      <table><tr><th>Sender</th><th>Blocked by</th><th>When</th></tr>${r.blocked.map(x => `<tr><td>${esc(x.addr)}</td><td class="small">${esc(staffName(x.by_email) || x.by_email || '')}</td><td class="small nowrap">${fdt(x.at)}</td></tr>`).join('')}</table>
      <div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`); };
  };
  const drawPo = async () => {
    $('#mBody').innerHTML = '<div class="card empty">Loading purchase orders…</div>';
    const r = await api('/api/crm', { action: 'mail_po', q: MF.q }); MF.rows = r.rows;
    const att = m => (m.attachments || []).map(a => typeof a === 'string' ? a : a.name).filter(Boolean);
    $('#mBody').innerHTML = r.rows.length ? `<div class="tw flat"><table><colgroup><col style="width:110px"><col style="width:75px"><col style="width:19%"><col><col style="width:15%"><col style="width:13%"><col style="width:140px"></colgroup>
      <tr><th>Received</th><th>Mailbox</th><th>Customer</th><th>Purchase order</th><th>Attachments</th><th>In CRM</th><th>Action</th></tr>
      ${r.rows.map(m => `<tr ${m.party_id ? `class="click" data-party="${m.party_id}"` : ''}><td class="nowrap">${fdate(m.received_at)}<div class="small muted">${new Date(m.received_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div></td><td>${boxChip(m.mailbox)}</td>
        <td><b>${esc(m.sap_name || m.company || m.from_name || m.from_email)}</b><div class="small muted">${esc(m.contact || m.from_name || '')}</div><div class="small muted">${esc(m.from_email || '')}</div>
          ${m.card_code ? `<div class="small"><a href="#/c/${encodeURIComponent(m.card_code)}">${esc(m.card_code)}</a></div>` : m.sap_status ? `<div>${sapChip(m)}</div>` : ''}</td>
        <td class="small"><b>${esc(m.subject || '(no subject)')}</b><div>${esc(m.summary || '')}</div>${prodText(m.products) ? `<div class="muted">${esc(prodText(m.products))}</div>` : ''}
          ${m.action_needed ? `<div style="color:#01578C">Next: ${esc(m.action_needed)}</div>` : ''}</td>
        <td class="small">${att(m).length ? att(m).map(n => `📎 ${esc(n)}`).join('<br>') : '<span class="muted">none</span>'}</td>
        <td class="small">${m.enquiry_ref ? `<div>📋 ${esc(m.enquiry_ref)} · ${esc(ENQ_L[m.enquiry_status] || m.enquiry_status || '')}</div>` : ''}${m.quote_ref ? `<div>📄 ${esc(m.quote_ref)}</div>` : ''}${m.lead_id ? `<div><a href="#/leads?id=${m.lead_id}">Lead</a></div>` : ''}</td>
        <td>${m.enquiry_ref ? '' : `<button class="btn sm" data-poe="${esc(m.id)}" title="It is really a price / terms enquiry: put it on the Enquiries screen (owner Varsha, as every info@ mail)">➕ Make enquiry</button>`}${isAdmin() ? `<button class="btn sm sec" data-por="${esc(m.id)}" title="Claude reads this mail again">↻ Read again</button>` : ''}</td></tr>`).join('')}</table></div>`
      : '<div class="card empty">No purchase-order mails yet. Mails that Claude reads as a customer\'s order / PO appear here.</div>';
    $$('#mBody [data-party]').forEach(t => t.onclick = e => { if (!e.target.closest('a,button')) partyModal(+t.dataset.party, viewMail); });
    $$('#mBody [data-poe],#mBody [data-por]').forEach(btn => btn.onclick = async e => {
      e.stopPropagation(); const enquiry = !!btn.dataset.poe;
      $$('#mBody [data-poe],#mBody [data-por]').forEach(x => x.disabled = true); btn.textContent = 'Reading… (up to 1 min)';
      try { const x = await api('/api/crm', { action: 'mail_reread', id: btn.dataset.poe || btn.dataset.por, enquiry });
        toast(x.category === 'customer_enquiry' ? `Moved to Enquiries${x.enquiries ? ' — new enquiry created' : ''}: ${x.summary || ''}` : `Read again: ${(x.category || '').replace(/_/g, ' ')}${x.summary ? ' — ' + x.summary : ''}`, 7000);
      } catch (er) { toast(er.message, 6000); }
      viewMail();
    });
  };
  const drawLog = async () => {
    const r = await api('/api/crm', { action: 'mail_log', filter: MF.logF, q: MF.q });
    const mx = Math.max(1, ...d.cats.map(c => c.n));
    $('#mBody').innerHTML = `<div class="row"><div class="card" style="flex:1"><h2>What the mails were</h2><table>${d.cats.map(c => `<tr><td>${c.k.startsWith('skipped:') ? `<span class="muted">Filtered: ${esc(c.k.slice(9))}</span>` : catChip(c.k)}<div class="ibar" style="width:${100 * c.n / mx}%"></div></td><td class="n">${c.n}</td></tr>`).join('')}</table>
      <p class="small muted">Claude usage so far: ${(k.tokens / 1e6).toFixed(2)} M tokens.</p></div></div>
      <div class="toolbar"><div class="seg">${[['customer', 'From customers'], ['read', 'Read, not customers'], ['skipped', 'Filtered out'], ['error', 'Errors'], ['all', 'All']].map(([f, l]) => `<button data-lf="${f}" class="${MF.logF === f ? 'on' : ''}">${l}</button>`).join('')}</div><span class="muted small">latest 500</span></div>
      <div class="tw flat"><table><colgroup><col style="width:120px"><col style="width:22%"><col><col style="width:18%"><col style="width:170px"></colgroup><tr><th>Received</th><th>From</th><th>Subject</th><th>Result</th><th></th></tr>${r.rows.map(m => `<tr ${m.party_id ? `class="click" data-party="${m.party_id}"` : ''}><td class="nowrap">${fdt(m.received_at)}</td>
        <td>${esc(m.from_name || '')}<div class="small muted">${esc(m.from_email || '')}</div></td><td><b>${esc(m.subject || '(no subject)')}</b><div class="small">${esc(m.summary || '')}</div></td>
        <td>${m.status === 'skipped' ? `<span class="chip">Filtered</span><div class="small muted">${esc(m.reason)}</div>` : m.status === 'error' ? `<span class="chip bad">Error</span><div class="small muted">${esc(m.reason)}</div>` : catChip(m.category)}
          ${m.card_code ? `<div class="small"><a href="#/c/${encodeURIComponent(m.card_code)}">${esc(m.card_code)}</a></div>` : ''}</td>
        <td>${isAdmin() ? `<button class="btn sm sec" data-rr="${esc(m.id)}" title="Claude reads this mail again (nothing is filtered out)">↻ Read again</button>${m.category !== 'customer_enquiry' ? `<button class="btn sm" data-rre="${esc(m.id)}" title="Read again and put it in Enquiries as a customer enquiry">➕ Make enquiry</button>` : ''}` : ''}</td></tr>`).join('')}</table>${r.rows.length ? '' : '<div class="empty">Nothing here.</div>'}</div>`;
    $$('[data-lf]').forEach(b => b.onclick = () => { MF.logF = b.dataset.lf; drawLog(); });
    const reread = async (btn, enquiry) => {
      const all = $$('#mBody [data-rr],#mBody [data-rre]'); all.forEach(x => x.disabled = true); btn.textContent = 'Reading… (up to 1 min)';
      try { const x = await api('/api/crm', { action: 'mail_reread', id: btn.dataset.rr || btn.dataset.rre, enquiry });
        toast(x.category === 'customer_enquiry' ? `Added to Enquiries${x.enquiries ? ' — new enquiry created' : ''}: ${x.summary || ''}` : `Read again: ${x.status === 'skipped' ? 'filtered — ' + x.reason : (x.category || '').replace(/_/g, ' ')}${x.summary ? ' — ' + x.summary : ''}`, 7000);
      } catch (e) { toast(e.message, 6000); }
      drawLog();
    };
    $$('#mBody [data-rr]').forEach(b => b.onclick = e => { e.stopPropagation(); reread(b, false); });
    $$('#mBody [data-rre]').forEach(b => b.onclick = e => { e.stopPropagation(); reread(b, true); });
    $$('#mBody [data-party]').forEach(t => t.onclick = () => partyModal(+t.dataset.party, viewMail));
  };
  draw();
}
async function partyModal(id, done) {
  const { party: p, mails } = await api('/api/crm', { action: 'mail_party', id });
  const F = [['company', 'Company'], ['contact', 'Contact person'], ['designation', 'Designation'], ['mobile', 'Mobile'], ['phone', 'Other phone'], ['email', 'Email'],
    ['gstin', 'GSTIN'], ['pan', 'PAN'], ['website', 'Website'], ['city', 'City'], ['state', 'State'], ['pincode', 'Pincode'], ['segment', 'Business'], ['address', 'Address']];
  const ed = canEdit();
  modal(`<h2>${esc(p.company || p.contact || p.email)} ${sapChip(p)}</h2>
    <p class="small muted" style="margin-top:-8px">Customer data sheet built by Claude from ${p.mails} mail(s), ${fdate(p.first_at)} – ${fdate(p.last_at)}${p.via_portal ? ' · via ' + esc(p.via_portal) : ''}. Fields you correct are never overwritten by later mails.</p>
    <div class="banner ${p.sap_status === 'existing' ? 'ok' : p.sap_status === 'possible' ? 'warn' : ''}" style="margin:0 0 12px">${p.sap_status === 'existing' ? `In SAP as <a href="#/c/${encodeURIComponent(p.card_code)}"><b>${esc(p.sap_name || p.card_code)}</b> (${esc(p.card_code)})</a> — matched by ${esc(p.match_basis || '')}`
      : p.sap_status === 'possible' ? `Might be <b>${esc(p.suggest_name || p.suggest_code)}</b> (${esc(p.suggest_code)}) — ${esc(p.match_basis || '')}. Confirm or mark as new.` : p.sap_status === 'ignored' ? 'Marked as not a customer.' : 'Not found in SAP — new customer.'}
      ${ed ? `<div class="toolbar" style="margin:8px 0 0">${p.sap_status === 'possible' ? `<button class="btn sm" data-sap="${esc(p.suggest_code)}">Yes, it's ${esc(p.suggest_code)}</button>` : ''}
        <input id="pCode" list="pCodes" placeholder="Link to SAP code" style="width:170px"><datalist id="pCodes"></datalist><button class="btn sm sec" id="pLink">Link</button>
        ${p.sap_status !== 'new' && p.sap_status !== 'ignored' ? '<button class="btn sm sec" data-sap="new">Mark as new customer</button>' : ''}
        ${p.sap_status === 'ignored' ? '<button class="btn sm sec" data-sap="unignore">Undo</button>' : '<button class="btn sm sec" data-sap="ignore">Not a customer</button>'}</div>` : ''}</div>
    <div class="fg">${F.map(([f, l]) => `<div class="f" ${f === 'address' ? 'style="grid-column:1/-1"' : ''}><label>${l}${p.edited_fields.includes(f) ? ' ✎' : ''}</label>${f === 'address' ? `<textarea data-pf="${f}" rows="2" ${ed ? '' : 'disabled'}>${esc(p[f] || '')}</textarea>` : `<input data-pf="${f}" value="${esc(p[f] || '')}" ${ed ? '' : 'disabled'}>`}</div>`).join('')}</div>
    ${p.emails.length > 1 ? `<p class="small muted">All emails seen: ${esc(p.emails.join(', '))}</p>` : ''}
    ${asList(p.products).length ? `<h3>Requirement</h3><table class="small"><tr><th>Item</th><th>Grade</th><th>Size</th><th class="n">Qty</th></tr>${asList(p.products).map(x => `<tr><td>${esc(x.item)}</td><td>${esc(x.grade || '')}</td><td>${esc(x.size || '')}</td><td class="n">${esc([x.qty, x.unit].filter(Boolean).join(' '))}</td></tr>`).join('')}</table>` : ''}
    <h3>Mails</h3><div class="tw" style="max-height:300px">${mailList(mails)}</div>
    <div class="err" id="pErr"></div>
    ${p.quote_id || p.regret ? `<div class="banner" style="margin:10px 0 0">${p.quote_id ? `📄 Quotation <a href="#" id="pOq">${esc(p.quote_ref || '')}</a> ${esc(QT_L[p.quote_status] || '')} ` : ''}${p.regret ? `🙏 Regret sent ${fdt(p.regret.at)} — ${esc(p.regret.reason)}` : ''}</div>` : ''}
    <div class="acts">${ed ? `<button class="btn" id="pQ">📄 Generate quotation</button><button class="btn sec" id="pRg">🙏 Regret</button>` : ''}${ed && p.sap_status !== 'existing' ? (p.lead_id ? `<a class="btn sec" href="#/leads?id=${p.lead_id}">Open lead</a>` : '<button class="btn sec" id="pLead">Create lead</button>') : ''}
      ${ed && p.sap_status !== 'existing' ? '<button class="btn sec" id="pKyc">Send ledger form</button>' : ''}
      ${p.mobile ? `<a class="btn sec" target="_blank" rel="noopener" href="${esc(waLink(p.mobile, `Dear ${p.contact || 'Sir/Madam'}, thank you for your mail to Bharat Steel (Chennai) Pvt. Ltd.`))}">💬 WhatsApp</a>` : ''}
      <span class="sp"></span><button class="btn sec" onclick="closeModal()">Close</button>${ed ? '<button class="btn" id="pSave">Save</button>' : ''}</div>`, 'wide');
  if (!ed) return;
  loadCustomers().then(all => { if ($('#pCodes')) $('#pCodes').innerHTML = all.map(c => `<option value="${esc(c.card_code)}">${esc(c.name)}</option>`).join(''); });
  const fields = () => Object.fromEntries($$('[data-pf]').map(i => [i.dataset.pf, i.value]));
  const save = async sap => { try { await api('/api/crm', { action: 'mail_party_save', id, fields: fields(), sap }); toast('Saved'); closeModal(); done(); } catch (e) { $('#pErr').textContent = e.message; } };
  $('#pSave').onclick = () => save();
  $('#pLink').onclick = () => { if ($('#pCode').value.trim()) save($('#pCode').value.trim()); };
  $$('[data-sap]').forEach(b => b.onclick = () => save(b.dataset.sap));
  if ($('#pLead')) $('#pLead').onclick = async () => { try { await api('/api/crm', { action: 'mail_party_save', id, fields: fields() }); const r = await api('/api/crm', { action: 'mail_party_lead', id }); toast('Lead created'); closeModal(); location.hash = '#/leads?id=' + r.id; } catch (e) { $('#pErr').textContent = e.message; } };
  if ($('#pQ')) $('#pQ').onclick = () => { closeModal(); quoteFromMail(id); };
  if ($('#pRg')) $('#pRg').onclick = () => regretModal(id, done);
  if ($('#pOq')) $('#pOq').onclick = e => { e.preventDefault(); openQuote(p.quote_id); };
  if ($('#pKyc')) $('#pKyc').onclick = () => { const f = fields(); inviteKyc({ company: f.company, contact_person: f.contact, phone: f.mobile || f.phone, email: f.email, lead_id: p.lead_id || undefined }); };
}

/* ================================================================= CUSTOMER 360 */
const ACT_IC = { call: '📞', visit: '🚗', whatsapp: '💬', email: '✉️', meeting: '🤝', complaint: '⚠️', note: '📝' };
const ACT_L = { call: 'Call', visit: 'Visit', whatsapp: 'WhatsApp', email: 'Email', meeting: 'Meeting', complaint: 'Complaint', note: 'Note' };
let C360tab = 'activity';
async function viewCustomer(code) {
  loading();
  const d = await api('/api/customers?code=' + encodeURIComponent(code));
  const L = d.live, m = L?.master || d.cached?.data || {}, c = d.cached || {};
  const bal = num(m.Balance ?? c.balance), cl = num(m.CreditLine ?? c.credit_line), phone = m.Cellular || m.Phone1 || c.phone;
  const p = d.profile || {};
  const ds = daysSince(m.LastInvoice || c.last_invoice);
  const kycOk = d.kyc.find(k => ['approved', 'created'].includes(k.status));
  const fbAvg = d.feedback.length ? d.feedback.reduce((a, f) => a + num(f.score), 0) / d.feedback.length : null;
  $('#main').innerHTML = `
    ${sapWarn(d.sap)}
    <div class="card"><div class="c360h"><div>
      <h1>${esc(m.CardName || c.name)}</h1>
      <div class="meta"><span>${esc(code)}</span>${(m.GSTIN || c.gstin) ? `<span>GSTIN ${esc(m.GSTIN || c.gstin)}</span>` : ''}<span>${esc(m.GroupName || c.group_name || '')}</span>
        <span>Salesperson: <b>${esc(m.SlpName || c.slp_name || '—')}</b></span><span>Terms: ${esc(m.PymntGroup || '—')}</span>
        ${m.frozenFor === 'Y' ? '<span class="chip bad">Frozen in SAP</span>' : ''}${c.in_sap === false ? '<span class="chip bad">Removed from SAP</span>' : ''}
        ${kycOk ? `<span class="chip ok">KYC ${esc(kycOk.ref || '')}</span>` : '<span class="chip warn">No ledger form on file</span>'}
        ${p.segment ? `<span class="chip info">${esc(p.segment)}</span>` : ''}${(p.tags || []).map(t => `<span class="chip">${esc(t)}</span>`).join('')}</div>
      <div class="meta">${m.CntctPrsn ? `<span>👤 ${esc(m.CntctPrsn)}</span>` : ''}${phone ? `<span>📞 <a href="tel:${esc(phone)}">${esc(phone)}</a></span>` : ''}${m.E_Mail || c.email ? `<span>✉️ <a href="mailto:${esc(m.E_Mail || c.email)}">${esc(m.E_Mail || c.email)}</a></span>` : ''}${p.owner_email ? `<span>Account owner: ${esc(p.owner_email)}</span>` : ''}</div>
    </div><div class="acts">
      ${canEdit() ? '<button class="btn" id="aLog">+ Log activity</button>' : ''}
      ${phone ? `<a class="btn wa" target="_blank" rel="noopener" href="${waLink(phone, '')}">WhatsApp</a>` : ''}
      <button class="btn sec" id="aFb">Send feedback link</button>
      ${canEdit() && !kycOk ? '<button class="btn sec" id="aKyc">Send ledger form</button>' : ''}
      ${canEdit() ? '<button class="btn sec" id="aProf">Edit profile</button>' : ''}
    </div></div></div>
    <div class="kpis">
      <div class="kpi ${cl && bal > cl ? 'alert' : ''}"><div class="l">Balance (SAP)</div><div class="v">${inrShort(bal)}</div><div class="s">${cl ? `Credit limit ${inrShort(cl)} · ${Math.round((100 * bal) / cl)}% used` : 'No credit limit set'}</div></div>
      <div class="kpi"><div class="l">Open sales orders</div><div class="v">${inrShort(m.OrdersBal ?? c.orders_bal)}</div><div class="s">${L ? L.orders.length + ' order(s)' : ''}</div></div>
      <div class="kpi"><div class="l">Sales, last 365 days</div><div class="v">${inrShort(m.Sales365 ?? c.sales365)}</div><div class="s">${mt(m.Qty365 ?? c.qty365)} · ${num(m.Invoices365 ?? c.invoices365)} invoices</div></div>
      <div class="kpi ${ds > S.meta.dormantDays ? 'alert' : ''}"><div class="l">Last invoice</div><div class="v" style="font-size:18px">${fdate(m.LastInvoice || c.last_invoice)}</div><div class="s">${ds != null ? ds + ' days ago' : 'Never invoiced'}</div></div>
      <div class="kpi"><div class="l">Feedback</div><div class="v">${fbAvg != null ? fbAvg.toFixed(2) : '—'}</div><div class="s">${d.feedback.length} response(s)</div></div>
    </div>
    ${L ? `<div class="row"><div class="card" style="flex:2"><h2>Monthly purchases <small>net of credit notes, taxable value · SAP as of ${fdt(d.sap?.at)}</small></h2>
      ${(() => { const mm = Object.fromEntries(L.monthly.map(x => [x.M, x])); return barChart(last13().map(k => ({ label: ym(k), value: mm[k]?.Sales || 0, tip: `<b>${ym(k)}</b><br>${inr(mm[k]?.Sales || 0)}<br>${mt(mm[k]?.Qty || 0)}` })), { h: 180 }); })()}</div>
      <div class="card"><h2>Outstanding ageing <small>${inrShort(L.aging.buckets.total)} open</small></h2>${stackBar(agingParts(L.aging.buckets))}
      ${d.related.length ? `<h2 style="margin-top:20px">Other ledgers, same PAN</h2>${d.related.map(r => `<div><a href="#/c/${encodeURIComponent(r.card_code)}">${esc(r.name)}</a> <span class="small muted">${esc(r.card_code)} · ${esc(r.state || '')}</span></div>`).join('')}` : ''}</div></div>` : ''}
    <div class="card"><div class="tabs" id="ctabs">${[['activity', `Activity (${d.activities.length})`], ['invoices', 'Invoices'], ['orders', 'Open orders'], ['payments', 'Payments'], ['aging', 'Open invoices'], ['feedback', `Feedback (${d.feedback.length})`], ['kyc', `Ledger form (${d.kyc.length})`], ['mails', `Mails (${(d.mails || []).length})`], ['details', 'Addresses & contacts']].map(([k, l]) => `<button data-t="${k}" class="${C360tab === k ? 'on' : ''}">${l}</button>`).join('')}</div><div id="cbody"></div></div>`;
  const body = {
    activity: () => timeline(d.activities, () => viewCustomer(code)) + (d.leads.length ? `<h2 style="margin-top:16px">Leads</h2>${d.leads.map(l => `<div>${esc(l.company)} · <span class="chip">${esc(l.stage)}</span> ${esc(l.product || '')}</div>`).join('')}` : ''),
    invoices: () => !L ? needLive() : `<table><tr><th>Invoice</th><th>Date</th><th>Due</th><th class="n">Qty</th><th class="n">Total</th><th class="n">Paid</th><th>Status</th><th>PO / Ref</th><th></th></tr>
      ${L.invoices.map(i => `<tr><td class="nowrap b">${esc(i.InvoiceNo)}${i.Items ? `<div class="small muted" style="font-weight:400;white-space:normal;max-width:280px">${esc(i.Items)}</div>` : ''}</td><td class="nowrap">${fdate(i.DocDate)}</td><td class="nowrap">${fdate(i.DocDueDate)}</td><td class="n">${mt(i.Qty)}</td><td class="n">${inr(i.DocTotal)}</td><td class="n">${inr(i.PaidToDate)}</td>
        <td>${i.DocStatus === 'C' ? '<span class="chip ok">Closed</span>' : num(i.PaidToDate) > 0 ? '<span class="chip warn">Part paid</span>' : '<span class="chip">Open</span>'}</td><td>${esc(i.NumAtCard || '')}</td>
        <td><button class="btn sm sec" data-fbinv="${esc(i.InvoiceNo)}" title="Send feedback link for this invoice">Feedback link</button></td></tr>`).join('')}</table>${L.invoices.length >= 25 ? '<button class="btn sm sec" id="moreInv" style="margin-top:10px">Load 200 invoices</button>' : ''}`,
    orders: () => !L ? needLive() : L.orders.length ? `<table><tr><th>Order</th><th>Date</th><th>Delivery due</th><th class="n">Qty</th><th class="n">Open qty</th><th class="n">Value</th><th>PO / Ref</th></tr>
      ${L.orders.map(o => `<tr><td>${esc(o.DocNum)}</td><td>${fdate(o.DocDate)}</td><td>${fdate(o.DocDueDate)} ${d10(o.DocDueDate) < today() ? '<span class="chip bad">Late</span>' : ''}</td><td class="n">${mt(o.Qty)}</td><td class="n">${mt(o.OpenQty)}</td><td class="n">${inr(o.DocTotal)}</td><td>${esc(o.NumAtCard || '')}</td></tr>`).join('')}</table>` : '<div class="empty">No open sales orders.</div>',
    payments: () => !L ? needLive() : L.payments.length ? `<table><tr><th>Receipt</th><th>Date</th><th class="n">Amount</th><th>Reference</th><th>Remarks</th></tr>
      ${L.payments.map(p => `<tr><td>${esc(p.DocNum)}</td><td>${fdate(p.DocDate)}</td><td class="n">${inr(p.DocTotal)}</td><td>${esc(p.TrsfrRef || '')}</td><td>${esc(p.Comments || '')}</td></tr>`).join('')}</table>` : '<div class="empty">No payments recorded.</div>',
    aging: () => !L ? needLive() : L.aging.open.length ? `<table><tr><th>Invoice</th><th>Date</th><th>Due</th><th class="n">Total</th><th class="n">Open</th><th class="n">Days overdue</th></tr>
      ${L.aging.open.map(a => `<tr><td>${esc(a.DocNum)}</td><td>${fdate(a.DocDate)}</td><td>${fdate(a.DocDueDate)}</td><td class="n">${inr(a.DocTotal)}</td><td class="n b">${inr(a.OpenAmt)}</td><td class="n" style="${a.DaysOverdue > 0 ? 'color:var(--bad);font-weight:600' : ''}">${a.DaysOverdue > 0 ? a.DaysOverdue : 'not due'}</td></tr>`).join('')}</table>` : '<div class="empty">No open invoices.</div>',
    feedback: () => d.feedback.length ? `<table><tr><th>Date</th><th>Invoice</th>${S.FBQ ? '' : ''}<th class="n">Score</th><th>Comment</th><th>Status</th><th>Discount</th></tr>
      ${d.feedback.map(f => `<tr class="click" data-fb="${f.id}"><td class="nowrap">${fdate(f.created_at)}</td><td>${esc(f.invoice_no || '—')}</td><td class="n b">${num(f.score).toFixed(2)}</td><td>${fbComment(f)}</td><td>${fbStatusChip(f.status)}</td><td>${discChip(f.discount)}</td></tr>`).join('')}</table>` : '<div class="empty">No feedback from this customer yet. Use “Send feedback link”.</div>',
    kyc: () => d.kyc.length ? `<table><tr><th>Ref</th><th>Status</th><th>Company (as filled)</th><th>GSTIN</th><th>Segment</th><th>Submitted</th></tr>
      ${d.kyc.map(k => `<tr class="click" data-go="#/kyc/${k.id}"><td>${esc(k.ref || '#' + k.id)}</td><td>${kycChip(k.status)}</td><td>${esc(k.company || '')}</td><td>${esc(k.gstin || '')}</td><td>${esc(k.segment || '')}</td><td>${fdate(k.submitted_at)}</td></tr>`).join('')}</table>` : '<div class="empty">No ledger form linked to this customer.</div>',
    mails: () => mailList(d.mails || []),
    details: () => `<div class="row"><div>${L ? L.addresses.map(a => `<div style="margin-bottom:14px"><div class="b">${a.Type === 'B' ? 'Bill to' : 'Ship to'} · ${esc(a.Name)}</div><div>${esc([a.Building, a.Street, a.Block].filter(Boolean).join(', '))}</div><div>${esc([a.City, a.County, a.ZipCode].filter(Boolean).join(', '))}</div><div>${esc(a.State || '')}</div>${a.GSTIN ? `<div class="small muted">GSTIN ${esc(a.GSTIN)}</div>` : ''}</div>`).join('') || '<div class="muted">No addresses in SAP</div>' : needLive()}</div>
      <div>${L ? `<table><tr><th>Contact</th><th>Position</th><th>Mobile</th><th>Email</th></tr>${L.contacts.map(p => `<tr><td>${esc(p.Name)}</td><td>${esc(p.Position || '')}</td><td>${p.Mobile ? `<a href="tel:${esc(p.Mobile)}">${esc(p.Mobile)}</a>` : ''}</td><td>${esc(p.Email || '')}</td></tr>`).join('')}</table>` : ''}
      ${p.notes ? `<h2 style="margin-top:16px">Notes</h2><div style="white-space:pre-line">${esc(p.notes)}</div>` : ''}
      <dl class="kv" style="margin-top:16px"><dt>Buyer type</dt><dd>${esc((p.buyer_types || []).join(', ') || '—')}</dd><dt>Usage</dt><dd>${esc(p.usage || '—')}</dd><dt>Registration</dt><dd>${esc(p.reg_type || '—')}</dd><dt>In SAP since</dt><dd>${fdate(m.CreateDate || c.created_sap)}</dd></dl></div></div>`
  };
  const show = t => { C360tab = t; $$('#ctabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t)); $('#cbody').innerHTML = body[t](); bindTab(); };
  const bindTab = () => {
    bindRowLinks($('#cbody')); bindTimeline($('#cbody'), () => viewCustomer(code));
    $$('#cbody [data-fbinv]').forEach(b => b.onclick = () => sendFeedback(phone, b.dataset.fbinv));
    $$('#cbody [data-fb]').forEach(r => r.onclick = () => feedbackModal(+r.dataset.fb, () => viewCustomer(code)));
    if ($('#moreInv')) $('#moreInv').onclick = async () => { const r = await api(`/api/customers?code=${encodeURIComponent(code)}&more=invoices&limit=200`); L.invoices = r.invoices; show('invoices'); };
  };
  $$('#ctabs button').forEach(b => b.onclick = () => show(b.dataset.t));
  show(C360tab);
  if ($('#aLog')) $('#aLog').onclick = () => activityModal({ card_code: code }, () => { C360tab = 'activity'; viewCustomer(code); });
  $('#aFb').onclick = () => sendFeedback(phone, L?.invoices?.[0]?.InvoiceNo);
  if ($('#aKyc')) $('#aKyc').onclick = () => inviteKyc({ card_code: code, company: m.CardName || c.name, phone, email: String(m.E_Mail || c.email || '').split(/[;,\s]+/)[0], contact_person: m.CntctPrsn || '' });
  if ($('#aProf')) $('#aProf').onclick = () => profileModal(code, p, () => viewCustomer(code));
}
const needLive = () => '<div class="empty">No SAP data for this customer yet.</div>';
function sendFeedback(phone, inv) {
  const url = `${origin()}/feedback${inv ? '?inv=' + encodeURIComponent(inv) : ''}`;
  modal(`<h2>Feedback link${inv ? ' · invoice ' + esc(inv) : ''}</h2>${shareBox(url, 'Customer feedback form')}
    <div class="f" style="margin-top:14px"><label>Message</label><textarea id="fbmsg" rows="6">${esc(fbText(inv))}</textarea></div>
    <div class="acts"><button class="btn sec" onclick="closeModal()">Close</button>${phone ? `<a class="btn wa" id="fbwa" target="_blank" rel="noopener" href="#">Send on WhatsApp to ${esc(phone)}</a>` : ''}</div>`);
  if ($('#fbwa')) $('#fbwa').onclick = () => { $('#fbwa').href = waLink(phone, $('#fbmsg').value); };
}
function profileModal(code, p, done) {
  const M = S.meta;
  const el = modal(`<h2>Customer profile</h2><p class="small muted" style="margin-top:-8px">CRM details (SAP is not changed). Segment, buyer type and usage fill in automatically from an approved ledger form.</p>
    <div class="fg"><div class="f"><label>Industry segment</label><select id="pSeg">${opts(M.segments, p.segment, '—')}</select></div>
    <div class="f"><label>Usage</label><select id="pUse">${opts(M.usage, p.usage, '—')}</select></div>
    <div class="f"><label>Registration type</label><select id="pReg">${opts(M.regTypes, p.reg_type, '—')}</select></div>
    <div class="f"><label>Account owner</label><select id="pOwn">${opts(M.staff.map(s => [s.email, s.name || s.email]), p.owner_email, '—')}</select></div></div>
    <div class="f"><label>Type of buyer</label><div class="fg">${M.buyerTypes.map(b => `<label style="font-weight:500;color:var(--ink)"><input type="checkbox" class="pBuy" value="${esc(b)}" ${(p.buyer_types || []).includes(b) ? 'checked' : ''}> ${esc(b)}</label>`).join('')}</div></div>
    <div class="f"><label>Tags (comma separated)</label><input id="pTags" value="${esc((p.tags || []).join(', '))}" placeholder="key account, monthly buyer, price sensitive"></div>
    <div class="f"><label>Notes</label><textarea id="pNotes" rows="4">${esc(p.notes || '')}</textarea></div>
    <div class="err" id="pErr"></div><div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="pSave">Save</button></div>`);
  $('#pSave').onclick = async () => {
    try { await api('/api/customers', { action: 'profile', code, segment: $('#pSeg').value, usage: $('#pUse').value, reg_type: $('#pReg').value, owner_email: $('#pOwn').value,
      buyer_types: $$('.pBuy:checked').map(x => x.value), tags: $('#pTags').value, notes: $('#pNotes').value }); closeModal(); toast('Profile saved'); S.customers = null; done(); }
    catch (e) { $('#pErr').textContent = e.message; }
  };
}

/* ---------------- activities ---------------- */
const staffName = k => { const x = [...(S.meta?.quoteStaff || S.meta?.staff || []), ...(S.meta?.others || [])].find(s => s.email === k); return x ? (x.name || k) : (k || ''); };
const hhmm = ts => { if (!ts) return ''; const d = new Date(new Date(ts).getTime() + 330 * 60000); return d.toISOString().slice(11, 16); };
const istDate = ts => new Date(new Date(ts).getTime() + 330 * 60000).toISOString().slice(0, 10);
const fuWhen = a => a.follow_up_ts ? `${fdate(istDate(a.follow_up_ts))}, ${new Date(a.follow_up_ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}` : fdate(a.follow_up_at);
function timeline(list, refresh) {
  if (!list.length) return '<div class="empty">Nothing logged yet. Log calls, visits and complaints here so the whole team sees the history.</div>';
  return `<ul class="timeline">${list.map(a => `<li><div class="ic">${a.type === 'visit' && /^Office visit/.test(a.subject || '') ? '🏢' : ACT_IC[a.type] || '📝'}</div><div class="bd">
    <div class="t">${esc(a.subject)} ${a.follow_up_at && !a.done ? `<span class="chip ${d10(a.follow_up_at) < today() ? 'bad' : d10(a.follow_up_at) === today() ? 'warn' : 'info'}">Follow up ${fuWhen(a)}</span>` : ''} ${a.follow_up_at && a.done ? '<span class="chip ok">Done</span>' : ''}</div>
    <div class="m">${ACT_L[a.type] || a.type} · ${fdt(a.created_at)} · ${esc(staffName(a.created_by))}${a.owner_email && a.owner_email !== a.created_by ? ' → ' + esc(staffName(a.owner_email)) : ''}${a.remind_result ? ` · <span title="WhatsApp reminder">⏰ ${esc(a.remind_result)}</span>` : ''}${a.customer && !refresh ? ' · ' + esc(a.customer) : ''}</div>
    ${a.notes ? `<div class="nt">${esc(a.notes)}</div>` : ''}</div>
    ${canEdit() ? `<div class="nowrap">${a.follow_up_at && !a.done ? `<button class="btn sm sec" data-adone="${a.id}">Done</button> ` : ''}<button class="btn sm sec" data-aedit="${a.id}">Edit</button></div>` : ''}</li>`).join('')}</ul>`;
}
function bindTimeline(root, refresh, list) {
  root.querySelectorAll('[data-adone]').forEach(b => b.onclick = () => doneModal(+b.dataset.adone, refresh));
  root.querySelectorAll('[data-aedit]').forEach(b => b.onclick = async () => {
    const all = list || (await api('/api/crm', { action: 'activities' })).rows; const a = all.find(x => x.id === +b.dataset.aedit) || {};
    activityModal(a, refresh);
  });
}
function doneModal(id, refresh) {
  modal(`<h2>Mark follow-up done</h2><div class="f"><label>What happened? (optional)</label><textarea id="dNote" rows="3"></textarea></div>
    <div class="fg"><div class="f"><label>Next follow-up (optional)</label><input type="date" id="dNext" min="${today()}"></div><div class="f"><label>Time</label><input type="time" id="dTime"></div></div>
    <div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="dGo">Save</button></div>`);
  $('#dGo').onclick = async () => { await api('/api/crm', { action: 'activity_done', id, done: true, note: $('#dNote').value, next_at: $('#dNext').value || undefined, next_time: $('#dTime').value || undefined }); closeModal(); toast('Follow-up closed'); refreshBadges(); refresh(); };
}
function activityModal(a, done) {
  const M = S.meta;
  modal(`<h2>${a.id ? 'Edit activity' : 'Log activity'}</h2>
    ${!a.card_code && !a.lead_id && !a.enquiry_id ? `<div class="f"><label>Customer</label><input id="aCust" list="custList" placeholder="Type a customer name or code"><datalist id="custList"></datalist></div>` : ''}
    <div class="fg"><div class="f"><label>Type</label><select id="aType">${opts(M.types.map(t => [t, ACT_L[t]]), a.type || 'call', null)}</select></div>
    <div class="f"><label>Next follow-up date</label><input type="date" id="aDue" value="${esc(d10(a.follow_up_at))}"></div>
    <div class="f"><label>Time</label><input type="time" id="aTime" value="${esc(hhmm(a.follow_up_ts))}"></div>
    <div class="f"><label>Assigned to</label><select id="aOwn">${opts(M.staff.map(s => [s.email, s.name || s.email]), a.owner_email || S.me.key, null)}</select></div></div>
    <div class="toolbar" style="margin-top:-4px">${[['Tomorrow', 1], ['In 3 days', 3], ['Next week', 7], ['In a month', 30]].map(([l, n]) => `<button class="btn sm sec" data-dd="${n}">${l}</button>`).join('')}<button class="btn sm sec" data-dd="">No follow-up</button></div>
    <p class="small muted" style="margin:-6px 0 8px">The person it is assigned to gets a WhatsApp reminder at that time (9:30 am if no time is given).</p>
    <div class="f"><label>Subject</label><input id="aSub" value="${esc(a.subject || '')}" placeholder="e.g. Discussed December requirement of 2mm HR coils"></div>
    <div class="f"><label>Notes</label><textarea id="aNotes" rows="4">${esc(a.notes || '')}</textarea></div>
    ${a.id && a.follow_up_at ? `<label><input type="checkbox" id="aDone" ${a.done ? 'checked' : ''}> Follow-up done</label>` : ''}
    <div class="err" id="aErr"></div>
    <div class="acts">${a.id ? '<button class="btn danger" id="aDel">Delete</button><span class="sp"></span>' : ''}<button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="aGo">Save</button></div>`);
  $$('[data-dd]').forEach(b => b.onclick = () => { $('#aDue').value = b.dataset.dd ? addDays(today(), +b.dataset.dd) : ''; if (!b.dataset.dd) $('#aTime').value = ''; });
  if ($('#aCust')) loadCustomers().then(all => { $('#custList').innerHTML = all.map(c => `<option value="${esc(c.card_code)}">${esc(c.name)}</option>`).join(''); });
  if ($('#aDel')) $('#aDel').onclick = async () => { if (!confirm('Delete this activity?')) return; try { await api('/api/crm', { action: 'activity_delete', id: a.id }); closeModal(); done(); } catch (e) { $('#aErr').textContent = e.message; } };
  $('#aGo').onclick = async () => {
    try {
      await api('/api/crm', { action: 'activity_save', id: a.id, card_code: a.card_code || ($('#aCust') ? $('#aCust').value.trim() : ''), lead_id: a.lead_id, enquiry_id: a.enquiry_id, type: $('#aType').value, subject: $('#aSub').value,
        notes: $('#aNotes').value, follow_up_at: $('#aDue').value, follow_up_time: $('#aDue').value ? $('#aTime').value : '', owner_email: $('#aOwn').value, done: $('#aDone') ? $('#aDone').checked : !!a.done });
      closeModal(); toast('Saved'); refreshBadges(); done();
    } catch (e) { $('#aErr').textContent = e.message; }
  };
}

/* ================================================================= FOLLOW-UPS */
let FUmine = null;
const FUF = { q: '', type: '', dr: '', from: '', to: '' };
async function viewFollowups() {
  loading();
  if (FUmine === null) FUmine = S.me.role === 'sales';
  const { rows } = await api('/api/crm', { action: 'activities', due: true, mine: FUmine });
  const t = today(), groups = [['Overdue', r => dIST(r.follow_up_at) < t], ['Today', r => dIST(r.follow_up_at) === t], ['Next 7 days', r => dIST(r.follow_up_at) > t && dIST(r.follow_up_at) <= addDays(t, 7)], ['Later', r => dIST(r.follow_up_at) > addDays(t, 7)]];
  const types = [...new Set(rows.map(r => r.type).filter(Boolean))].sort();
  $('#main').innerHTML = `<h1 class="pg">Follow-ups</h1><p class="pgsub">Open follow-ups from calls, visits, leads, enquiries and low feedback scores. The person assigned gets a WhatsApp reminder at the follow-up time.</p>
    <div class="toolbar"><div class="seg"><button data-m="1" class="${FUmine ? 'on' : ''}">Mine</button><button data-m="0" class="${FUmine ? '' : 'on'}">Everyone</button></div>
      <input type="search" id="fuq" placeholder="Search customer, lead, enquiry, contact, notes" value="${esc(FUF.q)}">
      ${drBox('fud', FUF, DR_DUE, 'Due date')}
      <select id="fut">${opts([['', 'All types'], ...types.map(x => [x, (ACT_IC[x] || '') + ' ' + x.charAt(0).toUpperCase() + x.slice(1)])], FUF.type, null)}</select>
      <button class="btn sm sec" id="fuClr" title="Clear the search and filters">✕ Clear</button><span class="small muted" id="fucnt"></span>
      <span class="sp"></span>${canEdit() ? '<button class="btn" id="fuNew">+ Log activity</button>' : ''}</div><div id="fuBody"></div>`;
  const draw = () => { const q = norm(FUF.q).trim();
    const list = rows.filter(a => (!FUF.type || a.type === FUF.type) && inDr(FUF, a.follow_up_at)
      && (!q || norm([a.enq_ref, a.enq_company, a.customer, a.card_code, a.lead_company, a.subject, a.notes, a.contact, staffName(a.owner_email)].join(' ')).includes(q)));
    $('#fucnt').textContent = `${list.length} of ${rows.length}`;
    $('#fuBody').innerHTML = `${groups.map(([l, f]) => { const g = list.filter(f); return g.length ? `<div class="card"><h2>${l} <span class="chip ${l === 'Overdue' ? 'bad' : l === 'Today' ? 'warn' : ''}">${g.length}</span></h2>
      <table><tr><th>Due</th><th>Customer / lead / enquiry</th><th>What</th><th>Assigned to</th><th></th></tr>${g.map(a => `<tr><td class="nowrap">${fuWhen(a)}${a.reminded_at ? `<div class="small muted" title="${esc(a.remind_result || '')}">⏰ ${String(a.remind_result || '').startsWith('✓') ? 'reminded' : 'reminder failed'}</div>` : ''}</td>
      <td>${a.enquiry_id ? `<a href="#/enq?id=${a.enquiry_id}">${esc(a.enq_ref || 'Enquiry')}</a> <span class="chip info">enquiry</span><div class="small">${esc(a.enq_company || '')}</div>` : a.card_code ? `<a href="#/c/${encodeURIComponent(a.card_code)}">${esc(a.customer || a.card_code)}</a>` : a.lead_id ? `<a href="#/leads?id=${a.lead_id}">${esc(a.lead_company || 'Lead')}</a> <span class="chip">lead</span>` : ''}</td>
      <td>${a.type === 'visit' && /^Office visit/.test(a.subject || '') ? '🏢' : ACT_IC[a.type] || ''} <b>${esc(a.subject)}</b>${a.notes ? `<div class="small muted" style="white-space:pre-line">${esc(a.notes.slice(0, 220))}</div>` : ''}</td><td>${esc(staffName(a.owner_email))}</td>
      <td class="nowrap">${canEdit() ? `<button class="btn sm" data-adone="${a.id}">Done</button> <button class="btn sm sec" data-aedit="${a.id}">Edit</button>` : ''}</td></tr>`).join('')}</table></div>` : ''; }).join('') || `<div class="card empty">${rows.length ? 'No follow-ups match the search / filters.' : 'No open follow-ups. 🎉'}</div>`}`;
    bindTimeline($('#fuBody'), viewFollowups, rows); };
  $$('[data-m]').forEach(b => b.onclick = () => { FUmine = b.dataset.m === '1'; viewFollowups(); });
  $('#fuq').oninput = () => { FUF.q = $('#fuq').value; draw(); }; $('#fut').onchange = () => { FUF.type = $('#fut').value; draw(); }; drBind('fud', FUF, draw);
  $('#fuClr').onclick = () => { Object.assign(FUF, { q: '', type: '', dr: '', from: '', to: '' }); viewFollowups(); };
  draw();
  if ($('#fuNew')) $('#fuNew').onclick = () => activityModal({}, viewFollowups);
}

/* ================================================================= ENQUIRIES (purchase requests) */
const ENQ_L = { received: 'Enquiry received', quoted: 'Quote shared', rejected: 'Regret', order_received: 'Order received', bp_created: 'BP created' };
const ENQ_C = { received: 'info', quoted: 'warn', rejected: 'bad', order_received: 'ok', bp_created: 'ok' };
const ENQ_OPEN = ['received', 'quoted'];
const UNITS = ['MT', 'Kg', 'Nos', 'Sheets', 'Coils', 'Mtr'];
const itemsText = items => (items || []).map(x => [x.product, x.grade, x.size, x.qty ? `${x.qty} ${x.unit}` : ''].filter(Boolean).join(' ')).join('; ');
// SAP check result box (leads + enquiries)
function sapBox(r) {
  if (!r) return '';
  const link = c => `<a href="#/c/${encodeURIComponent(c)}" target="_blank">${esc(r.name || c)} (${esc(c)})</a>`;
  const main = r.status === 'existing' ? `<div class="banner ok" style="margin:0">✅ <b>Existing SAP customer:</b> ${link(r.code)} — matched by ${esc(r.basis)}</div>`
    : r.status === 'possible' ? `<div class="banner warn" style="margin:0">⚠️ <b>Possibly an SAP customer:</b> ${link(r.suggest)} — ${esc(r.basis)}. Check before treating as new.</div>`
    : `<div class="banner" style="margin:0">🆕 <b>New customer</b> — not found in SAP by GSTIN, name, address, phone or email.</div>`;
  const dup = (r.open_enquiries || []).length ? `<div class="banner warn" style="margin:6px 0 0">Open enquiry already exists: ${r.open_enquiries.map(e => `<a href="#/enq?id=${e.id}" target="_blank">${esc(e.ref)}</a> (${esc(ENQ_L[e.status] || e.status)}, ${esc(staffName(e.owner_email))})`).join(', ')}</div>` : '';
  const lead = (r.leads || []).length ? `<div class="small muted" style="margin-top:6px">In Leads: ${r.leads.map(l => `<a href="#/leads?id=${l.id}" target="_blank">${esc(l.company)}</a>`).join(', ')}</div>` : '';
  return main + dup + lead;
}
const EF = { q: '', status: 'open', owner: '', source: '', dr: '', from: '', to: '' };
async function viewEnquiries() {
  loading();
  const d = await api('/api/crm', { action: 'enq_list' });

  const t = today(), m0 = t.slice(0, 7);
  const rows0 = d.rows;
  const open = rows0.filter(e => ENQ_OPEN.includes(e.status));
  const inM = v => v && d10(v).slice(0, 7) === m0;
  const k = { open: open.length, today: rows0.filter(e => d10(e.enq_date) === t).length, quoted: rows0.filter(e => e.status === 'quoted').length,
    ordersM: rows0.filter(e => ['order_received', 'bp_created'].includes(e.status) && inM(e.order_at || e.updated_at)).length,
    awaitBp: rows0.filter(e => e.status === 'order_received').length, rejM: rows0.filter(e => e.status === 'rejected' && inM(e.updated_at)).length,
    overdue: open.filter(e => e.next_follow && new Date(e.next_follow) < new Date()).length, noFollow: open.filter(e => !e.next_follow).length,
    mt: open.reduce((a, e) => a + num(e.total_qty), 0) };
  $('#main').innerHTML = `<h1 class="pg">Enquiries</h1><p class="pgsub">Purchase enquiries. Stages: <b>Enquiry received → Quote shared / Rejected → Order received → BP created</b> (BP created is set automatically when the customer appears in SAP). Transfer an enquiry from the form — the new owner gets a WhatsApp message.</p>
    <div class="kpis">
      <div class="kpi"><div class="l">Open enquiries</div><div class="v">${k.open}</div><div class="s">${Math.round(k.mt).toLocaleString('en-IN')} MT · ${k.today} received today</div></div>
      <div class="kpi"><div class="l">Quote shared</div><div class="v">${k.quoted}</div><div class="s">waiting for the order</div></div>
      <div class="kpi"><div class="l">Orders this month</div><div class="v">${k.ordersM}</div><div class="s">${k.rejM} rejected this month</div></div>
      <div class="kpi ${k.awaitBp ? 'alert' : ''}"><div class="l">Awaiting BP in SAP</div><div class="v">${k.awaitBp}</div><div class="s">order received, customer not in SAP yet</div></div>
      <div class="kpi ${k.overdue ? 'alert' : ''}"><div class="l">Follow-up overdue</div><div class="v">${k.overdue}</div><div class="s">${k.noFollow} open with no follow-up set</div></div></div>
    <div class="toolbar"><input type="search" id="eq" placeholder="Search ref, company, contact, phone, product" value="${esc(EF.q)}">
      <select id="es">${opts([['open', 'Open (received / quote shared)'], ['all', 'All stages'], ...d.statuses.map(x => [x, ENQ_L[x]])], EF.status, null)}</select>
      <select id="eo">${opts([[S.me.key, 'My enquiries'], ...S.meta.staff.filter(x => x.email !== S.me.key).map(x => [x.email, x.name || x.email])], EF.owner, 'All owners')}</select>
      <select id="esr">${opts([...new Set([...d.sources, ...d.rows.map(r => r.source).filter(Boolean)])], EF.source, 'All mediums')}</select>
      ${drBox('ed', EF, DR_PAST, 'Enquiry date')}<button class="btn sm sec" id="eClr" title="Clear the search and filters">✕ Clear</button><span class="small muted" id="ecnt"></span>
      <span class="sp"></span>${isAdmin() ? '<button class="btn sec" id="eImp" title="Record past enquiries from mail, website, Google Ads and WhatsApp">⤓ Import past enquiries</button>' : ''}${canEdit() ? '<button class="btn sec" id="eOcr" title="Read a PDF or photo of the customer\'s requirement (RFQ, BOM, PO, handwritten note, WhatsApp screenshot)">📄 From PDF / photo</button><input type="file" id="eOcrF" accept="application/pdf,image/*" hidden><button class="btn" id="eNew">+ New enquiry</button>' : ''}<button class="btn sec" id="eX">Export Excel</button></div>
    <div class="tw" id="eT"></div>`;
  let shown = [];
  const draw = () => {
    const q = norm(EF.q).trim();
    shown = rows0.filter(e => (EF.status === 'all' || (EF.status === 'open' ? ENQ_OPEN.includes(e.status) : e.status === EF.status))
      && (!EF.owner || e.owner_email === EF.owner) && (!EF.source || e.source === EF.source) && inDr(EF, e.enq_date)
      && (!q || [e.ref, e.company, e.contact, e.phone, e.city, e.gstin, itemsText(e.items), e.sap_name].some(v => norm(v).includes(q))));
    $('#ecnt').textContent = `${shown.length} enquir${shown.length === 1 ? 'y' : 'ies'}`;
    $('#eT').innerHTML = shown.length ? `<table><tr><th>Ref / date</th><th>Name</th><th>Mobile</th><th>Email</th><th>Requirement</th><th>Medium</th><th>Source</th><th title="The mailbox the enquiry mail came into">Mailbox</th><th>Owner</th><th>Stage</th><th>Notes</th><th>Next follow-up</th></tr>
      ${shown.map(e => { const od = e.next_follow && new Date(e.next_follow) < new Date(); return `<tr class="click" data-enq="${e.id}">
        <td class="nowrap"><b>${esc(e.ref)}</b><div class="small muted">${fdate(e.enq_date)}</div><div class="small muted" title="${e.mail_at ? 'Time the customer\'s mail reached our inbox' : 'Time the enquiry was entered in the CRM'}">${(() => { const t = e.mail_at || e.created_at; if (!t) return '';
          const d = new Date(t), tm = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }), same = d.toDateString() === new Date(e.enq_date).toDateString();
          return (e.mail_at ? '📧 ' : '🕒 ') + (same ? tm : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) + ', ' + tm); })()}</div></td>
        <td><b>${esc(e.company)}</b><div class="small muted">${esc([e.contact, e.city].filter(Boolean).join(' · '))}</div>
          <div class="small">${e.sap_status === 'existing' ? `<span class="chip ok">SAP ${esc(e.card_code)}</span>` : e.sap_status === 'possible' ? `<span class="chip warn">Check SAP: ${esc(e.suggest_code)}</span>` : '<span class="chip info">New customer</span>'}</div></td>
        <td class="small nowrap">${e.phone ? esc(e.phone.replace(/^91(?=\d{10}$)/, '')) : '<span class="muted">—</span>'}${canEdit() && e.phone && e.sap_status !== 'existing' ? `<div><button class="btn sm sec" data-kyc="${e.id}" title="Send the ledger form link to this customer on WhatsApp (WATI)">💬 Ledger form</button></div>` : ''}</td>
        <td class="small" style="max-width:180px;word-break:break-all">${esc(e.email || '') || '<span class="muted">—</span>'}</td>
        <td class="small" style="max-width:260px">${esc(itemsText(e.items))}${e.total_qty ? `<div class="muted">${num(e.total_qty).toLocaleString('en-IN')} MT</div>` : ''}</td>
        <td class="small">${esc(e.source || '')}</td><td class="small">${esc(staffName(e.first_owner || e.owner_email))}</td>
        <td class="small nowrap">${e.mailbox ? `<span class="chip ${/^info@/i.test(e.mailbox) ? 'info' : 'warn'}" title="${esc(e.mailbox)}">${esc(e.mailbox.split('@')[0])}@</span>` : '<span class="muted">—</span>'}</td><td class="small">${e.transfers ? `<b>${esc(staffName(e.owner_email))}</b>${e.transfers > 1 ? ` <span class="muted" title="transferred ${e.transfers} times">↪${e.transfers}</span>` : ''}` : '<span class="muted">—</span>'}</td>
        <td><span class="chip ${ENQ_C[e.status]}">${ENQ_L[e.status] || e.status}</span>${e.status === 'bp_created' ? `<div class="small"><a href="#/c/${encodeURIComponent(e.card_code)}">${esc(e.card_code)}</a></div>` : ''}
          ${canEdit() && ENQ_OPEN.includes(e.status) ? `<div style="margin-top:3px"><button class="btn sm sec" data-rg="${e.id}" title="Regret this enquiry and tell the customer by mail / WhatsApp">🙏 Regret</button></div>` : ''}
          ${e.status === 'order_received' ? '<div class="small muted">awaiting BP</div>' : ''}${e.status === 'rejected' ? `<div class="small muted">${esc(e.lost_reason || '')}</div>` : ''}${e.quote_value && e.status === 'quoted' ? `<div class="small muted">${inrShort(e.quote_value)}</div>` : ''}</td>
        <td style="text-align:center">${noteBtn('enq', e.id, e.has_note)}${e.note_text ? `<div class="small muted" style="max-width:150px;margin:3px auto 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.note_text)}">${esc(e.note_text)}</div>` : ''}</td>
        <td class="nowrap small">${e.next_follow ? `<span class="chip ${od ? 'bad' : 'info'}">${fdt(e.next_follow)}</span>` : (ENQ_OPEN.includes(e.status) ? '<span class="muted">not set</span>' : '')}</td></tr>`; }).join('')}</table>`
      : '<div class="card empty">No enquiries here yet.</div>';
    $$('[data-enq]').forEach(r => r.onclick = () => enquiryModal(+r.dataset.enq, d));
    bindNoteBtns(() => viewEnquiries());
    $$('[data-rg]').forEach(b => b.onclick = async ev => { ev.stopPropagation(); await enquiryModal(+b.dataset.rg, d);
      if ($('#eRg')) $('#eRg').click(); else if ($('#eS')) { $('#eS').value = 'rejected'; $('#eS').dispatchEvent(new Event('change')); }
      if ($('#eRgM') && !$('#eRgM').disabled && $('#eE').value.trim()) { $('#eRgM').checked = true; $('#eRgM').onchange(); }
      if ($('#eRgW') && !$('#eRgW').disabled && $('#eM').value.trim()) { $('#eRgW').checked = true; $('#eRgW').onchange(); } });
    $$('[data-kyc]').forEach(btn => btn.onclick = ev => { ev.stopPropagation(); const e = rows0.find(x => x.id === +btn.dataset.kyc);
      inviteKyc({ company: e.company, contact_person: e.contact, phone: e.phone, email: e.email, lead_id: e.lead_id || undefined, waOnly: !e.email }); });
  };
  $('#eq').oninput = e => { EF.q = e.target.value; draw(); };
  $('#es').onchange = e => { EF.status = e.target.value; draw(); };
  $('#eo').onchange = e => { EF.owner = e.target.value; draw(); };
  $('#esr').onchange = e => { EF.source = e.target.value; draw(); };
  drBind('ed', EF, draw); $('#eClr').onclick = () => { Object.assign(EF, { q: '', status: 'open', owner: '', source: '', dr: '', from: '', to: '' }); viewEnquiries(); };
  if ($('#eNew')) $('#eNew').onclick = () => enquiryModal(null, d);
  if ($('#eOcr')) { $('#eOcr').onclick = () => $('#eOcrF').click(); $('#eOcrF').onchange = () => { const f = $('#eOcrF').files[0]; $('#eOcrF').value = ''; if (f) enquiryFromFile(f, d); }; }
  if ($('#eImp')) $('#eImp').onclick = async () => {
    const days = prompt('Record enquiries (and their leads) that came in by mail, website, Google Ads and WhatsApp in the last how many days?\n(Ones already on this screen are not repeated.)', '30');
    if (!days) return;
    const btn = $('#eImp'); btn.disabled = true; btn.textContent = 'Importing…';
    try {
      let tot = { added: 0, updated: 0, leads: 0 }, r;
      do { r = await api('/api/crm', { action: 'enq_import', days: Number(days) }); tot.added += r.added; tot.updated += r.updated; tot.leads += r.leads_added || 0; } while (r.more);
      toast(`${tot.added} enquiries added${tot.updated ? `, ${tot.updated} added to open ones` : ''}${tot.leads ? `, ${tot.leads} leads opened` : ''}`, 6000);
      viewEnquiries();
    } catch (e) { toast(e.message, 6000); btn.disabled = false; btn.textContent = '⤓ Import past enquiries'; }
  };
  $('#eX').onclick = () => downloadXlsx(`BSC-enquiries-${today()}.xlsx`, 'Enquiries', [
    { h: 'Ref', k: 'ref', w: 13 }, { h: 'Date', k: 'enq_date', fmt: 'date', w: 12 }, { h: 'Company', k: 'company', w: 32 }, { h: 'Contact', k: 'contact', w: 18 },
    { h: 'Mobile', k: 'phone', w: 13 }, { h: 'Email', k: 'email', w: 24 }, { h: 'City', k: 'city', w: 13 }, { h: 'GSTIN', k: 'gstin', w: 17 },
    { h: 'SAP', v: r => r.sap_status === 'existing' ? 'Existing ' + r.card_code : r.sap_status === 'possible' ? 'Check ' + r.suggest_code : 'New', w: 16 },
    { h: 'Requirement', v: r => itemsText(r.items), w: 44 }, { h: 'Qty (MT)', k: 'total_qty', fmt: 'num', total: true, w: 10 }, { h: 'Medium', k: 'source', w: 18 }, { h: 'Mailbox', v: r => r.mailbox || '', w: 22 },
    { h: 'Source', v: r => staffName(r.first_owner || r.owner_email), w: 20 }, { h: 'Owner', v: r => r.transfers ? staffName(r.owner_email) : '', w: 20 }, { h: 'Stage', v: r => ENQ_L[r.status], w: 16 }, { h: 'Quote (₹)', k: 'quote_value', fmt: 'inr', w: 14 },
    { h: 'Regret reason', v: r => [r.lost_reason, r.reject_note].filter(Boolean).join(' – '), w: 24 }, { h: 'PO ref', k: 'po_ref', w: 14 }, { h: 'Order date', k: 'order_at', fmt: 'date', w: 12 },
    { h: 'BP created', k: 'bp_at', fmt: 'date', w: 12 }, { h: 'SAP code', k: 'card_code', w: 11 }, { h: 'Next follow-up', v: r => r.next_follow ? fdt(r.next_follow) : '', w: 18 }], shown,
    `Bharat Steel (Chennai) Pvt. Ltd. — Enquiries — ${fdate(today())}`);
  draw();
  const focus = S.hq.get('id'); if (focus) enquiryModal(+focus, d);
}
/* ================================================================= QUOTATION
   Quotations made in the CRM (from an enquiry, from a customer's PDF / photo, or blank), lines matched to the SAP item master,
   PDF on the letterhead, sent by email / WhatsApp; plus quotes entered by hand on an enquiry. */
// feedback comment, with the English translation under it when the customer wrote / spoke in another language
const fbComment = r => `${esc(r.comment || '')}${r.comment_en ? `<div class="small" style="color:#01578C">🌐 ${r.comment_lang ? esc(r.comment_lang) + ' → ' : ''}English: ${esc(r.comment_en)}</div>` : ''}`;
const QT_L = { draft: 'Draft', sent: 'Sent', accepted: 'Converted', rejected: 'Not converted', expired: 'Expired', superseded: 'Revised' };
const QT_C = { draft: '', sent: 'info', accepted: 'ok', rejected: 'bad', expired: 'warn', superseded: '' };
let QF = { stage: 'all', owner: '', q: '', dr: '', from: '', to: '' };
const inr2 = v => '₹' + (Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// SAP Sales Order paste file: the item lines in the exact column order of BSC's SO Contents tab
// (Item No. · Item Description · Free Text · Form · Quantity · Nos · RATE · Freight · In Stock · Tax Code · Unit Price).
// One sheet with SAP's headers on row 1 (SAP validates the headers before pasting).
// BSC SAP Sales Order Contents grid: the exact headers, in order, from SAP (sap_so_headers.xlsx, 8 Dec 2026), and the values SAP puts in a blank row
const SAP_SO_ALL = ["Item No.", "Item Description", "Free Text", "Form", "Quantity", "Nos", "RATE", "Freight", "In Stock", "Tax Code", "Unit Price", "Freight 1", "Freight 1 Cost", "Freight 1 (LC)", "Freight 1 Tax Code", "Freight 1 Tax (LC)", "Freight 2", "Freight 2 Cost", "Freight 2 (LC)", "Freight 2 Tax Code", "Freight 2 Tax (LC)", "Freight 3", "Freight 3 Cost", "Freight 3 (LC)", "Freight 3 Tax Code", "Freight 3 Tax (LC)", "Item Description Received", "Length", "Address", "Production Required Quantity", "Process Unit", "Exceed Prod Qty Required", "Allow Procmnt. Doc.", "Production Required", "Arrived Date", "Assessable Value (INR)", "Attachemnt 1", "Attachment 2", "Avb Qty", "Bal Qty", "Base DocEntry", "BaseLine", "Batch Number", "BatchNo", "BI-M DATE", "Bi-Monthly", "Blanket Agreement No.", "ChalnNo", "CNDNDATE", "Coating", "COGS Distr. Rule", "CoilNo", "Container Packing Number", "Country/Region of Origin", "CreditNoteAddonLineNum", "CustCode", "CustName", "Customer PartNo", "DC Quantity", "Dia", "Distr. Rule", "Distribute Freight", "Distributor Charges", "Dn2", "DN2D", "DnReceived", "DnReceivedd", "EL", "Freight4 OtherCharges", "Grade", "Item", "Grade_Diff", "Head Freight1", "Head Freight2", "Head Freight3", "Head Freight4", "Head Freight5", "Head Freight6", "Head Freight7", "Head Freight8", "Head Freight9", "Heat No", "Invoice Doc Number", "Invoice DocEntry Number", "Item Grade", "ItemGroup", "Items per Unit", "JBCode", "Job Work DocNumber", "Length", "Length", "Length1", "Line Level Remarks", "Loc.", "M1 DATE", "M2 DATE", "M3 DATE", "Material Price PMT", "Mill", "MillCode", "MillName", "Monthly 1", "Monthly 2", "Monthly 3", "Monthly Discount", "Mother Coil", "MOU", "MOU Number", "No of Packets", "No of Pices/Packet", "Old_Material", "Packing Slip Number", "PcPerPkt", "Pcs", "PKTS", "Plant", "Price", "Price after Discount", "Price Discount", "QTRLY DATE", "Quantity", "Quarterly", "Quarterly", "Quaterly Discount", "Rate Master Flag", "Reason", "Rebate-Quarterly", "Rebate -Half yearly", "Rebate As Per Invoice", "Rebate Bi-Monthly 1", "Rebate Bimonthly 1", "Rebate Bimonthly 2", "Rebate Bimonthly 3", "Rebate Monthly 2", "Rebate MOnthly 3", "Rebate Monthly1", "Rebate Quarterlt 1", "Rebate Quarterlt 2", "Rebate quarterlt 3", "Rebate Yearly", "Remarks", "Remarks", "Sch Pcs", "Schedule BaseEntry", "Schedule BaseNum", "SchQty", "Series Name", "Shed No", "Source", "Specification", "SpecNo", "Status", "SubBtch", "Tax Rate", "Thick", "Thickness", "Total (LC)", "TransBrokerCost", "Type", "Unit Price", "UnitWt", "UOM", "UoM Code", "UTS", "Vendor Code", "Vendor Name", "VSPCNDATE1", "VSPCNREC_1", "VSPCNREC_2", "VSPCNREC_3", "VSPCNREC_4", "VSPCNREC_5", "Weigh Indicator Line Number", "Weigh Indicator Number", "Weighment Qty", "Weightment Diff", "WheelsIndiaStatus", "WhsCode", "Whse", "Width", "Width", "Yearly", "YEARLY DATE", "YS", "NCO", "WI Process"];
const SAP_SO_DEFAULT = [null, null, null, null, null, 0, 0, 0, null, null, null, null, 0, null, null, null, null, 0, null, null, null, null, 0, null, null, null, null, null, null, null, "Coil to Slitted Coil", "No", "N", "No", null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, 0, null, null, null, null, null, 0, null, null, null, 0, 0, 0, 0, 0, 0, 0, 0, 0, null, null, null, null, null, 0, null, null, null, null, null, null, null, null, null, null, 0, null, null, null, null, null, null, 0, null, "RINL STRL", null, null, null, null, null, null, null, null, null, 0, null, 0, null, null, null, null, 0, null, null, 0, 0, 0, 0, null, null, null, null, null, null, null, null, null, 0, null, null, null, null, null, null, null, null, null, null, null, "PENDING", null, null, null, null, null, 0, null, 0, null, null, null, null, null, null, null, 0, 0, 0, 0, 0, null, null, null, null, null, null, null, null, null, null, null, null, null, null];
const SAP_SO_COLS = SAP_SO_ALL;
async function sapSoXlsx(q) {
  // never build the SAP file with an old copy of the CRM: if a newer version is out, reload first (the quotation is already saved)
  if (await checkVersion()) { toast('The CRM was just updated — reloading. Click ⤓ SAP SO Excel again after it opens.', 6000); setTimeout(() => { try { localStorage.removeItem(DRAFT_KEY); } catch {} location.reload(); }, 1500); return; }
  const lines = (q.lines || []).filter(l => (l.description || '').trim() || l.item_code).map(l => ({ ...l }));
  if (!lines.length) return toast('No item lines to export');
  // SAP drops a pasted line that has no Item No. — link hand-typed lines to the SAP item with exactly that name, and stop if any is still unlinked
  const loose = lines.filter(l => !l.item_code);
  if (loose.length) {
    try { const m = (await api('/api/crm', { action: 'item_exact', names: loose.map(l => l.description.trim()) })).codes; loose.forEach(l => { const c = m[l.description.trim()]; if (c) l.item_code = c; }); } catch { /* keep as is */ }
    const still = lines.map((l, i) => [i + 1, l]).filter(([, l]) => !l.item_code);
    if (still.length && !await new Promise(ok => {
      const prev = $('#modalRoot').innerHTML, back = () => { const bg = document.getElementById('soWarn'); if (bg) bg.remove(); };
      document.body.insertAdjacentHTML('beforeend', `<div id="soWarn" class="modal-bg" style="z-index:10000"><div class="modal"><h2>${still.length} of ${lines.length} line${lines.length === 1 ? '' : 's'} will NOT go into SAP</h2>
        <p class="small">SAP skips a line that has no <b>Item No.</b> These lines were typed by hand and are not linked to a SAP item:</p>
        <ul class="small">${still.map(([n, l]) => `<li>Line ${n}: <b>${esc(l.description)}</b></li>`).join('')}</ul>
        <p class="small">Edit the quotation, click the item box on that line and pick the item from the SAP list, then download again.</p>
        <div class="acts"><button class="btn sec" id="soAny">Download anyway</button><span class="sp"></span><button class="btn" id="soFix">OK, I'll fix the lines</button></div></div></div>`);
      document.getElementById('soAny').onclick = () => { back(); ok(true); }; document.getElementById('soFix').onclick = () => { back(); ok(false); };
    })) return;
  }
  const net = l => { const r = num(l.rate), d = num(l.disc); return d ? Math.round(r * (1 - d / 100) * 100) / 100 : r; };
  // Filled the way BSC's own SOs are filled (checked against 300 recent SO lines, Dec 2026):
  //   Tax Code CSGST18 in Tamil Nadu / IGST18 outside; Whse 11 (Chennai Warehouse); MOU, Item Grade, Thickness, Width, Length from the SAP item master;
  //   Form only from SAP's own list. Every other column keeps the value SAP puts in a blank row.
  const codes = [...new Set(lines.map(l => l.item_code).filter(Boolean))];
  const IT = codes.length ? (await api('/api/crm', { action: 'quote_sap_items', codes })).items : {};
  const noForm = lines.map((l, i) => [i + 1, l]).filter(([, l]) => l.item_code && !QFORMS.includes(l.form) && !sapForm((IT[l.item_code] || {}).form_type));
  if (noForm.length && !await new Promise(ok => {
    document.body.insertAdjacentHTML('beforeend', `<div id="soWarn" class="modal-bg" style="z-index:10000"><div class="modal"><h2>Form is not picked on ${noForm.length} line${noForm.length === 1 ? '' : 's'}</h2>
      <p class="small">SAP needs the <b>Form</b> (Std/Full Length, Cut to Length, Coil, Sheet/Plate…) on every sales order line, and the SAP item master has none for:</p>
      <ul class="small">${noForm.map(([n, l]) => `<li>Line ${n}: <b>${esc(l.description || l.item_code)}</b></li>`).join('')}</ul>
      <p class="small">Edit the quotation, pick the Form on those lines and download again.</p>
      <div class="acts"><button class="btn sec" id="soAny">Download anyway</button><span class="sp"></span><button class="btn" id="soFix">OK, I'll pick the Form</button></div></div></div>`);
    const back = () => document.getElementById('soWarn')?.remove();
    document.getElementById('soAny').onclick = () => { back(); ok(true); }; document.getElementById('soFix').onclick = () => { back(); ok(false); };
  })) return;
  const gst = num(q.gst_pct ?? 18), tn = /tamil|^\s*tn\s*$/i.test(q.state || '') || /^33/.test(q.gstin || '') || (!q.state && !q.gstin);
  const taxCode = (tn ? 'CSGST' : 'IGST') + (Number.isInteger(gst) ? gst : String(gst));
  const at = h => SAP_SO_COLS.reduce((a, x, i) => (x === h ? a.concat(i) : a), []);
  const put = (r, h, v) => at(h).forEach(i => { r[i] = v; });
  const n0 = v => v == null || v === '' || !num(v) ? null : num(v);
  const MOUS = ['JSW H.R.COIL', 'OTHERS', 'RINL ROUNDS', 'RINL STRL', 'RINL TMT', 'SAIL H.R.PLATE', 'SAIL HR COIL', 'SAIL P.M.PLATE', 'SAIL STRUCTURAL', 'SAIL TMT', 'TATA', 'TENDER', 'TMT-EQR', 'NMDC'];
  const row = l => { const r = SAP_SO_DEFAULT.slice(), has = v => v !== '' && v != null, it = IT[l.item_code] || {};
    const one = (h, val) => { const i = SAP_SO_COLS.indexOf(h); if (i >= 0) r[i] = val; };   // first column with that header
    one('Item No.', l.item_code || ''); one('Item Description', l.description || ''); one('Free Text', l.ftext || ''); one('Form', QFORMS.includes(l.form) ? l.form : sapForm(it.form_type)); one('FormType', it.form_type || '');
    const kg = /^kgs?$/i.test(l.uom || ''), k = kg ? 1000 : 1;   // SAP sells per MT: a Kg line goes in as tonnes at the per-MT rate
    one('Quantity', has(l.qty) ? Math.round(num(qtyText(l.qty)) / k * 1000) / 1000 : null); one('Nos', has(l.nos) ? num(l.nos) : 0);
    put(r, 'RATE', has(l.rate) ? num(l.rate) * k : 0); one('Unit Price', has(l.rate) ? Math.round(net(l) * k * 100) / 100 : null);
    one('Tax Code', taxCode); one('Whse', '11'); put(r, 'WhsCode', '11');
    // what SAP itself puts on a filled item line (a blank row has 0 / empty, which SAP rejects for a real item)
    one('Items per Unit', 1); one('UoM Code', 'Manual'); one('Distribute Freight', 'Yes'); one('Loc.', 'Chennai');
    put(r, 'MOU', MOUS.includes(String(it.mou || '').trim()) ? String(it.mou).trim() : '');
    put(r, 'Item Grade', it.grade || ''); put(r, 'Thickness', n0(it.thick)); put(r, 'Width', n0(it.width));
    const cut = String(l.ftext || '').match(/^\s*x?\s*(\d{3,5})\b/i);   // free text "X6300" = cut length
    put(r, 'Length', cut ? Number(cut[1]) : n0(it.length));
    return r; };
  // The download IS BSC's own SAP SO template (public/templates/sap_so_headers.xlsx, exported from SAP): its header row stays as it is
  // and the lines go underneath, in the template's column order. To follow a new SAP layout, replace that file — nothing else changes.
  const X = await excel(); let wb = new X.Workbook(), ws = null;
  try { const t = await fetch('/templates/sap_so_headers.xlsx?t=' + Date.now(), { cache: 'no-store' }); if (!t.ok) throw new Error(t.status); await wb.xlsx.load(await t.arrayBuffer()); ws = wb.worksheets[0]; }
  catch { wb = new X.Workbook(); ws = wb.addWorksheet('Sheet1'); ws.getRow(1).values = SAP_SO_COLS; }
  const HDR = []; ws.getRow(1).eachCell({ includeEmpty: true }, (c, n) => { HDR[n - 1] = c.value == null ? '' : String(c.value).trim(); });
  // template column → the same header in the CRM's list (2nd "Quantity" in the template ↔ 2nd "Quantity" in the list, and so on)
  const seen = {}, src = HDR.map(h => { const k = seen[h] = (seen[h] || 0) + 1; let i = -1; for (let n = 0, j = 0; n < k; n++) { i = SAP_SO_COLS.indexOf(h, j); if (i < 0) break; j = i + 1; } return h ? i : -1; });
  const unknown = HDR.filter((h, i) => h && src[i] < 0);
  if (unknown.length) console.warn('SAP SO template columns the CRM does not fill:', unknown);
  lines.forEach((l, k) => { const full = row(l), out = src.map(i => (i >= 0 ? full[i] : null)); ws.getRow(k + 2).values = out; });
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `${(q.ref || 'quotation').replace(/[^\w.-]+/g, '-')} SAP SO lines.xlsx`; document.body.appendChild(a); a.click(); a.remove();
  const miss = lines.filter(l => !l.item_code).length;
  toast(miss ? `Downloaded — ${miss} line${miss === 1 ? ' is' : 's are'} not linked to a SAP item (Item No. empty); pick the SAP item before pasting.` : `Downloaded — ${SAP_SO_COLS.length} SO columns with headers. Copy from A1 to the last row and paste into the SO`, 7000);
}

// GSTIN box -> company name and address. f: { g, company, address, city, state, pincode } = input selectors.
// Fills empty fields at once; when the form already has different values, offers "Use GST details" to replace them.
function gstAuto(f) {
  // GSTIN → company details from the GST portal only (no matching against existing SAP customers or earlier records). GST portal data (fetched once, then remembered) fills the form; SAP is only shown as a link, never used to fill.
  const gi = $(f.g); if (!gi) return;
  let box = gi.parentElement.querySelector('.gstinfo');
  if (!box) { box = document.createElement('div'); box.className = 'small gstinfo'; box.style.marginTop = '3px'; gi.insertAdjacentElement('afterend', box); }
  let last = '', R = null;
  const set = (k, val, force) => { const el = f[k] && $(f[k]); if (!el || !val) return false;
    if (force || !el.value.trim() || k === 'state') { if (el.value !== val) { el.value = val; el.dispatchEvent(new Event('input')); } return true; } return false; };
  const fillGst = (x, force) => {   // from the GST portal: official name and registered address
    set('company', x.legal_name || x.trade_name, force); set('address', x.address || x.full_address, force); set('city', x.city || x.district, force);
    set('state', x.state || R?.state, true); set('pincode', x.pincode, force);
  };
  const show = () => {
    const x = R.gst, sp = R.sap, ow = R.own;
    box.innerHTML = [
      x ? `<span class="chip ${/active/i.test(x.status || '') ? 'ok' : 'bad'}">GST ${esc(x.status || '?')}</span> <b>${esc(x.legal_name || x.trade_name || '')}</b>${x.trade_name && x.trade_name !== x.legal_name ? ` · trade name ${esc(x.trade_name)}` : ''}${x.constitution ? ` · ${esc(x.constitution)}` : ''}` : '',
      `<a href="#" class="gstfetch">🔎 ${x ? 'Fetch again' : 'Fetch GST details'}</a>`].filter(Boolean).join('<br>');
    box.querySelector('.gstfetch').onclick = e => { e.preventDefault(); fetchPortal(); };
  };
  const fetchPortal = async () => {   // GST details through Apify (APIFY_TOKEN in Vercel); kept, so each GSTIN is fetched once
    const g = gi.value.toUpperCase().replace(/\s+/g, '');
    const wait = t => `<span class="muted">⏳ Fetching GST details… ${t} (usually 1–2 minutes — keep filling the form)</span>`;
    box.innerHTML = wait('');
    let r; try { r = await api('/api/crm', { action: 'gst_lookup', gstin: g, refresh: true }); } catch (e) { r = { ok: false, error: e.message }; }
    const t0 = Date.now(); let run = r.ok ? r.pending : null;
    while (run && Date.now() - t0 < 360000) {
      await new Promise(ok => setTimeout(ok, 5000));
      if (gi.value.toUpperCase().replace(/\s+/g, '') !== g) return;
      let p2; try { p2 = await api('/api/crm', { action: 'gst_poll', gstin: g, run }); } catch (e) { continue; }
      if (!p2.ok) { r = p2; run = null; break; }
      if (p2.done) { r = { ...r, gst: p2.gst || null, note: p2.note }; run = null; break; }
      run = p2.run || run;
      box.innerHTML = wait(`${Math.round((Date.now() - t0) / 1000)} s${p2.of > 1 ? ` · source ${p2.step} of ${p2.of}` : ''}`);
    }
    if (run) r = { ...r, note: 'GST lookup is slow right now — click "Fetch again" in a minute' };
    if (gi.value.toUpperCase().replace(/\s+/g, '') !== g) return;
    if (!r.ok) { box.innerHTML = `<span class="err">${esc(r.error)}</span> <a href="#" class="gstfetch">Try again</a>`; box.querySelector('.gstfetch').onclick = e => { e.preventDefault(); fetchPortal(); }; return; }
    R = { ...(R || {}), gst: r.gst || R?.gst || null };
    if (r.gst) { fillGst(r.gst, true); show(); box.insertAdjacentHTML('afterbegin', '<span class="chip ok">✓ Details filled from GST records</span><br>'); }
    else { show(); box.insertAdjacentHTML('afterbegin', `<span class="err">${esc(r.note || 'No GST details found')}</span><br>`); }
  };
  const run = async () => {
    const g = gi.value.toUpperCase().replace(/\s+/g, ''); if (gi.value !== g) gi.value = g;
    if (g.length !== 15) { box.innerHTML = g ? '<span class="muted">15 characters</span>' : ''; last = ''; return; }
    if (g === last) return; last = g;
    box.innerHTML = '<span class="muted">⏳ Looking up GSTIN…</span>';
    let r; try { r = await api('/api/crm', { action: 'gst_lookup', gstin: g, online: false }); } catch (e) { box.innerHTML = `<span class="err">${esc(e.message)}</span>`; return; }
    if (gi.value.toUpperCase() !== g) return;
    if (!r.ok) { box.innerHTML = `<span class="err">${esc(r.error)}</span>`; return; }
    R = r; set('state', r.state, true);
    if (r.gst) fillGst(r.gst, false);                       // fetched from the GST portal before: fill straight away
    show();
    if (!r.gst || r.need_address) fetchPortal();   // new GSTIN, or only the name known so far: fetch (the address)                               // new GSTIN: open the portal check straight away
  };
  gi.addEventListener('input', () => { clearTimeout(gi._gt); gi._gt = setTimeout(run, 400); });
  gi.addEventListener('change', run);
}

// Enquiry master: one line per enquiry — date, medium, source, owner, status (enquiry stage → quotation → SAP sales order); totals on top
const MSF = { from: '', to: '', q: '', med: '', own: '', st: '', ty: 'all', vw: 'fun' };
const EM_MED = r => { const s = `${r.source || ''} ${r.lead_channel || ''}`.toLowerCase();
  if (/whatsapp/.test(s)) return 'WhatsApp'; if (/google ads|gads/.test(s)) return 'Google Ads'; if (/website|web\b/.test(s)) return 'Website';
  if (/email|indiamart|mail/.test(s)) return 'Email'; if (/phone|call/.test(s)) return 'Phone'; if (/walk/.test(s)) return 'Walk-in'; if (/visit/.test(s)) return 'Sales visit'; return 'Other'; };
const EM_SRC = r => { const s = r.source || '', d = r.source_detail || '';
  if (/indiamart/i.test(s)) return 'IndiaMART'; if (/website – paid|paid campaign/i.test(s)) return 'Website – paid campaign'; if (/website – organic/i.test(s)) return 'Website – organic';
  if (/google ads/i.test(s)) return 'Google Ads'; const via = d.match(/Via ([^·]+)/i); if (/email/i.test(s)) return via ? via[1].trim() : 'Direct mail';
  if (/whatsapp/i.test(s)) return /ad/i.test(d) || /ad/i.test(s) ? 'WhatsApp ad' : 'WhatsApp'; return s || '—'; };
const EM_ST = r => r.so_num ? 'so' : ['order_received', 'bp_created'].includes(r.status) ? 'order' : r.status === 'rejected' ? 'lost' : (r.quote_status && r.quote_status !== 'draft') || r.status === 'quoted' ? 'quoted' : 'open';
const EM_STL = { open: 'Enquiry received', quoted: 'Quotation sent', order: 'Order received (no SAP SO yet)', so: 'Sales order in SAP', lost: 'Regret / lost' };
const EM_STC = { open: 'info', quoted: 'warn', order: 'ok', so: 'ok', lost: 'bad' };
async function viewMaster() { location.hash = '#/'; }   // the Enquiry master now lives on the Dashboard
// Enquiry master block on the Dashboard, for the dashboard's period
async function masterBlock(el, from, to) {
  el.innerHTML = '<div class="muted small">Loading enquiry master…</div>';
  const d = await api('/api/crm', { action: 'enq_master', from, to });
  d.rows.forEach(r => { r._m = EM_MED(r); r._s = EM_SRC(r); r._st = EM_ST(r); });
  const meds = [...new Set(d.rows.map(r => r._m))].sort();
  let all = false;
  el.innerHTML = `<h2 style="margin:6px 0 4px;font-size:15px">Enquiry master <small class="muted">${fdate(d.from)} – ${fdate(d.to)}</small></h2>
    <p class="small muted" style="margin:0 0 8px">Every enquiry with where it came from, who owns it and how far it got: enquiry → quotation → sales order in SAP (matched from SAP every 15 minutes).${d.pendingLeads ? ` <a href="#/leads">${d.pendingLeads} online lead${d.pendingLeads === 1 ? '' : 's'} waiting for validation</a> are not counted until forwarded.` : ''}</p>
    <div class="toolbar"><input type="search" id="mQ" placeholder="Search company, enquiry, quote, SO" value="${esc(MSF.q)}">
      <select id="mMed">${opts([['', 'All mediums'], ...meds.map(m => [m, m])], MSF.med, null)}</select>
      <select id="mOwn">${opts([['', 'All owners'], ...S.meta.staff.map(x => [x.email, x.name || x.email])], MSF.own, null)}</select>
      <select id="mSt">${opts([['', 'All statuses'], ...Object.entries(EM_STL)], MSF.st, null)}</select>
      <span class="sp"></span><button class="btn sec" id="mX">Export Excel</button></div>
    <div class="card" style="padding:12px 14px;margin-bottom:10px"><div class="toolbar" style="margin:0 0 10px;flex-wrap:wrap;gap:8px"><b>Sales funnel</b>
      <div class="seg" id="mTy">${[['new', 'New customers'], ['exist', 'Existing customers'], ['all', 'Overall']].map(([k, l]) => `<button data-mty="${k}" class="${(MSF.ty || 'all') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="seg" id="mVw">${[['fun', 'Funnel'], ['med', 'By medium']].map(([k, l]) => `<button data-mvw="${k}" class="${(MSF.vw || 'fun') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="sp"></span><span class="small muted">Existing = already a customer in SAP · the list below follows this choice</span></div><div id="mF"></div></div>
    <div class="kpis" id="mK"></div>
    <div class="small muted" id="mN" style="margin:4px 0"></div>
    <div class="tw"><table class="small" id="mL"></table></div><div id="mMore" style="margin:6px 0 14px"></div>`;
  let shown = [];
  const draw = () => {
    if (!$('#mQ')) return; MSF.q = $('#mQ').value; MSF.med = $('#mMed').value; MSF.own = $('#mOwn').value; MSF.st = $('#mSt').value;
    const q = norm(MSF.q);
    const ty = MSF.ty || 'all';
    shown = d.rows.filter(r => (ty === 'all' || (ty === 'exist') === emExisting(r)) && (!q || norm([r.ref, r.company, r.city, r.quote_ref, r.so_num].join(' ')).includes(q)) && (!MSF.med || r._m === MSF.med) && (!MSF.own || r.owner_email === MSF.own) && (!MSF.st || r._st === MSF.st));
    const n = shown.length, quoted = shown.filter(r => ['quoted', 'order', 'so'].includes(r._st) || (r._st === 'lost' && (r.n_quotes || r.quote_value))).length;
    const docs = shown.reduce((a, r) => a + (r.n_quotes || 0), 0), so = shown.filter(r => r.so_num), ord = shown.filter(r => r._st === 'order').length;
    const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '—';
    $('#mK').innerHTML = `<div class="kpi"><div class="l">Enquiries</div><div class="v">${n}</div><div class="s">${shown.filter(r => r._st === 'open').length} not quoted yet</div></div>
      <div class="kpi"><div class="l">Quotations</div><div class="v">${quoted}</div><div class="s">enquiries quoted (${pct(quoted, n)}) · ${docs} quotation PDF${docs === 1 ? '' : 's'}</div></div>
      <div class="kpi"><div class="l">Sales orders (SAP)</div><div class="v">${so.length}</div><div class="s">${inrShort(so.reduce((a, r) => a + num(r.so_total), 0))}${ord ? ` · +${ord} order received, SO not found yet` : ''}</div></div>
      <div class="kpi"><div class="l">Conversion</div><div class="v">${pct(so.length, n)}</div><div class="s">enquiry → SO · ${pct(so.length, quoted)} of quoted</div></div>`;
    (MSF.vw === 'med' ? mediumDraw : funnelDraw)($('#mF'), shown);
    $('#mN').textContent = `${n} enquir${n === 1 ? 'y' : 'ies'}${d.so?.n ? ` · SAP sales orders updated ${fdt(d.so.at)}` : ' · SAP sales orders not received yet (update the SAP script)'}`;
    $('#mL').innerHTML = `<tr><th>Date</th><th>Enquiry</th><th>Customer</th><th>Medium</th><th>Source</th><th>Owner</th><th>Status</th><th>Quotation</th><th>Sales order</th></tr>` + shown.slice(0, all ? 2000 : 25).map(r => `<tr class="click" data-me="${r.id}">
      <td class="nowrap">${fdate(r.enq_date)}</td><td class="nowrap">${esc(r.ref)}</td><td>${esc(r.company || '')}${r.city ? `<div class="muted">${esc(r.city)}</div>` : ''}</td>
      <td>${esc(r._m)}</td><td>${esc(r._s)}</td><td>${esc(staffName(r.owner_email) || '—')}</td>
      <td><span class="chip ${EM_STC[r._st]}">${EM_STL[r._st]}</span>${r._st === 'lost' && r.lost_reason ? `<div class="muted">${esc(r.lost_reason)}</div>` : ''}</td>
      <td class="nowrap">${r.quote_ref ? `${esc(r.quote_ref)} · ${inrShort(r.quote_total)}<div class="muted">${esc(QT_L[r.quote_status] || r.quote_status)}${r.n_quotes > 1 ? ` · ${r.n_quotes} quotes` : ''}</div>` : r.quote_value ? `${inrShort(r.quote_value)}<div class="muted">entered on enquiry</div>` : '<span class="muted">—</span>'}</td>
      <td class="nowrap">${r.so_num ? `<span style="color:var(--ok)">SO ${esc(r.so_num)}</span> · ${inrShort(r.so_total)}<div class="muted">${fdate(r.so_date)}</div>` : '<span class="muted">—</span>'}</td></tr>`).join('');
    $('#mMore').innerHTML = n > 25 ? `<button class="btn sm sec" id="mAll">${all ? 'Show first 25' : `Show all ${n.toLocaleString('en-IN')}`}</button>` : '';
    if ($('#mAll')) $('#mAll').onclick = () => { all = !all; draw(); };
    $$('[data-me]').forEach(t => t.onclick = async () => { const L = await api('/api/crm', { action: 'enq_list' }); enquiryModal(+t.dataset.me, L); });
  };
  ['mQ', 'mMed', 'mOwn', 'mSt'].forEach(id => $('#' + id)[id === 'mQ' ? 'oninput' : 'onchange'] = draw);
  $$('[data-mvw]').forEach(b => b.onclick = () => { MSF.vw = b.dataset.mvw; $$('[data-mvw]').forEach(x => x.classList.toggle('on', x === b)); draw(); });
  $$('[data-mty]').forEach(b => b.onclick = () => { MSF.ty = b.dataset.mty; $$('[data-mty]').forEach(x => x.classList.toggle('on', x === b)); draw(); });
  $('#mX').onclick = () => downloadXlsx(`BSC-enquiry-master-${today()}.xlsx`, 'Enquiry master', [{ h: 'Date', k: 'enq_date', fmt: 'date', w: 12 }, { h: 'Enquiry', k: 'ref', w: 14 },
    { h: 'Customer', k: 'company', w: 30 }, { h: 'City', k: 'city', w: 12 }, { h: 'Customer type', v: r => emExisting(r) ? 'Existing' : 'New', w: 12 }, { h: 'Medium', k: '_m', w: 12 }, { h: 'Source', k: '_s', w: 20 }, { h: 'Owner', v: r => staffName(r.owner_email), w: 18 },
    { h: 'Status', v: r => EM_STL[r._st], w: 24 }, { h: 'Reason', v: r => r._st === 'lost' ? r.lost_reason || '' : '', w: 16 }, { h: 'Quotation', k: 'quote_ref', w: 14 },
    { h: 'Quoted (₹)', v: r => r.quote_total ?? r.quote_value ?? null, fmt: 'inr', total: true, w: 14 }, { h: 'SAP SO', k: 'so_num', w: 10 }, { h: 'SO date', k: 'so_date', fmt: 'date', w: 12 },
    { h: 'SO value (₹)', k: 'so_total', fmt: 'inr', total: true, w: 14 }], shown, `Enquiry master ${fdate(d.from)} – ${fdate(d.to)}`);
  draw();
}

// Conversion: quotations sent → SAP sales order (matched automatically by customer, date and items)
const CV = { from: '', to: '' };
async function viewConversion() {
  loading();
  const d = await api('/api/crm', { action: 'conversion', from: CV.from, to: CV.to });
  CV.from = d.from; CV.to = d.to;
  const R = { won: 'Won (SAP SO)', accepted: 'Converted (marked), no SO yet', lost: 'Lost', open: 'Open' }, RC = { won: 'ok', accepted: 'info', lost: 'bad', open: '' };
  const sum = rows => { const c = k => rows.filter(r => r.result === k), v = a => a.reduce((x, r) => x + num(r.total), 0);
    const won = c('won'), lost = c('lost'), acc = c('accepted');
    return { n: rows.length, val: v(rows), won: won.length, wonVal: won.reduce((x, r) => x + num(r.so_total), 0), acc: acc.length, lost: lost.length, open: c('open').length,
      pct: won.length + lost.length ? Math.round(100 * won.length / (won.length + lost.length)) : null, pctAll: rows.length ? Math.round(100 * won.length / rows.length) : null }; };
  const all = sum(d.rows);
  const group = key => { const m = new Map(); d.rows.forEach(r => { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }); return [...m.entries()]; };
  const tr = (label, x) => `<tr><td>${label}</td><td class="n">${x.n}</td><td class="n">${inrShort(x.val)}</td><td class="n"><b>${x.won}</b></td><td class="n">${inrShort(x.wonVal)}</td><td class="n">${x.acc}</td><td class="n">${x.lost}</td><td class="n">${x.open}</td>
    <td class="n"><b>${x.pct === null ? '—' : x.pct + '%'}</b></td><td class="n">${x.pctAll === null ? '—' : x.pctAll + '%'}</td></tr>`;
  const head = first => `<tr><th>${first}</th><th class="n">Quotes sent</th><th class="n">Value</th><th class="n">Won</th><th class="n">SO value</th><th class="n" title="Marked converted in the CRM, no SAP sales order found yet">Converted, no SO</th><th class="n">Lost</th><th class="n">Open</th><th class="n" title="Won ÷ (won + lost)">Conversion</th><th class="n" title="Won ÷ all quotes sent">Won of sent</th></tr>`;
  const mName = m => new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
  $('#main').innerHTML = `<h1 class="pg">Quotation conversion</h1>
    <p class="pgsub">Every sent quotation is checked against SAP sales orders every 15 minutes. It counts as <b>Won</b> when the same customer has an SO within 45 days of the quote (or 30 days after its validity) that shares at least one item. <b>Lost</b> means rejected, or expired with no SO in that time. New customers are matched once their BP is in SAP.</p>
    ${d.so?.n ? `<p class="small muted" style="margin:-6px 0 10px">SAP sales orders loaded: ${d.so.n.toLocaleString('en-IN')} · updated ${fdt(d.so.at)}</p>` : `<div class="banner warn small" style="margin-bottom:10px"><b>No SAP sales orders received yet.</b> Replace refresh_crm.ps1 on the SAP server with the new version; its next run sends the orders and matching starts.</div>`}
    <div class="toolbar"><label class="small">From <input type="date" id="cvF" value="${esc(d.from)}"></label><label class="small">To <input type="date" id="cvT" value="${esc(d.to)}"></label><button class="btn sec" id="cvGo">Show</button>
      <span class="sp"></span><a class="btn sec" href="#/quotes">← Quotations</a></div>
    <div class="kpis">
      <div class="kpi"><div class="l">Quotes sent</div><div class="v">${all.n}</div><div class="s">${inrShort(all.val)}</div></div>
      <div class="kpi"><div class="l">Won (SAP SO)</div><div class="v">${all.won}</div><div class="s">${inrShort(all.wonVal)} ordered</div></div>
      <div class="kpi"><div class="l">Lost</div><div class="v">${all.lost}</div><div class="s">${all.open} still open · ${all.acc} converted, no SO</div></div>
      <div class="kpi"><div class="l">Conversion</div><div class="v">${all.pct === null ? '—' : all.pct + '%'}</div><div class="s">won ÷ decided · ${all.pctAll === null ? '—' : all.pctAll + '%'} of all sent</div></div>
    </div>
    <h2 style="font-size:15px">By salesperson</h2><div class="tw"><table class="small">${head('Salesperson')}${group(r => r.owner_email || '').sort((a, b) => b[1].length - a[1].length).map(([k, rows]) => tr(esc(staffName(k) || '—'), sum(rows))).join('')}${tr('<b>Total</b>', all)}</table></div>
    <h2 style="font-size:15px;margin-top:14px">By month</h2><div class="tw"><table class="small">${head('Month')}${group(r => d10(r.quote_date).slice(0, 7)).sort((a, b) => b[0].localeCompare(a[0])).map(([k, rows]) => tr(mName(k), sum(rows))).join('')}</table></div>
    <h2 style="font-size:15px;margin-top:14px">Quotations</h2>
    <div class="toolbar"><select id="cvR">${opts([['', 'All results'], ...Object.entries(R)], '', null)}</select><span class="small muted" id="cvN"></span></div>
    <div class="tw"><table class="small" id="cvL"></table></div>`;
  const list = () => { const f = $('#cvR').value, rows = d.rows.filter(r => !f || r.result === f); $('#cvN').textContent = `${rows.length} quotation${rows.length === 1 ? '' : 's'}`;
    $('#cvL').innerHTML = `<tr><th>Date</th><th>Quote</th><th>Customer</th><th>Owner</th><th class="n">Quoted</th><th>Result</th><th>SAP sales order</th></tr>` + rows.slice(0, 500).map(r => `<tr class="click" data-cq="${r.id}">
      <td class="nowrap">${fdate(r.quote_date)}</td><td class="nowrap">${esc(r.ref)}</td><td>${esc(r.company || '')}</td><td>${esc(staffName(r.owner_email) || '—')}</td><td class="n">${inr2(r.total)}</td>
      <td><span class="chip ${RC[r.result]}">${R[r.result]}</span>${r.result === 'lost' ? `<div class="muted">${esc(r.reject_reason || 'No SO in SAP')}</div>` : ''}</td>
      <td>${r.so_num ? `SO ${esc(r.so_num)} · ${fdate(r.so_date)} · ${inr2(r.so_total)}<div class="muted">${esc(r.so_match || '')}</div>` : ''}</td></tr>`).join('');
    $$('[data-cq]').forEach(t => t.onclick = () => quoteViewModal(+t.dataset.cq)); };
  $('#cvR').onchange = list; list();
  $('#cvGo').onclick = () => { CV.from = $('#cvF').value; CV.to = $('#cvT').value; viewConversion(); };
}

async function viewQuotes() {
  loading();
  const d = await api('/api/crm', { action: 'quote_list' });

  const m0 = today().slice(0, 7), inM = v => v && d10(v).slice(0, 7) === m0;
  const live = d.rows.filter(q => q.status !== 'superseded');
  const open = live.filter(q => ['draft', 'sent'].includes(q.status));
  const age = q => q.sent_at ? Math.floor((Date.now() - new Date(q.sent_at)) / 864e5) : null;
  const decided = live.filter(q => ['accepted', 'rejected', 'expired'].includes(q.status));
  const k = { open: open.length, openVal: open.reduce((a, q) => a + num(q.total), 0), drafts: open.filter(q => q.status === 'draft').length,
    old: open.filter(q => q.status === 'sent' && age(q) > 7).length, month: live.filter(q => inM(q.quote_date) && q.status !== 'draft').length,
    monthVal: live.filter(q => inM(q.quote_date) && q.status !== 'draft').reduce((a, q) => a + num(q.total), 0),
    won: live.filter(q => q.status === 'accepted' && inM(q.decided_at)).length,
    conv: decided.length ? Math.round(100 * decided.filter(q => q.status === 'accepted').length / decided.length) : null };
  const noItems = !d.items?.n;
  $('#main').innerHTML = `<h1 class="pg">Quotation</h1>
    <p class="pgsub">Make a quotation from an <b>enquiry</b> or from the customer's <b>PDF / photo</b> — lines are matched to the SAP item master with last selling prices. The PDF goes on the Bharat Steel letterhead and is sent by email and WhatsApp; the enquiry moves to <b>Quote shared</b> by itself.</p>
    ${noItems ? `<div class="banner warn small" style="margin-bottom:12px"><b>SAP item master not loaded yet.</b> Item search and price suggestions start after the SAP sync script on the SAP server is updated and its next full (daily) run — see README section 13. You can still type item lines by hand.</div>`
      : `<p class="small muted" style="margin:-6px 0 10px">SAP item master: ${d.items.n.toLocaleString('en-IN')} items · updated ${fdt(d.items.at)}</p>`}
    <div class="kpis">
      <div class="kpi"><div class="l">Open quotations</div><div class="v">${k.open}</div><div class="s">${inrShort(k.openVal)} · ${k.drafts} draft${k.drafts === 1 ? '' : 's'} not sent</div></div>
      <div class="kpi ${k.old ? 'alert' : ''}"><div class="l">Sent over 7 days ago</div><div class="v">${k.old}</div><div class="s">no decision yet — follow up</div></div>
      <div class="kpi"><div class="l">Sent this month</div><div class="v">${k.month}</div><div class="s">${inrShort(k.monthVal)}</div></div>
      <div class="kpi"><div class="l">Converted this month</div><div class="v">${k.won}</div><div class="s">${k.conv !== null ? `${k.conv}% of decided quotations` : 'none decided yet'}</div></div>
    </div>
    <div class="toolbar"><input type="search" id="qq" placeholder="Search company, quote no., enquiry, item" value="${esc(QF.q)}">
      <select id="qs">${opts([['all', 'All quotations'], ['open', 'Open (draft + sent)'], ['draft', 'Draft'], ['sent', 'Sent'], ['accepted', 'Converted'], ['rejected', 'Not converted'], ['expired', 'Expired'], ['manual', 'Entered on enquiry only (no PDF)']], QF.stage, null)}</select>
      <select id="qo">${opts([['', 'All owners'], ...(S.meta.quoteStaff || S.meta.staff).map(x => [x.email, x.name || x.email])], QF.owner, null)}</select>
      ${drBox('qd', QF, DR_PAST, 'Quotation date')}<button class="btn sm sec" id="qClr" title="Clear the search and filters">✕ Clear</button>
      <span class="small muted" id="qcnt"></span><span class="sp"></span>
      <button class="btn sec" id="qx">Export Excel</button>${S.me.role === 'broker' ? '' : '<a class="btn sec" href="#/conversion">📈 Conversion</a>'}
      ${canEdit() ? `<button class="btn sec" id="qOcr">📄 Read PDF / photo</button><button class="btn sec" id="qEnq">From enquiry</button><button class="btn" id="qNew">+ New quotation</button><button class="btn" id="qNewPI">+ New Proforma Invoice</button>` : ''}</div>
    <input type="file" id="qFile" accept="application/pdf,image/jpeg,image/png,image/webp" class="hidden">
    <div id="qt"></div>`;
  let shown = [];
  const draw = () => {
    QF.q = $('#qq').value; QF.stage = $('#qs').value; QF.owner = $('#qo').value;
    const q = norm(QF.q), own = r => !QF.owner || r.owner_email === QF.owner;
    if (QF.stage === 'manual') {
      shown = d.manual.filter(r => own(r) && inDr(QF, r.quoted_at) && (!q || norm([r.enquiry_ref, r.company, itemsText(r.items)].join(' ')).includes(q)));
      $('#qcnt').textContent = `${shown.length} · ${inrShort(shown.reduce((a, r) => a + num(r.total), 0))}`;
      $('#qt').innerHTML = shown.length ? `<div class="tw"><table><tr><th>Quote date</th><th>Enquiry</th><th>Company</th><th>Products</th><th class="r">Quote value</th><th>Owner</th><th>Stage</th></tr>
        ${shown.map(r => `<tr class="click" data-qe="${r.enquiry_id}"><td>${r.quoted_at ? fdate(r.quoted_at) : '—'}</td><td>${esc(r.enquiry_ref)}</td><td><b>${esc(r.company)}</b></td>
          <td class="small">${esc(itemsText(r.items)).slice(0, 110)}</td><td class="r b">${inrShort(r.total)}</td><td class="small">${esc(staffName(r.owner_email))}</td>
          <td><span class="chip ${ENQ_C[r.status] || ''}">${esc(ENQ_L[r.status] || r.status)}</span></td></tr>`).join('')}</table></div>
        <p class="small muted">Quote values typed on the enquiry, with no CRM quotation. Open one and click <b>Create quotation</b> to make the PDF.</p>`
        : '<div class="empty">None.</div>';
      $$('[data-qe]').forEach(r => r.onclick = async () => enquiryModal(+r.dataset.qe, await api('/api/crm', { action: 'enq_list' })));
      return;
    }
    const want = QF.stage === 'open' ? ['draft', 'sent'] : QF.stage === 'all' ? null : [QF.stage];
    shown = d.rows.filter(r => (want ? want.includes(r.status) : true) && own(r) && inDr(QF, r.quote_date || r.created_at)
      && (!q || norm([r.ref, r.enquiry_ref, r.company, r.contact, r.city, (r.lines || []).map(l => l.description + ' ' + (l.item_code || '')).join(' ')].join(' ')).includes(q)));
    $('#qcnt').textContent = `${shown.length} quotation${shown.length === 1 ? '' : 's'} · ${inrShort(shown.reduce((a, r) => a + num(r.total), 0))}`;
    // quotations hidden by the Status / Owner filters (e.g. "Handled by" set to another salesperson, or already accepted / revised)
    const hid = d.rows.filter(r => !shown.includes(r) && (!q || norm([r.ref, r.enquiry_ref, r.company, r.contact, r.city, (r.lines || []).map(l => l.description + ' ' + (l.item_code || '')).join(' ')].join(' ')).includes(q)));
    const hidNote = hid.length && (q || QF.owner) ? `<div class="banner small" style="margin-bottom:8px">${hid.length} more quotation${hid.length === 1 ? '' : 's'}${q ? ' matching your search' : ''} ${hid.length === 1 ? 'is' : 'are'} hidden by the ${[QF.stage !== 'all' ? 'Status' : '', QF.owner ? 'Owner (' + esc(staffName(QF.owner)) + ')' : ''].filter(Boolean).join(' / ')} filter${hid.length <= 3 ? ` — ${hid.slice(0, 3).map(r => `<b>${esc(r.ref)}</b> ${esc(r.company)} (${QT_L[r.status] || r.status}, ${esc(staffName(r.owner_email))})`).join('; ')}` : ''}. <a href="#" id="qAllF">Show all</a></div>` : '';
    $('#qt').innerHTML = hidNote + (shown.length ? `<div class="tw"><table><tr><th>Date</th><th>Quotation</th><th>Company</th><th>Items</th><th class="r">Qty (MT)</th><th class="r">Total (incl. GST)</th><th>Owner</th><th>Status</th><th>Valid until</th><th>Notes</th><th></th></tr>
      ${shown.map(r => { const a = age(r); const exp = r.status === 'sent' && r.valid_until && d10(r.valid_until) < today(); return `<tr class="click" data-qid="${r.id}">
        <td class="nowrap">${fdate(r.quote_date)}${r.status === 'sent' && a !== null ? `<div class="small ${a > 7 ? 'err' : 'muted'}">sent ${a}d ago</div>` : ''}${(r.sent_log || []).length ? `<div><a href="#" class="small" data-qlog="${r.id}" title="Send log — WhatsApp and email">📨 ${r.sent_log.length} send${r.sent_log.length > 1 ? 's' : ''}${r.sent_log.some(x => !x.ok) ? ' ⚠️' : ''}</a></div>` : ''}</td>
        <td class="nowrap"><b>${esc(r.ref)}</b>${r.doc_type === 'proforma' ? ' <span class="chip info" title="Proforma Invoice">PI</span>' : ''}${r.enquiry_ref ? `<div class="small muted">${esc(r.enquiry_ref)}</div>` : ''}
          ${r.token && r.status !== 'superseded' ? `<div style="margin-top:3px;display:flex;gap:4px"><button class="btn sm sec" data-qview="${r.id}" title="View the ${r.doc_type === 'proforma' ? 'proforma invoice' : 'quotation'} PDF" style="padding:2px 7px">👁 View</button><a class="btn sm sec" href="/q/${esc(r.token)}?dl=1" download="${esc(r.ref)}.pdf" data-qdl title="Download the PDF" style="padding:2px 7px">⤓ PDF</a><button class="btn sm sec" data-qtx="${r.id}" title="Item list without rates (.txt) — to get rates" style="padding:2px 7px">⤓ Items</button></div>` : ''}</td>
        <td><b>${esc(r.company)}</b><div class="small muted">${esc([r.contact, r.city].filter(Boolean).join(' · '))}</div></td>
        <td class="small">${esc((r.lines || []).slice(0, 2).map(l => l.description).join('; '))}${r.n_lines > 2 ? ` +${r.n_lines - 2} more` : ''}</td>
        <td class="r">${r.total_qty ? num(r.total_qty).toLocaleString('en-IN') : ''}</td><td class="r b">${inrShort(r.total)}</td><td class="small">${esc(staffName(r.owner_email))}</td>
        <td>${canEdit() && ['sent', 'expired', 'accepted', 'rejected'].includes(r.status) ? `<button class="chip ${QT_C[r.status]}" data-qconv="${r.id}" title="Click to mark converted / not converted" style="cursor:pointer;border:1px solid currentColor">${r.status === 'accepted' ? '✓ Converted' : r.status === 'rejected' ? '✗ Not converted' : (QT_L[r.status] || r.status) + ' · Converted? ▾'}</button>` : `<span class="chip ${QT_C[r.status]}">${QT_L[r.status] || r.status}</span>`}${r.so_num ? `<div class="small" title="${esc(r.so_match || '')}" style="color:var(--ok)">✓ SAP SO ${esc(r.so_num)} · ${inrShort(r.so_total)}</div>` : ''}${r.views ? `<div class="small muted" title="Customer opened the PDF link">👁 viewed ${fdt(r.viewed_at)}</div>` : ''}${r.status === 'rejected' && r.reject_reason ? `<div class="small muted">${esc(r.reject_reason)}</div>` : ''}${r.fu_at ? `<div class="small ${new Date(r.fu_at) < new Date() ? 'err' : ''}" title="Follow-up">📅 ${fdt(r.fu_at)}</div>` : ''}${(r.revive_log || []).length ? (() => { const v = r.revive_log[r.revive_log.length - 1]; return `<div class="small muted" title="${esc(r.revive_log.map(x => fdt(x.at) + ' · ' + (staffName(x.by) || x.by) + ': ' + x.reason).join('\n'))}">♻ revived ${fdate(v.at)} by ${esc(staffName(v.by) || v.by)}${r.revive_log.length > 1 ? ` (${r.revive_log.length}×)` : ''}: ${esc(v.reason).slice(0, 60)}</div>`; })() : ''}</td>
        <td class="nowrap small ${exp ? 'err' : ''}">${fdate(r.valid_until)}</td>
        <td style="text-align:center">${noteBtn('quote', r.id, r.has_note)}</td>
        <td>${canEdit() && ['sent', 'accepted'].includes(r.status) ? `<button class="btn sm sec" data-qfu="${r.id}" title="Set the date and time to follow up — the quote owner gets a WhatsApp reminder" style="margin-bottom:4px">📅 ${r.fu_at ? 'Follow-up' : 'Fix Follow-up'}</button><br>` : ''}${canEdit() && r.status === 'expired' ? `<button class="btn sm" data-qrvv="${r.id}" title="Bring this expired quotation back to Sent with a new validity date — give the reason" style="margin-bottom:4px">♻ Revive</button><br>` : ''}${canEdit() && r.status !== 'superseded' ? `<button class="btn sm sec" data-qrev="${r.id}" title="Make a new version (${esc(r.ref)}-R…) and keep this one on record">↻ Revise</button>` : ''}${isAdmin() ? ` <button class="btn sm danger" data-qdel="${r.id}" data-ref="${esc(r.ref)}" title="Delete this quotation for good (admin)">🗑</button>` : ''}</td></tr>`; }).join('')}</table></div>`
      : `<div class="empty">No quotations here yet.${canEdit() ? ' Click <b>+ New quotation</b>, <b>From enquiry</b> or <b>Read PDF / photo</b>.' : ''}</div>`);
    if ($('#qAllF')) $('#qAllF').onclick = e => { e.preventDefault(); $('#qs').value = 'all'; $('#qo').value = ''; draw(); };
    $$('[data-qid]').forEach(r => r.onclick = e => { if (!e.target.closest('button') && !e.target.closest('[data-qlog]')) openQuote(+r.dataset.qid); });
    $$('[data-qlog]').forEach(x => x.onclick = e => { e.preventDefault(); e.stopPropagation(); const q = d.rows.find(r => r.id === +x.dataset.qlog); if (q) sendLogModal(q); });
    $$('[data-qdel]').forEach(b => b.onclick = async () => {
      if (!confirm(`Delete ${b.dataset.ref} for good? This cannot be undone.`)) return;
      try { await api('/api/crm', { action: 'quote_delete', id: +b.dataset.qdel }); toast(`${b.dataset.ref} deleted`); route(); } catch (err) { toast(err.message, 5000); }
    });
    $$('[data-qfu]').forEach(b => b.onclick = () => quoteFuModal(+b.dataset.qfu));
    $$('[data-qrvv]').forEach(b => b.onclick = e => { e.stopPropagation(); const q = d.rows.find(r => r.id === +b.dataset.qrvv); if (q) quoteReviveModal(q, () => viewQuotes(), d.defaults?.validityDays); });
    bindNoteBtns(() => viewQuotes());
    $$('[data-qview]').forEach(b => b.onclick = e => { e.stopPropagation(); quoteViewModal(+b.dataset.qview); });
    $$('[data-qdl]').forEach(b => b.onclick = e => e.stopPropagation());
    $$('[data-qtx]').forEach(b => b.onclick = async e => { e.stopPropagation(); const g = await api('/api/crm', { action: 'quote_get', id: +b.dataset.qtx }); const q = g.quote || g;
      itemListTxt({ ref: q.ref, cust: q.company, items: (q.lines || []).map(l => ({ name: l.description, code: l.item_code, ftext: l.ftext, form: l.form, nos: l.nos, qty: l.qty, unit: showUnit(l.uom) })) }); });
    $$('[data-qconv]').forEach(b => b.onclick = e => { e.stopPropagation(); convModal(d.rows.find(r => r.id === +b.dataset.qconv)); });
    $$('[data-qrev]').forEach(b => b.onclick = async () => {
      if (!confirm('Make a new revision of this quotation? The current one stays on record as "Revised".')) return;
      try { const x = await api('/api/crm', { action: 'quote_revise', id: +b.dataset.qrev }); toast(`${x.ref} created — edit and send it`); openQuote(x.id); } catch (err) { toast(err.message, 5000); }
    });
  };
  $('#qq').oninput = draw; $('#qs').onchange = draw; $('#qo').onchange = draw; drBind('qd', QF, draw);
  $('#qClr').onclick = () => { Object.assign(QF, { stage: 'all', owner: '', q: '', dr: '', from: '', to: '' }); viewQuotes(); }; draw();
  $('#qx').onclick = () => downloadXlsx(`BSC-quotations-${today()}.xlsx`, 'Quotations', [{ h: 'Date', k: 'quote_date', fmt: 'date', w: 12 }, { h: 'Quotation', k: 'ref', w: 16 },
    { h: 'Enquiry', k: 'enquiry_ref', w: 14 }, { h: 'Company', k: 'company', w: 30 }, { h: 'Contact', k: 'contact', w: 18 }, { h: 'City', k: 'city', w: 12 },
    { h: 'Items', v: r => (r.lines || []).map(l => `${l.description} ${l.qty} ${l.uom} @ ${l.rate}`).join('; '), w: 50 }, { h: 'Qty (MT)', k: 'total_qty', fmt: 'num', total: true, w: 10 },
    { h: 'Sub total (₹)', k: 'subtotal', fmt: 'inr', total: true, w: 14 }, { h: 'Total incl. GST (₹)', k: 'total', fmt: 'inr', total: true, w: 16 }, { h: 'Owner', v: r => staffName(r.owner_email), w: 18 },
    { h: 'Status', v: r => QT_L[r.status], w: 11 }, { h: 'Reject reason', k: 'reject_reason', w: 18 }, { h: 'Valid until', k: 'valid_until', fmt: 'date', w: 12 }],
    QF.stage === 'manual' ? [] : shown, 'Bharat Steel — quotations');
  QDEF = d.defaults || QDEF;
  const newDoc = doc_type => { const D = d.defaults || {}, v = new Date(Date.now() + (D.validityDays || 7) * 864e5).toISOString().slice(0, 10);
    quoteEditor({ doc_type, company: '', lines: [{ uom: 'MT', qty: '', rate: '' }], quote_date: today(), valid_until: v, owner_email: S.me.key, status: 'draft',
      terms: D.terms, delivery: D.delivery, payment: D.payment, gst_pct: D.gst_pct ?? 18 }); };
  if ($('#qNew')) $('#qNew').onclick = () => newDoc('quote');
  if ($('#qNewPI')) $('#qNewPI').onclick = () => newDoc('proforma');
  if ($('#qEnq')) $('#qEnq').onclick = () => pickEnquiryForQuote();
  if ($('#qOcr')) { $('#qOcr').onclick = () => $('#qFile').click(); $('#qFile').onchange = () => { const f = $('#qFile').files[0]; $('#qFile').value = ''; if (f) quoteFromFile(f); }; }
  const focus = S.hq.get('id'); if (focus) openQuote(+focus);
}

async function pickEnquiryForQuote() {
  const d = await api('/api/crm', { action: 'enq_list' });
  const rows = d.rows.filter(e => ['received', 'quoted'].includes(e.status));
  modal(`<h2>Quotation from an enquiry</h2><p class="small muted">Open enquiries (received / quote shared). The customer and every requirement line are copied, and each line is matched to a SAP item with its last price.</p>
    <input type="search" id="peq" placeholder="Search company or ENQ number" style="width:100%;margin-bottom:8px">
    <div class="tw" style="max-height:55vh;overflow:auto"><table id="pet"></table></div><div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button></div>`, 'wide');
  const draw = () => { const q = norm($('#peq').value);
    $('#pet').innerHTML = `<tr><th>Date</th><th>Enquiry</th><th>Company</th><th>Requirement</th><th>Owner</th><th>Stage</th></tr>` + rows.filter(e => !q || norm(e.ref + ' ' + e.company).includes(q)).slice(0, 200)
      .map(e => `<tr class="click" data-pe="${e.id}"><td>${fdate(e.enq_date)}</td><td>${esc(e.ref)}</td><td><b>${esc(e.company)}</b></td><td class="small">${esc(itemsText(e.items)).slice(0, 100)}</td>
        <td class="small">${esc(staffName(e.owner_email))}</td><td><span class="chip ${ENQ_C[e.status]}">${ENQ_L[e.status]}</span></td></tr>`).join('');
    $$('[data-pe]').forEach(r => r.onclick = () => quoteFromEnquiry(+r.dataset.pe)); };
  $('#peq').oninput = draw; draw();
}
async function quoteFromEnquiry(enquiryId) {
  toast('Matching the requirement to SAP items…');
  const r = await api('/api/crm', { action: 'quote_draft', enquiry_id: enquiryId });
  if (r.existing && !confirm(`${r.existing.ref} (${QT_L[r.existing.status]}) already exists for this enquiry.\n\nOK = make a new quotation anyway\nCancel = open ${r.existing.ref}`)) return openQuote(r.existing.id);
  quoteEditor(r.draft);
}
async function quoteFromFile(f) {
  if (f.size > 3.2e6) return toast('File is over 3 MB — send a smaller PDF or photo', 5000);
  modal(`<h2>Reading ${esc(f.name)}…</h2><p class="muted">Claude is reading the document and matching each line to the SAP item master. This takes up to a minute for a long PDF.</p><div class="empty">⏳</div>`);
  const data = await new Promise((ok, no) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result).split(',')[1]); rd.onerror = no; rd.readAsDataURL(f); });
  try {
    const r = await api('/api/crm', { action: 'quote_ocr', file: { name: f.name, type: f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/jpeg'), data } });
    r.draft.create_enquiry = true; r.draft._sap = r.sap;
    quoteEditor(r.draft);
  } catch (e) { modal(`<h2>Could not read the document</h2><p class="err">${esc(e.message)}</p><div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`); }
}
async function openQuote(id) {
  const r = await api('/api/crm', { action: 'quote_get', id });
  quoteEditor({ ...r.quote, _revisions: r.revisions, _rejectReasons: r.rejectReasons });
}

let QDEF = { chargeLabels: ['Cutting charges', 'Loading charges', 'Transport charges'], roundOff: false, make: 'SAIL/VSP' };
// Totals exactly as the server works them out (server recomputes on save)
// Cutting charges (Dec 2026): only lines ticked "✂ Cutting" count. Lines saved before the tick box: everything except plates / sheets.
const PLATE_SHEET_RE = /\b(plates?|sheets?|plt|chequered)\b/i;
const cutOn = l => typeof l.cut === 'boolean' ? l.cut : !PLATE_SHEET_RE.test(`${l.description || ''} ${l.item_code || ''}`);
function quoteTotals(q) {
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  const lines = q.lines.map(l => ({ ...l, amount: r2((Number(l.qty) || 0) * (Number(l.rate) || 0) * (1 - Math.min(100, Number(l.disc) || 0) / 100)) }));
  const mtq = q.lines.reduce((a, l) => a + (/^kgs?$/i.test(String(l.uom || '').trim()) ? (Number(l.qty) || 0) / 1000 : Number(l.qty) || 0), 0);   // charges on the total quantity of all lines (Kg lines in tonnes)
  // cutting charges: plates and sheets are not charged for cutting, so their tonnage is left out
  const cutq = q.lines.filter(cutOn).reduce((a, l) => a + (/^kgs?$/i.test(String(l.uom || '').trim()) ? (Number(l.qty) || 0) / 1000 : Number(l.qty) || 0), 0);
  const cq = c => /\bcut/i.test(c.label || '') ? cutq : mtq;
  const charges = (q.charges || []).map(c => c.basis === 'mt' ? { label: c.label, basis: 'mt', rate: Number(c.rate) || 0, qty: cq(c), amount: r2((Number(c.rate) || 0) * cq(c)) } : { label: c.label, basis: 'lump', amount: r2(c.amount) })
    .filter(c => c.label && c.amount > 0);
  const subtotal = r2(lines.reduce((a, l) => a + l.amount, 0)), freight = r2(charges.reduce((a, c) => a + c.amount, 0)), pct = q.gst_pct === '' || q.gst_pct == null ? 18 : Number(q.gst_pct);
  const g = String(q.gstin || '').trim();
  const intra = /^\d{2}/.test(g) ? g.slice(0, 2) === '33' : !q.state || /^tamil\s*nadu$/i.test(String(q.state).trim());
  const gst = r2((subtotal + freight) * pct / 100), cg = intra ? r2(gst / 2) : 0, exact = r2(subtotal + freight + (intra ? cg + r2(gst - cg) : gst)), total = QDEF.roundOff ? Math.round(exact) : exact;
  return { lines, charges, subtotal, freight, pct, intra, gst, cgst: intra ? r2(gst / 2) : 0, sgst: intra ? r2(gst - r2(gst / 2)) : 0, igst: intra ? 0 : gst, round: r2(total - exact), total,
    qty: mtq, cutq };
}

// Print a PDF without leaving the app: load it in a hidden frame and open the print dialog; if the browser blocks that, open it in a new tab.
function printPdf(path, fallback) {
  const old = document.getElementById('pdfPrint'); if (old) old.remove();
  const f = document.createElement('iframe');
  f.id = 'pdfPrint'; f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  let done = false;
  const open = () => { if (!done) { done = true; window.open(fallback || path, '_blank', 'noopener'); } };
  f.onload = () => setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); done = true; } catch { open(); } }, 400);
  setTimeout(() => { if (!done && !f.contentWindow) open(); }, 8000);
  f.src = path; document.body.appendChild(f);
}
// Weight per piece (MT) worked out from the size, using the steel weight chart (Tamilnadu Ispat Parishad handbook, kg/m):
// joists, channels, equal / unequal angles, tees, rounds, squares, TMT, rails, chequered plates; plates / sheets t×w×l×7.85;
// flats w×t×7.85 (chart rounding). Any "xx kg/m" with a length works too. Asked size first, else the SAP item's.
const WT = {
  // R S Joists "depth x flange": kg/m
  RSJ: { '100x50': 8.34, '100x70': 11.5, '116x100': 23, '120x58': 11.2, '125x70': 13.2, '140x66': 14.4, '140x73': 18.7, '150x75': 15, '160x74': 17.9, '150x150': 37.1,
    '175x85': 19.5, '180x82': 21.9, '200x90': 26.2, '200x100': 25.9, '225x100': 31.3, '250x125': 38.1, '300x140': 45.1, '350x140': 52.9, '400x140': 62.6, '450x150': 73.1,
    '500x180': 87.7, '600x210': 122.6 },
  // ISMB nn (depth only) → the chart's joist of that depth
  ISMB: { 100: 11.5, 125: 13.2, 150: 15, 175: 19.5, 200: 25.9, 225: 31.3, 250: 38.1, 300: 45.1, 350: 52.9, 400: 62.6, 450: 73.1, 500: 87.7, 600: 122.6 },
  CH: { '41x32': 4.79, '75x40': 7.1, '100x50': 9.6, '125x65': 13.7, '150x75': 16.8, '175x75': 19.6, '200x75': 22.3, '200x76': 24.2, '225x80': 26.01, '250x80': 30.5,
    '250x82': 34.2, '300x90': 36.3, '400x100': 50.1 },
  ISMC: { 75: 7.1, 100: 9.6, 125: 13.7, 150: 16.8, 175: 19.6, 200: 22.3, 225: 26.01, 250: 30.5, 300: 36.3, 350: 42.1, 400: 50.1 },
  // equal angles: side → { thickness: kg/m }
  EA: { 20: { 3: 0.9, 4: 1.1 }, 25: { 3: 1.1, 4: 1.4, 5: 1.8, 6: 2.2 }, 30: { 3: 1.4, 4: 1.8, 5: 2.2, 6: 2.8 }, 35: { 3: 1.6, 4: 2.1, 5: 2.6, 6: 3 }, 40: { 3: 1.8, 4: 2.4, 5: 3, 6: 3.5 },
    45: { 3: 2.1, 4: 2.7, 5: 3.4, 6: 4 }, 50: { 3: 2.3, 4: 3, 5: 3.8, 6: 4.5 }, 55: { 5: 4.1, 6: 4.9, 8: 6.4, 10: 7 }, 60: { 5: 4.5, 6: 5.4, 8: 7, 10: 8.6 },
    65: { 5: 4.9, 6: 5.8, 8: 7.7, 10: 9.4 }, 75: { 5: 5.7, 6: 6.8, 8: 8.9, 10: 11 }, 80: { 6: 7.3, 8: 9.6, 10: 11.8, 12: 14 }, 90: { 6: 8.2, 8: 10.8, 10: 13.4, 12: 15.8 },
    100: { 6: 9.2, 8: 12.1, 10: 14.9, 12: 17.7 }, 110: { 8: 13.4, 10: 16.5, 12: 19.6, 16: 24.2 }, 130: { 8: 15.9, 10: 19.7, 12: 23.4, 16: 28.9 },
    150: { 10: 22.8, 12: 27.2, 16: 35.7, 18: 39.9, 20: 44.1 }, 200: { 12: 35.6, 16: 48.5, 18: 54, 20: 60, 25: 73.6 } },
  // unequal angles: "a x b" → { thickness: kg/m }
  UA: { '30x20': { 3: 1.1, 4: 1.4, 5: 1.8 }, '40x25': { 3: 1.5, 4: 1.9, 5: 2.4, 6: 2.8 }, '45x30': { 3: 1.7, 4: 2.2, 5: 2.8, 6: 3.3 }, '50x30': { 3: 1.8, 4: 2.4, 5: 3, 6: 3.5 },
    '65x45': { 5: 4.1, 6: 4.9, 8: 6.4 }, '75x50': { 5: 4.7, 6: 5.6, 8: 7.4, 10: 9 }, '90x60': { 6: 6.8, 8: 8.9, 10: 11, 12: 13 }, '100x65': { 6: 7.5, 8: 9.9, 10: 12.2 },
    '100x75': { 6: 8, 8: 10.5, 10: 13, 12: 15.4 }, '125x75': { 6: 9.2, 8: 12.1, 10: 14.9 }, '150x75': { 8: 13.7, 10: 16.9, 12: 20.2 }, '150x115': { 8: 16.2, 10: 20.1, 12: 24, 16: 31.4 },
    '200x100': { 10: 22.8, 12: 27.2, 16: 33.6 } },
  TEE: { '20x20x3': 0.9, '25x25x3': 1.2, '30x30x3': 1.4, '40x40x6': 3.5, '50x50x6': 4.5, '60x60x6': 5.4, '75x75x10': 11 },
  // size: [square, round, tor / TMT] kg/m
  BAR: { 6: [0.28, 0.22, 0.23], 8: [0.5, 0.39, 0.39], 10: [0.78, 0.62, 0.62], 12: [1.13, 0.89, 0.9], 16: [2.01, 1.58, 1.6], 18: [2.54, 2, 2], 20: [3.14, 2.47, 2.5],
    22: [3.8, 3, 3], 25: [4.9, 3.8, 3.85], 28: [6.2, 4.8, 4.83], 32: [8.1, 6.3, 6.31], 36: [10.2, 8, 8], 40: [12.6, 9.9, 9.9], 45: [15.9, 12.49], 50: [19.6, 15.4, 15.41],
    56: [24.6, 19.35], 63: [31.1, 24.47], 80: [50.24, 39.46], 90: [63.58, 49.94], 100: [78.5, 61.66], 110: [94.91, 74.6], 125: [122.6, 96.34], 140: [153.86, 120.84],
    160: [200.96, 157.84], 180: [254.34, 199.76], 200: [314, 244.62] },
  CHQ: { 5: 43.5, 6: 52.3, 7: 61.3, 10: 83.4, 12: 100.6 },   // chequered plate kg/m²
  GAUGE: { 8: 4, 9: 3.55, 10: 3.15, 11: 2.8, 12: 2.5, 13: 2.25, 14: 2, 15: 1.8, 16: 1.6, 17: 1.4, 18: 1.25, 19: 1.12, 20: 1, 21: 0.9, 22: 0.8, 24: 0.63, 26: 0.5, 28: 0.4 },
  RAIL: { 14: 6.94, 20: 9.92, 24: 11.91, 30: 14.88, 35: 16.38, 41.25: 20.5, 50: 24.8, 60: 29.76, 75: 37.13, 90: 44.61, 105: 52.08, 120: 60 },
  CRANE: { 80: 63.89, 100: 88.96, 120: 119 }
};
const IS808 = { ISMB: WT.ISMB, ISMC: WT.ISMC };
// "Form" column, as in the SAP sales order
const QFORMS = ['Bend', 'Std/Full Length', 'Cut Length', 'Coil', 'Sheet/Plate', 'Cut to Length'];   // same list as SAP
// SAP item master form (U_FormType) → one of the SO Form values, if it is one of them (case / spacing ignored)
const sapForm = v => { const k = String(v || '').toLowerCase().replace(/[^a-z]/g, ''); return QFORMS.find(f => f.toLowerCase().replace(/[^a-z]/g, '') === k) || ''; };
// Tonnage per piece the way SAP works it out: item size + the Free text length (e.g. "HR COIL 5MMX1250" + "X6300"
// → 5 × 1250 × 6300 mm × 7.85 = 0.309 MT; section kg/m × length). Null when the size is not readable.
// Form "Std/Full Length" with no length typed = standard 12 m, as SAP does (22.3 kg/m channel × 12 m = 0.2676 MT a piece)
// Structurals (priced per metre) with no length typed: Std/Full Length = 12 m, Cut to Length / Cut Length = 6 m
const formLen = form => /^std|full\s*length/i.test(String(form || '')) ? 'X12000' : /cut/i.test(String(form || '')) ? 'X6000' : '';
const effLen = (desc, ftext, form) => String(ftext || '').trim() || !formLen(form) || (pieceWeight(String(desc || ''), desc, '')?.mt) ? ftext : formLen(form);
// Form "Cut to Length": no weight worked out — the user types the quantity (MT) by hand (Dec 2026)
const manualWt = form => /^cut\s*-?\s*to\s*-?\s*length$/i.test(String(form || '').trim());
function sapPieceMt(desc, ftext, form) {
  if (manualWt(form)) return null;
  ftext = effLen(desc, ftext, form);
  const w = pieceWeight(`${desc || ''} ${ftext || ''}`, desc, ftext);
  return w?.mt ? Math.round(w.mt * 10000) / 10000 : null;
}
// the line under the item: "4.5 × 6 = 0.0270 MT per piece" (× Nos = Qty)
function wtText(desc, ftext, nos, form) {
  if (manualWt(form)) return '✎ Cut to Length — type the quantity (MT) by hand; weight is not worked out';
  const std = !String(ftext || '').trim() && effLen(desc, ftext, form) ? (effLen(desc, ftext, form) === 'X12000' ? 12 : 6) : 0; ftext = effLen(desc, ftext, form);
  const w = pieceWeight(`${desc || ''} ${ftext || ''}`, desc, ftext);
  if (!w) return '';
  if (!w.mt) return `⚠ ${+(+w.kgm).toFixed(2)} kg/m — enter length (X6000 = 6 m)`;
  const n = Number(nos) > 0 ? ` · ${Number(nos)} nos = ${(Math.round(w.mt * 10000) / 10000 * Number(nos)).toFixed(3)} MT` : '';
  return `${w.calc}${n}${std ? ` (${std === 12 ? 'standard' : 'cut to length'} ${std} m — type the length in Free text if different)` : ''}`;
}
// red Free-text box + red note while a per-metre item has no length (so Qty cannot be worked out)
function lenMark(tr) {
  const w = tr.querySelector('[data-wt]'), ft = tr.querySelector('[data-f="ftext"]'); if (!w || !ft) return;
  const need = /^⚠/.test(w.textContent);
  w.style.color = need ? '#B42318' : '#0A2B66'; ft.style.borderColor = need ? '#B42318' : ''; ft.style.boxShadow = need ? '0 0 0 2px rgba(180,35,24,.15)' : '';
}
function pieceWeight(...texts) {
  const parse = raw => {
    const t = String(raw || '').toUpperCase().replace(/[×*]/g, 'X').replace(/\s+/g, ' ');
    if (!t.trim()) return null;
    const lenM = () => { let m = t.match(/(\d+(?:\.\d+)?)\s*(?:M|MTR|MTRS|METRE|METER|METRES|METERS)\b(?!\s*\/)/); if (m && +m[1] >= 1 && +m[1] <= 24) return +m[1];
      m = t.match(/X\s*(\d{4,5})\s*(?:MM|L)?\b/g); if (m) { const v = +m[m.length - 1].replace(/\D/g, ''); if (v >= 1000 && v <= 24000) return v / 1000; } return null; };
    // sheets in gauge: "16G 1250X2500" → thickness from the chart
    let tg = t.replace(/\b(\d{1,2})\s*(?:G|SWG|GAUGE|GA)\b/, (x, g) => WT.GAUGE[+g] ? String(WT.GAUGE[+g]) + 'MM' : x);
    // plate / sheet / chequered: thickness x width x length (mm); chequered from the chart (kg/m²)
    let m = tg.match(/(\d+(?:\.\d+)?)\s*(?:MM)?\s*X\s*(\d{3,4})\s*(?:MM)?\s*X\s*(\d{3,5})/);
    if (m && /PLATE|SHEET|CHEQ|CHQ|HR|CR|GP|PM|HRPO|SLAB|COIL|\bG\b|GAUGE|SWG/.test(t) && +m[1] <= 200 && +m[2] >= 500) {
      const [th, w, l] = [+m[1], +m[2], +m[3]];
      if (/CHEQ|CHQ/.test(t) && WT.CHQ[th]) { const mt = WT.CHQ[th] * w * l / 1e9; return { mt, how: `chequered ${th} mm = ${WT.CHQ[th]} kg/m² × ${w}×${l} mm`, calc: `${th} × ${w} × ${l} → ${mt.toFixed(4)} MT per piece` }; }
      const mt = th * w * l * 7.85e-9; return { mt, how: `${th}×${w}×${l} mm × 7.85`, calc: `${th} × ${w} × ${l} → ${mt.toFixed(4)} MT per piece` }; }
    let kgm = null, what = '';
    const dims = re => { const x = t.match(re); return x ? x.slice(1).map(Number) : null; };
    const pair = dims(/(\d{2,3}(?:\.\d+)?)\s*X\s*(\d{2,3}(?:\.\d+)?)/), trip = dims(/(\d{2,3})\s*X\s*(\d{2,3})\s*X\s*(\d{1,2}(?:\.\d+)?)/);
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*KG\s*\/\s*M\b/))) { kgm = +m[1]; what = `${kgm} kg/m`; }
    else if ((m = t.match(/\b(UC|UB|HE|NPB|WPB)\s*(\d{2,4})\s*X\s*(\d{2,4})\s*X\s*(\d{1,3}(?:\.\d+)?)/))) { kgm = +m[4]; what = `${m[1]} ${kgm} kg/m`; }
    else if (/RAIL/.test(t) && (m = t.match(/(\d{2,3}(?:\.\d+)?)\s*(LBS?|CR)\b/))) { const tab = m[2] === 'CR' ? WT.CRANE : WT.RAIL; kgm = tab[+m[1]] || null; what = kgm ? `rail ${m[1]} ${m[2]} = ${kgm} kg/m` : ''; }
    else if (/TMT|\bTOR\b|FE\s*-?\s*5\d\d|REBAR/.test(t) && (m = t.match(/(\d{1,2})\s*(?:MM|DIA|Ø)/) || t.match(/\b(\d{1,2})\b/))) { const d = +m[1]; kgm = WT.BAR[d]?.[2] || (d >= 6 && d <= 40 ? d * d / 162 : null); what = kgm ? `TMT ${d} mm = ${kgm.toFixed(2)} kg/m` : ''; }
    else if ((m = t.match(/\b(ISMB|ISMC|MB|MC|ISJB|NPB)\s*-?\s*(\d{2,3})(?![\d.])/))) { const c = /C/.test(m[1]), k = pair ? `${pair[0]}x${pair[1]}` : '';
      kgm = (c ? WT.CH[k] : WT.RSJ[k]) || WT[c ? 'ISMC' : 'ISMB'][+m[2]] || null; what = kgm ? `${m[1]} ${m[2]} = ${kgm} kg/m` : ''; }
    else if (/CHANNEL|\bCH\b/.test(t) && pair) { kgm = WT.CH[`${pair[0]}x${pair[1]}`] || WT.ISMC[pair[0]] || null; what = kgm ? `channel ${pair[0]}×${pair[1]} = ${kgm} kg/m` : ''; }
    else if (/RSJ|JOIST|BEAM/.test(t) && pair) { kgm = WT.RSJ[`${pair[0]}x${pair[1]}`] || WT.ISMB[pair[0]] || null; what = kgm ? `joist ${pair[0]}×${pair[1]} = ${kgm} kg/m` : ''; }
    else if (/\bTEE\b|\bT\s*-?\s*SECTION/.test(t) && trip) { kgm = WT.TEE[trip.join('x')] || null; what = kgm ? `tee ${trip.join('×')} = ${kgm} kg/m` : ''; }
    else if (/ISA|ANGLE/.test(t) && (m = t.match(/(\d{2,3})\s*X\s*(\d{2,3})(?:\s*X\s*(\d{1,2}(?:\.\d+)?))?/))) {
      const [a, b, th] = m[3] ? [+m[1], +m[2], +m[3]] : [+m[1], +m[1], +m[2]];
      const tab = a === b ? WT.EA[a]?.[th] : (WT.UA[`${Math.max(a, b)}x${Math.min(a, b)}`] || {})[th];
      if (tab) { kgm = tab; what = `angle ${a}×${b}×${th} = ${kgm} kg/m (chart)`; }
      else if (th < a) { kgm = (a + b - th) * th * 7.85e-3; what = `angle ${a}×${b}×${th} = ${kgm.toFixed(2)} kg/m`; } }
    else if (/FLAT/.test(t) && (m = t.match(/(\d{2,3})\s*X\s*(\d{1,2}(?:\.\d+)?)/))) { const [w, th] = +m[1] >= +m[2] ? [+m[1], +m[2]] : [+m[2], +m[1]];
      kgm = Math.round(w * th * 7.85e-3 * 10) / 10 || w * th * 7.85e-3; what = `flat ${w}×${th} = ${kgm} kg/m`; }
    else if (/SQUARE|\bSQ\b/.test(t) && (m = t.match(/(\d{1,3})\s*(?:MM)?/))) { const d = +m[1]; kgm = WT.BAR[d]?.[0] || d * d * 7.85e-3; what = `square ${d} mm = ${kgm.toFixed(2)} kg/m`; }
    else if (/ROUND|\bRB\b|\bRD\b/.test(t) && (m = t.match(/(\d{1,3})\s*(?:MM|DIA|Ø)/))) { const d = +m[1]; kgm = WT.BAR[d]?.[1] || d * d * 0.00617; what = `round ${d} mm = ${kgm.toFixed(2)} kg/m`; }
    if (!kgm) return null;
    const L = lenM();
    return L ? { mt: kgm * L / 1000, how: `${what} × ${L} m`, calc: `${kgm} × ${L} = ${(kgm * L / 1000).toFixed(4)} MT per piece` } : { kgm, how: what };
  };
  let partial = null;
  for (const x of texts) { const r = parse(x); if (r?.mt) return r; if (r && !partial) partial = r; }
  // kg/m from one text, length from another (asked "6 m", item "ISA 90X90X10")
  if (partial) for (const x of texts) { const m = String(x || '').toUpperCase().match(/(\d+(?:\.\d+)?)\s*(?:M|MTR|METRE|METER)\b(?!\s*\/)/); if (m && +m[1] >= 1 && +m[1] <= 24) { const mt = partial.kgm * +m[1] / 1000; return { mt, how: `${partial.how} × ${+m[1]} m`, calc: `${partial.kgm} × ${+m[1]} = ${mt.toFixed(4)} MT per piece` }; } }
  return partial;
}
// quantity typed with a comma as the decimal point (7,700 = 7.7): first comma → dot, any later dot/comma dropped
const qtyText = v => { const s = String(v ?? '').replace(/\s/g, '').replace(',', '.'); const i = s.indexOf('.'); return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/[.,]/g, ''); };
const q3 = v => { if (v === '' || v == null) return v ?? ''; const n = Number(qtyText(v)); return isNaN(n) ? v : n.toFixed(3); };
const isMtUnit = u => /^(mt|mts|ton|tons|tonne|tonnes|tonnage|t)$/i.test(String(u || '').trim());
const showUnit = u => isMtUnit(u || 'MT') ? 'MT' : u;   // MT / MTS / Tonnage all shown as MT
// other-charge row: label | per MT or lump sum | value | worked-out amount
const chRow = (c, k) => { const mt = c.basis === 'mt'; return `<tr data-ch="${k}"><td><input data-c="label" value="${esc(c.label || '')}" style="width:200px" placeholder="e.g. Unloading charges"></td>
  <td><select data-c="basis" style="width:110px"><option value="mt" ${mt ? 'selected' : ''}>per MT</option><option value="lump" ${mt ? '' : 'selected'}>lump sum</option></select></td>
  <td><input data-c="val" type="number" min="0" step="0.01" value="${esc((mt ? c.rate : c.amount) ?? '')}" style="width:110px;text-align:right" placeholder="${mt ? '₹ per MT' : '₹ total'}"></td>
  <td class="small nowrap" data-camt style="min-width:190px"></td></tr>`; };
function quoteEditor(q0) {
  const q = JSON.parse(JSON.stringify(q0)); q.lines = (q.lines || []).length ? q.lines : [{ uom: 'MT' }];
  q.lines.forEach(l => { l.uom = showUnit(l.uom); if (typeof l.cut !== 'boolean') l.cut = q.id ? cutOn(l) : false; });   // new quotation: no line charged for cutting until ticked
  // pieces known but no weight yet (from an enquiry / mail / OCR): fill MT from the size
  q.lines.forEach(l => {
    l.tpc_manual = false; if (manualWt(l.form)) l.tpc = ''; { const v = sapPieceMt(l.description || l.src, l.ftext, l.form); if (v) l.tpc = String(v); }
    const t = Number(qtyText(l.tpc)); if (t > 0 && Number(l.nos) > 0 && !(Number(l.qty) > 0)) l.qty = Math.round(t * Number(l.nos) * 1000) / 1000; });
  // other charges: the saved ones, else the standard labels (old quotations had one freight figure)
  if (!Array.isArray(q.charges) || !q.charges.length) {
    q.charges = (QDEF.chargeLabels || []).map(label => ({ label, basis: 'mt', rate: '' }));
    if (Number(q.freight) > 0) { const t = q.charges.find(c => /transport/i.test(c.label)); if (t) t.amount = q.freight; else q.charges.push({ label: 'Transport charges', amount: q.freight }); }
  }
  q.extra = q.extra || {}; q.extra.ship = q.extra.ship || { same: true };
  const ed = canEdit() && (!q.id || q.status !== 'superseded');   // every quotation stays editable (items added / removed) except a revised one
  const M = S.meta;
  // Kg check (Dec 2026): no order line is thousands of tonnes, so such a quantity was written in Kg; a Kg line must carry a per-Kg rate
  // a Kg line must carry a per-Kg rate (fixed silently-but-shown); a big "MT" quantity is ASKED: Kg or MT? (no order line is thousands of tonnes)
  const kgFix = [], askUnit = l => ed && !l.unit_ok && isMtUnit(l.uom || 'MT') && num(qtyText(l.qty)) > 300;
  if (ed) q.lines.forEach((l, i) => {
    const r = num(l.rate);
    if (/^kgs?$/i.test(l.uom || '') && r >= 1000) { l.rate = Math.round(r / 1000 * 100) / 100; kgFix.push(`line ${i + 1}: rate ₹${r.toLocaleString('en-IN')}/MT → ₹${l.rate}/Kg`); }
  });
  const hint = l => { const m = l._hint || (l.matches || []).find(x => x.item_code === l.item_code); if (!m) return '';
    return [m.last_price && `last ${inr2(m.last_price)}${m.last_sale ? ' (' + fdate(m.last_sale) + ')' : ''}`, m.avg_price90 && `90-day avg ${inr2(m.avg_price90)}`, m.list_price && `list ${inr2(m.list_price)}`].filter(Boolean).join(' · '); };
  // SAP stock of the selected item: free = in stock − committed to other orders; red when less than the quantity quoted
  const stockHtml = l => { const m = l.item_code && (l._hint || (l.matches || []).find(x => x.item_code === l.item_code)); if (!m || m.stock == null) return '';
    const fr = num(m.free ?? m.stock), u = showUnit(m.uom || 'MT'), short = num(l.qty) > 0 && fr < num(l.qty), f3 = v => num(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
    const full = `SAP stock: ${f3(fr)} ${u} free · ${f3(m.stock)} in stock · ${f3(m.stock - fr)} committed${short ? ' — less than the quantity quoted' : ''}`;
    return `<b title="${esc(full)}" style="color:${fr <= 0 ? 'var(--bad)' : short ? '#B54708' : 'var(--ok)'}">📦 ${fr > 0 ? f3(fr) : 0} free${short && fr > 0 ? ' ⚠' : ''}</b>${m.stock - fr > 0.0005 ? `<span class="muted" title="${esc(full)}"> (${f3(m.stock - fr)} res)</span>` : ''}`; };
  // one short line under the item (phone friendly): SAP code · stock · last price — details on hover / tap
  const fd2 = v => { const s = /T/.test(String(v)) || v instanceof Date ? dIST(v) : d10(v); if (!s) return ''; const [y, mo, d] = s.split('-'); return `${+d} ${MON[+mo - 1]} ${y.slice(2)}`; };
  const infoLine = l => { const m = l.item_code && (l._hint || (l.matches || []).find(x => x.item_code === l.item_code)), tip = hint(l);
    const parts = [l.item_code ? `<span class="muted">${esc(l.item_code)}</span>` : (l.description ? '<span class="err">not linked to SAP</span>' : ''), stockHtml(l),
      m && m.last_price ? `<span style="color:#01578C" title="${esc(tip)}">last ${num(m.last_price) % 1 ? inr2(m.last_price) : inr(m.last_price)}${m.last_sale ? ' · ' + fd2(m.last_sale) : ''}</span>` : '',
      l.src && l.src !== l.description ? `<span class="muted" title="${esc('Customer asked: ' + l.src)}" style="cursor:help">💬</span>` : ''].filter(Boolean);
    return parts.length ? `<div class="small" style="margin-top:2px;line-height:1.35">${parts.join(' · ')}</div>` : ''; };
  const lineRow = (l, i) => `<tr data-li="${i}">
      <td class="small muted">${i + 1}</td>
      <td style="position:relative"><input data-f="description" value="${esc(l.description || '')}" placeholder="${ed ? 'Type to search SAP items (e.g. HR plate 10 E350)' : ''}" autocomplete="off" style="width:100%">
        ${infoLine(l)}
        ${ed && !l.item_code && (l.matches || []).length ? `<div class="small">Did you mean: ${(l.matches || []).slice(0, 3).map((m, k) => `<a href="#" data-pick="${k}">${esc(m.name)}</a>${m.free != null ? ` <span class="muted">(${num(m.free).toLocaleString('en-IN', { maximumFractionDigits: 1 })} free)</span>` : ''}`).join(' · ')}</div>` : ''}
        ${l.item_code && (l.matches || []).find(x => x.item_code === l.item_code && x.learned) ? '<div class="small" style="color:var(--ok)">✓ picked as before for these words</div>' : ''}
        ${askUnit(l) ? `<div class="banner warn small" style="margin:4px 0;padding:6px 8px">Quantity <b>${num(qtyText(l.qty)).toLocaleString('en-IN')}</b> — is this <b>Kg</b> or <b>MT</b>? <button class="btn sm" data-unit="Kg">Kg</button> <button class="btn sm sec" data-unit="MT">MT</button></div>` : ''}
        ${l.note ? `<div class="small warn">${esc(l.note)}</div>` : ''}
        <div class="qdd hidden" style="position:absolute;z-index:30;left:0;right:0;top:34px;background:#fff;border:1px solid var(--line);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.12);max-height:260px;overflow:auto"></div></td>
      <td style="min-width:150px;max-width:190px"><input data-f="ftext" value="${esc(l.ftext || '')}" placeholder="length" style="width:64px" title="Free text, as in SAP — the length, e.g. X6000 for 6 m"><div class="small b" data-wt style="color:#0A2B66;margin-top:3px;line-height:1.3;white-space:normal">${esc(wtText(l.description || l.src, l.ftext, l.nos, l.form))}</div></td>
      <td><select data-f="form" style="width:96px">${(() => { const o = ['', ...QFORMS]; if (l.form && !o.includes(l.form)) o.push(l.form);
        return o.map(x => `<option ${x === (l.form || '') ? 'selected' : ''} value="${esc(x)}">${esc(x || '—')}</option>`).join(''); })()}</select></td>
      <td><input data-f="nos" type="number" min="0" step="1" value="${esc(l.nos ?? '')}" style="width:56px;text-align:right" title="Number of pieces"></td>
      <td><input data-f="hsn" type="hidden" value="${esc(l.hsn || '')}"><input data-f="tpc" type="hidden" value="${esc(l.tpc ?? '')}"><input data-f="qty" type="text" inputmode="decimal" value="${esc(q3(l.qty))}" style="width:74px;text-align:right" title="Quantity in tonnes, 3 decimals — 1.700 = 1.7 MT">
        <label class="small" style="display:flex;align-items:center;gap:3px;margin-top:3px;white-space:nowrap;color:#475467;font-weight:400" title="Include this line's quantity in the cutting charges"><input type="checkbox" data-cut ${l.cut ? 'checked' : ''} style="width:auto;margin:0"> ✂ Cutting</label></td>
      <td><select data-f="uom" style="width:92px">${(() => { const u = showUnit(l.uom), o = ['MT', 'Kg'];
        if (!o.some(x => x.toLowerCase() === String(u).toLowerCase())) o.push(u);   // keep an older unit (Nos, Mtr…) visible on old quotes
        return o.map(x => `<option ${x.toLowerCase() === String(u).toLowerCase() ? 'selected' : ''}>${esc(x)}</option>`).join(''); })()}</select></td>
      <td><input data-f="rate" type="text" inputmode="decimal" value="${esc(l.rate || '')}" style="width:84px;text-align:right"></td>
      <td><input data-f="disc" type="number" step="0.01" min="0" max="100" value="${esc(l.disc || '')}" style="width:44px;text-align:right"></td>
      <td class="r b nowrap" data-amt style="min-width:110px">${inr2(0)}</td>
      <td class="nowrap">${ed ? `<button class="btn sm sec" data-dup="${i}" title="Copy this item into a new line below" style="padding:3px 7px">⧉</button> <button class="btn sm danger" data-del="${i}" title="Remove this item" style="padding:3px 7px">🗑</button>` : ''}</td></tr>`;
  const st = q.status || 'draft';
  q.doc_type = q.doc_type === 'proforma' ? 'proforma' : 'quote';
  const DOCN = { quote: 'Quotation', proforma: 'Proforma Invoice' };
  modal(`<h2>${q.id ? esc(q.ref) + ` <span class="chip ${q.doc_type === 'proforma' ? 'info' : ''}">${DOCN[q.doc_type]}</span>` : `New <span id="qDocT">${DOCN[q.doc_type].toLowerCase()}</span>`} <span class="chip ${QT_C[st]}">${QT_L[st]}</span>${q.enquiry_ref ? ` <span class="small muted">for ${esc(q.enquiry_ref)}</span>` : ''}</h2>
    ${!q.id ? `<div class="toolbar" style="margin:-4px 0 10px;gap:6px"><span class="small b">Raise as:</span>
      <button class="btn sm ${q.doc_type === 'quote' ? '' : 'sec'}" data-doct="quote">Quotation</button><button class="btn sm ${q.doc_type === 'proforma' ? '' : 'sec'}" data-doct="proforma">Proforma Invoice</button>
      <span class="small muted">— a Quotation can later be revised into a Proforma Invoice (and back)</span></div>` : ''}
    ${kgFix.length ? `<div class="banner warn small" style="margin-bottom:8px"><b>Rates changed to per Kg</b> — ${esc(kgFix.slice(0, 6).join(' · '))}${kgFix.length > 6 ? ` · +${kgFix.length - 6} more` : ''}. Check and <b>Save</b>.</div>` : ''}
    <div id="qAskAll"></div>
    ${q._sap ? `<div class="banner ${q._sap.status === 'existing' ? 'ok' : 'info'} small" style="margin-bottom:8px">Read from <b>${esc(q.source_doc?.name || 'the document')}</b>${q.source_doc?.doc_ref ? ` (their ref ${esc(q.source_doc.doc_ref)})` : ''}. ${q._sap.status === 'existing' ? `Customer found in SAP: <b>${esc(q._sap.code)}</b>.` : q._sap.status === 'possible' ? `Possibly SAP customer <b>${esc(q._sap.code)}</b> — check.` : 'New customer (not in SAP).'} Check every line before saving — an enquiry is opened for it when you save.</div>` : ''}
    <div class="fg">
      <div class="f"><label>GSTIN <span class="muted small">— type it to fill the details</span></label><input id="qG" value="${esc(q.gstin || '')}" maxlength="15" style="text-transform:uppercase" placeholder="33AAAAA0000A1Z5"></div>
      <div class="f" style="grid-column:span 2"><label>Customer / company *</label><input id="qC" value="${esc(q.company || '')}"></div>
      <div class="f"><label>Contact person</label><input id="qP" value="${esc(q.contact || '')}"></div>
      <div class="f"><label>Mobile (WhatsApp)</label><input id="qM" value="${esc(q.phone || '')}" maxlength="13"></div>
      <div class="f"><label>Email</label><input id="qE" value="${esc(q.email || '')}"></div>
      <div class="f" style="grid-column:span 2"><label>Bill-to address</label><input id="qA" value="${esc(q.address || '')}"></div>
      <div class="f"><label>City</label><input id="qCi" value="${esc(q.city || '')}"></div>
      <div class="f"><label>State</label><input id="qSt" value="${esc(q.state || '')}" placeholder="Tamil Nadu"></div>
      <div class="f"><label>Pincode</label><input id="qPi" value="${esc(q.pincode || '')}" maxlength="6"></div>
      <div class="f"><label>Owner</label><select id="qO">${opts((M.quoteStaff || M.staff).map(x => [x.email, x.name || x.email]), q.owner_email || S.me.key, null)}</select></div>
      <div class="f"><label>Quotation date</label><input id="qD" type="date" value="${esc(d10(q.quote_date) || today())}"></div>
      <div class="f"><label>Valid until</label><input id="qV" type="date" value="${esc(d10(q.valid_until) || '')}"></div>
    </div>
    <div style="margin:-4px 0 12px;padding:8px 10px;background:#F4F6F8;border-radius:8px">
      <label class="small b" style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="qShS" ${q.extra.ship.same !== false ? 'checked' : ''}> Ship-to address same as Bill-to address <span class="muted" style="font-weight:400">— untick to enter a different delivery address</span></label>
      <div id="qShB" class="fg" style="margin-top:8px;${q.extra.ship.same !== false ? 'display:none' : ''}">
        <div class="f" style="grid-column:span 2"><label>Ship-to name</label><input id="qShN" value="${esc(q.extra.ship.name || '')}" placeholder="Leave blank to use the customer name"></div>
        <div class="f"><label>Ship-to GSTIN</label><input id="qShG" value="${esc(q.extra.ship.gstin || '')}" maxlength="15" style="text-transform:uppercase"></div>
        <div class="f" style="grid-column:span 3"><label>Ship-to address *</label><input id="qShA" value="${esc(q.extra.ship.address || '')}" placeholder="Site / godown address"></div>
        <div class="f"><label>City</label><input id="qShC" value="${esc(q.extra.ship.city || '')}"></div>
        <div class="f"><label>State</label><input id="qShSt" value="${esc(q.extra.ship.state || '')}" placeholder="Tamil Nadu"></div>
        <div class="f"><label>Pincode</label><input id="qShP" value="${esc(q.extra.ship.pincode || '')}" maxlength="6"></div></div></div>
    <div class="tw" style="overflow:visible;max-height:none"><table class="irow qlines"><tr><th>#</th><th>Item (SAP item master)</th><th>Free text</th><th>Form</th><th class="r">Nos</th><th class="r">Qty</th><th>Unit</th><th class="r">Rate (₹)</th><th class="r">Disc %</th><th class="r">Amount</th><th></th></tr>
      <tbody id="qL">${q.lines.map(lineRow).join('')}</tbody></table></div>
    ${ed ? `<div class="row" style="gap:8px;align-items:center;margin-top:6px"><button class="btn sm" id="qAdd">+ Add item</button><button class="btn sm sec" id="qTxt" title="Download the item list (no rates) as a .txt file — to get rates before making the quotation">⤓ Item list (.txt)</button><span class="small muted">🗑 removes an item · ⧉ copies it into a new line below${q.rev ? ` · this is revision R${q.rev} — change, add or remove items, then save or send` : ''}</span></div>` : ''}
    <div style="display:grid;grid-template-columns:1fr 330px;gap:16px;margin-top:10px">
      <div class="fg" style="grid-template-columns:1fr 1fr;align-content:start">
        <div class="f" style="grid-column:1/-1"><label>Other charges — per MT (× total tonnage) or lump sum; GST applies</label>
          <table class="irow small" id="qCh">${q.charges.map((c, k) => chRow(c, k)).join('')}</table>
          ${ed ? '<button class="btn sm sec" id="qChAdd">+ Add charge</button>' : ''}</div>
        <div class="f"><label>GST %</label><input id="qGp" type="number" min="0" max="28" step="0.01" value="${esc(q.gst_pct ?? 18)}"></div>
        <div class="f"><label>Payment terms</label><input id="qPy" value="${esc(q.extra.v ? (q.payment || '') : (q.payment || QDEF.payment || 'Advance 100%'))}" placeholder="Advance 100%"></div>
        <div class="f"><label>Transport (terms)</label><input id="qTr" value="${esc(q.extra.v ? (q.extra.transport ?? '') : (q.extra.transport || q.delivery || QDEF.transport || 'Transport your scope'))}" placeholder="e.g. TRANSPORT INCLUDED & UNLOADING YOUR SCOPE"></div>
        <div class="f"><label>Make</label><input id="qMk" value="${esc(q.extra.v ? (q.extra.make ?? '') : (q.extra.make || QDEF.make || 'SAIL/VSP'))}" placeholder="${esc(QDEF.make || 'SAIL/VSP')}"></div>
        <div class="f"><label>Handling</label><input id="qHa" value="${esc(q.extra.v ? (q.extra.handling ?? '') : (q.extra.handling || QDEF.handling || 'weightment charges extra at actual'))}" placeholder="${esc(QDEF.handling || 'weightment charges extra at actual')}"></div>
        <div class="f"><label>Customer PO No</label><input id="qPo" value="${esc(q.extra.po_no || '')}"></div>
        <div class="f"><label>LC No</label><input id="qLc" value="${esc(q.extra.lc_no || '')}"></div>
        <div class="f"><label>Handled by <span class="muted small">(name and mobile printed on the PDF)</span></label><select id="qHd">${(() => { const cur = q.extra.handler || q.owner_email || S.me.key, all = M.quoteStaff || S.meta.staff;
          const list = all.some(x => x.email === cur) ? all : [{ email: cur, name: cur }, ...all];
          return list.map(x => `<option value="${esc(x.email)}" ${x.email === cur ? 'selected' : ''}>${esc(x.name || x.email)}</option>`).join(''); })()}</select></div>
        <div class="f" style="grid-column:1/-1"><label>Remark (printed in the box under the items, e.g. "Transport")</label><input id="qRm" value="${esc(q.extra.remark || '')}"></div>
        <div class="f" style="grid-column:1/-1"><label>Other notes (printed under "Others" in the terms)</label><textarea id="qN" rows="2">${esc(q.notes || '')}</textarea></div>
        <input type="hidden" id="qT" value="${esc(q.terms || '')}"><input type="hidden" id="qDl" value="${esc(q.delivery || '')}">
      </div>
      <div class="card" style="margin:0;align-self:start" id="qTot"></div>
    </div>
    ${q.id ? `<div class="small" style="margin-top:6px">${(q.sent_log || []).length ? `<a href="#" id="qLog">📨 Send log (${q.sent_log.length})</a> · last: ${(x => `${x.ok ? '✅' : '⚠️'} ${x.via === 'email' ? 'Email' : 'WhatsApp'} ${fdt(x.at)}`)(q.sent_log[q.sent_log.length - 1])}` : '<span class="muted">📨 Not sent yet</span>'}</div>
      ${(q._revisions || []).length > 1 ? `<div class="small" style="margin-top:4px">Revisions: ${q._revisions.map(r => r.id === q.id ? `<b>${esc(r.ref)}</b>` : `<a href="#" data-rev="${r.id}">${esc(r.ref)}</a> (${QT_L[r.status]})`).join(' · ')}</div>` : ''}` : ''}
    <div class="err" id="qErr"></div>
    <div class="acts">
      ${q.id && st === 'draft' && canEdit() ? '<button class="btn danger" id="qDel">Delete draft</button>' : ''}
      ${q.id && canEdit() && ['draft', 'sent', 'accepted', 'rejected', 'expired'].includes(st) ? `<button class="btn sec" id="qRev">↻ Revise (new version)</button><button class="btn sec" id="qRevT" data-to="${q.doc_type === 'proforma' ? 'quote' : 'proforma'}">↻ Revise as ${q.doc_type === 'proforma' ? 'Quotation' : 'Proforma Invoice'}</button>` : ''}
      ${q.id && canEdit() && ['sent', 'expired', 'accepted', 'rejected'].includes(st) ? `<button class="btn sec" id="qConv">${st === 'accepted' ? '✓ Converted — change' : st === 'rejected' ? '✗ Not converted — change' : 'Converted? Mark it'}</button>` : ''}
      <span class="sp"></span>
      <button class="btn sec" id="qView" title="Save and view the quotation PDF here, then send it">👁 View</button>
      <button class="btn sec" id="qSo" title="Excel of the item lines in your SAP Sales Order column order — copy and paste into the SO">⤓ SAP SO Excel</button>
      ${q.id && canEdit() && q.status !== 'draft' ? '<button class="btn sec" id="qFu" title="Set a date and time to follow up — the quote owner gets a WhatsApp reminder">📅 Follow-up</button>' : ''}
      ${q.id ? `<a class="btn sec" href="${esc(q.link)}" target="_blank" rel="noopener">Open PDF</a>` : ''}
      <button class="btn sec" id="qPrint">🖨 Print</button>
      <button class="btn sec" onclick="closeModal()">Close</button>
      ${ed ? '<button class="btn sec" id="qSave">Save draft</button><button class="btn" id="qSend">Save & send…</button>' : ''}
    </div>`, 'wide xwide');
  if (!ed) $$('.modal input,.modal select,.modal textarea').forEach(x => x.disabled = true);

  const readTop = () => ({ company: $('#qC').value, contact: $('#qP').value, phone: $('#qM').value, email: $('#qE').value, gstin: $('#qG').value.toUpperCase(), address: $('#qA').value,
    city: $('#qCi').value, state: $('#qSt').value, pincode: $('#qPi').value, owner_email: $('#qO').value, quote_date: $('#qD').value, valid_until: $('#qV').value,
    delivery: $('#qDl').value, payment: $('#qPy').value, gst_pct: $('#qGp').value, notes: $('#qN').value, terms: $('#qT').value,
    charges: $$('#qCh tr').map(tr => { const basis = tr.querySelector('[data-c="basis"]').value, v = tr.querySelector('[data-c="val"]').value;
      return basis === 'mt' ? { label: tr.querySelector('[data-c="label"]').value.trim(), basis, rate: v } : { label: tr.querySelector('[data-c="label"]').value.trim(), basis, amount: v }; }),
    extra: { v: 2, transport: $('#qTr').value, make: $('#qMk').value, handling: $('#qHa').value, po_no: $('#qPo').value, lc_no: $('#qLc').value, handler: $('#qHd').value, remark: $('#qRm').value,
      ship: $('#qShS').checked ? { same: true } : { same: false, name: $('#qShN').value, address: $('#qShA').value, city: $('#qShC').value, pincode: $('#qShP').value, gstin: $('#qShG').value.toUpperCase(), state: $('#qShSt').value } } });
  // Quantity: a comma or a dot is the decimal point — 7,700 and 7.700 both mean 7.7 MT (never 7700).
  // Rate / Nos / Disc: commas are thousands separators (66,000 = 66000).
  const NUMF = ['qty', 'rate', 'nos', 'disc'];
  const readLines = () => $$('#qL tr').forEach(tr => { const l = q.lines[+tr.dataset.li]; tr.querySelectorAll('[data-f]').forEach(x => {
    const f = x.dataset.f, v = x.value.trim();
    l[f] = !NUMF.includes(f) || v === '' ? x.value : String(Number(f === 'qty' ? qtyText(v) : v.replace(/[,\s]/g, '')) || 0); });
    const c = tr.querySelector('[data-cut]'); if (c) l.cut = c.checked; });
  S.mctx = { k: 'quote', get: () => { readLines(); Object.assign(q, readTop()); return q; } };
  const recalc = () => {
    readLines(); Object.assign(q, readTop());
    const t = quoteTotals(q);
    $$('#qL tr').forEach(tr => { const a = t.lines[+tr.dataset.li]; tr.querySelector('[data-amt]').textContent = inr2(a?.amount); });
    $$('#qCh tr').forEach(tr => { const basis = tr.querySelector('[data-c="basis"]').value, v = Number(tr.querySelector('[data-c="val"]').value) || 0, o = tr.querySelector('[data-camt]');
      tr.querySelector('[data-c="val"]').placeholder = basis === 'mt' ? '₹ per MT' : '₹ total';
      const cut = /\bcut/i.test(tr.querySelector('[data-c="label"]')?.value || ''), mq = cut ? t.cutq : t.qty, fm = x => num(x).toLocaleString('en-IN', { maximumFractionDigits: 3 });
      const why = cut ? ` <span class="muted" title="Only the lines ticked ✂ Cutting are charged for cutting">(${t.cutq ? 'lines ticked ✂ Cutting' : 'tick ✂ Cutting on the lines to charge'})</span>` : '';
      o.innerHTML = basis === 'mt' ? (v ? `${inr2(v)} × ${fm(mq)} MT = <b>${inr2(v * mq)}</b>${why}` : `<span class="muted">× ${fm(mq)} MT</span>${why}`) : (v ? `<b>${inr2(v)}</b>` : ''); });
    const row = (k, v, b) => `<div style="display:flex;justify-content:space-between;padding:3px 0;${b ? 'font-weight:700;font-size:15px;border-top:2px solid #0A2B66;margin-top:4px;padding-top:6px' : ''}"><span class="${b ? '' : 'muted'}">${k}</span><span>${v}</span></div>`;
    $('#qTot').innerHTML = row('Sub total', inr2(t.subtotal)) + t.charges.map(c => row(esc(c.label), inr2(c.amount))).join('')
      + (t.intra ? row(`CGST ${t.pct / 2}%`, inr2(t.cgst)) + row(`SGST ${t.pct / 2}%`, inr2(t.sgst)) : row(`IGST ${t.pct}%`, inr2(t.igst)))
      + (t.round ? row('Round off', inr2(t.round)) : '') + row('Net amount', inr2(t.total), true)
      + `<div class="small muted" style="margin-top:6px">${t.intra ? 'Tamil Nadu customer → CGST + SGST' : 'Other state → IGST'}${t.qty ? ` · ${num(t.qty).toLocaleString('en-IN')} MT` : ''}</div>`
      + bigQty().map(b => `<div class="small" style="color:var(--bad,#b42318);margin-top:4px">⚠ Line ${b.n}: ${num(b.qty).toLocaleString('en-IN')} MT — check the quantity (Kg typed as MT?)</div>`).join('');
  };
  // a tonnage line over 200 MT is almost always a typo or Kg entered as tonnes (1700 for 1.7 MT / 17 MT)
  const bigQty = () => q.lines.map((l, i) => ({ n: i + 1, qty: num(l.qty), mt: isMtUnit(l.uom || 'MT'), ok: l.unit_ok })).filter(x => x.mt && x.qty > 200 && !x.ok);
  // read = false when the lines were just changed in code (picked item, removed line): re-reading the screen would undo it
  const redraw = (read = true) => { if (read) readLines(); $('#qL').innerHTML = q.lines.map(lineRow).join(''); bindLines(); recalc(); };
  const setItem = (i, it) => { const l = q.lines[i]; Object.assign(l, { item_code: it.item_code, description: it.name, hsn: it.hsn || l.hsn || '', uom: showUnit(it.uom || l.uom), _hint: it });
    if (!l.form && sapForm(it.form)) l.form = sapForm(it.form);   // Form from the SAP item master when not picked
    if (!Number(l.rate) && it.price) l.rate = Math.round(it.price * 100) / 100;
    if (manualWt(l.form)) l.tpc = ''; else { const v = sapPieceMt(it.name, l.ftext, l.form) || (it.wt?.mt ? Math.round(it.wt.mt * 10000) / 10000 : null); if (v) l.tpc = String(v); }   // weight chart (else SAP's item weight)
    const t = Number(qtyText(l.tpc)); if (t > 0 && Number(l.nos) > 0 && isMtUnit(l.uom)) l.qty = Math.round(t * Number(l.nos) * 1000) / 1000; };
  // Nos ⇄ Qty from the Tonnage / pc the user typed (free text; used only when it is a number)
  // Tonnage / pc worked out like SAP from the item size + Free text length, unless someone typed their own figure
  function autoTpc(tr) {
    const d = tr.querySelector('[data-f="description"]').value, ft = tr.querySelector('[data-f="ftext"]').value;
    const fm = tr.querySelector('[data-f="form"]')?.value || '';
    const v = sapPieceMt(d, ft, fm);
    if (manualWt(fm)) {   // switched to Cut to Length: drop the worked-out weight, and the Qty too if it was only that figure
      const tp = tr.querySelector('[data-f="tpc"]'), qy = tr.querySelector('[data-f="qty"]'), n = Number(tr.querySelector('[data-f="nos"]').value), t = Number(qtyText(tp.value));
      if (t > 0 && n > 0 && Math.abs(Number(qtyText(qy.value)) - t * n) < 0.001) { qy.value = ''; recalc(); }
      tp.value = '';
    }
    if (v) { tr.querySelector('[data-f="tpc"]').value = String(v); convert(tr, 'tpc'); recalc(); }
    const w = tr.querySelector('[data-wt]'); if (w) w.textContent = wtText(d, ft, tr.querySelector('[data-f="nos"]').value, fm); lenMark(tr);
  }
  function convert(tr, f) {
    if (manualWt(tr.querySelector('[data-f="form"]')?.value)) return;   // Cut to Length: Qty and Nos stay as typed
    const t = Number(qtyText(tr.querySelector('[data-f="tpc"]').value)), uom = tr.querySelector('[data-f="uom"]').value; if (!(t > 0) || !isMtUnit(uom)) return;
    const n = tr.querySelector('[data-f="nos"]'), qy = tr.querySelector('[data-f="qty"]');
    if ((f === 'nos' || f === 'tpc') && Number(n.value) > 0) qy.value = q3(t * Number(n.value));
    if (f === 'qty' && Number(qtyText(qy.value)) > 0) {   // Qty typed → Nos worked out (nearest whole piece), and the line under the item updated
      n.value = String(Math.max(1, Math.round(Number(qtyText(qy.value)) / t)));
      const w = tr.querySelector('[data-wt]'), d = tr.querySelector('[data-f="description"]').value;
      if (w) w.textContent = wtText(d, tr.querySelector('[data-f="ftext"]').value, n.value, tr.querySelector('[data-f="form"]')?.value);
    }
  }
  let tmr = null;
  function bindLines() {
    $$('#qL tr').forEach(tr => {
      const i = +tr.dataset.li, inp = tr.querySelector('[data-f="description"]'), dd = tr.querySelector('.qdd');
      lenMark(tr);
      tr.querySelectorAll('[data-unit]').forEach(btn => btn.onclick = e => { e.preventDefault(); readLines(); const l = q.lines[i];
        if (btn.dataset.unit === 'Kg') { l.uom = 'Kg'; const r = num(l.rate); if (r >= 1000) l.rate = Math.round(r / 1000 * 100) / 100; }
        l.unit_ok = true; redraw(false); });
      const us = tr.querySelector('[data-f="uom"]');
      if (us) { let prev = us.value; us.addEventListener('change', () => {   // MT ⇄ Kg: the quantity stays as typed, the rate follows the unit (₹58,000/MT = ₹58/Kg)
        const r = tr.querySelector('[data-f="rate"]'), v = num(r.value), now = us.value;
        if (v > 0 && /^kgs?$/i.test(now) && isMtUnit(prev) && v >= 1000) r.value = String(Math.round(v / 1000 * 100) / 100);
        else if (v > 0 && isMtUnit(now) && /^kgs?$/i.test(prev) && v < 1000) r.value = String(Math.round(v * 1000));
        prev = now; q.lines[i].unit_ok = true; recalc(); }); }
      tr.querySelectorAll('[data-f]').forEach(x => x.oninput = () => { if (x !== inp) {
        if (x.dataset.f === 'tpc') q.lines[i].tpc_manual = !!x.value.trim();   // typed by hand → keep it; cleared → back to the SAP-style figure
        if (x.dataset.f === 'ftext' || x.dataset.f === 'form' || (x.dataset.f === 'tpc' && !x.value.trim())) autoTpc(tr);
        if (['nos', 'qty', 'tpc'].includes(x.dataset.f)) convert(tr, x.dataset.f);
        if (x.dataset.f === 'nos') { const w = tr.querySelector('[data-wt]'); if (w) w.textContent = wtText(inp.value, tr.querySelector('[data-f="ftext"]').value, x.value, tr.querySelector('[data-f="form"]')?.value); lenMark(tr); }
        recalc(); } });
      inp.addEventListener('input', () => autoTpc(tr));
      const ck = tr.querySelector('[data-cut]'); if (ck) ck.onchange = () => recalc();
      const qi = tr.querySelector('[data-f="qty"]'); qi.onblur = () => { if (qi.value !== '') { qi.value = q3(qi.value); recalc(); } };
      tr.querySelectorAll('[data-pick]').forEach(a => a.onclick = e => { e.preventDefault(); readLines(); setItem(i, q.lines[i].matches[+a.dataset.pick]); redraw(false); });
      const dup = tr.querySelector('[data-dup]'); if (dup) dup.onclick = () => { readLines(); const c = JSON.parse(JSON.stringify(q.lines[i])); q.lines.splice(i + 1, 0, c); redraw(false); };
      const del = tr.querySelector('[data-del]'); if (del) del.onclick = () => { if ((q.lines[i].description || '').trim() && !confirm(`Remove "${q.lines[i].description}" from the quotation?`)) return; readLines(); q.lines.splice(i, 1); if (!q.lines.length) q.lines.push({ uom: 'MT', cut: false }); redraw(false); };
      if (!ed) return;
      inp.oninput = () => { q.lines[i].item_code = null; clearTimeout(tmr); const v = inp.value.trim(); if (v.length < 2) { dd.classList.add('hidden'); return; }
        tmr = setTimeout(async () => {
          const r = await api('/api/crm', { action: 'item_search', q: v });
          dd.innerHTML = r.items.length ? r.items.map((it, k) => `<div data-k="${k}" style="padding:6px 10px;cursor:pointer;border-bottom:1px solid #eef1f5"><b>${esc(it.name)}</b>
              <div class="small muted">${esc(it.item_code)}${it.group ? ' · ' + esc(it.group) : ''}${it.price ? ' · ' + inr2(it.price) : ''}${it.free != null ? ` · <b style="color:${num(it.free) > 0 ? 'var(--ok)' : 'var(--bad)'}">stock ${num(it.free).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${esc(showUnit(it.uom || ''))} free</b>` : ''}</div></div>`).join('')
            : `<div style="padding:8px 10px" class="small muted">No SAP item has all these words — keep it as typed (free text) or try fewer words.</div>`;
          dd.classList.remove('hidden');
          dd.querySelectorAll('[data-k]').forEach(o => o.onmousedown = e => { e.preventDefault(); readLines(); setItem(i, r.items[+o.dataset.k]); dd.classList.add('hidden'); redraw(false); });
        }, 250); };
      inp.onblur = () => setTimeout(() => dd.classList.add('hidden'), 150);
    });
  }
  bindLines(); recalc();
  (async () => { const need = [...new Set(q.lines.filter(l => l.item_code && !l._hint).map(l => l.item_code))]; if (!need.length) return;
    try { const r = await api('/api/crm', { action: 'item_info', codes: need }); const by = Object.fromEntries(r.items.map(x => [x.item_code, x]));
      let any = false; q.lines.forEach(l => { if (l.item_code && !l._hint && by[l.item_code]) { l._hint = by[l.item_code]; any = true; } }); if (any && $('#qL')) { readLines(); redraw(false); } } catch { /* stock is a nice-to-have */ } })();
  ['#qGp', '#qG', '#qSt'].forEach(s => $(s).oninput = recalc);
  const bindCh = () => $$('#qCh input, #qCh select').forEach(x => { x.oninput = recalc; x.onchange = recalc; }); bindCh();
  if ($('#qChAdd')) $('#qChAdd').onclick = () => { $('#qCh').insertAdjacentHTML('beforeend', chRow({ label: '', basis: 'mt', rate: '' }, $$('#qCh tr').length)); bindCh(); };
  if (ed) gstAuto({ g: '#qG', company: '#qC', address: '#qA', city: '#qCi', state: '#qSt', pincode: '#qPi', contact: '#qP', phone: '#qM', email: '#qE' });
  // customer name → SAP customers as you type; picking one fills GSTIN, address, city, state, pincode, contact, mobile and email from SAP
  if (ed) {
    const ci = $('#qC'), wrap = ci.parentElement; wrap.style.position = 'relative';
    const dd = document.createElement('div'); dd.className = 'sapdd';
    dd.style.cssText = 'position:absolute;left:0;right:0;top:100%;z-index:50;background:#fff;border:1px solid #d0d5dd;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,.12);max-height:280px;overflow:auto;display:none';
    wrap.appendChild(dd);
    const note = document.createElement('div'); note.className = 'small muted'; note.style.marginTop = '3px'; wrap.appendChild(note);
    if (q.card_code) note.innerHTML = `SAP customer <b>${esc(q.card_code)}</b>`;
    let tm = null, seq = 0, rows = [];
    const put = (sel, v, force) => { const el = $(sel); if (!el || !v) return; if (force || !el.value.trim()) { el.value = v; el.dispatchEvent(new Event('input')); } };
    const pick = r => {
      dd.style.display = 'none'; ci.value = r.company; q.card_code = r.card_code;
      put('#qG', r.gstin, true); put('#qA', String(r.address || '').replace(/"/g, '').replace(/\s*,\s*(,\s*)+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, ''), true); put('#qCi', r.city, true); put('#qSt', r.state, true); put('#qPi', r.pincode, true);
      put('#qP', r.contact); put('#qM', String(r.phone || '').replace(/\D/g, '').slice(-10)); put('#qE', r.email);
      note.innerHTML = `✓ Filled from SAP customer <b>${esc(r.card_code)}</b>${r.frozen ? ' <span class="chip bad">frozen in SAP</span>' : ''} — check and change anything as needed`;
    };
    const look = async () => {
      const t = ci.value.trim(), my = ++seq;
      if (t.replace(/\W/g, '').length < 3) { dd.style.display = 'none'; return; }
      let r; try { r = await api('/api/crm', { action: 'sap_customer_find', q: t }); } catch { return; }
      if (my !== seq) return;
      rows = r.rows || [];
      if (!rows.length) { dd.style.display = 'none'; return; }
      dd.innerHTML = `<div class="small muted" style="padding:6px 10px;border-bottom:1px solid #eee">SAP customers — pick one to fill the details</div>` + rows.map((x, i) => `<div data-si="${i}" style="padding:7px 10px;cursor:pointer;border-bottom:1px solid #f2f4f7">
        <b>${esc(x.company)}</b> <span class="small muted">${esc(x.card_code)}${x.frozen ? ' · frozen' : ''}</span>
        <div class="small muted">${esc([x.gstin, x.city, x.state].filter(Boolean).join(' · '))}</div></div>`).join('');
      dd.style.display = '';
      dd.querySelectorAll('[data-si]').forEach(el => { el.onmouseenter = () => el.style.background = '#f5f8ff'; el.onmouseleave = () => el.style.background = '';
        el.onmousedown = e => { e.preventDefault(); pick(rows[+el.dataset.si]); }; });
    };
    ci.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(look, 300); });   // the SAP link only changes when another customer is picked
    ci.addEventListener('blur', () => setTimeout(() => { dd.style.display = 'none'; }, 150));
    ci.addEventListener('keydown', e => { if (e.key === 'Escape') dd.style.display = 'none'; });
  }
  $('#qShS').onchange = () => { $('#qShB').style.display = $('#qShS').checked ? 'none' : ''; };
  // item list alone as plain text, to send for rates before the quotation is made
  // the person printed on the PDF follows the owner (Venkades Babu's quotes always show his name; others can still pick someone else after)
  if ($('#qO') && $('#qHd')) $('#qO').addEventListener('change', () => { const v = $('#qO').value;
    if (![...$('#qHd').options].some(o => o.value === v)) $('#qHd').add(new Option($('#qO').selectedOptions[0]?.text || v, v));
    $('#qHd').value = v; });
  if ($('#qTxt')) $('#qTxt').onclick = () => { readLines(); itemListTxt({ ref: q.ref, cust: (($('#qC') || {}).value || q.company || '').trim(),
    items: q.lines.map(l => ({ name: l.description, code: l.item_code, ftext: l.ftext, form: l.form, nos: l.nos, qty: l.qty, unit: showUnit(l.uom) })) }); };
  if ($('#qAdd')) $('#qAdd').onclick = () => { readLines(); q.lines.push({ uom: 'MT', cut: false }); redraw(false); $$('#qL [data-f="description"]').pop().focus(); };
  $$('[data-rev]').forEach(a => a.onclick = e => { e.preventDefault(); openQuote(+a.dataset.rev); });

  const save = async () => {
    readLines(); Object.assign(q, readTop()); $('#qErr').textContent = '';
    if (!$('#qShS').checked && !$('#qShA').value.trim()) { $('#qShA').focus(); throw new Error('Enter the Ship-to address, or tick "Ship-to address same as Bill-to address"'); }
    const ask = q.lines.map((l, k) => askUnit(l) ? k + 1 : 0).filter(Boolean);
    if (ask.length) { redraw(false); throw new Error(`Line ${ask.join(', ')}: choose Kg or MT for the quantity first`); }
    const big = bigQty();
    if (big.length && !confirm(`Please check the quantity:\n${big.map(b => `Line ${b.n}: ${num(b.qty).toLocaleString('en-IN')} MT`).join('\n')}\n\nThat is very large for one quotation — was it entered in Kg? Click OK to save as it is, Cancel to correct it.`)) return;
    const body = { action: 'quote_save', id: q.id || null, doc_type: q.doc_type, enquiry_id: q.enquiry_id || null, lead_id: q.lead_id || null, card_code: q.card_code || null,
      create_enquiry: !!q.create_enquiry, source_doc: q.source_doc || null, mail_party_id: q.mail_party_id || null, mail_id: q.mail_id || null, ...readTop(),
      lines: q.lines.filter(l => (l.description || '').trim() || l.item_code).map(l => ({ item_code: l.item_code, description: l.description, hsn: l.hsn, nos: l.nos, uom: l.uom, qty: l.qty, rate: l.rate, disc: l.disc, src: l.src, note: l.note, ftext: l.ftext, form: l.form, tpc: l.tpc, unit_ok: l.unit_ok, cut: !!l.cut })) };
    const r = await api('/api/crm', body);
    q.id = r.id; q.ref = r.ref; if (r.enquiry_id) q.enquiry_id = r.enquiry_id; q.create_enquiry = false; q.mail_party_id = null;
    return r;
  };
  // Print: save first (so the print matches the screen), then print the quotation PDF from a hidden frame
  $('#qPrint').onclick = async () => {
    const btn = $('#qPrint'); btn.disabled = true; btn.textContent = 'Preparing…'; $('#qErr').textContent = '';
    try {
      if (ed) { const r = await save(); if (!r) { btn.disabled = false; btn.textContent = '🖨 Print'; return; } toast(`${r.ref} saved`); }
      if (!q.id) throw new Error('Save the quotation first');
      const g = await api('/api/crm', { action: 'quote_get', id: q.id });
      const path = '/q/' + g.quote.token + '?print=' + Date.now();
      printPdf(path, g.quote.link);
    } catch (e) { $('#qErr').textContent = e.message; }
    btn.disabled = false; btn.textContent = '🖨 Print';
  };
  if ($('#qFu')) $('#qFu').onclick = () => quoteFuModal(q.id);
  $('#qSo').onclick = async () => { try { if (ed) { const r = await save(); if (!r) return; } readLines(); await sapSoXlsx(q); } catch (e) { $('#qErr').textContent = e.message; } };
  // View: save (so the PDF matches the screen), then show the PDF inside the CRM with Send / Print / Back to edit
  $('#qView').onclick = async () => {
    const btn = $('#qView'); btn.disabled = true; btn.textContent = 'Preparing…'; $('#qErr').textContent = '';
    try {
      if (ed) { const r = await save(); if (!r) { btn.disabled = false; btn.textContent = '👁 View'; return; } }
      if (!q.id) throw new Error('Save the quotation first');
      quoteViewModal(q.id, ed);
    } catch (e) { $('#qErr').textContent = e.message; btn.disabled = false; btn.textContent = '👁 View'; }
  };
  if ($('#qSave')) $('#qSave').onclick = async () => { try { const r = await save(); toast(`${r.ref} saved`); closeModal(); route(); } catch (e) { $('#qErr').textContent = e.message; } };
  if ($('#qLog')) $('#qLog').onclick = e => { e.preventDefault(); sendLogModal(q); };
  if ($('#qSend')) $('#qSend').onclick = async () => { try { const r = await save(); if (!r) return; sendQuoteModal(q.id); } catch (e) { $('#qErr').textContent = e.message; } };
  if ($('#qDel')) $('#qDel').onclick = async () => { if (!confirm(`Delete draft ${q.ref}?`)) return; await api('/api/crm', { action: 'quote_delete', id: q.id }); closeModal(); route(); };
  $$('[data-doct]').forEach(b => b.onclick = () => { q.doc_type = b.dataset.doct; $$('[data-doct]').forEach(x => x.className = 'btn sm ' + (x.dataset.doct === q.doc_type ? '' : 'sec')); $('#qDocT').textContent = DOCN[q.doc_type].toLowerCase(); });
  if ($('#qRevT')) $('#qRevT').onclick = async () => {
    const to = $('#qRevT').dataset.to;
    if (!confirm(`Make ${DOCN[to]} from ${q.ref}? It gets its own ${to === 'proforma' ? 'PI' : 'QT'} number as a new draft; ${q.ref} stays on record as "Revised".`)) return;
    try { if (ed) await save(); const r = await api('/api/crm', { action: 'quote_revise', id: q.id, to_type: to }); toast(`${r.ref} (${DOCN[to]}) created — check and send it`); openQuote(r.id); }
    catch (e) { $('#qErr').textContent = e.message; } };
  if ($('#qRev')) $('#qRev').onclick = async () => {
    if (!confirm(`Make a new revision of ${q.ref}? This one stays on record as "Revised".`)) return;
    try { if (ed) await save(); const r = await api('/api/crm', { action: 'quote_revise', id: q.id }); toast(`${r.ref} created — edit and send it`); openQuote(r.id); }
    catch (e) { $('#qErr').textContent = e.message; } };
  if ($('#qConv')) $('#qConv').onclick = () => convModal(q);
}

// Converted or not: users mark it themselves (SAP auto-match still marks it on its own when an SO turns up)
function convModal(q) {
  const rs = q._rejectReasons || S.meta.rejectReasons || [], st = q.status;
  modal(`<h2>${esc(q.ref)} — converted to an order?</h2>
    <p class="small muted">${esc(q.company || '')} · ${inr2(q.total)}${q.so_num ? ` · SAP SO ${esc(q.so_num)} already matched` : ''}</p>
    <div class="f"><label><input type="radio" name="cv" value="accepted" ${st === 'accepted' ? 'checked' : ''}> ✓ Converted — customer placed the order</label></div>
    <div class="f"><label><input type="radio" name="cv" value="rejected" ${st === 'rejected' ? 'checked' : ''}> ✗ Not converted</label></div>
    <div class="f" id="cvRw" style="display:${st === 'rejected' ? '' : 'none'};margin-left:22px"><label>Why not? *</label><select id="cvR">${opts(rs, rs.includes(q.reject_reason) ? q.reject_reason : q.reject_reason ? 'Other' : '', '—')}</select>
      <div id="cvOw" style="display:${q.reject_reason && !rs.includes(q.reject_reason) ? '' : 'none'};margin-top:6px"><label style="color:#B42318">Exact details *</label><textarea id="cvO" rows="2" maxlength="110" placeholder="e.g. Customer bought from a local trader at a lower price">${esc(q.reject_reason && !rs.includes(q.reject_reason) ? q.reject_reason.replace(/^Other – /, '') : '')}</textarea></div></div>
    ${['accepted', 'rejected'].includes(st) ? '<div class="f"><label><input type="radio" name="cv" value="sent"> Not decided yet (undo)</label></div>' : ''}
    <div class="err" id="cvE"></div><div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="cvGo">Save</button></div>`);
  $('#cvR').onchange = () => { const o = $('#cvR').value === 'Other'; $('#cvOw').style.display = o ? '' : 'none'; if (o) $('#cvO').focus(); };
  $$('[name=cv]').forEach(x => x.onchange = () => { $('#cvRw').style.display = x.value === 'rejected' && x.checked ? '' : 'none'; });
  $('#cvGo').onclick = async () => {
    const v = ($$('[name=cv]').find(x => x.checked) || {}).value;
    if (!v) return $('#cvE').textContent = 'Pick converted or not converted';
    if (v === st && v !== 'rejected') return closeModal();
    if (v === 'rejected' && $('#cvR').value === 'Other' && !$('#cvO').value.trim()) { $('#cvO').focus(); return $('#cvE').textContent = 'Type the exact details'; }
    try { const r = await api('/api/crm', { action: 'quote_status', id: q.id, status: v, reason: v === 'rejected' ? ($('#cvR').value === 'Other' ? 'Other – ' + $('#cvO').value.trim() : $('#cvR').value) : null });
      closeModal(); route();
      if (v === 'accepted' && r.sap) sapQueuedNote(q.ref, r.sap); else toast(v === 'accepted' ? 'Marked converted' : v === 'rejected' ? 'Marked not converted' : 'Back to undecided'); } catch (e) { $('#cvE').textContent = e.message; }
  };
}

async function quoteViewModal(id, ed = canEdit()) {
  const g = await api('/api/crm', { action: 'quote_get', id }), q = g.quote, path = '/q/' + q.token + '?v=' + Date.now();
  modal(`<h2 style="margin-bottom:4px">${esc(q.ref)} — ${esc(q.company || '')} <span class="chip">${esc(QT_L[q.status] || q.status)}</span></h2>
    <p class="small muted" style="margin:0 0 8px"><b>${inr2(q.total)}</b> incl. GST · valid till ${fdate(q.valid_until)} · check the PDF below before sending.</p>
    <iframe src="${esc(path)}" title="${esc(q.ref)} PDF" style="width:100%;height:72vh;border:1px solid #d9dee7;border-radius:8px;background:#f4f6f8"></iframe>
    <div class="err" id="qvErr"></div><div class="small" id="qvSap"></div>
    <div class="acts">
      <button class="btn sec" id="qvBack">← Back to edit</button><span class="sp"></span>
      ${ed && q.status === 'accepted' ? '<button class="btn sec" id="qvToSap" title="Put this converted quotation into SAP as a sales order">➜ Send to SAP</button>' : ''}
      <a class="btn sec" href="${esc(q.link)}" target="_blank" rel="noopener">Open in new tab</a>
      <button class="btn sec" id="qvSo">⤓ SAP SO Excel</button>
      ${ed && q.status !== 'draft' ? '<button class="btn sec" id="qvFu">📅 Follow-up</button>' : ''}
      <button class="btn sec" id="qvPrint">🖨 Print</button>
      <button class="btn sec" onclick="closeModal()">Close</button>
      ${ed ? '<button class="btn" id="qvSend">Send…</button>' : ''}
    </div>`, 'wide xwide');
  $('#qvBack').onclick = () => openQuote(id);
  if ($('#qvFu')) $('#qvFu').onclick = () => quoteFuModal(id);
  $('#qvSo').onclick = () => sapSoXlsx(q).catch(e => { $('#qvErr').textContent = e.message; });
  if (q.status === 'accepted') api('/api/crm', { action: 'sapout_quote', quote_id: q.id }).then(r => { const o = r.row, el = $('#qvSap'); if (!el) return;
    if (q.so_num && !o) el.innerHTML = `SAP: <span class="chip ok">SO ${esc(q.so_num)}</span>`;
    else if (o) { el.innerHTML = `SAP: ${sapOutChip(o)}${o.doc_num ? ` <b>${o.mode === 'order' ? 'Sales Order' : 'Draft'} ${esc(o.doc_num)}</b>` : ''}${o.error ? ` <span class="err">${esc(o.error)}</span>` : ''}${(o.problems || []).length && o.status !== 'posted' ? `<ul style="margin:4px 0 0 18px">${o.problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''} <a href="#/sapout" onclick="closeModal()">SAP Orders →</a>`;
      if (['posted', 'sending', 'queued'].includes(o.status) && $('#qvToSap')) $('#qvToSap').remove(); } }).catch(() => {});
  if ($('#qvToSap')) $('#qvToSap').onclick = async () => { $('#qvErr').textContent = ''; try { const r = await api('/api/crm', { action: 'sapout_send', quote_id: q.id }); closeModal(); sapQueuedNote(q.ref, r); } catch (e) { $('#qvErr').textContent = e.message; } };
  $('#qvPrint').onclick = () => printPdf('/q/' + q.token + '?print=' + Date.now(), q.link);
  if ($('#qvSend')) $('#qvSend').onclick = () => sendQuoteModal(id);
}

// Follow-up on a quotation: date + time (+ note); the quote owner gets a WhatsApp reminder then, and it shows in Follow-ups
function quoteFuHtml(q, fu, who0 = 'quote owner', past = null) {
  const d = fu ? d10(fu.follow_up_at) : new Date(Date.now() + 5.5 * 3600e3 + 2 * 864e5).toISOString().slice(0, 10);
  const t = fu?.follow_up_ts ? new Date(new Date(fu.follow_up_ts).getTime() + 5.5 * 3600e3).toISOString().slice(11, 16) : '11:00';
  const who = M => (S.meta.staff.find(x => x.email === M) || {}).name || M || '—';
  return `<div class="card" style="padding:10px 12px;margin:10px 0;background:#F4F6F8">
    <div class="small b" style="margin-bottom:6px">📅 Follow-up ${fu ? `<span class="chip info">set for ${fdate(fu.follow_up_at)} ${esc(t)}</span>${fu.reminded_at ? ` <span class="small muted">reminder ${esc(fu.remind_result || 'sent')}</span>` : ''}` : `<span class="muted">(the ${who0} gets a WhatsApp reminder at this time)</span>`}</div>
    <div class="toolbar" style="flex-wrap:wrap;gap:6px;margin:0"><input type="date" id="fuD" value="${esc(d)}" min="${today()}"><input type="time" id="fuT" value="${esc(t)}" style="width:110px">
      <input id="fuN" placeholder="Note (optional) — e.g. confirm price / PO" value="${esc(fu?.notes || '')}" style="flex:1;min-width:180px">
      <span class="small muted">to ${esc(who(q.owner_email))}</span>
      <button class="btn sm" id="fuSet">${fu ? 'Reschedule' : 'Set follow-up'}</button>${fu ? '<button class="btn sm sec" id="fuDone">Mark done</button>' : ''}${fu && past ? '<button class="btn sm sec" id="fuAdd" title="Add the next follow-up after this one — this one is marked done">＋ Next follow-up</button>' : ''}</div>
    ${fu && past ? `<div id="fuNx" style="display:none;margin-top:8px;padding-top:8px;border-top:1px dashed #D5DCE4">
      <div class="small b" style="margin-bottom:6px">＋ Next follow-up <span class="muted" style="font-weight:400">— the one above is marked done and stays in the history</span></div>
      <div class="toolbar" style="flex-wrap:wrap;gap:6px;margin:0"><input type="date" id="fuND" min="${today()}" value="${esc(new Date(Date.parse(d) + 2 * 864e5).toISOString().slice(0, 10))}"><input type="time" id="fuNT" value="${esc(t)}" style="width:110px">
        <input id="fuNN" placeholder="Note — e.g. call back after PO approval" style="flex:1;min-width:180px"><button class="btn sm" id="fuNS">Save next follow-up</button><button class="btn sm sec" id="fuNX">Cancel</button></div></div>` : ''}
    <div class="small" id="fuMsg"></div>
    ${past && past.length ? `<div class="small" style="margin-top:8px;padding-top:6px;border-top:1px solid #E5EAF0"><div class="muted b" style="margin-bottom:3px">Earlier follow-ups</div>${past.map(p => `<div style="padding:2px 0">✓ ${p.follow_up_ts ? fdt(p.follow_up_ts) : fdate(p.follow_up_at)} · ${esc(who(p.owner_email))}${p.notes ? ` — <span>${esc(p.notes)}</span>` : ''}</div>`).join('')}</div>` : ''}</div>`;
}
function bindQuoteFu(q, after, action = 'quote_followup') {
  if (!$('#fuSet')) return;
  $('#fuSet').onclick = async () => { $('#fuMsg').innerHTML = ''; try {
    const r = await api('/api/crm', { action, id: q.id, date: $('#fuD').value, time: $('#fuT').value, note: $('#fuN').value });
    $('#fuMsg').innerHTML = `<span style="color:var(--ok)">✓ Follow-up ${r.rescheduled ? 'moved to' : 'set for'} ${fdt(r.at)} — ${esc((S.meta.staff.find(x => x.email === r.owner) || {}).name || r.owner)} gets a WhatsApp reminder then.</span>`;
    if (after) setTimeout(after, 900); } catch (e) { $('#fuMsg').innerHTML = `<span class="err">${esc(e.message)}</span>`; } };
  if ($('#fuAdd')) $('#fuAdd').onclick = () => { $('#fuNx').style.display = ''; $('#fuAdd').style.display = 'none'; $('#fuNN').focus(); };
  if ($('#fuNX')) $('#fuNX').onclick = () => { $('#fuNx').style.display = 'none'; $('#fuAdd').style.display = ''; };
  if ($('#fuNS')) $('#fuNS').onclick = async () => { $('#fuMsg').innerHTML = ''; $('#fuNS').disabled = true; try {
    const r = await api('/api/crm', { action, id: q.id, next: true, date: $('#fuND').value, time: $('#fuNT').value, note: $('#fuNN').value });
    $('#fuMsg').innerHTML = `<span style="color:var(--ok)">✓ Next follow-up set for ${fdt(r.at)} — ${esc((S.meta.staff.find(x => x.email === r.owner) || {}).name || r.owner)} gets a WhatsApp reminder then.</span>`;
    if (after) setTimeout(after, 900); } catch (e) { $('#fuMsg').innerHTML = `<span class="err">${esc(e.message)}</span>`; $('#fuNS').disabled = false; } };
  if ($('#fuDone')) $('#fuDone').onclick = async () => { await api('/api/crm', { action, id: q.id, done: true }); toast('Follow-up marked done'); if (after) after(); };
}
async function quoteFuModal(id) {
  const r = await api('/api/crm', { action: 'quote_get', id }), q = r.quote;
  modal(`<h2>Follow-up — ${esc(q.ref)}</h2><p class="small muted">${esc(q.company)} · ${inr2(q.total)} · ${esc(QT_L[q.status] || q.status)}</p>${quoteFuHtml(q, r.followup, 'quote owner', r.fu_past || [])}
    <div class="acts"><span class="sp"></span><button class="btn sec" id="fuBack">← Back to quotation</button><button class="btn sec" onclick="closeModal(); route()">Close</button></div>`);
  $('#fuBack').onclick = () => openQuote(id);
  bindQuoteFu(q, () => quoteFuModal(id));
}

// Follow-up on a lead: date + time (+ note); the lead owner gets a WhatsApp reminder then, and it shows in Follow-ups
function leadFuModal(l, back) {
  modal(`<h2>Follow-up — ${esc(l.company)}</h2><p class="small muted">${esc([l.contact, l.phone, l.product].filter(Boolean).join(' · '))}${l.owner_email ? ' · owner ' + esc(staffName(l.owner_email)) : ''}</p>
    ${l.owner_email ? '' : '<div class="banner warn small">This lead has no owner yet — the reminder goes to you. Assign an owner in the lead to send it to them.</div>'}
    ${quoteFuHtml({ owner_email: l.owner_email || S.me.email || S.me.key }, l.fu, 'lead owner')}
    <div class="acts"><span class="sp"></span>${back ? '<button class="btn sec" id="fuBack">← Back to lead</button>' : ''}<button class="btn sec" id="fuClose">Close</button></div>`);
  $('#fuClose').onclick = () => { closeModal(); viewLeads(); };
  if ($('#fuBack')) $('#fuBack').onclick = back;
  bindQuoteFu(l, () => { closeModal(); viewLeads(); }, 'lead_followup');
}

async function sendQuoteModal(id) {
  const r = await api('/api/crm', { action: 'quote_get', id }), q = r.quote;
  modal(`<h2>Send ${q.doc_type === 'proforma' ? 'Proforma Invoice' : 'quotation'} ${esc(q.ref)}</h2>
    <p class="small muted">${esc(q.company)} · <b>${inr2(q.total)}</b> incl. GST · valid till ${fdate(q.valid_until)}. Email carries the PDF; WhatsApp carries a link to it (template <code>bsc_quotation</code>).</p>
    <div class="fg"><div class="f"><label><input type="checkbox" id="sqE" ${q.email ? 'checked' : ''}> Email</label><input id="sqEm" value="${esc(q.email || '')}" placeholder="customer@company.com"></div>
      <div class="f"><label><input type="checkbox" id="sqW" ${q.phone ? 'checked' : ''}> WhatsApp</label><input id="sqPh" value="${esc(q.phone || '')}" placeholder="10-digit mobile"></div>
      <div class="f"></div><div class="f"><label>Additional WhatsApp number(s) <span class="muted small">— optional, separate with a comma</span></label><input id="sqPh2" inputmode="tel" placeholder="e.g. 98410 12345, 94440 67890"></div></div>
    <p class="small"><a href="${esc(q.link)}" target="_blank" rel="noopener">Preview the PDF</a> before sending.</p>
    <div id="sqR"></div><div class="err" id="sqErr"></div>
    <div class="acts"><button class="btn sec" id="sqMan" title="Opens WhatsApp on this computer / phone with the message and PDF link — no WATI template needed">💬 Open in WhatsApp (send yourself)</button><span class="sp"></span><button class="btn sec" id="sqC">Close</button><button class="btn" id="sqGo">Send</button></div>`);
  $('#sqC').onclick = () => { closeModal(); route(); };
  $('#sqMan').onclick = async () => {
    const ph = $('#sqPh').value.trim(); if (!ph) { $('#sqErr').textContent = 'Enter the mobile number'; return; }
    const msg = `Dear ${(q.contact || 'Sir / Madam').split(' ')[0]},\n\nPlease find our quotation ${q.ref} for ${inr2(q.total)} (incl. GST), valid till ${fdate(q.valid_until)}.\n\nView / download the PDF: ${q.link}\n\nRegards,\n${S.me.name || ''}\nBharat Steel (Chennai) Pvt. Ltd.`;
    window.open(waLink(ph, msg), '_blank', 'noopener');
    if (q.status === 'draft') { try { await api('/api/crm', { action: 'quote_status', id: q.id, status: 'sent' }); } catch {} }
    $('#sqR').innerHTML = '<div class="banner ok small">Opened WhatsApp — quotation marked <b>Sent</b>.</div>' + quoteFuHtml(q, r.followup); bindQuoteFu(q);
  };
  let sqForce = false, sqOther = false;
  $('#sqGo').onclick = async () => {
    if ($('#sqGo').dataset.sent && !confirm('This quotation was just sent. Send it to the customer AGAIN?')) return;
    $('#sqErr').textContent = ''; $('#sqGo').disabled = true; const label = $('#sqGo').textContent; $('#sqGo').textContent = 'Sending… please wait';
    try {
      const x = await api('/api/crm', { action: 'quote_send', id, force: sqForce || !!$('#sqGo').dataset.sent, send_email: $('#sqE').checked, send_wa: $('#sqW').checked, email: $('#sqEm').value, phone: $('#sqPh').value, phone2: $('#sqPh2').value, other_ok: sqOther });
      sqForce = false; sqOther = false;
      $('#sqR').innerHTML = x.results.map(m => `<div class="banner ${m.ok ? 'ok' : m.dup ? 'warn' : 'bad'} small" style="margin-bottom:6px">${m.ok ? '✅' : m.dup ? '⏸️' : '⚠️'} ${esc(m.message)}</div>`).join('')
        + (x.results.some(m => m.dup) ? `<p class="small"><a href="#" id="sqAgain">Send it again anyway</a></p>` : '')
        + (x.results.some(m => m.ok) ? `<p class="small">Quotation marked <b>Sent</b>${q.enquiry_id ? '; its enquiry moved to <b>Quote shared</b>' : ''}.</p>${quoteFuHtml(q, r.followup)}` : '');
      if (x.results.some(m => m.ok)) bindQuoteFu(q);
      if (!x.results.length) $('#sqErr').textContent = 'Tick email and/or WhatsApp';
      if ($('#sqAgain')) $('#sqAgain').onclick = e => { e.preventDefault(); if (!confirm('Send this quotation to the customer AGAIN?')) return; sqForce = true; delete $('#sqGo').dataset.sent; $('#sqGo').click(); };
      if (x.results.some(m => m.ok)) { $('#sqGo').dataset.sent = '1'; $('#sqGo').textContent = '✓ Sent — send again?'; $('#sqGo').classList.add('sec'); $('#sqGo').disabled = false; return; }
    } catch (e) {
      if (e.data?.confirm_other) {   // going to a different company: stop and say so; sending anyway needs a typed confirmation
        $('#sqErr').innerHTML = `<div class="banner bad small" style="margin:6px 0">🛑 <b>Not sent.</b> ${esc(e.message)}</div><a href="#" id="sqOth" class="small">It is the same customer — send anyway</a>`;
        $('#sqOth').onclick = ev => { ev.preventDefault(); if (prompt(`Type SEND to send ${q.ref} (made out to ${q.company}) to this address / number anyway.`) !== 'SEND') return; sqOther = true; $('#sqGo').click(); };
      } else $('#sqErr').textContent = e.message;
    }
    $('#sqGo').disabled = false; $('#sqGo').textContent = label;
  };
}

// New enquiry from a customer's PDF / photo: Claude reads it, the form opens filled in for checking
async function enquiryFromFile(f, d) {
  if (f.size > 3.2e6) return toast('File is over 3 MB — send a smaller PDF or photo', 5000);
  modal(`<h2>Reading ${esc(f.name)}…</h2><p class="muted">Claude is reading the customer details and every product line. This takes up to a minute for a long PDF.</p><div class="empty">⏳</div>`);
  const data = await new Promise((ok, no) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result).split(',')[1]); rd.onerror = no; rd.readAsDataURL(f); });
  try {
    const r = await api('/api/crm', { action: 'enq_ocr', file: { name: f.name, type: f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/jpeg'), data } });
    await enquiryModal(null, d, { ...r.pre, _ocr: { name: f.name, lines: r.lines } });
  } catch (e) { modal(`<h2>Could not read the document</h2><p class="err">${esc(e.message)}</p><div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`); }
}
async function enquiryModal(id, d, pre = {}) {

  const M = S.meta, ed = canEdit();
  const g = id ? await api('/api/crm', { action: 'enq_get', id }) : { enquiry: { status: 'received', items: [{ unit: 'MT' }], owner_email: S.me.key, enq_date: today(), ...pre }, activities: [] };
  const e = g.enquiry, staffOpts = M.staff.map(x => [x.email, (x.name || x.email) + (x.designation ? ' — ' + x.designation : '')]);
  const itemRow = (x = {}) => `<tr class="irow"><td><input class="iP" list="prodList" value="${esc(x.product || '')}" placeholder="Product"></td><td><input class="iG" value="${esc(x.grade || '')}" placeholder="E250 / IS2062"></td>
    <td><input class="iS" value="${esc(x.size || '')}" placeholder="10mm x 2500 x 6300"></td><td><input class="iQ" type="number" min="0" step="any" value="${esc(x.qty || '')}" style="width:90px"></td>
    <td><select class="iU">${opts(UNITS, x.unit || 'MT', null)}</select></td><td>${ed ? '<button class="btn sm sec iX" title="Remove">✕</button>' : ''}</td></tr>`;
  modal(`<h2>${id ? `${esc(e.ref)} — ${esc(e.company)}` : 'New enquiry'} ${id ? `<span class="chip ${ENQ_C[e.status]}">${ENQ_L[e.status]}</span>` : ''}</h2>
    ${id ? `<p class="small muted" style="margin-top:-8px">Received ${fdate(e.enq_date)} · created by ${esc(staffName(e.created_by))} ${fdt(e.created_at)}</p>` : ''}
    ${!id && pre._ocr ? `<div class="banner" style="margin:0 0 8px">📄 Filled from <b>${esc(pre._ocr.name)}</b> — ${pre._ocr.lines} product line${pre._ocr.lines === 1 ? '' : 's'} read. Check every field and quantity before creating.</div>` : ''}
    ${!id && !pre._ocr && canEdit() ? `<div class="toolbar" style="margin:-4px 0 6px"><button class="btn sm sec" id="eOcrIn">📄 Fill from PDF / photo</button><input type="file" id="eOcrInF" accept="application/pdf,image/*" hidden><span class="small muted">RFQ, BOM, PO, handwritten note or WhatsApp screenshot</span></div>` : ''}
    <h3>Customer</h3>
    <div class="fg"><div class="f"><label>GSTIN <span class="muted small">— type it to fill the details</span></label><input id="eG" value="${esc(e.gstin || '')}" maxlength="15" style="text-transform:uppercase" placeholder="33AAAAA0000A1Z5"></div>
      <div class="f"><label>Company *</label><input id="eC" value="${esc(e.company || '')}"></div>
      <div class="f"><label>Contact person</label><input id="eP" value="${esc(e.contact || '')}"></div>
      <div class="f"><label>Designation</label><input id="eDs" value="${esc(e.designation || '')}"></div>
      <div class="f"><label>Mobile <span class="muted small">(or email)</span></label><input id="eM" inputmode="tel" value="${esc(e.phone || '')}"></div>
      <div class="f"><label>Email</label><input id="eE" type="email" value="${esc(e.email || '')}"></div>
      <div class="f" style="grid-column:1/-1"><label>Address</label><input id="eA" value="${esc(e.address || '')}"></div>
      <div class="f"><label>City</label><input id="eCi" value="${esc(e.city || '')}"></div><div class="f"><label>State</label><input id="eSt" value="${esc(e.state || 'Tamil Nadu')}"></div>
      <div class="f"><label>Pincode</label><input id="ePi" inputmode="numeric" maxlength="6" value="${esc(e.pincode || '')}"></div></div>
    ${id && e.sap_status === 'possible' && e.suggest_code ? `<div class="toolbar" style="margin:0 0 6px"><span class="small">Is this <b>${esc(e.sap_name || e.suggest_code)}</b>?</span><button class="btn sm sec" id="eLink" data-code="${esc(e.suggest_code)}">Yes, link ${esc(e.suggest_code)}</button><input id="eCode" placeholder="or type SAP code" style="width:150px"><button class="btn sm sec" id="eLink2">Link</button></div>` : ''}
    <div id="eSap" data-k="${id || 'new'}-${Date.now()}" style="margin:4px 0 10px">${id ? sapBox({ status: e.sap_status, code: e.card_code, suggest: e.suggest_code, basis: e.match_basis, name: e.sap_name }) : '<div class="small muted">The SAP check runs when you fill company, GSTIN, mobile or pincode.</div>'}</div>
    <h3>Requirement</h3>
    <datalist id="prodList">${(M.products || []).map(p => `<option value="${esc(p)}">`).join('')}</datalist>
    <div class="tw"><table class="small"><tr><th>Product *</th><th>Grade</th><th>Size / thickness</th><th>Qty</th><th>Unit</th><th></th></tr><tbody id="eItems">${(e.items?.length ? e.items : [{}]).map(itemRow).join('')}</tbody></table></div>
    ${ed ? '<button class="btn sm sec" id="eAdd" style="margin:6px 0 10px">+ Add product</button>' : ''}
    <div class="fg"><div class="f"><label>Enquiry date</label><input type="date" id="eDt" value="${esc(d10(e.enq_date))}"></div>
      <div class="f"><label>Required by</label><input type="date" id="eRb" value="${esc(d10(e.required_by))}"></div>
      <div class="f"><label>Delivery location</label><input id="eDl" value="${esc(e.delivery_at || '')}"></div>
      <div class="f"><label>Medium *</label><select id="eSo">${opts(e.source && !d.sources.includes(e.source) ? [...d.sources, e.source] : d.sources, e.source || '', '—')}</select></div>
      <div class="f"><label>Source detail</label><input id="eSd" value="${esc(e.source_detail || '')}" placeholder="campaign / referred by / portal"></div></div>
    <div class="f"><label>Remarks</label><textarea id="eR" rows="2">${esc(e.remarks || '')}</textarea></div>
    <div class="f"><label style="display:flex;align-items:center;gap:8px">Attachments ${ed ? '<label class="btn sm sec" style="cursor:pointer;font-weight:500">📎 Add files<input type="file" id="eFile" multiple hidden></label>' : ''}
      <span class="small muted" style="font-weight:400">drawings, BOM, PO, photos — PDF, images, Excel, Word (up to 15 MB each)</span></label><div id="eFiles" class="small muted">${id ? 'Loading…' : ''}</div></div>
    <h3>Owner &amp; status</h3>
    <div class="fg"><div class="f"><label>Source *</label><select id="eO">${opts(sourceOpts(staffOpts, e.owner_email), e.owner_email || S.me.key, null)}</select></div>
      <div class="f"><label>Owner</label><select id="eT2">${transferOpts(staffOpts.filter(x => x[0] !== e.owner_email))}</select></div>
      <div class="f"><label>Transfer note</label><input id="eTn" placeholder="why / what to do"></div>
      <div class="f"><label>Stage</label>${e.status === 'bp_created' ? `<div style="padding:9px 0"><span class="chip ok">BP created</span> <a href="#/c/${encodeURIComponent(e.card_code)}" target="_blank">${esc(e.card_code)}</a></div><input type="hidden" id="eS" value="order_received">`
        : `<select id="eS">${opts(d.pick.map(x => [x, ENQ_L[x]]), e.status, null)}</select>`}</div></div>
    <div class="fg" id="eStageQ"><div class="f"><label>Quote value (₹) *</label><input id="eQv" type="number" min="0" value="${esc(e.quote_value ?? '')}"></div></div>
    <div class="fg" id="eStageR"><div class="f"><label>Regret reason *</label><select id="eLr">${opts(d.rejectReasons || [], e.lost_reason, '—')}</select></div>
      <div class="f" style="grid-column:span 2"><label id="eRnL">Details</label><input id="eRn" value="${esc(e.reject_note || '')}" placeholder="e.g. Customer needs 2 MT, our MOQ is 5 MT"></div>
      <div class="f" id="eRow" style="display:none;grid-column:1/-1"><label style="color:#B42318">Exact regret details * <span class="muted small">(what exactly — shown to the team)</span></label><textarea id="eRo" rows="2" maxlength="300" placeholder="e.g. Customer wants SS 304 pipes 2 inch — we do not deal in stainless steel"></textarea></div>
      ${e.status !== 'rejected' ? `<div style="grid-column:1/-1"><label style="display:block;font-weight:500;color:var(--ink);margin:4px 0 6px"><input type="checkbox" id="eRgM" ${S.meta.emailReady ? '' : 'disabled'}> 📧 Send a regret mail to the customer${S.meta.emailReady ? '' : ' <span class="muted small">(mail sending is not set up)</span>'}</label>
        <div id="eRgBox" style="display:none"><div class="fg"><div class="f"><label>To *</label><input id="eRgTo" placeholder="customer email"></div><div class="f"><label>Cc</label><input id="eRgCc" value="${e.validated_by ? 'sales@bharatsteels.in' : ''}" placeholder="optional"></div>
          <div class="f"><label>Subject</label><input id="eRgS"></div></div>
          <div class="f"><label>Message <span class="muted small">(fills in from the reason — edit as needed)</span></label><textarea id="eRgT" rows="11"></textarea></div></div></div>
        <div style="grid-column:1/-1"><label style="display:block;font-weight:500;color:var(--ink);margin:4px 0 6px"><input type="checkbox" id="eRgW" ${S.meta.waReady === false ? 'disabled' : ''}> 💬 Send a regret WhatsApp to the customer</label>
          <div id="eRgWBox" style="display:none"><div class="fg"><div class="f"><label>Customer mobile *</label><input id="eRgPh" inputmode="tel" placeholder="10-digit mobile"></div>
            <div class="f" style="grid-column:span 2"><label>Reason in the message</label><input id="eRgWr" placeholder="e.g. the quantity is below our minimum order quantity"></div></div>
            <div class="small muted" id="eRgWp" style="white-space:pre-line;background:#f6f8fb;border-radius:8px;padding:8px 10px"></div>
            <div class="small" style="margin-top:4px">Goes from the company WhatsApp (WATI template <code>bsc_customer_regret</code>). Not approved yet? <a href="#" id="eRgWl" target="_blank" rel="noopener">Open in WhatsApp</a> and send it yourself.</div></div></div>` : ''}</div>
    <div class="fg" id="eStageO"><div class="f"><label>Customer PO / order ref</label><input id="ePo" value="${esc(e.po_ref || '')}"></div>
      <div class="f" style="grid-column:span 2"><div id="eBpNote" class="small" style="padding-top:22px"></div></div></div>
    ${(e.stage_log || []).length ? `<p class="small muted">Stage history: ${e.stage_log.map(x => `<b>${esc(ENQ_L[x.status] || x.status)}</b> ${fdt(x.at)} (${esc(x.by === 'SAP' ? 'SAP sync' : staffName(x.by))})`).join(' → ')}</p>` : ''}
    ${(e.transfers || []).length ? `<p class="small muted">Transfers: ${e.transfers.map(t => `${esc(staffName(t.from))} → <b>${esc(staffName(t.to))}</b> (${fdt(t.at)}${t.note ? ', ' + esc(t.note) : ''})`).join(' · ')}</p>` : ''}
    <h3>Next follow-up</h3>
    <div class="fg"><div class="f"><label>Date</label><input type="date" id="eFd" min="${today()}"></div><div class="f"><label>Time</label><input type="time" id="eFt"></div>
      <div class="f" style="grid-column:span 2"><label>What to do</label><input id="eFn" placeholder="e.g. Send quotation / confirm rate"></div></div>
    <p class="small muted" style="margin-top:-6px">The owner gets a WhatsApp reminder at that time.</p>
    ${id ? `<h3 style="display:flex;align-items:center;gap:8px">Activity ${ed ? '<button class="btn sm sec" id="eLog">+ Log call / follow-up</button>' : ''}</h3><div id="eActs">${timeline(g.activities, true)}</div>` : ''}
    <div class="err" id="eErr"></div>
    <div class="acts">${id && isAdmin() ? '<button class="btn danger" id="eDel">Delete</button>' : ''}${id && ed && e.sap_status !== 'existing' ? '<button class="btn sec" id="eKyc">Send ledger form</button>' : ''}${id || ed ? '<button class="btn sec" id="eTxt" title="Download the item list (no rates) as .txt — to get rates before making the quotation">⤓ Item list (.txt)</button>' : ''}${id && ed ? '<button class="btn sec" id="eQt">📄 Create quotation</button>' : ''}${id && ed && ['received', 'quoted'].includes(e.status) ? '<button class="btn sec" id="eRg" title="Mark this enquiry as regret; the person who gave it (Source) gets a message">✕ Regret</button>' : ''}<span class="sp"></span>
      <button class="btn sec" onclick="closeModal()">Close</button>${ed ? `<button class="btn" id="eGo">${id ? 'Save' : 'Create enquiry'}</button>` : ''}</div>`, 'wide');
  let linkCode = '';
  const stageUi = () => { const st = $('#eS').value, bp = e.status === 'bp_created';
    $('#eStageQ').style.display = st === 'quoted' ? '' : 'none'; $('#eStageR').style.display = st === 'rejected' ? '' : 'none';
    $('#eStageO').style.display = st === 'order_received' || bp ? '' : 'none';
    $('#eBpNote').innerHTML = bp ? `✅ BP created in SAP ${fdt(e.bp_at)} — ${esc(e.card_code)}` : e.sap_status === 'existing' || linkCode ? '✅ Customer already in SAP — saving moves this to <b>BP created</b>.'
      : '⏳ After saving, the CRM watches SAP (every 15 minutes) and moves this to <b>BP created</b> as soon as the customer\'s BP appears.'; };
  stageUi(); if ($('#eS').tagName === 'SELECT') $('#eS').onchange = stageUi;
  { const oth = () => { const o = $('#eLr').value === 'Other'; $('#eRow').style.display = o ? '' : 'none'; if (o && !$('#eRo').value && e.lost_reason === 'Other') $('#eRo').value = e.reject_note || ''; };
    $('#eLr').addEventListener('change', () => { oth(); if ($('#eLr').value === 'Other') $('#eRo').focus(); }); oth(); }
  // regret mail to the customer (Cc sales@): the message follows the reason until someone edits it
  if ($('#eRgM')) {
    let edited = false;
    const reqTxt = () => $$('.irow').map(r => [r.querySelector('.iP').value, r.querySelector('.iG').value, r.querySelector('.iS').value].map(x => x.trim()).filter(Boolean).join(' ')).filter(Boolean).join(', ');
    const fill = () => { if (edited) return; const r = $('#eLr').value, n = $('#eRn').value.trim(), why = r === 'Other' ? $('#eRo').value.trim() : [r, n].filter(Boolean).join(' – '), req = reqTxt();
      $('#eRgT').value = `Dear ${$('#eP') && $('#eP').value.trim() || 'Sir / Madam'},\n\nThank you for your enquiry${req ? ` for ${req.length > 160 ? req.slice(0, 157) + '…' : req}` : ''}.\n\nWe regret to inform you that we are unable to offer for this requirement at present, as ${why ? why.charAt(0).toLowerCase() + why.slice(1) : '[reason]'}.\n\nWe value your interest in Bharat Steel (Chennai) Pvt. Ltd. and look forward to serving you for your future requirements.\n\nRegards,\n${[S.me.name, S.me.designation].filter(Boolean).join('\n')}\nBharat Steel (Chennai) Pvt. Ltd.${S.me.mobile ? '\nMobile: ' + S.me.mobile.replace(/^(\d{5})(\d{5})$/, '$1 $2') : ''}${S.me.landline ? '\nLandline: ' + S.me.landline : ''}`; };
    $('#eRgM').onchange = () => { const on = $('#eRgM').checked; $('#eRgBox').style.display = on ? '' : 'none';
      if (on) { if (!$('#eRgTo').value) $('#eRgTo').value = $('#eE').value.trim(); if (!$('#eRgS').value) $('#eRgS').value = `Your enquiry${e.ref ? ' ' + e.ref : ''} – Bharat Steel (Chennai) Pvt. Ltd.`; fill(); } };
    $('#eRgT').oninput = () => { edited = true; };
    $('#eLr').addEventListener('change', fill); $('#eRn').addEventListener('input', fill); $('#eRo').addEventListener('input', fill);
  }
  // regret WhatsApp to the customer: short reason from the regret reason, same words as the WATI template
  if ($('#eRgW')) {
    let wEdited = false;
    const why = () => { const r = $('#eLr').value, n = $('#eRn').value.trim(); return r === 'Other' ? $('#eRo').value.trim() : (REGRET_WHY[r] || [r, n].filter(Boolean).join(' – ')); };
    const txt = () => `Dear ${$('#eP') && $('#eP').value.trim() || 'Sir / Madam'}, thank you for your enquiry ${e.ref || ''}. We regret that we are unable to offer for it at present, as ${$('#eRgWr').value.trim() || '[reason]'}. We look forward to serving you in the future. – Bharat Steel (Chennai) Pvt. Ltd.`;
    const upd = () => { if (!wEdited) $('#eRgWr').value = why(); $('#eRgWp').textContent = txt(); $('#eRgWl').href = waLink($('#eRgPh').value.trim() || $('#eM').value.trim(), txt()); };
    $('#eRgW').onchange = () => { const on = $('#eRgW').checked; $('#eRgWBox').style.display = on ? '' : 'none'; if (on && !$('#eRgPh').value) $('#eRgPh').value = $('#eM').value.trim(); upd(); };
    $('#eRgWr').oninput = () => { wEdited = true; upd(); }; $('#eRgPh').oninput = upd;
    ['#eLr', '#eRn', '#eRo'].forEach(x => $(x).addEventListener(x === '#eLr' ? 'change' : 'input', upd));
  }
  if ($('#eRg')) $('#eRg').onclick = () => { $('#eS').value = 'rejected'; stageUi(); $('#eLr').scrollIntoView({ block: 'center' }); $('#eLr').focus();
    const tr = e.transfers || [], src = tr.length ? tr[0].from : e.owner_email;
    $('#eErr').textContent = ''; toast(`Pick the regret reason and click Save — ${staffName(src)} will get a message.`, 6000); };
  if (!ed) { $$('.modal input,.modal select,.modal textarea').forEach(i => i.disabled = true); return; }
  if ($('#eLink')) $('#eLink').onclick = () => { linkCode = $('#eLink').dataset.code; toast('Will link ' + linkCode + ' when you save'); stageUi(); };
  if ($('#eLink2')) $('#eLink2').onclick = () => { linkCode = $('#eCode').value.trim(); if (linkCode) { toast('Will link ' + linkCode + ' when you save'); stageUi(); } };
  const bindRows = () => $$('.iX').forEach(b => b.onclick = () => { if ($$('.irow').length > 1) b.closest('tr').remove(); });
  S.mctx = { k: 'enq', id: id || null, pre: pre._ocr ? {} : pre };   // reopened after an app update with the typed values
  if ($('#eAdd')) $('#eAdd').onclick = () => { $('#eItems').insertAdjacentHTML('beforeend', itemRow({})); bindRows(); }; bindRows();
  let tmr = null; const mk = $('#eSap').dataset.k;   // results only land in the form that asked for them
  const check = () => { clearTimeout(tmr); tmr = setTimeout(async () => {
    if (!$('#eC') || $('#eSap')?.dataset.k !== mk) return;
    if (!$('#eC').value.trim() && !$('#eG').value.trim() && !$('#eM').value.trim()) return;
    try { const r = await api('/api/crm', { action: 'sap_check', id, company: $('#eC').value, gstin: $('#eG').value, phone: $('#eM').value, email: $('#eE').value, city: $('#eCi').value, pincode: $('#ePi').value });
      if ($('#eSap') && $('#eSap').dataset.k === mk) $('#eSap').innerHTML = sapBox(r); } catch { /* ignore */ } }, 500); };
  ['#eC', '#eG', '#eM', '#eE', '#eCi', '#ePi'].forEach(s => $(s).addEventListener('change', check));
  if (canEdit()) gstAuto({ g: '#eG', company: '#eC', address: '#eA', city: '#eCi', state: '#eSt', pincode: '#ePi', contact: '#eP', phone: '#eM', email: '#eE' });
  if (!id && (pre.company || pre.phone)) check();
  if ($('#eOcrIn')) { $('#eOcrIn').onclick = () => $('#eOcrInF').click(); $('#eOcrInF').onchange = () => { const f = $('#eOcrInF').files[0]; if (f) enquiryFromFile(f, d); }; }
  if ($('#eLog')) $('#eLog').onclick = () => activityModal({ enquiry_id: id, card_code: e.card_code, type: 'call', owner_email: e.owner_email }, () => enquiryModal(id, d));
  bindTimeline($('#eActs') || document.createElement('div'), () => enquiryModal(id, d), g.activities);
  if ($('#eQt')) $('#eQt').onclick = () => quoteFromEnquiry(id);
  if ($('#eTxt')) $('#eTxt').onclick = () => itemListTxt({ ref: e.ref, cust: (($('#eC') || {}).value || e.company || '').trim(),
    items: $$('.irow').map(r => ({ name: r.querySelector('.iP').value, grade: r.querySelector('.iG').value, size: r.querySelector('.iS').value, qty: r.querySelector('.iQ').value, unit: r.querySelector('.iU').value })) });
  if ($('#eDel')) $('#eDel').onclick = async () => { if (!confirm(`Delete enquiry ${e.ref}? This cannot be undone.`)) return; await api('/api/crm', { action: 'enq_delete', id }); closeModal(); route(); };
  if ($('#eKyc')) $('#eKyc').onclick = () => inviteKyc({ company: $('#eC').value, contact_person: $('#eP').value, phone: $('#eM').value, email: $('#eE').value });
  // attachments: an existing enquiry uploads straight away; a new one keeps the files and uploads them right after it is created
  const pendingFiles = [];
  if (id) fileBox('enq', id, '#eFiles', '#eFile');
  else if ($('#eFile')) $('#eFile').onchange = () => {
    pendingFiles.push(...$('#eFile').files); $('#eFile').value = '';
    const drawP = () => { $('#eFiles').innerHTML = pendingFiles.map((f, k) => `<span class="chip" style="margin:2px 4px 2px 0">📎 ${esc(f.name)} <a href="#" data-pr="${k}" style="margin-left:4px">✕</a></span>`).join('') + (pendingFiles.length ? '<div class="small muted">Uploaded when you click Create enquiry.</div>' : '');
      $$('#eFiles [data-pr]').forEach(x => x.onclick = ev => { ev.preventDefault(); pendingFiles.splice(+x.dataset.pr, 1); drawP(); }); };
    drawP();
  };
  $('#eGo').onclick = async () => {
    const items = $$('.irow').map(r => ({ product: r.querySelector('.iP').value.trim(), grade: r.querySelector('.iG').value.trim(), size: r.querySelector('.iS').value.trim(),
      qty: r.querySelector('.iQ').value, unit: r.querySelector('.iU').value })).filter(x => x.product);
    if (!$('#eSo').value) { $('#eErr').textContent = 'Pick the source of the enquiry'; return; }
    if ($('#eS').value === 'rejected' && $('#eLr').value === 'Other' && !$('#eRo').value.trim()) { $('#eErr').textContent = 'Type the exact regret details'; $('#eRo').focus(); return; }
    if ($('#eRgM') && $('#eRgM').checked && $('#eS').value === 'rejected' && !/@/.test($('#eRgTo').value)) { $('#eErr').textContent = 'Enter the customer\'s email for the regret mail (or untick it)'; return; }
    if ($('#eFt').value && !$('#eFd').value) { $('#eErr').textContent = 'Pick the follow-up date as well as the time'; return; }
    $('#eGo').disabled = true; $('#eErr').textContent = '';
    try {
      const r = await api('/api/crm', { action: 'enq_save', id, company: $('#eC').value, contact: $('#eP').value, designation: $('#eDs').value, phone: $('#eM').value, email: $('#eE').value,
        gstin: $('#eG').value, address: $('#eA').value, city: $('#eCi').value, state: $('#eSt').value, pincode: $('#ePi').value, items, enq_date: $('#eDt').value,
        required_by: $('#eRb').value, delivery_at: $('#eDl').value, source: $('#eSo').value, source_detail: $('#eSd').value, remarks: $('#eR').value,
        owner_email: $('#eO').value, transfer_to: $('#eT2').value, transfer_note: $('#eTn').value, status: $('#eS').value, quote_value: $('#eQv').value,
        lost_reason: $('#eLr').value, reject_note: $('#eLr').value === 'Other' ? [$('#eRo').value.trim(), $('#eRn').value.trim()].filter((x, i, a) => x && a.indexOf(x) === i).join(' – ') : $('#eRn').value,
        regret_mail: $('#eRgM') && $('#eRgM').checked && $('#eS').value === 'rejected' ? { to: $('#eRgTo').value, cc: $('#eRgCc').value, subject: $('#eRgS').value, text: $('#eRgT').value } : null, regret_wa: $('#eRgW') && $('#eRgW').checked && $('#eS').value === 'rejected' ? { phone: $('#eRgPh').value, reason: $('#eRgWr').value, name: ($('#eP') && $('#eP').value.trim()) || '' } : null, po_ref: $('#ePo').value, card_code: linkCode, follow_up_at: $('#eFd').value, follow_up_time: $('#eFt').value, follow_up_note: $('#eFn').value, lead_id: e.lead_id || pre.lead_id });
      const n = (r.notified || []).map(x => x.why === 'regret_wa' ? `${x.ok ? '💬 Regret WhatsApp sent to customer' : '⚠️ Regret WhatsApp NOT sent to customer'} ${x.to ? '+' + x.to : ''}${x.ok ? '' : ': ' + x.message}` : x.why === 'regret_mail' ? `${x.ok ? '📧 Regret mail sent to' : '⚠️ Regret mail NOT sent to'} ${x.to || 'customer'}${x.ok ? '' : ': ' + x.message}` : x.why === 'regret' ? `${x.ok ? '💬 Regret sent to' : '⚠️ Could not tell'} ${x.to}${x.ok ? (/email/.test(x.message || '') ? ' (by email)' : '') : ': ' + x.message}` : `${x.ok ? '💬 WhatsApp sent to' : '⚠️ WhatsApp not sent to'} ${x.to}${x.ok ? '' : ': ' + x.message}`).join(' · ');
      if (pendingFiles.length && r.id) { toast(`Uploading ${pendingFiles.length} file(s)…`); const fd = await api('/api/crm', { action: 'enq_files', id: r.id }); await uploadFiles('enq', r.id, pendingFiles, fd.storage); }
      const ln = r.lead ? (r.lead.created ? ' · new lead created' : ' · linked to the existing lead') : '';
      toast(`${r.ref} saved${ln}${n ? ' — ' + n : ''}`, n && n.includes('⚠️') ? 6000 : 3500);
      closeModal(); refreshBadges(); route();
    } catch (err) { $('#eErr').textContent = err.message; $('#eGo').disabled = false; }
  };
}

/* ================================================================= LEADS */
const STAGE_L = { new: 'New', contacted: 'Contacted', quoted: 'Quoted', negotiation: 'Negotiation', won: 'Won', lost: 'Lost' };
let LF = { src: '', own: '', cat: '', q: '', dr: '', from: '', to: '', dby: 'added' };
async function viewLeads() {
  loading();
  const d = await api('/api/crm', { action: 'leads' });
  const focus = S.hq.get('id');
  const t = today();
  $('#main').innerHTML = `<h1 class="pg">Leads</h1><p class="pgsub">Your database of prospects for marketing — they may or may not have asked for anything yet. When a lead asks for a quote, open it and click <b>Create enquiry</b>. Each lead is checked against SAP customers.</p>
    <div class="toolbar"><input type="search" id="lq" placeholder="Search company, contact, phone, city, product" value="${esc(LF.q || '')}"><select id="lfs">${opts([['', 'All sources'], ...d.sources.map(x => [x, x])], LF.src, null)}</select>
      <select id="lfo">${opts([['', 'All owners'], ['-', 'Unassigned'], ['me', 'My leads'], ...S.meta.staff.map(x => [x.email, x.name || x.email])], LF.own, null)}</select>
      <select id="lfc">${opts([['', 'All categories'], ...d.categories.map(c => [c.key, c.label]), ['-', 'No category']], LF.cat, null)}</select>
      <select id="lfdb" title="Which date the date filter looks at">${opts([['added', 'Date added'], ['next', 'Next follow-up'], ['last', 'Last activity']], LF.dby, null)}</select>${drBox('lfd', LF, DR_PAST.concat([['next7', 'Next 7 days'], ['overdue', 'Overdue']]), 'Date')}
      <button class="btn sm sec" id="lClr" title="Clear the search and filters">✕ Clear</button>
      <span class="small muted" id="lcnt"></span><span class="sp"></span>${S.me.role === 'broker' ? '<button class="btn" id="lNewBk">+ New lead</button>' : `<a class="btn sec" href="#/leadteam">📊 Team dashboard</a>`}<button class="btn ${d.toSort ? 'warn' : 'sec'}" id="lSort">To sort${d.toSort ? ` (${d.toSort})` : ''}</button>${S.me.role !== 'broker' ? '<button class="btn sec" id="lDl" title="Download company, mobile and email of leads added between two dates">⬇ Download</button>' : ''}<button class="btn ${d.validation?.queue.length ? 'warn' : 'sec'}" id="lVal" title="New WhatsApp / website / Google Ads leads waiting to be checked and forwarded">✅ To validate${d.validation?.queue.length ? ` (${d.validation.queue.length})` : ''}</button>${canEdit() ? '<button class="btn" id="lNew">+ New lead</button>' : ''}</div>
    ${d.validation?.queue.length && d.validation.canValidate ? `<div class="banner warn small" style="margin-bottom:10px"><b>${d.validation.queue.length}</b> new online lead${d.validation.queue.length === 1 ? '' : 's'} waiting for you to validate — forward to a salesperson or mark as spam. <a href="#" id="lVal2">Validate now</a></div>` : ''}
    ${d.toSort ? `<div class="banner warn small" style="margin-bottom:10px">${d.toSort} WhatsApp chat${d.toSort === 1 ? '' : 's'} could not be sorted automatically (Bharat Steel, Metfraa or Crayon?). <a href="#" id="lSort2">Sort now</a></div>` : ''}
    <div class="kanban" id="kb"></div>`;
  const draw = () => {
    LF.q = $('#lq').value; const q = norm(LF.q); LF.src = $('#lfs').value; LF.own = $('#lfo').value; LF.cat = $('#lfc').value; LF.dby = $('#lfdb').value;
    const ldate = l => LF.dby === 'next' ? (l.fu?.follow_up_ts || l.next_action_at) : LF.dby === 'last' ? (l.last_activity || l.last_inbound_at) : l.created_at;
    const rows = d.rows.filter(l => (!q || norm([l.company, l.contact, l.city, l.phone, l.product, ...(l.contacts || []).flatMap(c => [c.name, c.phone, c.email])].join(' ')).includes(q)) && (!LF.src || l.source === LF.src)
      && (!LF.own || (LF.own === '-' ? !l.owner_email : LF.own === 'me' ? l.owner_email === S.me.key : l.owner_email === LF.own))
      && (!LF.cat || (LF.cat === '-' ? !l.category : l.category === LF.cat)) && inDr(LF, ldate(l)));
    $('#lcnt').textContent = `${rows.length} lead${rows.length === 1 ? '' : 's'}${rows.some(l => !l.owner_email) ? ` · ${rows.filter(l => !l.owner_email).length} unassigned` : ''}`;
    $('#kb').innerHTML = d.stages.map(s => { const g = rows.filter(l => l.stage === s); return `<div class="col"><h3><span>${STAGE_L[s]}</span><span>${g.length}${g.some(l => l.est_mt) ? ' · ' + Math.round(g.reduce((a, l) => a + num(l.est_mt), 0)) + ' MT' : ''}</span></h3>
      ${g.map(l => `<div class="lead" data-lead="${l.id}"><div class="c">${esc(l.company)} ${l.broker ? `<span class="chip warn" title="Lead brought by VB">${esc(l.broker_tag || 'via VB')}</span> ` : ''}${l.channel === 'whatsapp' ? `<span class="chip ok" title="${esc(l.source || 'WhatsApp')}${l.source_detail ? ' – ' + esc(l.source_detail) : ''}">${/google ads/i.test(l.source || '') ? 'WA · Ads' : l.source === 'WhatsApp ad' ? 'WA ad' : /website/i.test(l.source || '') ? 'WA · Web' : 'WA'}</span>` : ''}${l.channel === 'web' ? `<span class="chip info" title="${esc(l.source || '')}${l.source_detail ? ' – ' + esc(l.source_detail) : ''}">${/google ads/i.test(l.source || '') ? 'Web · Ads' : /paid/i.test(l.source || '') ? 'Web · Paid' : 'Web'}</span>` : ''}${l.channel === 'gads' ? `<span class="chip warn" title="${esc(l.source_detail || '')}">Ads form</span>` : ''} ${l.sap_status === 'existing' ? '<span class="chip ok" title="Already an SAP customer">SAP</span>' : l.sap_status === 'possible' ? '<span class="chip warn" title="Possibly an SAP customer">SAP?</span>' : ''}</div><div class="m">${esc([l.contact, l.city].filter(Boolean).join(' · '))}</div>
        ${l.category ? `<div class="m"><span class="chip info">${esc((d.categories.find(c => c.key === l.category) || {}).label || l.category)}</span></div>` : ''}
        <div class="m">${esc(l.product || '')}${l.est_mt ? ` · ${num(l.est_mt)} MT/month` : ''}</div>
        ${l.next_action_at && !l.fu ? `<div class="m"><span class="chip ${d10(l.next_action_at) < t ? 'bad' : 'info'}">Next: ${fdate(l.next_action_at)}</span></div>` : ''}
        ${l.fu || (canEdit() && !['won', 'lost'].includes(l.stage)) ? `<div class="m">${canEdit() ? `<button class="btn sm ${l.fu ? (new Date(l.fu.follow_up_ts) < new Date() ? 'warn' : 'sec') : 'sec'}" data-lfu="${l.id}" title="Set the date and time to follow up — the lead owner gets a WhatsApp reminder">📅 ${l.fu ? 'Follow-up ' + fdt(l.fu.follow_up_ts) : 'Fix Follow-up'}</button>` : `<span class="chip info">📅 ${fdt(l.fu.follow_up_ts)}</span>`}</div>` : ''}
        <div class="m">${l.owner_email ? esc(staffName(l.owner_email)) : '<span class="chip warn">Unassigned</span>'}${l.last_inbound_at && l.channel === 'whatsapp' ? ` · last msg ${fdt(l.last_inbound_at)}` : ''}</div>
        ${l.kyc_ref ? `<div class="m">Ledger form ${esc(l.kyc_ref)} · ${kycChip(l.kyc_status)}</div>` : ''}${l.lost_reason ? `<div class="m">Lost: ${esc(l.lost_reason)}</div>` : ''}</div>`).join('')}</div>`; }).join('');
    $$('[data-lead]').forEach(e => e.onclick = () => leadModal(d.rows.find(l => l.id === +e.dataset.lead), d));
    $$('[data-lfu]').forEach(b => b.onclick = e => { e.stopPropagation(); leadFuModal(d.rows.find(l => l.id === +b.dataset.lfu)); });
  };
  $('#lq').oninput = draw; $('#lfs').onchange = draw; $('#lfo').onchange = draw; $('#lfc').onchange = draw; $('#lfdb').onchange = draw; drBind('lfd', LF, draw);
  $('#lClr').onclick = () => { Object.assign(LF, { src: '', own: '', cat: '', q: '', dr: '', from: '', to: '', dby: 'added' }); viewLeads(); }; draw();
  $('#lVal').onclick = () => validateModal(d.validation, d.categories); if ($('#lVal2')) $('#lVal2').onclick = e => { e.preventDefault(); validateModal(d.validation, d.categories); };
  $('#lSort').onclick = () => sortModal(); if ($('#lSort2')) $('#lSort2').onclick = e => { e.preventDefault(); sortModal(); };
  if ($('#lNew')) $('#lNew').onclick = () => leadModal({ stage: 'new' }, d);
  if ($('#lDl')) $('#lDl').onclick = () => leadDownload(d);
  if (S.me.role === 'broker') { ['#lSort', '#lVal', '#lSort2', '#lVal2'].forEach(x => { const el = $(x); if (el) (el.closest('.banner') || el).remove(); }); $('#lNewBk').onclick = () => brokerLead({}); }
  if (focus) { const l = d.rows.find(x => x.id === +focus); if (l) leadModal(l, d); }
}
// WhatsApp chats the CRM could not sort (one number for BSC, Metfraa and Crayon)
async function sortModal() {
  const d = await api('/api/crm', { action: 'wa_pending' }), ed = canEdit();
  const targets = [...d.categories.map(c => ['bsc:' + c.key, c.label]), ['bsc', 'BSC – not sure']];
  modal(`<h2>WhatsApp chats to sort</h2>
    <p class="small muted">The same WhatsApp number serves Bharat Steel, Metfraa and Crayon. These chats could not be sorted automatically. Pick a <b>Bharat Steel category</b> to add the chat as a lead (it goes to that category's salespeople), or mark it Metfraa / Crayon / not a lead. Reply to customers from the WATI inbox as usual.</p>
    ${d.rows.length ? d.rows.map(r => `<div class="card" style="padding:10px 12px;margin:0 0 8px" data-wa="${esc(r.phone)}">
      <div class="toolbar" style="margin:0 0 4px"><b>${esc(r.name || 'Unknown')}</b><span class="small muted">${esc(r.phone)} · ${r.msgs} msg · last ${fdt(r.last_at)}${r.ad ? ' · from an ad' : ''}${r.operator ? ' · WATI: ' + esc(r.operator) : ''}</span>
        ${/^\d{10}$/.test(r.phone) ? `<a class="small" href="https://wa.me/91${r.phone}" target="_blank" rel="noopener">open chat</a>` : ''}</div>
      <div class="small" style="white-space:pre-wrap;max-height:90px;overflow:auto;background:var(--bg,#f6f7f9);border-radius:6px;padding:6px 8px">${esc(r.conv || '(no text yet)')}</div>
      <div class="small muted" style="margin:3px 0 6px">${esc(r.note || '')}</div>
      ${ed ? `<div class="toolbar" style="margin:0;flex-wrap:wrap;gap:6px"><span class="small b">Bharat Steel:</span>${targets.map(([v, l]) => `<button class="btn sm" data-to="${v}">${esc(l)}</button>`).join('')}
        <span class="sp"></span><button class="btn sm sec" data-to="metfraa">Metfraa</button><button class="btn sm sec" data-to="crayon">Crayon</button><button class="btn sm sec" data-to="not_lead">Not a lead</button></div>` : ''}
      <div class="small" data-res></div></div>`).join('') : '<p class="muted">Nothing to sort right now.</p>'}
    ${d.recent.length ? `<details style="margin-top:8px"><summary class="small">Sorted in the last 7 days (${d.recent.length})</summary><div class="tw"><table class="small"><tr><th>When</th><th>Who</th><th>Sorted to</th><th>How</th><th></th></tr>${d.recent.map(r => `<tr>
      <td class="nowrap">${fdt(r.decided_at)}</td><td>${esc(r.name || '')}<div class="muted">${esc(r.phone)}</div></td>
      <td>${esc(SORT_L[r.status] || r.status)}${r.category ? ' – ' + esc((d.categories.find(c => c.key === r.category) || {}).label || r.category) : ''}</td><td class="muted">${esc(r.how || '')}${r.note ? ': ' + esc(r.note).slice(0, 80) : ''}</td>
      <td class="nowrap">${r.lead_id ? `<a href="#/leads?id=${r.lead_id}" onclick="closeModal()">lead #${r.lead_id}</a>` : ed ? `<button class="btn sm sec" data-unsort="${esc(r.phone)}">Re-sort</button>` : ''}</td></tr>`).join('')}</table></div></details>` : ''}
    <div class="acts"><button class="btn sec" id="sClose">Close</button></div>`, 'wide');
  $('#sClose').onclick = () => { closeModal(); viewLeads(); };
  $$('[data-wa] [data-to]').forEach(b => b.onclick = async () => {
    const box = b.closest('[data-wa]'), phone = box.dataset.wa;
    box.querySelectorAll('button').forEach(x => x.disabled = true);
    try { const r = await api('/api/crm', { action: 'wa_sort', phone, to: b.dataset.to });
      box.querySelector('[data-res]').innerHTML = `<span class="chip ok">${esc(r.label)}</span> ${r.lead_id ? `lead #${r.lead_id} created${r.owner ? ', assigned to ' + esc(r.owner) : ' (unassigned)'}` : 'not added as a lead'}`;
      box.style.opacity = .6;
    } catch (e) { box.querySelector('[data-res]').innerHTML = `<span class="err">${esc(e.message)}</span>`; box.querySelectorAll('button').forEach(x => x.disabled = false); }
  });
  $$('[data-unsort]').forEach(b => b.onclick = async () => { await api('/api/crm', { action: 'wa_unsort', phone: b.dataset.unsort }); sortModal(); });
}
// Online leads waiting for validation (Vijayalakshmi): forward to a salesperson (opens the enquiry for them), mark spam or not a BSC lead
const SRC_CH = { whatsapp: 'WhatsApp', web: 'Website', gads: 'Google Ads' };
function validateModal(v, cats = []) {
  if (!v) return;
  const ed = v.canValidate, nm = k => staffName(k) || k;
  const rel = r => (r.related || []).map(x => `<span class="chip ${x.kind === 'quote' ? 'ok' : 'info'}" title="Same mobile / email">${x.kind === 'quote' ? 'Quotation' : 'Enquiry'} ${esc(x.ref)} · ${esc(x.status)} · ${esc(nm(x.owner_email))}</span>`).join(' ');
  const item = r => `<div class="card" style="padding:10px 12px;margin:0 0 8px" data-vl="${r.id}">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:baseline"><b>${esc(r.company)}</b><span class="chip info">${esc(SRC_CH[r.channel] || r.source || 'Online')}</span>
        ${r.source && r.source !== SRC_CH[r.channel] ? `<span class="small muted">${esc(r.source)}</span>` : ''}<span class="small muted">${fdt(r.created_at)}${r.last_inbound_at && r.last_inbound_at !== r.created_at ? ' · last msg ' + fdt(r.last_inbound_at) : ''}</span>
        ${r.sap_status === 'possible' && r.suggest_code ? `<span class="chip warn">May be SAP customer ${esc(r.suggest_code)}</span>` : ''}${r.sap_status === 'existing' && r.suggest_code ? `<span class="chip ok">Existing SAP customer ${esc(r.suggest_code)}</span>` : ''}</div>
      <div class="small">${esc([r.contact, r.phone, r.email, r.city].filter(Boolean).join(' · '))}${r.phone ? ` <a href="${esc(waLink(r.phone, ''))}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</div>
      ${(r.related || []).length ? `<div class="banner warn small" style="margin:6px 0;padding:6px 8px">Already being handled: ${rel(r)}</div>` : ''}
      ${(r.pending_items || []).filter(i => !/to be confirmed/i.test(i.product)).length ? `<div class="small"><b>Items:</b> ${esc(r.pending_items.filter(i => !/to be confirmed/i.test(i.product)).slice(0, 5).map(i => [i.product, i.grade, i.size, i.qty ? i.qty + ' ' + i.unit : ''].filter(Boolean).join(' ')).join('; '))}</div>` : ''}
      ${r.notes ? `<details class="small" style="margin:4px 0"><summary>Messages</summary><div style="white-space:pre-wrap;max-height:180px;overflow:auto">${esc(r.notes)}</div></details>` : ''}
      ${ed ? `<div class="toolbar" style="margin:6px 0 0;flex-wrap:wrap;gap:6px"><input data-vco placeholder="Company name" value="${/^whatsapp \+?\d/i.test(r.company) ? '' : esc(r.company)}" style="flex:1 1 160px">
        <select data-vcat><option value="">Category…</option>${cats.map(c => `<option value="${esc(c.key)}" ${c.key === r.category ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select>
        <input data-vnote placeholder="Note for the salesperson (optional)" style="flex:2 1 200px"></div>
        <div class="toolbar" style="margin:6px 0 0;flex-wrap:wrap;gap:6px"><span class="small b">Forward to:</span>${v.forwardTo.map(u => `<button class="btn sm" data-vfw="${esc(u.k)}">${esc(u.name)}</button>`).join('')}
          <select data-vother style="max-width:170px"><option value="">Someone else…</option>${S.meta.staff.filter(u => !v.forwardTo.some(f => f.k === u.email)).map(u => `<option value="${esc(u.email)}">${esc(u.name || u.email)}</option>`).join('')}</select>
          <select data-vkeep style="max-width:170px" title="Genuine, but not an enquiry yet — keep it on the Leads screen (no follow-up is set)"><option value="">📌 Mark as lead for…</option><option value="${esc(S.me.email)}">Me</option>${S.meta.staff.filter(u => u.email !== S.me.email).map(u => `<option value="${esc(u.email)}">${esc(u.name || u.email)}</option>`).join('')}</select>
          <span class="sp"></span><button class="btn sm" data-venq title="Open the enquiry form filled from this lead — pick the owner, check the items and create">📄 Create enquiry</button><button class="btn sm sec" data-vreg title="Genuine lead, but we don't supply the material they asked for">🙏 Regret…</button><button class="btn sm danger" data-vspam>🚫 Mark as spam</button>
          <select data-vnot style="max-width:150px"><option value="">Not BSC…</option><option value="metfraa">Metfraa</option><option value="crayon">Crayon</option><option value="not_lead">Not a lead</option></select></div>` : ''}
      <div class="small" data-vres></div></div>`;
  modal(`<h2>To validate — new online leads</h2>
    <p class="small muted">WhatsApp (WATI), website and Google Ads leads wait here for ${esc(v.validator ? nm(v.validator) : 'the online-leads owner')}. Nothing goes to Enquiries or Follow-ups until it is validated: forwarding opens the enquiry for that salesperson and tells them on WhatsApp; 📌 Mark as lead keeps it on the Leads screen for you or another salesperson. Spam numbers are dropped from then on.${ed ? '' : ' <b>Only ' + esc(v.validator ? nm(v.validator) : 'the online-leads owner') + ' or an admin can act here.</b>'}</p>
    <div id="vlList">${v.queue.length ? v.queue.map(item).join('') : '<p class="muted">Nothing waiting. 🎉</p>'}</div>
    ${v.rejected.length ? `<details style="margin-top:8px"><summary class="small">Regret / spam / not BSC — last 30 days (${v.rejected.length})</summary><div class="tw"><table class="small"><tr><th>When</th><th>Lead</th><th>Marked</th><th>By</th><th></th></tr>${v.rejected.map(r => `<tr>
      <td class="nowrap">${fdt(r.review_at)}</td><td>${esc(r.company)}<div class="muted">${esc(r.phone || r.email || '')}</div></td><td>${esc(r.review === 'spam' ? 'Spam' : r.review === 'regret' ? '🙏 ' + (r.lost_reason || 'Regret') : r.lost_reason || 'Not BSC')}</td><td>${esc(nm(r.review_by))}</td>
      <td>${ed ? `<button class="btn sm sec" data-vrest="${r.id}">Restore</button>` : ''}</td></tr>`).join('')}</table></div></details>` : ''}
    <div class="acts"><span class="sp"></span><button class="btn sec" id="vlClose">Close</button></div>`, 'wide');
  $('#vlClose').onclick = () => { closeModal(); viewLeads(); };
  const act = async (box, body, okText) => {
    const res = box.querySelector('[data-vres]'); res.innerHTML = ''; box.querySelectorAll('button,select,input').forEach(x => x.disabled = true);
    try { const r = await api('/api/crm', { id: +box.dataset.vl, ...body }); box.style.opacity = .6; res.innerHTML = `<span style="color:var(--ok)">✓ ${okText(r)}</span>`; }
    catch (e) { res.innerHTML = `<span class="err">${esc(e.message)}</span>`; box.querySelectorAll('button,select,input').forEach(x => x.disabled = false); }
  };
  const fwd = (box, owner) => act(box, { action: 'lead_forward', owner, company: box.querySelector('[data-vco]').value.trim(), category: box.querySelector('[data-vcat]').value, note: box.querySelector('[data-vnote]').value },
    r => `Forwarded to ${esc(r.owner)}${r.enquiry ? ` — enquiry ${esc(r.enquiry)} opened` : ''}`);
  $$('[data-vl]').forEach(box => {
    box.querySelectorAll('[data-vfw]').forEach(b => b.onclick = () => fwd(box, b.dataset.vfw));
    const o = box.querySelector('[data-vother]'); if (o) o.onchange = () => { if (o.value && confirm(`Forward to ${o.options[o.selectedIndex].text}?`)) fwd(box, o.value); else o.value = ''; };
    const ce = box.querySelector('[data-venq]'); if (ce) ce.onclick = async () => {
      const r = v.queue.find(x => x.id === +box.dataset.vl) || {}, ed = await api('/api/crm', { action: 'enq_list' });
      const src = `${r.source || ''} ${r.channel || ''}`.toLowerCase();
      const medium = /indiamart/.test(src) ? 'IndiaMART' : /google ads|gads/.test(src) ? (/whatsapp|wati/.test(src) ? 'WATI' : 'Google Ads') : /whatsapp|wati/.test(src) ? 'WATI'
        : /web|site|form/.test(src) ? 'Website – organic' : /mail/.test(src) ? 'Email' : '';
      const items = (r.pending_items || []).filter(i => !/to be confirmed/i.test(i.product || '')).map(i => ({ product: i.product, grade: i.grade, size: i.size, qty: i.qty, unit: i.unit || 'MT' }));
      const note = box.querySelector('[data-vnote]').value.trim();
      enquiryModal(null, ed, { company: box.querySelector('[data-vco]').value.trim() || r.company, contact: r.contact, phone: r.phone, email: r.email, city: r.city,
        source: ed.sources.includes(medium) ? medium : '', source_detail: r.source_detail || r.source || '', lead_id: r.id,
        remarks: [note, r.notes].filter(Boolean).join('\n\n'), items: items.length ? items : [{ unit: 'MT' }] });
    };
    const kp = box.querySelector('[data-vkeep]'); if (kp) kp.onchange = () => { if (kp.value && confirm(`Mark as a lead for ${kp.options[kp.selectedIndex].text}? It goes to the Leads screen, no enquiry is opened.`))
      act(box, { action: 'lead_keep', owner: kp.value, company: box.querySelector('[data-vco]').value.trim(), category: box.querySelector('[data-vcat]').value, note: box.querySelector('[data-vnote]').value }, r => `Marked as a lead for ${esc(r.owner)}`); else kp.value = ''; };
    const rg = box.querySelector('[data-vreg]'); if (rg) rg.onclick = () => regretLead(box, v.queue.find(x => x.id === +box.dataset.vl) || {});
    const sp = box.querySelector('[data-vspam]'); if (sp) sp.onclick = () => { if (confirm('Mark as spam? Further messages from this number / email will be dropped.')) act(box, { action: 'lead_spam' }, () => 'Marked as spam'); };
    const nb = box.querySelector('[data-vnot]'); if (nb) nb.onchange = () => { if (nb.value) act(box, { action: 'lead_notbsc', company: nb.value }, () => `Marked ${esc(nb.options[nb.selectedIndex].text)}`); };
  });
  function regretLead(box, r) {   // inline: reason + note, then an optional ready-made WhatsApp reply to the customer
    const res = box.querySelector('[data-vres]');
    res.innerHTML = `<div class="toolbar" style="margin:6px 0 0;flex-wrap:wrap;gap:6px;background:#fff7ed;padding:6px 8px;border-radius:6px"><span class="small b">Regret — why?</span>
      <select data-rgr>${opts(S.meta.rejectReasons || [], 'Product not available', '—')}</select><input data-rgn placeholder="What they asked for / note (optional)" style="flex:2 1 200px">
      <textarea data-rgo rows="2" maxlength="300" placeholder="Exact regret details * — e.g. needs SS 304 pipes, we do not deal in stainless steel" style="display:none;flex:1 1 100%;border-color:#B42318"></textarea>
      <button class="btn sm" data-rggo>Mark regret</button><button class="btn sm sec" data-rgx>Cancel</button></div>`;
    res.querySelector('[data-rgx]').onclick = () => { res.innerHTML = ''; };
    res.querySelector('[data-rgr]').onchange = ev => { const o = ev.target.value === 'Other', t = res.querySelector('[data-rgo]'); t.style.display = o ? '' : 'none'; if (o) t.focus(); };
    res.querySelector('[data-rggo]').onclick = async () => {
      const reason0 = res.querySelector('[data-rgr]').value, other = res.querySelector('[data-rgo]').value.trim(), note = res.querySelector('[data-rgn]').value.trim();
      if (!reason0) return toast('Pick the reason');
      if (reason0 === 'Other' && !other) { res.querySelector('[data-rgo]').focus(); return toast('Type the exact regret details'); }
      const reason = reason0 === 'Other' ? other : reason0;
      await act(box, { action: 'lead_regret', reason, note, company: box.querySelector('[data-vco]').value.trim(), category: box.querySelector('[data-vcat]').value }, x => {
        const msg = `Dear ${x.contact || 'Sir/Madam'},\n\nThank you for contacting Bharat Steel (Chennai) Pvt. Ltd. We regret that we are unable to offer for this requirement${note ? ' (' + note + ')' : ''} at present, as ${reason.toLowerCase()}.\n\nWe deal in structural steel, plates, sheets, coils and processed steel. Please do reach out to us for any of these in future.\n\nRegards,\nBharat Steel (Chennai) Pvt. Ltd.`;
        return `Marked regret (${esc(reason)}) — moved to Leads as Lost.${x.phone ? ` <a href="${esc(waLink(x.phone, msg))}" target="_blank" rel="noopener">💬 Send a polite reply on WhatsApp</a>` : ''}`;
      });
    };
  }
  $$('[data-vrest]').forEach(b => b.onclick = async () => { await api('/api/crm', { action: 'lead_restore', id: +b.dataset.vrest }); toast('Back in the validation list'); const d = await api('/api/crm', { action: 'leads' }); validateModal(d.validation, d.categories); });
}

const lconRow = (c = {}) => `<div class="lcon" style="display:flex;gap:6px;margin:0 0 6px;flex-wrap:wrap"><input data-k="name" placeholder="Name" value="${esc(c.name || '')}" style="flex:1 1 150px">
  <input data-k="designation" placeholder="Designation" value="${esc(c.designation || '')}" style="flex:1 1 130px"><input data-k="phone" placeholder="Mobile" inputmode="tel" value="${esc(c.phone || '')}" style="flex:1 1 120px">
  <input data-k="email" type="email" placeholder="Email" value="${esc(c.email || '')}" style="flex:1 1 170px">${c.phone && /^\d{10}$/.test(c.phone) ? `<a class="btn sm sec" href="tel:${esc(c.phone)}" title="Call">📞</a>` : ''}<button type="button" class="btn sm sec" data-lcx title="Remove">✕</button></div>`;
async function leadModal(l, d) {
  const M = S.meta, ro = !canEdit();
  const acts = l.id ? (await api('/api/crm', { action: 'activities', lead_id: l.id })).rows : [];
  const wa = l.phone && /^\d{10}$/.test(l.phone) ? 'https://wa.me/91' + l.phone : null;
  modal(`<h2>${l.id ? esc(l.company) : 'New lead'} ${l.id ? `<span class="chip">${STAGE_L[l.stage]}</span>` : ''}</h2>
    ${l.channel === 'web' || l.channel === 'gads' ? `<div class="banner ok small" style="margin-bottom:10px">Captured automatically: <b>${esc(l.source || '')}</b>${l.source_detail ? ' — ' + esc(l.source_detail) : ''}, on ${fdt(l.created_at)}.${wa ? ` <a href="${wa}" target="_blank" rel="noopener">WhatsApp them</a>.` : ''}</div>` : ''}
    ${l.channel === 'whatsapp' ? `<div class="banner ok small" style="margin-bottom:10px">Captured automatically from WhatsApp${l.source && l.source !== 'WhatsApp' ? ` (<b>${esc(l.source)}</b>${l.source_detail ? ': ' + esc(l.source_detail) : ''})` : ''} on ${fdt(l.created_at)}.
      Reply from the WATI team inbox${wa ? ` or <a href="${wa}" target="_blank" rel="noopener">open chat</a>` : ''}. Fill in the company name after the first call.</div>` : ''}
    <div class="fg"><div class="f"><label>Company *</label><input id="lc" value="${esc(l.company || '')}"></div><div class="f"><label>Contact person</label><input id="lp" value="${esc(l.contact || '')}"></div>
    <div class="f"><label>Designation</label><input id="lds" value="${esc(l.designation || '')}"></div>
    <div class="f"><label>Phone</label><input id="lph" value="${esc(l.phone || '')}"></div><div class="f"><label>Email</label><input id="le" value="${esc(l.email || '')}"></div>
    <div class="f" style="grid-column:1/-1"><label>More contacts <span class="muted small">(other people at this customer — purchase, accounts, site…)</span></label>
      <div id="lcons">${(l.contacts || []).map(lconRow).join('')}</div>${canEdit() ? '<button type="button" class="btn sm sec" id="lconAdd">+ Add contact</button>' : ''}</div>
    <div class="f"><label>GSTIN</label><input id="lg" maxlength="15" style="text-transform:uppercase" value="${esc(l.gstin || '')}"></div>
    <div class="f" style="grid-column:1/-1"><label>Address</label><input id="lad" value="${esc(l.address || '')}"></div>
    <div class="f"><label>City</label><input id="lci" value="${esc(l.city || '')}"></div><div class="f"><label>State</label><input id="lstt" value="${esc(l.state || '')}"></div>
    <div class="f"><label>Pincode</label><input id="lpi" maxlength="6" inputmode="numeric" value="${esc(l.pincode || '')}"></div><div class="f"><label>Industry segment</label><select id="ls">${opts(M.segments, l.segment, '—')}</select></div>
    <div class="f"><label>BSC category</label><select id="lcat">${opts(d.categories.map(c => [c.key, c.label]), l.category, '—')}</select></div>
    <div class="f"><label>Product interest</label><select id="lpr">${opts(d.products, l.product, '—')}</select></div><div class="f"><label>Estimated MT / month</label><input id="lmt" type="number" min="0" step="0.5" value="${esc(l.est_mt ?? '')}"></div>
    <div class="f"><label>Source</label><select id="lso">${opts(d.sources, l.source, '—')}</select></div><div class="f"><label>Stage</label><select id="lst">${opts(d.stages.map(s => [s, STAGE_L[s]]), l.stage, null)}</select></div>
    <div class="f"><label>Lost reason</label><select id="llr">${opts(d.lostReasons, l.lost_reason, '—')}</select></div><div class="f"><label>Next action on</label><input id="lnx" type="date" value="${esc(d10(l.next_action_at))}"></div>
    <div class="f"><label>Owner</label><select id="low">${opts(M.staff.map(s => [s.email, s.name || s.email]), l.owner_email || (l.id ? '' : S.me.key), l.id && !l.owner_email ? '— unassigned (saving assigns it to you) —' : null)}</select></div>
    ${l.id && canEdit() ? `<div class="f"><label>Transfer to <span class="muted small">(gets a WhatsApp message)</span></label><select id="ltr">${transferOpts(M.staff.filter(s => s.email !== l.owner_email).map(s => [s.email, (s.name || s.email) + (s.designation ? ' — ' + s.designation : '')])).replace('— keep with source —', '— keep with owner —')}</select></div>
      <div class="f"><label>Transfer note</label><input id="ltn" placeholder="e.g. HR plate enquiry, call today"></div>` : ''}<div class="f"><label>SAP code (once created)</label><input id="lcc" value="${esc(l.card_code || '')}" placeholder="e.g. C10234"></div></div>
    <div id="lSap" data-k="L${l.id || 'new'}-${Date.now()}" style="margin:0 0 10px">${l.id && l.sap_status ? sapBox({ status: l.sap_status, code: l.sap_status === 'existing' ? l.suggest_code : null, suggest: l.suggest_code, basis: l.match_basis }) : '<div class="small muted">SAP check runs when you fill company, GSTIN, phone or pincode.</div>'}</div>
    <div class="f"><label>Notes</label><textarea id="ln">${esc(l.notes || '')}</textarea></div>
    ${l.id ? `<h2 style="font-size:14px;margin-top:6px">Attachments ${canEdit() ? '<label class="btn sm sec" style="cursor:pointer">📎 Add files<input type="file" id="lFile" multiple hidden></label>' : ''}</h2><div id="lFiles" class="small muted">Loading…</div>` : ''}
    ${l.id ? `<h2 style="font-size:14px;margin-top:6px">Activity ${canEdit() ? '<button class="btn sm sec" id="lAct">+ Log</button>' : ''}</h2>${acts.length ? timeline(acts, true) : '<div class="muted small">No activity yet.</div>'}` : ''}
    <div class="err" id="lErr"></div>
    <div class="acts">${l.id && isAdmin() ? '<button class="btn danger" id="lDel">Delete</button>' : ''}${l.id && canEdit() && !l.kyc_id ? '<button class="btn sec" id="lKyc">Send ledger form</button>' : ''}${l.id && canEdit() ? '<button class="btn sec" id="lVis">🚗 Field visit</button>' : ''}${l.id && canEdit() ? '<button class="btn sec" id="lFu">📅 Fix Follow-up</button>' : ''}${l.id && canEdit() ? '<button class="btn sec" id="lEnq">+ Create enquiry</button>' : ''}<span class="sp"></span>
      <button class="btn sec" onclick="closeModal()">Close</button>${ro ? '' : '<button class="btn" id="lGo">Save</button>'}</div>`, 'wide');
  bindTimeline($('#modalRoot'), viewLeads, acts);
  if (l.id) leadFiles(l.id);
  if ($('#lAct')) $('#lAct').onclick = () => activityModal({ lead_id: l.id, type: 'call' }, () => { viewLeads(); });
  if ($('#lVis')) $('#lVis').onclick = () => visitModal({ lead_id: l.id, company: l.company, contact: l.contact, designation: l.designation, phone: l.phone, email: l.email, gstin: l.gstin, address: l.address, city: l.city, state: l.state, pincode: l.pincode, product: l.product }, () => viewLeads());
  S.mctx = { k: 'lead', l };
  const bindCons = () => $$('#lcons [data-lcx]').forEach(x => x.onclick = () => x.closest('.lcon').remove());
  if ($('#lconAdd')) $('#lconAdd').onclick = () => { $('#lcons').insertAdjacentHTML('beforeend', lconRow({})); bindCons(); $$('#lcons .lcon').pop().querySelector('input').focus(); };
  bindCons();
  if ($('#lKyc')) $('#lKyc').onclick = () => inviteKyc({ company: l.company, phone: l.phone, email: l.email, contact_person: l.contact, lead_id: l.id });
  if ($('#lEnq')) $('#lEnq').onclick = async () => { const ed = await api('/api/crm', { action: 'enq_list' });
    enquiryModal(null, ed, { company: l.company, contact: l.contact, designation: l.designation, phone: l.phone, email: l.email, gstin: l.gstin, address: l.address, city: l.city, state: l.state, pincode: l.pincode,
      source: 'Existing customer' === l.source ? l.source : '', lead_id: l.id, items: [{ product: l.product || '', unit: 'MT' }] }); };
  let ltm = null; const lmk = $('#lSap')?.dataset.k;
  const lcheck = () => { clearTimeout(ltm); ltm = setTimeout(async () => { if (!$('#lc') || !$('#lc').value.trim() || $('#lSap')?.dataset.k !== lmk) return;
    try { const r = await api('/api/crm', { action: 'sap_check', lead_id: l.id, company: $('#lc').value, gstin: $('#lg').value, phone: $('#lph').value, email: $('#le').value, city: $('#lci').value, pincode: $('#lpi').value });
      if ($('#lSap') && $('#lSap').dataset.k === lmk) $('#lSap').innerHTML = sapBox({ ...r, open_enquiries: r.open_enquiries, leads: [] }); } catch { /* ignore */ } }, 500); };
  if (!ro) ['#lc', '#lg', '#lph', '#le', '#lci', '#lpi'].forEach(x => $(x).addEventListener('change', lcheck));
  if (!ro) gstAuto({ g: '#lg', company: '#lc', address: '#lad', city: '#lci', state: '#lstt', pincode: '#lpi' });
  if ($('#lFu')) $('#lFu').onclick = () => leadFuModal(l, () => leadModal(l, d));
  if ($('#lDel')) $('#lDel').onclick = async () => { if (confirm('Delete this lead and its activity?')) { await api('/api/crm', { action: 'lead_delete', id: l.id }); closeModal(); viewLeads(); } };
  if ($('#lGo')) $('#lGo').onclick = async () => {
    try {
      const r = await api('/api/crm', { action: 'lead_save', id: l.id, company: $('#lc').value, contact: $('#lp').value, phone: $('#lph').value, email: $('#le').value, city: $('#lci').value, segment: $('#ls').value,
        product: $('#lpr').value, category: $('#lcat').value, est_mt: $('#lmt').value, source: $('#lso').value, stage: $('#lst').value, lost_reason: $('#llr').value, next_action_at: $('#lnx').value, owner_email: ($('#ltr') && $('#ltr').value) || $('#low').value, contacts: $$('#lcons .lcon').map(r => Object.fromEntries([...r.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value.trim()]))), transfer_note: $('#ltn') ? $('#ltn').value : '',
        card_code: $('#lcc').value, notes: $('#ln').value, designation: $('#lds').value, gstin: $('#lg').value, address: $('#lad').value, state: $('#lstt').value, pincode: $('#lpi').value });
      const n = r && r.notified; closeModal(); toast(n ? `Lead saved — ${n.ok ? '💬 WhatsApp sent to' : '⚠️ WhatsApp not sent to'} ${n.to}${n.ok ? '' : ': ' + n.message}` : 'Lead saved', n && !n.ok ? 7000 : 3500); viewLeads();
    } catch (e) { $('#lErr').textContent = e.message; }
  };
}

// Files on a lead: added by the sales team, or images / documents the customer sent on WhatsApp (saved from WATI)
let blobMod = null;
const leadFiles = id => fileBox('lead', id, '#lFiles', '#lFile');
// upload picked files to a lead / enquiry (path <kind>/<id>/staff/<file>) and register them
async function uploadFiles(kind, id, files, storage, extra = {}) {
  if (!storage.ready) { toast('File storage is not connected yet'); return; }
  for (const file of files) {
    if (file.size > 15 * 1024 * 1024) { toast(file.name + ' is over 15 MB'); continue; }
    try {
      if (!blobMod) blobMod = await import('/blob-client.js');
      const up = storage.mode === 'presigned' ? blobMod.uploadPresigned : blobMod.upload;
      const safe = (file.name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '') || 'file').slice(-100);
      const blob = await up(`${kind}/${id}/staff/${safe}`, file, { access: storage.access, handleUploadUrl: '/api/upload', contentType: file.type || undefined });
      await api('/api/crm', { action: kind + '_file_add', id, name: file.name, size: file.size, type: file.type, url: blob.url, pathname: blob.pathname, ...extra });
    } catch (e) { toast('Upload failed: ' + (e.message || e)); }
  }
}
// Files box on a lead or an enquiry: files the team added, the lead's files and pictures the customer sent on WhatsApp
// GST certificate details -> form boxes F = {company, gstin, address, city, state, pincode} (selectors). Empty boxes are filled;
// boxes that already hold something different are listed with a link to replace them.
function fillFromCert(c, F, out) {
  const v = { company: c.legal_name || c.trade_name, gstin: c.gstin, address: c.address, city: c.city || c.district, state: c.state, pincode: c.pincode };
  const filled = [], diff = [];
  for (const [k, sel] of Object.entries(F)) { const el = $(sel); if (!el || !v[k]) continue;
    if (!el.value.trim()) { el.value = v[k]; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); filled.push(k); }
    else if (norm(el.value) !== norm(v[k])) diff.push(k); }
  const L = { company: 'company', gstin: 'GSTIN', address: 'address', city: 'city', state: 'state', pincode: 'pincode' };
  out.innerHTML = `<span class="chip ok">GST certificate</span> <b>${esc(v.company || '')}</b> · ${esc(c.gstin || '')}${c.gstin && !c.gstin_ok ? ' <span class="chip bad">GSTIN looks wrong</span>' : ''}${c.constitution ? ' · ' + esc(c.constitution) : ''}
    <br>${filled.length ? `Filled: ${filled.map(k => L[k]).join(', ')}.` : 'Nothing empty to fill.'}${diff.length ? ` <a href="#" class="certuse">Replace ${diff.map(k => L[k]).join(', ')} with the certificate</a>` : ''} Save to keep it.`;
  const use = out.querySelector('.certuse');
  if (use) use.onclick = e => { e.preventDefault(); diff.forEach(k => { const el = $(F[k]); el.value = v[k]; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }); use.remove(); };
}
async function fileBox(kind, id, boxSel, inputSel) {
  const box = $(boxSel); if (!box) return;
  const d = await api('/api/crm', { action: kind + '_files', id });
  const size = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  const isImg = f => /^image\//.test(f.content_type || '');
  box.className = '';
  box.innerHTML = (d.rows.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px">${d.rows.map(f => `<div class="card" style="margin:0;padding:6px 8px;width:220px">
      ${isImg(f) ? `<a href="/api/files?id=${f.id}" target="_blank" rel="noopener"><img src="/api/files?id=${f.id}" alt="" loading="lazy" style="width:100%;height:110px;object-fit:cover;border-radius:4px;background:#f2f4f7"></a>` : ''}
      <div class="small" style="word-break:break-all"><a href="/api/files?id=${f.id}" target="_blank" rel="noopener">${esc(f.name)}</a></div>
      <div class="small muted">${f.kind === 'wa' ? '💬 sent on WhatsApp' : esc(f.by_name || f.uploaded_by || '')}${kind === 'enq' && f.kind === 'lead' ? ' · on the lead' : ''} · ${fdt(f.created_at)}${f.size ? ' · ' + size(f.size) : ''}
        ${f.uploaded_by === S.me.key || isAdmin() ? ` · <a href="#" data-fdel="${f.id}">delete</a>` : ''}</div>
      ${canEdit() && /^(application\/pdf|image\/(jpeg|png|webp))$/.test(f.content_type || '') ? `<button type="button" class="btn sm sec" style="margin-top:4px" data-fq="${f.id}">📄 Make quotation</button> <button type="button" class="btn sm sec" style="margin-top:4px" data-fg="${f.id}" title="Read this GST registration certificate and fill the company name, GSTIN and address">🧾 Fill from GST certificate</button><div class="small" data-fgr="${f.id}"></div>` : ''}</div>`).join('')}</div>`
    : '<div class="small muted">No files yet.</div>')
    + (d.storage.ready ? '' : '<div class="small" style="color:var(--bad,#b42318);margin-top:4px">File storage is not connected in Vercel yet (Storage → Blob), so files cannot be added.</div>');
  box.querySelectorAll('[data-fq]').forEach(bt => bt.onclick = async () => {
    modal(`<h2>Reading the file…</h2><p class="muted">Claude is reading the items and matching them to the SAP item master. This can take up to a minute.</p><div class="empty">⏳</div>`);
    try { const r = await api('/api/crm', { action: 'quote_from_file', file_id: +bt.dataset.fq, ...(kind === 'enq' ? { enquiry_id: id } : { lead_id: id }) }); quoteEditor(r.draft); }
    catch (e) { modal(`<h2>Could not read the file</h2><p class="err">${esc(e.message)}</p><div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`); }
  });
  box.querySelectorAll('[data-fg]').forEach(bt => bt.onclick = async () => {
    const out = box.querySelector(`[data-fgr="${bt.dataset.fg}"]`), F = kind === 'enq'
      ? { company: '#eC', gstin: '#eG', address: '#eA', city: '#eCi', state: '#eSt', pincode: '#ePi' }
      : { company: '#lc', gstin: '#lg', address: '#lad', city: '#lci', state: '#lstt', pincode: '#lpi' };
    bt.disabled = true; out.innerHTML = '<span class="muted">⏳ Reading the certificate…</span>';
    try {
      const r = await api('/api/crm', { action: 'gst_cert_file', file_id: +bt.dataset.fg });
      if (!r.ok) { out.innerHTML = `<span class="err">${esc(r.error)}</span>`; return; }
      fillFromCert(r.cert, F, out);
    } catch (e) { out.innerHTML = `<span class="err">${esc(e.message)}</span>`; } finally { bt.disabled = false; }
  });
  box.querySelectorAll('[data-fdel]').forEach(a => a.onclick = async e => { e.preventDefault(); if (!confirm('Delete this file?')) return;
    await api('/api/crm', { action: 'lead_file_delete', file_id: +a.dataset.fdel }); fileBox(kind, id, boxSel, inputSel); });
  const inp = $(inputSel);
  if (inp) inp.onchange = async () => {
    const files = [...inp.files]; inp.value = '';
    if (!files.length) return;
    box.insertAdjacentHTML('afterbegin', `<div class="small muted">Uploading ${files.length} file(s)…</div>`);
    await uploadFiles(kind, id, files, d.storage);
    fileBox(kind, id, boxSel, inputSel);
  };
}

// Person-wise leads dashboard: who called, who updated, who handed leads to others
let LT = null;
async function viewLeadTeam() {
  loading();
  const t = today(), m1 = t.slice(0, 8) + '01';
  LT = LT || { from: m1, to: t };
  const d = await api('/api/crm', { action: 'lead_team', from: LT.from, to: LT.to });
  const rows = d.rows.filter(r => r.open || r.received || r.calls || r.updated || r.assigned_out || r.assigned_in || r.won || r.lost);
  const tot = k => rows.reduce((a, r) => a + (r[k] || 0), 0);
  const n = v => v ? `<b>${v}</b>` : '<span class="muted">0</span>';
  const presets = [['Today', t, t], ['Last 7 days', new Date(Date.now() - 6 * 864e5 + 330 * 6e4).toISOString().slice(0, 10), t], ['This month', m1, t]];
  $('#main').innerHTML = `<h1 class="pg">Leads — team dashboard</h1><p class="pgsub">Per salesperson for the chosen dates: how many leads they called, updated, and handed on to someone else. <a href="#/leads">← Back to leads</a></p>
    <div class="toolbar"><input type="date" id="ltF" value="${d.from}"> to <input type="date" id="ltT" value="${d.to}">${presets.map(([l, f, to], i) => `<button class="btn sm sec" data-pr="${i}">${l}</button>`).join('')}</div>
    <div class="kpis">
      <div class="kpi"><div class="l">Calls logged</div><div class="v">${tot('calls')}</div><div class="s">on ${tot('called_leads')} leads</div></div>
      <div class="kpi"><div class="l">Leads updated</div><div class="v">${tot('updated')}</div><div class="s">saved or activity logged</div></div>
      <div class="kpi"><div class="l">Handed to others</div><div class="v">${tot('assigned_out')}</div><div class="s">owner changed to another person</div></div>
      <div class="kpi"><div class="l">New leads received</div><div class="v">${tot('received')}</div><div class="s">${tot('untouched')} still "New" (not contacted)</div></div></div>
    <div class="card"><div class="tw"><table><tr><th>Salesperson</th><th class="n" title="Open leads they own now">Open leads</th><th class="n" title="Leads that came to them in these dates">Received</th>
      <th class="n" title="Calls logged on leads, plus call-back follow-ups marked done">Calls</th><th class="n" title="Different leads called">Leads called</th>
      <th class="n" title="Different leads saved or with an activity logged">Updated</th><th class="n" title="Leads they gave to another salesperson">Assigned to others</th>
      <th class="n" title="Leads others gave to them">Got from others</th><th class="n">Quoted</th><th class="n">Won</th><th class="n">Lost</th>
      <th class="n" title="Open leads they own still in stage New">Not contacted</th><th class="n" title="Open leads with the next action date passed">Overdue</th></tr>
      ${rows.length ? rows.map(r => `<tr><td><b>${esc(r.name || r.k)}</b>${r.designation ? `<div class="small muted">${esc(r.designation)}</div>` : ''}</td>
        <td class="n">${n(r.open)}</td><td class="n">${n(r.received)}</td><td class="n">${n(r.calls)}</td><td class="n">${n(r.called_leads)}</td><td class="n">${n(r.updated)}</td>
        <td class="n">${r.assigned_out ? `<a href="#" data-ho="${esc(r.k)}"><b>${r.assigned_out}</b></a>` : n(0)}</td><td class="n">${n(r.assigned_in)}</td><td class="n">${n(r.quoted)}</td><td class="n">${n(r.won)}</td><td class="n">${n(r.lost)}</td>
        <td class="n">${r.untouched ? `<span class="chip warn">${r.untouched}</span>` : n(0)}</td><td class="n">${r.overdue ? `<span class="chip bad">${r.overdue}</span>` : n(0)}</td></tr>`).join('') : '<tr><td colspan="13" class="muted">No lead work in these dates.</td></tr>'}
    </table></div>
    <p class="small muted" style="margin:8px 0 0">Assigned to others, Got from others, Quoted, Won and Lost are counted from ${d.log_since ? fdate(d.log_since) : 'today'} (when this tracking started); calls and updates include earlier history.</p></div>
    <div class="card"><h2>Handed over <span class="small muted">(${d.handoffs.length})</span></h2><div id="ltHo">${hoTable(d.handoffs)}</div></div>`;
  function hoTable(list) {
    return list.length ? `<div class="tw"><table class="small"><tr><th>When</th><th>Lead</th><th>By</th><th>From</th><th>To</th></tr>${list.map(h => `<tr><td class="nowrap">${fdt(h.at)}</td>
      <td><a href="#/leads?id=${h.lead_id}">${esc(h.company || '#' + h.lead_id)}</a></td><td>${esc(staffName(h.who))}</td><td>${h.from_owner ? esc(staffName(h.from_owner)) : '<span class="muted">unassigned</span>'}</td><td><b>${esc(staffName(h.to_owner))}</b></td></tr>`).join('')}</table></div>` : '<div class="small muted">None in these dates.</div>';
  }
  const go = () => { LT = { from: $('#ltF').value || m1, to: $('#ltT').value || t }; viewLeadTeam(); };
  $('#ltF').onchange = go; $('#ltT').onchange = go;
  $$('[data-pr]').forEach(b => b.onclick = () => { const p = presets[+b.dataset.pr]; LT = { from: p[1], to: p[2] }; viewLeadTeam(); });
  $$('[data-ho]').forEach(a => a.onclick = e => { e.preventDefault(); const k = a.dataset.ho; $('#ltHo').innerHTML = hoTable(d.handoffs.filter(h => h.who === k)) + '<div class="small"><a href="#" id="ltAll">show everyone</a></div>';
    $('#ltAll').onclick = ev => { ev.preventDefault(); $('#ltHo').innerHTML = hoTable(d.handoffs); }; $('#ltHo').scrollIntoView({ behavior: 'smooth' }); });
}

/* ================================================================= LEDGER (KYC) FORMS */
const KYC_L = { invited: 'Link sent', submitted: 'New', review: 'Under review', approved: 'Approved', created: 'Created in SAP', rejected: 'Rejected' };
const KYC_C = { invited: '', submitted: 'warn', review: 'info', approved: 'info', created: 'ok', rejected: 'bad' };
const kycChip = s => `<span class="chip ${KYC_C[s] || ''}">${esc(KYC_L[s] || s)}</span>`;
// a form link waiting for the customer: say whether it really reached them
const kycSentChip = r => {
  if (r.status !== 'invited') return kycChip(r.status);
  const ok = r.sent_ok || [], bad = r.sent_fail || [];
  if (ok.length) return `<span class="chip info">Link sent</span><div class="small muted">by ${esc(ok.map(v => v === 'whatsapp' ? 'WhatsApp' : 'email').join(' + '))}</div>`;
  if (bad.length) return `<span class="chip bad" title="${esc(bad.join(' | '))}">Not delivered</span><div class="small muted">${esc(String(bad[bad.length - 1]).replace(/^(Email|WhatsApp) failed: /, '').slice(0, 70))}</div>`;
  return '<span class="chip">Link created</span><div class="small muted">shared by hand (link / QR)</div>';
};
let KF = 'open';
async function viewKyc(id) {
  if (id) return kycDetail(+id);
  loading();
  const d = await api('/api/kyc', { action: 'list' });
  const groups = { open: r => ['submitted', 'review', 'approved'].includes(r.status), invited: r => r.status === 'invited', created: r => r.status === 'created', rejected: r => r.status === 'rejected', all: () => true };
  const cnt = k => d.rows.filter(groups[k]).length;
  $('#main').innerHTML = `<h1 class="pg">Ledger forms (KYC)</h1><p class="pgsub">Customer ledger creation data sheets. New → review → approve → create in SAP. Requests are linked to the SAP customer automatically when the same GSTIN appears in SAP.</p>
    <div class="card">${shareBox(origin() + '/kyc', 'Public ledger form link', kycText(origin() + '/kyc'))}</div>
    <div class="toolbar"><div class="seg">${[['open', 'To process'], ['invited', 'Links sent'], ['created', 'In SAP'], ['rejected', 'Rejected'], ['all', 'All']].map(([k, l]) => `<button data-k="${k}" class="${KF === k ? 'on' : ''}">${l} (${cnt(k)})</button>`).join('')}</div>
      <input type="search" id="kq" placeholder="Search company, GSTIN, ref"><span class="sp"></span>
      ${canEdit() ? '<button class="btn" id="kInv">+ Send form to a customer</button><button class="btn sec" id="kImp">Import Google Form responses</button><button class="btn sec" id="kXl">SAP sheet (Excel)</button>' : ''}<button class="btn sec" id="kTest">🧪 Test &amp; log</button></div>
    <div class="tw" id="ktab"></div>`;
  const draw = () => {
    const q = norm($('#kq').value);
    const rows = d.rows.filter(groups[KF]).filter(r => !q || norm([r.company, r.gstin, r.ref, r.card_code, r.phone].join(' ')).includes(q));
    $('#ktab').innerHTML = rows.length ? `<table><tr><th>Ref</th><th>Company</th><th>GSTIN</th><th>Segment</th><th>Location</th><th>Docs</th><th>Checks</th><th>Status</th><th>Received</th></tr>
      ${rows.map(r => `<tr class="click" data-go="#/kyc/${r.id}"><td class="nowrap">${esc(r.ref || '#' + r.id)}<div class="small muted">${esc(r.source)}</div></td><td><b>${esc(r.company || '')}</b><div class="small muted">${esc(r.phone || '')} ${esc(r.email || '')}</div></td>
        <td>${esc(r.gstin || '')}</td><td>${esc(r.segment === 'Other' ? r.segment_other : r.segment || '')}<div class="small muted">${esc(r.usage || '')}</div></td><td>${esc([r.district, r.state].filter(Boolean).join(', '))}</td>
        <td class="n">${r.files || '—'}</td><td>${r.dup_n ? `<span class="chip bad">${r.dup_n} duplicate?</span> ` : ''}${r.warn_n ? `<span class="chip warn">${r.warn_n} to check</span>` : ''}</td>
        <td>${kycSentChip(r)}${r.card_code ? `<div class="small"><a href="#/c/${encodeURIComponent(r.card_code)}">${esc(r.card_code)}</a></div>` : ''}</td><td class="nowrap">${fdate(r.submitted_at || r.created_at)}</td></tr>`).join('')}</table>` : '<div class="empty">Nothing here.</div>';
    bindRowLinks($('#ktab'));
  };
  $$('.seg [data-k]').forEach(b => b.onclick = () => { KF = b.dataset.k; viewKyc(); });
  $('#kq').oninput = draw; draw();
  if ($('#kInv')) $('#kInv').onclick = () => inviteKyc({});
  if ($('#kCA')) $('#kCA').onclick = checkAllCerts;
  $('#kTest').onclick = () => msgTestModal('kyc');
  if ($('#kImp')) $('#kImp').onclick = () => importModal('Import ledger form responses', 'In Google Forms open Responses → Link to Sheets (or the ⋮ menu → Download responses .csv). Upload that CSV or the Excel download of the sheet. Rows already imported are skipped; Drive links to the documents are kept.', async t => {
    const r = await api('/api/kyc', { action: 'import', headers: t.headers, rows: t.rows });
    return `${r.added} added, ${r.skipped} skipped.${r.problems.length ? '\n\nTo check:\n' + r.problems.join('\n') : ''}`;
  }, () => viewKyc());
  if ($('#kXl')) $('#kXl').onclick = async () => {
    const st = KF === 'open' ? 'approved' : '';
    const { rows } = await api('/api/kyc', { action: 'export', status: st });
    const R = rows.map(r => ({ ...r.data, ref: r.ref, status: KYC_L[r.status], card_code: r.card_code, submitted_at: r.submitted_at, review_note: r.review_note,
      segmentX: r.data.segment === 'Other' ? r.data.segment_other : r.data.segment, buyers: [...(r.data.buyer_types || []), r.data.buyer_other].filter(Boolean).join(', '), pan: (r.data.gstin || '').slice(2, 12) }));
    await downloadXlsx(`BSC-ledger-forms-${st || 'all'}-${today()}.xlsx`, 'Ledger data', [
      { h: 'Ref', k: 'ref', w: 13 }, { h: 'Status', k: 'status', w: 14 }, { h: 'SAP Code', k: 'card_code', w: 11 }, { h: 'Company Name', k: 'company', w: 34 }, { h: 'Company Type', k: 'company_type', w: 16 },
      { h: 'Contact Person', k: 'contact_person', w: 16 }, { h: 'Contact Number', k: 'phone', w: 14 }, { h: 'Email', k: 'email', w: 26 }, { h: 'Type of Buyer', k: 'buyers', w: 24 }, { h: 'Industry Segment', k: 'segmentX', w: 20 },
      { h: 'Usage', k: 'usage', w: 12 }, { h: 'Registration Type', k: 'reg_type', w: 14 }, { h: 'GSTIN (Billing)', k: 'gstin', w: 18 }, { h: 'PAN', k: 'pan', w: 12 },
      { h: 'Billing Address', k: 'bill_address', w: 40 }, { h: 'Billing District', k: 'bill_district', w: 14 }, { h: 'Billing Pincode', k: 'bill_pincode', w: 10 }, { h: 'Billing State', k: 'bill_state', w: 14 },
      { h: 'Ship-to Trade Name', k: 'ship_trade_name', w: 28 }, { h: 'Shipping Address', k: 'ship_address', w: 40 }, { h: 'Shipping District', k: 'ship_district', w: 14 }, { h: 'Shipping Pincode', k: 'ship_pincode', w: 10 },
      { h: 'Shipping State', k: 'ship_state', w: 14 }, { h: 'GSTIN (Shipping)', k: 'ship_gstin', w: 18 }, { h: 'Bank Trade Name', k: 'bank_name', w: 24 }, { h: 'Bank Account No.', v: r => r.bank_account ? String(r.bank_account) : '', w: 18 },
      { h: 'IFSC', k: 'ifsc', w: 13 }, { h: 'Received', k: 'submitted_at', fmt: 'date', w: 12 }, { h: 'Review note', k: 'review_note', w: 30 }], R, `Bharat Steel (Chennai) Pvt. Ltd. — SAP ledger creation data — ${st ? 'approved, to create' : 'all'} — ${fdate(today())}`);
  };
}
async function kycDetail(id) {
  loading();
  const { row: r, files, sap, checks, docs } = await api('/api/kyc', { action: 'get', id });
  const k = r.data || {}, ed = canEdit();
  const F = (label, v) => `<dt>${esc(label)}</dt><dd>${v == null || v === '' ? '<span class="muted">—</span>' : esc(v)}</dd>`;
  const segment = k.segment === 'Other' ? `Other: ${k.segment_other || ''}` : k.segment;
  $('#main').innerHTML = `<p><a href="#/kyc">← Ledger forms</a></p>
    <div class="card"><div class="c360h"><div><h1>${esc(r.company || k.company || 'Ledger request')}</h1><div class="meta"><span>${esc(r.ref || '#' + r.id)}</span>${kycChip(r.status)}<span>Source: ${esc(r.source)}</span>
      <span>Received ${fdt(r.submitted_at || r.created_at)}</span>${r.reviewed_by ? `<span>Last action by ${esc(r.reviewed_by)}</span>` : ''}</div></div>
      <div class="acts">${r.status === 'invited' ? `<button class="btn sec" data-copy="${esc(origin() + '/kyc')}">Copy form link</button>${ed ? '<button class="btn" id="kRes">Send link again</button>' : ''}` : ''}${isAdmin() ? '<button class="btn danger" id="kDel">Delete</button>' : ''}</div></div></div>
    ${(k._sent || []).length ? `<div class="card"><h2>Form link sent</h2>${k._sent.slice().reverse().map(x => `<div class="small" style="padding:4px 0">${x.ok ? '✅' : '❌'} ${x.via === 'email' ? 'Email' : 'WhatsApp'} · ${fdt(x.at)} · ${esc(x.by || '')} — ${esc(x.message)}</div>`).join('')}</div>` : ''}
    ${checks.length ? `<div class="banner bad"><b>Possible duplicate:</b><br>${checks.map(esc).join('<br>')}</div>` : ''}
    ${(k._warnings || []).length ? `<div class="banner warn"><b>Please check:</b><br>${k._warnings.map(esc).join('<br>')}</div>` : ''}
    <div class="row"><div class="card" style="flex:2"><h2>Company</h2><dl class="kv">${F('Company Name', k.company)}${F('Company Type', k.company_type)}${F('Contact Person', k.contact_person)}${F('Contact Number', k.phone)}${F('Email', k.email)}
      ${F('Type of Buyer', [...(k.buyer_types || []), k.buyer_other].filter(Boolean).join(', '))}${F('Industry Segment', segment)}${F('Usage', k.usage)}${F('Registration Type', k.reg_type)}</dl>
      <h2 style="margin-top:18px">Billing address</h2><dl class="kv">${F('Address', k.bill_address)}${F('District', k.bill_district)}${F('Pincode', k.bill_pincode)}${F('State', k.bill_state)}${F('GST Number', k.gstin)}${F('PAN', (k.gstin || '').slice(2, 12))}</dl>
      <h2 style="margin-top:18px">Bank details</h2><dl class="kv">${F('Bank Trade Name', k.bank_name)}${F('Account Number', k.bank_account)}${F('IFSC', k.ifsc)}</dl>
      <h2 style="margin-top:18px">Shipping address</h2><dl class="kv">${k.ship_same ? '<dt></dt><dd><span class="chip">Same as billing</span></dd>' : ''}${F('Trade Name', k.ship_trade_name)}${F('Address', k.ship_address)}${F('District', k.ship_district)}${F('Pincode', k.ship_pincode)}${F('State', k.ship_state)}${F('GST Number', k.ship_gstin)}</dl>
      <h2 style="margin-top:18px">Documents ${ed && files.some(f => f.doc_type === 'gst_billing') ? '<button class="btn sm sec" id="kCert" style="margin-left:8px">🧾 Read GST certificate</button>' : ''}</h2><div id="kCertOut"></div><div class="files">${files.length ? files.map(f => `<a href="/api/files?id=${f.id}" target="_blank" rel="noopener">📄 ${esc(docs[f.doc_type] || f.doc_type)}${f.external ? ' (Drive)' : ''}</a>`).join('') : '<span class="muted">No documents uploaded.</span>'}</div>
    </div>
    <div class="card"><h2>Review</h2>
      ${sap ? `<div class="banner ok">Linked to SAP: <a href="#/c/${encodeURIComponent(sap.card_code)}"><b>${esc(sap.card_code)}</b> · ${esc(sap.name)}</a></div>` : ''}
      ${ed ? `<div class="f"><label>Status</label><select id="kSt">${opts(Object.entries(KYC_L).filter(([s]) => s !== 'invited' || r.status === 'invited'), r.status, null)}</select></div>
      <div class="f"><label>SAP customer code</label><input id="kCode" value="${esc(r.card_code || '')}" placeholder="Fill when created in SAP, e.g. C10234" list="kCust"><datalist id="kCust"></datalist></div>
      <div class="f"><label>Note</label><textarea id="kNote" rows="4">${esc(r.review_note || '')}</textarea></div><div class="err" id="kErr"></div>
      <div class="toolbar"><button class="btn" id="kSave">Save</button><button class="btn sec" id="kEdit">Correct details</button></div>
      <p class="small muted">“Approved” = details checked, ready for accounts to create the ledger in SAP (download the SAP sheet). Marking “Created in SAP” needs the SAP code; the customer's segment, buyer type and usage are then copied to the CRM profile.</p>`
      : `<dl class="kv">${F('Note', r.review_note)}</dl>`}
      ${k.phone ? `<a class="btn wa sm" target="_blank" rel="noopener" href="${waLink(k.phone, `Dear ${k.contact_person || 'Sir/Madam'}, regarding your ledger form ${r.ref} with Bharat Steel (Chennai) Pvt. Ltd.: `)}">WhatsApp customer</a>` : ''}
    </div></div>`;
  if ($('#kCode')) loadCustomers().then(all => { $('#kCust').innerHTML = all.map(c => `<option value="${esc(c.card_code)}">${esc(c.name)}</option>`).join(''); });
  if ($('#kSave')) $('#kSave').onclick = async () => {
    try { await api('/api/kyc', { action: 'update', id, status: $('#kSt').value, card_code: $('#kCode').value.trim(), review_note: $('#kNote').value }); toast('Saved'); refreshBadges(); kycDetail(id); }
    catch (e) { $('#kErr').textContent = e.message; }
  };
  if ($('#kEdit')) $('#kEdit').onclick = () => kycEditModal(r, () => kycDetail(id));
  if ($('#kCert')) $('#kCert').onclick = async () => {
    const out = $('#kCertOut'); $('#kCert').disabled = true; out.innerHTML = '<div class="small muted">⏳ Reading the GST certificate (up to a minute)…</div>';
    try { const x = await api('/api/kyc', { action: 'gst_cert_read', id }); certCompare(x, r, out, () => kycDetail(id)); }
    catch (e) { out.innerHTML = `<div class="err">${esc(e.message)}</div>`; } finally { if ($('#kCert')) $('#kCert').disabled = false; }
  };
  if ($('#kRes')) $('#kRes').onclick = () => resendKyc(r, () => kycDetail(id));
  if ($('#kDel')) $('#kDel').onclick = async () => { if (confirm('Delete this ledger request and its documents?')) { await api('/api/kyc', { action: 'delete', id }); location.hash = '#/kyc'; } };
}
// certificate vs what the customer typed: tick the rows to take from the certificate, then apply
function certCompare(x, r, out, done) {
  if (!x.ok) { out.innerHTML = `<div class="banner warn">${esc(x.error)}</div>`; return; }
  const c = x.cert;
  const head = `<div class="banner ${x.diff.length ? 'warn' : 'ok'}" style="margin:8px 0"><b>GST certificate:</b> ${esc(c.legal_name || '')}${c.trade_name && c.trade_name !== c.legal_name ? ' (trade name ' + esc(c.trade_name) + ')' : ''} · ${esc(c.gstin || '')}${c.gstin && !c.gstin_ok ? ' <span class="chip bad">GSTIN looks wrong</span>' : ''}
    <br><span class="small">${esc([c.address, c.district || c.city, c.state, c.pincode].filter(Boolean).join(', '))}${c.constitution ? ' · ' + esc(c.constitution) : ''}${c.liability_date ? ' · liable from ' + esc(c.liability_date) : ''}</span>
    <br>${x.diff.length ? `<b>${x.diff.length} difference${x.diff.length > 1 ? 's' : ''}</b> with what the customer typed:` : '✅ Matches what the customer typed.'}</div>`;
  out.innerHTML = head + (x.diff.length ? `<div class="tw"><table><tr><th></th><th>Field</th><th>Customer typed</th><th>GST certificate</th></tr>${x.diff.map((d, i) => `<tr><td><input type="checkbox" data-cd="${i}" checked></td>
      <td>${esc(d.label)}</td><td>${esc(d.typed) || '<span class="muted">empty</span>'}</td><td><b>${esc(d.cert)}</b></td></tr>`).join('')}</table></div>
    ${canEdit() ? '<button class="btn sm" id="kCertUse" style="margin-top:6px">Use certificate values for the ticked rows</button>' : ''}<div class="err" id="kCertErr"></div>` : '');
  const use = out.querySelector('#kCertUse');
  if (use) use.onclick = async () => {
    const data = {}; out.querySelectorAll('[data-cd]').forEach(cb => { if (cb.checked) { const d = x.diff[+cb.dataset.cd]; data[d.field] = d.cert; } });
    if (!Object.keys(data).length) return;
    try { await api('/api/kyc', { action: 'update', id: r.id, data }); toast('Details corrected from the GST certificate'); done(); } catch (e) { out.querySelector('#kCertErr').textContent = e.message; }
  };
}
async function checkAllCerts() {
  modal(`<h2>Checking GST certificates…</h2><p class="muted" id="caMsg">Reading the certificates uploaded on ledger forms. A certificate is read only once.</p><div class="empty">⏳</div>`);
  try {
    let x, total = 0; const since = new Date().toISOString();
    do { x = await api('/api/kyc', { action: 'gst_cert_all', since }); total += x.read; if ($('#caMsg')) $('#caMsg').textContent = `Read ${total} certificate(s)… ${x.left} left.`; } while (x.left > 0 && x.read > 0 && $('#caMsg'));
    const m = x.mismatches || [];
    modal(`<h2>GST certificates checked</h2><p class="small muted">${x.checked} ledger form(s) with a certificate · ${m.filter(r => r.diff).length} with differences · ${m.filter(r => r.error).length} could not be read.</p>
      ${m.length ? `<div class="tw" style="max-height:60vh;overflow:auto"><table><tr><th>Form</th><th>Differences</th></tr>${m.map(r => `<tr class="click" data-go="#/kyc/${r.id}"><td class="nowrap"><b>${esc(r.company || '')}</b><div class="small muted">${esc(r.ref || '#' + r.id)} · ${esc(KYC_L[r.status] || r.status)}</div></td>
        <td class="small">${r.error ? `<span class="err">${esc(r.error)}</span>` : r.diff.map(d => `${esc(d.label)}: <span class="muted">${esc(d.typed) || 'empty'}</span> → <b>${esc(d.cert)}</b>`).join('<br>')}</td></tr>`).join('')}</table></div>` : '<div class="banner ok">✅ All certificates match what the customers typed.</div>'}
      ${m.some(r => /not shared/.test(r.error || '')) ? '<div class="banner warn" style="margin-top:8px">Certificates from the Google Form are in Google Drive and are private. In Google Drive open the form\'s upload folder (named like <b>“… (File responses)”</b>), click <b>Share → General access → Anyone with the link → Viewer</b>, then click <b>Check GST certificates</b> again.</div>' : ''}
      <div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`, 'wide');
    $$('#modalRoot [data-go]').forEach(tr => tr.onclick = () => { closeModal(); location.hash = tr.dataset.go; });
  } catch (e) { modal(`<h2>Could not check</h2><p class="err">${esc(e.message)}</p><div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`); }
}
function kycEditModal(r, done) {
  const k = r.data || {};
  const fields = [['company', 'Company Name'], ['company_type', 'Company Type'], ['contact_person', 'Contact Person'], ['phone', 'Contact Number'], ['email', 'Email'], ['gstin', 'GST Number (billing)'],
    ['bill_address', 'Billing Address'], ['bill_district', 'Billing District'], ['bill_pincode', 'Billing Pincode'], ['bill_state', 'Billing State'], ['bank_name', 'Bank Trade Name'], ['bank_account', 'Account Number'], ['ifsc', 'IFSC'],
    ['ship_trade_name', 'Ship-to Trade Name'], ['ship_address', 'Shipping Address'], ['ship_district', 'Shipping District'], ['ship_pincode', 'Shipping Pincode'], ['ship_state', 'Shipping State'], ['ship_gstin', 'GST Number (shipping)']];
  modal(`<h2>Correct details</h2><div class="fg">${fields.map(([f, l]) => `<div class="f"><label>${l}</label><input data-f="${f}" value="${esc(k[f] || '')}"></div>`).join('')}
    <div class="f"><label>Industry Segment</label><select data-f="segment">${opts([...S.meta.segments, 'Other'], k.segment, '—')}</select></div><div class="f"><label>Usage</label><select data-f="usage">${opts(S.meta.usage, k.usage, '—')}</select></div>
    <div class="f"><label>Registration Type</label><select data-f="reg_type">${opts(S.meta.regTypes, k.reg_type, '—')}</select></div></div>
    <div class="err" id="keErr"></div><div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="keGo">Save corrections</button></div>`, 'wide');
  $('#keGo').onclick = async () => {
    const data = { buyer_types: k.buyer_types, buyer_other: k.buyer_other, segment_other: k.segment_other, ship_same: false };
    $$('[data-f]').forEach(i => { data[i.dataset.f] = i.value; });
    try { await api('/api/kyc', { action: 'update', id: r.id, data }); closeModal(); toast('Corrected'); done(); } catch (e) { $('#keErr').textContent = e.message; }
  };
}
const sentList = sent => (sent || []).map(x => `<div class="banner ${x.ok ? 'ok' : 'bad'}" style="margin:8px 0 0">${x.via === 'email' ? '✉️' : '💬'} ${esc(x.message)}</div>`).join('');
const sendChecks = (waOnly) => `<div class="f"><label>Send the link to the customer</label>
  <label style="display:block;font-weight:500;color:var(--ink);margin:4px 0"><input type="checkbox" id="iSE" ${S.meta.emailReady ? (waOnly ? '' : 'checked') : 'disabled'}> By email from info@bharatsteels.in (with QR code)${S.meta.emailReady ? '' : ' <span class="muted small">— email not set up yet</span>'}</label>
  <label style="display:block;font-weight:500;color:var(--ink);margin:4px 0"><input type="checkbox" id="iSW" ${S.meta.whatsappReady ? 'checked' : 'disabled'}> By WhatsApp (WATI)${S.meta.whatsappReady ? '' : ' <span class="muted small">— WhatsApp not set up yet</span>'}</label></div>`;
// "Source" (enquiry owner) list: only these people; an enquiry's current owner stays listed so old ones still save
const SOURCE_PEOPLE = ['shivam', 'gourav', 'paramaguru', 'susmitha', 'venkatesh babu', 'venkatesh prasad', 'varsha', 'vijayalakshmi'];
function sourceOpts(list, cur) {
  const pick = list.filter(([k, l]) => SOURCE_PEOPLE.some(n => norm(l).replace(/\s+/g, ' ').includes(n)) || k === cur);
  return pick.length ? pick : list;
}
// Transfer list: the category people first (HR & Structurals / Trading / TMT), then everyone else
const TRANSFER_GROUPS = [['HR Plate & Structurals', ['varsha', 'aarthi', 'swathika']], ['Trading', ['archana']], ['TMT', ['swetha']]];
function transferOpts(list) {
  const used = new Set(), first = n => norm(n).split(/[\s.]+/)[0];
  const groups = TRANSFER_GROUPS.map(([g, names]) => [g, list.filter(([k, l]) => names.includes(first(l)) && !used.has(k) && used.add(k))]).filter(x => x[1].length);
  const o = r => `<option value="${esc(r[0])}">${esc(r[1])}</option>`;
  return `<option value="">— keep with source —</option>` + groups.map(([g, r]) => `<optgroup label="${esc(g)}">${r.map(o).join('')}</optgroup>`).join('')
    + `<optgroup label="Other staff">${list.filter(r => !used.has(r[0])).map(o).join('')}</optgroup>`;
}
function inviteKyc(pre) {
  modal(`<h2>Send ledger form</h2><p class="small muted" style="margin-top:-8px">Sends the ledger form link and QR code to the customer. When they submit it with this mobile, email or GSTIN, the form is matched to this request${pre.card_code || pre.lead_id ? ' (and to the SAP customer / lead)' : ''}.</p>
    <div class="fg"><div class="f"><label>Company *</label><input id="iC" value="${esc(pre.company || '')}"></div><div class="f"><label>Contact person *</label><input id="iP" value="${esc(pre.contact_person || '')}"></div>
    <div class="f"><label>Mobile (WhatsApp) *</label><input id="iM" inputmode="tel" placeholder="10-digit mobile" value="${esc(pre.phone || '')}"></div><div class="f"><label>Email <span class="muted small">(not needed for WhatsApp only)</span></label><input id="iE" type="email" value="${esc(pre.email || '')}"></div></div>
    ${pre.card_code ? `<div class="banner info">For SAP customer ${esc(pre.card_code)}.</div>` : ''}
    ${sendChecks(pre.waOnly)}
    <div class="err" id="iErr"></div><div id="iOut"></div><div class="acts"><button class="btn sec" onclick="closeModal()">Close</button><button class="btn" id="iGo">Send</button></div>`);
  $('#iGo').onclick = async () => {
    const email = $('#iE').value.trim(), phone = $('#iM').value.trim(), se = $('#iSE').checked, sw = $('#iSW').checked;
    const miss = [['#iC', 'company'], ['#iP', 'contact person'], ['#iM', 'mobile'], ...(se || !sw ? [['#iE', 'email']] : [])].filter(([id]) => !$(id).value.trim());
    $$('#iC,#iP,#iM,#iE').forEach(i => i.style.borderColor = miss.some(([id]) => id === '#' + i.id) ? 'var(--bad)' : '');
    if (miss.length) { $('#iErr').textContent = 'Fill in the ' + miss.map(m => m[1]).join(', '); return; }
    if (phone.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '').length !== 10) { $('#iErr').textContent = 'Enter a 10-digit mobile number'; $('#iM').style.borderColor = 'var(--bad)'; return; }
    if ((se || !sw || email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { $('#iErr').textContent = 'Check the email address'; $('#iE').style.borderColor = 'var(--bad)'; return; }
    $('#iGo').disabled = true; $('#iGo').textContent = 'Sending…'; $('#iErr').textContent = '';
    try {
      const r = await api('/api/kyc', { action: 'invite', company: $('#iC').value, contact_person: $('#iP').value, phone, email, card_code: pre.card_code, lead_id: pre.lead_id,
        send_email: se && !!email, send_wa: sw && !!phone });
      const url = `${origin()}/kyc`;
      $('#iGo').remove();
      const skipped = [se && !email ? 'No email entered, so no email was sent.' : '', sw && !phone ? 'No mobile entered, so no WhatsApp was sent.' : ''].filter(Boolean);
      $('#iOut').innerHTML = `${sentList(r.sent)}${skipped.map(t => `<div class="banner warn" style="margin:8px 0 0">${t}</div>`).join('')}
        <div style="margin-top:12px">${shareBox(url, 'Ledger form link', kycText(url, r.company))}</div>`;
      refreshBadges();
    } catch (e) { $('#iErr').textContent = e.message; $('#iGo').disabled = false; $('#iGo').textContent = 'Send'; }
  };
}
function resendKyc(r, done) {
  const k = r.data || {};
  modal(`<h2>Send the form link again</h2>
    <div class="fg"><div class="f"><label>Mobile (WhatsApp)</label><input id="iM" value="${esc(k.phone || '')}"></div><div class="f"><label>Email</label><input id="iE" type="email" value="${esc(k.email || '')}"></div></div>
    ${sendChecks()}<div class="err" id="iErr"></div><div id="iOut"></div>
    <div class="acts"><button class="btn sec" id="iCl">Close</button><button class="btn" id="iGo">Send</button></div>`);
  $('#iCl').onclick = () => { closeModal(); done(); };
  $('#iGo').onclick = async () => {
    $('#iGo').disabled = true;
    try { const x = await api('/api/kyc', { action: 'resend', id: r.id, email: $('#iE').value, phone: $('#iM').value, send_email: $('#iSE').checked && !!$('#iE').value.trim(), send_wa: $('#iSW').checked && !!$('#iM').value.trim() });
      $('#iOut').innerHTML = sentList(x.sent) || '<div class="banner warn" style="margin:8px 0 0">Nothing sent — enter an email or a mobile number.</div>'; }
    catch (e) { $('#iErr').textContent = e.message; } finally { $('#iGo').disabled = false; }
  };
}
function importModal(title, help, run, done) {
  modal(`<h2>${esc(title)}</h2><p class="small muted">${esc(help)}</p><input type="file" id="imF" accept=".csv,.xlsx"><div class="err" id="imErr" style="margin-top:10px"></div>
    <pre id="imOut" class="small" style="white-space:pre-wrap;max-height:300px;overflow:auto"></pre><div class="acts"><button class="btn sec" id="imClose">Close</button><button class="btn" id="imGo">Import</button></div>`);
  $('#imClose').onclick = () => { closeModal(); done(); };
  $('#imGo').onclick = async () => {
    const f = $('#imF').files[0]; if (!f) { $('#imErr').textContent = 'Choose the file first'; return; }
    $('#imGo').disabled = true; $('#imOut').textContent = 'Importing…';
    try { const t = await readTable(f); $('#imOut').textContent = `${t.rows.length} rows read. ` + await run(t); }
    catch (e) { $('#imErr').textContent = e.message; $('#imOut').textContent = ''; }
    finally { $('#imGo').disabled = false; }
  };
}

/* ================================================================= FEEDBACK */
const FB_C = { new: ['New', ''], followup: ['Needs follow-up', 'bad'], closed: ['Closed', 'ok'] };
const fbStatusChip = s => `<span class="chip ${FB_C[s]?.[1] || ''}">${FB_C[s]?.[0] || esc(s)}</span>`;
const DISC = { eligible: ['Discount due', 'warn'], applied: ['Discount given', 'ok'], na: ['No discount', ''] };
const discChip = s => `<span class="chip ${DISC[s]?.[1] || ''}">${DISC[s]?.[0] || esc(s)}</span>`;
const DIV = ['#1b64be', '#84b9f3', '#d4d7dd', '#f0908f', '#dc3c3d'];   // 5 → 1 : blue = good, grey = neutral, red = poor
const FBF = { period: '90', slp: '', tab: 'analytics', st: 'followup', sort: 'qty', dir: -1, q: '' };
// Send the feedback form (link + QR, latest invoice filled in) by WhatsApp and email. pre: codes ticked at start.
function fbSendModal(rows, pre, done) {
  const sel = new Set(pre), one = pre.length === 1 ? rows.find(r => r.card_code === pre[0]) : null;
  const waOk = S.meta.whatsappReady, emOk = S.meta.emailReady;
  const contact = r => ({ mob: [r.mobile, r.phone].find(p => String(p || '').replace(/\D/g, '').length >= 10) || '', em: r.email || '' });
  modal(`<h2>${one ? 'Send feedback form' : 'Send feedback forms'}</h2>
    <p class="small muted" style="margin-top:-8px">Sends each company the feedback form link and QR code by WhatsApp and by email from info@bharatsteels.in, with their latest invoice number already filled in.</p>
    ${one ? `<div class="card" style="margin:0 0 10px;padding:12px 14px"><b>${esc(one.name)}</b> <span class="muted small">${esc(one.card_code)}</span>
        <div style="margin-top:4px">Latest invoice <b>${esc(one.last_inv || '—')}</b> (${fdate(one.last_date)}) · ${mt(one.qty)} in this period</div>
        <div class="small muted" style="margin-top:4px">💬 ${esc(contact(one).mob || 'no mobile')} · ✉️ ${esc(contact(one).em || 'no email')}</div>
        ${one.last_request ? `<div class="small" style="margin-top:4px;color:var(--warn)">Already sent on ${fdate(one.last_request.sent_at)}</div>` : ''}</div>`
      : `<div class="toolbar" style="margin:0 0 6px"><input type="search" id="fq" placeholder="Search company"><label class="small nowrap"><input type="checkbox" id="fNotSent"> Not sent in last 30 days</label><button class="btn sm sec" id="fAll">Select all shown</button><button class="btn sm sec" id="fNone">Clear</button><span class="sp"></span><b id="fCount"></b></div>
        <div class="tw" style="max-height:340px"><table id="fList"></table></div>`}
    <div class="f" style="margin-top:10px"><label>Send by</label>
      <label style="display:inline-block;margin-right:18px;font-weight:500;color:var(--ink)"><input type="checkbox" id="fWA" ${waOk ? 'checked' : 'disabled'}> WhatsApp${waOk ? '' : ' (WATI not set up)'}</label>
      <label style="display:inline-block;font-weight:500;color:var(--ink)"><input type="checkbox" id="fEM" ${emOk ? 'checked' : 'disabled'}> Email${emOk ? '' : ' (SMTP not set up)'}</label></div>
    <div class="err" id="fErr"></div><div id="fOut"></div>
    <div class="acts"><button class="btn sec" onclick="closeModal()">Close</button><button class="btn" id="fGo">Send</button></div>`, one ? '' : 'wide');
  const list = () => {
    if (one) return;
    const q = norm($('#fq').value).trim(), ns = $('#fNotSent').checked, cut = addDays(today(), -30);
    const shown = rows.filter(r => (!q || norm(r.name).includes(q) || norm(r.card_code).includes(q)) && (!ns || !r.last_request || d10(r.last_request.sent_at) < cut));
    $('#fList').innerHTML = `<tr><th></th><th>Company</th><th class="n">Quantity</th><th>Latest invoice</th><th>Mobile / email</th><th>Last sent</th></tr>` + shown.map(r => { const c = contact(r); return `<tr>
      <td><input type="checkbox" data-fc="${esc(r.card_code)}" ${sel.has(r.card_code) ? 'checked' : ''} ${c.mob || c.em ? '' : 'disabled'}></td>
      <td><b>${esc(r.name)}</b><div class="small muted">${esc(r.card_code)} · ${esc(r.slp_name || r.inv_slp || '')}</div></td><td class="n">${mt(r.qty)}</td>
      <td class="small">${esc(r.last_inv || '')}<div class="muted">${fdate(r.last_date)}</div></td>
      <td class="small">${c.mob ? '💬 ' + esc(c.mob) : '<span class="muted">no mobile</span>'}<br>${c.em ? '✉️ ' + esc(c.em) : '<span class="muted">no email</span>'}</td>
      <td class="small">${r.last_request ? fdate(r.last_request.sent_at) : '—'}</td></tr>`; }).join('');
    $$('[data-fc]').forEach(c => c.onchange = () => { c.checked ? sel.add(c.dataset.fc) : sel.delete(c.dataset.fc); count(); });
    $('#fAll').onclick = () => { shown.forEach(r => { const c = contact(r); if (c.mob || c.em) sel.add(r.card_code); }); list(); };
    count();
  };
  const count = () => { if (!one) $('#fCount').textContent = `${sel.size} selected`; };
  if (!one) { $('#fq').oninput = list; $('#fNotSent').onchange = list; $('#fNone').onclick = () => { sel.clear(); list(); }; list(); }
  $('#fGo').onclick = async () => {
    const wa = $('#fWA').checked, em = $('#fEM').checked;
    if (!sel.size) { $('#fErr').textContent = 'Select at least one company'; return; }
    if (!wa && !em) { $('#fErr').textContent = 'Tick WhatsApp or Email'; return; }
    if (sel.size > 1 && !confirm(`Send the feedback form to ${sel.size} companies?`)) return;
    $('#fGo').disabled = true; $('#fGo').textContent = `Sending to ${sel.size}…`; $('#fErr').textContent = '';
    try {
      const r = await api('/api/feedback', { action: 'send', codes: [...sel], whatsapp: wa, email: em });
      const okN = r.results.filter(x => x.ok).length;
      $('#fGo').remove();
      $('#fOut').innerHTML = `<div class="banner ${okN === r.results.length ? 'ok' : okN ? 'warn' : 'bad'}" style="margin:8px 0">Sent to ${okN} of ${r.results.length} compan${r.results.length === 1 ? 'y' : 'ies'}.</div>
        <div class="tw" style="max-height:260px"><table class="small">${r.results.map(x => `<tr><td><b>${esc(x.company || x.code)}</b>${x.invoice ? `<div class="muted">invoice ${esc(x.invoice)}</div>` : ''}</td>
          <td>${x.message ? `<span style="color:var(--bad)">${esc(x.message)}</span>` : [x.wa, x.email].filter(Boolean).map(m => `<div style="color:${m.ok ? 'var(--ok)' : 'var(--bad)'}">${m.ok ? '✓' : '✗'} ${esc(m.message)}</div>`).join('')}</td></tr>`).join('')}</table></div>`;
      done && done();
    } catch (e) { $('#fErr').textContent = e.message; $('#fGo').disabled = false; $('#fGo').textContent = 'Send'; }
  };
}
// Sales Trainer (trainer.bharatsteels.in), BSC side only. Opened through the group hub so it signs in automatically;
// the direct link is the fallback (Emp No + password there).
const TRAINER = 'https://trainer.bharatsteels.in';
const trainerUrl = (path, viaHub = true) => viaHub ? `${(S.hub || 'https://app.thebharatsteelgroup.com').replace(/\/+$/, '')}/launch/sales-trainer?next=${encodeURIComponent(path)}` : TRAINER + path;
const trainerCard = () => `<div class="card" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
  <div style="font-size:30px">🎧</div>
  <div style="flex:1;min-width:240px"><b>Sales Calls Insights — Bharat Steel</b><div class="small muted">From BSC sales-call recordings: what customers say about price, products and service, and coaching for the sales team. Opens the Sales Trainer app (BSC only).</div></div>
  <a class="btn" target="_blank" rel="noopener" href="${esc(trainerUrl('/insights.html?c=bsc'))}">Customer Insights ↗</a>
  <a class="btn sec" target="_blank" rel="noopener" href="${esc(trainerUrl('/trainer.html?c=bsc'))}">Sales Trainer ↗</a>
  <a class="small" target="_blank" rel="noopener" href="${esc(trainerUrl('/insights.html?c=bsc', false))}" title="If the portal link does not open it, sign in with your Emp No here">direct link</a></div>`;
async function viewFeedback() {
  loading();
  const d = await api('/api/feedback', { action: 'list' }); S.cache.fb = d;
  const Q = d.questions;
  const fyStart = (() => { const t = today(); const y = +t.slice(0, 4) - (+t.slice(5, 7) < 4 ? 1 : 0); return `${y}-04-01`; })();
  const from = FBF.period === 'all' ? '0000' : FBF.period === 'fy' ? fyStart : addDays(today(), -+FBF.period);
  const slps = [...new Set(d.rows.map(r => r.slp_name || r.cust_slp).filter(Boolean))].sort();
  const rows = d.rows.filter(r => d10(r.created_at) >= from && (!FBF.slp || (r.slp_name || r.cust_slp) === FBF.slp));
  const answers = rows.flatMap(r => Q.map(q => r[q.key]).filter(v => v != null));
  const avg = rows.length ? rows.reduce((a, r) => a + num(r.score), 0) / rows.length : null;
  const csat = answers.length ? Math.round((100 * answers.filter(v => v >= 4).length) / answers.length) : null;
  const lowN = rows.filter(r => Q.some(q => r[q.key] != null && r[q.key] <= d.lowScore)).length;
  const linked = rows.filter(r => r.card_code).length;
  const open = d.rows.filter(r => r.status === 'followup'), discDue = d.rows.filter(r => r.discount === 'eligible');
  $('#main').innerHTML = `<h1 class="pg">Customer feedback</h1><p class="pgsub">Responses to the feedback form, matched to the SAP invoice and customer.</p>
    <div class="card">${shareBox(origin() + '/feedback', 'Public feedback form link', fbText())}<p class="small muted" style="margin:10px 0 0">Tip: add <code>?inv=INVOICE-NO</code> to the link (the customer page does this for you) so the invoice number is filled in. Put the QR on invoices / delivery challans.</p></div>
    ${trainerCard()}
    <div class="toolbar"><div class="seg">${[['customers', 'Customer list'], ['analytics', 'Analytics'], ['responses', 'Responses']].map(([k, l]) => `<button data-tab="${k}" class="${FBF.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <select id="fbP">${opts([['30', 'Last 30 days'], ['90', 'Last 90 days'], ['180', 'Last 6 months'], ['365', 'Last 12 months'], ['fy', 'This financial year'], ['all', 'All time']], FBF.period, null)}</select>
      <select id="fbS">${opts(slps, FBF.slp, 'All salespersons')}</select><span class="sp"></span>
      ${canEdit() ? '<button class="btn" id="fbSend">📨 Send feedback</button><button class="btn sec" id="fbRel">Re-match invoices</button><button class="btn sec" id="fbImp">Import Microsoft Forms</button>' : ''}<button class="btn sec" id="fbTest">🧪 Test &amp; log</button><button class="btn sec" id="fbXl">Export Excel</button></div>
    <div id="fbBody"></div>`;
  $$('[data-tab]').forEach(b => b.onclick = () => { FBF.tab = b.dataset.tab; viewFeedback(); });
  $('#fbP').onchange = e => { FBF.period = e.target.value; viewFeedback(); };
  $('#fbS').onchange = e => { FBF.slp = e.target.value; viewFeedback(); };
  let custRows = null;
  const loadCust = async () => { if (!custRows) custRows = (await api('/api/feedback', { action: 'customers', from: from === '0000' ? '2000-01-01' : from })).rows.filter(r => !FBF.slp || (r.slp_name || r.inv_slp) === FBF.slp); return custRows; };
  $('#fbTest').onclick = () => msgTestModal('feedback');
  if ($('#fbSend')) $('#fbSend').onclick = async () => fbSendModal(await loadCust(), [], () => { custRows = null; if (FBF.tab === 'customers') viewFeedback(); });
  if ($('#fbRel')) $('#fbRel').onclick = async () => { const r = await api('/api/feedback', { action: 'relink' }); toast(`${r.linked} of ${r.checked} unmatched responses matched to SAP`); viewFeedback(); };
  if ($('#fbImp')) $('#fbImp').onclick = () => importModal('Import Microsoft Forms responses', 'In Microsoft Forms open the form → Responses → Open results in Excel, save it, and upload the .xlsx here. Already-imported rows are skipped. Imported responses older than 90 days are marked “no discount”.', async t => {
    const r = await api('/api/feedback', { action: 'import', headers: t.headers, rows: t.rows }); return `${r.added} added, ${r.skipped} skipped.`; }, viewFeedback);
  $('#fbXl').onclick = () => downloadXlsx(`BSC-feedback-${today()}.xlsx`, 'Feedback', [
    { h: 'Date', k: 'created_at', fmt: 'date', w: 12 }, { h: 'Invoice No.', k: 'invoice_no', w: 16 }, { h: 'SAP Code', k: 'card_code', w: 11 }, { h: 'Customer', v: r => r.sap_name || r.customer_name, w: 32 },
    { h: 'Salesperson', v: r => r.slp_name || r.cust_slp, w: 14 }, { h: 'Segment', k: 'segment', w: 18 }, ...Q.map(q => ({ h: q.short + ' (1–5)', k: q.key, fmt: 'num', w: 12 })),
    { h: 'Average', k: 'score', fmt: 'num', w: 9 }, { h: 'Comment', k: 'comment', w: 40 }, { h: 'Status', v: r => FB_C[r.status]?.[0], w: 14 }, { h: 'Action taken', k: 'action_note', w: 30 },
    { h: 'Discount', v: r => DISC[r.discount]?.[0], w: 13 }, { h: 'Discount note', k: 'discount_note', w: 24 }, { h: 'Source', k: 'source', w: 8 }], rows, `Bharat Steel (Chennai) Pvt. Ltd. — Customer feedback — ${fdate(today())}`);

  if (FBF.tab === 'customers') {
    const all = await loadCust();
    const cols = [['name', 'Customer'], ['slp', 'Salesperson'], ['invoices', 'Invoices', 1], ['qty', 'Quantity', 1], ['value', 'Value (ex-GST)', 1], ['last_date', 'Last invoice'], ['last_feedback', 'Last feedback'], ['req', 'Feedback sent']];
    const key = { name: r => r.name || r.card_code, slp: r => r.slp_name || r.inv_slp || '', invoices: r => r.invoices, qty: r => r.qty, value: r => r.value, last_date: r => r.last_date || '',
      last_feedback: r => r.last_feedback || '', req: r => r.last_request?.sent_at || '' };
    const drawCust = () => {
      const q = norm(FBF.q).trim(), k = key[FBF.sort] || key.qty;
      const list = all.filter(r => !q || [r.name, r.card_code, r.slp_name, r.last_inv].some(v => norm(v).includes(q)))
        .sort((a, b) => { const x = k(a), y = k(b); return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * FBF.dir; });
      const tq = list.reduce((a, r) => a + r.qty, 0);
      $('#fbCust').innerHTML = `<div class="tw">${list.length ? `<table><tr>${cols.map(([c, l, n]) => `<th class="${n ? 'n ' : ''}sortable" data-srt="${c}" style="cursor:pointer;user-select:none">${l}${FBF.sort === c ? (FBF.dir < 0 ? ' ▼' : ' ▲') : ' <span class="muted">↕</span>'}</th>`).join('')}<th>Send feedback</th></tr>
        ${list.map(r => { const rq = r.last_request; return `<tr><td><a href="#/c/${encodeURIComponent(r.card_code)}"><b>${esc(r.name || r.card_code)}</b></a><div class="small muted">${esc(r.card_code)}</div></td>
          <td>${esc(r.slp_name || r.inv_slp || '')}</td><td class="n">${r.invoices}</td><td class="n b">${mt(r.qty)}</td><td class="n">${inrShort(r.value)}</td>
          <td class="nowrap">${fdate(r.last_date)}<div class="small muted">${esc(r.last_inv || '')}</div></td>
          <td class="nowrap">${r.last_feedback ? `${fdate(r.last_feedback)}<div class="small muted">score ${num(r.last_score).toFixed(1)}</div>` : '<span class="muted">—</span>'}</td>
          <td class="nowrap small">${rq ? `<span data-tip="${esc(`By ${rq.sent_by || ''}<br>WhatsApp: ${rq.wa_ok == null ? 'not sent' : rq.wa_ok ? 'sent' : 'failed'}<br>Email: ${rq.email_ok == null ? 'not sent' : rq.email_ok ? 'sent' : 'failed'}`)}">${fdate(rq.sent_at)} ${rq.wa_ok ? '💬' : ''}${rq.email_ok ? '✉️' : ''}${rq.wa_ok === false || rq.email_ok === false ? ' ⚠️' : ''}</span>` : '<span class="muted">—</span>'}</td>
          <td>${canEdit() ? `<button class="btn sm" data-fbsend="${esc(r.card_code)}">📨 Send</button>` : ''}</td></tr>`; }).join('')}
        <tr style="font-weight:600;background:#f8fafc"><td>Total (${list.length} customers)</td><td></td><td class="n">${list.reduce((a, r) => a + r.invoices, 0)}</td><td class="n">${mt(tq)}</td><td class="n">${inrShort(list.reduce((a, r) => a + r.value, 0))}</td><td colspan="4"></td></tr></table>`
        : '<div class="empty">No customers invoiced in this period.</div>'}</div>`;
      $$('[data-srt]').forEach(th => th.onclick = () => { const c = th.dataset.srt; if (FBF.sort === c) FBF.dir = -FBF.dir; else { FBF.sort = c; FBF.dir = ['name', 'slp'].includes(c) ? 1 : -1; } drawCust(); });
      $$('[data-fbsend]').forEach(b => b.onclick = () => fbSendModal(all, [b.dataset.fbsend], () => { custRows = null; viewFeedback(); }));
    };
    $('#fbBody').innerHTML = `<div class="toolbar"><input type="search" id="fbCq" placeholder="Search customer, code, invoice" value="${esc(FBF.q)}"><span class="sp"></span><span class="small muted">Customers invoiced in the selected period · click a column heading to sort</span></div><div id="fbCust"></div>`;
    $('#fbCq').oninput = e => { FBF.q = e.target.value; drawCust(); };
    drawCust();
    return;
  }
  if (FBF.tab === 'responses') {
    const list = FBF.st === 'all' ? d.rows : FBF.st === 'disc' ? discDue : FBF.st === 'unlinked' ? d.rows.filter(r => !r.card_code) : open;
    $('#fbBody').innerHTML = `<div class="toolbar"><div class="seg">${[['followup', `Needs follow-up (${open.length})`], ['disc', `Discount due (${discDue.length})`], ['unlinked', `Not matched to SAP (${d.rows.filter(r => !r.card_code).length})`], ['all', `All (${d.rows.length})`]].map(([k, l]) => `<button data-st="${k}" class="${FBF.st === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="tw">${list.length ? `<table><tr><th>Date</th><th>Customer</th><th>Invoice</th>${Q.map(q => `<th class="n" title="${esc(q.text)}">${esc(q.short)}</th>`).join('')}<th class="n">Avg</th><th>Comment</th><th>Status</th><th>Discount</th></tr>
      ${list.map(r => `<tr class="click" data-fb="${r.id}"><td class="nowrap">${fdate(r.created_at)}</td><td>${r.card_code ? `<b>${esc(r.sap_name || r.customer_name)}</b><div class="small muted">${esc(r.card_code)} · ${esc(r.slp_name || r.cust_slp || '')}</div>` : '<span class="chip warn">Not matched</span>'}</td>
        <td>${esc(r.invoice_no || '—')}${r.invoice_qty ? `<div class="small muted">${mt(r.invoice_qty)}</div>` : ''}</td>${Q.map(q => `<td class="n" style="${r[q.key] != null && r[q.key] <= d.lowScore ? 'color:var(--bad);font-weight:700' : ''}">${r[q.key] ?? '—'}</td>`).join('')}
        <td class="n b">${num(r.score).toFixed(2)}</td><td style="max-width:260px">${fbComment(r)}</td><td>${fbStatusChip(r.status)}</td><td>${discChip(r.discount)}</td></tr>`).join('')}</table>` : '<div class="empty">Nothing here.</div>'}</div>`;
    $$('[data-st]').forEach(b => b.onclick = () => { FBF.st = b.dataset.st; viewFeedback(); });
    $$('[data-fb]').forEach(r => r.onclick = () => feedbackModal(+r.dataset.fb, viewFeedback));
    return;
  }
  // ---- analytics ----
  const qStats = Q.map(q => { const v = rows.map(r => r[q.key]).filter(x => x != null); const dist = [5, 4, 3, 2, 1].map(s => v.filter(x => x === s).length);
    return { q, n: v.length, avg: v.length ? v.reduce((a, x) => a + x, 0) / v.length : null, dist }; });
  const months = lastN(12);
  const byM = Object.fromEntries(months.map(m => [m, d.rows.filter(r => String(r.created_at).slice(0, 7) === m && (!FBF.slp || (r.slp_name || r.cust_slp) === FBF.slp))]));
  const group = key => { const g = {}; for (const r of rows) { const k = key(r) || '—'; (g[k] = g[k] || []).push(r); } return Object.entries(g).map(([k, v]) => ({ k, n: v.length, avg: v.reduce((a, r) => a + num(r.score), 0) / v.length, low: v.filter(r => Q.some(q => r[q.key] != null && r[q.key] <= d.lowScore)).length })).sort((a, b) => b.n - a.n); };
  const gTable = (title, list) => `<div class="card"><h2>${title}</h2>${list.length ? `<table><tr><th></th><th class="n">Responses</th><th class="n">Avg score</th><th class="n">With a low rating</th></tr>${list.slice(0, 12).map(x => `<tr><td>${esc(x.k)}</td><td class="n">${x.n}</td><td class="n b">${x.avg.toFixed(2)}</td><td class="n" style="${x.low ? 'color:var(--bad)' : ''}">${x.low}</td></tr>`).join('')}</table>` : '<div class="muted small">No data</div>'}</div>`;
  const best = qStats.filter(s => s.avg != null).sort((a, b) => b.avg - a.avg);
  $('#fbBody').innerHTML = rows.length ? `
    <div class="kpis"><div class="kpi"><div class="l">Responses</div><div class="v">${rows.length}</div><div class="s">${linked} matched to SAP invoices</div></div>
      <div class="kpi"><div class="l">Average score</div><div class="v">${avg.toFixed(2)}<span class="muted" style="font-size:14px"> / 5</span></div><div class="s">all answers, 5 = best</div></div>
      <div class="kpi"><div class="l">Satisfaction (CSAT)</div><div class="v">${csat}%</div><div class="s">answers in the top two options</div></div>
      <div class="kpi ${lowN ? 'alert' : ''}"><div class="l">Responses with a low rating</div><div class="v">${lowN}</div><div class="s">any answer scored ${d.lowScore} or below</div></div>
      <a class="kpi ${open.length ? 'alert' : ''}" href="#/feedback" id="kOpen"><div class="l">Open issues (all time)</div><div class="v">${open.length}</div><div class="s">waiting for follow-up</div></a>
      <a class="kpi" href="#/feedback" id="kDisc"><div class="l">Discounts due</div><div class="v">${discDue.length}</div><div class="s">Rs.${d.discountPerTon}/ton on next purchase</div></a></div>
    <div class="row"><div class="card" style="flex:1.3"><h2>Score by question <small>average, 1–5</small></h2>
      ${qStats.map(s => `<div class="qbar"><div>${esc(s.q.short)}${s.q.required ? '' : ' <span class="small muted">(optional)</span>'}</div>
        <div class="stack" style="height:18px">${s.dist.map((n, i) => n ? `<span style="width:${(100 * n) / s.n}%;background:${DIV[i]}" data-tip="<b>${esc(s.q.short)}</b><br>${esc(s.q.options[i])}: ${n} (${Math.round((100 * n) / s.n)}%)"></span>` : '').join('')}</div>
        <div class="s">${s.avg != null ? s.avg.toFixed(2) : '—'}</div></div>`).join('')}
      <div class="lg">${['Top option (5)', '4', 'Middle (3)', '2', 'Lowest option (1)'].map((l, i) => `<span><i style="background:${DIV[i]}"></i>${l}</span>`).join('')}</div>
      ${best.length > 1 ? `<p class="small muted" style="margin:12px 0 0">Strongest: <b>${esc(best[0].q.short)}</b> (${best[0].avg.toFixed(2)}). Weakest: <b>${esc(best[best.length - 1].q.short)}</b> (${best[best.length - 1].avg.toFixed(2)}).</p>` : ''}</div>
      <div class="card"><h2>Responses per month <small>last 12 months</small></h2>${barChart(months.map(m => ({ label: ym(m), value: byM[m].length, tip: `<b>${ym(m)}</b><br>${byM[m].length} responses` })), { h: 170, fmt: v => String(Math.round(v)) })}
        <h2 style="margin-top:14px">Average score per month</h2>${lineChart(months.map(m => ({ label: ym(m), value: byM[m].length ? byM[m].reduce((a, r) => a + num(r.score), 0) / byM[m].length : null, tip: `<b>${ym(m)}</b><br>${byM[m].length ? (byM[m].reduce((a, r) => a + num(r.score), 0) / byM[m].length).toFixed(2) + ' average · ' + byM[m].length + ' responses' : 'No responses'}` })), { h: 170 })}</div></div>
    <div class="row">${gTable('By salesperson', group(r => r.slp_name || r.cust_slp))}${gTable('By industry segment', group(r => r.segment))}</div>
    <div class="card"><h2>Latest comments</h2>${rows.filter(r => r.comment).slice(0, 15).map(r => `<div style="padding:8px 0;border-bottom:1px solid var(--line)"><span class="chip ${num(r.score) < 3 ? 'bad' : num(r.score) < 4 ? 'warn' : 'ok'}">${num(r.score).toFixed(1)}</span> ${fbComment(r)} <span class="small muted">— ${esc(r.sap_name || r.customer_name || r.company_name || 'not matched')}, ${fdate(r.created_at)}</span></div>`).join('') || '<div class="muted small">No comments in this period.</div>'}</div>`
    : '<div class="card empty">No responses in this period.</div>';
  if ($('#kOpen')) $('#kOpen').onclick = e => { e.preventDefault(); FBF.tab = 'responses'; FBF.st = 'followup'; viewFeedback(); };
  if ($('#kDisc')) $('#kDisc').onclick = e => { e.preventDefault(); FBF.tab = 'responses'; FBF.st = 'disc'; viewFeedback(); };
}
async function feedbackModal(id, done) {
  const d = S.cache.fb && S.cache.fb.rows.find(r => r.id === id) ? S.cache.fb : (S.cache.fb = await api('/api/feedback', { action: 'list' }));
  const r = d.rows.find(x => x.id === id); if (!r) return;
  const ed = canEdit(), M = S.meta;
  modal(`<h2>Feedback · ${fdate(r.created_at)} ${fbStatusChip(r.status)}</h2>
    <dl class="kv"><dt>Customer</dt><dd>${r.card_code ? `<a href="#/c/${encodeURIComponent(r.card_code)}">${esc(r.sap_name || r.customer_name)}</a> (${esc(r.card_code)})` : '<span class="chip warn">Not matched to SAP</span>'}</dd>
      <dt>Invoice</dt><dd>${esc(r.invoice_no || '—')}${r.invoice_date ? ` · ${fdate(r.invoice_date)}` : ''}${r.invoice_qty ? ` · ${mt(r.invoice_qty)}` : ''}${r.slp_name ? ` · ${esc(r.slp_name)}` : ''}</dd>
      ${d.questions.map(q => `<dt>${esc(q.short)}</dt><dd><b style="${r[q.key] != null && r[q.key] <= d.lowScore ? 'color:var(--bad)' : ''}">${esc(r.answers?.[q.key] || '—')}</b>${r[q.key] != null ? ` <span class="muted">(${r[q.key]}/5)</span>` : ''}</dd>`).join('')}
      <dt>Filled by</dt><dd>${esc([r.contact_name, r.company_name].filter(Boolean).join(', ') || '—')}${r.form_lang ? ` <span class="small muted">(form in ${esc(r.form_lang)})</span>` : ''}</dd>
      <dt>Comment</dt><dd>${r.comment ? fbComment(r) : '—'}</dd><dt>Source</dt><dd>${esc(r.source)}</dd></dl>
    ${ed ? `<hr style="border:0;border-top:1px solid var(--line);margin:14px 0"><div class="fg">
      <div class="f"><label>Status</label><select id="fSt">${opts(Object.entries(FB_C).map(([k, v]) => [k, v[0]]), r.status, null)}</select></div>
      <div class="f"><label>Assigned to</label><select id="fAs">${opts(M.staff.map(s => [s.email, s.name || s.email]), r.assigned_to, '—')}</select></div>
      <div class="f"><label>Discount (Rs.${d.discountPerTon}/ton)</label><select id="fDi">${opts(Object.entries(DISC).map(([k, v]) => [k, v[0]]), r.discount, null)}</select></div>
      <div class="f"><label>SAP customer code</label><input id="fCc" value="${esc(r.card_code || '')}"></div></div>
      <div class="f"><label>Action taken</label><textarea id="fAn" rows="3" placeholder="What was done about this feedback">${esc(r.action_note || '')}</textarea></div>
      <div class="f"><label>Discount note</label><input id="fDn" value="${esc(r.discount_note || '')}" placeholder="e.g. Given on invoice BSC/25-26/24311"></div>` : `<dl class="kv"><dt>Action</dt><dd>${esc(r.action_note || '—')}</dd><dt>Discount</dt><dd>${discChip(r.discount)} ${esc(r.discount_note || '')}</dd></dl>`}
    <div class="err" id="fErr"></div>
    <div class="acts">${isAdmin() ? '<button class="btn danger" id="fDel">Delete</button>' : ''}<span class="sp"></span><button class="btn sec" onclick="closeModal()">Close</button>${ed ? '<button class="btn" id="fGo">Save</button>' : ''}</div>`, 'wide');
  if ($('#fDel')) $('#fDel').onclick = async () => { if (confirm('Delete this response?')) { await api('/api/feedback', { action: 'delete', id }); S.cache.fb = null; closeModal(); done(); } };
  if ($('#fGo')) $('#fGo').onclick = async () => {
    try { await api('/api/feedback', { action: 'update', id, status: $('#fSt').value, assigned_to: $('#fAs').value, discount: $('#fDi').value, card_code: $('#fCc').value.trim(), action_note: $('#fAn').value, discount_note: $('#fDn').value });
      S.cache.fb = null; closeModal(); toast('Saved'); refreshBadges(); done(); }
    catch (e) { $('#fErr').textContent = e.message; }
  };
}

/* ================================================================= ADMIN */
let ADtab = 'users';
async function viewAdmin() {
  if (!isAdmin()) { $('#main').innerHTML = '<div class="banner bad">Admins only.</div>'; return; }
  loading();
  const [u, c] = await Promise.all([api('/api/users', { action: 'list' }), api('/api/users', { action: 'config' })]);
  const cfg = c.config, slpOpts = u.slps.map(s => [s.slp_code, `${s.slp_name || 'Code ' + s.slp_code} (${s.customers})`]);
  $('#main').innerHTML = `<h1 class="pg">Admin</h1><div class="tabs">${[['users', 'Users'], ['settings', 'Settings'], ['wati', 'WATI (WhatsApp)'], ['web', 'Website & Google Ads'], ['quote', 'Quotation'], ['weights', 'SAP item weights'], ['dlog', 'Delivery log'], ['outside', 'Quotes outside CRM'], ['hist', 'Mail history'], ['log', 'Activity log']].map(([k, l]) => `<button data-ad="${k}" class="${ADtab === k ? 'on' : ''}">${l}</button>`).join('')}</div><div id="adb"></div>`;
  $$('[data-ad]').forEach(b => b.onclick = () => { ADtab = b.dataset.ad; viewAdmin(); });
  if (ADtab === 'hist') return adminHist();
  if (ADtab === 'outside') {   // quotations staff sent straight from Outlook instead of through the CRM (found in their Sent Items)
    const F = S.oqF || (S.oqF = { from: '', to: '', staff: '', show: 'open' });
    const load = async () => {
      $('#adb').innerHTML = '<div class="empty">Loading…</div>';
      const d = await api('/api/crm', { action: 'outside_list', from: F.from, to: F.to }); F.from = d.from; F.to = d.to;
      const SN = Object.fromEntries((d.staff || []).map(u => [String(u.k).toLowerCase(), u.name])), nm = e => e ? (SN[String(e).toLowerCase()] || staffName(e)) : 'info@ — salesperson not known';
      d.rows.forEach(r => { r.staff0 = r.staff; r.staff = r.who || ''; });   // info@ mails put against the salesperson behind them
      const rows = d.rows.filter(r => (!F.staff || (r.staff || '').toLowerCase() === F.staff.toLowerCase()) && (F.show === 'all' || (F.show === 'open' ? r.status !== 'not_quote' : r.status === F.show)));
      const real = d.rows.filter(r => r.status !== 'not_quote');
      const per = {}; real.forEach(r => { const k = r.staff || ''; (per[k] = per[k] || { out: 0, made: 0 }).out++; if (r.crm_quote_id) per[k].made++; });
      const P = k => (per[k = String(k || '').toLowerCase()] = per[k] || { out: 0, made: 0 });
      Object.keys(per).forEach(k => { const v = per[k]; delete per[k]; Object.assign(P(k), v); });
      d.via.forEach(v => { P(v.staff).via = v.n; }); (d.enq || []).forEach(v => { P(v.staff).enq = v.n; }); (d.made || []).forEach(v => { Object.assign(P(v.staff), { qm: v.n, revs: v.revs, pi: v.pi }); });
      const perRows = Object.entries(per).filter(([k, v]) => v.enq || v.qm || v.via || v.out).sort((a, b) => ((b[1].enq || 0) + (b[1].qm || 0)) - ((a[1].enq || 0) + (a[1].qm || 0)) || (b[1].out - a[1].out));
      const SER = [['enq', 'Enquiries', '#0A2B66'], ['qm', 'Quotations made', '#2E7DD1'], ['via', 'Sent through CRM', '#1E9E6A'], ['out', 'Sent outside CRM', '#D9822B']];
      const mx = Math.max(1, ...perRows.flatMap(([, v]) => SER.map(([f]) => v[f] || 0)));
      const H = 180, chart = perRows.length ? `<div class="card" style="margin-top:10px;padding:14px 16px">
          <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:8px">${SER.map(([, l, c]) => `<span class="small"><span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${c};vertical-align:-2px;margin-right:5px"></span>${l}</span>`).join('')}</div>
          <div style="overflow-x:auto"><div style="display:flex;align-items:flex-end;gap:18px;min-width:${perRows.length * 92}px;border-bottom:1px solid #cfd7e3;padding:16px 4px 0">
            ${perRows.map(([k, v]) => `<div style="flex:1;min-width:74px;display:flex;align-items:flex-end;justify-content:center;gap:3px;height:${H + 16}px">
              ${SER.map(([f, l, c]) => `<div title="${esc(nm(k))} — ${l}: ${v[f] || 0}" style="width:14px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%">
                <span style="font-size:10px;color:#334;line-height:14px">${v[f] || ''}</span><div style="width:100%;background:${c};border-radius:4px 4px 0 0;height:${Math.round((v[f] || 0) / mx * H)}px;min-height:${v[f] ? 2 : 0}px"></div></div>`).join('')}</div>`).join('')}</div>
            <div style="display:flex;gap:18px;min-width:${perRows.length * 92}px;padding:6px 4px 0">${perRows.map(([k]) => `<div class="small" style="flex:1;min-width:74px;text-align:center;line-height:1.2;word-break:break-word">${esc(nm(k))}</div>`).join('')}</div></div></div>` : '';
      const bad = d.boxes.filter(b => b.ok === false);
      $('#adb').innerHTML = `<p class="small muted">The CRM sends every quotation from info@ and logs it. A price offer found in info@'s <b>Sent Items</b> that the CRM did not send was mailed by hand from Outlook, outside the CRM; it is shown under the salesperson behind it. Counted from <b>1 Dec 2026</b>; checked every 15 minutes; Claude confirms each one is really a quotation. Personal mailboxes and WhatsApp from personal phones cannot be seen.</p>
        <div class="kpis"><div class="kpi"><div class="l">Sent outside the CRM</div><div class="v">${real.length}</div><div class="s">${fdate(d.from)} – ${fdate(d.to)}</div></div>
          <div class="kpi"><div class="l">Not in the CRM at all</div><div class="v">${real.filter(r => !r.crm_quote_id).length}</div><div class="s">no CRM quotation for it</div></div>
          <div class="kpi"><div class="l">Made in CRM, mailed by hand</div><div class="v">${real.filter(r => r.crm_quote_id).length}</div><div class="s">PDF downloaded and sent from Outlook</div></div>
          <div class="kpi"><div class="l">Sent through the CRM</div><div class="v">${d.via.reduce((a, v) => a + v.n, 0)}</div><div class="s">same period</div></div></div>

        <h3 style="margin:14px 0 6px">By salesperson</h3>
        <div class="tw"><table><tr><th>Salesperson</th><th class="n">Enquiries</th><th class="n" title="Each quotation once; its revisions and proforma invoices shown below the number">Quotations made</th><th class="n">Sent through CRM</th><th class="n">Sent outside CRM</th><th class="n">of which not in CRM</th><th class="n">% outside</th></tr>
          ${perRows.map(([k, v]) => { const t = (v.via || 0) + v.out; return `<tr class="click" data-st="${esc(k)}"><td>${esc(nm(k))}</td><td class="n">${v.enq || 0}</td><td class="n">${v.qm || 0}${v.revs || v.pi ? `<div class="small muted">${[v.revs ? '+' + v.revs + ' revision' + (v.revs > 1 ? 's' : '') : '', v.pi ? '+' + v.pi + ' PI' : ''].filter(Boolean).join(' · ')}</div>` : ''}</td><td class="n">${v.via || 0}</td><td class="n"><b>${v.out}</b></td><td class="n">${v.out - v.made}</td><td class="n">${t ? Math.round(v.out * 100 / t) + '%' : '—'}</td></tr>`; }).join('') || '<tr><td colspan="7" class="muted">Nothing in this period</td></tr>'}</table></div>
        ${chart}
        <div class="toolbar" style="margin-top:14px"><input type="date" id="oqF" value="${F.from}"> <span class="muted small">to</span> <input type="date" id="oqT" value="${F.to}">
          <select id="oqS">${opts([['', 'Everyone'], ...[...new Set(d.rows.map(r => r.staff || ''))].map(k => [k, nm(k)])], F.staff, null)}</select>
          <select id="oqV">${opts([['open', 'To review + reviewed'], ['new', 'To review'], ['reviewed', 'Reviewed'], ['not_quote', 'Marked not a quotation'], ['all', 'All']], F.show, null)}</select><span class="sp"></span>
          <button class="btn sec" id="oqScan">↻ Scan mailboxes now</button></div>
        ${rows.length ? `<div class="tw"><table><tr><th>Sent</th><th>By</th><th>To / customer</th><th>Subject</th><th>What was quoted</th><th>CRM</th><th>Status</th><th></th></tr>
          ${rows.map(r => `<tr><td class="nowrap small">${fdt(r.sent_at)}</td><td class="small">${esc(nm(r.staff))}${r.via_info ? '<div class="muted">sent from info@</div>' : ''}</td>
            <td class="small"><b>${esc(r.customer || '')}</b><div class="muted">${esc(r.to_addrs || '')}</div>${r.card_code ? `<div><a href="#/c/${encodeURIComponent(r.card_code)}">${esc(r.card_code)}</a></div>` : r.lead_id ? `<div><a href="#/leads?id=${r.lead_id}">Lead #${r.lead_id}</a></div>` : ''}</td>
            <td class="small">${esc(r.subject || '')}${(r.attachments || []).length ? `<div class="muted">📎 ${esc(r.attachments.join(', '))}</div>` : ''}</td>
            <td class="small" style="max-width:300px">${esc(r.items || r.preview?.slice(0, 160) || '')}${r.amount ? `<div><b>${inr2(r.amount)}</b></div>` : ''}${r.reason ? `<div class="muted">${esc(r.reason)}</div>` : ''}</td>
            <td class="small">${r.crm_quote_id ? `<span class="chip warn">made in CRM</span><div><a href="#/quotes?id=${r.crm_quote_id}">${esc(r.crm_quote_ref || r.crm_ref || '')}</a></div><div class="muted">mailed by hand</div>` : '<span class="chip bad">not in CRM</span>'}</td>
            <td class="small">${r.status === 'new' ? '<span class="chip info">to review</span>' : r.status === 'reviewed' ? '<span class="chip ok">reviewed</span>' : '<span class="chip">not a quotation</span>'}${r.note ? `<div class="muted">${esc(r.note)}</div>` : ''}</td>
            <td class="nowrap">${r.web_link ? `<a class="btn sm sec" href="${esc(r.web_link)}" target="_blank" rel="noopener" title="Opens the mail in Outlook (needs access to that mailbox)">Open</a> ` : ''}
              ${r.open_enq_id ? `<button class="btn sm" data-oq="${r.id}" data-oqe="${r.open_enq_id}" title="The customer's enquiry ${esc(r.open_enq_ref)} is still at 'Enquiry received' — mark it 'Quote shared' (dated when this mail was sent)">📨 ${esc(r.open_enq_ref)} → Quote shared</button> ` : ''}${r.status !== 'reviewed' ? `<button class="btn sm" data-om="reviewed" data-id="${r.id}">Reviewed</button> ` : ''}${r.status !== 'not_quote' ? `<button class="btn sm sec" data-om="not_quote" data-id="${r.id}" title="Hide it: this mail is not a quotation">Not a quotation</button>` : `<button class="btn sm sec" data-om="new" data-id="${r.id}">Undo</button>`}</td></tr>`).join('')}</table></div>`
          : '<div class="empty">No quotations sent outside the CRM in this period.</div>'}
`;
      $$('[data-st]').forEach(tr => tr.onclick = () => { F.staff = tr.dataset.st; load(); });
      $('#oqF').onchange = $('#oqT').onchange = () => { F.from = $('#oqF').value; F.to = $('#oqT').value; load(); };
      $('#oqS').onchange = e => { F.staff = e.target.value; load(); };
      $('#oqV').onchange = e => { F.show = e.target.value; load(); };
      $('#oqScan').onclick = async () => { $('#oqScan').disabled = true; $('#oqScan').textContent = 'Scanning… (up to 90 s)';
        try { const r = await api('/api/crm', { action: 'outside_scan' }); toast(`Checked ${r.boxes} mailbox(es), ${r.seen} sent mails — ${r.found} new quotation(s) found${r.errors.length ? ' · ' + r.errors.length + ' mailbox(es) could not be read' : ''}`, 7000); }
        catch (e) { toast(e.message, 6000); } load(); };
      $$('[data-om]').forEach(b => b.onclick = async () => { await api('/api/crm', { action: 'outside_mark', id: +b.dataset.id, status: b.dataset.om }); load(); });
      $$('[data-oq]').forEach(b => b.onclick = async e => { e.stopPropagation(); try { await api('/api/crm', { action: 'outside_enq_quoted', id: +b.dataset.oq, enquiry_id: +b.dataset.oqe }); toast('Enquiry marked Quote shared'); } catch (er) { toast(er.message, 6000); } load(); });
      $$('[data-mbs]').forEach(b => b.onclick = async () => { const inp = $(`.mbx[data-uid="${b.dataset.mbs}"]`);
        try { await api('/api/crm', { action: 'outside_mailbox', id: +b.dataset.mbs, mailbox: inp.value.trim() }); toast('Saved — click Scan mailboxes now to check it'); load(); } catch (e) { toast(e.message, 5000); } });
    };
    return load();
  }
  if (ADtab === 'dlog') {   // every WhatsApp / email the CRM sent, with delivery status from WATI and bounce reports
    let f = { q: '', via: '', status: '', group: S.dlGroup || 'lead' };
    const DG = [['lead', 'Lead → Enquiry'], ['regret', 'Regrets'], ['fu', 'Follow-ups'], ['quote', 'Quotations / Proforma'], ['kyc', 'Ledger forms'], ['ar', 'Receivables'], ['fb', 'Feedback'], ['other', 'Other'], ['', 'All']];
    const ST = { sent: ['Sent', ''], delivered: ['✓✓ Delivered', 'ok'], read: ['✓✓ Read', 'ok'], replied: ['↩ Replied', 'ok'], failed: ['✕ Failed', 'bad'], bounced: ['✕ Bounced', 'bad'] };
    const load = async () => {
      const d = await api('/api/crm', { action: 'delivery_log', ...f });
      const tot = Object.values(d.tabs || {}).reduce((a, x) => a + x.n, 0);
      $('#dlTabs').innerHTML = DG.filter(([k]) => k !== 'other' || (d.tabs || {}).other).map(([k, l]) => { const t = k ? (d.tabs || {})[k] || { n: 0, bad: 0 } : { n: tot, bad: 0 };
        return `<button class="${f.group === k ? 'on' : ''}" data-dg="${k}">${l} <span class="small muted">${t.n}</span>${t.bad ? ` <span class="chip bad" title="failed / bounced in the last 7 days">${t.bad}</span>` : ''}</button>`; }).join('');
      $$('[data-dg]').forEach(b => b.onclick = () => { f.group = S.dlGroup = b.dataset.dg; load(); });
      $('#dlS').innerHTML = `Last 7 days: <b>${d.counts.week}</b> sent · <b style="color:var(--ok)">${d.counts.delivered}</b> delivered / read · <b style="color:var(--bad)">${d.counts.bad}</b> failed / bounced`;
      $('#dlT').innerHTML = `<tr><th>When</th><th>Via</th><th>What</th><th>To</th><th>Template / subject</th><th>Status</th><th>Detail</th></tr>` + (d.rows.map(r => `<tr>
        <td class="nowrap small">${fdt(r.at)}</td><td>${r.via === 'whatsapp' ? '💬 WhatsApp' : '✉️ Email'}</td><td class="small">${esc(r.kind || '')}</td>
        <td class="small" style="max-width:220px;word-break:break-all">${r.staff ? `<b>${esc(r.staff)}</b> <span class="muted">(staff)</span><br>` : ''}${esc(r.to_addr || '')}</td><td class="small" style="max-width:260px">${esc(r.subject || '')}</td>
        <td class="nowrap"><span class="chip ${(ST[r.status] || ['', ''])[1]}">${esc((ST[r.status] || [r.status])[0])}</span>${r.status_at && r.status !== 'sent' && r.status !== 'failed' ? `<div class="small muted">${fdt(r.status_at)}</div>` : ''}</td>
        <td class="small ${r.status === 'failed' || r.ok === false ? 'err' : 'muted'}" style="max-width:280px">${esc(r.status === 'sent' && /could not confirm/i.test(r.detail || '') ? 'New contact for WATI — waiting for the Delivered / Read report' : r.detail || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Nothing sent yet.</td></tr>');
    };
    $('#adb').innerHTML = `<div class="card"><h2>Delivery log <span class="small muted">— every WhatsApp and email sent by the CRM</span></h2>
      <div class="tabs" id="dlTabs" style="margin:8px 0"></div>
      <div class="row" style="gap:8px;flex-wrap:wrap;margin:8px 0"><input id="dlQ" placeholder="Search name, number, email, company, template…" style="width:300px">
        <select id="dlV"><option value="">WhatsApp + Email</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option></select>
        <select id="dlSt"><option value="">Any status</option>${Object.entries(ST).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join('')}</select>
        <button class="btn sec" id="dlR">↻ Refresh</button></div>
      <div class="small muted" id="dlS" style="margin-bottom:8px"></div>
      <div style="overflow:auto"><table class="tbl" id="dlT"></table></div>
      <p class="small muted" style="margin-top:10px">WhatsApp: <b>Sent</b> = accepted by WATI; <b>Delivered</b> / <b>Read</b> come from WATI — in WATI → Webhooks, tick the message status events (Delivered, Read, Failed) for the CRM webhook.
      Email: <b>Sent</b> = accepted by Microsoft 365; <b>Bounced</b> when an "Undeliverable" report comes back to info@bharatsteels.in (email has no read receipt).</p></div>`;
    let tm; $('#dlQ').oninput = e => { clearTimeout(tm); tm = setTimeout(() => { f.q = e.target.value.trim(); load(); }, 350); };
    $('#dlV').onchange = e => { f.via = e.target.value; load(); }; $('#dlSt').onchange = e => { f.status = e.target.value; load(); }; $('#dlR').onclick = load;
    return load();
  }
  if (ADtab === 'weights') {   // how SAP gives the tonnage of each item (UoM group, sales weight, user-defined fields)
    const d = await api('/api/crm', { action: 'item_weights' });
    const withW = d.rows.filter(r => r.wt).length;
    let q = '', only = '';
    const n = v => v == null ? '' : num(v).toLocaleString('en-IN', { maximumFractionDigits: 4 });
    const draw = () => {
      const t = q.toLowerCase();
      const list = d.rows.filter(r => (!t || `${r.item_code} ${r.name} ${r.group || ''}`.toLowerCase().includes(t)) && (!only || (only === 'yes' ? r.wt : !r.wt)));
      $('#iwT').innerHTML = `<tr><th>Item</th><th>Group</th><th>Sales UoM</th><th>UoM group (1 unit = … base)</th><th class="r">Sales weight</th><th class="r">Items / sales unit</th><th class="r">Length</th><th>User-defined fields</th><th class="r">Tonnage / pc used</th></tr>`
        + list.slice(0, 500).map(r => `<tr><td><b>${esc(r.name)}</b><div class="small muted">${esc(r.item_code)}</div></td><td class="small">${esc(r.group || '')}</td><td>${esc(r.uom || '')}</td>
          <td class="small">${r.uom_conv ? esc(r.uom_conv) + (r.uom_base ? ` <span class="muted">(base ${esc(r.uom_base)})</span>` : '') : '<span class="muted">—</span>'}</td>
          <td class="r small">${r.sweight ? n(r.sweight) + ' ' + esc(r.sweight_unit || '') : '<span class="muted">—</span>'}</td><td class="r small">${n(r.num_in_sale)}</td><td class="r small">${n(r.length)}</td>
          <td class="small">${Object.keys(r.udf).length ? Object.entries(r.udf).map(([k, v]) => `${esc(k.slice(2))}: <b>${esc(String(v))}</b>`).join('<br>') : '<span class="muted">—</span>'}</td>
          <td class="r">${r.wt ? `<b>${n(r.wt.mt)} MT</b><div class="small muted">${esc(r.wt.how)}</div>` : '<span class="muted">not in SAP</span>'}</td></tr>`).join('')
        + (list.length > 500 ? `<tr><td colspan="9" class="muted small">Showing 500 of ${list.length} — search to narrow down.</td></tr>` : '');
    };
    $('#adb').innerHTML = `<div class="card"><h2>SAP item weights <span class="small muted">(${d.rows.length} items)</span></h2>
      ${d.synced ? '' : '<div class="banner warn">SAP has not sent the weight / unit-conversion fields yet. Copy the updated <b>sap-sync/refresh_crm.ps1</b> to C:\\scripts on the SAP server and run it once with -Full; the columns below then fill in.</div>'}
      <p class="small muted">How SAP turns pieces into tonnage for each item: the item's <b>UoM group</b> (e.g. 1 NOS = 0.129 MT), its <b>sales weight</b> per sales unit, and any <b>user-defined fields</b> (U_…) such as weight per metre. <b>${withW}</b> of ${d.rows.length} items have a weight per piece in SAP; the quotation fills <b>Tonnage / pc</b> from it when the item is picked (still editable).</p>
      <div class="toolbar"><input id="iwQ" placeholder="Search item / group" style="min-width:240px"><select id="iwO"><option value="">All items</option><option value="yes">With a weight per piece</option><option value="no">Without</option></select></div>
      <div class="tw"><table id="iwT" class="small"></table></div></div>`;
    $('#iwQ').oninput = e => { q = e.target.value; draw(); }; $('#iwO').onchange = e => { only = e.target.value; draw(); };
    draw();
    return;
  }
  if (ADtab === 'users') {
    const inp = (x, k, v, w) => `<input data-u="${x.id}" data-k="${k}" value="${esc(v || '')}" style="width:${w};border:1px solid var(--line);border-radius:6px;padding:5px">`;
    $('#adb').innerHTML = `<div class="card"><h2>Users <span class="sp"></span><button class="btn sm sec" id="uImp">Import staff (paste from Excel)</button><button class="btn sm" id="uNew">+ Add user</button></h2>
      <p class="small muted">Staff sign in with their <b>email, employee code or mobile</b>. New and reset accounts get the common starting password and must choose their own at first sign-in; "Forgot password" sends a code to the mobile by WhatsApp. People who open the CRM from the group portal are signed in automatically.</p>
      <div class="tw"><table><tr><th>Emp No</th><th>Name</th><th>Designation / Dept</th><th>Mobile (WhatsApp) / Landline</th><th>Email</th><th>Role</th><th>SAP sales employee</th><th>Active</th><th></th></tr>${u.users.map(x => `<tr>
        <td class="nowrap b">${esc(x.emp_code || '—')}</td><td>${inp(x, 'name', x.name, '170px')}</td><td class="small">${inp(x, 'designation', x.designation, '150px')}<div class="muted">${esc(x.dept || '')}</div></td>
        <td>${inp(x, 'mobile', x.mobile, '110px')}<div style="margin-top:3px">${inp(x, 'landline', x.landline, '110px').replace('<input', '<input placeholder="Landline"')}</div></td><td class="small">${esc(x.email || '—')}</td>
        <td><select data-u="${x.id}" data-k="role">${opts([['admin', 'Admin'], ['sales', 'Sales'], ['viewer', 'Viewer'], ['broker', 'Own leads only'], ['fieldvisit', 'Field visits only']], x.role, null)}</select></td><td><select data-u="${x.id}" data-k="slp_code">${opts(slpOpts, x.slp_code, '—')}</select></td>
        <td><input type="checkbox" data-u="${x.id}" data-k="active" ${x.active ? 'checked' : ''}>${x.must_change ? '<div class="small muted nowrap">not signed in yet</div>' : ''}</td><td class="nowrap"><button class="btn sm sec" data-reset="${x.id}">Reset password</button> ${x.id !== S.me.id ? `<button class="btn sm danger" data-udel="${x.id}">Delete</button>` : ''}</td></tr>`).join('')}</table></div>
      <p class="small muted">Roles: <b>Admin</b> everything incl. users and settings · <b>Sales</b> view everything, log activity, manage leads, review ledger forms and feedback · <b>Viewer</b> read only (bank account numbers hidden).</p></div>`;
    $$('[data-u]').forEach(el => el.onchange = async () => {
      const id = +el.dataset.u, g = k => $(`[data-u="${id}"][data-k="${k}"]`);
      try { await api('/api/users', { action: 'update', id, name: g('name').value, mobile: g('mobile').value, designation: g('designation').value, landline: g('landline').value, role: g('role').value, slp_code: g('slp_code').value, active: g('active').checked }); toast('Saved'); } catch (e) { toast(e.message); viewAdmin(); }
    });
    $$('[data-reset]').forEach(b => b.onclick = async () => { if (!confirm('Reset this user to the common starting password? They will have to choose a new one at sign-in.')) return; const r = await api('/api/users', { action: 'reset_password', id: +b.dataset.reset }); modal(`<h2>Password reset</h2><p>They can now sign in with <code style="font-size:16px">${esc(r.password)}</code> and will be asked to choose their own. Or they can use "Forgot password" for a WhatsApp code.</p><div class="acts"><button class="btn sec" onclick="closeModal()">Close</button></div>`); viewAdmin(); });
    $$('[data-udel]').forEach(b => b.onclick = async () => { if (confirm('Delete this user?')) { await api('/api/users', { action: 'delete', id: +b.dataset.udel }); viewAdmin(); } });
    $('#uImp').onclick = () => {
      modal(`<h2>Import staff</h2><p class="small muted">Copy the rows from Excel (with or without the header row) and paste below. Columns in this order: <b>Emp No · Name · Designation · Dept · Mobile</b>, optionally · Email · Role. Dept "Management" becomes Admin, others Sales (change later). Existing Emp Nos are updated.</p>
        <textarea id="impT" rows="12" style="width:100%;font:12px monospace;border:1px solid var(--line);border-radius:8px;padding:8px"></textarea><div id="impP" class="small muted"></div><div class="err" id="impE"></div><div id="impO"></div>
        <div class="acts"><button class="btn sec" id="impC">Close</button><button class="btn" id="impG">Import</button></div>`, 'wide');
      const parse = () => $('#impT').value.split(/\r?\n/).map(l => l.split('\t').map(c => c.trim())).filter(c => c.length >= 2 && c.some(Boolean) && !/^emp\s*no$/i.test(c[0]))
        .map(c => ({ emp_code: c[0], name: c[1], designation: c[2], dept: c[3], mobile: c[4], email: c[5], role: c[6] }));
      $('#impT').oninput = () => { const r = parse(); $('#impP').textContent = r.length ? `${r.length} people found — first: ${r[0].emp_code} ${r[0].name}` : ''; };
      $('#impC').onclick = () => { closeModal(); viewAdmin(); };
      $('#impG').onclick = async () => {
        const rows = parse(); if (!rows.length) { $('#impE').textContent = 'Paste the rows first (tab-separated, as copied from Excel)'; return; }
        try { const r = await api('/api/users', { action: 'import', rows }); $('#impG').remove();
          $('#impO').innerHTML = `<div class="banner ok">${r.added} added, ${r.updated} updated. Starting password: <b>${esc(r.password)}</b> (each person chooses their own at first sign-in).</div>${r.problems.length ? `<div class="banner warn">${r.problems.map(esc).join('<br>')}</div>` : ''}`; }
        catch (e) { $('#impE').textContent = e.message; }
      };
    };
    $('#uNew').onclick = () => {
      modal(`<h2>Add user</h2><div class="fg"><div class="f"><label>Emp No</label><input id="nC" placeholder="BSC/017"></div><div class="f"><label>Name</label><input id="nN"></div>
        <div class="f"><label>Designation</label><input id="nD"></div><div class="f"><label>Dept</label><input id="nDp"></div>
        <div class="f"><label>Mobile (WhatsApp)</label><input id="nM" placeholder="98xxxxxxxx"></div><div class="f"><label>Email (optional)</label><input id="nE" type="email"></div>
        <div class="f"><label>Role</label><select id="nR">${opts([['sales', 'Sales'], ['admin', 'Admin'], ['viewer', 'Viewer'], ['fieldvisit', 'Field visits only']], 'sales', null)}</select></div><div class="f"><label>SAP sales employee</label><select id="nS">${opts(slpOpts, '', '—')}</select></div></div>
        <div class="err" id="nErr"></div><div class="acts"><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="nGo">Add</button></div>`);
      $('#nGo').onclick = async () => { try { const r = await api('/api/users', { action: 'add', emp_code: $('#nC').value, name: $('#nN').value, designation: $('#nD').value, dept: $('#nDp').value, mobile: $('#nM').value, email: $('#nE').value, role: $('#nR').value, slp_code: $('#nS').value });
        modal(`<h2>User added</h2><p>They sign in with their employee code${$('#nE').value ? ', email' : ''} or mobile and the starting password <code style="font-size:16px">${esc(r.password)}</code>, then choose their own.</p><div class="acts"><button class="btn sec" id="nDone">Close</button></div>`); $('#nDone').onclick = () => { closeModal(); viewAdmin(); }; }
        catch (e) { $('#nErr').textContent = e.message; } };
    };
  } else if (ADtab === 'settings') {
    $('#adb').innerHTML = `<div class="card" style="max-width:820px"><h2>Settings</h2><div class="fg">
      <div class="f"><label>Feedback discount (Rs. per ton)</label><input id="sD" type="number" min="0" value="${esc(cfg.discountPerTon)}"></div>
      <div class="f"><label>Low score (opens a follow-up) at or below</label><select id="sL">${opts([1, 2, 3], cfg.lowScore, null)}</select></div>
      <div class="f"><label>Dormant after (days without invoice)</label><input id="sDd" type="number" min="30" value="${esc(cfg.dormantDays)}"></div></div>
      <label style="display:block;margin-bottom:8px"><input type="checkbox" id="sK" ${cfg.kycOpen ? 'checked' : ''}> Ledger form (/kyc) accepts responses</label>
      <label style="display:block;margin-bottom:14px"><input type="checkbox" id="sF" ${cfg.feedbackOpen ? 'checked' : ''}> Feedback form (/feedback) accepts responses</label>
      <div class="f"><label>Lead sources (one per line)</label><textarea id="sSo" rows="5">${esc(cfg.leadSources.join('\n'))}</textarea></div>
      <div class="f"><label>Products (one per line)</label><textarea id="sPr" rows="6">${esc(cfg.products.join('\n'))}</textarea></div>
      <div class="f"><label>Lost reasons (one per line)</label><textarea id="sLr" rows="5">${esc(cfg.lostReasons.join('\n'))}</textarea></div>
      <button class="btn" id="sGo">Save settings</button></div>`;
    const lines = id => $(id).value.split('\n').map(s => s.trim()).filter(Boolean);
    $('#sGo').onclick = async () => { await api('/api/users', { action: 'save_config', config: { discountPerTon: +$('#sD').value, lowScore: +$('#sL').value, dormantDays: +$('#sDd').value, kycOpen: $('#sK').checked, feedbackOpen: $('#sF').checked, leadSources: lines('#sSo'), products: lines('#sPr'), lostReasons: lines('#sLr') } }); S.meta = await api('/api/crm', { action: 'meta' }); toast('Settings saved'); };
  } else if (ADtab === 'wati') {
    await adminWati();
  } else if (ADtab === 'web') {
    await adminWeb();
  } else if (ADtab === 'quote') {
    const Q = (await api('/api/users', { action: 'config' })).config.quote, b = Q.bank || {};
    const f = (id, label, v, extra = '') => `<div class="f"${extra}><label>${label}</label><input id="${id}" value="${esc(v ?? '')}"></div>`;
    $('#adb').innerHTML = `<div class="card" style="max-width:900px"><h2>Quotation settings</h2>
      <p class="small muted">Printed on every quotation PDF (letterhead, totals, bank, terms). Changes apply to quotations created or sent from now on.</p>
      <div class="fg">${f('xG', 'Company GSTIN', Q.companyGstin)}${f('xPan', 'PAN', Q.companyPan)}${f('xCin', 'CIN', Q.cin)}
        ${f('xPh', 'Phone on letterhead', Q.phone)}${f('xEm', 'Email on letterhead', Q.email)}${f('xWeb', 'Website', Q.website)}
        ${f('xBr', 'Branch office line', Q.branchOffice, ' style="grid-column:span 3"')}
        ${f('xVd', 'Validity (days)', Q.validityDays)}${f('xGp', 'GST %', Q.gstPct)}${f('xSg', 'Signature line', Q.signatory)}
        ${f('xDl', 'Default delivery', Q.delivery, ' style="grid-column:span 3"')}${f('xPy', 'Default payment', Q.payment, ' style="grid-column:span 3"')}</div>
      <h3>Bank details (printed only when the account number is filled)</h3>
      <div class="fg">${f('xBn', 'Bank', b.name)}${f('xBb', 'Branch', b.branch)}${f('xBa', 'Account number', b.account)}${f('xBi', 'IFSC', b.ifsc)}</div>
      <div class="f"><label>Terms & conditions (one per line)</label><textarea id="xT" rows="8">${esc((Q.terms || []).join('\n'))}</textarea></div>
      <div class="toolbar"><span class="sp"></span><span class="err" id="xErr"></span><button class="btn" id="xSave">Save</button></div></div>`;
    $('#xSave').onclick = async () => {
      $('#xErr').textContent = '';
      try { await api('/api/users', { action: 'quote_settings_save', quote: { companyGstin: $('#xG').value, companyPan: $('#xPan').value, cin: $('#xCin').value, phone: $('#xPh').value, email: $('#xEm').value,
        website: $('#xWeb').value, branchOffice: $('#xBr').value, validityDays: $('#xVd').value, gstPct: $('#xGp').value, signatory: $('#xSg').value, delivery: $('#xDl').value, payment: $('#xPy').value,
        bank: { name: $('#xBn').value, branch: $('#xBb').value, account: $('#xBa').value, ifsc: $('#xBi').value }, terms: $('#xT').value } }); toast('Quotation settings saved'); }
      catch (e) { $('#xErr').textContent = e.message; }
    };
  } else {
    const { rows } = await api('/api/users', { action: 'audit' });
    $('#adb').innerHTML = `<div class="card"><div class="tw"><table><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr>${rows.map(r => `<tr><td class="nowrap">${fdt(r.at)}</td><td>${esc(r.who || '')}</td><td>${esc(r.action)}</td><td class="small muted">${esc(JSON.stringify(r.detail || {}))}</td></tr>`).join('')}</table></div></div>`;
  }
}

const SORT_L = { pending: 'To sort', bsc: 'Bharat Steel', metfraa: 'Metfraa', crayon: 'Crayon', not_lead: 'Not a lead' };
const TARGETS = w => [...w.categories.map(c => ['bsc:' + c.key, 'Bharat Steel – ' + c.label]), ['bsc', 'Bharat Steel – category not clear'], ['metfraa', 'Metfraa (not added)'], ['crayon', 'Crayon (not added)'], ['not_lead', 'Not a lead']];
async function adminWati() {
  const d = await api('/api/users', { action: 'wati_get' }), w = d.wati;
  const ownBoxes = (g, cur) => `<div style="display:flex;flex-wrap:wrap;gap:2px 12px">${d.staff.map(x => `<label class="small nowrap"><input type="checkbox" data-wo="${g}" value="${esc(x.k)}" ${(cur || []).includes(x.k) ? 'checked' : ''}> ${esc(x.name || x.k)}${x.mobile ? '' : ' <span class="muted">(no mobile)</span>'}</label>`).join('')}</div>`;
  const chk = (id, on, label, hint) => `<label style="display:block;margin:0 0 8px"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}> ${label}${hint ? `<div class="small muted" style="margin-left:22px">${hint}</div>` : ''}</label>`;
  const evChip = r => /^new lead/.test(r || '') ? 'ok' : /^existing/.test(r || '') ? 'info' : /^(ignored|not captured|duplicate)/.test(r || '') ? '' : 'bad';
  $('#adb').innerHTML = `
  ${(d.events || []).some(e => /capture is off/.test(e.result || '')) ? `<div class="card" style="max-width:980px"><h2>Missed WhatsApp messages</h2>
    <p class="small muted">Messages that came in while lead capture was off were logged but not turned into leads. Catch them up now: they are read again oldest first (no WhatsApp alert per lead), BSC chats become leads in Vijayalakshmi's <b>To validate</b> list, Metfraa / Crayon / job seekers are sorted out.</p>
    <button class="btn" id="wReplay">Catch up missed messages (last 30 days)</button> <span class="small" id="wReplayR"></span></div>` : ''}
  <div class="card" style="max-width:980px"><h2>Connection <span class="sp"></span><button class="btn sm sec" id="wTest">Test connection</button></h2>
    <p class="small">WATI_BASE_URL: ${d.baseSet ? '<span class="chip ok">set</span>' : '<span class="chip bad">missing</span>'} &nbsp; WATI_TOKEN: ${d.tokenSet ? '<span class="chip ok">set</span>' : '<span class="chip bad">missing</span>'}
      <span class="muted">— these two stay in Vercel → Settings → Environment Variables (the token is a password, never paste it here or in chat).</span></p>
    <div id="wTestR"></div></div>

  <div class="card" style="max-width:980px"><h2>WhatsApp lead capture</h2>
    <p class="small muted">Every new WhatsApp number that messages our WATI number becomes a lead (source <b>WhatsApp</b>, or <b>WhatsApp ad</b> when it came from a Click-to-WhatsApp ad), checked against SAP. Messages from numbers that are already leads go into that lead's timeline.</p>
    <div class="f"><label>Webhook address — paste in WATI → Webhooks → Add webhook, event <b>Message Received</b></label>
      <div class="toolbar" style="margin:0"><input id="wUrl" readonly value="${esc(d.hookUrl)}" style="flex:1;font-family:monospace;font-size:12px"><button class="btn sm sec" id="wCopy">Copy</button><button class="btn sm sec" id="wNewTok">New address</button></div>
      <div class="small muted">Keep it private — anyone with it could add leads. "New address" makes the old one stop working (then update it in WATI).</div></div>
    ${d.stats?.events ? `<p class="small">Last 30 days: <b>${d.stats.events}</b> messages received, <b>${d.stats.leads}</b> new leads. Last message ${fdt(d.stats.last)}.</p>` : '<p class="small muted">No messages received from WATI yet.</p>'}
    ${chk('wCap', w.capture, '<b>Capture leads</b> (turn on after adding the webhook in WATI)')}
    ${chk('wSkC', w.skipCustomers, 'Skip numbers that are already SAP customers', 'their message is added to the customer\'s timeline instead')}
    ${chk('wSkS', w.skipStaff, 'Skip staff numbers (mobiles in Admin → Users)')}
    ${chk('wFu', w.followUp, 'Create a "call back" follow-up for the owner, due today')}
    ${chk('wNo', w.notifyOwner, 'Send the owner a WhatsApp alert for each new lead', 'uses the <b>New WhatsApp lead</b> template below — create and get it approved in WATI first')}
    <div class="f"><label>Ignore first messages containing (comma separated)</label><input id="wIg" value="${esc((w.ignoreWords || []).join(', '))}" placeholder="resume, vacancy, career"><div class="small muted">e.g. job seekers. Whole words, so "job" would also block "job work" — avoid it.</div></div>
  </div>

  <div class="card" style="max-width:980px"><h2>First owner of new leads</h2>
    <p class="small muted">New leads go to this person first, whoever the customer bought from before and whatever the category. They call, update the lead and hand it to the right salesperson (change the Owner on the lead). Choose "off" to use the category rules below instead.</p>
    <div class="fg">${[['online', 'Online leads — website form, Google Ads form, WhatsApp (WATI)', 'Vijayalakshmi'], ['mail', 'Mail leads — every enquiry mailed to info@bharatsteels.in (mails into vb@ or sent by VB go to Aarthi)', 'Varsha']].map(([k, l, nm]) => {
      const cur = w[k + 'Owner'] === '' ? '' : (w[k + 'Owner'] || d.chOwners[k] || '');
      return `<div class="f"><label>${l}</label><select id="wCh_${k}">${k === 'mail' ? '' : `<option value="" ${cur === '' ? 'selected' : ''}>— off (category rules) —</option>`}${d.staff.map(x => `<option value="${esc(x.k)}" ${x.k === cur ? 'selected' : ''}>${esc(x.name || x.k)}</option>`).join('')}</select>
        ${w[k + 'Owner'] === undefined && !d.chOwners[k] ? `<div class="small" style="color:var(--bad,#b42318)">${nm} is not in Admin → Users yet — add her (or pick someone) and save.</div>` : ''}</div>`; }).join('')}</div></div>

  <div class="card" style="max-width:980px"><h2>Sorting: Bharat Steel, Metfraa or Crayon?</h2>
    <p class="small muted">The one WhatsApp number serves all three companies, so each new chat is sorted before it can become a lead. The CRM checks, in this order:
      <b>1</b> who the chat is assigned to in WATI, <b>2</b> the ad it came from, <b>3</b> the keywords below, <b>4</b> Claude reading the messages${d.aiReady ? '' : ' <span class="chip warn">ANTHROPIC_API_KEY not set</span>'}.
      Chats still unclear (e.g. just "Hi") wait under <b>Leads → To sort</b> until more messages arrive or someone picks. Only Bharat Steel chats become leads.</p>
    ${d.sorted?.length ? `<p class="small">Last 30 days: ${d.sorted.map(x => `<span class="chip ${x.status === 'bsc' ? 'ok' : x.status === 'pending' ? 'warn' : ''}">${esc(SORT_L[x.status] || x.status)} ${x.n}</span>`).join(' ')}</p>` : ''}
    ${w.ownerSetup && !w.ownersManual && (w.ownerSetup.missing.length || w.ownerSetup.ambiguous.length) ? `<div class="banner warn small">Salesperson set-up: ${w.ownerSetup.missing.length ? `<b>not found in Admin → Users:</b> ${esc(w.ownerSetup.missing.join(', '))}. ` : ''}${w.ownerSetup.ambiguous.length ? `<b>more than one match:</b> ${esc(w.ownerSetup.ambiguous.join('; '))}. ` : ''}Tick the right people below and save.</div>` : ''}
    ${chk('wAi', w.useAi, 'Use Claude when the keywords don\'t decide')}
    ${chk('wAa', w.autoAssign, 'Assign new BSC leads automatically to the salespeople of their category', 'more than one person = they take turns; none ticked = goes to the "category not clear" people, else unassigned')}
    <div class="tw"><table><tr><th style="width:190px">Bharat Steel category</th><th>Salespeople</th><th>Keywords (comma separated)</th></tr>
      ${w.categories.map(c => `<tr><td class="b">${esc(c.label)}</td><td>${ownBoxes('cat-' + c.key, c.owners)}</td><td><textarea data-ww="${c.key}" rows="3" style="width:100%;font-size:12px">${esc(c.words.join(', '))}</textarea></td></tr>`).join('')}
      <tr><td class="b">Category not clear<div class="small muted">BSC, but which category is unknown</div></td><td>${ownBoxes('cat-general', w.generalOwners)}</td><td class="small muted">—</td></tr>
      ${Object.entries(w.others).map(([k, o]) => `<tr><td class="b">${esc(o.label)} <span class="small muted">(not added)</span></td><td class="small muted">—</td><td><textarea data-wx="${k}" rows="2" style="width:100%;font-size:12px">${esc(o.words.join(', '))}</textarea></td></tr>`).join('')}
    </table></div>
    <p class="small muted">Keywords match whole words; longer phrases win (so "welding rod" counts for Crayon, not as "rod" for TMT). Words for two companies in one chat → Claude decides.</p>
    <div class="fg">
      <div class="f"><label>WATI operators → company</label>${d.operators.length ? `<table class="small">${d.operators.map(o => `<tr><td>${esc(o.k)} <span class="muted">${o.n ? `(${o.n})` : ''}</span></td><td><select data-wop="${esc(o.k)}">${opts(TARGETS(w), w.operators[o.k] || '', '— not used —')}</select></td></tr>`).join('')}</table>` : '<div class="small muted">Appear here once WATI sends messages from chats assigned to someone.</div>'}</div>
      <div class="f" style="grid-column:span 2"><label>Ads → company</label>${d.ads.length ? `<table class="small">${d.ads.map(o => `<tr><td style="word-break:break-all">${esc(o.k)} <span class="muted">${o.n ? `(${o.n})` : ''}</span></td><td><select data-wad="${esc(o.k)}">${opts(TARGETS(w), w.ads[o.k] || '', '— use keywords —')}</select></td></tr>`).join('')}</table>` : '<div class="small muted">Click-to-WhatsApp ads appear here after their first chat — then tag each ad with its company.</div>'}</div>
    </div>
  </div>

  <div class="card" style="max-width:980px"><h2>Template names</h2>
    <p class="small muted">Leave blank to use the default (or the Vercel variable if set). Fill in only if you named the template differently in WATI. Each name must match WATI exactly, and the template must use these parameter names.</p>
    <div class="tw"><table><tr><th>Message</th><th>Parameters</th><th>Name in WATI</th><th>In use now</th></tr>${d.templates.map(t => `<tr><td>${esc(t.label)}</td><td class="small muted">${esc(t.params)}</td>
      <td><input data-wt="${t.key}" value="${esc(t.override)}" placeholder="${esc(t.def)}" style="width:210px;border:1px solid var(--line);border-radius:6px;padding:5px"></td>
      <td class="small"><code>${esc(t.used)}</code>${t.env && !t.override ? `<div class="muted">from ${esc(t.env)}</div>` : ''}<span data-wst="${esc(t.used)}"></span></td></tr>`).join('')}</table></div></div>
  <div style="max-width:980px;margin:0 0 16px" class="toolbar"><span class="sp"></span><span class="err" id="wErr"></span><button class="btn" id="wSave">Save WATI settings</button></div>

  <div class="card" style="max-width:980px"><h2>Try it <span class="sp"></span></h2>
    <p class="small muted">Runs a made-up incoming message through the same steps (even while capture is off). It creates a real lead — delete it afterwards from Leads.</p>
    <div class="fg"><div class="f"><label>Mobile</label><input id="wsP" maxlength="10" inputmode="numeric" placeholder="98xxxxxxxx"></div><div class="f"><label>WhatsApp name</label><input id="wsN" value="Test contact"></div>
      <div class="f"><label><input type="checkbox" id="wsA"> came from a WhatsApp ad</label></div>
      <div class="f" style="grid-column:1/-1"><label>Message</label><input id="wsT" value="Hi, need price for HR plate 10mm, 5 MT"></div></div>
    <button class="btn sec" id="wSim">Send test message</button> <span id="wSimR" class="small"></span></div>

  <div class="card"><h2>Received from WATI <span class="sp"></span><button class="btn sm sec" id="wRef">Refresh</button></h2>
    ${d.events.length ? `<div class="tw"><table><tr><th>When</th><th>From</th><th>Message</th><th>Result</th></tr>${d.events.map(e => `<tr><td class="nowrap small">${fdt(e.received_at)}${e.channel === 'wati-test' ? ' <span class="chip">test</span>' : ''}</td>
      <td class="small">${esc(e.name || '')}<div class="muted">${esc(e.phone || '')}</div></td><td class="small">${esc((e.text || '').slice(0, 140))}</td>
      <td class="small"><span class="chip ${evChip(e.result)}">${esc(e.result || '…')}</span>${e.lead_id ? ` <a href="#/leads?id=${e.lead_id}">open lead</a>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="muted small">Nothing yet.</p>'}</div>`;

  $('#wCopy').onclick = () => { $('#wUrl').select(); navigator.clipboard?.writeText($('#wUrl').value); toast('Copied'); };
  $('#wNewTok').onclick = async () => { if (!confirm('Make a new webhook address? The old one stops working at once, so you must update it in WATI.')) return; await api('/api/users', { action: 'wati_token_new' }); toast('New address made — update it in WATI'); viewAdmin(); };
  $('#wRef').onclick = () => viewAdmin();
  if ($('#wReplay')) $('#wReplay').onclick = async () => {
    const b = $('#wReplay'), out = $('#wReplayR'); b.disabled = true; let done = 0, leads = 0;
    try { for (let i = 0; i < 60; i++) { const r = await api('/api/users', { action: 'wati_replay', days: 30 }); done += r.done; leads += r.leads;
        out.textContent = `${done} message${done === 1 ? '' : 's'} read, ${leads} new lead${leads === 1 ? '' : 's'}${r.left ? ` — ${r.left} left…` : ' — all caught up ✓'}`; if (!r.left || !r.done) break; } }
    catch (e) { out.innerHTML = `<span class="err">${esc(e.message)}</span> — click again to continue`; }
    b.disabled = false;
  };
  $('#wTest').onclick = async () => {
    $('#wTestR').innerHTML = '<div class="small muted">Checking…</div>';
    const r = await api('/api/users', { action: 'wati_test' });
    if (!r.ok) { $('#wTestR').innerHTML = `<div class="banner bad">${esc(r.message)}</div>`; return; }
    const by = Object.fromEntries((r.templates || []).map(t => [t.name, t.status]));
    $('#wTestR').innerHTML = `<div class="banner ok">${esc(r.message)} — ${r.templates.length} templates in WATI.</div>`;
    $$('[data-wst]').forEach(el => { const st = by[el.dataset.wst]; el.innerHTML = st ? ` <span class="chip ${/approved/i.test(st) ? 'ok' : 'warn'}">${esc(st)}</span>` : ' <span class="chip bad">not found in WATI</span>'; });
  };
  $('#wSave').onclick = async () => {
    $('#wErr').textContent = '';
    const templates = {}; $$('[data-wt]').forEach(i => templates[i.dataset.wt] = i.value.trim());
    try {
      const words = v => v.split(',').map(x => x.trim()).filter(Boolean), boxes = g => $$(`[data-wo="${g}"]`).filter(i => i.checked).map(i => i.value);
      const pick = attr => Object.fromEntries($$(`[${attr}]`).filter(x => x.value).map(x => [x.getAttribute(attr), x.value]));
      await api('/api/users', { action: 'wati_save', templates, wati: { capture: $('#wCap').checked, skipCustomers: $('#wSkC').checked, skipStaff: $('#wSkS').checked, followUp: $('#wFu').checked,
        notifyOwner: $('#wNo').checked, useAi: $('#wAi').checked, autoAssign: $('#wAa').checked, ignoreWords: words($('#wIg').value),
        categories: w.categories.map(c => ({ key: c.key, owners: boxes('cat-' + c.key), words: words($(`[data-ww="${c.key}"]`).value) })), generalOwners: boxes('cat-general'),
        others: Object.fromEntries(Object.keys(w.others).map(k => [k, { words: words($(`[data-wx="${k}"]`).value) }])),
        operators: pick('data-wop'), ads: pick('data-wad'), onlineOwner: $('#wCh_online').value, mailOwner: $('#wCh_mail').value } });
      toast('WATI settings saved'); viewAdmin();
    } catch (e) { $('#wErr').textContent = e.message; }
  };
  $('#wSim').onclick = async () => {
    $('#wSimR').textContent = 'Running…';
    try { const r = await api('/api/users', { action: 'wati_simulate', phone: $('#wsP').value, name: $('#wsN').value, text: $('#wsT').value, ad: $('#wsA').checked });
      $('#wSimR').innerHTML = `<b>${esc(r.result)}</b>${r.lead_id ? ` — <a href="#/leads?id=${r.lead_id}">open lead</a>` : ''}`; }
    catch (e) { $('#wSimR').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  };
}

async function adminWeb() {
  const d = await api('/api/users', { action: 'web_get' }), w = d.web;
  const code = t => `<pre style="background:#0f1a2c;color:#e6edf7;padding:10px 12px;border-radius:8px;font-size:12px;white-space:pre-wrap;margin:6px 0">${esc(t)}</pre>`;
  const evChip = r => /^new lead/.test(r || '') ? 'ok' : /^existing|test lead received/.test(r || '') ? 'info' : /^(ignored|not captured|duplicate)/.test(r || '') ? '' : 'bad';
  $('#adb').innerHTML = `
  <div class="card" style="max-width:980px"><h2>Website enquiry forms (bharatsteels.in)</h2>
    <p class="small muted">Every enquiry form on the website becomes a lead, marked <b>Google Ads – website</b> (visitor came from a Google Ads click), <b>Website – paid campaign</b> (other paid links with utm tags) or <b>Website – organic</b>. Checked against SAP and sorted into the BSC category by the keywords, then assigned like WhatsApp leads.</p>
    <label style="display:block;margin:0 0 10px"><input type="checkbox" id="bCap" ${w.capture ? 'checked' : ''}> <b>Capture website and Google Ads leads</b></label>
    <div class="f"><label>Step 1 — paste once in every page, just before &lt;/body&gt;</label>${code(`<script src="${d.base}/lead.js" defer></script>`)}</div>
    <div class="f"><label>Step 2 — add <code>data-crm</code> to each enquiry form tag</label>${code(`<form data-crm ...>   (form keeps sending as it does now, and the CRM gets a copy)
<form data-crm="only" data-crm-thanks="Thank you! We will call you shortly.">   (CRM only — no other form service needed)`)}
      <div class="small muted">Boxes are recognised by their name: name, company, phone / mobile, email, city, product / requirement, message. Anything else is added to the lead's notes. Or put <code>data-auto</code> on the script tag to capture every form that has a phone or email box.</div></div>
    <div class="f"><label>Websites allowed to send leads (one per line)</label><textarea id="bOr" rows="3">${esc(w.origins.join('\n'))}</textarea></div>
  </div>

  <div class="card" style="max-width:980px"><h2>Google Ads lead forms</h2>
    <p class="small muted">In Google Ads → the campaign's <b>Lead form asset</b> → <b>Lead delivery</b> → <b>Webhook integration</b>, paste these two, then click <b>Send test data</b>. The test shows up in the log below (test leads are not added). Add it only to Bharat Steel campaigns' forms.</p>
    <div class="fg"><div class="f" style="grid-column:span 2"><label>Webhook URL</label><input readonly value="${esc(d.base)}/hook/gads" style="font-family:monospace;font-size:12px"></div>
      <div class="f"><label>Key</label><div class="toolbar" style="margin:0"><input id="bKey" readonly value="${esc(d.gadsKey)}" style="font-family:monospace;font-size:12px;flex:1"><button class="btn sm sec" id="bKeyNew">New key</button></div></div></div>
  </div>

  <div class="card" style="max-width:980px"><h2>WhatsApp from the website and Google Ads</h2>
    <p class="small muted">These chats come through WATI. A first message containing one of these phrases gets that lead source and is treated as a <b>Bharat Steel</b> chat at once (no sorting needed). The website script adds the first two to the site's WhatsApp buttons by itself.
      In Google Ads → <b>Message asset</b> (WhatsApp) set the pre-filled message to: <code>Hi Bharat Steel, I have an enquiry (google ads)</code></p>
    <div class="tw"><table><tr><th>Phrase in the first message</th><th>Lead source</th><th></th></tr><tbody id="bTags">${d.tags.map(t => `<tr><td><input data-tp value="${esc(t.phrase)}" style="width:100%"></td><td><input data-ts value="${esc(t.source)}" style="width:100%"></td><td><button class="btn sm sec" data-tdel>✕</button></td></tr>`).join('')}</tbody></table></div>
    <button class="btn sm sec" id="bTagAdd">+ Add phrase</button>
  </div>

  <div class="card" style="max-width:980px"><h2>Calls from Google Ads</h2>
    <p class="small">Not connected yet. Google Ads call reports don't give the caller's full number, so calls have to come from the phone system the ad's number rings on (IVR / cloud telephony such as Exotel, Knowlarity, MyOperator, Tata Tele). Tell us which one and we connect it here.</p></div>

  <div style="max-width:980px;margin:0 0 16px" class="toolbar"><span class="sp"></span><span class="err" id="bErr"></span><button class="btn" id="bSave">Save</button></div>

  <div class="card" style="max-width:980px"><h2>Try it</h2>
    <p class="small muted">Sends a made-up lead through the same steps (even while capture is off). It creates a real lead — delete it afterwards from Leads.</p>
    <div class="fg"><div class="f"><label>Mobile</label><input id="btP" maxlength="10" inputmode="numeric" placeholder="98xxxxxxxx"></div><div class="f"><label>Name</label><input id="btN" value="Test contact"></div>
      <div class="f"><label>Company</label><input id="btC" value="Test Fabricators"></div><div class="f" style="grid-column:1/-1"><label>Message</label><input id="btM" value="Need HR plate 12mm, 8 MT"></div></div>
    <button class="btn sec" data-bt="organic">Website – organic</button> <button class="btn sec" data-bt="paid">Website – from Google Ads</button> <button class="btn sec" data-bt="gads">Google Ads lead form</button> <span id="btR" class="small"></span></div>

  ${d.stats.length ? `<div class="card" style="max-width:980px"><h2>Leads by source — last 30 days</h2><div class="toolbar" style="flex-wrap:wrap">${d.stats.map(x => `<span class="chip info">${esc(x.source || '—')} · ${x.n}</span>`).join('')}</div></div>` : ''}
  <div class="card"><h2>Received from the website and Google Ads <span class="sp"></span><button class="btn sm sec" id="bRef">Refresh</button></h2>
    ${d.events.length ? `<div class="tw"><table><tr><th>When</th><th>From</th><th>Details</th><th>Result</th></tr>${d.events.map(e => `<tr><td class="nowrap small">${fdt(e.received_at)} <span class="chip">${/^gads/.test(e.channel) ? 'Google Ads' : 'website'}${/test/.test(e.channel) ? ' test' : ''}</span></td>
      <td class="small">${esc(e.name || '')}<div class="muted">${esc(e.phone || '')}</div></td><td class="small" style="white-space:pre-wrap">${esc((e.text || '').slice(0, 160))}</td>
      <td class="small"><span class="chip ${evChip(e.result)}">${esc(e.result || '…')}</span>${e.lead_id ? ` <a href="#/leads?id=${e.lead_id}">open lead</a>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="muted small">Nothing yet.</p>'}</div>`;

  const bindDel = () => $$('[data-tdel]').forEach(x => x.onclick = () => x.closest('tr').remove()); bindDel();
  $('#bTagAdd').onclick = () => { $('#bTags').insertAdjacentHTML('beforeend', '<tr><td><input data-tp style="width:100%"></td><td><input data-ts style="width:100%"></td><td><button class="btn sm sec" data-tdel>✕</button></td></tr>'); bindDel(); };
  $('#bRef').onclick = () => viewAdmin();
  $('#bKeyNew').onclick = async () => { if (!confirm('Make a new key? Google Ads lead forms using the old key stop delivering until you paste the new one there.')) return; await api('/api/users', { action: 'web_key_new' }); viewAdmin(); };
  $('#bSave').onclick = async () => {
    $('#bErr').textContent = '';
    const tags = $$('#bTags tr').map(r => ({ phrase: r.querySelector('[data-tp]').value.trim(), source: r.querySelector('[data-ts]').value.trim() })).filter(t => t.phrase && t.source);
    try { await api('/api/users', { action: 'web_save', capture: $('#bCap').checked, origins: $('#bOr').value.split('\n').map(x => x.trim()).filter(Boolean), tags }); toast('Saved'); viewAdmin(); }
    catch (e) { $('#bErr').textContent = e.message; }
  };
  $$('[data-bt]').forEach(b => b.onclick = async () => {
    $('#btR').textContent = 'Running…';
    try { const r = await api('/api/users', { action: 'web_test', kind: b.dataset.bt, phone: $('#btP').value, name: $('#btN').value, company: $('#btC').value, message: $('#btM').value });
      $('#btR').innerHTML = `<b>${esc(r.result)}</b>${r.lead_id ? ` — <a href="#/leads?id=${r.lead_id}">open lead</a>` : ''}`; }
    catch (e) { $('#btR').innerHTML = `<span class="err">${esc(e.message)}</span>`; }
  });
}

/* ================================================================= BOOT */
(async () => {
  try {
    const d = await api('/api/auth', { action: 'me' }); S.hub = d.hub;
    const nc = document.getElementById('navCalls'); if (nc) nc.href = trainerUrl('/insights.html?c=bsc');
    if (d.user) { S.me = d.user; d.user.must_change ? showChange() : start(); } else showLogin();
  } catch (e) { showLogin(e.message); }
})();


/* ============================== Broker screen (e.g. VB) ============================== */
// Only the leads he brought (server filters strictly); each new lead goes to Aarthi. Nothing else of BSC is shown.
let BK = { leads: [], q: '' };
async function brokerHome() {
  $('#main').innerHTML = '<div class="empty">Loading your leads…</div>';
  try { const r = await api('/api/crm', { action: 'broker_leads' }); BK.leads = r.leads; BK.enq = r.enquiries || []; } catch (e) { $('#main').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  drawBroker();
}
function drawBroker() {
  const q = BK.q.toLowerCase(), rows = BK.leads.filter(l => !q || [l.company, l.contact, l.phone, l.email, l.city, l.product].join(' ').toLowerCase().includes(q));
  const open = BK.leads.filter(l => !['won', 'lost'].includes(l.stage)).length, won = BK.leads.filter(l => l.stage === 'won').length;
  $('#main').innerHTML = `<div class="row" style="align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
      <h1 style="margin:0">My leads</h1><span class="sp"></span>
      <input id="bkQ" placeholder="Search company, contact, mobile, city…" value="${esc(BK.q)}" style="width:260px">
      <button class="btn" id="bkNew">+ New lead</button></div>
    <div class="small muted" style="margin-bottom:10px">${BK.leads.length} lead${BK.leads.length === 1 ? '' : 's'} · ${open} open · ${won} order${won === 1 ? '' : 's'} received. Every lead you add goes to the BSC sales team, who will call the customer.</div>
    <div class="card" style="overflow:auto"><table class="tbl"><tr><th>Date</th><th>Company</th><th>Contact</th><th>Mobile</th><th>Email</th><th>City</th><th>Requirement</th><th class="r">MT</th><th>Status</th><th>BSC contact</th></tr>
    ${rows.map(l => `<tr data-bk="${l.id}" style="cursor:pointer"><td class="nowrap">${fdate(l.created_at)}</td><td class="b">${esc(l.company)}</td><td>${esc(l.contact || '')}</td>
      <td class="nowrap">${l.phone ? `<a href="tel:${esc(l.phone)}" onclick="event.stopPropagation()">${esc(l.phone)}</a>` : ''}</td><td>${esc(l.email || '')}</td><td>${esc(l.city || '')}</td>
      <td>${esc(l.product || '')}</td><td class="r">${l.est_mt ? Number(l.est_mt).toLocaleString('en-IN') : ''}</td><td class="nowrap">${esc(l.stage_txt || '')}</td><td>${esc(l.owner_name || '')}</td></tr>`).join('')
      || '<tr><td colspan="10" class="empty">No leads yet — click “+ New lead”.</td></tr>'}</table></div>
    <h2 style="margin:18px 0 8px">My enquiries <small class="muted">${(BK.enq || []).length}</small></h2>
    <div class="card" style="overflow:auto"><table class="tbl"><tr><th>Date</th><th>Enquiry</th><th>Company</th><th>Contact</th><th>City</th><th>Requirement</th><th>Status</th><th>BSC contact</th></tr>
    ${(BK.enq || []).filter(e => !q || [e.company, e.contact, e.city, e.items, e.ref].join(' ').toLowerCase().includes(q)).map(e => `<tr><td class="nowrap">${fdate(e.enq_date)}</td><td class="nowrap">${esc(e.ref)}</td><td class="b">${esc(e.company || '')}</td>
      <td>${esc(e.contact || '')}</td><td>${esc(e.city || '')}</td><td>${esc(e.items || '')}${e.total_qty ? ` <span class="muted">(${num(e.total_qty).toLocaleString('en-IN')} MT)</span>` : ''}</td><td class="nowrap">${esc(e.stage_txt || '')}</td><td>${esc(e.owner_name || '')}</td></tr>`).join('')
      || '<tr><td colspan="8" class="empty">No enquiries yet — mails you send to info@bharatsteels.in or receive at your mailbox from customers appear here.</td></tr>'}</table></div>`;
  $('#bkQ').oninput = e => { BK.q = e.target.value; const pos = e.target.selectionStart; drawBroker(); const i = $('#bkQ'); i.focus(); i.setSelectionRange(pos, pos); };
  $('#bkNew').onclick = () => brokerLead({});
  $$('[data-bk]').forEach(tr => tr.onclick = () => brokerLead(BK.leads.find(l => l.id === +tr.dataset.bk) || {}));
}
function brokerLead(l) {
  const f = (k, label, v, a = '') => `<div class="f"><label>${label}</label><input id="bk_${k}" value="${esc(v ?? '')}" ${a}></div>`;
  modal(`<h2>${l.id ? esc(l.company) : 'New lead'}</h2>
    ${l.id ? `<p class="small muted">Status: <b>${esc(l.stage_txt || '')}</b>${l.owner_name ? ` · BSC contact: <b>${esc(l.owner_name)}</b>` : ''}</p>` : '<p class="small muted">The lead goes to the BSC sales team, who will contact the customer.</p>'}
    <div class="fg">${f('company', 'Company *', l.company)}${f('contact', 'Contact person', l.contact)}${f('designation', 'Designation', l.designation)}
      ${f('phone', 'Mobile', l.phone, 'inputmode="tel"')}${f('email', 'Email', l.email, 'type="email"')}${f('city', 'City', l.city)}${f('state', 'State', l.state)}
      ${f('gstin', 'GSTIN', l.gstin, 'maxlength="15" style="text-transform:uppercase"')}${f('product', 'Requirement (product / size / grade)', l.product)}${f('est_mt', 'Quantity (MT)', l.est_mt, 'inputmode="decimal"')}</div>
    <div class="f"><label>Notes</label><textarea id="bk_notes" rows="3">${esc(l.notes || '')}</textarea></div>
    <div class="err" id="bkErr"></div><div class="acts"><span class="sp"></span><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="bkGo">Save</button></div>`);
  $('#bkGo').onclick = async () => {
    const v = k => $('#bk_' + k).value;
    $('#bkGo').disabled = true; $('#bkErr').textContent = '';
    try {
      const r = await api('/api/crm', { action: 'broker_lead_save', id: l.id || null, company: v('company'), contact: v('contact'), designation: v('designation'), phone: v('phone'), email: v('email'),
        city: v('city'), state: v('state'), gstin: v('gstin'), product: v('product'), est_mt: v('est_mt'), notes: v('notes') });
      S.mBase = null; closeModal(); toast(r.created ? 'Lead saved and sent to the BSC sales team' : 'Lead saved'); route();
    } catch (e) { $('#bkErr').textContent = e.message; $('#bkGo').disabled = false; }
  };
}


// Send log of a quotation / proforma invoice: every WhatsApp and email send, newest first
function sendLogModal(q) {
  const L = [...(q.sent_log || [])].reverse();
  const okW = L.filter(x => x.via === 'whatsapp' && x.ok).length, okE = L.filter(x => x.via === 'email' && x.ok).length;
  const prev = $('#modal') && !$('#modal').classList.contains('hidden') ? $('#mBody').innerHTML : null;
  const html = `<h2>📨 Send log — ${esc(q.ref)}</h2>
    <p class="small muted">${esc(q.company || '')} · WhatsApp sent ${okW}× · Email sent ${okE}×${L.some(x => !x.ok) ? ` · <span class="err">${L.filter(x => !x.ok).length} failed</span>` : ''}</p>
    <div style="overflow:auto"><table class="tbl"><tr><th>Date &amp; time</th><th>Via</th><th>To</th><th>Sent by</th><th>Result</th></tr>
    ${L.map(x => `<tr><td class="nowrap">${fdt(x.at)}</td>
      <td class="nowrap">${x.via === 'email' ? '✉️ Email' : '💬 WhatsApp'}${x.via === 'whatsapp' && x.ok ? `<div class="small muted">${x.pdf ? 'PDF attached' : 'as link'}</div>` : ''}</td>
      <td class="small">${esc(x.to || '—')}</td><td class="small">${esc(x.by_name || staffName(x.by) || x.by || '')}</td>
      <td class="small">${x.ok ? '<span class="chip ok">✓ Sent</span>' : '<span class="chip bad">✗ Failed</span>'}<div class="muted">${esc(x.message || '')}</div></td></tr>`).join('')
      || '<tr><td colspan="5" class="empty">Not sent yet.</td></tr>'}</table></div>
    <div class="acts"><span class="sp"></span><button class="btn sec" id="slBack">${prev ? '← Back' : 'Close'}</button></div>`;
  if (prev) { $('#mBody').innerHTML = html; $('#slBack').onclick = () => openQuote(q.id); }
  else { modal(html); $('#slBack').onclick = () => closeModal(); }
}


/* ============================== Installable app (PWA) ============================== */
// Service worker (offline page + install), "📲 Install app" button where the browser allows it, iPhone tip, offline banner.
(() => {
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let deferred = null;
  const btn = () => document.getElementById('pwaInstall');
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; if (!standalone) btn()?.classList.remove('hidden'); });
  addEventListener('appinstalled', () => { deferred = null; btn()?.classList.add('hidden'); try { toast('CRM installed — open it from your home screen / Start menu'); } catch { /* ignore */ } });
  document.addEventListener('click', async e => {
    if (e.target?.id !== 'pwaInstall') return;
    if (deferred) { deferred.prompt(); await deferred.userChoice.catch(() => null); deferred = null; btn()?.classList.add('hidden'); return; }
    // iPhone / iPad Safari has no install prompt: show how
    modal(`<h2>Install the CRM on this iPhone / iPad</h2><ol style="line-height:1.8;padding-left:20px"><li>Tap the <b>Share</b> button <span style="font-size:18px">⎋</span> at the bottom of Safari</li>
      <li>Choose <b>Add to Home Screen</b></li><li>Tap <b>Add</b> — the BSC CRM icon appears on your home screen</li></ol>
      <div class="acts"><span class="sp"></span><button class="btn" onclick="closeModal()">OK</button></div>`);
  });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);
  if (ios && !standalone) addEventListener('load', () => btn()?.classList.remove('hidden'));
  // offline / back online banner
  const bar = on => { let b = document.getElementById('offBar');
    if (on) { b?.remove(); return; }
    if (!b) { b = document.createElement('div'); b.id = 'offBar'; b.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;background:#B42318;color:#fff;text-align:center;padding:8px;font-size:13px;font-weight:600';
      b.textContent = 'You are offline — changes cannot be saved until the connection is back'; document.body.appendChild(b); } };
  addEventListener('offline', () => bar(false)); addEventListener('online', () => bar(true)); if (!navigator.onLine) addEventListener('load', () => bar(false));
})();

// phones: put every table that has no scroll box of its own into one, so it slides sideways
(() => {
  const wrap = root => root.querySelectorAll && root.querySelectorAll('table').forEach(t => {
    if (t.closest('.tw,.mscroll') || t.parentElement.closest('table')) return;
    const d = document.createElement('div'); d.className = 'mscroll'; t.before(d); d.appendChild(t);
  });
  const mo = new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.nodeType === 1 && (n.tagName === 'TABLE' ? n.parentElement && wrap(n.parentElement) : wrap(n)))));
  const go = () => { wrap(document.body); mo.observe(document.body, { childList: true, subtree: true }); };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', go) : go();
})();

/* ================================================================= FIELD VISITS */
// Office visit = the customer came to our office; Site visit = we went to the customer's site / factory.
// Each visit is saved into the customer's lead (a new lead is made if there is none) and shows in the lead's activity.
const VK = { office: '🏢 Office visit', site: '📍 Site visit' };
const VF = { kind: '', own: '', q: '', from: '', to: '', tab: '' };
async function viewVisits() {
  if (VF.tab === 'trips') return viewTrips();
  loading();
  const d = await api('/api/crm', { action: 'visits', from: VF.from, to: VF.to });
  VF.from = d.from; VF.to = d.to; S.vMeta = d;
  $('#main').innerHTML = `<h1 class="pg">Field visits</h1><div class="toolbar">${visitTabs()}</div><div id="tripP"></div><p class="pgsub"><b>Office visit</b> — the customer came to our office. <b>Site visit</b> — we went to the customer's site or factory. Everything typed here is saved into the customer's lead (a new lead is made if there is none), and a follow-up date reminds the salesperson on WhatsApp.</p>
    <div class="kpis" id="vK"></div>
    <div class="toolbar"><div class="seg" id="vKind">${[['', 'All'], ['office', '🏢 Office'], ['site', '📍 Site']].map(([k, l]) => `<button data-k="${k}" class="${VF.kind === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <input type="date" id="vF" value="${VF.from}"> <span class="muted small">to</span> <input type="date" id="vT" value="${VF.to}">
      <select id="vO">${opts([['', 'Everyone'], ['me', 'My visits'], ...S.meta.staff.map(x => [x.email, x.name || x.email])], VF.own, null)}</select>
      <input type="search" id="vQ" placeholder="Search company, person, notes" value="${esc(VF.q)}"><span class="sp"></span>
      ${canEdit() ? `<button class="btn" id="vNew">+ Record visit</button>` : ''}</div>
    <div id="vT2"></div>`;
  const draw = () => {
    const q = VF.q.toLowerCase().trim(), mine = S.me.key;
    const base = d.rows.filter(r => (!VF.own || (VF.own === 'me' ? r.by_email === mine || r.created_by === mine : r.by_email === VF.own))
      && (!q || [r.company, r.contact, r.contractor, r.phone, r.city, r.discussion, r.outcome, r.purpose, r.product].join(' ').toLowerCase().includes(q)));
    const rows = base.filter(r => !VF.kind || r.kind === VF.kind);
    const n = k => base.filter(r => r.kind === k).length;
    $('#vK').innerHTML = `<div class="kpi"><div class="l">Visits</div><div class="v">${base.length}</div><div class="s">${fdate(VF.from)} – ${fdate(VF.to)}</div></div>
      <div class="kpi"><div class="l">🏢 Office visits</div><div class="v">${n('office')}</div><div class="s">customers who came to us</div></div>
      <div class="kpi"><div class="l">📍 Site visits</div><div class="v">${n('site')}</div><div class="s">we went to the customer</div></div>
      <div class="kpi"><div class="l">New leads from visits</div><div class="v">${base.filter(r => r.new_lead).length}</div><div class="s">${base.filter(r => r.follow_up_at).length} with a follow-up date</div></div>`;
    $('#vT2').innerHTML = rows.length ? `<div class="tw"><table><tr><th>When</th><th>Visit</th><th>Customer</th><th>Purpose</th><th>Discussion</th><th>By</th><th>Lead</th><th>Follow-up</th></tr>
      ${rows.map(r => `<tr class="click" data-v="${r.id}"><td class="nowrap">${fdt(r.visit_at)}</td>
        <td class="nowrap"><span class="chip ${r.kind === 'site' ? 'info' : 'ok'}">${VK[r.kind]}</span>${r.kind === 'site' && r.lat ? `<div class="small"><a href="https://maps.google.com/?q=${r.lat},${r.lng}" target="_blank" rel="noopener" data-stop="1">map</a></div>` : ''}</td>
        <td><b>${esc(r.company)}</b>${r.customer_type === 'new' ? ' <span class="chip info">new customer</span>' : ''}<div class="small muted">${esc([r.contact, r.phone, r.city].filter(Boolean).join(' · '))}</div>${r.contractor ? `<div class="small">👷 ${esc(r.contractor)}${r.contractor_phone ? ' · ' + esc(r.contractor_phone) : ''}</div>` : ''}${r.site_address ? `<div class="small muted">📍 ${esc(r.site_address)}</div>` : ''}</td>
        <td class="small">${esc(r.purpose || '')}${r.product ? `<div class="muted">${esc(r.product)}${r.est_mt ? ' · ' + r.est_mt + ' MT/month' : ''}</div>` : ''}</td>
        <td class="small" style="max-width:340px;white-space:pre-line">${esc((r.discussion || '').slice(0, 220))}${(r.discussion || '').length > 220 ? '…' : ''}${r.outcome ? `<div class="muted">➜ ${esc(r.outcome.slice(0, 120))}</div>` : ''}</td>
        <td class="small">${esc(staffName(r.by_email))}</td>
        <td class="small">${r.lead_id ? `${S.me.role === 'fieldvisit' ? `#${r.lead_id}` : `<a href="#/leads?id=${r.lead_id}" data-stop="1">#${r.lead_id}</a>`}${r.new_lead ? ' <span class="chip info">new</span>' : ''}${r.lead_stage ? `<div class="muted">${STAGE_L[r.lead_stage] || r.lead_stage}</div>` : ''}` : '—'}</td>
        <td class="small nowrap">${r.follow_up_at ? fdate(r.follow_up_at) : '—'}</td></tr>`).join('')}</table></div>`
      : '<div class="empty">No visits in this period.' + (canEdit() ? ' Click + Record visit to log one.' : '') + '</div>';
    $$('#vT2 tr[data-v]').forEach(tr => tr.onclick = e => { if (e.target.closest('[data-stop]')) return; visitModal(d.rows.find(r => r.id === +tr.dataset.v), viewVisits); });
  };
  draw(); bindVisitTabs(); tripPanel();
  $$('#vKind button').forEach(b => b.onclick = () => { VF.kind = b.dataset.k; $$('#vKind button').forEach(x => x.classList.toggle('on', x === b)); draw(); });
  $('#vO').onchange = e => { VF.own = e.target.value; draw(); };
  $('#vQ').oninput = e => { VF.q = e.target.value; draw(); };
  $('#vF').onchange = $('#vT').onchange = () => { VF.from = $('#vF').value; VF.to = $('#vT').value; viewVisits(); };
  if ($('#vNew')) $('#vNew').onclick = () => visitModal({ kind: VF.kind || 'office' }, viewVisits);
}
/* ---------- Field-visit trips: Home → customers → Home, road km × ₹/km (fuel reimbursement) ---------- */
const TF = { from: '', to: '', user: '' };
const kmTxt = m => m == null ? '' : m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m + ' m';
// the phone's GPS point: high accuracy, a fresh reading (never a cached one), second try if the first is rough
function gpsNow(msg) {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) return no(new Error('This phone/browser cannot give the location.'));
    if (msg) toast(msg, 15000);
    let best = null, tries = 0;
    const one = () => navigator.geolocation.getCurrentPosition(p => {
      const c = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), acc: Math.round(p.coords.accuracy) };
      if (!best || c.acc < best.acc) best = c;
      if (best.acc > 80 && ++tries < 3) return setTimeout(one, 1500);
      $('#toast').classList.add('hidden'); ok(best);
    }, e => { $('#toast').classList.add('hidden'); best ? ok(best) : no(new Error(e.code === 1 ? 'Location permission was refused. Allow location for crm.bharatsteels.in in the browser settings and try again.' : 'Location could not be found. Turn on GPS and try again.')); },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    one();
  });
}
const tripRoute = t => (t.stops || []).map(s => s.kind === 'start' || s.kind === 'end' ? '🏠' : esc(s.label)).join(' → ');
const mapDir = t => 'https://www.google.com/maps/dir/' + (t.stops || []).map(s => `${s.lat},${s.lng}`).join('/');

async function tripPanel() {
  const box = $('#tripP'); if (!box || !canEdit()) return;
  let st; try { st = await api('/api/crm', { action: 'trip_state' }); } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const t = st.open, h = st.home;
  const stops = t ? t.stops.map(s => `<li><span class="muted small">${new Date(s.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span> ${s.kind === 'start' ? '🏠 Started from home' : s.kind === 'other' ? `➕ ${esc(s.other_type || 'Stop')}: ${esc(s.label)}` : '📍 ' + esc(s.label)}
      ${s.kind === 'customer' && s.place_new ? '<span class="chip">location saved</span>' : ''}${s.kind === 'customer' && s.ref_dist_m > st.near_m ? `<span class="chip bad">${kmTxt(s.ref_dist_m)} from saved location</span>` : ''}${s.kind === 'start' && s.ref_dist_m > st.near_m ? `<span class="chip bad">${kmTxt(s.ref_dist_m)} from home</span>` : ''}</li>`).join('') : '';
  box.innerHTML = `<div class="vbox" style="margin-bottom:14px"><h3 class="vsec">🚗 My trip today <span class="muted small" style="font-weight:400">· fuel paid at ${inr2(st.rate)}/km on road distance</span></h3>
    ${!h ? `<p class="small">First set your home location — do this <b>once, while you are at home</b>. Trips start and end there.</p><button class="btn" id="tpHome">🏠 Set my home location</button>`
    : `<div class="small muted" style="margin-bottom:8px">🏠 Home ${h.approved_at ? '✓ approved' : '<span class="chip warn">waiting for admin approval — km from/to home are paid once approved</span>'} · <a href="https://maps.google.com/?q=${h.lat},${h.lng}" target="_blank" rel="noopener">map</a>${t ? '' : ' · <a href="#" id="tpHome">change</a>'}</div>
      ${!t ? `<button class="btn" id="tpStart">▶ Start trip (at home)</button>`
      : `<ol style="margin:0 0 10px 18px;padding:0">${stops}</ol>
        <div class="toolbar"><button class="btn" id="tpCust">📍 Check in at customer</button><button class="btn sec" id="tpOther">➕ Other stop</button><span class="sp"></span><button class="btn" id="tpEnd" style="background:#a4262c">⏹ End trip (at home)</button></div>
        <div class="small muted" style="margin-top:6px">Tap check-in when you reach each place. <a href="#" id="tpUndo">Undo last check-in</a> · <a href="#" id="tpDisc">Discard this trip</a></div>`}`}
    ${(st.pending_homes || []).length ? `<div style="margin-top:12px;border-top:1px solid #e3e8f0;padding-top:10px"><b class="small">Home locations waiting for approval</b>
      ${st.pending_homes.map(p => `<div class="small" style="margin-top:6px">${esc(p.name || staffName(p.user_key))} · set ${fdt(p.set_at)} (±${p.acc ?? '?'} m) · <a href="https://maps.google.com/?q=${p.lat},${p.lng}" target="_blank" rel="noopener">see on map</a>
        <button class="btn sm" data-hap="${esc(p.user_key)}">Approve</button> <button class="btn sm sec" data-hrj="${esc(p.user_key)}">Reject</button></div>`).join('')}</div>` : ''}
  </div>`;
  const run = async (fn, okMsg) => { try { await fn(); if (okMsg) toast(okMsg); tripPanel(); } catch (e) { alert(e.message); } };
  if ($('#tpHome')) $('#tpHome').onclick = e => { e.preventDefault(); if (h && !confirm('Change your home location? It needs admin approval again.')) return;
    run(async () => { const p = await gpsNow('Getting your location…'); await api('/api/crm', { action: 'trip_home_set', ...p }); }, 'Home location saved — waiting for admin approval'); };
  const withFar = async (action, label) => { const p = await gpsNow('Getting your location…');
    try { return await api('/api/crm', { action, ...p }); }
    catch (e) { if (e.data?.far && confirm(e.message + `\n\n${label} anyway?`)) return api('/api/crm', { action, ...p, force: 1 }); throw e; } };
  if ($('#tpStart')) $('#tpStart').onclick = () => run(() => withFar('trip_start', 'Start the trip'), 'Trip started');
  if ($('#tpEnd')) $('#tpEnd').onclick = () => { if (!confirm('End the trip now? Do this when you are back home.')) return;
    run(async () => { const r = await withFar('trip_end', 'End the trip'); if (r?.trip) tripModal(r.trip); }); };
  if ($('#tpCust')) $('#tpCust').onclick = () => tripCheckin('customer');
  if ($('#tpOther')) $('#tpOther').onclick = () => tripCheckin('other');
  if ($('#tpUndo')) $('#tpUndo').onclick = e => { e.preventDefault(); if (confirm('Remove your last check-in?')) run(() => api('/api/crm', { action: 'trip_undo_stop' }), 'Last check-in removed'); };
  if ($('#tpDisc')) $('#tpDisc').onclick = e => { e.preventDefault(); if (confirm('Throw away this whole trip? Nothing from it will be paid.')) run(() => api('/api/crm', { action: 'trip_discard' }), 'Trip discarded'); };
  $$('[data-hap]').forEach(b => b.onclick = () => run(() => api('/api/crm', { action: 'trip_home_approve', user: b.dataset.hap }), 'Home approved'));
  $$('[data-hrj]').forEach(b => b.onclick = () => { if (confirm('Reject this home location? The person must set it again.')) run(() => api('/api/crm', { action: 'trip_home_approve', user: b.dataset.hrj, reject: 1 }), 'Rejected'); });
}

function tripCheckin(kind) {
  let pick = null, lt = null, LR = [];
  modal(`<h2>${kind === 'customer' ? '📍 Check in at customer' : '➕ Other stop'}</h2>
    ${kind === 'customer' ? `<div class="f" style="position:relative"><label>Customer *</label><input id="tcC" autocomplete="off" placeholder="🔎 Company name, phone or SAP code">
      <div id="tcL" class="hidden" style="position:absolute;left:0;right:0;top:100%;z-index:20;background:#fff;border:1px solid #cfd7e3;border-radius:8px;box-shadow:0 8px 24px rgba(10,43,102,.15);max-height:280px;overflow:auto"></div>
      <div class="small" id="tcI" style="margin-top:3px"></div></div>`
    : `<div class="fg"><div class="f"><label>Type</label><select id="tcT">${opts(['Office', 'Transporter', 'Supplier', 'Bank', 'Other'], 'Office', null)}</select></div>
      <div class="f"><label>Name / place *</label><input id="tcC" placeholder="e.g. BSC Ponneri office, ABC Transport"></div></div>`}
    <div class="f"><label>Note</label><input id="tcN" placeholder="optional"></div>
    <p class="small muted">Your phone's location is recorded when you tap Check in — do it at the place itself.</p>
    <div class="err" id="tcErr"></div><div class="acts"><span class="sp"></span><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="tcGo">Check in</button></div>`);
  if (kind === 'customer') {
    $('#tcC').addEventListener('input', () => { pick = null; $('#tcI').innerHTML = ''; clearTimeout(lt); const q = $('#tcC').value.trim();
      if (q.length < 2) { $('#tcL').classList.add('hidden'); return; }
      lt = setTimeout(async () => { let r; try { r = await api('/api/crm', { action: 'visit_lookup', q }); } catch { return; }
        if ($('#tcC').value.trim() !== q) return; LR = r.rows;
        $('#tcL').innerHTML = LR.length ? LR.map((x, i) => `<div data-i="${i}" style="padding:8px 10px;border-bottom:1px solid #eef1f5;cursor:pointer"><b>${esc(x.company)}</b><div class="small muted">${esc([x.city, x.phone].filter(Boolean).join(' · '))}${x.card_code ? ' · SAP ' + esc(x.card_code) : x.lead_id ? ' · Lead #' + x.lead_id : ''}</div></div>`).join('')
          : `<div style="padding:10px" class="small muted">Not found — the name you typed is used as a new customer.</div>`;
        $('#tcL').classList.remove('hidden');
        $$('#tcL [data-i]').forEach(el => el.onmousedown = e => { e.preventDefault(); const x = LR[+el.dataset.i]; pick = x; $('#tcC').value = x.company; $('#tcL').classList.add('hidden');
          $('#tcI').innerHTML = `✓ ${x.card_code ? 'SAP ' + esc(x.card_code) : x.lead_id ? 'Lead #' + x.lead_id : 'known customer'}`; });
      }, 300); });
    $('#tcC').addEventListener('blur', () => setTimeout(() => $('#tcL') && $('#tcL').classList.add('hidden'), 200));
  }
  $('#tcC').focus();
  $('#tcGo').onclick = async () => {
    const label = $('#tcC').value.trim(); if (!label) { $('#tcErr').textContent = kind === 'customer' ? 'Pick or type the customer' : 'Type the name / place'; return; }
    $('#tcGo').disabled = true; $('#tcErr').textContent = '';
    try {
      const p = await gpsNow('Getting your location…');
      const r = await api('/api/crm', { action: 'trip_stop', kind, label, card_code: pick?.card_code || '', lead_id: pick?.lead_id || '', other_type: $('#tcT')?.value || '', note: $('#tcN').value, ...p });
      closeModal();
      toast(r.place_new ? `Checked in — first visit, this customer's location is now saved` : r.ref_dist_m != null && r.ref_dist_m > r.near_m ? `Checked in, but you are ${kmTxt(r.ref_dist_m)} from this customer's saved location — this leg will be flagged` : 'Checked in', 6000);
      tripPanel();
    } catch (e) { $('#tcErr').textContent = e.message; $('#tcGo').disabled = false; }
  };
}

function tripModal(t, after) {
  const adm = isAdmin();
  const legs = t.stops.slice(1).map((s, i) => { const p = t.stops[i];
    const nm = x => x.kind === 'start' || x.kind === 'end' ? '🏠 Home' : x.kind === 'other' ? `${esc(x.other_type || 'Stop')}: ${esc(x.label)}` : esc(x.label);
    return `<tr><td class="small nowrap">${new Date(p.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} → ${new Date(s.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</td>
      <td>${nm(p)} → ${nm(s)}</td><td class="num"><b>${s.leg_km ?? '—'}</b>${s.leg_src && s.leg_src !== 'google' ? `<div class="small muted">${esc(s.leg_src)}</div>` : ''}</td>
      <td class="small">${s.flag ? `<span class="chip ${s.allowed ? 'ok' : 'bad'}">${s.allowed ? 'allowed' : 'not paid'}</span> ${esc(s.flag)}` : '<span class="chip ok">paid</span>'}
        ${adm && s.flag ? ` <a href="#" data-allow="${s.id}" data-v="${s.allowed ? 0 : 1}">${s.allowed ? 'undo' : 'allow'}</a>` : ''}</td></tr>`; }).join('');
  modal(`<h2>Trip · ${fdate(t.trip_day)} · ${esc(staffName(t.user_key))}</h2>
    <div class="kpis"><div class="kpi"><div class="l">Total road km</div><div class="v">${t.total_km ?? '—'}</div></div>
      <div class="kpi"><div class="l">Paid km</div><div class="v">${t.pay_km ?? '—'}</div></div>
      <div class="kpi"><div class="l">Amount</div><div class="v">${t.status === 'open' ? '—' : inr2(t.amount)}</div><div class="s">@ ${inr2(t.rate)}/km</div></div></div>
    ${t.status === 'open' ? '<p class="small muted">Trip still running — km are worked out when it ends.</p>' : ''}
    <div class="tw"><table><tr><th>Time</th><th>Leg</th><th class="num">km</th><th>Check</th></tr>${legs || '<tr><td colspan="4" class="muted">No legs yet</td></tr>'}</table></div>
    <div class="acts">${adm ? `<button class="btn danger" id="tmDel">Delete trip</button><button class="btn sec" id="tmRe">Recalculate</button>` : ''}<a class="btn sec" href="${mapDir(t)}" target="_blank" rel="noopener">Route on Google Maps ↗</a><span class="sp"></span><button class="btn" onclick="closeModal()">Close</button></div>`, 'wide');
  const again = async () => { const r = await api('/api/crm', { action: 'trip_list', from: t.trip_day, to: t.trip_day, user: t.user_key }); const n = r.trips.find(x => x.id === t.id); if (n) tripModal(n, after); else closeModal(); after && after(); };
  $$('[data-allow]').forEach(a => a.onclick = async e => { e.preventDefault(); try { await api('/api/crm', { action: 'trip_allow', stop_id: +a.dataset.allow, allowed: a.dataset.v === '1' }); again(); } catch (er) { alert(er.message); } });
  if ($('#tmRe')) $('#tmRe').onclick = async () => { try { await api('/api/crm', { action: 'trip_recompute', id: t.id }); toast('Recalculated'); again(); } catch (er) { alert(er.message); } };
  if ($('#tmDel')) $('#tmDel').onclick = async () => { if (!confirm('Delete this trip permanently? It will not be paid.')) return; try { await api('/api/crm', { action: 'trip_delete', id: t.id }); closeModal(); after && after(); } catch (er) { alert(er.message); } };
}

async function viewTrips() {
  loading();
  if (!TF.from) { const n = new Date(); TF.from = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-01`; }
  const d = await api('/api/crm', { action: 'trip_list', from: TF.from, to: TF.to, user: TF.user });
  TF.from = d.from; TF.to = d.to;
  const closed = d.trips.filter(t => t.status === 'closed');
  const sum = k => Math.round(closed.reduce((a, t) => a + (Number(t[k]) || 0), 0) * 100) / 100;
  const people = [...new Set(d.trips.map(t => t.user_key))];
  $('#main').innerHTML = `<h1 class="pg">Field visits</h1>
    <div class="toolbar">${visitTabs()}</div>
    <p class="pgsub">Each trip runs Home → customers → Home. Every leg's km is the <b>road distance</b> between the two check-ins; a leg is paid at ${inr2(d.rate)}/km unless a check fails (not starting/ending at home, checking in away from the customer, impossible speed, weak GPS).</p>
    <div class="kpis"><div class="kpi"><div class="l">Trips</div><div class="v">${closed.length}</div><div class="s">${fdate(TF.from)} – ${fdate(TF.to)}</div></div>
      <div class="kpi"><div class="l">Road km</div><div class="v">${sum('total_km')}</div></div>
      <div class="kpi"><div class="l">Paid km</div><div class="v">${sum('pay_km')}</div><div class="s">${Math.round((sum('total_km') - sum('pay_km')) * 10) / 10} km flagged</div></div>
      <div class="kpi"><div class="l">Fuel reimbursement</div><div class="v">${inr2(sum('amount'))}</div></div></div>
    <div class="toolbar"><input type="date" id="tF" value="${TF.from}"> <span class="muted small">to</span> <input type="date" id="tT" value="${TF.to}">
      ${d.admin ? `<select id="tU">${opts([['', 'Everyone'], ...S.meta.staff.map(x => [x.email, x.name || x.email])], TF.user, null)}</select>` : ''}<span class="sp"></span>
      <button class="btn sec" id="tX">⤓ Excel</button></div>
    ${d.trips.length ? `<div class="tw"><table><tr><th>Date</th>${d.admin ? '<th>Person</th>' : ''}<th>Route</th><th class="num">Road km</th><th class="num">Paid km</th><th class="num">Amount</th><th>Checks</th></tr>
      ${d.trips.map(t => { const fl = t.stops.filter(s => s.flag && !s.allowed).length;
        return `<tr class="click" data-t="${t.id}"><td class="nowrap">${fdate(t.trip_day)}</td>${d.admin ? `<td class="small">${esc(staffName(t.user_key))}</td>` : ''}
        <td class="small">${tripRoute(t)}</td><td class="num">${t.status === 'open' ? '<span class="chip info">running</span>' : t.total_km}</td><td class="num">${t.pay_km ?? ''}</td><td class="num">${t.status === 'open' ? '' : inr2(t.amount)}</td>
        <td>${t.status === 'open' ? '' : fl ? `<span class="chip bad">${fl} leg${fl > 1 ? 's' : ''} not paid</span>` : '<span class="chip ok">all paid</span>'}</td></tr>`; }).join('')}</table></div>`
    : '<div class="empty">No trips in this period. Start one from the Visits tab when you leave home.</div>'}`;
  bindVisitTabs();
  $$('tr[data-t]').forEach(tr => tr.onclick = () => tripModal(d.trips.find(t => t.id === +tr.dataset.t), viewTrips));
  $('#tF').onchange = $('#tT').onchange = () => { TF.from = $('#tF').value; TF.to = $('#tT').value; viewTrips(); };
  if ($('#tU')) $('#tU').onchange = e => { TF.user = e.target.value; viewTrips(); };
  $('#tX').onclick = async () => {
    const X = await excel(), wb = new X.Workbook();
    const hdr = ws => { ws.getRow(1).eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0A2B66' } }; }); ws.views = [{ state: 'frozen', ySplit: 1 }]; };
    const s1 = wb.addWorksheet('Summary by person');
    s1.columns = [{ header: 'Person', width: 28 }, { header: 'Trips', width: 8 }, { header: 'Road km', width: 11 }, { header: 'Paid km', width: 11 }, { header: 'Rate ₹/km', width: 10 }, { header: 'Amount ₹', width: 13 }];
    people.forEach(u => { const ts = closed.filter(t => t.user_key === u); if (!ts.length) return; const k = f => Math.round(ts.reduce((a, t) => a + (Number(t[f]) || 0), 0) * 100) / 100;
      s1.addRow([staffName(u), ts.length, k('total_km'), k('pay_km'), d.rate, k('amount')]); });
    const s2 = wb.addWorksheet('Trips');
    s2.columns = [{ header: 'Date', width: 12 }, { header: 'Person', width: 24 }, { header: 'Route', width: 60 }, { header: 'Road km', width: 10 }, { header: 'Paid km', width: 10 }, { header: 'Amount ₹', width: 12 }];
    closed.forEach(t => s2.addRow([t.trip_day, staffName(t.user_key), t.stops.map(s => s.kind === 'start' || s.kind === 'end' ? 'Home' : s.label).join(' → '), t.total_km, t.pay_km, t.amount]));
    const s3 = wb.addWorksheet('Legs');
    s3.columns = [{ header: 'Date', width: 12 }, { header: 'Person', width: 22 }, { header: 'From', width: 32 }, { header: 'To', width: 32 }, { header: 'Left', width: 9 }, { header: 'Reached', width: 9 }, { header: 'km', width: 8 }, { header: 'Paid', width: 7 }, { header: 'Check', width: 50 }, { header: 'Distance source', width: 12 }];
    const tm = v => new Date(v).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    closed.forEach(t => t.stops.slice(1).forEach((s, i) => { const p = t.stops[i], nm = x => x.kind === 'start' || x.kind === 'end' ? 'Home' : x.label;
      s3.addRow([t.trip_day, staffName(t.user_key), nm(p), nm(s), tm(p.at), tm(s.at), s.leg_km, !s.flag || s.allowed ? 'Yes' : 'No', s.flag ? (s.allowed ? 'Allowed by admin: ' : '') + s.flag : '', s.leg_src || '']); }));
    [s1, s2, s3].forEach(hdr);
    s1.getColumn(6).numFmt = s2.getColumn(6).numFmt = '#,##0.00';
    s3.eachRow((r, n) => { if (n > 1 && r.getCell(8).value === 'No') r.eachCell(c => c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE2E1' } }); });
    const buf = await wb.xlsx.writeBuffer(), a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf])); a.download = `Fuel km ${TF.from} to ${TF.to}.xlsx`; a.click();
  };
}
const visitTabs = () => `<div class="seg" id="vTab"><button data-tab="" class="${VF.tab ? '' : 'on'}">📋 Visits</button><button data-tab="trips" class="${VF.tab === 'trips' ? 'on' : ''}">🚗 Trips &amp; fuel km</button></div>`;
function bindVisitTabs() { $$('#vTab button').forEach(b => b.onclick = () => { VF.tab = b.dataset.tab; viewVisits(); }); }
/* ---------- Campaigns: WhatsApp (WATI) and email to everyone / leads / customers, by product type ---------- */
const CA_AUD = { all: 'Everyone (customers + leads + open enquiries)', leads: 'Leads & open enquiries only (not yet customers)', customers: 'SAP customers only' };
let CAtick = null;
async function viewCampaigns() {
  if (!isAdmin()) { $('#main').innerHTML = '<div class="empty">Campaigns are for admins.</div>'; return; }
  loading();
  const d = await api('/api/crm', { action: 'camp_list' });
  const sending = d.rows.some(c => c.status === 'sending' && c.em_pending);
  $('#main').innerHTML = `<h1 class="pg">Campaigns</h1>
    <p class="pgsub">Send one WhatsApp template (through WATI) and / or an email (from connect@bharatsteels.in) to everyone, only leads, or only customers — filtered by product type. Replies, deliveries and unsubscribes are tracked here.</p>
    <div class="toolbar"><button class="btn" id="caNew">+ New campaign</button><span class="sp"></span>${sending ? '<span class="chip info">Emails going out (~28 a minute) — keep this page open to speed it up, or it continues every 15 minutes</span>' : ''}</div>
    ${d.rows.length ? `<div class="tw"><table><tr><th>Campaign</th><th>Sent to</th><th>WhatsApp</th><th>Email</th><th>Status</th></tr>
      ${d.rows.map(c => `<tr class="click" data-ca="${c.id}"><td><b>${esc(c.name)}</b><div class="small muted">${fdt(c.created_at)} · ${esc(staffName(c.created_by))}</div></td>
        <td class="small">${esc(CA_AUD[c.audience] || c.audience)}${(c.products || []).length ? `<div class="muted">${c.products.map(esc).join(', ')}</div>` : ''}</td>
        <td class="small">${c.wa_total ? `${c.wa_sent}/${c.wa_total} sent · ${c.wa_delivered} delivered · ${c.wa_read} read · <b>${c.wa_replied} replied</b>${c.wa_failed ? ` · <span style="color:#a4262c">${c.wa_failed} failed</span>` : ''}` : '—'}</td>
        <td class="small">${c.em_total ? `${c.em_sent}/${c.em_total} sent${c.em_pending ? ` · ${c.em_pending} waiting` : ''}${c.em_failed ? ` · <span style="color:#a4262c">${c.em_failed} failed</span>` : ''}${c.unsub ? ` · ${c.unsub} unsubscribed` : ''}` : '—'}</td>
        <td><span class="chip ${c.status === 'done' ? 'ok' : c.status === 'sending' ? 'info' : ''}">${esc(c.status)}</span></td></tr>`).join('')}</table></div>`
    : '<div class="empty">No campaigns yet.</div>'}`;
  $('#caNew').onclick = campaignNew;
  $$('[data-ca]').forEach(tr => tr.onclick = () => campaignView(+tr.dataset.ca));
  clearInterval(CAtick);
  if (sending) CAtick = setInterval(async () => { if (!location.hash.startsWith('#/campaigns')) return clearInterval(CAtick);
    try { await api('/api/crm', { action: 'camp_tick' }); if (!$('#modalRoot .modal')) viewCampaigns(); } catch { /* next round */ } }, 60000);
}

async function campaignNew() {
  const m = await api('/api/crm', { action: 'camp_meta' });
  const T = m.templates;
  modal(`<h2>New campaign</h2>
    <div class="f"><label>Campaign name *</label><input id="caN" placeholder="e.g. HR Plate price offer – Dec 2026"></div>
    <div class="fg"><div class="f"><label>Send by</label><div><label class="small"><input type="checkbox" id="caW" ${m.wa ? 'checked' : 'disabled'}> WhatsApp (WATI)</label>
      &nbsp; <label class="small"><input type="checkbox" id="caE" ${m.email ? '' : 'disabled'}> Email from ${esc(m.mailbox)}</label></div></div>
      <div class="f"><label>Send to</label><select id="caA">${opts(Object.entries(CA_AUD), 'all', null)}</select></div></div>
    <div class="f"><label>Product type <span class="muted small">(none ticked = all)</span></label><div>${m.cats.map(c => `<label class="small" style="margin-right:14px"><input type="checkbox" class="caP" value="${esc(c.key)}"> ${esc(c.label)}</label>`).join('')}</div></div>
    <div id="caPv" class="small" style="background:#f4f6f8;border-radius:8px;padding:10px;margin:6px 0 12px">Counting…</div>
    <div id="caWbox"><h3 class="vsec">WhatsApp</h3>
      <div class="f"><label>Approved WATI template *</label><select id="caT"><option value="">— pick —</option>${T.map(t => `<option value="${esc(t.name)}">${esc(t.name)}${t.category ? ' · ' + esc(t.category) : ''}</option>`).join('')}</select></div>
      <div id="caTb" class="small muted"></div><div id="caTv"></div></div>
    <div id="caEbox" class="hidden"><h3 class="vsec">Email</h3>
      <div class="f"><label>Subject *</label><input id="caS" placeholder="Use {name} or {company} to personalise"></div>
      <div class="f"><label>Message * <span class="muted small">— plain text, or paste the HTML of your emailer. {name} and {company} are filled in for each person. An unsubscribe line is added at the bottom.</span></label><textarea id="caH" rows="9"></textarea></div></div>
    <div class="fg"><div class="f"><label>Test to my WhatsApp</label><input id="caTp" placeholder="mobile" value="${esc(S.me.mobile || '')}"></div>
      <div class="f"><label>Test to my email</label><input id="caTe" placeholder="email" value="${esc(/@/.test(S.me.email || '') ? S.me.email : '')}"></div></div>
    <div class="small" id="caTr"></div>
    <div class="err" id="caErr"></div>
    <div class="acts"><button class="btn sec" id="caTest">Send test</button><span class="sp"></span><button class="btn sec" onclick="closeModal()">Cancel</button><button class="btn" id="caGo">Send campaign</button></div>`, 'wide');
  let pv = null;
  const prods = () => $$('.caP').filter(x => x.checked).map(x => x.value);
  const preview = async () => { $('#caPv').textContent = 'Counting…';
    try { pv = await api('/api/crm', { action: 'camp_preview', audience: $('#caA').value, products: prods() });
      $('#caPv').innerHTML = `<b>${pv.total}</b> people — ${pv.kinds.customer} customers, ${pv.kinds.lead} leads, ${pv.kinds.enquiry} open enquiries ·
        <b>${pv.wa}</b> with a WhatsApp number · <b>${pv.em}</b> with an email
        <div class="muted" style="margin-top:4px">${m.cats.map(c => `${esc(c.label)}: ${pv.per[c.key] || 0}`).join(' · ')}${prods().length ? '' : ` · product not known: ${pv.untyped}`} · unsubscribed people are left out</div>`; }
    catch (e) { $('#caPv').textContent = e.message; } };
  $('#caA').onchange = preview; $$('.caP').forEach(x => x.onchange = preview); preview();
  const showBoxes = () => { $('#caWbox').classList.toggle('hidden', !$('#caW').checked); $('#caEbox').classList.toggle('hidden', !$('#caE').checked); };
  $('#caW').onchange = $('#caE').onchange = showBoxes; showBoxes();
  $('#caT').onchange = () => { const t = T.find(x => x.name === $('#caT').value);
    $('#caTb').innerHTML = t ? `<div style="white-space:pre-wrap;background:#eef7ee;border-radius:8px;padding:8px;margin:4px 0">${esc(t.body)}</div>${t.header ? 'Header: ' + esc(t.header) : ''}` : '';
    $('#caTv').innerHTML = t ? t.vars.map(v => `<div class="fg"><div class="f"><label>{{${esc(v)}}}</label><select data-cav="${esc(v)}">${opts([['name', 'Contact name (or company)'], ['company', 'Company name'], ['text', 'Fixed text…']], /name/i.test(v) ? 'name' : /company|firm/i.test(v) ? 'company' : 'text', null)}</select></div>
      <div class="f"><label>&nbsp;</label><input data-cat="${esc(v)}" placeholder="text (for Fixed text); {name} / {company} allowed"></div></div>`).join('') : ''; };
  const body = () => { const wa_params = {}; $$('[data-cav]').forEach(s => { wa_params[s.dataset.cav] = { src: s.value, text: $(`[data-cat="${s.dataset.cav}"]`).value }; });
    return { name: $('#caN').value.trim(), channels: [$('#caW').checked && 'whatsapp', $('#caE').checked && 'email'].filter(Boolean), audience: $('#caA').value, products: prods(),
      wa_template: $('#caT').value, wa_params, em_subject: $('#caS').value, em_html: $('#caH').value }; };
  $('#caTest').onclick = async () => { const b = body(); $('#caTr').textContent = 'Sending test…';
    try { const r = await api('/api/crm', { action: 'camp_test', ...b, phone: b.channels.includes('whatsapp') ? $('#caTp').value : '', email: b.channels.includes('email') ? $('#caTe').value : '' });
      $('#caTr').innerHTML = [r.wa && 'WhatsApp: ' + esc(r.wa), r.em && 'Email: ' + esc(r.em)].filter(Boolean).join('<br>') || 'Fill in a test number / email'; }
    catch (e) { $('#caTr').textContent = e.message; } };
  $('#caGo').onclick = async () => { const b = body(); $('#caErr').textContent = '';
    if (!pv) return;
    const n = [b.channels.includes('whatsapp') && `${pv.wa} on WhatsApp`, b.channels.includes('email') && `${pv.em} by email`].filter(Boolean).join(' and ');
    if (!confirm(`Send "${b.name || 'this campaign'}" to ${n}?\n\nThis cannot be undone.`)) return;
    $('#caGo').disabled = true;
    try { const r = await api('/api/crm', { action: 'camp_send', ...b }); closeModal();
      toast(`Campaign started: ${r.wa ? r.wa + ' WhatsApp' : ''}${r.wa && r.em ? ', ' : ''}${r.em ? r.em + ' emails (going out ~28 a minute)' : ''}`, 8000); viewCampaigns(); }
    catch (e) { $('#caErr').textContent = e.message; $('#caGo').disabled = false; } };
}

async function campaignView(id) {
  const d = await api('/api/crm', { action: 'camp_get', id }), c = d.c, R = d.rcpts;
  const n = f => R.filter(f).length;
  const KL = { customer: 'Customer', lead: 'Lead', enquiry: 'Enquiry' };
  modal(`<h2>${esc(c.name)}</h2>
    <div class="small muted">${fdt(c.created_at)} · ${esc(CA_AUD[c.audience] || c.audience)}${(c.products || []).length ? ' · ' + c.products.map(esc).join(', ') : ''}${c.wa_template ? ' · template ' + esc(c.wa_template) : ''}${c.em_subject ? ' · email "' + esc(c.em_subject) + '"' : ''}</div>
    ${c.wa_result ? `<div class="small" style="margin:6px 0">${esc(c.wa_result)}</div>` : ''}
    <div class="kpis"><div class="kpi"><div class="l">WhatsApp replied</div><div class="v">${n(r => r.wa_status === 'replied')}</div><div class="s">${n(r => ['read', 'replied'].includes(r.wa_status))} read · ${n(r => ['delivered', 'read', 'replied'].includes(r.wa_status))} delivered · ${n(r => r.wa_status === 'failed')} failed</div></div>
      <div class="kpi"><div class="l">Emails sent</div><div class="v">${n(r => r.em_status === 'sent')}</div><div class="s">${n(r => ['pending', 'sending'].includes(r.em_status))} waiting · ${n(r => r.em_status === 'failed')} failed · ${n(r => r.unsub_at)} unsubscribed</div></div></div>
    <div class="tw" style="max-height:52vh;overflow:auto"><table><tr><th>Who</th><th>WhatsApp</th><th>Email</th><th>Reply</th></tr>
      ${R.map(r => `<tr><td><b>${esc(r.company || '')}</b><div class="small muted">${esc(KL[r.kind] || r.kind)} ${esc(r.ref || '')}${r.contact ? ' · ' + esc(r.contact) : ''}</div></td>
        <td class="small">${r.phone ? `+${esc(r.phone)}<br><span class="chip ${r.wa_status === 'failed' ? 'bad' : r.wa_status === 'replied' ? 'ok' : ''}">${esc(r.wa_status || '')}</span>${r.wa_err ? `<div class="muted">${esc(r.wa_err)}</div>` : ''}` : '—'}</td>
        <td class="small">${r.email ? `${esc(r.email)}<br><span class="chip ${r.em_status === 'failed' ? 'bad' : r.em_status === 'sent' ? 'ok' : ''}">${esc(r.em_status || '')}</span>${r.unsub_at ? ' <span class="chip warn">unsubscribed</span>' : ''}${r.em_err ? `<div class="muted">${esc(r.em_err)}</div>` : ''}` : '—'}</td>
        <td class="small">${r.reply_text ? `<div style="white-space:pre-wrap">${esc(r.reply_text)}</div><div class="muted">${fdt(r.replied_at)}</div>` : ''}</td></tr>`).join('')}</table></div>
    <div class="acts">${c.status === 'sending' ? '<button class="btn danger" id="caStop">Stop sending emails</button>' : ''}<button class="btn sec" id="caX">⤓ Excel</button><span class="sp"></span><button class="btn" onclick="closeModal()">Close</button></div>`, 'wide');
  if ($('#caStop')) $('#caStop').onclick = async () => { if (!confirm('Stop sending the remaining emails?')) return; await api('/api/crm', { action: 'camp_stop', id }); closeModal(); viewCampaigns(); };
  $('#caX').onclick = async () => {
    const X = await excel(), wb = new X.Workbook(), ws = wb.addWorksheet('Recipients');
    ws.columns = ['Type', 'Ref', 'Company', 'Contact', 'Mobile', 'WhatsApp status', 'WhatsApp error', 'Email', 'Email status', 'Email error', 'Unsubscribed', 'Replied at', 'Reply', 'Product types'].map(h => ({ header: h, width: /Reply|error|Company/.test(h) ? 34 : 16 }));
    R.forEach(r => ws.addRow([KL[r.kind] || r.kind, r.ref, r.company, r.contact, r.phone, r.wa_status, r.wa_err, r.email, r.em_status, r.em_err, r.unsub_at ? 'Yes' : '', r.replied_at ? fdt(r.replied_at) : '', r.reply_text, r.products]));
    ws.getRow(1).eachCell(x => { x.font = { bold: true, color: { argb: 'FFFFFFFF' } }; x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0A2B66' } }; }); ws.views = [{ state: 'frozen', ySplit: 1 }];
    ws.eachRow((row, i) => { if (i > 1 && row.getCell(12).value) row.eachCell(x => x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2F0D9' } }); });
    const buf = await wb.xlsx.writeBuffer(), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf])); a.download = `Campaign - ${c.name.replace(/[^\w -]+/g, '')}.xlsx`; a.click();
  };
}
// Revive an expired quotation: reason + new valid-until date → back to Sent (the reason is kept on the quotation and in its activity)
function quoteReviveModal(q, done, vd) {
  const days = Number(vd) || 3, def = addDays(today(), Math.max(days, 1));
  const REASONS = ['Customer still interested', 'Customer asked for more time', 'Rates still valid', 'Waiting for PO / approval', 'Price negotiation going on'];
  modal(`<h2>♻ Revive ${esc(q.ref)}</h2><p class="small muted">${esc(q.company)} · ${inrShort(q.total)} · expired on ${fdate(q.valid_until)}. It goes back to <b>Sent</b> with the new validity.</p>
    <div class="f"><label>Reason for reviving</label><div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:6px">${REASONS.map(x => `<button class="btn sm sec" data-rvr="${esc(x)}">${esc(x)}</button>`).join('')}</div>
      <textarea id="rvR" rows="3" maxlength="500" placeholder="e.g. Customer called, will place the PO this week at the same rate"></textarea></div>
    <div class="fg"><div class="f" style="max-width:220px"><label>New valid until</label><input type="date" id="rvU" min="${today()}" value="${def}"></div></div>
    <div class="err" id="rvE"></div>
    <div class="acts"><span class="sp"></span><button class="btn sec" id="rvC">Cancel</button><button class="btn" id="rvS">♻ Revive quotation</button></div>`);
  $$('[data-rvr]').forEach(b => b.onclick = () => { const t = $('#rvR'); t.value = t.value.trim() ? t.value.trim() + ' — ' + b.dataset.rvr : b.dataset.rvr; t.focus(); });
  $('#rvC').onclick = closeModal;
  $('#rvS').onclick = async () => {
    const reason = $('#rvR').value.trim(); if (!reason) { $('#rvE').textContent = 'Write the reason for reviving it'; return; }
    $('#rvS').disabled = true;
    try { const r = await api('/api/crm', { action: 'quote_revive', id: q.id, reason, valid_until: $('#rvU').value }); closeModal(); toast(`${q.ref} revived — valid till ${fdate(r.valid_until)}`); if (done) done(); }
    catch (e) { $('#rvE').textContent = e.message; $('#rvS').disabled = false; }
  };
}
// Notes column (Quotations / Enquiries): one note per row — + adds it, 👁 views it; editing keeps the earlier versions below with dates
const noteBtn = (kind, id, has) => has ? `<button class="btn sm sec" data-rnote="${kind}:${id}" title="View the note" style="padding:2px 9px">👁</button>`
  : canEdit() ? `<button class="btn sm sec" data-rnote="${kind}:${id}" title="Add a note" style="padding:2px 9px;font-weight:700">+</button>` : '<span class="muted">—</span>';
const bindNoteBtns = done => $$('[data-rnote]').forEach(b => b.onclick = e => { e.stopPropagation(); const i = b.dataset.rnote.indexOf(':'), k = b.dataset.rnote.slice(0, i), id = b.dataset.rnote.slice(i + 1); rowNoteModal(k, k === 'mail' ? id : +id, done); });
// quick reasons for an enquiry that stays open (Jan 2027)
const NOTE_PICKS = ['📵 Customer not reachable', '⏸ Kept open intentionally', '⏳ Waiting for customer reply', '📞 Call back later'];
async function rowNoteModal(kind, id, done) {
  let d = await api('/api/crm', { action: 'row_note_get', kind, id }), changed = false;
  const who = (by, at) => `${esc(staffName(by) || by || '')} · ${fdt(at)}`;
  const paint = edit => {
    const n = d.note;
    $('#rnB').innerHTML = edit ? `${kind !== 'quote' ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">${NOTE_PICKS.map((p, i) => `<button class="btn sm sec" data-np="${i}">${esc(p)}</button>`).join('')}</div>` : ''}<textarea id="rnT" rows="5" maxlength="3000" style="width:100%" placeholder="e.g. Called twice, no answer — will try again Monday / Kept open: customer finalising the project">${esc(n?.note || '')}</textarea>
        <div class="err" id="rnE"></div><div class="acts" style="margin-top:6px"><span class="sp"></span>${n ? '<button class="btn sec" id="rnX">Cancel</button>' : ''}<button class="btn" id="rnS">Save</button></div>`
      : `<div style="white-space:pre-wrap;background:#F7F9FC;border:1px solid #E5EAF0;border-radius:8px;padding:10px">${esc(n.note)}</div>
        <div class="small muted" style="margin-top:4px">${n.history.length ? 'Last edited by ' : 'By '}${who(n.updated_by, n.updated_at)}</div>
        ${canEdit() ? '<div class="acts" style="margin-top:6px"><span class="sp"></span><button class="btn sec" id="rnEd">✎ Edit</button></div>' : ''}`;
    $('#rnH').innerHTML = n && n.history.length ? `<h3 style="margin:14px 0 4px">Edit history</h3>${n.history.map(h => `<div style="border-top:1px solid #EEF2F6;padding:7px 0">
        <div class="small muted">${who(h.by, h.at)}</div><div class="small" style="white-space:pre-wrap;margin-top:2px">${esc(h.note)}</div></div>`).join('')}` : '';
    $$('#rnB [data-np]').forEach(b => b.onclick = () => { const t = $('#rnT'), line = `${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}: ${NOTE_PICKS[+b.dataset.np].replace(/^\S+\s/, '')} – `;
      t.value = t.value.trim() ? t.value.trimEnd() + '\n' + line : line; t.focus(); t.setSelectionRange(t.value.length, t.value.length); });
    if ($('#rnEd')) $('#rnEd').onclick = () => paint(true);
    if ($('#rnX')) $('#rnX').onclick = () => paint(false);
    if ($('#rnS')) { $('#rnT').focus(); $('#rnS').onclick = async () => {
      const note = $('#rnT').value.trim(); if (!note) { $('#rnE').textContent = 'Write the note'; return; }
      $('#rnS').disabled = true;
      try { d = await api('/api/crm', { action: 'row_note_save', kind, id, note }); changed = true; toast('Note saved'); paint(false); }
      catch (e) { $('#rnE').textContent = e.message; $('#rnS').disabled = false; }
    }; }
  };
  modal(`<h2>Notes — ${esc(d.ref)}</h2><div id="rnB"></div><div id="rnH"></div>
    <div class="acts"><span class="sp"></span><button class="btn sec" id="rnC">Close</button></div>`);
  paint(!d.note);
  $('#rnC').onclick = () => { closeModal(); if (changed && done) done(); };
}
// Notes on a quotation: what was spoken with the customer (call, WhatsApp, visit …); shared by all revisions of the quotation
async function quoteNotesModal(id, done) {
  let d = await api('/api/crm', { action: 'quote_notes', id }), changed = false;
  const HOW = ['Call', 'WhatsApp', 'Email', 'Visit', 'Meeting', 'Other'];
  const paint = () => {
    $('#qnL').innerHTML = d.notes.length ? d.notes.map(n => `<div style="border-bottom:1px solid #EEF2F6;padding:8px 0">
        <div class="small muted">${n.how ? `<span class="chip info">${esc(n.how)}</span> ` : ''}${esc(staffName(n.created_by) || n.created_by || '')} · ${fdt(n.created_at)}${n.quote_ref && n.quote_ref !== d.ref ? ' · on ' + esc(n.quote_ref) : ''}
          ${isAdmin() || n.created_by === S.me.email || n.created_by === S.me.key ? ` · <a href="#" data-qnd="${n.id}">delete</a>` : ''}</div>
        <div style="white-space:pre-wrap;margin-top:3px">${esc(n.note)}</div></div>`).join('') : '<p class="small muted">No notes yet.</p>';
    $$('[data-qnd]').forEach(a => a.onclick = async e => { e.preventDefault(); if (!confirm('Delete this note?')) return;
      d = await api('/api/crm', { action: 'quote_note_del', id, note_id: +a.dataset.qnd }); changed = true; paint(); });
  };
  modal(`<h2>Notes — ${esc(d.ref)}</h2>
    ${canEdit() ? `<div class="fg"><div class="f" style="max-width:160px"><label>How</label><select id="qnH">${opts(HOW, 'Call', null)}</select></div></div>
      <div class="f"><label>What was discussed with the customer</label><textarea id="qnT" rows="4" maxlength="2000" placeholder="e.g. Spoke to Mr. Kumar — asked for ₹500/MT less on ISMC 150, will confirm by Friday"></textarea></div>
      <div class="err" id="qnE"></div><div class="acts" style="margin-top:0"><span class="sp"></span><button class="btn" id="qnS">Save note</button></div>` : ''}
    <div id="qnL"></div>
    <div class="acts"><span class="sp"></span><button class="btn sec" id="qnC">Close</button></div>`);
  paint();
  $('#qnC').onclick = () => { closeModal(); if (changed && done) done(); };
  if ($('#qnS')) $('#qnS').onclick = async () => {
    const note = $('#qnT').value.trim(); if (!note) { $('#qnE').textContent = 'Write the note'; return; }
    $('#qnS').disabled = true;
    try { d = await api('/api/crm', { action: 'quote_note_add', id, how: $('#qnH').value, note }); changed = true; $('#qnT').value = ''; $('#qnE').textContent = ''; paint(); }
    catch (e) { $('#qnE').textContent = e.message; }
    $('#qnS').disabled = false;
  };
}
async function visitModal(v, done) {
  const M = S.vMeta || await api('/api/crm', { action: 'visits' }); S.vMeta = M;
  const ro = !canEdit() || (v.id && !isAdmin() && v.created_by !== S.me.key && v.by_email !== S.me.key);
  const pad = n => String(n).padStart(2, '0');
  const local = x => { const t = x ? new Date(x) : new Date(); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`; };
  let kind = v.kind || 'site';
  modal(`<h2>${v.id ? 'Field visit' : 'Record visit'}${v.lead_id ? ` <span class="chip">lead #${v.lead_id}</span>` : ''}</h2>
    <div class="vbox"><h3 class="vsec">📎 Attachments &amp; scan</h3>
      <div class="toolbar" style="margin-bottom:6px">${ro ? '' : `<label class="btn sm" style="cursor:pointer">📷 Scan card / document<input type="file" id="vmOcr" accept="image/*,application/pdf" hidden></label>
        <span id="vmOcrTo" class="small">Fill into <select id="vmOcrT"><option value="company">Company details</option><option value="contractor">Contractor details</option></select></span>
        <label class="btn sm sec" style="cursor:pointer">📎 Add files<input type="file" id="vmFile" multiple hidden></label>`}</div>
      <div class="small muted" id="vmOcrR" style="margin-bottom:6px">${ro ? '' : 'Start here: scan a visiting card, letterhead, name board or enquiry and the form below fills in. Photos and files are saved with the visit and the lead.'}</div>
      <div id="vmFiles" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px"></div></div>
    <div class="f"><div class="seg" id="vmK"><button type="button" data-k="office">🏢 Office visit</button><button type="button" data-k="site">📍 Site visit</button></div>
      <div class="small muted" id="vmKh" style="margin-top:4px"></div></div>
    <div class="f"><label>Customer</label><div class="seg" id="vmT"><button type="button" data-t="existing">Existing customer</button><button type="button" data-t="new">New customer</button></div>
      <div class="small muted" id="vmTh" style="margin-top:4px"></div></div>
    <div class="fg">
      <div class="f"><label>Date &amp; time *</label><input id="vmAt" type="datetime-local" value="${local(v.visit_at)}"></div>
      <div class="f"><label id="vmByL">Visited by</label><select id="vmBy">${opts(S.meta.staff.map(s => [s.email, s.name || s.email]), v.by_email || S.me.key, null)}</select></div>
      <div class="f"><label>Purpose</label><select id="vmPu">${opts(M.purposes, v.purpose, '—')}</select></div>
    </div>
    <div class="vbox"><h3 class="vsec">🏢 Company details</h3><div class="fg">
      <div class="f" style="grid-column:1/-1;position:relative"><label>Company *</label><input id="vmC" autocomplete="off" value="${esc(v.company || '')}">
        <div id="vmCl" class="hidden" style="position:absolute;left:0;right:0;top:100%;z-index:20;background:#fff;border:1px solid #cfd7e3;border-radius:8px;box-shadow:0 8px 24px rgba(10,43,102,.15);max-height:300px;overflow:auto"></div>
        <div class="small" id="vmCi2" style="margin-top:3px"></div></div>
      <div class="f"><label>Contact person</label><input id="vmP" value="${esc(v.contact || '')}"></div>
      <div class="f"><label>Phone</label><input id="vmPh" inputmode="tel" value="${esc(v.phone || '')}"></div>
      <div class="f"><label>Email</label><input id="vmE" type="email" value="${esc(v.email || '')}"></div>
      <div class="f" style="grid-column:1/-1"><label>Company address</label><input id="vmAd" value="${esc(v.address || '')}"></div>
      <div class="f"><label>Product interest</label><select id="vmPr">${opts(M.products, v.product, '—')}</select></div>
      <div class="f"><label>Estimated MT / month</label><input id="vmMt" type="number" min="0" step="0.5" value="${esc(v.est_mt ?? '')}"></div>
    </div></div>
    <div class="vbox" id="vmCoF"><h3 class="vsec">👷 Contractor details</h3><div class="fg">
      <div class="f" style="grid-column:1/-1"><label>Contractor name</label><input id="vmCo" value="${esc(v.contractor || '')}" placeholder="Contractor / builder working at the site"></div>
      <div class="f"><label>Contact person</label><input id="vmCoP" value="${esc(v.contractor_contact || '')}"></div>
      <div class="f"><label>Phone</label><input id="vmCoPh" inputmode="tel" value="${esc(v.contractor_phone || '')}"></div>
      <div class="f"><label>Email</label><input id="vmCoE" type="email" value="${esc(v.contractor_email || '')}"></div>
    </div></div>
    <div class="vbox" id="vmSiF"><h3 class="vsec">📍 Site details</h3><div class="fg">
      <div class="f" style="grid-column:1/-1"><label>Site address / project name</label><input id="vmSa" value="${esc(v.site_address || '')}" placeholder="e.g. Warehouse project, Oragadam SIPCOT"></div>
      <div class="f" id="vmLocF" style="grid-column:1/-1"><label>Site location</label><span class="small muted" id="vmLocT">${v.lat ? `✓ captured${v.loc_acc ? ` (±${v.loc_acc} m)` : ''} · <a href="https://maps.google.com/?q=${v.lat},${v.lng}" target="_blank" rel="noopener">open map</a>` : '📍 Your current location is captured automatically when you save — allow location if the phone asks.'}</span></div>
    </div></div>
    <div class="f"><label>What was discussed *</label><textarea id="vmDi" rows="4" placeholder="Requirement, sizes and grades, prices quoted, competitor rates, complaints, payment…">${esc(v.discussion || '')}</textarea></div>
    <div class="fg"><div class="f" style="grid-column:1/-1"><label>Outcome / next step</label><input id="vmOu" value="${esc(v.outcome || '')}" placeholder="e.g. send quotation for 20 MT plates, call on Monday"></div>
      <div class="f"><label>Next follow-up on <span class="muted small">(WhatsApp reminder)</span></label><input id="vmFu" type="date" value="${esc(d10(v.follow_up_at))}"></div>
      <div class="f"><label>At</label><input id="vmFt" type="time" value="${v.follow_up_ts ? new Date(v.follow_up_ts).toTimeString().slice(0, 5) : '10:00'}"></div>
    </div>
    ${v.lead_id || v.id ? '' : '<div class="small muted" style="margin-bottom:8px">Saved into this customer\'s lead — matched by company name, phone or email; a new lead (source “Field visit”) is made if there is none.</div>'}
    <div class="err" id="vmErr"></div>
    <div class="acts">${v.id && isAdmin() ? '<button class="btn danger" id="vmDel">Delete</button>' : ''}${v.lead_id && v.id ? `<a class="btn sec" href="#/leads?id=${v.lead_id}">Open lead #${v.lead_id}</a>` : ''}<span class="sp"></span>
      <button class="btn sec" onclick="closeModal()">Close</button>${ro ? '' : '<button class="btn" id="vmGo">Save</button>'}</div>`, 'wide');
  const loc = { lat: v.lat ?? null, lng: v.lng ?? null, acc: v.loc_acc ?? null };
  const setKind = k => { kind = k; $$('#vmK button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
    $('#vmKh').textContent = k === 'office' ? 'The customer came to our office.' : 'We went to the customer\'s site / factory.';
    $('#vmByL').textContent = k === 'office' ? 'Met by' : 'Visited by';
    $('#vmCoF').style.display = $('#vmSiF').style.display = k === 'site' ? '' : 'none';
    if ($('#vmOcrTo')) { $('#vmOcrTo').style.display = k === 'site' ? '' : 'none'; if (k !== 'site') $('#vmOcrT').value = 'company'; } };
  setKind(kind);
  $$('#vmK button').forEach(b => b.onclick = () => setKind(b.dataset.k));
  // Existing customer: type the name (or GSTIN / phone / SAP code) and pick — everything known about them fills in
  let ctype = v.customer_type || (v.id || v.lead_id ? 'existing' : 'existing'), pick = { lead_id: v.lead_id || null, card_code: v.card_code || null };
  const keep = { gstin: v.gstin || '', designation: v.designation || '', city: v.city || '', state: v.state || '', pincode: v.pincode || '', contractor_gstin: v.contractor_gstin || '' };   // not on the form; kept as they are
  const FMAP = { company: '#vmC', contact: '#vmP', designation: '#vmD', phone: '#vmPh', email: '#vmE', gstin: '#vmG', address: '#vmAd', city: '#vmCi', state: '#vmSt', pincode: '#vmPi', contractor: '#vmCo', contractor_contact: '#vmCoP', contractor_phone: '#vmCoPh', contractor_email: '#vmCoE', contractor_gstin: '#vmCoG', site_address: '#vmSa' };
  const setType = t => { ctype = t; $$('#vmT button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
    $('#vmTh').textContent = t === 'existing' ? 'Type the company name, phone or SAP code and pick the customer — their details fill in.' : 'First visit — type the details once; next time pick them under Existing customer.';
    $('#vmC').placeholder = t === 'existing' ? '🔎 Search company, phone or SAP code' : 'Company name';
    if (t === 'new') { pick = { lead_id: v.id ? pick.lead_id : (v.lead_id || null), card_code: null }; $('#vmCl').classList.add('hidden'); $('#vmCi2').innerHTML = ''; } };
  $$('#vmT button').forEach(b => b.onclick = () => setType(b.dataset.t));
  setType(ctype);
  let LR = [], lt = null;
  const src = r => [r.card_code ? `<span class="chip ok">SAP ${esc(r.card_code)}</span>` : '', r.lead_id ? `<span class="chip info">Lead #${r.lead_id}</span>` : '', r.last_visit ? `<span class="chip">visited ${fdate(r.last_visit)}</span>` : ''].join(' ');
  const choose = r => {
    for (const [f, sel] of Object.entries(FMAP)) if (r[f] != null && r[f] !== '' && $(sel)) $(sel).value = r[f];
    if (r.product && $('#vmPr') && [...$('#vmPr').options].some(o => o.value === r.product)) $('#vmPr').value = r.product;
    pick = { lead_id: r.lead_id || null, card_code: r.card_code || null };
    for (const f of ['gstin', 'designation', 'city', 'state', 'pincode', 'contractor_gstin']) keep[f] = r[f] || keep[f] || '';
    $('#vmCl').classList.add('hidden');
    $('#vmCi2').innerHTML = `✓ Details filled ${src(r)} — check and change anything that is different.`;
  };
  $('#vmC').addEventListener('input', () => {
    if (ctype !== 'existing') return;
    if (pick.lead_id || pick.card_code) { pick = { lead_id: v.id ? null : (v.lead_id || null), card_code: null }; $('#vmCi2').innerHTML = ''; }
    clearTimeout(lt); const q = $('#vmC').value.trim();
    if (q.length < 2) { $('#vmCl').classList.add('hidden'); return; }
    lt = setTimeout(async () => {
      let r; try { r = await api('/api/crm', { action: 'visit_lookup', q }); } catch { return; }
      if ($('#vmC').value.trim() !== q || ctype !== 'existing') return;
      LR = r.rows;
      $('#vmCl').innerHTML = LR.length ? LR.map((x, i) => `<div data-i="${i}" style="padding:8px 10px;border-bottom:1px solid #eef1f5;cursor:pointer"><b>${esc(x.company)}</b>
          <div class="small muted">${esc([x.contact, x.phone, x.city].filter(Boolean).join(' · '))}</div><div class="small">${src(x)}</div></div>`).join('')
        : `<div style="padding:10px" class="small muted">No customer found for “${esc(q)}”. <a href="#" id="vmToNew">Add as new customer</a></div>`;
      $('#vmCl').classList.remove('hidden');
      $$('#vmCl [data-i]').forEach(el => el.onmousedown = e => { e.preventDefault(); choose(LR[+el.dataset.i]); });
      if ($('#vmToNew')) $('#vmToNew').onmousedown = e => { e.preventDefault(); setType('new'); };
    }, 300);
  });
  $('#vmC').addEventListener('blur', () => setTimeout(() => $('#vmCl') && $('#vmCl').classList.add('hidden'), 200));
  // site visit: the phone's location is taken at the moment of saving (not asked again when an already-located visit is edited)
  const getLoc = () => new Promise(ok => {
    if (!navigator.geolocation) return ok('This phone/browser cannot give the location');
    navigator.geolocation.getCurrentPosition(p => { loc.lat = +p.coords.latitude.toFixed(6); loc.lng = +p.coords.longitude.toFixed(6); loc.acc = Math.round(p.coords.accuracy); ok(null); },
      e => ok(e.code === 1 ? 'location permission was refused (allow location for crm.bharatsteels.in in the browser settings)' : 'location could not be found'),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
  // ---- attachments (uploaded to the lead after saving, tagged with this visit) and OCR
  const pend = [];   // files picked in this window, not uploaded yet
  let saved = [], storage = { ready: false };
  const fsz = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  const drawFiles = () => {
    $('#vmFiles').innerHTML = saved.map(f => `<div class="card" style="margin:0;padding:6px 8px;width:150px">${/^image\//.test(f.content_type || '') ? `<a href="/api/files?id=${f.id}" target="_blank" rel="noopener"><img src="/api/files?id=${f.id}" style="width:100%;height:80px;object-fit:cover;border-radius:4px"></a>` : ''}
        <div class="small" style="word-break:break-all"><a href="/api/files?id=${f.id}" target="_blank" rel="noopener">${esc(f.name)}</a></div><div class="small muted">saved</div></div>`).join('')
      + pend.map((f, i) => `<div class="card" style="margin:0;padding:6px 8px;width:150px">${f.url ? `<img src="${f.url}" style="width:100%;height:80px;object-fit:cover;border-radius:4px">` : ''}
        <div class="small" style="word-break:break-all">${esc(f.file.name)}</div><div class="small muted">${fsz(f.file.size)} · uploads on Save · <a href="#" data-px="${i}">remove</a></div></div>`).join('');
    $$('#vmFiles [data-px]').forEach(a => a.onclick = e => { e.preventDefault(); const [x] = pend.splice(+a.dataset.px, 1); if (x?.url) URL.revokeObjectURL(x.url); drawFiles(); });
  };
  const addPend = files => { for (const file of files) { if (file.size > 15 * 1024 * 1024) { toast(file.name + ' is over 15 MB'); continue; }
    pend.push({ file, url: /^image\/(jpeg|png|webp|gif)$/.test(file.type) ? URL.createObjectURL(file) : null }); } drawFiles(); };
  api('/api/crm', { action: 'visit_files', id: v.id || 0 }).then(r => { saved = r.rows; storage = r.storage; drawFiles();
    if (!storage.ready && !ro) $('#vmOcrR').insertAdjacentHTML('beforeend', ' <span class="err">File storage is not connected in Vercel, so files cannot be saved (scanning still works).</span>'); }).catch(() => {});
  if ($('#vmFile')) $('#vmFile').onchange = e => { addPend([...e.target.files]); e.target.value = ''; };
  // photo → smaller JPEG (max 1600 px) so it uploads fast and fits the reader
  const shrink = file => new Promise(ok => { const img = new Image(), u = URL.createObjectURL(file);
    img.onload = () => { const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u); ok(c.toDataURL('image/jpeg', 0.85).split(',')[1]); };
    img.onerror = () => { URL.revokeObjectURL(u); ok(null); }; img.src = u; });
  const b64 = file => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => ok(null); r.readAsDataURL(file); });
  if ($('#vmOcr')) $('#vmOcr').onchange = async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    addPend([file]);
    const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (pdf && file.size > 3e6) { $('#vmOcrR').innerHTML = '<span class="err">PDF is too large to read (over 3 MB) — it is still attached.</span>'; return; }
    $('#vmOcrR').innerHTML = '⏳ Reading the photo… (10–20 seconds)';
    const data = pdf ? await b64(file) : await shrink(file);
    if (!data) { $('#vmOcrR').innerHTML = '<span class="err">This photo could not be opened — try JPG or PNG. It is still attached.</span>'; return; }
    let r; try { r = await api('/api/crm', { action: 'visit_ocr', type: pdf ? 'application/pdf' : 'image/jpeg', data, name: file.name }); } catch (er) { r = { ok: false, error: er.message }; }
    if (!r.ok) { $('#vmOcrR').innerHTML = `<span class="err">${esc(r.error)}</span> The photo is still attached.`; return; }
    const x = r.details, to = kind === 'site' && $('#vmOcrT').value === 'contractor' ? 'contractor' : 'company';
    const M = to === 'contractor' ? { company: '#vmCo', contact: '#vmCoP', phone: '#vmCoPh', email: '#vmCoE' }
      : { company: '#vmC', contact: '#vmP', phone: '#vmPh', email: '#vmE', address: '#vmAd' };
    const L = { company: to === 'contractor' ? 'contractor name' : 'company', contact: 'contact person', phone: 'phone', email: 'email', address: 'address' };
    const filled = [], diff = [];
    for (const [k, sel] of Object.entries(M)) { const el = $(sel); if (!el || !x[k]) continue;
      if (!el.value.trim()) { el.value = x[k]; el.dispatchEvent(new Event('input', { bubbles: true })); filled.push(k); } else if (el.value.trim().toLowerCase() !== x[k].toLowerCase()) diff.push(k); }
    if (to === 'company') { if (x.gstin && !keep.gstin) keep.gstin = x.gstin; if (x.designation && !keep.designation) keep.designation = x.designation; }
    else if (x.gstin && !keep.contractor_gstin) keep.contractor_gstin = x.gstin;
    if (x.requirement && !$('#vmDi').value.trim()) { $('#vmDi').value = 'Requirement (from the photo): ' + x.requirement; filled.push('requirement'); }
    $('#vmCl') && $('#vmCl').classList.add('hidden');
    $('#vmOcrR').innerHTML = `✓ Read ${esc((x.doc_kind || 'document').replace(/_/g, ' '))}${x.company ? ': <b>' + esc(x.company) + '</b>' : ''}${x.designation ? ' · ' + esc(x.contact || '') + ' (' + esc(x.designation) + ')' : ''}${x.other_phones ? ' · other numbers ' + esc(x.other_phones) : ''}${x.website ? ' · ' + esc(x.website) : ''}.
      ${filled.length ? 'Filled: ' + filled.map(k => L[k] || k).join(', ') + '.' : 'Nothing empty to fill.'}${diff.length ? ` <a href="#" id="vmOcrUse">Replace ${diff.map(k => L[k]).join(', ')} with what was read</a>` : ''} Check before saving.`;
    if ($('#vmOcrUse')) $('#vmOcrUse').onclick = ev => { ev.preventDefault(); diff.forEach(k => { $(M[k]).value = x[k]; }); ev.target.remove(); };
  };
  S.mctx = { k: 'visit' };
  if ($('#vmDel')) $('#vmDel').onclick = async () => { if (!confirm('Delete this visit? Its entry in the lead\'s activity is removed too.')) return; await api('/api/crm', { action: 'visit_delete', id: v.id }); closeModal(); toast('Visit deleted'); done && done(); };
  if ($('#vmGo')) $('#vmGo').onclick = async () => {
    const at = $('#vmAt').value; $('#vmErr').textContent = '';
    let locErr = null;
    if (kind === 'site' && loc.lat == null) { $('#vmGo').disabled = true; $('#vmLocT').textContent = '📍 Getting your location…'; locErr = await getLoc();
      $('#vmLocT').textContent = locErr ? '⚠ Not captured: ' + locErr : `✓ captured (±${loc.acc} m)`; $('#vmGo').disabled = false; }
    const body = { action: 'visit_save', id: v.id || null, lead_id: pick.lead_id || null, card_code: pick.card_code || null, customer_type: ctype, contractor: kind === 'site' ? $('#vmCo').value : '', contractor_contact: kind === 'site' ? $('#vmCoP').value : '', contractor_phone: kind === 'site' ? $('#vmCoPh').value : '', contractor_email: kind === 'site' ? $('#vmCoE').value : '', site_address: kind === 'site' ? $('#vmSa').value : '', kind, visit_at: at ? new Date(at).toISOString() : '', by_email: $('#vmBy').value, purpose: $('#vmPu').value,
      ...keep, contractor_gstin: kind === 'site' ? keep.contractor_gstin : '', company: $('#vmC').value, contact: $('#vmP').value, phone: $('#vmPh').value, email: $('#vmE').value,
      address: $('#vmAd').value, product: $('#vmPr').value, est_mt: $('#vmMt').value,
      discussion: $('#vmDi').value, outcome: $('#vmOu').value, follow_up_at: $('#vmFu').value, follow_up_time: $('#vmFt').value, lat: loc.lat, lng: loc.lng, loc_acc: loc.acc };
    $('#vmGo').disabled = true;
    try { const r = await api('/api/crm', body);
      if (pend.length) { $('#vmErr').innerHTML = `<span class="muted">Uploading ${pend.length} file(s)…</span>`; await uploadFiles('lead', r.lead_id, pend.map(x => x.file), storage, { visit_id: r.id }); }
      closeModal();
      toast((r.new_lead ? `Visit saved — new lead #${r.lead_id} made for ${r.lead_company}` : `Visit saved — added to lead #${r.lead_id} (${r.lead_company})`) + (kind === 'site' ? (loc.lat != null ? ' · location captured' : ' · location NOT captured: ' + (locErr || '')) : ''), 6000); done && done(); }
    catch (e) { $('#vmErr').textContent = e.message; $('#vmGo').disabled = false; }
  };
}


/* ---------------- Stock-Check: search SAP items (words, or product type + T x W x L), tick one or many → SAP stock + last quoted / sold rate ---------------- */
const SK = { q: '', type: '', t: '', w: '', l: '', picked: [] };
try { Object.assign(SK, JSON.parse(sessionStorage.getItem('crmStock') || '{}')); } catch { /* ignore */ }
const skSave = () => { try { sessionStorage.setItem('crmStock', JSON.stringify(SK)); } catch { /* ignore */ } };
const DIM_L = { angle: ['Thick', 'Leg A', 'Leg B'], channel: ['Thick', 'Depth', 'Flange'], beam: ['Thick', 'Depth', 'Flange'], tmt: ['Dia', '—', '—'], round: ['Dia', '—', '—'], 'bright bar': ['Dia', '—', '—'] };
const qn = v => v == null ? '—' : (Math.round(v * 1000) / 1000).toLocaleString('en-IN');
async function viewStock() { return SM.tab && SM.tab !== 'search' ? viewStockMis() : viewStockSearch(); }
async function viewStockSearch() {
  const first = await api('/api/crm', { action: 'stock_search' });
  const types = first.types || [];
  $('#main').innerHTML = `<div class="toolbar"><h1 style="margin:0">Stock-Check</h1><span class="sp"></span><span class="small muted" id="skAsOf"></span></div>${stockTabs()}
    <div class="card"><div class="toolbar" style="margin:0;flex-wrap:wrap;gap:8px;align-items:flex-end">
      <div class="f" style="flex:2 1 240px;margin:0"><label>Product details</label><input id="skQ" placeholder="e.g. HR plate 10mm E350, ISMB 200, TMT 12" value="${esc(SK.q)}"></div>
      <div class="f" style="flex:1 1 130px;margin:0"><label>Product type</label><select id="skT"><option value="">Any</option>${types.map(t => `<option value="${esc(t)}" ${t === SK.type ? 'selected' : ''}>${esc(t.replace(/\b\w/g, c => c.toUpperCase()))}</option>`).join('')}</select></div>
      <div class="f" style="flex:0 1 220px;margin:0"><label id="skDimL">T × W × L (mm)</label><div style="display:flex;gap:4px;align-items:center">
        <input id="skDt" inputmode="decimal" placeholder="T" value="${esc(SK.t)}" style="width:62px"> × <input id="skDw" inputmode="decimal" placeholder="W" value="${esc(SK.w)}" style="width:70px"> × <input id="skDl" inputmode="decimal" placeholder="L" value="${esc(SK.l)}" style="width:70px"></div></div>
      <button class="btn sec" id="skClr">Clear</button></div>
      <div id="skSug" style="margin-top:10px"></div></div>
    <div class="card"><div class="toolbar" style="margin:0 0 6px"><h2 style="margin:0">Selected items <span class="chip" id="skN">0</span></h2><span class="sp"></span><button class="btn sm sec" id="skRef">↻ Refresh</button> <button class="btn sm sec" id="skNone">Remove all</button></div><div id="skRes"></div></div>`;
  const asOf = at => { $('#skAsOf').textContent = at ? 'SAP stock as of ' + fdt(at) : ''; };
  asOf(first.as_of);
  const dimLabel = () => { const L = DIM_L[$('#skT').value] || ['T', 'W', 'L']; $('#skDimL').textContent = DIM_L[$('#skT').value] ? `${L.filter(x => x !== '—').join(' × ')} (mm)` : 'T × W × L (mm)';
    ['skDt', 'skDw', 'skDl'].forEach((id, i) => { const el = $('#' + id); el.placeholder = L[i] === '—' ? '' : L[i]; el.disabled = L[i] === '—'; if (el.disabled) el.value = ''; }); };
  let sug = [], seq = 0;
  const search = async () => {
    Object.assign(SK, { q: $('#skQ').value.trim(), type: $('#skT').value, t: $('#skDt').value.trim(), w: $('#skDw').value.trim(), l: $('#skDl').value.trim() }); skSave();
    if (!SK.q && !SK.type && !SK.t && !SK.w && !SK.l) { sug = []; return drawSug(); }
    const my = ++seq; $('#skSug').innerHTML = '<span class="small muted">Searching…</span>';
    const r = await api('/api/crm', { action: 'stock_search', q: SK.q, type: SK.type, t: SK.t, w: SK.w, l: SK.l });
    if (my !== seq) return; sug = r.items || []; asOf(r.as_of); drawSug();
  };
  const drawSug = () => {
    if (!sug.length) { $('#skSug').innerHTML = SK.q || SK.type || SK.t || SK.w || SK.l ? '<p class="small muted" style="margin:0">No matching SAP item. Try fewer words or leave a size blank.</p>' : '<p class="small muted" style="margin:0">Type the product, or pick a type and size, to see matching SAP items.</p>'; return; }
    const have = new Set(SK.picked);
    $('#skSug').innerHTML = `<div class="toolbar" style="margin:0 0 6px;gap:8px"><span class="small b">${sug.length} recommendation${sug.length > 1 ? 's' : ''}</span><label class="small"><input type="checkbox" id="skAll"> Select all</label><span class="sp"></span><button class="btn sm" id="skAdd" disabled>Show stock for selected</button></div>
      <div class="mscroll" style="max-height:320px;overflow:auto"><table class="small"><tr><th></th><th>Item</th><th class="r">Free stock</th><th>UoM</th></tr>${sug.map(i => `<tr>
        <td><input type="checkbox" data-skc="${esc(i.item_code)}" ${have.has(i.item_code) ? 'checked disabled' : ''}></td>
        <td><label for="" data-skl="${esc(i.item_code)}" style="cursor:pointer">${esc(i.name)} <span class="muted">${esc(i.item_code)}</span></label></td>
        <td class="r nowrap ${num(i.free) > 0 ? '' : 'muted'}">${qn(i.free)}</td><td class="muted">${esc(i.uom || '')}</td></tr>`).join('')}</table></div>`;
    const boxes = () => $$('[data-skc]:not(:disabled)'), upd = () => { const n = boxes().filter(b => b.checked).length; $('#skAdd').disabled = !n; $('#skAdd').textContent = n ? `Show stock for selected (${n})` : 'Show stock for selected'; };
    boxes().forEach(b => b.onchange = upd);
    $$('[data-skl]').forEach(l => l.onclick = e => { e.preventDefault(); const b = $(`[data-skc="${CSS.escape(l.dataset.skl)}"]`); if (b && !b.disabled) { b.checked = !b.checked; upd(); } });
    $('#skAll').onchange = e => { boxes().forEach(b => b.checked = e.target.checked); upd(); };
    $('#skAdd').onclick = () => { const add = boxes().filter(b => b.checked).map(b => b.dataset.skc); SK.picked = [...add, ...SK.picked.filter(c => !add.includes(c))].slice(0, 60); skSave(); drawSug(); loadRes(); };
  };
  const cell = (q, s, f) => [q && `<div title="${esc(`Quotation ${q.ref} · ${q.company}`)}"><span class="chip info">Quoted</span> ${f(q)}</div>`, s && `<div><span class="chip ok">Sold</span> ${f(s)}</div>`].filter(Boolean).join('') || '<span class="muted">—</span>';
  const loadRes = async () => {
    $('#skN').textContent = SK.picked.length;
    if (!SK.picked.length) { $('#skRes').innerHTML = '<p class="small muted" style="margin:0">Tick items above and press <b>Show stock for selected</b>.</p>'; return; }
    $('#skRes').innerHTML = '<span class="small muted">Loading from SAP…</span>';
    const r = await api('/api/crm', { action: 'stock_check', codes: SK.picked }); asOf(r.as_of);
    $('#skRes').innerHTML = `<div class="tw mscroll"><table><tr><th>Item</th><th class="r">In stock</th><th class="r">Reserved</th><th class="r">Free stock</th><th>Last quoted / sold rate</th><th>Last quoted / sold date</th><th></th></tr>${r.rows.map(x => `<tr>
      <td>${esc(x.name)}<div class="small muted">${esc(x.item_code)} · ${esc(x.uom || '')}</div></td>
      <td class="r nowrap">${qn(x.in_stock)}</td><td class="r nowrap">${qn(x.reserved)}</td><td class="r nowrap b" style="color:${num(x.free) > 0 ? 'var(--ok)' : 'var(--bad,#B42318)'}">${qn(x.free)}</td>
      <td class="nowrap">${cell(x.quoted, x.sold, v => inr(v.rate) + (v.uom && v.uom !== x.uom ? ' / ' + esc(v.uom) : ''))}</td>
      <td class="nowrap">${cell(x.quoted, x.sold, v => fdate(v.date))}</td>
      <td><button class="btn sm sec" data-skx="${esc(x.item_code)}" title="Remove">✕</button></td></tr>`).join('')}</table></div>
      <p class="small muted" style="margin:6px 0 0">In stock, reserved (open sales orders) and the last sold rate come from SAP; last quoted is the latest CRM quotation with that item. Quantities are in each item's SAP unit.</p>`;
    $$('[data-skx]').forEach(b => b.onclick = () => { SK.picked = SK.picked.filter(c => c !== b.dataset.skx); skSave(); loadRes(); drawSug(); });
  };
  let tm; const later = () => { clearTimeout(tm); tm = setTimeout(() => search().catch(e => toast(e.message)), 350); };
  ['skQ', 'skDt', 'skDw', 'skDl'].forEach(id => $('#' + id).oninput = later);
  $('#skT').onchange = () => { dimLabel(); later(); };
  $('#skClr').onclick = () => { $('#skQ').value = ''; $('#skT').value = ''; ['skDt', 'skDw', 'skDl'].forEach(id => $('#' + id).value = ''); dimLabel(); search(); };
  $('#skNone').onclick = () => { SK.picked = []; skSave(); loadRes(); drawSug(); };
  $('#skRef').onclick = () => loadRes();
  bindStockTabs();
  dimLabel(); drawSug(); loadRes(); if (SK.q || SK.type || SK.t || SK.w || SK.l) search();
}

/* ---------- Stock-Check sub-tabs: the MIS portal's coil / plate / structural / TMT stock (same SAP files, refreshed every 15 min) ---------- */
const SK_TABS = [['search', 'Search & rates'], ['pivot', 'Coil Stock (T×W×L)'], ['coils', 'Coil Stock'], ['plates', 'Plate Stock'], ['struct', 'Structural Stock'], ['tmt', 'TMT Stock']];
const SM = { tab: 'search', loc: '', meas: 'onhand', allW: false, sel: null, q: '', age: '', wh: '', grp: false, cf: {}, grade: '', brand: '', type: '', only: true };
try { Object.assign(SM, JSON.parse(sessionStorage.getItem('crmStockMis') || '{}')); } catch { /* ignore */ }
const smSave = () => { try { sessionStorage.setItem('crmStockMis', JSON.stringify(SM)); } catch { /* ignore */ } };
const stockTabs = () => `<div class="tabs">${SK_TABS.map(([k, l]) => `<button data-skt="${k}" class="${SM.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
const bindStockTabs = () => $$('[data-skt]').forEach(b => b.onclick = () => { SM.tab = b.dataset.skt; SM.sel = null; smSave(); viewStock(); });
const f1 = v => (Math.round(num(v) * 10) / 10).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const f3 = v => num(v).toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const MEAS = { onhand: 'On hand', booked: 'Booked', incoming: 'Incoming', avail: 'Available' };
const gradeBucket = g => { const G = String(g || '').toUpperCase();
  if (/IS3502|IS10748/.test(G)) return 'IS3502 / IS10748'; if (/E550|HSFQ550/.test(G)) return 'E550'; if (/E450|HSFQ450/.test(G)) return 'E450';
  if (G.includes('E350')) return 'E350'; if (G.includes('E250') || G.trim().startsWith('IS2062')) return 'E250'; return null; };
const gradeExcl = g => { const G = String(g || '').toUpperCase(); return ['FE550D', 'FE500D', 'SEQR', 'EQR', 'WIR'].some(t => G.includes(t)) || G === 'IS1309'; };
const secType = n => { const s = String(n || '').toUpperCase(); return /ANGLE/.test(s) ? 'Angle' : /CHANNEL/.test(s) ? 'Channel' : /JOIST|BEAM|NPB|WPB|\bUC\b|\bUB\b|\bHEB\b|\bISMB\b/.test(s) ? 'Beam' : /FLAT/.test(s) ? 'Flat' : /ROUND|SQUARE/.test(s) ? 'Round / Square' : 'Other'; };
const secSize = n => (String(n || '').match(/\d+(?:\.\d+)?\s*[xX×]\s*\d+(?:\.\d+)?(?:\s*[xX×]\s*\d+(?:\.\d+)?)?/) || [''])[0].replace(/\s+/g, '').toUpperCase();
const secKey = n => (secSize(n).match(/\d+(?:\.\d+)?/g) || []).map(Number);
const tmtDia = n => num((String(n || '').match(/(\d+(?:\.\d+)?)\s*MM/i) || [])[1]);
const locOk = r => !SM.loc || r.loc === SM.loc;
let _smData = null;
async function viewStockMis() {
  const main = $('#main');
  main.innerHTML = `<div class="toolbar"><h1 style="margin:0">Stock-Check</h1><span class="sp"></span><span class="small muted" id="smAsOf"></span>
      <button class="btn sm sec" id="smRef" title="Load the latest SAP stock now">↻ Refresh</button></div>${stockTabs()}<div id="smBody"><div class="empty">Loading SAP stock…</div></div>`;
  bindStockTabs();
  $('#smRef').onclick = async () => { _smData = await api('/api/crm', { action: 'stock_mis', fresh: 1 }); draw(); };
  if (!_smData || Date.now() - (_smData._t || 0) > 5 * 60e3) { _smData = await api('/api/crm', { action: 'stock_mis' }); _smData._t = Date.now(); }
  const D = _smData;
  const draw = () => {
    $('#smAsOf').innerHTML = D.as_of ? `SAP stock as of ${fdt(D.as_of)}${Date.now() - new Date(D.as_of) > 2 * 3600e3 ? ' <span class="chip bad">old</span>' : ''}` : '';
    ({ pivot: drawPivot, coils: drawCoils, plates: drawPlates, struct: drawStruct, tmt: drawTmt })[SM.tab]?.();
  };
  const locSel = () => `<label class="small">Location <select id="smLoc">${opts([['', 'All Chennai + Salem'], ['Chennai', 'Chennai'], ['Salem', 'Salem']], SM.loc, null)}</select></label>`;
  const bindLoc = re => { $('#smLoc').onchange = e => { SM.loc = e.target.value; SM.sel = null; smSave(); re(); }; };
  const xl = (file, sheet, cols, rows, title) => downloadXlsx(`${file}-${today()}.xlsx`, sheet, cols, rows, `Bharat Steel (Chennai) Pvt. Ltd. — ${title}${SM.loc ? ' · ' + SM.loc : ''} · SAP stock as of ${D.as_of ? fdt(D.as_of) : ''}`);

  // 1. Coil stock as a Thickness × Width table per grade (like the MIS coil pivot); click a number for the coils behind it
  function drawPivot() {
    const meas = SM.meas, rs = D.stock.filter(r => (/COIL/i.test(r.name) || ['38', '22', '07'].includes(r.wh)) && locOk(r));
    const STDW = new Set([1250, 1500, 2000, 2500]);
    let html = '', grand = 0, cnt = 0;
    for (const gr of ['E250', 'E350', 'E450', 'E550', 'IS3502 / IS10748']) {
      const items = rs.filter(r => !gradeExcl(r.grade) && gradeBucket(r.grade) === gr && r.t && r.w && (SM.allW || STDW.has(r.w)) && num(r[meas]) > 0);
      if (!items.length) continue;
      const data = {}, Ws = new Set(), Ts = new Set(), colT = {};
      items.forEach(r => { (data[r.t] ??= {})[r.w] = (data[r.t][r.w] || 0) + num(r[meas]); Ts.add(r.t); Ws.add(r.w); colT[r.w] = (colT[r.w] || 0) + num(r[meas]); });
      const ts = [...Ts].sort((a, b) => a - b), ws = [...Ws].sort((a, b) => a - b), gt = Object.values(colT).reduce((a, b) => a + b, 0);
      grand += gt; cnt += items.length;
      html += `<div class="card" style="margin:0;flex:0 0 auto;max-width:100%"><div class="toolbar" style="margin:0 0 6px"><b>${esc(gr)}</b><span class="sp"></span><span class="small b">${f1(gt)} MT · ${items.length} items</span></div>
        <div class="tw mscroll"><table class="small" style="font-variant-numeric:tabular-nums"><tr><th>T \\ W</th>${ws.map(w => `<th class="r">${w}</th>`).join('')}<th class="r">Grand total</th></tr>
        ${ts.map(t => `<tr><td class="r b">${t}</td>${ws.map(w => { const v = data[t][w] || 0, on = SM.sel && SM.sel.g === gr && SM.sel.t === t && SM.sel.w === w;
          return `<td class="r" ${v ? `data-pg="${esc(gr)}" data-pt="${t}" data-pw="${w}" style="cursor:pointer;${on ? 'background:#DCE7F5;font-weight:700' : ''}" title="Show the coils"` : ''}>${v ? f1(v) : ''}</td>`; }).join('')}
          <td class="r b">${f1(ws.reduce((a, w) => a + (data[t][w] || 0), 0))}</td></tr>`).join('')}
        <tr style="background:#EEF2F6;font-weight:700"><td>Grand total</td>${ws.map(w => `<td class="r">${f1(colT[w] || 0)}</td>`).join('')}<td class="r">${f1(gt)}</td></tr></table></div></div>`;
    }
    $('#smBody').innerHTML = `<div class="toolbar" style="flex-wrap:wrap;gap:10px">${locSel()}
        <label class="small">Measure <select id="smMeas">${opts(Object.entries(MEAS), SM.meas, null)}</select></label>
        <label class="small"><input type="checkbox" id="smAllW" ${SM.allW ? 'checked' : ''}> all widths (incl. slit)</label><span class="sp"></span>
        <span class="small b">${cnt} items · ${f1(grand)} MT ${MEAS[meas].toLowerCase()}</span></div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start">${html || '<div class="empty">No coil stock for this filter.</div>'}</div>
      <div id="smDrill"></div>
      <p class="small muted">Thickness (rows) × width (columns), in MT. Grades grouped: E250 (incl. IS2062), E350, E450, E550, IS3502/IS10748. TMT, job-work and un-graded coils are left out. Coils have no fixed length (L) — they are cut to length on order.</p>`;
    bindLoc(drawPivot);
    $('#smMeas').onchange = e => { SM.meas = e.target.value; smSave(); drawPivot(); };
    $('#smAllW').onchange = e => { SM.allW = e.target.checked; smSave(); drawPivot(); };
    $$('[data-pg]').forEach(td => td.onclick = () => { SM.sel = { g: td.dataset.pg, t: +td.dataset.pt, w: +td.dataset.pw }; smSave(); drawPivot(); $('#smDrill').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    if (SM.sel) {
      const { g, t, w } = SM.sel;
      const items = rs.filter(r => !gradeExcl(r.grade) && gradeBucket(r.grade) === g && r.t === t && r.w === w && num(r[meas]) > 0).sort((a, b) => b[meas] - a[meas]);
      const by = {}; D.coils.filter(c => locOk(c) && !gradeExcl(c.grade) && gradeBucket(c.grade) === g && c.t === t && c.w === w).forEach(c => (by[c.code + '|' + c.wh] ??= []).push(c));
      const rows = []; items.forEach(r => { const b = (by[r.code + '|' + r.wh] || []).sort((a, x) => String(a.grpo_date).localeCompare(String(x.grpo_date)));
        if (b.length) b.forEach((c, i) => rows.push({ r, first: !i, mt: c.mt, batch: c.coil || c.batch, grpo: c.grpo_date, bin: c.bin })); else rows.push({ r, first: true, mt: r.onhand, batch: '', grpo: '', bin: '' }); });
      $('#smDrill').innerHTML = `<div class="card"><div class="toolbar" style="margin:0 0 6px"><h2 style="margin:0">${esc(g)} · ${t} × ${w}</h2><span class="sp"></span><span class="small b">${rows.length} coils · ${f1(rows.reduce((a, x) => a + num(x.mt), 0))} MT</span><button class="btn sm sec" id="smDx">✕</button></div>
        <div class="tw mscroll"><table class="small"><tr><th>Item</th><th>Brand</th><th>Grade</th><th class="r">WH</th><th class="r">Coil MT</th><th class="r">Item on hand</th><th class="r">Booked</th><th class="r">Available</th><th>Coil / batch no</th><th>Bin</th><th>GRPO date</th></tr>
        ${rows.map(x => `<tr><td>${esc(x.r.name)}<div class="muted">${esc(x.r.code)}</div></td><td><span class="chip">${esc(x.r.brand)}</span></td><td class="muted">${esc(x.r.grade)}</td><td class="r">${esc(x.r.wh)}</td>
          <td class="r b">${f3(x.mt)}</td><td class="r">${x.first ? f3(x.r.onhand) : ''}</td><td class="r">${x.first ? f3(x.r.booked) : ''}</td><td class="r" style="color:${x.r.avail > 0 ? 'var(--ok)' : '#B42318'}">${x.first ? f3(x.r.avail) : ''}</td>
          <td class="nowrap">${esc(x.batch || '—')}</td><td class="small muted">${esc(x.bin || '')}</td><td class="nowrap">${x.grpo ? fdate(x.grpo) : '—'}</td></tr>`).join('')}</table></div></div>`;
      $('#smDx').onclick = () => { SM.sel = null; smSave(); drawPivot(); };
    }
  }

  // 2. Every physical coil (batch, coil no, bin, GRPO, age) with column filters
  function drawCoils() {
    const whs = [...new Set(D.coils.map(c => c.wh))].sort();
    $('#smBody').innerHTML = `<div class="toolbar" style="flex-wrap:wrap;gap:10px"><input type="search" id="smQ" placeholder="Search item / batch / coil no / bin…" value="${esc(SM.q)}" style="flex:1 1 260px">
        <label class="small">Warehouse <select id="smWh"><option value="">All warehouses</option>${whs.map(w => `<option ${w === SM.wh ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select></label>
        <label class="small">Age <select id="smAge">${opts([['', 'Any'], ['30', '30+ days'], ['60', '60+ days'], ['90', '90+ days'], ['180', '180+ days'], ['365', '1 year +']], SM.age, null)}</select></label>
        <label class="small"><input type="checkbox" id="smGrp" ${SM.grp ? 'checked' : ''}> group by item</label>
        <button class="btn sm sec" id="smX">⤓ Excel</button><span class="small b" id="smCnt"></span></div><div class="card" style="padding:0"><div class="tw mscroll" style="max-height:70vh;overflow:auto" id="smT"></div></div>`;
    const COLS = [['name', 'Item'], ['grade', 'Grade'], ['wh', 'WH', 1], ['t', 'T', 1, 1], ['w', 'W', 1, 1], ['batch', 'Batch'], ['coil', 'Coil no'], ['bin', 'Bin'], ['grpo', 'GRPO', 1], ['age', 'Age (d)', 1, 1], ['mt', 'MT', 1, 1]];
    const rows = () => { const q = norm(SM.q), am = num(SM.age), cf = SM.cf || {};
      return D.coils.filter(r => (!SM.wh || r.wh === SM.wh) && (!q || norm([r.name, r.batch, r.coil, r.bin].join(' ')).includes(q)) && (!am || (r.age != null && r.age >= am))
        && COLS.every(([k]) => !cf[k] || norm(String(r[k] ?? '')).includes(norm(cf[k])))).sort((a, b) => (b.age || 0) - (a.age || 0)); };
    const body = () => {
      const rs = rows(), tot = rs.reduce((a, r) => a + r.mt, 0);
      $('#smCnt').textContent = `${rs.length} coils · ${f3(tot)} MT`;
      if (SM.grp) {
        const m = {}; rs.forEach(r => { const o = m[r.name] ??= { q: 0, n: 0, age: 0 }; o.q += r.mt; o.n++; o.age = Math.max(o.age, r.age || 0); });
        $('#smT').innerHTML = `<table class="small"><tr><th>Item</th><th class="r">Coils</th><th class="r">MT</th><th class="r">Oldest (days)</th></tr>${Object.entries(m).sort((a, b) => b[1].q - a[1].q).map(([nme, o]) => `<tr><td class="b">${esc(nme)}</td><td class="r">${o.n}</td><td class="r b">${f3(o.q)}</td><td class="r" style="${o.age >= 90 ? 'color:#B42318;font-weight:700' : ''}">${o.age || ''}</td></tr>`).join('')}
          <tr style="background:#EEF2F6;font-weight:700"><td>Total</td><td class="r">${rs.length}</td><td class="r">${f3(tot)}</td><td></td></tr></table>`;
        return;
      }
      $('#smTb').innerHTML = rs.map(r => `<tr><td class="b">${esc(r.name)}</td><td class="muted">${esc(r.grade)}</td><td class="r">${esc(r.wh)}</td><td class="r">${r.t || ''}</td><td class="r">${r.w || ''}</td><td class="nowrap">${esc(r.batch)}</td>
        <td class="nowrap">${esc(r.coil)}</td><td class="small muted">${esc(r.bin)}</td><td class="r">${esc(r.grpo)}</td><td class="r" style="${r.age >= 90 ? 'color:#B42318;font-weight:700' : ''}">${r.age ?? ''}</td><td class="r b">${f3(r.mt)}</td></tr>`).join('')
        + `<tr style="background:#EEF2F6;font-weight:700"><td colspan="10">Total</td><td class="r">${f3(tot)}</td></tr>`;
    };
    const frame = () => { if (SM.grp) return body();
      $('#smT').innerHTML = `<table class="small"><thead><tr>${COLS.map(([, h, n]) => `<th${n ? ' class="r"' : ''}>${h}</th>`).join('')}</tr>
        <tr>${COLS.map(([k, , , nf]) => `<th>${nf ? '' : `<input data-cf="${k}" value="${esc((SM.cf || {})[k] || '')}" placeholder="filter" style="width:100%;min-width:50px;font-size:12px;padding:2px 5px">`}</th>`).join('')}</tr></thead><tbody id="smTb"></tbody></table>`;
      $$('[data-cf]').forEach(i => i.oninput = () => { (SM.cf ||= {})[i.dataset.cf] = i.value; smSave(); body(); }); body(); };
    $('#smQ').oninput = e => { SM.q = e.target.value; smSave(); body(); };
    $('#smWh').onchange = e => { SM.wh = e.target.value; smSave(); body(); };
    $('#smAge').onchange = e => { SM.age = e.target.value; smSave(); body(); };
    $('#smGrp').onchange = e => { SM.grp = e.target.checked; smSave(); frame(); };
    $('#smX').onclick = () => xl('BSC-coil-stock', 'Coils', [{ h: 'Item code', k: 'code', w: 18 }, { h: 'Item', k: 'name', w: 34 }, { h: 'Brand', k: 'brand', w: 8 }, { h: 'Grade', k: 'grade', w: 14 }, { h: 'WH', k: 'wh', w: 6 },
      { h: 'T', k: 't', w: 6 }, { h: 'W', k: 'w', w: 7 }, { h: 'Batch', k: 'batch', w: 14 }, { h: 'Coil no', k: 'coil', w: 20 }, { h: 'Bin', k: 'bin', w: 20 }, { h: 'GRPO', k: 'grpo', w: 9 },
      { h: 'GRPO date', k: 'grpo_date', fmt: 'date', w: 12 }, { h: 'Age (days)', k: 'age', w: 9 }, { h: 'MT', k: 'mt', fmt: 'mt', w: 10 }], rows(), 'Coil stock');
    frame();
  }

  // 3. Sheet & plate stock
  function drawPlates() {
    const P = D.plates, grades = [...new Set(P.map(r => r.grade).filter(Boolean))].sort(), brands = [...new Set(P.map(r => r.brand))].sort();
    $('#smBody').innerHTML = `<div class="toolbar" style="flex-wrap:wrap;gap:10px"><input type="search" id="smQ" placeholder="Search item / code / grade / size e.g. 10x1500" value="${esc(SM.q)}" style="flex:1 1 260px">
        <label class="small">Grade <select id="smG"><option value="">All grades</option>${grades.map(g => `<option ${g === SM.grade ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
        <label class="small">Brand <select id="smB"><option value="">All brands</option>${brands.map(g => `<option ${g === SM.brand ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
        <button class="btn sm sec" id="smX">⤓ Excel</button><span class="small b" id="smCnt"></span></div><div class="card" style="padding:0"><div class="tw mscroll" style="max-height:70vh;overflow:auto" id="smT"></div></div>`;
    const rows = () => { const q = norm(SM.q).replace(/\s*[x×]\s*/g, 'x');
      return P.filter(r => (!SM.grade || r.grade === SM.grade) && (!SM.brand || r.brand === SM.brand) && (!q || norm([r.name, r.code, r.grade].join(' ')).replace(/\s*[x×]\s*/g, 'x').includes(q))).sort((a, b) => b.mt - a.mt); };
    const body = () => { const rs = rows(), tq = rs.reduce((a, r) => a + r.mt, 0), tn = rs.reduce((a, r) => a + r.nos, 0);
      $('#smCnt').textContent = `${rs.length} items · ${f3(tq)} MT · ${tn.toLocaleString('en-IN')} nos`;
      $('#smT').innerHTML = `<table class="small"><tr><th>Item</th><th>Brand</th><th>Grade</th><th class="r">T</th><th class="r">W</th><th class="r">L</th><th class="r">Qty (MT)</th><th class="r">Nos</th></tr>
        ${rs.map(r => `<tr><td class="b">${esc(r.name)}<div class="muted" style="font-weight:400">${esc(r.code)}</div></td><td><span class="chip">${esc(r.brand)}</span></td><td class="muted">${esc(r.grade)}</td>
          <td class="r">${r.t || ''}</td><td class="r">${r.w || ''}</td><td class="r">${r.l || ''}</td><td class="r b">${f3(r.mt)}</td><td class="r">${r.nos.toLocaleString('en-IN')}</td></tr>`).join('')}
        <tr style="background:#EEF2F6;font-weight:700"><td colspan="6">Total</td><td class="r">${f3(tq)}</td><td class="r">${tn.toLocaleString('en-IN')}</td></tr></table>`; };
    $('#smQ').oninput = e => { SM.q = e.target.value; smSave(); body(); };
    $('#smG').onchange = e => { SM.grade = e.target.value; smSave(); body(); };
    $('#smB').onchange = e => { SM.brand = e.target.value; smSave(); body(); };
    $('#smX').onclick = () => xl('BSC-plate-stock', 'Plates', [{ h: 'Item code', k: 'code', w: 18 }, { h: 'Item', k: 'name', w: 38 }, { h: 'Brand', k: 'brand', w: 8 }, { h: 'Grade', k: 'grade', w: 16 },
      { h: 'T', k: 't', w: 6 }, { h: 'W', k: 'w', w: 7 }, { h: 'L', k: 'l', w: 8 }, { h: 'Qty (MT)', k: 'mt', fmt: 'mt', w: 11 }, { h: 'Nos', k: 'nos', w: 8 }], rows(), 'Sheet & plate stock');
    body();
  }

  // 4 & 5. Structurals and TMT: one row per item, Chennai / Salem on hand, booked, available, incoming
  function itemTable({ cats, kind }) {
    const base = D.stock.filter(r => cats.some(c => (r.cat || '').toUpperCase().includes(c)) || (kind === 'tmt' ? /\bTMT\b/i.test(r.name) : false));
    const agg = {}; base.filter(locOk).forEach(r => { const o = agg[r.code] ??= { code: r.code, name: r.name, brand: r.brand, grade: r.grade, chennai: 0, salem: 0, other: 0, onhand: 0, booked: 0, avail: 0, incoming: 0 };
      o[r.loc === 'Chennai' ? 'chennai' : r.loc === 'Salem' ? 'salem' : 'other'] += r.onhand; o.onhand += r.onhand; o.booked += r.booked; o.incoming += r.incoming; o.avail += r.avail; });
    let all = Object.values(agg).map(o => ({ ...o, type: kind === 'tmt' ? (/COIL/i.test(o.name) ? 'Coil' : 'Straight') : secType(o.name), size: kind === 'tmt' ? (tmtDia(o.name) ? tmtDia(o.name) + ' mm' : '') : secSize(o.name) }));
    const types = [...new Set(all.map(r => r.type))].sort(), brands = [...new Set(all.map(r => r.brand))].sort();
    $('#smBody').innerHTML = `<div class="toolbar" style="flex-wrap:wrap;gap:10px"><input type="search" id="smQ" placeholder="${kind === 'tmt' ? 'Search item / dia e.g. 12mm / grade' : 'Search item / size e.g. 200x100 / grade'}" value="${esc(SM.q)}" style="flex:1 1 240px">
        ${locSel()}<label class="small">${kind === 'tmt' ? 'Form' : 'Section'} <select id="smTy"><option value="">All</option>${types.map(g => `<option ${g === SM.type ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
        <label class="small">Brand <select id="smB"><option value="">All</option>${brands.map(g => `<option ${g === SM.brand ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
        <label class="small"><input type="checkbox" id="smOnly" ${SM.only ? 'checked' : ''}> only items in stock</label>
        <button class="btn sm sec" id="smX">⤓ Excel</button><span class="small b" id="smCnt"></span></div><div class="card" style="padding:0"><div class="tw mscroll" style="max-height:70vh;overflow:auto" id="smT"></div></div>`;
    const rows = () => { const q = norm(SM.q).replace(/\s*[x×]\s*/g, 'x');
      return all.filter(r => (!SM.type || r.type === SM.type) && (!SM.brand || r.brand === SM.brand) && (!SM.only || r.onhand > 0) && (!q || norm([r.name, r.code, r.grade, r.size].join(' ')).replace(/\s*[x×]\s*/g, 'x').includes(q)))
        .sort((a, b) => kind === 'tmt' ? (tmtDia(a.name) - tmtDia(b.name) || a.name.localeCompare(b.name)) : (a.type.localeCompare(b.type) || (() => { const x = secKey(a.name), y = secKey(b.name); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return a.name.localeCompare(b.name); })())); };
    const body = () => {
      const rs = rows(), T = k => rs.reduce((a, r) => a + r[k], 0);
      $('#smCnt').textContent = `${rs.length} items · ${f3(T('onhand'))} MT on hand`;
      let last = null;
      $('#smT').innerHTML = `<table class="small"><tr><th>Item</th><th>${kind === 'tmt' ? 'Dia' : 'Size'}</th><th>Brand</th><th>Grade</th><th class="r">Chennai</th><th class="r">Salem</th><th class="r">On hand</th><th class="r">Booked</th><th class="r">Available</th><th class="r">Incoming</th></tr>
        ${rs.map(r => { const head = r.type !== last ? (last = r.type, `<tr><td colspan="10" style="background:#F4F6F8;font-weight:700;color:var(--navy)">${esc(r.type)}</td></tr>`) : '';
          return head + `<tr><td class="b">${esc(r.name)}<div class="muted" style="font-weight:400">${esc(r.code)}</div></td><td class="nowrap">${esc(r.size)}</td><td><span class="chip">${esc(r.brand)}</span></td><td class="muted">${esc(r.grade)}</td>
            <td class="r">${r.chennai ? f3(r.chennai) : ''}</td><td class="r">${r.salem ? f3(r.salem) : ''}</td><td class="r b">${f3(r.onhand)}</td><td class="r">${r.booked ? f3(r.booked) : ''}</td>
            <td class="r b" style="color:${r.avail > 0 ? 'var(--ok)' : '#B42318'}">${f3(r.avail)}</td><td class="r muted">${r.incoming ? f3(r.incoming) : ''}</td></tr>`; }).join('')}
        <tr style="background:#EEF2F6;font-weight:700"><td colspan="4">Total</td><td class="r">${f3(T('chennai'))}</td><td class="r">${f3(T('salem'))}</td><td class="r">${f3(T('onhand'))}</td><td class="r">${f3(T('booked'))}</td><td class="r">${f3(T('avail'))}</td><td class="r">${f3(T('incoming'))}</td></tr></table>
        <p class="small muted" style="margin:6px 10px">Quantities in MT. Booked = open sales orders in SAP; Available = on hand − booked (negative = more booked than in stock).</p>`;
    };
    bindLoc(() => itemTable({ cats, kind }));
    $('#smQ').oninput = e => { SM.q = e.target.value; smSave(); body(); };
    $('#smTy').onchange = e => { SM.type = e.target.value; smSave(); body(); };
    $('#smB').onchange = e => { SM.brand = e.target.value; smSave(); body(); };
    $('#smOnly').onchange = e => { SM.only = e.target.checked; smSave(); body(); };
    $('#smX').onclick = () => xl(kind === 'tmt' ? 'BSC-TMT-stock' : 'BSC-structural-stock', kind === 'tmt' ? 'TMT' : 'Structurals', [{ h: kind === 'tmt' ? 'Form' : 'Section', k: 'type', w: 10 },
      { h: 'Item code', k: 'code', w: 18 }, { h: 'Item', k: 'name', w: 40 }, { h: kind === 'tmt' ? 'Dia' : 'Size', k: 'size', w: 14 }, { h: 'Brand', k: 'brand', w: 8 }, { h: 'Grade', k: 'grade', w: 16 },
      { h: 'Chennai (MT)', k: 'chennai', fmt: 'mt', w: 12 }, { h: 'Salem (MT)', k: 'salem', fmt: 'mt', w: 12 }, { h: 'On hand (MT)', k: 'onhand', fmt: 'mt', w: 12 },
      { h: 'Booked (MT)', k: 'booked', fmt: 'mt', w: 12 }, { h: 'Available (MT)', k: 'avail', fmt: 'mt', w: 13 }, { h: 'Incoming (MT)', k: 'incoming', fmt: 'mt', w: 12 }], rows(), kind === 'tmt' ? 'TMT stock' : 'Structural stock');
    body();
  }
  function drawStruct() { itemTable({ cats: ['STRUCTURAL', 'STRL'], kind: 'struct' }); }
  function drawTmt() { itemTable({ cats: ['TMT'], kind: 'tmt' }); }
  draw();
}


// Leads → ⬇ Download: company, contact, 10-digit mobile, email of leads added in a date range (optionally only those matching the screen filters)
const mob10 = p => { const x = String(p || '').replace(/\D/g, ''); return x.length >= 10 ? x.slice(-10) : x; };
function leadDownload(d) {
  const t = today(), m1 = t.slice(0, 8) + '01';
  modal(`<h2>Download leads</h2>
    <p class="small muted">Leads <b>added</b> between these dates, as an Excel file: company, contact person, mobile (10 digits, no +91), email, city, source and date added.</p>
    <div class="grid2"><div class="f"><label>From</label><input type="date" id="ldF" value="${m1}" max="${t}"></div><div class="f"><label>To</label><input type="date" id="ldT" value="${t}" max="${t}"></div></div>
    <div class="toolbar" style="margin:4px 0;flex-wrap:wrap;gap:6px">${[['This month', m1, t], ['Last 7 days', addDays(t, -6), t], ['Last 30 days', addDays(t, -29), t], ['All', '2000-01-01', t]].map(([l, f, to]) => `<button class="btn sm sec" data-ldq="${f}|${to}">${l}</button>`).join('')}</div>
    <label class="small"><input type="checkbox" id="ldS"> Only leads matching the filters on the screen (search, source, owner, category)</label>
    <label class="small" style="display:block;margin-top:4px"><input type="checkbox" id="ldM" checked> Leave out leads with no mobile and no email</label>
    <p class="small b" id="ldN" style="margin:10px 0 0"></p>
    <div class="acts"><span class="sp"></span><button class="btn sec" id="ldX">Cancel</button><button class="btn" id="ldGo">⬇ Download Excel</button></div>`);
  const pick = () => {
    const f = $('#ldF').value, to = $('#ldT').value, q = norm(LF.q || '');
    return d.rows.filter(l => { const a = dIST(l.created_at); return (!f || a >= f) && (!to || a <= to); })
      .filter(l => !$('#ldS').checked || ((!q || norm([l.company, l.contact, l.city, l.phone, l.product].join(' ')).includes(q)) && (!LF.src || l.source === LF.src)
        && (!LF.own || (LF.own === '-' ? !l.owner_email : LF.own === 'me' ? l.owner_email === S.me.key : l.owner_email === LF.own)) && (!LF.cat || (LF.cat === '-' ? !l.category : l.category === LF.cat))))
      .filter(l => !$('#ldM').checked || mob10(l.phone) || l.email)
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  };
  const cnt = () => { const n = pick().length; $('#ldN').textContent = `${n} lead${n === 1 ? '' : 's'} will be downloaded`; $('#ldGo').disabled = !n; };
  ['ldF', 'ldT', 'ldS', 'ldM'].forEach(id => $('#' + id).onchange = cnt);
  $$('[data-ldq]').forEach(b => b.onclick = () => { const [f, to] = b.dataset.ldq.split('|'); $('#ldF').value = f === '2000-01-01' ? '' : f; $('#ldT').value = to; cnt(); });
  $('#ldX').onclick = closeModal;
  $('#ldGo').onclick = async () => {
    const f = $('#ldF').value, to = $('#ldT').value, rows = pick().map((r, i) => ({ ...r, _sn: i + 1 }));
    await downloadXlsx(`BSC-leads-${f || 'all'}-to-${to}.xlsx`, 'Leads', [
      { h: 'S.No', k: '_sn', w: 6 }, { h: 'Company Name', k: 'company', w: 38 }, { h: 'Contact Person', k: 'contact', w: 22 },
      { h: 'Mobile', v: r => mob10(r.phone), w: 13 }, { h: 'Email', k: 'email', w: 30 }, { h: 'City', k: 'city', w: 16 }, { h: 'Source', k: 'source', w: 20 },
      { h: 'Added on', v: r => fdate(dIST(r.created_at)), w: 13 }], rows, `Bharat Steel (Chennai) Pvt. Ltd. — Leads added ${f ? fdate(f) : 'till'} ${f ? 'to ' : ''}${fdate(to)}`);
    closeModal(); toast(`${rows.length} leads downloaded`);
  };
  cnt();
}

// Sales funnel on the Dashboard (Dec 2026): enquiries → quoted / regret / not yet answered → converted / lost / awaiting the customer's reply
const emExisting = r => !!r.card_code || r.sap_status === 'existing';
function funnelDraw(el, rows) {
  const wasQuoted = r => !!(r.n_quotes || r.quote_value || r.quote_ref || r.status === 'quoted');
  const n = rows.length, conv = rows.filter(r => ['so', 'order'].includes(r._st)), lost = rows.filter(r => r._st === 'lost' && wasQuoted(r)),
    regret = rows.filter(r => r._st === 'lost' && !wasQuoted(r)), wait = rows.filter(r => r._st === 'quoted'), open = rows.filter(r => r._st === 'open'),
    quoted = conv.length + lost.length + wait.length;
  const pc = (a, b) => b ? Math.round(100 * a / b) + '%' : '—';
  // reasons the sales team gave (Regret / Lost), shown in a box on hover
  const why = list => { if (!list.length) return '';
    const by = {}; list.forEach(r => { const k = String(r.lost_reason || 'No reason given').replace(/^Regret:\s*/i, ''); by[k] = (by[k] || 0) + 1; });
    const top = Object.entries(by).sort((a, b) => b[1] - a[1]);
    const last = [...list].sort((a, b) => String(b.enq_date).localeCompare(String(a.enq_date))).slice(0, 6);
    return `<div class="fpop"><div class="b" style="margin-bottom:4px">Reasons given by sales</div>
      <table>${top.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r b">${v}</td><td class="r muted">${Math.round(100 * v / list.length)}%</td></tr>`).join('')}</table>
      <div class="b" style="margin:8px 0 4px">Latest</div>${last.map(r => `<div class="fli"><b>${esc(r.company || r.ref)}</b> <span class="muted">${esc(r.ref)} · ${fdate(r.enq_date)} · ${esc(staffName(r.owner_email) || '')}</span><br>${esc(String(r.lost_reason || 'No reason given').replace(/^Regret:\s*/i, ''))}${r.reject_note ? ` — <i>${esc(String(r.reject_note).slice(0, 140))}</i>` : ''}</div>`).join('')}</div>`; };
  // where these enquiries came from (mail, Google Ads, phone …), shown in a box on hover
  const meds = (list, title = 'By medium') => { if (!list.length) return '';
    const by = {}; list.forEach(r => { const k = r._m || 'Other'; by[k] = (by[k] || 0) + 1; });
    return `<div class="b" style="margin-bottom:4px">${title}</div><table>${Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r b">${v}</td><td class="r muted">${Math.round(100 * v / list.length)}%</td></tr>`).join('')}</table>`; };
  const mpop = list => list.length ? `<div class="fpop">${meds(list)}</div>` : '';
  const wpop = list => list.length ? why(list).replace(/<\/div>$/, `<div style="margin-top:8px">${meds(list)}</div></div>`) : '';
  const box = (lbl, v, sub, bg, fg, w, st, pop = '') => `<div class="fbx${pop ? ' fhas' : ''}" ${st ? `data-fst="${st}"` : ''} style="flex:${Math.max(v, n ? n * 0.12 : 1)} 1 0;min-width:${w}px;background:${bg};color:${fg}">
      <div class="fl">${lbl}${pop ? ' ⓘ' : ''}</div><div class="fv">${v.toLocaleString('en-IN')}</div><div class="fs">${sub}</div>${pop}</div>`;
  el.innerHTML = n ? `<style>.fun{display:flex;flex-direction:column;align-items:center;gap:6px}.frow{display:flex;gap:6px;justify-content:center}
      .fbx{border-radius:8px;padding:8px 10px;text-align:center;box-sizing:border-box}.fbx[data-fst]{cursor:pointer}.fbx .fl{font-size:12px;font-weight:600}
      .fbx .fv{font-size:22px;font-weight:700;line-height:1.2}.fbx .fs{font-size:11px;opacity:.85}
      .fhas{position:relative}.fpop{display:none;position:absolute;z-index:30;top:calc(100% + 6px);left:50%;transform:translateX(-50%);width:340px;max-width:86vw;background:#fff;color:#1E1D1D;
        border:1px solid #D0D7E2;border-radius:8px;box-shadow:0 8px 24px rgba(10,43,102,.18);padding:10px 12px;text-align:left;font-size:12px;line-height:1.35;cursor:default}
      .fhas:hover .fpop,.fhas:focus-within .fpop{display:block}.fpop table{width:100%;border-collapse:collapse}.fpop td{padding:2px 4px;border-bottom:1px solid #EEF2F6}
      .fpop .fli{padding:4px 0;border-bottom:1px solid #EEF2F6}</style>
    <div class="fun">
      <div class="frow" style="width:100%">${box('Enquiries', n, 'received in the period', '#0A2B66', '#fff', 160, '', mpop(rows))}</div>
      <div class="frow" style="width:86%">${box('Quoted', quoted, pc(quoted, n) + ' of enquiries', '#01578C', '#fff', 110, 'quoted', mpop([...conv, ...lost, ...wait]))}${box('Regret', regret.length, pc(regret.length, n) + ' · we could not supply', '#F2E3E1', '#8A1C10', 100, 'lost', wpop(regret))}${box('Not answered yet', open.length, pc(open.length, n) + ' · no quote or regret', '#EEF2F6', '#1E1D1D', 110, 'open', mpop(open))}</div>
      <div class="frow" style="width:66%">${box('Converted', conv.length, pc(conv.length, quoted) + ' of quoted · ' + pc(conv.length, n) + ' overall', '#DFF3E6', '#0B5D2A', 100, 'so', mpop(conv))}${box('Lost', lost.length, pc(lost.length, quoted) + ' of quoted', '#F2E3E1', '#8A1C10', 90, 'lost', wpop(lost))}${box('Awaiting reply', wait.length, pc(wait.length, quoted) + ' of quoted · customer not replied', '#FFF4DE', '#7A4B00', 110, 'quoted', mpop(wait))}</div>
    </div>
    <p class="small muted" style="margin:8px 0 0;text-align:center">Converted = order received or sales order in SAP · Lost = rejected after a quotation · Regret = closed without a quotation. Point at a box (ⓘ) to see the split by medium (and the reasons for Regret and Lost) · click a box to list those enquiries.</p>`
    : '<p class="small muted" style="margin:0">No enquiries for this choice in the period.</p>';
  [...el.querySelectorAll('[data-fst]')].forEach(b => b.onclick = e => { if (e.target.closest('.fpop')) return; const sel = $('#mSt'); if (!sel) return; sel.value = b.dataset.fst; sel.dispatchEvent(new Event('change')); $('#mL')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
}

/* Admin → Mail history: one-time scan of info@ for a past period → how many enquiries came by mail and how many were quoted / regretted */
let HRUN = false;
async function adminHist() {
  const draw = d => {
    const r = d.run, k = {}; (d.kinds || []).forEach(x => { k[x.dir + ':' + x.kind] = x.n; });
    const span = r ? (new Date(String(r.date_to).slice(0, 10) + 'T23:59:59+05:30') - new Date(String(r.date_from).slice(0, 10) + 'T00:00:00+05:30')) : 1;
    const pct = d.pct != null ? d.pct : r ? (r.done ? 100 : Math.max(0, Math.min(99, Math.round(100 * (new Date(r.cursor_at) - new Date(String(r.date_from).slice(0, 10) + 'T00:00:00+05:30')) / span)))) : 0;
    const lanes = d.lanes || [];
    $('#adb').innerHTML = `<div class="card"><h2 style="margin:0 0 6px">Mail history <small class="muted">info@ only</small></h2>
      <p class="small muted" style="margin:0 0 10px">Reads every mail in info@bharatsteels.in for the period once: received mails are sorted "customer enquiry or not", sent mails "quotation / regret / other reply". Replies are matched to the enquiry by mail thread (else the customer's address within 45 days). It runs in the background with the 15-minute mail check; keep this page open to make it go faster.</p>
      <div class="toolbar" style="flex-wrap:wrap;gap:8px"><label class="small">From <input type="date" id="hF" value="${esc(r ? String(r.date_from).slice(0, 10) : '2026-01-01')}"></label>
        <label class="small">To <input type="date" id="hT" value="${esc(r ? String(r.date_to).slice(0, 10) : '2026-12-05')}"></label>
        <button class="btn sec" id="hGo">${r ? 'Start again for these dates' : 'Start scan'}</button><span class="sp"></span>
        ${r && !r.done ? `<button class="btn sec" id="hP">${r.paused ? '▶ Resume' : '⏸ Pause'}</button>` : ''}
        <button class="btn" id="hX" ${k['in:enquiry'] ? '' : 'disabled'}>⬇ Download Excel</button></div>
      ${r ? `<div style="margin:10px 0 4px;height:10px;background:#EEF2F6;border-radius:5px;overflow:hidden"><div style="width:${pct}%;height:100%;background:${r.done ? '#1E9E6A' : '#01578C'}"></div></div>
      <div class="small">${r.done ? `✅ Finished ${fdt(r.finished_at)}` : r.paused ? '⏸ Paused' : `Reading… <b>${pct}%</b> done${lanes.length ? ` · ${lanes.filter(l => l.done).length} of ${lanes.length} parts finished, ${lanes.filter(l => l.busy).length} reading now` : ''}`} · ${num(r.seen).toLocaleString('en-IN')} mails read, ${num(r.checked).toLocaleString('en-IN')} checked by Claude${HRUN ? ' · <b>running from this page</b>' : ''}
        ${r.error ? `<div class="err small">Last error: ${esc(r.error)}</div>` : ''}</div>
      <div class="kpis" style="margin-top:10px">
        <div class="kpi"><div class="l">Customer enquiries (mails)</div><div class="v">${(k['in:enquiry'] || 0).toLocaleString('en-IN')}</div><div class="s">received mails sorted as enquiry</div></div>
        <div class="kpi"><div class="l">Quotation mails sent</div><div class="v">${(k['out:quotation'] || 0).toLocaleString('en-IN')}</div></div>
        <div class="kpi"><div class="l">Regret mails sent</div><div class="v">${(k['out:regret'] || 0).toLocaleString('en-IN')}</div></div>
        <div class="kpi"><div class="l">Other replies</div><div class="v">${(k['out:reply'] || 0).toLocaleString('en-IN')}</div></div></div>
      <p class="small muted" style="margin:6px 0 0">Counts here are mails; the Excel counts enquiries (a thread with several mails counts once) and what was sent back for each.</p>` : ''}</div>`;
    $('#hGo').onclick = async () => { if (r && !confirm('Start again? What was read so far stays; the scan restarts from the From date (mails already read are not read twice).')) return; await api('/api/crm', { action: 'hist_start', from: $('#hF').value, to: $('#hT').value }); loop(); };
    if ($('#hP')) $('#hP').onclick = async () => { await api('/api/crm', { action: 'hist_pause', paused: !r.paused }); refresh(); };
    $('#hX').onclick = () => histExcel().catch(e => toast(e.message));
  };
  const refresh = async () => draw(await api('/api/crm', { action: 'hist_status' }));
  const loop = async () => {   // keeps the scan going while this page is open: 4 parts read side by side
    if (HRUN) return refresh(); HRUN = true;
    const worker = async n => { await new Promise(s => setTimeout(s, n * 3000));
      for (let busy = 0; ;) { if (ADtab !== 'hist' || !$('#hX')) break;
        let d; try { d = await api('/api/crm', { action: 'hist_run' }); } catch (e) { await new Promise(s => setTimeout(s, 15000)); continue; }
        if (ADtab === 'hist' && $('#adb')) draw(d);
        if (!d.run || d.run.done || d.run.paused || (d.tick?.idle && !d.tick?.busy)) break;
        if (d.tick?.busy) { if (++busy > 6) break; await new Promise(s => setTimeout(s, 30000)); } else busy = 0;
        if (d.tick?.error) await new Promise(s => setTimeout(s, 20000)); } };
    try { await Promise.all([0, 1, 2, 3].map(worker)); } finally { HRUN = false; if (ADtab === 'hist' && $('#hX')) refresh(); }
  };
  $('#adb').innerHTML = '<div class="empty">Loading…</div>';
  const d = await api('/api/crm', { action: 'hist_status' }); draw(d);
  if (d.run && !d.run.done && !d.run.paused) loop();
}
async function histExcel() {
  toast('Building the Excel…');
  const d = await api('/api/crm', { action: 'hist_report' });
  const e = d.enquiries, r = d.run, X = await excel(), wb = new X.Workbook();
  const NAVY = 'FF0A2B66', BLUE = 'FF01578C', LIGHT = 'FFF4F6F8';
  const head = (ws, row, cols) => { const hr = ws.getRow(row); cols.forEach((c, i) => { const cell = hr.getCell(i + 1); cell.value = c; cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }; cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }; }); hr.height = 30; };
  const ist = t => t ? new Date(new Date(t).getTime() + 330 * 6e4) : null, mkey = t => ist(t).toISOString().slice(0, 7);
  const title = `info@bharatsteels.in — mail enquiries ${fdate(String(r.date_from).slice(0, 10))} to ${fdate(String(r.date_to).slice(0, 10))}${r.done ? '' : ' (scan not finished — partial)'}`;
  // Summary by month
  const s = wb.addWorksheet('Summary', { views: [{ state: 'frozen', ySplit: 3 }] });
  s.mergeCells(1, 1, 1, 8); s.getCell(1, 1).value = title; s.getCell(1, 1).font = { bold: true, size: 13, color: { argb: NAVY } }; s.getRow(1).height = 22;
  s.mergeCells(2, 1, 2, 8); s.getCell(2, 1).value = 'Read from the mails themselves (sorted by Claude); a thread with several mails counts as one enquiry. Quoted % = quoted ÷ enquiries.'; s.getCell(2, 1).font = { italic: true, size: 9, color: { argb: 'FF667085' } };
  head(s, 3, ['Month', 'Enquiries', 'Quoted', 'Regret', 'Replied, no quote', 'No reply found', 'Quoted %', 'Regret %']);
  const months = [...new Set(e.map(x => mkey(x.at)))].sort();
  months.forEach((m, i) => { const L = e.filter(x => mkey(x.at) === m), rr = 4 + i, c = o => L.filter(x => x.outcome === o).length;
    const row = s.getRow(rr); row.values = [new Date(m + '-01T00:00:00Z'), L.length, c('Quoted'), c('Regret'), c('Replied, no quote'), c('No reply found'), { formula: `IF(B${rr}=0,"",C${rr}/B${rr})` }, { formula: `IF(B${rr}=0,"",D${rr}/B${rr})` }];
    row.getCell(1).numFmt = 'mmm yyyy'; row.getCell(7).numFmt = '0%'; row.getCell(8).numFmt = '0%';
    if (i % 2) for (let j = 1; j <= 8; j++) row.getCell(j).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: LIGHT } }; });
  const tr = 4 + months.length, t = s.getRow(tr);
  t.values = ['Total', ...['B', 'C', 'D', 'E', 'F'].map(c => ({ formula: `SUM(${c}4:${c}${tr - 1})` })), { formula: `IF(B${tr}=0,"",C${tr}/B${tr})` }, { formula: `IF(B${tr}=0,"",D${tr}/B${tr})` }];
  for (let j = 1; j <= 8; j++) { const c = t.getCell(j); c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } }; }
  t.getCell(7).numFmt = '0%'; t.getCell(8).numFmt = '0%';
  [12, 11, 10, 10, 14, 14, 10, 10].forEach((w, i) => { s.getColumn(i + 1).width = w; });
  if (months.length) s.addConditionalFormatting({ ref: `G4:G${tr - 1}`, rules: [{ type: 'dataBar', cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }], color: { argb: 'FF1E9E6A' } }] });
  // Enquiry log
  const w = wb.addWorksheet('Enquiry log', { views: [{ state: 'frozen', ySplit: 1 }] });
  const cols = [['S.No', 6], ['Received', 17], ['Customer', 30], ['From (mail)', 28], ['Subject', 40], ['Items asked', 36], ['Outcome', 16], ['Quoted on', 17], ['Quoted by', 18], ['Regret on', 17], ['Regret by', 18], ['Regret reason', 30], ['Replied on', 17]];
  head(w, 1, cols.map(c => c[0])); cols.forEach((c, i) => { w.getColumn(i + 1).width = c[1]; });
  const OC = { Quoted: 'FFDFF3E6', Regret: 'FFF2E3E1', 'Replied, no quote': 'FFFFF4DE', 'No reply found': 'FFEEF2F6' };
  e.forEach((x, i) => { const row = w.getRow(2 + i);
    row.values = [i + 1, ist(x.at), x.customer || x.from_name || '', x.from_addr || '', x.subject || '', x.items || '', x.outcome, ist(x.quote_at), x.quote_by || '', ist(x.regret_at), x.regret_by || '', x.regret_reason || '', ist(x.reply_at)];
    [2, 8, 10, 13].forEach(j => { row.getCell(j).numFmt = 'dd-mmm-yyyy hh:mm'; });
    row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: OC[x.outcome] } }; row.getCell(7).font = { bold: true }; });
  w.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  // CRM's own record of mail enquiries for the same dates (the CRM holds them from Oct 2026)
  try {
    const m = await api('/api/crm', { action: 'enq_master', from: String(r.date_from).slice(0, 10), to: String(r.date_to).slice(0, 10) });
    const rows = m.rows.filter(x => /mail/i.test(x.source || '') || ['MAIL', 'import'].includes(x.created_by)).sort((a, b) => String(a.enq_date).localeCompare(String(b.enq_date)));
    const quoted = x => !!(x.n_quotes || x.quote_value || (x.quote_status && x.quote_status !== 'draft') || x.status === 'quoted');
    const st = x => x.so_num || ['order_received', 'bp_created'].includes(x.status) ? 'Converted' : x.status === 'rejected' ? (quoted(x) ? 'Lost after quote' : 'Regret') : quoted(x) ? 'Quoted' : 'Not answered yet';
    const c = wb.addWorksheet('CRM (from Oct 2026)', { views: [{ state: 'frozen', ySplit: 2 }] });
    c.mergeCells(1, 1, 1, 9); c.getCell(1, 1).value = `CRM record of mail enquiries (CRM in use from Oct 2026) — ${rows.length} enquiries`; c.getCell(1, 1).font = { bold: true, size: 13, color: { argb: NAVY } };
    const cc = [['Date', 12], ['Enquiry', 14], ['Customer', 32], ['City', 14], ['Owner', 18], ['Status', 18], ['Reason', 28], ['Quotation', 15], ['SAP SO', 10]];
    head(c, 2, cc.map(x => x[0])); cc.forEach((x, i) => { c.getColumn(i + 1).width = x[1]; });
    const SC = { Converted: 'FFDFF3E6', Quoted: 'FFE3EEF8', Regret: 'FFF2E3E1', 'Lost after quote': 'FFF2E3E1', 'Not answered yet': 'FFEEF2F6' };
    rows.forEach((x, i) => { const row = c.getRow(3 + i), s1 = st(x);
      row.values = [new Date(d10(x.enq_date) + 'T00:00:00Z'), x.ref, x.company || '', x.city || '', staffName(x.owner_email) || '', s1, x.status === 'rejected' ? (x.lost_reason || '') : '', x.quote_ref || '', x.so_num || ''];
      row.getCell(1).numFmt = 'dd-mmm-yyyy'; row.getCell(6).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SC[s1] } }; row.getCell(6).font = { bold: true }; });
    c.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: cc.length } };
    // CRM by month, beside the mail summary
    const sr = s.rowCount + 3; s.mergeCells(sr, 1, sr, 8); s.getCell(sr, 1).value = 'As recorded in the CRM (mail enquiries; CRM in use from Oct 2026)'; s.getCell(sr, 1).font = { bold: true, size: 12, color: { argb: NAVY } };
    head(s, sr + 1, ['Month', 'Enquiries', 'Quoted', 'Regret', 'Lost after quote', 'Converted', 'Not answered yet', 'Quoted %']);
    const cm = [...new Set(rows.map(x => d10(x.enq_date).slice(0, 7)))].sort();
    cm.forEach((mo, i) => { const L = rows.filter(x => d10(x.enq_date).slice(0, 7) === mo), k = o => L.filter(x => st(x) === o).length, rr = sr + 2 + i, row = s.getRow(rr);
      row.values = [new Date(mo + '-01T00:00:00Z'), L.length, k('Quoted') + k('Lost after quote') + k('Converted'), k('Regret'), k('Lost after quote'), k('Converted'), k('Not answered yet'), { formula: `IF(B${rr}=0,"",C${rr}/B${rr})` }];
      row.getCell(1).numFmt = 'mmm yyyy'; row.getCell(8).numFmt = '0%'; });
    const ct = sr + 2 + cm.length, crow = s.getRow(ct);
    crow.values = ['Total', ...['B', 'C', 'D', 'E', 'F', 'G'].map(x => ({ formula: `SUM(${x}${sr + 2}:${x}${ct - 1})` })), { formula: `IF(B${ct}=0,"",C${ct}/B${ct})` }];
    for (let j = 1; j <= 8; j++) { const x = crow.getCell(j); x.font = { bold: true, color: { argb: 'FFFFFFFF' } }; x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } }; }
    crow.getCell(8).numFmt = '0%';
    const nr = ct + 2; s.mergeCells(nr, 1, nr, 8);
    s.getCell(nr, 1).value = 'Mail scan counts every enquiry mail thread in info@ and what info@ sent back; the CRM counts enquiries entered in the CRM. Replies sent from a salesperson\'s own mailbox are not in info@, so the mail scan can show them as "No reply found".';
    s.getCell(nr, 1).font = { italic: true, size: 9, color: { argb: 'FF667085' } }; s.getCell(nr, 1).alignment = { wrapText: true }; s.getRow(nr).height = 30;
  } catch (err) { console.warn('CRM sheet', err); }
  const buf = await wb.xlsx.writeBuffer(), a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = `info-mail-enquiries-${String(r.date_from).slice(0, 10)}-to-${String(r.date_to).slice(0, 10)}.xlsx`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// Sales funnel → "By medium": the same funnel split by where the enquiry came from (mail, Google Ads, phone, WhatsApp …)
function mediumDraw(el, rows) {
  const wasQuoted = r => !!(r.n_quotes || r.quote_value || r.quote_ref || r.status === 'quoted');
  const cnt = L => { const conv = L.filter(r => ['so', 'order'].includes(r._st)).length, lost = L.filter(r => r._st === 'lost' && wasQuoted(r)).length,
    regret = L.filter(r => r._st === 'lost' && !wasQuoted(r)).length, wait = L.filter(r => r._st === 'quoted').length, open = L.filter(r => r._st === 'open').length;
    return { n: L.length, quoted: conv + lost + wait, regret, open, conv, lost, wait }; };
  const meds = [...new Set(rows.map(r => r._m || 'Other'))].map(m => [m, cnt(rows.filter(r => (r._m || 'Other') === m))]).sort((a, b) => b[1].n - a[1].n);
  const T = cnt(rows), pc = (a, b) => b ? Math.round(100 * a / b) + '%' : '—', max = Math.max(1, ...meds.map(([, c]) => c.n));
  if (!rows.length) { el.innerHTML = '<p class="small muted" style="margin:0">No enquiries for this choice in the period.</p>'; return; }
  const tr = (m, c, tot) => `<tr ${tot ? 'style="font-weight:700;background:#EEF2F6"' : `data-mmed="${esc(m)}" style="cursor:pointer" title="List the ${esc(m)} enquiries"`}>
      <td>${esc(m)}${tot ? '' : `<div style="height:4px;margin-top:3px;border-radius:2px;background:#01578C;width:${Math.max(4, Math.round(100 * c.n / max))}%"></div>`}</td>
      <td class="r b">${c.n}</td><td class="r">${pc(c.n, T.n)}</td>
      <td class="r" style="color:#01578C">${c.quoted}</td><td class="r" style="color:#8A1C10">${c.regret}</td><td class="r">${c.open}</td>
      <td class="r" style="color:#0B5D2A">${c.conv}</td><td class="r" style="color:#8A1C10">${c.lost}</td><td class="r" style="color:#7A4B00">${c.wait}</td>
      <td class="r b">${pc(c.quoted, c.n)}</td><td class="r">${pc(c.conv, c.n)}</td></tr>`;
  el.innerHTML = `<div class="tw mscroll"><table><tr><th>Medium</th><th class="r">Enquiries</th><th class="r">Share</th><th class="r">Quoted</th><th class="r">Regret</th><th class="r">Not answered yet</th>
      <th class="r">Converted</th><th class="r">Lost</th><th class="r">Awaiting reply</th><th class="r">Quoted %</th><th class="r">Converted %</th></tr>
      ${meds.map(([m, c]) => tr(m, c)).join('')}${tr('Total', T, true)}</table></div>
    <p class="small muted" style="margin:8px 0 0">Medium = where the enquiry came from. Click a medium to list its enquiries below. Online leads still waiting in To validate are not counted until forwarded.</p>`;
  [...el.querySelectorAll('[data-mmed]')].forEach(t => t.onclick = () => { const sel = $('#mMed'); if (!sel) return; sel.value = t.dataset.mmed; sel.dispatchEvent(new Event('change')); $('#mL')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
}


/* ---------------- SAP Orders (Jan 2027): a converted quotation goes into SAP by itself ----------------
   ✓ Converted → queued here → the SAP server (sap_orders.ps1, every 2 min) posts it through the Service Layer as a Sales Order draft
   (or a Sales Order, per the Admin setting) → the SAP document number (or SAP's error) shows here. */
const SO_ST = { queued: ['Waiting to go', 'info'], sending: ['Sending…', 'info'], posted: ['In SAP', 'ok'], failed: ['SAP refused', 'bad'],
  needs_fix: ['Needs fixing', 'warn'], waiting_bp: ['Waiting for BP', 'warn'], cancelled: ['Cancelled', ''] };
function sapOutChip(o) { const [l, c] = SO_ST[o.status] || [o.status, '']; return `<span class="chip ${c}">${esc(l)}</span>`; }
function sapQueuedNote(ref, r) {
  const m = r.mode === 'order' ? 'Sales Order' : 'Sales Order draft';
  if (r.sapError) return toast(`Marked converted — not sent to SAP: ${r.sapError}`, 8000);
  if (r.status === 'queued') return toast(`Marked converted — ${ref} goes into SAP as a ${m} within 2 minutes (see SAP Orders).`, 7000);
  modal(`<h2>${esc(ref)} — ${r.status === 'waiting_bp' ? 'waiting for the customer\'s BP in SAP' : 'fix these before it can go to SAP'}</h2>
    <ul class="small">${(r.problems || []).map(p => `<li>${esc(p)}</li>`).join('')}</ul>
    <p class="small muted">${r.status === 'waiting_bp' ? 'Once the BP is created in SAP, the quotation goes in by itself at the next SAP refresh.' : 'Edit the quotation and save — it is checked again and goes to SAP by itself once it is complete.'}</p>
    <div class="acts"><a class="btn sec" href="#/sapout" onclick="closeModal()">SAP Orders</a><span class="sp"></span><button class="btn" onclick="closeModal()">OK</button></div>`);
}
const SOV = { st: '' };
async function viewSapOrders() {
  const main = $('#main'); main.innerHTML = '<p class="muted">Loading…</p>';
  const d = await api('/api/crm', { action: 'sapout_list', status: SOV.st }), set = d.settings || {}, c = d.counts || {};
  const poll = d.poll ? `SAP server last checked ${fdt(d.poll.at)}${d.poll.company_db ? ` · company <b>${esc(d.poll.company_db)}</b>` : ''}${Date.now() - Date.parse(d.poll.at) > 15 * 60e3 ? ' <span class="chip bad">not checking — is the "BSC CRM SAP Orders" task running?</span>' : ''}`
    : '<span class="chip warn">The SAP server has not checked yet — set up sap_orders.ps1 on the SAP server</span>';
  const tabs = [['', 'All'], ['needs_fix', 'Needs fixing'], ['waiting_bp', 'Waiting for BP'], ['failed', 'SAP refused'], ['queued', 'Waiting to go'], ['posted', 'In SAP']];
  main.innerHTML = `<div class="toolbar"><h1 style="margin:0">SAP Orders</h1><span class="sp"></span><span class="small muted">${poll}</span></div>
    <p class="small muted" style="margin:0 0 10px">A quotation marked <b>✓ Converted</b> goes into SAP as a <b>${set.mode === 'order' ? 'Sales Order' : 'Sales Order draft'}</b>${set.auto === false ? ' when someone clicks ➜ Send to SAP on it' : ' by itself'}. Customer, items, quantity (MT), rate, tax code, warehouse 11, Form, MOU, grade and size are filled the same way as the SAP SO Excel.</p>
    ${d.admin ? `<div class="card" style="padding:8px 12px;margin-bottom:10px;display:flex;gap:14px;align-items:center;flex-wrap:wrap"><b class="small">Admin</b>
      <label class="small"><input type="checkbox" id="soAuto" ${set.auto !== false ? 'checked' : ''}> Send by itself when a quotation is marked converted</label>
      <label class="small">Post as <select id="soMode"><option value="draft" ${set.mode !== 'order' ? 'selected' : ''}>Sales Order draft (team checks &amp; adds in SAP)</option><option value="order" ${set.mode === 'order' ? 'selected' : ''}>Sales Order</option></select></label>
      <button class="btn sm" id="soSave">Save</button><span class="small" id="soMsg"></span></div>` : ''}
    <div class="toolbar" style="gap:6px;flex-wrap:wrap">${tabs.map(([k, l]) => `<button class="btn sm ${SOV.st === k ? '' : 'sec'}" data-st="${k}">${esc(l)}${k && c[k] ? ` (${c[k]})` : ''}</button>`).join('')}</div>
    <div class="tw"><table><thead><tr><th>Quotation</th><th>Customer</th><th class="r">Lines</th><th class="r">Qty (MT)</th><th class="r">Value</th><th>Status</th><th>SAP document</th><th>Details</th><th></th></tr></thead><tbody>
    ${d.rows.length ? d.rows.map(o => `<tr>
      <td><a href="#" data-q="${o.quote_id}">${esc(o.quote_ref || '')}</a><div class="small muted">${fdt(o.created_at)}${o.auto ? ' · auto' : ''}</div></td>
      <td>${esc(o.company || '')}<div class="small muted">${esc(o.card_code || 'no BP yet')}</div></td>
      <td class="r">${o.nlines || 0}</td><td class="r">${num(o.qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td><td class="r">${inr2(o.total)}</td>
      <td>${sapOutChip(o)}<div class="small muted">${o.mode === 'order' ? 'Sales Order' : 'Draft'}</div></td>
      <td>${o.doc_num ? `<b>${esc(o.doc_num)}</b><div class="small muted">${esc(o.company_db || '')} · ${fdt(o.posted_at)}</div>` : '—'}</td>
      <td class="small" style="max-width:420px">${o.error ? `<div class="${o.status === 'posted' ? 'muted' : 'err'}">${esc(o.error)}</div>` : ''}${o.status !== 'posted' && (o.problems || []).length ? `<ul style="margin:0;padding-left:16px">${o.problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}</td>
      <td style="white-space:nowrap">${canEdit() && ['failed', 'needs_fix', 'waiting_bp'].includes(o.status) ? `<button class="btn sm sec" data-again="${o.quote_id}" title="Check the quotation again and send it">↻ Send again</button> ` : ''}${canEdit() && ['failed', 'needs_fix', 'waiting_bp', 'queued'].includes(o.status) ? `<button class="btn sm sec" data-cancel="${o.id}">✕</button>` : ''}</td></tr>`).join('')
      : '<tr><td colspan="9" class="muted">Nothing here yet — mark a quotation ✓ Converted and it shows up here.</td></tr>'}
    </tbody></table></div>`;
  $$('[data-st]').forEach(b => b.onclick = () => { SOV.st = b.dataset.st; viewSapOrders(); });
  $$('[data-q]').forEach(a => a.onclick = e => { e.preventDefault(); quoteViewModal(Number(a.dataset.q)); });
  $$('[data-again]').forEach(b => b.onclick = async () => { b.disabled = true; try { const r = await api('/api/crm', { action: 'sapout_send', quote_id: Number(b.dataset.again) });
    toast(r.status === 'queued' ? 'Queued — goes to SAP within 2 minutes' : 'Still needs fixing — see the details', 5000); viewSapOrders(); } catch (e) { toast(e.message, 6000); b.disabled = false; } });
  $$('[data-cancel]').forEach(b => b.onclick = async () => { if (!confirm('Take this quotation out of the SAP queue? (It will not go to SAP.)')) return;
    try { await api('/api/crm', { action: 'sapout_cancel', id: Number(b.dataset.cancel) }); viewSapOrders(); } catch (e) { toast(e.message, 6000); } });
  if ($('#soSave')) $('#soSave').onclick = async () => { try { await api('/api/crm', { action: 'sapout_settings', auto: $('#soAuto').checked, mode: $('#soMode').value });
    $('#soMsg').innerHTML = '<span style="color:var(--ok)">✓ Saved</span>'; setTimeout(viewSapOrders, 700); } catch (e) { $('#soMsg').innerHTML = `<span class="err">${esc(e.message)}</span>`; } };
}
