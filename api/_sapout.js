// SAP Orders (Jan 2027): a converted quotation goes into SAP Business One by itself.
//
//   CRM (here)                                   SAP server (sap-sync/sap_orders.ps1, every 2 min)
//   quote marked ✓ Converted ──► crm_sap_out row  ──► pulls 'queued' rows (sap-push: section 'orders_out_pull')
//     (status queued / needs_fix / waiting_bp)       posts each through the SAP Service Layer (as a Draft, or as a Sales Order)
//   SAP Orders screen shows the result  ◄──────────── reports DocEntry / DocNum or SAP's error ('orders_out_result')
//
// The CRM on Vercel can't reach the SAP server (private network), so the SAP server fetches the work — the same direction as the
// 15-minute refresh. Nothing here writes to SAP directly.
import { clean } from './_lib.js';

let ready = null;
export const sapOutSchema = sql => (ready ||= (async () => {
  await sql`CREATE TABLE IF NOT EXISTS crm_sap_out (
    id SERIAL PRIMARY KEY, quote_id INT NOT NULL, quote_ref TEXT, card_code TEXT, company TEXT,
    mode TEXT NOT NULL DEFAULT 'draft',            -- draft = SAP Sales Order draft (the team checks and adds it) | order = Sales Order straight away
    status TEXT NOT NULL DEFAULT 'queued',         -- needs_fix | waiting_bp | queued | sending | posted | failed | cancelled
    problems JSONB NOT NULL DEFAULT '[]', payload JSONB, total NUMERIC, qty NUMERIC,
    doc_entry INT, doc_num TEXT, company_db TEXT, error TEXT, attempts INT NOT NULL DEFAULT 0,
    requested_by TEXT, auto BOOLEAN NOT NULL DEFAULT false, log JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ, posted_at TIMESTAMPTZ)`;
  await sql`CREATE INDEX IF NOT EXISTS crm_sap_out_q ON crm_sap_out(quote_id)`;
  await sql`CREATE INDEX IF NOT EXISTS crm_sap_out_st ON crm_sap_out(status)`;
  await sql`CREATE TABLE IF NOT EXISTS crm_sap_out_poll (id INT PRIMARY KEY DEFAULT 1, at TIMESTAMPTZ, company_db TEXT, ok BOOLEAN, message TEXT)`;
})().catch(e => { ready = null; throw e; }));

export const SAPOUT_DEFAULT = { auto: true, mode: 'draft' };
export const sapOutCfg = cfg => ({ ...SAPOUT_DEFAULT, ...(cfg?.sapOrders || {}) });

const num = v => Number(v) || 0;
const r3 = v => Math.round(v * 1000) / 1000, r2 = v => Math.round(v * 100) / 100;
export const QFORMS = ['Bend', 'Std/Full Length', 'Cut Length', 'Coil', 'Sheet/Plate', 'Cut to Length'];   // same list as SAP (and the quotation screen)
const sapForm = v => { const k = String(v || '').toLowerCase().replace(/[^a-z]/g, ''); return QFORMS.find(f => f.toLowerCase().replace(/[^a-z]/g, '') === k) || ''; };
const qtyText = v => { const s = String(v ?? '').replace(/\s/g, '').replace(',', '.'); const i = s.indexOf('.'); return i < 0 ? s : s.slice(0, i + 1) + s.slice(i + 1).replace(/[.,]/g, ''); };
// No Form on the line or in the SAP item master: take it from the item name where it is clear (coil, plate/sheet, section)
const formFromName = (name, ftext) => { const n = String(name || '').toUpperCase();
  if (/\bCOILS?\b/.test(n)) return 'Coil';
  if (/\b(PLATES?|SHEETS?|CHEQUERED|PLT)\b/.test(n)) return 'Sheet/Plate';
  if (/\b(ISMB|ISMC|ISA|ISLB|NPB|WPB|UB|UC|ANGLES?|CHANNELS?|BEAMS?|JOISTS?|FLATS?|ROUNDS?|SQUARES?|RSJ|HEA|HEB|PIPES?|TUBES?)\b/.test(n))
    return /^\s*x?\s*\d{3,5}\b/i.test(String(ftext || '')) ? 'Cut to Length' : 'Std/Full Length';
  return ''; };
const lev = (a, b) => { const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let p = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] === b[j - 1] ? 0 : 1)); p = t; } }
  return d[b.length]; };
