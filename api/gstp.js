// GST portal lookup (free): the official "Search Taxpayer" on services.gst.gov.in needs a captcha, which the staff member types.
//   captcha → we fetch the portal's captcha image (and its cookie) and show it in the app
//   search  → we send GSTIN + typed captcha with that cookie; the portal answers with legal / trade name, status and registered address
// Runs in Mumbai (vercel.json functions.regions) because the GST portal answers Indian addresses. Results cached in crm_gst_cache.
import crypto from 'node:crypto';
import { route, send, readBody, getSql, needUser, gstinProblem, STATE_CODES, clean } from './_lib.js';

const why = e => [e.message, e.cause?.code, e.cause?.message].filter(Boolean).join(' · ');
const BASE = 'https://services.gst.gov.in/services';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const H = ck => ({ 'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'en-IN,en;q=0.9', Origin: 'https://services.gst.gov.in',
  Referer: 'https://services.gst.gov.in/services/searchtp', ...(ck ? { Cookie: ck } : {}) });
const cookiesOf = r => (r.headers.getSetCookie?.() || [r.headers.get('set-cookie') || '']).filter(Boolean).map(c => c.split(';')[0]).join('; ');
const tt = s => String(s || '').trim().toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\b(Pvt|Ltd|Llp|Opc)\b/gi, m => /llp|opc/i.test(m) ? m.toUpperCase() : m[0].toUpperCase() + m.slice(1).toLowerCase());

async function captcha(sql) {
  const r = await fetch(BASE + '/captcha?rnd=' + Math.random(), { headers: H(), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`GST portal did not answer (${r.status})`);
  const ck = cookiesOf(r), img = Buffer.from(await r.arrayBuffer()).toString('base64');
  const sid = crypto.randomBytes(12).toString('hex');
  await sql`DELETE FROM crm_gst_sess WHERE at < now() - interval '30 minutes'`;
  await sql`INSERT INTO crm_gst_sess (sid, cookie) VALUES (${sid}, ${ck})`;
  return { ok: true, sid, img: 'data:' + (r.headers.get('content-type') || 'image/png').split(';')[0] + ';base64,' + img };
}

function parse(d, g) {
  const a = d.pradr?.addr || {};
  const street = [a.flno, a.bno, a.bnm, a.st, a.loc].map(s => String(s || '').trim()).filter(Boolean).join(', ');
  return { legal_name: clean(d.lgnm, 200), trade_name: clean(d.tradeNam, 200), status: clean(d.sts, 40), constitution: clean(d.ctb, 80),
    taxpayer_type: clean(d.dty, 40), registered: clean(d.rgdt, 20), address: clean(street, 300), full_address: clean(d.pradr?.adr || '', 400),
    city: clean(tt(a.city || a.dst || a.loc), 80), district: clean(tt(a.dst), 80), state: clean(a.stcd || STATE_CODES[g.slice(0, 2)] || '', 60),
    pincode: String(a.pncd || '').match(/\d{6}/)?.[0] || '', source: 'GST portal', valid: true };
}

async function search(sql, b) {
  const g = String(b.gstin || '').toUpperCase().replace(/\s+/g, '');
  const bad = gstinProblem(g); if (bad) return { ok: false, error: bad };
  const cap = String(b.captcha || '').trim(); if (!cap) return { ok: false, error: 'Type the characters shown in the picture' };
  const [s] = await sql`DELETE FROM crm_gst_sess WHERE sid = ${String(b.sid || '')} RETURNING cookie`;
  if (!s) return { ok: false, error: 'The picture expired — a new one is shown', again: true };
  const r = await fetch(BASE + '/api/search/taxpayerDetails', { method: 'POST', headers: { ...H(s.cookie), 'Content-Type': 'application/json' },
    body: JSON.stringify({ gstin: g, captcha: cap }), signal: AbortSignal.timeout(20000) });
  const t = await r.text(); let d = null; try { d = JSON.parse(t); } catch { /* html */ }
  if (!d) return { ok: false, error: `GST portal gave an unexpected answer (${r.status}). Try again.`, again: true };
  if (d.errorCode || d.error) {
    const code = String(d.errorCode || d.error?.error_cd || '');
    if (/SWEB_9000|captcha/i.test(code + JSON.stringify(d))) return { ok: false, error: 'The characters did not match — try the new picture', again: true };
    if (/SWEB_9035|FO8000|not found|invalid gstin/i.test(code + JSON.stringify(d))) return { ok: false, error: 'The GST portal has no taxpayer with this GSTIN' };
    return { ok: false, error: 'GST portal: ' + clean(d.message || d.error?.message || code, 150), again: true };
  }
  if (!d.lgnm && !d.tradeNam) return { ok: false, error: 'The GST portal returned no details for this GSTIN', again: true };
  const gst = parse(d, g);
  await sql`INSERT INTO crm_gst_cache (gstin, data) VALUES (${g}, ${JSON.stringify(gst)}::jsonb) ON CONFLICT (gstin) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
  return { ok: true, gstin: g, gst };
}

export default route(async (req, res) => {
  if (req.method === 'GET') {   // health check: can this server reach the GST portal? (status only, no data)
    try { const r = await fetch(BASE + '/captcha', { headers: H(), signal: AbortSignal.timeout(12000) }); return send(res, 200, { reach: r.status, region: process.env.VERCEL_REGION || '' }); }
    catch (e) { return send(res, 200, { reach: 0, error: why(e), region: process.env.VERCEL_REGION || '' }); }
  }
  await needUser(req);
  const b = await readBody(req), sql = getSql();
  try {
    if (b.action === 'captcha') return send(res, 200, await captcha(sql));
    if (b.action === 'search') return send(res, 200, await search(sql, b));
  } catch (e) {
    return send(res, 200, { ok: false, error: e.name === 'TimeoutError' ? 'The GST portal is not answering — try again in a minute' : 'GST portal: ' + why(e), again: true });
  }
  return send(res, 400, { error: 'Unknown action' });
});
