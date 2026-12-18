// Enquiry Register (Dec 2026): an Excel file "Enquiry Register.xlsx" in a OneDrive folder (ai@bharatsteels.in), with a Dashboard and an
// Enquiry Log of every CRM enquiry from 5 Dec 2026. Rebuilt and overwritten whenever an enquiry or quotation changes (debounced),
// and checked every 15 minutes with the mail job.
import ExcelJS from 'exceljs';
import { getSql } from './_lib.js';
import { graphToken } from './_mail.js';

const env = (...n) => { for (const k of n) if (process.env[k]) return process.env[k].trim(); return ''; };
const FOLDER_LINK = () => env('REGISTER_FOLDER_URL') || 'https://bharatsteel-my.sharepoint.com/:f:/g/personal/ai_bharatsteels_in/IgCC0zvj3IgQTJzfBeGnSLmRAW7lxI3svTREEuQ9BBCjvPk?e=hS2kHf';
const FILE = 'Enquiry Register.xlsx';
const START = () => env('REGISTER_FROM') || '2026-12-05';

async function regSchema(sql) {
  await sql`CREATE TABLE IF NOT EXISTS crm_register (id INT PRIMARY KEY DEFAULT 1, drive_id TEXT, folder_id TEXT, item_id TEXT, web_url TEXT,
      last_export TIMESTAMPTZ, last_rows INT, last_error TEXT, last_try TIMESTAMPTZ, dirty_at TIMESTAMPTZ)`;
  await sql`INSERT INTO crm_register (id) VALUES (1) ON CONFLICT (id) DO NOTHING`;
}

