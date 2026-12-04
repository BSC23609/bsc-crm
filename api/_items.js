// SAP item master lookups for quotations: search as you type, and best matches for a free-text line
// ("10mm HR plate E350 2500x6300", "ISMB 200", "TMT 12 Fe550D") from enquiries and from documents read by OCR.
import { getSql } from './_lib.js';

let _cache = null, _at = 0;
export async function loadItems(force = false) {
  if (!force && _cache && Date.now() - _at < 10 * 60e3) return _cache;
  const rows = await getSql()`SELECT item_code, name, frgn_name, group_name, uom, hsn, on_hand::float AS on_hand, committed::float AS committed,
      list_price::float AS list_price, last_price::float AS last_price, last_sale, avg_price90::float AS avg_price90, qty365::float AS qty365,
      data->>'SWeight1' AS sw, data->>'SWght1MG' AS swmg, data->>'SWght1UnitName' AS swunit, data->>'UomConv' AS uomconv, data->>'UomBase' AS uombase
    FROM crm_items WHERE in_sap AND active`;
  for (const r of rows) { r._t = tokens(`${r.name} ${r.frgn_name || ''} ${r.item_code}`); r.wt = sapWeight(r); delete r.sw; delete r.swmg; delete r.swunit; delete r.uomconv; delete r.uombase; }
  _cache = rows; _at = Date.now();
  return rows;
}

// Words that mean the same thing in steel enquiries
const SYN = { plates: 'plate', sheets: 'sheet', coils: 'coil', beams: 'beam', channels: 'channel', angles: 'angle', bars: 'bar', rods: 'rod', flats: 'flat',
  pipes: 'pipe', tubes: 'tube', chequered: 'chequer', checkered: 'chequer', chq: 'chequer', hot: 'hr', cold: 'cr', galvanised: 'gi', galvanized: 'gi',
  mild: 'ms', rebar: 'tmt', saria: 'tmt', sariya: 'tmt', npb: 'npb', wpb: 'wpb', thk: '',
  // section names written many ways in enquiries vs. the SAP item names (ISMB 200 = MB 200 = RS joist / beam 200)
  ismb: 'beam', mb: 'beam', rsj: 'beam', joist: 'beam', joists: 'beam', isjb: 'beam', islb: 'beam', ismc: 'channel', mc: 'channel', isjc: 'channel', islc: 'channel',
  isa: 'angle', ang: 'angle', chnl: 'channel', ch: 'channel', plt: 'plate', pl: 'plate', shts: 'sheet', sht: 'sheet', sail: '', jsw: '', rinl: '', vsp: '', thick: '', mm: '', mtr: '', meter: '', metre: '',
  size: '', grade: '', of: '', and: '', the: '', for: '', with: '', is: '', nos: '', no: '', qty: '', mt: '', ton: '', tons: '', kg: '' };
// "10mm" -> 10 ; "2.00" -> 2 ; "2500x6300" -> 2500 6300 ; "Fe550D" -> fe550d + 550 ; "E 350" -> e350
export function tokens(text) {
  let t = ' ' + String(text || '').toLowerCase() + ' ';
  t = t.replace(/\b([a-z]{2,5})(\d{2,4})\b/g, (m, a, b) => ['fe', 'is'].includes(a) ? m : `${a} ${b}`);   // "ismb200" -> "ismb 200"
  t = t.replace(/(\d)\s*[x×*]\s*(\d)/g, '$1 $2').replace(/(\d)\s*(mm|mtr|m|kg|mt)\b/g, '$1')
       .replace(/\b(e|fe|is)\s+(\d{3,4})/g, '$1$2').replace(/[^a-z0-9.]+/g, ' ');
  const out = new Set();
  for (let w of t.split(' ')) {
    if (!w || w === '.') continue;
    w = w.replace(/^\.+|\.+$/g, '');
    if (/^\d+(\.\d+)?$/.test(w)) { out.add('#' + parseFloat(w)); continue; }
    if (w in SYN) { if (SYN[w]) out.add(SYN[w]); continue; }
    const m = w.match(/^(e|fe|is)(\d{3,4})([a-z]*)$/);      // grades: e350, fe550d, is2062
    if (m) { out.add(w); out.add('#' + parseFloat(m[2])); continue; }
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    if (w.length >= 2) out.add(w);
  }
  return out;
}