const MOUS = ['JSW H.R.COIL', 'OTHERS', 'RINL ROUNDS', 'RINL STRL', 'RINL TMT', 'SAIL H.R.PLATE', 'SAIL HR COIL', 'SAIL P.M.PLATE', 'SAIL STRUCTURAL', 'SAIL TMT', 'TATA', 'TENDER', 'TMT-EQR', 'NMDC'];
const ist = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

// Quotation → what SAP needs. Filled the same way as the "⤓ SAP SO Excel" download (and BSC's own SOs): Tax Code CSGST18 in
// Tamil Nadu / IGST18 outside, warehouse 11, a Kg line goes in as tonnes at the per-MT rate, MOU / grade / thickness / width / length
// from the SAP item master, Form from SAP's own list. Line user fields are named by their SAP label; the SAP server looks up each
// label's field (CUFD) itself, so a renamed field in SAP doesn't need a CRM change.
export async function buildSapOrder(sql, q) {
  const problems = [];
  let card = q.card_code ? (await sql`SELECT card_code, name, slp_code, frozen, in_sap FROM crm_customers WHERE card_code = ${q.card_code}`)[0] : null;
  if ((!card || !card.in_sap) && q.gstin) {   // same GSTIN already in SAP (the BP was made after the quotation)
    [card] = await sql`SELECT card_code, name, slp_code, frozen, in_sap FROM crm_customers WHERE in_sap AND upper(gstin) = ${String(q.gstin).toUpperCase().trim()}
      ORDER BY frozen, last_invoice DESC NULLS LAST LIMIT 1`;
  }
  if ((!card || !card.in_sap) && q.company) {   // same company name as one SAP customer (ignoring case, spaces, dots, "Pvt Ltd" / "Private Limited")
    const key = String(q.company).toLowerCase().replace(/\b(private|pvt|limited|ltd|llp|m\/s|the)\b/g, '').replace(/[^a-z0-9]/g, '');
    if (key.length >= 4) {
      const hits = await sql`SELECT card_code, name, slp_code, frozen, in_sap FROM crm_customers WHERE in_sap AND NOT frozen
        AND regexp_replace(regexp_replace(lower(name), '\\m(private|pvt|limited|ltd|llp|m/s|the)\\M', '', 'g'), '[^a-z0-9]', '', 'g') = ${key} LIMIT 3`;
      if (hits.length === 1) card = hits[0];
      else if (!hits.length && key.length >= 10) {   // a typing slip in one of the two names (e.g. SAP's "METFRAA STEEL BUIDINGS"): at most 2 letters different, one customer only
        const near = await sql`SELECT card_code, name, slp_code, frozen, in_sap, regexp_replace(regexp_replace(lower(name), '\\m(private|pvt|limited|ltd|llp|m/s|the)\\M', '', 'g'), '[^a-z0-9]', '', 'g') AS k
          FROM crm_customers WHERE in_sap AND NOT frozen AND card_code NOT LIKE 'BSV%' AND lower(regexp_replace(name, '[^A-Za-z0-9]', '', 'g')) LIKE ${key.slice(0, 5) + '%'} LIMIT 200`;
        const ok = near.filter(r => Math.abs(r.k.length - key.length) <= 2 && lev(r.k, key) <= 2);
        if (ok.length === 1) card = ok[0];
      }
    }
  }
  let waitBp = false;
  if (!card || !card.in_sap) { waitBp = true; problems.push(`${q.company || 'The customer'} has no Business Partner in SAP yet${q.gstin ? ` (GSTIN ${q.gstin})` : ''} — it goes to SAP by itself once the BP is created (or edit the quotation and pick the customer from the SAP list)`); }
  else if (card.frozen) problems.push(`Customer ${card.card_code} is frozen / inactive in SAP`);

  const lines = (q.lines || []).filter(l => String(l.description || '').trim() || l.item_code);
  if (!lines.length) problems.push('The quotation has no item lines');
  const codes = [...new Set(lines.map(l => l.item_code).filter(Boolean))];
  const IT = {};
  if (codes.length) for (const r of await sql`SELECT item_code, name, in_sap, active, data->>'U_MOU' AS mou, data->>'U_Grade' AS grade, data->>'U_Thick' AS thick,
      data->>'U_Width' AS width, data->>'U_Length1' AS length, data->>'U_FormType' AS form_type FROM crm_items WHERE item_code = ANY(${codes}::text[])`) IT[r.item_code] = r;
  const tn = /tamil|^\s*tn\s*$/i.test(q.state || '') || /^33/.test(q.gstin || '') || (!q.state && !q.gstin);
  const gst = num(q.gst_pct ?? 18), taxCode = (tn ? 'CSGST' : 'IGST') + (Number.isInteger(gst) ? gst : String(gst));
  const n0 = v => (v == null || v === '' || !num(v) ? null : num(v));
  const out = [];
  lines.forEach((l, i) => {
    const n = i + 1, nm = String(l.description || l.item_code || '').slice(0, 60), it = IT[l.item_code] || null;
    if (!l.item_code) return problems.push(`Line ${n} (${nm}) is not linked to a SAP item — edit the quotation and pick the item from the SAP list`);
    if (!it || !it.in_sap) return problems.push(`Line ${n}: item ${l.item_code} is not in the SAP item master`);
    if (!it.active) problems.push(`Line ${n}: item ${l.item_code} is inactive / frozen in SAP`);
    const kg = /^kgs?$/i.test(l.uom || ''), k = kg ? 1000 : 1;
    const qty = r3(num(qtyText(l.qty)) / k);
    if (!(qty > 0)) problems.push(`Line ${n} (${nm}): quantity is missing`);
    const rate = num(l.rate), d = num(l.disc), net = d ? r2(rate * (1 - d / 100)) : rate;
    if (!(rate > 0)) problems.push(`Line ${n} (${nm}): rate is missing`);
    const form = QFORMS.includes(l.form) ? l.form : sapForm(it.form_type) || formFromName(`${it.name || ''} ${l.description || ''}`, l.ftext);
    if (!form) problems.push(`Line ${n} (${nm}): pick the Form (Std/Full Length, Cut to Length, Coil, Sheet/Plate…) — SAP needs it`);
    const cut = String(l.ftext || '').match(/^\s*x?\s*(\d{3,5})\b/i);
    const udf = { Form: form || null, Nos: l.nos !== '' && l.nos != null ? num(l.nos) : 0, RATE: rate * k, 'Loc.': 'Chennai',
      MOU: MOUS.includes(String(it.mou || '').trim()) ? String(it.mou).trim() : null, 'Item Grade': it.grade || null,
      Thickness: n0(it.thick), Width: n0(it.width), Length: cut ? Number(cut[1]) : n0(it.length) };
    out.push({ ItemCode: l.item_code, ItemDescription: String(l.description || it.name || '').slice(0, 200), Quantity: qty, UnitPrice: r2(net * k),
      TaxCode: taxCode, WarehouseCode: '11', FreeText: String(l.ftext || '').slice(0, 100) || null, udf });
  });
  const x = q.extra || {};
  const chg = (q.charges || []).filter(c => num(c.amount)).map(c => `${c.label || 'Charge'} ₹${num(c.amount)}`);
  const comments = [`CRM ${q.ref}`, x.remark, num(q.freight) ? `Freight ₹${num(q.freight)}${q.freight_note ? ' ' + q.freight_note : ''}` : '', chg.join(', '),
    q.delivery ? 'Delivery: ' + q.delivery : '', q.payment ? 'Payment: ' + q.payment : ''].filter(Boolean).join(' · ').slice(0, 250);
  const header = { CardCode: card?.card_code || null, DocDate: ist(), DocDueDate: ist(), TaxDate: ist(), NumAtCard: clean(x.po_no, 100) || null,
    Comments: comments, SalesPersonCode: card?.slp_code ?? null };
  return { header, lines: out, problems, waitBp: waitBp && problems.length === 1, cardCode: card?.card_code || null,
    total: num(q.total), qty: r3(out.reduce((a, l) => a + l.Quantity, 0)) };
}

