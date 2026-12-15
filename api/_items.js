// SAP item master lookups for quotations: search as you type, and best matches for a free-text line
// ("10mm HR plate E350 2500x6300", "ISMB 200", "TMT 12 Fe550D") from enquiries and from documents read by OCR.
import { getSql } from './_lib.js';

let _cache = null, _at = 0;
export async function loadItems(force = false) {
  if (!force && _cache && Date.now() - _at < 10 * 60e3) return _cache;
  const rows = await getSql()`SELECT item_code, name, frgn_name, group_name, uom, hsn, on_hand::float AS on_hand, committed::float AS committed,
      list_price::float AS list_price, last_price::float AS last_price, last_sale, avg_price90::float AS avg_price90, qty365::float AS qty365,
      data->>'SWeight1' AS sw, data->>'SWght1MG' AS swmg, data->>'SWght1UnitName' AS swunit, data->>'UomConv' AS uomconv, data->>'UomBase' AS uombase,
      data->>'U_Thick' AS u_thick, data->>'U_Width' AS u_width, data->>'U_Length1' AS u_length, data->>'U_Grade' AS u_grade, data->>'U_FormType' AS u_form
    FROM crm_items WHERE in_sap AND active`;
  for (const r of rows) { r._t = tokens(`${r.name} ${r.frgn_name || ''} ${r.item_code}`); r._p = itemAttrs(r); r.wt = sapWeight(r);
    for (const k of ['sw', 'swmg', 'swunit', 'uomconv', 'uombase', 'u_thick', 'u_width', 'u_length', 'u_grade']) delete r[k]; }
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

// ---------- structured reading: product type, sizes and grade ----------
// The same reader is used on the customer's words and on SAP item names (HR PLATE 05X1250X2500XE250, SAIL MS ANGLES 75X75X6MM,
// VIZAG TMT REBARS FE550D 16MM, SAIL NPB 200x100X6.2MM(25kgs)-E350); for SAP items the thickness / width / length / grade fields win.
const FAM = [   // [family, group, words]
  ['chequer', 'flat', /\b(chequer\w*|checker\w*|chq)\b/],
  ['pm plate', 'flat', /\bpm\s*plate|\bplate\s*mill\b/],
  ['blank', 'flat', /\b(blanks?|flats?)\b/],
  ['sheet', 'flat', /\b(sheets?|shts?|sht)\b/],
  ['coil', 'flat', /\b(coils?)\b(?!.*\b(plate|sheet|ctl)\b)/],
  ['plate', 'flat', /\b(plates?|plt|pl)\b/],
  ['tmt', 'bar', /\b(tmt|rebars?|saria|sariya|fe\s?\d{3}d?)\b/],
  ['bright bar', 'bar', /\bbright\s*bars?\b/],
  ['round', 'bar', /\b(rounds?|round\s*bars?|rods?)\b/],
  ['angle', 'angle', /\b(angles?|isa|ang|l\s*angle)\b/],
  ['channel', 'channel', /\b(channels?|ismc|mc|chnl|isjc|islc)\b/],
  ['beam', 'beam', /\b(beams?|ismb|npb|wpb|joists?|rsj|rs\s*joists?|ub|uc|isjb|islb|hea|heb|ipe)\b/],
  ['pipe', 'pipe', /\b(pipes?|tubes?|hollow|shs|rhs|chs)\b/],
  ['wire', 'wire', /\bwire\b/]];
function fam(t) { for (const [f, g, re] of FAM) if (re.test(t)) return { f, g }; return null; }
const num0 = v => { const n = Number(v); return n > 0 ? n : null; };
export function readAttrs(text) {
  let t = ' ' + String(text || '').toLowerCase().replace(/\([^)]*kgs?[^)]*\)/g, ' ') + ' ';          // drop "(25kgs)" weights
  t = t.replace(/(\d)\s*(mm|mtrs?|m)\b/g, '$1 ').replace(/(\d)\s*mm(?=x)/g, '$1 ')                      // 20mmx1250 → 20 x1250
       .replace(/(\d)\s*[x×*]\s*(?=[\d.]|e\s?\d|fe|ctl)/g, '$1 x ')                                     // 05x1250x2500xe250
       .replace(/([a-z])x(?=e\d{3}|fe\d{3})/g, '$1 ')                                                 // ctlxe250 → ctl e250
       .replace(/\b(e|fe)\s+(\d{3})/g, '$1$2');
  const f = fam(t), out = { f: f?.f || null, g: f?.g || null, grade: null, nums: [] };
  const gm = t.match(/(?:^|[^a-z])(fe\s?\d{3}d?|e\s?\d{3})(?![\d])/); if (gm) out.grade = gm[1].replace(/\s/g, '');
  for (const m of t.matchAll(/(?<![a-z\d.])(\d+(?:\.\d+)?)(?![\d.]*\s*(?:kg|mt\b|ton|nos|pcs|%))/g)) {
    const n = parseFloat(m[1]);
    if (/(?:^|[^a-z])(e|fe|is)\s?$/.test(t.slice(Math.max(0, m.index - 4), m.index))) continue;   // grade / standard numbers (e250, fe550, is 2062)
    if (n === 2062 || n === 1786 || n === 250 && out.grade === 'e250' && /mpa/.test(t)) continue;
    out.nums.push(n);
  }
  if (/mpa/.test(t) && !out.grade) { const mp = t.match(/(\d{3})\s*mpa/); if (mp) out.grade = 'e' + mp[1]; }
  const N = out.nums;
  if (out.g === 'flat') { out.thick = N.find(n => n > 0 && n <= 150) ?? null; const rest = N.slice(N.indexOf(out.thick) + 1); out.width = rest.find(n => n >= 100) ?? null; out.length = rest.slice(rest.indexOf(out.width) + 1).find(n => n >= 500) ?? null; }
  else if (out.g === 'angle') { const big = N.filter(n => n >= 20); out.a = big[0] ?? null; out.b = big[1] ?? big[0] ?? null; out.thick = N.find(n => n < 20) ?? null; }
  else if (out.g === 'channel' || out.g === 'beam') { out.depth = N.find(n => n >= 50) ?? null; out.flange = N.filter(n => n >= 30)[1] ?? null; }
  else if (out.g === 'bar') { out.dia = N.find(n => n >= 5 && n <= 60) ?? null; }
  return out;
}
function itemAttrs(r) {
  const a = readAttrs(`${r.name} ${r.frgn_name || ''}`);
  const th = num0(r.u_thick), wd = num0(r.u_width), ln = num0(r.u_length);
  if (a.g === 'flat') { if (th) a.thick = th; if (wd) a.width = wd; if (ln) a.length = ln; if (/ctl/i.test(r.name)) a.length = null; }
  if (a.g === 'angle' && th) a.thick = th;
  if (a.g === 'bar' && th) a.dia = th;
  const gr = String(r.u_grade || '').toLowerCase().match(/fe\s?\d{3}d?|e\s?\d{3}/); if (gr) a.grade = gr[0].replace(/\s/g, '');
  return a;
}
const eq = (x, y, tol = 0.05) => x != null && y != null && Math.abs(x - y) <= tol;
const gbase = g => String(g || '').replace(/[a-z]$/, '').replace(/^fe(\d{3})$/, 'fe$1');
// structured score: product type and the main size must agree; width / length / grade refine
function attrScore(q, it) {
  let s = 0, primary = false;
  if (q.f && it.f) { if (q.f === it.f) s += 4; else if (q.g === it.g) s += (q.g === 'flat' && ['plate', 'sheet', 'coil', 'pm plate'].includes(q.f) && ['plate', 'sheet', 'coil', 'pm plate'].includes(it.f)) ? 2 : 0.5; else s -= 12; }
  const G = q.g || it.g;
  if (G === 'flat') {
    if (q.thick != null && it.thick != null) { if (eq(q.thick, it.thick)) { s += 7; primary = true; } else s -= 7; }
    if (q.width != null && it.width != null) s += eq(q.width, it.width, 1) ? 2.5 : -3;
    if (q.length != null) s += it.length == null ? 0.6 : eq(q.length, it.length, 1) ? 1.5 : -0.5;   // CTL item can be cut to the length asked
  } else if (G === 'angle') {
    if (q.a != null && it.a != null) { if (eq(q.a, it.a, 0.5) && eq(q.b, it.b, 0.5)) { s += 6; primary = true; } else s -= 6; }
    if (q.thick != null && it.thick != null) s += eq(q.thick, it.thick, 0.3) ? 3 : -5;
  } else if (G === 'channel' || G === 'beam') {
    if (q.depth != null && it.depth != null) { if (eq(q.depth, it.depth, 1)) { s += 7; primary = true; } else s -= 7; }
    if (q.flange != null && it.flange != null) s += eq(q.flange, it.flange, 1) ? 1.5 : -0.5;
  } else if (G === 'bar') {
    if (q.dia != null && it.dia != null) { if (eq(q.dia, it.dia, 0.3)) { s += 7; primary = true; } else s -= 7; }
  }
  if (q.grade && it.grade) s += gbase(q.grade) === gbase(it.grade) ? 2 : -2;
  return { s, primary };
}