// Score one item against a query: numbers (sizes, grades) count most, product words next; items sold more win ties.
function score(q, item) {
  let s = 0, hitNum = 0, numQ = 0;
  for (const tk of q) {
    const isNum = tk.startsWith('#');
    if (isNum) numQ++;
    if (item._t.has(tk)) { s += isNum ? 2.2 : 1.6; if (isNum) hitNum++; }
  }
  if (!s) return 0;
  const extra = [...item._t].filter(t => !q.has(t)).length;   // item words the query did not mention
  s -= extra * 0.12;
  if (numQ && !hitNum) s -= 1;                                  // sizes given but none match
  return s + Math.min(Math.log10(1 + (item.qty365 || 0)) * 0.1, 0.4);
}

// Tonnage per piece the way SAP has it for an item:
//  1. UoM group: "NOS=0.129" with base MT (1 NOS = 0.129 MT) or base KG (1 NOS = 129 KG → 0.129 MT)
//  2. Sales weight per sales unit (SWeight1 in its weight unit) when the item is sold in pieces
// Returns { mt, how } or null.
const MT_RE = /^(mt|mts|ton|tons|tonne|tonnes|tonnage|t)$/i, KG_RE = /^kgs?$/i, PC_RE = /^(nos?|pcs?|pieces?|no\.?|numbers?|each|ea|sheets?|plates?|lengths?|bars?)$/i;
export function sapWeight(r) {
  const base = String(r.uombase || '').trim();
  for (const part of String(r.uomconv || '').split(';')) {
    const [u, v] = part.split('=').map(x => String(x || '').trim()); const n = Number(v);
    if (!u || !(n > 0) || !PC_RE.test(u)) continue;
    if (MT_RE.test(base)) return { mt: n, how: `SAP UoM group: 1 ${u} = ${n} ${base}` };
    if (KG_RE.test(base)) return { mt: n / 1000, how: `SAP UoM group: 1 ${u} = ${n} ${base}` };
  }
  const sw = Number(r.sw), mg = Number(r.swmg) || 0;
  if (sw > 0 && PC_RE.test(String(r.uom || '').trim()) && mg > 0) return { mt: sw * mg / 1e9, how: `SAP sales weight: ${sw} ${r.swunit || ''} per ${r.uom}`.replace(/\s+/g, ' ') };
  return null;
}

export const priceOf = it => it ? (it.last_price || it.avg_price90 || it.list_price || null) : null;
const pub = (it, sc) => ({ item_code: it.item_code, name: it.name, uom: it.uom, hsn: it.hsn, group: it.group_name, stock: it.on_hand,
  free: it.on_hand != null && it.committed != null ? it.on_hand - it.committed : null, price: priceOf(it), last_price: it.last_price,
  last_sale: it.last_sale, avg_price90: it.avg_price90, list_price: it.list_price, wt: it.wt || null, ...(sc != null ? { score: Math.round(sc * 10) / 10 } : {}) });

export async function matchItems(text, n = 3) {
  const items = await loadItems(), q = tokens(text);
  if (!q.size || !items.length) return [];
  return items.map(it => [it, score(q, it)]).filter(x => x[1] > 1.5).sort((a, b) => b[1] - a[1]).slice(0, n).map(([it, sc]) => pub(it, sc));
}

// Typeahead: items containing every word typed come first (most sold first); then the closest matches by
// size, grade and product (so "ISMB 200" also finds "MS BEAM 200X100MM" / "RS JOIST 200X100")
export async function searchItems(qs, n = 20) {
  const items = await loadItems();
  const words = String(qs || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hit = items.filter(it => { const h = `${it.item_code} ${it.name} ${it.frgn_name || ''}`.toLowerCase(); return words.every(w => h.includes(w)); })
    .sort((a, b) => (b.qty365 || 0) - (a.qty365 || 0)).slice(0, n);
  if (hit.length < n) {
    const q = tokens(qs), have = new Set(hit.map(it => it.item_code));
    if (q.size) items.filter(it => !have.has(it.item_code)).map(it => [it, score(q, it)]).filter(x => x[1] > 1.2)
      .sort((a, b) => b[1] - a[1]).slice(0, n - hit.length).forEach(([it]) => hit.push(it));
  }
  return hit.map(it => pub(it));
}

export async function itemByCode(code) {
  const items = await loadItems();
  const it = items.find(x => x.item_code === code);
  return it ? pub(it) : null;
}
