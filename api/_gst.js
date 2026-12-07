// GSTIN -> company name and address.
// 1. Offline: state (first 2 digits) and PAN (characters 3-12) come from the GSTIN itself.
// 2. SAP: a customer already in SAP with this GSTIN (name, address from the SAP push).
// 3. GST portal: legal / trade name, status and registered address via the Apify actor hulkscrape/gstin-scraper
//    (APIFY_TOKEN in Vercel; actor can be changed with APIFY_GST_ACTOR). Results cached 90 days in crm_gst_cache.
import { gstinProblem, STATE_CODES, clean } from './_lib.js';

const env = (k, d = '') => String(process.env[k] ?? d).trim();
// Apify tools tried in order (each only if the one before returned nothing). APIFY_GST_ACTORS in Vercel can change the list (comma separated).
const ACTORS = () => env('APIFY_GST_ACTORS', env('APIFY_GST_ACTOR', 'thirdwatch~gst-verification-scraper,mikolabs~gstin,hulkscrape~gstin-scraper'))
  .split(',').map(x => x.trim().replace('/', '~')).filter(Boolean);
const actorInput = (a, g) => /thirdwatch/.test(a) ? { queries: [g], maxResults: 1, concurrency: 1 }
  : /mikolabs/.test(a) ? { GSTIN: g, captchaRetryAttempts: 5, maxRetryAttempts: 3 }
  : { gstins: [g], maxRequestsPerCrawl: 20, proxyConfiguration: { useApifyProxy: true } };
async function startActor(token, i, g) {
  const a = ACTORS()[i]; if (!a) return { error: 'no more' };
  const r = await fetch(`https://api.apify.com/v2/acts/${a}/runs?token=${encodeURIComponent(token)}&timeout=240`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(actorInput(a, g)), signal: AbortSignal.timeout(20000) });
  const d = await r.json().catch(() => null);
  if (!r.ok) return { error: apifyErr(r.status, d) + ' [' + a.split('~')[0] + ']' };
  return d?.data?.id ? { run: i + ':' + d.data.id } : { error: 'Apify did not start the lookup' };
}
const apifyErr = (st, d) => `GST portal lookup failed (Apify ${st}${st === 401 ? ' — APIFY_TOKEN wrong' : st === 402 || st === 403 ? ' — Apify free credit used up or actor not allowed' : ''}${d?.error?.message ? ': ' + clean(d.error.message, 120) : ''})`;
const title = s => String(s || '').toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\b(Pvt|Ltd|Llp|Opc)\b/g, m => m.toUpperCase() === 'LLP' || m.toUpperCase() === 'OPC' ? m.toUpperCase() : m);

const addrOf = r => { const v = r && (r.address ?? r.principal_address ?? r.principalAddress ?? r.principal_place_address ?? r.registered_address ?? r.pradr?.adr ?? '');
  return v && typeof v === 'object' ? Object.values(v).filter(x => typeof x === 'string' && x.trim()).join(', ') : String(v || ''); };
function splitAddr(full, g) {   // "..., Chennai, Tamil Nadu, 600103" -> address / city / state / pincode
  const fa = String(full || ''), pin = fa.match(/\b([1-9]\d{5})\b/)?.[1] || '';
  const parts = fa.replace(/\b[1-9]\d{5}\b/, '').split(',').map(x => x.trim()).filter(Boolean);
  const stateName = STATE_CODES[String(g || '').slice(0, 2)] || '';
  const si = parts.findIndex(p => p.toLowerCase() === stateName.toLowerCase());
  const end = si > 0 ? si : parts.length;
  const city = end > 1 ? parts[end - 1] : '';
  return { address: clean(parts.slice(0, Math.max(1, end - 1)).join(', '), 300), city: clean(title(city), 80), district: clean(title(city), 80), state: stateName, pincode: pin, full_address: clean(fa, 400) };
}