const logItem = (who, what) => ({ at: new Date().toISOString(), who: who || 'system', what });

// Put a quotation in the SAP queue (or refresh its waiting row). Returns the row. A quotation already in SAP (posted, or already matched
// to a SAP SO the team made by hand) is not sent again.
export async function queueSapOrder(sql, cfg, quoteId, { who, auto = false, mode } = {}) {
  await sapOutSchema(sql);
  const [q] = await sql`SELECT * FROM crm_quotes WHERE id = ${quoteId}`;
  if (!q) throw new Error('Quotation not found');
  if (q.status !== 'accepted') throw new Error('Only a converted quotation goes to SAP — mark it ✓ Converted first');
  const [done] = await sql`SELECT id, status, doc_num, mode FROM crm_sap_out WHERE quote_id = ${quoteId} AND status IN ('sending', 'posted') ORDER BY id DESC LIMIT 1`;
  if (done) throw new Error(done.status === 'posted' ? `Already in SAP — ${done.mode === 'order' ? 'Sales Order' : 'Draft'} ${done.doc_num}` : 'It is being sent to SAP right now');
  if (q.so_entry) throw new Error(`Already in SAP — SAP SO ${q.so_num || q.so_entry} was matched to this quotation`);
  const s = sapOutCfg(cfg), md = ['draft', 'order'].includes(mode) ? mode : s.mode;
  const b = await buildSapOrder(sql, q);
  const status = !b.problems.length ? 'queued' : b.waitBp ? 'waiting_bp' : 'needs_fix';
  const payload = { header: b.header, lines: b.lines };
  const [open] = await sql`SELECT id FROM crm_sap_out WHERE quote_id = ${quoteId} AND status IN ('needs_fix', 'waiting_bp', 'queued', 'failed') ORDER BY id DESC LIMIT 1`;
  const lg = logItem(who, status === 'queued' ? `queued for SAP (${md})` : status === 'waiting_bp' ? 'waiting for the SAP BP' : `needs fixing: ${b.problems.length} point(s)`);
  let row;
  if (open) [row] = await sql`UPDATE crm_sap_out SET status = ${status}, mode = ${md}, problems = ${JSON.stringify(b.problems)}::jsonb, payload = ${JSON.stringify(payload)}::jsonb,
      card_code = ${b.cardCode}, company = ${q.company}, quote_ref = ${q.ref}, total = ${b.total}, qty = ${b.qty}, error = NULL,
      log = log || ${JSON.stringify([lg])}::jsonb, updated_at = now() WHERE id = ${open.id} RETURNING *`;
  else [row] = await sql`INSERT INTO crm_sap_out (quote_id, quote_ref, card_code, company, mode, status, problems, payload, total, qty, requested_by, auto, log)
      VALUES (${quoteId}, ${q.ref}, ${b.cardCode}, ${q.company}, ${md}, ${status}, ${JSON.stringify(b.problems)}::jsonb, ${JSON.stringify(payload)}::jsonb, ${b.total}, ${b.qty},
        ${who || null}, ${auto}, ${JSON.stringify([lg])}::jsonb) RETURNING *`;
  return row;
}

