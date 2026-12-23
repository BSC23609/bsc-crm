// The same SAP stock files the MIS portal shows (pushed by refresh_stock.ps1 on the SAP box to BSC23609/bsc-stock-data):
// mis_stock.csv (item × warehouse on hand / booked / incoming), coils.csv (one row per physical coil), plates.csv (sheet & plate stock), mis_meta.json.
const BASE = () => process.env.DATA_BASE || 'https://raw.githubusercontent.com/BSC23609/bsc-stock-data/main';
const SHOWN = ['11', '38', '22', '07', '39', '50', '51', '52'];
const LOC = { '11': 'Chennai', '38': 'Chennai', '52': 'Chennai', '22': 'Salem', '07': 'Salem' };
let cache = null;
function parseCsv(text) {
  text = String(text || '').replace(/^\uFEFF/, '');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.some(x => x.trim()));
  return body.map(r => Object.fromEntries((head || []).map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}
const n = v => { const x = parseFloat(v); return Number.isFinite(x) ? Math.round(x * 1000) / 1000 : 0; };
const brandOf = name => { const s = String(name || '').toUpperCase(); for (const b of ['NMDC', 'JSW', 'SSP', 'AMNS', 'TATA', 'NSL', 'SAIL', 'VIZAG', 'RINL']) if (s.includes(b)) return b === 'VIZAG' ? 'RINL' : b; return 'OTHER'; };
export async function stockMis(force = false) {
  if (!force && cache && Date.now() - cache.t < 5 * 60e3) return cache.v;
  const get = f => fetch(`${BASE()}/${f}?t=${Date.now()}`, { signal: AbortSignal.timeout(20000) }).then(r => r.ok ? r.text() : '');
  const [s, c, p, m] = await Promise.all(['mis_stock.csv', 'coils.csv', 'plates.csv', 'mis_meta.json'].map(get));
  let meta = {}; try { meta = JSON.parse(m || '{}'); } catch { /* ignore */ }
  const stock = parseCsv(s).filter(r => SHOWN.includes(r.WhsCode)).map(r => ({ code: r.ItemCode, name: r.ItemName, group: r.ItemGroup, cat: r.Category, wh: r.WhsCode, loc: LOC[r.WhsCode] || '',
    brand: brandOf(r.ItemName), grade: (r.Grade || '').trim(), t: n(r.Thickness), w: n(r.Width), l: n(r.Length), onhand: n(r.OnHand), booked: n(r.Committed), incoming: n(r.OnOrder) }))
    .map(r => ({ ...r, incoming: r.incoming > Math.max(500, r.onhand * 5) ? 0 : r.incoming, avail: Math.round((r.onhand - r.booked) * 1000) / 1000 }))
    .filter(r => r.onhand || r.booked || r.incoming);
  const today = Date.now();
  const coils = parseCsv(c).map(r => ({ code: r.ItemCode, name: r.ItemName, brand: r.Brand || brandOf(r.ItemName), grade: (r.Grade || '').trim(), t: n(r.Thickness), w: n(r.Width),
    batch: r.BatchNum, coil: r.CoilNo, mt: n(r.Quantity), wh: r.WhsCode, loc: LOC[r.WhsCode] || '', bin: r.Bin, grpo: r.GRPONo, grpo_date: r.GRPODate || '',
    age: r.GRPODate ? Math.max(0, Math.round((today - new Date(r.GRPODate)) / 864e5)) : null }));
  const plates = parseCsv(p).map(r => ({ code: r.ItemCode, name: r.ItemName, brand: brandOf(r.ItemName), grade: (r.Grade || '').trim(), t: n(r.Thickness), w: n(r.Width), l: n(r.Length),
    mt: n(r.TotalQty), nos: Math.round(n(r.TotalNos)) }));
  const v = { stock, coils, plates, as_of: meta.generated || null };
  cache = { t: Date.now(), v };
  return v;
}