async function g(method, path, { body, headers = {} } = {}) {
  const r = await fetch('https://graph.microsoft.com/v1.0' + path, { method, headers: { Authorization: 'Bearer ' + await graphToken(), ...headers }, body, signal: AbortSignal.timeout(60000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(`OneDrive ${method} failed (${r.status}): ${d.error?.message || ''}`); e.status = r.status; throw e; }
  return d;
}
// the shared folder link → drive + folder ids (cached)
async function folder(sql) {
  const [c] = await sql`SELECT drive_id, folder_id FROM crm_register WHERE id = 1`;
  if (c?.drive_id && c?.folder_id) return { drive: c.drive_id, folder: c.folder_id };
  const enc = 'u!' + Buffer.from(FOLDER_LINK()).toString('base64').replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-');
  const it = await g('GET', `/shares/${enc}/driveItem?$select=id,name,parentReference,folder`);
  if (!it.folder) throw new Error('The OneDrive link is not a folder');
  await sql`UPDATE crm_register SET drive_id = ${it.parentReference.driveId}, folder_id = ${it.id} WHERE id = 1`;
  return { drive: it.parentReference.driveId, folder: it.id };
}

/* ---------- the data: same medium / source / status as the CRM Dashboard ---------- */
const MED = r => { const s = `${r.source || ''} ${r.lead_channel || ''}`.toLowerCase();
  if (/whatsapp/.test(s)) return 'WhatsApp'; if (/google ads|gads/.test(s)) return 'Google Ads'; if (/website|web\b/.test(s)) return 'Website';
  if (/email|indiamart|mail/.test(s)) return 'Email'; if (/phone|call/.test(s)) return 'Phone'; if (/walk/.test(s)) return 'Walk-in'; if (/visit/.test(s)) return 'Sales visit'; return 'Other'; };
const SRC = r => { const s = r.source || '', d = r.source_detail || '';
  if (/indiamart/i.test(s)) return 'IndiaMART'; if (/website – paid|paid campaign/i.test(s)) return 'Website – paid campaign'; if (/website – organic/i.test(s)) return 'Website – organic';
  if (/google ads/i.test(s)) return 'Google Ads'; const via = d.match(/Via ([^·]+)/i); if (/email/i.test(s)) return via ? via[1].trim() : 'Direct mail';
  if (/whatsapp/i.test(s)) return /ad/i.test(d) || /ad/i.test(s) ? 'WhatsApp ad' : 'WhatsApp'; return s || '—'; };
const wasQuoted = r => !!(r.n_quotes || (r.quote_status && r.quote_status !== 'draft') || r.status === 'quoted');
const STATUS = r => r.so_num || ['order_received', 'bp_created'].includes(r.status) ? 'Converted'
  : r.status === 'rejected' ? (wasQuoted(r) ? 'Lost' : 'Regretted') : wasQuoted(r) ? 'Quoted' : 'Enquiry received';
const items = it => (Array.isArray(it) ? it : []).map(x => [x.product, x.grade, x.size, x.qty ? `${x.qty} ${x.unit || ''}`.trim() : ''].filter(Boolean).join(' ')).filter(Boolean).join('; ');

async function rows(sql) {
  const staff = new Map((await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name FROM crm_users`).map(u => [u.k, u.name]));
  const R = await sql`SELECT e.id, e.ref, e.enq_date::text AS enq_date, e.created_at, e.updated_at, e.company, e.contact, e.email, e.phone, e.city, e.gstin, e.items, e.total_qty::float AS total_qty,
        e.source, e.source_detail, e.owner_email, e.status, e.lost_reason, e.reject_note, e.card_code, e.sap_status, l.channel AS lead_channel,
        q.ref AS quote_ref, q.status AS quote_status, q.total::float AS quote_total, q.quote_date::text AS quote_date, q.so_num, q.so_date::text AS so_date, q.so_total::float AS so_total, q.updated_at AS q_upd,
        (SELECT COUNT(*)::int FROM crm_quotes x WHERE x.enquiry_id = e.id AND x.status NOT IN ('draft', 'superseded')) AS n_quotes
      FROM crm_enquiries e LEFT JOIN crm_leads l ON l.id = e.lead_id
      LEFT JOIN LATERAL (SELECT * FROM crm_quotes x WHERE x.enquiry_id = e.id AND x.status <> 'superseded'
        ORDER BY (x.so_entry IS NOT NULL) DESC, (x.status <> 'draft') DESC, x.id DESC LIMIT 1) q ON true
      WHERE e.enq_date >= ${START()} AND e.broker IS NULL ORDER BY e.enq_date, e.id`;
  return R.map(r => ({ ...r, med: MED(r), src: SRC(r), st: STATUS(r), owner: staff.get(r.owner_email) || r.owner_email || '',
    cust: r.card_code ? `Existing (${r.card_code})` : r.sap_status === 'existing' ? 'Existing' : 'New',
    prod: items(r.items), upd: [r.updated_at, r.q_upd].filter(Boolean).map(t => new Date(t)).sort((a, b) => b - a)[0] || null }));
}

/* ---------- the workbook ---------- */
const NAVY = 'FF0A2B66', BLUE = 'FF01578C', LIGHT = 'FFF4F6F8', GREY = 'FF667085';
const SF = { 'Enquiry received': ['FFEEF2F6', 'FF475467'], Quoted: ['FFE3EEF8', 'FF01578C'], Converted: ['FFDFF3E6', 'FF0B5D2A'], Regretted: ['FFF2E3E1', 'FF8A1C10'], Lost: ['FFF2E3E1', 'FF8A1C10'] };
const RS = '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"#,##0';
const fill = c => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: c } });
const ist = t => t ? new Date(new Date(t).getTime() + 330 * 6e4) : null;   // Excel shows the time as given → store IST wall time
const d0 = s => s ? new Date(s + 'T00:00:00Z') : null;

export async function buildRegister(sql) {
  const R = await rows(sql), wb = new ExcelJS.Workbook(); wb.creator = 'Bharat Steel CRM'; wb.created = new Date();
  const now = ist(new Date());
  const D = wb.addWorksheet('Dashboard', { views: [{ showGridLines: false }], properties: { tabColor: { argb: NAVY } } });
  /* Enquiry Log */
  const L = wb.addWorksheet('Enquiry Log', { views: [{ state: 'frozen', ySplit: 1 }], properties: { tabColor: { argb: BLUE } } });
  const cols = [['S.No', 6], ['Date', 12], ['Enquiry No', 14], ['Company Name', 34], ['Contact Person', 20], ['Mail ID', 30], ['Phone', 14], ['City', 14], ['Customer', 18],
    ['Products enquired', 46], ['Qty (MT)', 10], ['Medium', 12], ['Source', 20], ['Owner', 18], ['Status', 16], ['Quotation No', 15], ['Quotation date', 13], ['Quote value (₹)', 16],
    ['SAP SO No', 11], ['SO value (₹)', 15], ['Regret / lost reason', 30], ['Last updated', 17]];
  L.columns = cols.map(([h, w]) => ({ header: h, width: w }));
  const hr = L.getRow(1); hr.height = 30;
  hr.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(NAVY); c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
  R.forEach((r, i) => {
    const row = L.addRow([i + 1, d0(r.enq_date), r.ref, r.company, r.contact || '', r.email || '', r.phone || '', r.city || '', r.cust, r.prod, r.total_qty || null, r.med, r.src, r.owner, r.st,
      r.quote_ref || '', d0(r.quote_date), r.quote_total || null, r.so_num || '', r.so_total || null, ['Regretted', 'Lost'].includes(r.st) ? [r.lost_reason, r.reject_note].filter(Boolean).join(' — ') : '', ist(r.upd)]);
    row.getCell(2).numFmt = 'dd-mmm-yyyy'; row.getCell(17).numFmt = 'dd-mmm-yyyy'; row.getCell(22).numFmt = 'dd-mmm-yyyy hh:mm';
    row.getCell(11).numFmt = '#,##0.0'; row.getCell(18).numFmt = RS; row.getCell(20).numFmt = RS;
    [4, 10, 21].forEach(j => { row.getCell(j).alignment = { wrapText: true, vertical: 'top' }; });
    const [bg, fg] = SF[r.st]; const sc = row.getCell(15); sc.fill = fill(bg); sc.font = { bold: true, color: { argb: fg } }; sc.alignment = { horizontal: 'center', vertical: 'top' };
    if (i % 2) [1, 2, 3, 5, 6, 7, 8, 9, 11, 12, 13, 14].forEach(j => { row.getCell(j).fill = fill(LIGHT); });
  });
  L.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  const N = R.length + 1, rng = c => `'Enquiry Log'!$${c}$2:$${c}$${Math.max(2, N)}`;

  /* Dashboard (formulas on the log, with the values filled in) */
  [22, 13, 13, 13, 13, 13, 13, 14, 14].forEach((w, i) => { D.getColumn(i + 1).width = w; });
  D.mergeCells('A1:I1'); D.getCell('A1').value = 'Bharat Steel (Chennai) — Enquiry Register'; D.getCell('A1').font = { bold: true, size: 16, color: { argb: NAVY } }; D.getRow(1).height = 26;
  D.mergeCells('A2:I2'); D.getCell('A2').value = `Every enquiry recorded in the CRM from ${new Date(START() + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} · updated automatically from crm.bharatsteels.in · last update ${now.toISOString().slice(0, 16).replace('T', ' ')} IST`;
  D.getCell('A2').font = { italic: true, size: 9, color: { argb: GREY } };
  const cnt = (st, extra = []) => R.filter(r => (!st || r.st === st) && extra.every(([k, v]) => r[k] === v)).length;
  const sum = (k, st, extra = []) => R.filter(r => (!st || r.st === st) && extra.every(([kk, v]) => r[kk] === v)).reduce((s, r) => s + (r[k] || 0), 0);
  // KPI tiles
  const kp = [['Enquiries', `COUNTA(${rng('C')})`, R.length, '#,##0'], ['Quoted', `COUNTIF(${rng('O')},"Quoted")+COUNTIF(${rng('O')},"Converted")+COUNTIF(${rng('O')},"Lost")`, cnt('Quoted') + cnt('Converted') + cnt('Lost'), '#,##0'],
    ['Converted', `COUNTIF(${rng('O')},"Converted")`, cnt('Converted'), '#,##0'], ['Regretted', `COUNTIF(${rng('O')},"Regretted")`, cnt('Regretted'), '#,##0'],
    ['Not answered yet', `COUNTIF(${rng('O')},"Enquiry received")`, cnt('Enquiry received'), '#,##0'], ['Quote value', `SUM(${rng('R')})`, sum('quote_total'), RS], ['SO value', `SUM(${rng('T')})`, sum('so_total'), RS]];
  kp.forEach(([l, f, v, nf], i) => {
    const col = [1, 2, 3, 4, 6, 7, 8][i];
    const a = D.getCell(4, col), b = D.getCell(5, col);
    a.value = l; a.font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' } }; a.fill = fill(BLUE); a.alignment = { horizontal: 'center' };
    b.value = { formula: f, result: v }; b.numFmt = nf; b.font = { bold: true, size: 16, color: { argb: NAVY } }; b.alignment = { horizontal: 'center' }; b.fill = fill(LIGHT);
  });
  D.getRow(5).height = 28;
  const table = (top, title, label, keyCol, keys, keyField) => {
    D.mergeCells(top, 1, top, 9); const t = D.getCell(top, 1); t.value = title; t.font = { bold: true, size: 12, color: { argb: NAVY } };
    const hd = [label, 'Enquiries', 'Quoted', 'Converted', 'Regretted', 'Lost', 'Not answered', 'Quoted %', 'Converted %'];
    hd.forEach((h, i) => { const c = D.getCell(top + 1, i + 1); c.value = h; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(NAVY); c.alignment = { horizontal: 'center', wrapText: true }; });
    D.getRow(top + 1).height = 28;
    keys.forEach((k, i) => {
      const rr = top + 2 + i, crit = keyField === 'mon' ? null : `${rng(keyCol)},"${String(k).replace(/"/g, '""')}"`;
      const pick = keyField === 'mon' ? R.filter(r => r.enq_date.slice(0, 7) === k) : R.filter(r => r[keyField] === k);
      const n = st => pick.filter(r => r.st === st).length;
      const f = st => keyField === 'mon'
        ? `SUMPRODUCT((TEXT(${rng('B')},"yyyy-mm")="${k}")*(${rng('O')}="${st}"))` : `COUNTIFS(${crit},${rng('O')},"${st}")`;
      const tot = keyField === 'mon' ? `SUMPRODUCT(--(TEXT(${rng('B')},"yyyy-mm")="${k}"))` : `COUNTIF(${crit})`;
      const vals = [keyField === 'mon' ? new Date(k + '-01T00:00:00Z') : k, { formula: tot, result: pick.length },
        { formula: `${f('Quoted')}+${f('Converted')}+${f('Lost')}`, result: n('Quoted') + n('Converted') + n('Lost') }, { formula: f('Converted'), result: n('Converted') },
        { formula: f('Regretted'), result: n('Regretted') }, { formula: f('Lost'), result: n('Lost') }, { formula: f('Enquiry received'), result: n('Enquiry received') },
        { formula: `IF(B${rr}=0,"",C${rr}/B${rr})`, result: pick.length ? (n('Quoted') + n('Converted') + n('Lost')) / pick.length : '' },
        { formula: `IF(B${rr}=0,"",D${rr}/B${rr})`, result: pick.length ? n('Converted') / pick.length : '' }];
      vals.forEach((v, j) => { const c = D.getCell(rr, j + 1); c.value = v; if (i % 2) c.fill = fill(LIGHT); c.border = { bottom: { style: 'thin', color: { argb: 'FFD9DEE6' } } }; });
      if (keyField === 'mon') D.getCell(rr, 1).numFmt = 'mmm yyyy';
      D.getCell(rr, 8).numFmt = '0%'; D.getCell(rr, 9).numFmt = '0%';
    });
    const tr = top + 2 + keys.length;
    ['Total', ...['B', 'C', 'D', 'E', 'F', 'G'].map(c => ({ formula: `SUM(${c}${top + 2}:${c}${tr - 1})` })), { formula: `IF(B${tr}=0,"",C${tr}/B${tr})` }, { formula: `IF(B${tr}=0,"",D${tr}/B${tr})` }]
      .forEach((v, j) => { const c = D.getCell(tr, j + 1); c.value = v; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(BLUE); if (j >= 7) c.numFmt = '0%'; });
    if (keys.length) D.addConditionalFormatting({ ref: `H${top + 2}:H${tr - 1}`, rules: [{ type: 'dataBar', cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 1 }], color: { argb: 'FF1E9E6A' } }] });
    return tr + 2;
  };
  const by = k => [...new Set(R.map(r => r[k]))].sort((a, b) => R.filter(r => r[k] === b).length - R.filter(r => r[k] === a).length);
  let top = 7;
  top = table(top, 'By month', 'Month', 'B', [...new Set(R.map(r => r.enq_date.slice(0, 7)))].sort(), 'mon');
  top = table(top, 'By medium (where the enquiry came from)', 'Medium', 'L', by('med'), 'med');
  top = table(top, 'By source', 'Source', 'M', by('src'), 'src');
  top = table(top, 'By owner (salesperson)', 'Owner', 'N', by('owner'), 'owner');
  // regret / lost reasons
  D.mergeCells(top, 1, top, 9); D.getCell(top, 1).value = 'Regret / lost reasons'; D.getCell(top, 1).font = { bold: true, size: 12, color: { argb: NAVY } };
  ['Reason', 'Regretted', 'Lost'].forEach((h, i) => { const c = D.getCell(top + 1, i + 1); c.value = h; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(NAVY); });
  const reasons = [...new Set(R.filter(r => ['Regretted', 'Lost'].includes(r.st)).map(r => r.lost_reason || 'Not given'))];
  reasons.forEach((k, i) => { const rr = top + 2 + i;
    D.getCell(rr, 1).value = k; D.getCell(rr, 2).value = R.filter(r => r.st === 'Regretted' && (r.lost_reason || 'Not given') === k).length;
    D.getCell(rr, 3).value = R.filter(r => r.st === 'Lost' && (r.lost_reason || 'Not given') === k).length; if (i % 2) [1, 2, 3].forEach(j => { D.getCell(rr, j).fill = fill(LIGHT); }); });
  wb.views = [{ activeTab: 0, firstSheet: 0, visibility: 'visible' }];
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), rows: R.length };
}