// A quotation edited / un-converted: drop its rows that haven't gone yet.
export async function dropSapOrder(sql, quoteId, who, why) {
  await sapOutSchema(sql);
  await sql`UPDATE crm_sap_out SET status = 'cancelled', log = log || ${JSON.stringify([logItem(who, 'cancelled: ' + why)])}::jsonb, updated_at = now()
    WHERE quote_id = ${quoteId} AND status IN ('needs_fix', 'waiting_bp', 'queued', 'failed')`;
}

// After each SAP refresh: rows waiting for a BP / item fix are built again (the BP or item may be in SAP now); a quotation the team has
// meanwhile entered in SAP by hand (auto-matched SO) is closed so it is never sent twice; a 'sending' row the SAP server never answered
// for 30 minutes goes back to the queue only if SAP didn't get it (the server checks by the CRM reference before posting again).
export async function recheckSapOrders(sql, cfg) {
  await sapOutSchema(sql);
  const matched = await sql`UPDATE crm_sap_out o SET status = 'cancelled', error = 'SAP SO ' || COALESCE(q.so_num, q.so_entry::text) || ' was entered in SAP by hand',
      log = o.log || jsonb_build_array(jsonb_build_object('at', now(), 'who', 'system', 'what', 'closed: matched SAP SO ' || COALESCE(q.so_num, q.so_entry::text))), updated_at = now()
    FROM crm_quotes q WHERE q.id = o.quote_id AND q.so_entry IS NOT NULL AND o.status IN ('needs_fix', 'waiting_bp', 'queued', 'failed') RETURNING o.id`;
  await sql`UPDATE crm_sap_out SET status = 'queued', log = log || ${JSON.stringify([logItem('system', 'no answer from the SAP server in 30 min — queued again')])}::jsonb, updated_at = now()
    WHERE status = 'sending' AND sent_at < now() - interval '30 minutes'`;
  const wait = await sql`SELECT quote_id FROM crm_sap_out WHERE status IN ('waiting_bp', 'needs_fix') AND updated_at > now() - interval '60 days'`;
  let moved = 0;
  for (const w of wait) {
    try { const r = await queueSapOrder(sql, cfg, w.quote_id, { who: 'system', auto: true }); if (r.status === 'queued') moved++; } catch { /* quote changed; leave it */ }
  }
  return { closed: matched.length, requeued: moved };
}