// ---------- learned wording → SAP item (from saved quotations) ----------
export const phraseKey = t => String(t || '').toLowerCase().replace(/\s*·.*$/, '').replace(/[^a-z0-9.]+/g, ' ').trim().slice(0, 200);
let _al = null, _alAt = 0;
async function aliases() {
  if (_al && Date.now() - _alAt < 120e3) return _al;
  try { const rows = await getSql()`SELECT phrase, item_code, n FROM crm_item_alias ORDER BY n DESC, last_at DESC`; _al = new Map(); for (const r of rows) if (!_al.has(r.phrase)) _al.set(r.phrase, r.item_code); }
  catch { _al = new Map(); }
  _alAt = Date.now(); return _al;
}
// a salesperson linked the customer's words to an SAP item and saved the quotation: remember it
export async function learnItems(sql, lines) {
  for (const l of lines || []) {
    const k = phraseKey(l.src); if (!k || k.length < 3 || !l.item_code) continue;
    await sql`INSERT INTO crm_item_alias (phrase, item_code) VALUES (${k}, ${l.item_code})
      ON CONFLICT (phrase, item_code) DO UPDATE SET n = crm_item_alias.n + 1, last_at = now()`.catch(() => null);
  }
  _al = null;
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
  last_sale: it.last_sale, avg_price90: it.avg_price90, list_price: it.list_price, wt: it.wt || null, form: it.u_form || null, ...(sc != null ? { score: Math.round(sc * 10) / 10 } : {}) });