function fromPortal(r, g = '') {
  if (!r) return null;
  if (r.rawData && (r.rawData.lgnm || r.rawData.tradeNam)) return fromPortal(r.rawData, g);   // mikolabs/gstin: raw portal answer inside
  if (r.status === 'captcha_required' || r.status === 'error') return { message: clean(r.message || r.error, 150) };
  if (r.business_name || (r.verification_status && !r.legal_name_of_business)) {   // thirdwatch/gst-verification-scraper
    if (!r.business_name && !r.trade_name) return { message: clean(r.verification_status || 'not found', 120) };
    return { legal_name: clean(r.business_name, 200), trade_name: clean(r.trade_name, 200), status: clean(r.status, 40), constitution: clean(r.constitution, 80),
      taxpayer_type: clean(r.taxpayer_type, 40), registered: clean(r.registration_date, 20), ...splitAddr(addrOf(r), g || r.gstin), valid: true };
  }
  if (r.taxpayerDetails && !r.lgnm) {   // mikolabs/gstin without rawData
    const t = r.taxpayerDetails, ad = typeof r.address === 'string' ? r.address : (r.address?.full || r.address?.fullAddress || Object.values(r.address || {}).filter(v => typeof v === 'string').join(', '));
    return { legal_name: clean(t.legalName || t.lgnm || t.legal_name, 200), trade_name: clean(t.tradeName || t.tradeNam || t.trade_name, 200), status: clean(t.status || t.sts, 40),
      constitution: clean(t.constitution || t.ctb, 80), ...splitAddr(ad, g || r.gstin), valid: true };
  }
  if (r.lgnm || r.tradeNam || r.pradr) {   // raw GST portal shape
    const a = r.pradr?.addr || {};
    return { legal_name: clean(r.lgnm, 200), trade_name: clean(r.tradeNam, 200), status: clean(r.sts, 40), constitution: clean(r.ctb, 80), taxpayer_type: clean(r.dty, 40),
      registered: clean(r.rgdt, 20), address: clean([a.flno, a.bno, a.bnm, a.st, a.loc].filter(Boolean).join(', '), 300), full_address: clean(r.pradr?.adr, 400),
      city: clean(a.city || a.dst || a.loc, 80), district: clean(a.dst, 80), state: clean(a.stcd, 60), pincode: String(a.pncd || '').match(/\d{6}/)?.[0] || '', valid: true };
  }
  if (!r.legal_name_of_business && (r.legalName || r.legal_name || r.tradeName || r.trade_name)) {   // camelCase / snake variants
    const full = clean(r.address || r.principalAddress || r.principal_place_address || '', 400);
    return { legal_name: clean(r.legalName || r.legal_name, 200), trade_name: clean(r.tradeName || r.trade_name, 200), status: clean(r.status || r.gstinStatus, 40),
      constitution: clean(r.constitution || r.constitutionOfBusiness, 80), address: full.replace(/,?\s*\d{6}\s*$/, ''), full_address: full,
      city: clean(r.city || r.district, 80), district: clean(r.district, 80), state: clean(r.state, 60), pincode: String(r.pincode || (full.match(/\b(\d{6})\b/) || [])[1] || ''), valid: true };
  }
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

export async function gstLookup(sql, raw, { online = true, refresh = false } = {}) {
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
  out.own = await ownRecords(sql, g).catch(() => null);   // free: what we already have for this GSTIN (certificate, ledger form, lead, enquiry, quote)
  const [hit] = await sql`SELECT data, fetched_at FROM crm_gst_cache WHERE gstin = ${g} AND fetched_at > now() - interval '90 days'`;
  const noAddr = hit && !hit.data?.address && !hit.data?.pincode;   // name only (e.g. from the Razorpay index): the address still has to be fetched
  if (hit && !refresh) { out.gst = hit.data; out.cached = hit.fetched_at; if (noAddr) out.need_address = true; return out; }
  if (hit && noAddr) await sql`UPDATE crm_gst_cache SET data = data || '{"partial": true}'::jsonb WHERE gstin = ${g}`;   // keep the name; later tools add the address
  if (!online) return out;
  const token = env('APIFY_TOKEN');
  if (!token) { out.note = 'GST portal lookup not set up (add APIFY_TOKEN in Vercel)'; return out; }
  // start the first Apify tool and return at once; the app checks back with gstPoll() every few seconds
  try {
    let st = null;
    for (let k = noAddr && ACTORS().length > 1 ? 1 : 0; k < ACTORS().length; k++) { st = await startActor(token, k, g); if (st.run) break; }   // name already known → skip the name-only source   // a tool that will not start → next one
    if (st?.run) out.pending = st.run; else out.note = st?.error || 'Apify did not start the lookup — try again';
  } catch (e) { out.note = 'GST portal lookup failed: ' + (e.name === 'TimeoutError' ? 'Apify did not answer, try again' : e.message); }
  return out;
}
export const gstTitle = title;


// Details we already hold for a GSTIN, best source first: a GST certificate already read, a ledger (KYC) form, then a lead / enquiry / quotation.
async function ownRecords(sql, g) {
  const pick = (from, o) => (o.name ? { from, name: clean(o.name, 200), address: clean(o.address || '', 300), city: clean(o.city || '', 80), state: clean(o.state || '', 60),
    pincode: String(o.pincode || '').match(/[1-9]\d{5}/)?.[0] || '', contact: clean(o.contact || '', 120), phone: clean(o.phone || '', 20), email: clean(o.email || '', 160) } : null);
  const [c] = await sql`SELECT ocr FROM crm_files WHERE upper(ocr->>'gstin') = ${g} ORDER BY id DESC LIMIT 1`;
  const cert = c ? pick('the GST certificate', { name: c.ocr.legal_name || c.ocr.trade_name, address: c.ocr.address, city: c.ocr.city || c.ocr.district, state: c.ocr.state, pincode: c.ocr.pincode }) : null;
  const [k] = await sql`SELECT ref, company, data FROM crm_kyc WHERE upper(gstin) = ${g} ORDER BY (status = 'in_sap') DESC, id DESC LIMIT 1`;
  const kyc = k ? pick('ledger form ' + (k.ref || ''), { name: k.company || k.data?.company, address: k.data?.bill_address, city: k.data?.bill_district, state: k.data?.bill_state,
    pincode: k.data?.bill_pincode, contact: k.data?.contact_person, phone: k.data?.phone, email: k.data?.email }) : null;
  const [o] = await sql`SELECT * FROM (
      SELECT 'lead' AS kind, id::text AS ref, company, contact, phone, email, address, city, state, pincode, updated_at AS at FROM crm_leads WHERE upper(gstin) = ${g}
      UNION ALL SELECT 'enquiry', ref, company, contact, phone, email, address, city, state, pincode, updated_at FROM crm_enquiries WHERE upper(gstin) = ${g}
      UNION ALL SELECT 'quotation', ref, company, contact, phone, email, address, city, state, pincode, updated_at FROM crm_quotes WHERE upper(gstin) = ${g}
    ) x ORDER BY (address IS NOT NULL AND address <> '') DESC, at DESC NULLS LAST LIMIT 1`;
  const rec = o ? pick(`${o.kind} ${o.kind === 'lead' ? '#' + o.ref : o.ref || ''}`.trim(), o) : null;
  // the certificate gives the official name/address; fill contact details from the form or earlier record
  const best = cert || kyc || rec; if (!best) return null;
  for (const k2 of ['address', 'city', 'state', 'pincode', 'contact', 'phone', 'email']) if (!best[k2]) best[k2] = (kyc && kyc[k2]) || (rec && rec[k2]) || '';
  return best;
}


// Check a running Apify lookup. Returns {done:false} while it runs, then the details (cached for everyone) or a clear reason.
export async function gstPoll(sql, raw, runRef) {
  const g = String(raw || '').toUpperCase().replace(/\s+/g, '');
  const token = env('APIFY_TOKEN');
  const m = String(runRef || '').match(/^(\d+):(.+)$/), idx = m ? Number(m[1]) : 0, runId = m ? m[2] : String(runRef || '');
  if (!token || !runId) return { ok: false, error: 'Nothing to check' };
  const q = `token=${encodeURIComponent(token)}`, who = (ACTORS()[idx] || '').split('~')[0];
  const r = await fetch(`https://api.apify.com/v2/actor-runs/${encodeURIComponent(runId)}?${q}`, { signal: AbortSignal.timeout(15000) });
  const d = await r.json().catch(() => null);
  if (!r.ok) return { ok: false, error: apifyErr(r.status, d) };
  const st = d?.data?.status;
  if (['READY', 'RUNNING'].includes(st)) return { ok: true, done: false, run: runRef, step: idx + 1, of: ACTORS().length };
  let gst = null, why = '';
  if (st === 'SUCCEEDED') {
    const it = await fetch(`https://api.apify.com/v2/datasets/${d.data.defaultDatasetId}/items?${q}&clean=1`, { signal: AbortSignal.timeout(15000) });
    const items = await it.json().catch(() => []);
    const list = Array.isArray(items) ? items : [];
    const rec = list.find(x => String(x.GSTIN || x.gstin || x.query || '').toUpperCase() === g) || list[0] || null;
    gst = fromPortal(rec, g);
    if (!gst || (!gst.legal_name && !gst.trade_name)) { why = gst?.message || (rec ? 'no details' : 'no result'); gst = null; }
  } else why = String(st || 'failed').toLowerCase();
  const [prev] = await sql`SELECT data FROM crm_gst_cache WHERE gstin = ${g}`;
  const part = prev?.data?.partial ? prev.data : null;   // name found earlier, address still missing
  if (gst && part) for (const k of Object.keys(part)) if (!gst[k] && part[k] && k !== 'partial') gst[k] = part[k];
  if (gst && !gst.address && !gst.pincode && idx + 1 < ACTORS().length) {   // name but no address: keep it, ask the next tool for the address
    await sql`INSERT INTO crm_gst_cache (gstin, data) VALUES (${g}, ${JSON.stringify({ ...gst, partial: true })}::jsonb) ON CONFLICT (gstin) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
    const nx = await startActor(token, idx + 1, g).catch(e => ({ error: e.message }));
    if (nx.run) return { ok: true, done: false, run: nx.run, step: idx + 2, of: ACTORS().length, partial: gst };
  }
  if (!gst && part) gst = { ...part };   // later tools found nothing more: use what we have
  if (gst) delete gst.partial;
  if (!gst) {
    if (idx + 1 < ACTORS().length) {   // try the next Apify tool
      const nx = await startActor(token, idx + 1, g).catch(e => ({ error: e.message }));
      if (nx.run) return { ok: true, done: false, run: nx.run, step: idx + 2, of: ACTORS().length, tried: `${who}: ${why}` };
    }
    return { ok: true, done: true, note: `None of the Apify GST tools returned details (last: ${who} — ${why}). Try again later.` };
  }
  gst.source = 'GST data via Apify (' + who + ')';
  await sql`INSERT INTO crm_gst_cache (gstin, data) VALUES (${g}, ${JSON.stringify(gst)}::jsonb) ON CONFLICT (gstin) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
  return { ok: true, done: true, gst };
}

// Staff searched the GSTIN on the GST portal themselves and pasted the result page (Ctrl+A, Ctrl+C → paste).
// Read the details from the pasted text: labels first (free), Claude only if the labels are not found.
export async function gstFromPaste(sql, raw, text) {
  const g = String(raw || '').toUpperCase().replace(/\s+/g, '');
  const bad = gstinProblem(g); if (bad) return { ok: false, error: bad };
  const t = String(text || '').replace(/\r/g, '').slice(0, 20000);
  if (t.trim().length < 40) return { ok: false, error: 'Paste the whole GST portal result page (Ctrl+A, Ctrl+C on that page)' };
  const found = (t.toUpperCase().match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g) || []);
  if (found.length && !found.includes(g)) return { ok: false, error: `The pasted page is for ${found[0]}, not ${g}` };
  // label → value (value is on the same line after ":" or on the next non-empty line)
  const lines = t.split('\n').map(s => s.trim()).filter(Boolean);
  const val = re => { for (let i = 0; i < lines.length; i++) { if (re.test(lines[i])) { const after = lines[i].replace(re, '').replace(/^[\s:.-]+/, '').trim(); return after || lines[i + 1] || ''; } } return ''; };
  let gst = {
    legal_name: clean(val(/^legal name of business/i), 200), trade_name: clean(val(/^trade name/i), 200),
    status: clean(val(/^gstin\s*\/\s*uin status|^gstin status/i), 40), constitution: clean(val(/^constitution of business/i), 80),
    taxpayer_type: clean(val(/^taxpayer type/i), 40), registered: clean(val(/^effective date of registration|^date of registration/i), 20),
    full_address: clean(val(/^principal place of business/i), 400)
  };
  if (!gst.legal_name && !gst.trade_name) {   // unusual layout: let Claude read it
    const key = String(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY || '').trim();
    if (!key) return { ok: false, error: 'Could not find "Legal Name of Business" in the pasted text' };
    const { claudeMessages } = await import('./_ai.js');
    const TOOL = { name: 'gst_details', description: 'Details of one GST taxpayer from a GST portal search result page', input_schema: { type: 'object', properties: {
      legal_name: { type: 'string' }, trade_name: { type: 'string' }, status: { type: 'string' }, constitution: { type: 'string' }, taxpayer_type: { type: 'string' },
      registered: { type: 'string' }, full_address: { type: 'string', description: 'principal place of business, as written' } }, required: ['legal_name'] } };
    const { r, d } = await claudeMessages(key, { model: String(process.env.GST_PASTE_MODEL || 'claude-haiku-5-5'), max_tokens: 600, tools: [TOOL], tool_choice: { type: 'tool', name: TOOL.name },
      messages: [{ role: 'user', content: `GSTIN ${g}. Text copied from the GST portal search result page:\n\n${t.slice(0, 12000)}` }] }, 40000);
    const x = r.ok ? (d.content || []).find(c => c.type === 'tool_use')?.input : null;
    if (!x || !x.legal_name) return { ok: false, error: 'Could not read the company details from the pasted text' };
    gst = { legal_name: clean(x.legal_name, 200), trade_name: clean(x.trade_name, 200), status: clean(x.status, 40), constitution: clean(x.constitution, 80),
      taxpayer_type: clean(x.taxpayer_type, 40), registered: clean(x.registered, 20), full_address: clean(x.full_address, 400) };
  }
  // split the address: "..., Chennai, Tamil Nadu, 600103"
  const fa = gst.full_address || '';
  const pin = fa.match(/\b([1-9]\d{5})\b/)?.[1] || '';
  const parts = fa.replace(/\b[1-9]\d{5}\b/, '').split(',').map(s => s.trim()).filter(Boolean);
  const stateName = STATE_CODES[g.slice(0, 2)] || '';
  const si = parts.findIndex(p => p.toLowerCase() === stateName.toLowerCase());
  const city = si > 0 ? parts[si - 1] : parts.length > 1 ? parts[parts.length - (si === -1 ? 1 : 2)] : '';
  Object.assign(gst, { address: clean(parts.slice(0, si > 0 ? si - 1 : Math.max(1, parts.length - 1)).join(', '), 300), city: clean(title(city), 80), district: clean(title(city), 80),
    state: stateName, pincode: pin, source: 'GST portal (pasted)', valid: true });
  await sql`INSERT INTO crm_gst_cache (gstin, data) VALUES (${g}, ${JSON.stringify(gst)}::jsonb) ON CONFLICT (gstin) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
  return { ok: true, gstin: g, gst };
}
