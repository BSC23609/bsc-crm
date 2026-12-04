// GSTIN -> company name and address.
// 1. Offline: state (first 2 digits) and PAN (characters 3-12) come from the GSTIN itself.
// 2. SAP: a customer already in SAP with this GSTIN (name, address from the SAP push).
// 3. GST portal: legal / trade name, status and registered address via the Apify actor hulkscrape/gstin-scraper
//    (APIFY_TOKEN in Vercel; actor can be changed with APIFY_GST_ACTOR). Results cached 90 days in crm_gst_cache.
import { gstinProblem, STATE_CODES, clean } from './_lib.js';

const env = (k, d = '') => String(process.env[k] ?? d).trim();
const title = s => String(s || '').toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\b(Pvt|Ltd|Llp|Opc)\b/g, m => m.toUpperCase() === 'LLP' || m.toUpperCase() === 'OPC' ? m.toUpperCase() : m);

function fromPortal(r) {
  if (!r) return null;
  const sp = r.principal_place_split_address || {};
  const full = clean(r.principal_place_address, 400);
  const pin = String(sp.pincode || (full.match(/\b(\d{6})\b/) || [])[1] || '');
  const street = [sp.building_number, sp.building_name, sp.floor_number, sp.street, sp.location].filter(Boolean).join(', ');
  return {
    legal_name: clean(r.legal_name_of_business, 200), trade_name: clean(r.trade_name_of_business, 200),
    status: clean(r.gst_in_status, 40), constitution: clean(r.constitution_of_business, 80), taxpayer_type: clean(r.taxpayer_type, 40),
    registered: clean(r.date_of_registration, 20), address: street || full.replace(/,?\s*\d{6}\s*$/, ''), full_address: full,
    city: clean(sp.city || sp.district || sp.location, 80), district: clean(sp.district, 80), state: clean(sp.state, 60), pincode: pin,
    valid: r.valid !== false, message: clean(r.message, 120)
  };
}

export async function gstLookup(sql, raw, { online = true } = {}) {
  const g = String(raw || '').toUpperCase().replace(/\s+/g, '');
  const bad = gstinProblem(g);
  if (bad) return { ok: false, error: bad };
  const out = { ok: true, gstin: g, state: STATE_CODES[g.slice(0, 2)] || '', pan: g.slice(2, 12), sap: null, gst: null };
  const [c] = await sql`SELECT card_code, name, city, state, data FROM crm_customers WHERE upper(gstin) = ${g} ORDER BY in_sap DESC LIMIT 1`;
  if (c) {
    const d = c.data || {};
    out.sap = { card_code: c.card_code, name: c.name, city: c.city || d.City || '', state: c.state || '',
      address: clean([d.Address, d.Block, d.Street].filter(Boolean).join(', '), 300), pincode: String(d.ZipCode || '') };
  }
  const [hit] = await sql`SELECT data, fetched_at FROM crm_gst_cache WHERE gstin = ${g} AND fetched_at > now() - interval '90 days'`;
  if (hit) { out.gst = hit.data; out.cached = hit.fetched_at; return out; }
  if (!online) return out;
  const token = env('APIFY_TOKEN');
  if (!token) { out.note = 'GST portal lookup not set up (add APIFY_TOKEN in Vercel)'; return out; }
  const actor = env('APIFY_GST_ACTOR', 'hulkscrape~gstin-scraper').replace('/', '~');
  try {
    const r = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=80`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gstins: [g], maxRequestsPerCrawl: 2, proxyConfiguration: { useApifyProxy: true } }), signal: AbortSignal.timeout(95000) });
    const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch { /* not json */ }
    if (!r.ok) { out.note = `GST portal lookup failed (Apify ${r.status}${r.status === 401 ? ' — APIFY_TOKEN wrong' : r.status === 402 ? ' — Apify credit used up' : ''})`; return out; }
    const rec = (Array.isArray(d) ? d : []).find(x => String(x.GSTIN || x.gstin || '').toUpperCase() === g) || (Array.isArray(d) ? d[0] : null);
    const gst = fromPortal(rec);
    if (!gst || (!gst.legal_name && !gst.trade_name)) { out.note = gst?.message || 'GST portal returned no details for this GSTIN'; return out; }
    out.gst = gst;
    await sql`INSERT INTO crm_gst_cache (gstin, data) VALUES (${g}, ${JSON.stringify(gst)}::jsonb) ON CONFLICT (gstin) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
  } catch (e) { out.note = 'GST portal lookup failed: ' + (e.name === 'TimeoutError' ? 'took too long, try again' : e.message); }
  return out;
}
export const gstTitle = title;