// Best SAP items for the customer's words. score >= 8 means product type and main size agree (safe to fill in);
// a learned pairing (a salesperson chose this item for these exact words before) comes first with score 99.
// TMT (Dec 2026): BSC does not deal in SAIL TMT — TMT lines go to VIZAG (RINL / VSP) TMT, never SAIL TMT
const isTmt = it => it._p?.f === 'tmt';
const sailTmt = it => isTmt(it) && /\bsail\b/i.test(it.name || '');
const vizagTmt = it => isTmt(it) && /\b(vizag|rinl|vsp)\b/i.test(it.name || '');
export async function matchItems(text, n = 3) {
  const items = await loadItems(), q = tokens(text), qa = readAttrs(text);
  if ((!q.size && !qa.f) || !items.length) return [];
  const learned = (await aliases()).get(phraseKey(text));
  const scored = items.filter(it => !sailTmt(it)).map(it => { const a = attrScore(qa, it._p); return [it, a.s + score(q, it) * 0.35 + (a.primary ? 0 : -2) + (vizagTmt(it) ? 1.5 : 0) + (it.item_code === learned ? 100 : 0)]; })
    .filter(x => x[1] > 1.5).sort((a, b) => b[1] - a[1]).slice(0, n);
  return scored.map(([it, sc]) => ({ ...pub(it, Math.min(sc, 99)), ...(it.item_code === learned ? { learned: true } : {}) }));
}
export const SURE = 8;   // auto-fill a quotation line only at or above this score