// The SAP server asks for work: queued rows become 'sending'.
export async function pullSapOrders(sql, companyDb) {
  await sapOutSchema(sql);
  await sql`INSERT INTO crm_sap_out_poll (id, at, company_db, ok, message) VALUES (1, now(), ${companyDb || null}, true, 'polled')
    ON CONFLICT (id) DO UPDATE SET at = now(), company_db = EXCLUDED.company_db, ok = true, message = 'polled'`;
  const rows = await sql`UPDATE crm_sap_out SET status = 'sending', sent_at = now(), attempts = attempts + 1, updated_at = now()
    WHERE id IN (SELECT id FROM crm_sap_out WHERE status = 'queued' ORDER BY id LIMIT 10) RETURNING id, quote_ref, mode, payload`;
  return rows.map(r => ({ id: r.id, ref: r.quote_ref, mode: r.mode, header: r.payload?.header, lines: r.payload?.lines }));
}

// The SAP server reports one result.
export async function sapOrderResult(sql, b) {
  await sapOutSchema(sql);
  const id = Number(b.id); const [o] = await sql`SELECT * FROM crm_sap_out WHERE id = ${id}`;
  if (!o) return { ok: false, error: 'unknown id' };
  if (b.ok) {
    const what = `${o.mode === 'order' ? 'Sales Order' : 'Draft'} ${b.doc_num || b.doc_entry} made in SAP${b.company_db ? ' (' + b.company_db + ')' : ''}${b.existing ? ' — it was already there' : ''}`;
    await sql`UPDATE crm_sap_out SET status = 'posted', doc_entry = ${Number(b.doc_entry) || null}, doc_num = ${b.doc_num == null ? null : String(b.doc_num)}, company_db = ${b.company_db || null},
      error = ${b.warning ? String(b.warning).slice(0, 500) : null}, posted_at = now(), updated_at = now(), log = log || ${JSON.stringify([logItem('SAP', what)])}::jsonb WHERE id = ${id}`;
  } else {
    await sql`UPDATE crm_sap_out SET status = 'failed', error = ${String(b.error || 'SAP refused it').slice(0, 1000)}, company_db = ${b.company_db || null}, updated_at = now(),
      log = log || ${JSON.stringify([logItem('SAP', 'refused: ' + String(b.error || '').slice(0, 300))])}::jsonb WHERE id = ${id}`;
  }
  return { ok: true };
}

export async function sapOrdersList(sql, { status } = {}) {
  await sapOutSchema(sql);
  const st = clean(status, 20);
  const rows = await sql`SELECT o.id, o.quote_id, o.quote_ref, o.card_code, o.company, o.mode, o.status, o.problems, o.total::float AS total, o.qty::float AS qty,
      o.doc_entry, o.doc_num, o.company_db, o.error, o.attempts, o.requested_by, o.auto, o.log, o.created_at, o.updated_at, o.posted_at,
      q.owner_email, q.quote_date, q.status AS quote_status, q.so_num, jsonb_array_length(COALESCE(o.payload->'lines', '[]'::jsonb)) AS nlines
    FROM crm_sap_out o LEFT JOIN crm_quotes q ON q.id = o.quote_id
    WHERE (${!st} OR o.status = ${st}) AND (o.status <> 'cancelled' OR o.updated_at > now() - interval '30 days')
    ORDER BY CASE o.status WHEN 'failed' THEN 0 WHEN 'needs_fix' THEN 1 WHEN 'sending' THEN 2 WHEN 'queued' THEN 3 WHEN 'waiting_bp' THEN 4 ELSE 5 END, o.updated_at DESC LIMIT 500`;
  const [poll] = await sql`SELECT at, company_db FROM crm_sap_out_poll WHERE id = 1`;
  const counts = {}; for (const [k] of await sql`SELECT status FROM crm_sap_out WHERE status <> 'cancelled'`.then(r => r.map(x => [x.status]))) counts[k] = (counts[k] || 0) + 1;
  return { rows, poll: poll || null, counts };
}