/* ---------- upload (overwrite) ---------- */
export async function exportRegister({ force = false, minGapMs = 60000 } = {}) {
  const sql = getSql(); await regSchema(sql);
  const [st] = await sql`SELECT last_export, last_try, dirty_at,
      GREATEST((SELECT MAX(updated_at) FROM crm_enquiries WHERE enq_date >= ${START()}), (SELECT MAX(updated_at) FROM crm_quotes)) AS changed FROM crm_register WHERE id = 1`;
  const changed = st.changed && (!st.last_export || new Date(st.changed) > new Date(st.last_export));
  if (!force && !changed && !st.dirty_at) return { skipped: 'no change' };
  if (!force && st.last_try && Date.now() - new Date(st.last_try).getTime() < minGapMs) return { skipped: 'too soon' };
  await sql`UPDATE crm_register SET last_try = now() WHERE id = 1`;
  try {
    const { drive, folder: fid } = await folder(sql);
    const { buffer, rows } = await buildRegister(sql);
    const it = await g('PUT', `/drives/${drive}/items/${fid}:/${encodeURIComponent(FILE)}:/content?@microsoft.graph.conflictBehavior=replace`,
      { body: buffer, headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
    await sql`UPDATE crm_register SET item_id = ${it.id}, web_url = ${it.webUrl || null}, last_export = now(), last_rows = ${rows}, last_error = null, dirty_at = null WHERE id = 1`;
    return { ok: true, rows, url: it.webUrl };
  } catch (e) {
    await sql`UPDATE crm_register SET last_error = ${String(e.message).slice(0, 300)}, dirty_at = COALESCE(dirty_at, now()) WHERE id = 1`;
    return { error: e.message, status: e.status };
  }
}
export async function registerStatus(sql) { await regSchema(sql); const [r] = await sql`SELECT * FROM crm_register WHERE id = 1`; return r; }