// Typeahead: items containing every word typed come first (most sold first); then the closest matches by
// size, grade and product (so "ISMB 200" also finds "MS BEAM 200X100MM" / "RS JOIST 200X100")
export async function searchItems(qs, n = 20) {
  const items = await loadItems();
  const words = String(qs || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const pool = items.filter(it => !sailTmt(it));   // no SAIL TMT at all (BSC does not deal in it)
  const hit = pool.filter(it => { const h = `${it.item_code} ${it.name} ${it.frgn_name || ''}`.toLowerCase(); return words.every(w => h.includes(w)); })
    .sort((a, b) => (vizagTmt(b) - vizagTmt(a)) || (b.qty365 || 0) - (a.qty365 || 0)).slice(0, n);
  if (hit.length < n) {
    const q = tokens(qs), qa = readAttrs(qs), have = new Set(hit.map(it => it.item_code));
    if (q.size) pool.filter(it => !have.has(it.item_code)).map(it => [it, attrScore(qa, it._p).s + score(q, it) * 0.35]).filter(x => x[1] > 2)
      .sort((a, b) => b[1] - a[1]).slice(0, n - hit.length).forEach(([it]) => hit.push(it));
  }
  return hit.map(it => pub(it));
}

export async function itemsByCode(codes) { const items = await loadItems(), set = new Set(codes); return items.filter(x => set.has(x.item_code)).map(x => pub(x)); }
export async function itemByCode(code) {
  const items = await loadItems();
  const it = items.find(x => x.item_code === code);
  return it ? pub(it) : null;
}

// Stock-Check (Dec 2026): free text and / or product type + T x W x L → matching SAP items, items in stock first
export const STOCK_TYPES = FAM.map(([f]) => f);
export async function stockSearch({ q = '', type = '', t = '', w = '', l = '' } = {}, n = 40) {
  const items = await loadItems(), pool = items.filter(it => !sailTmt(it));
  const T = num0(t), W = num0(w), L = num0(l), ty = STOCK_TYPES.includes(type) ? type : '';
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const dimOk = p => {   // T = thickness / dia, W = width / leg / depth, L = length / 2nd leg / flange
    if (!p) return false;
    const th = p.g === 'bar' ? p.dia : p.thick, wd = p.g === 'angle' ? p.a : (p.g === 'channel' || p.g === 'beam') ? p.depth : p.width,
      ln = p.g === 'angle' ? p.b : (p.g === 'channel' || p.g === 'beam') ? p.flange : p.length;
    if (T != null && !eq(T, th, 0.06)) return false;
    if (W != null && !eq(W, wd, 1)) return false;
    if (L != null && ln != null && !eq(L, ln, 1)) return false;   // CTL / coil items with no fixed length can be cut to it
    return true;
  };
  let hits = pool.filter(it => (!ty || it._p?.f === ty || (ty === 'plate' && it._p?.f === 'pm plate')) && (T == null && W == null && L == null || dimOk(it._p)));
  if (words.length) {
    const strict = hits.filter(it => { const h = `${it.item_code} ${it.name} ${it.frgn_name || ''}`.toLowerCase(); return words.every(x => h.includes(x)); });
    if (strict.length) hits = strict;
    else { const qt = tokens(q), qa = readAttrs(q); hits = hits.map(it => [it, attrScore(qa, it._p).s + score(qt, it) * 0.35]).filter(x => x[1] > 2).sort((a, b) => b[1] - a[1]).map(x => x[0]); }
  } else if (!ty && T == null && W == null && L == null) return [];
  const free = it => (it.on_hand || 0) - (it.committed || 0);
  return hits.sort((a, b) => ((free(b) > 0) - (free(a) > 0)) || (vizagTmt(b) - vizagTmt(a)) || (b.qty365 || 0) - (a.qty365 || 0)).slice(0, n).map(it => pub(it));
}
