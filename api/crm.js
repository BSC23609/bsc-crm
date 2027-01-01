import { arStatementPdf } from './_ar_pdf.js';
import crypto from 'node:crypto';
import { tripsApi, tripSchema } from './_trips.js';
import { campaignsApi, campSchema } from './_campaigns.js';
import { stockMis } from './_stockmis.js';
import { sapOutSchema, sapOutCfg, queueSapOrder, dropSapOrder, sapOrdersList } from './_sapout.js';
let tripReady = null, campReady = null, qnReady = null;
// notes on a quotation (what was discussed with the customer) — kept per quotation family (base_ref), so revisions share them
const qnSchema = sql => (qnReady ||= (async () => {
  await sql`CREATE TABLE IF NOT EXISTS crm_quote_notes (id SERIAL PRIMARY KEY, base_ref TEXT NOT NULL, quote_id INT, how TEXT, note TEXT NOT NULL,
    created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  await sql`CREATE INDEX IF NOT EXISTS crm_quote_notes_b ON crm_quote_notes(base_ref, id)`;
  await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS revive_log JSONB NOT NULL DEFAULT '[]'::jsonb`;   // expired → revived (who, when, why, new validity)
  // one note per quotation (by base_ref, shared by revisions) / per enquiry (by id), with its edit history (Dec 2026)
  await sql`CREATE TABLE IF NOT EXISTS crm_row_notes (kind TEXT NOT NULL, rkey TEXT NOT NULL, note TEXT NOT NULL, history JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (kind, rkey))`;
  // the earlier multi-note quotation notes become each quotation's note (oldest first), once
  await sql`INSERT INTO crm_row_notes (kind, rkey, note, created_by, created_at, updated_by, updated_at)
    SELECT 'quote', base_ref, string_agg(CASE WHEN how IS NOT NULL THEN how || ': ' ELSE '' END || note, E'\n\n' ORDER BY id),
      (array_agg(created_by ORDER BY id))[1], MIN(created_at), (array_agg(created_by ORDER BY id DESC))[1], MAX(created_at)
    FROM crm_quote_notes GROUP BY base_ref ON CONFLICT DO NOTHING`;
})().catch(e => { qnReady = null; throw e; }));
// Activities & follow-ups, leads pipeline, dashboard.
import { claudeMessages } from './_ai.js';
import { runOutsideScan, markOutsideQuoted } from './_outside.js';
import { histStart, histTick, histStatus, histReport, histSales } from './_history.js';
import { exportRegister, registerStatus, buildRegister } from './_register.js';
import { waitUntil as regWait } from '@vercel/functions';
import { route, send, readBody, getSql, needUser, audit, loadConfig, fail, clean, cleanMulti, phoneDigits, canEdit, isAdmin, gstinProblem, SEGMENTS, BUYER_TYPES, USAGE, REG_TYPES, isBroker, isVisitOnly, isBrokerKey, brokerOwner } from './_lib.js';
import { sapStatus, summary } from './_sap.js';
import { emailReady, whatsappReady, appUrl, sendEnquiryRegret, sendCustomerRegret, sendLeadAssigned, sendKycWhatsApp, sendKycEmail, sendReminderWhatsApp, sendReminderEmail, sendFeedbackWhatsApp, sendFeedbackEmail } from './_notify.js';
import { gstLookup, gstPoll, gstFromPaste } from './_gst.js';
import { readGstCert } from './_gstcert.js';
import { runMailSync, mailStatus, mailReady, sapCheck, mailFiles, rereadMail, freshGraphId, markSpam, spamSweep } from './_mail.js';
import { get as blobGet } from '@vercel/blob';
import { contactToLead, parseTarget, targetText, COMPANY_L, forwardToMetfraa } from './_leads.js';
import { sendEnquiryAssigned, sendPlainEmail } from './_notify.js';
import { autoEnquiry, toItems, enqSource, mailSource, ensureLead, channelOwner, subjKey, sameRequest } from './_autoenq.js';
import { searchItems, matchItems, itemByCode, itemsByCode, priceOf, sapWeight, SURE, stockSearch, STOCK_TYPES } from './_items.js';
import { del as blobDel } from '@vercel/blob';
import { blobReady, blobMode, blobAccess } from './_blob.js';
import { QUOTE_STATUS, computeQuote, draftFromEnquiry, saveQuote, sendQuote, setQuoteStatus, reviseQuote, ocrDocument, loadQuote, fitUnit } from './_quotes.js';

const TYPES = ['call', 'visit', 'whatsapp', 'email', 'meeting', 'complaint', 'note'];
const VISIT_PURPOSES = ['New enquiry', 'Follow-up on quotation', 'Order discussion', 'Payment collection', 'Complaint / quality issue', 'Relationship visit', 'New customer introduction', 'Other'];
const STAGES = ['new', 'contacted', 'quoted', 'negotiation', 'won', 'lost'];
// Enquiry stages. bp_created is set by the CRM, never chosen by hand: when an order_received enquiry's customer is in SAP.
const ENQ_STATUS = ['received', 'quoted', 'rejected', 'order_received', 'bp_created'];
const ENQ_PICK = ['received', 'quoted', 'rejected', 'order_received'];
const ENQ_OPEN = ['received', 'quoted'];
const ENQ_SOURCES = ['Phone call', 'Walk-in', 'Email', 'WhatsApp', 'Website – organic', 'Website – paid campaign', 'Google Ads', 'IndiaMART', 'Reference', 'WATI', 'WATI Campaign', 'Email Campaign', 'Existing customer', 'Sales visit', 'Other'];
// follow-up date (YYYY-MM-DD) + optional time (HH:MM, IST) -> timestamptz
const followTs = (date, time) => (/^\d{4}-\d{2}-\d{2}$/.test(date || '') && /^\d{2}:\d{2}$/.test(time || '')) ? `${date}T${time}:00+05:30` : null;
const dateOrNull = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);


// A quotation made from an uploaded document opens an enquiry (stage "Enquiry received") so it is tracked in the pipeline
async function enquiryFromQuote(sql, me, b) {
  const yy = String(new Date(Date.now() + 330 * 6e4).getUTCFullYear()).slice(2);
  const items = (Array.isArray(b.lines) ? b.lines : []).filter(l => l.description || l.item_code).slice(0, 60)
    .map(l => ({ product: clean(l.description || l.src, 120), grade: '', size: '', qty: Number(l.qty) || 0, unit: clean(l.uom, 12) || 'MT', notes: clean(l.src, 200) || '' }));
  const total = items.filter(i => /^(mt|ton|tons|tonne)$/i.test(i.unit)).reduce((a, i) => a + i.qty, 0);
  const chk = await sapCheck(sql, { company: b.company, phone: b.phone, email: b.email, gstin: b.gstin, city: b.city });
  const card = clean(b.card_code, 40) || (chk.status === 'existing' ? chk.code : null);
  for (let attempt = 0; attempt < 3; attempt++) {
    const [{ n }] = await sql`SELECT COALESCE(MAX(substring(ref from 8)::int), 0) + 1 + ${attempt} AS n FROM crm_enquiries WHERE ref LIKE ${'ENQ-' + yy + '-%'}`;
    const ref = `ENQ-${yy}-${String(n).padStart(4, '0')}`;
    try {
      const [{ id }] = await sql`INSERT INTO crm_enquiries (ref, company, contact, phone, email, gstin, address, city, state, pincode, source, source_detail, items, total_qty,
          status, owner_email, card_code, sap_status, match_basis, suggest_code, created_by, stage_log)
        VALUES (${ref}, ${clean(b.company, 200)}, ${clean(b.contact, 120) || null}, ${phoneDigits(b.phone) || null}, ${clean(b.email, 160) || null}, ${clean(b.gstin, 15) || null},
          ${cleanMulti(b.address, 400) || null}, ${clean(b.city, 80) || null}, ${clean(b.state, 60) || null}, ${clean(b.pincode, 6) || null}, ${'Email'},
          ${b.mail_party_id ? 'Mail to info@bharatsteels.in' : 'Document read for quotation' + (b.source_doc?.name ? ': ' + clean(b.source_doc.name, 120) : '')}, ${JSON.stringify(items)}::jsonb, ${total || null},
          ${b._status || 'received'}, ${clean(b.owner_email, 160) || me.email}, ${card}, ${card ? 'existing' : chk.status}, ${chk.basis || null}, ${chk.code || chk.suggest || null}, ${me.email},
          ${JSON.stringify([{ status: 'received', at: new Date().toISOString(), by: me.email }])}::jsonb) RETURNING id`;
      return id;
    } catch (e) { if (!/duplicate key/.test(e.message)) throw e; }
  }
  throw new Error('Could not number the enquiry, please try again');
}

// A quotation always sits on a lead: the enquiry's lead, else the customer's open lead (same mobile / email), else a new one
async function quoteLead(sql, me, quoteId) {
  const [q] = await sql`SELECT q.*, e.lead_id AS enq_lead FROM crm_quotes q LEFT JOIN crm_enquiries e ON e.id = q.enquiry_id WHERE q.id = ${quoteId}`;
  if (!q || q.lead_id) return q?.lead_id || null;
  let leadId = q.enq_lead || null;
  if (!leadId) {
    const items = (q.lines || []).map(l => ({ product: l.description, qty: Number(l.qty) || 0, unit: /^(mt|mts|ton|tons|tonnage)$/i.test(l.uom || '') ? 'MT' : (l.uom || 'MT') }));
    const l = await ensureLead(sql, { phone: q.phone, email: q.email, contact: q.contact, gstin: q.gstin, address: q.address, city: q.city, state: q.state, pincode: q.pincode,
      source: 'Other', source_detail: `Quotation ${q.ref}`, remarks: `Quotation ${q.ref} made in the CRM`, by: me.email || me.key || 'quote' },
      { ref: q.ref, company: q.company, items, owner: q.owner_email, card: q.card_code, sap_status: q.card_code ? 'existing' : null });
    leadId = l?.id || null;
    if (leadId) await sql`UPDATE crm_leads SET stage = 'quoted', updated_at = now() WHERE id = ${leadId} AND stage IN ('new', 'contacted')`.catch(() => null);
  }
  if (leadId) {
    await sql`UPDATE crm_quotes SET lead_id = ${leadId} WHERE base_ref = ${q.base_ref} AND lead_id IS NULL`;
    if (q.enquiry_id) await sql`UPDATE crm_enquiries SET lead_id = COALESCE(lead_id, ${leadId}) WHERE id = ${q.enquiry_id}`;
  }
  return leadId;
}

// products from a mail: normally a list, but one product can come as a single object or text
const asList = v => Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : typeof v === 'string' && v.trim() ? [{ item: v }] : [];
// The enquiry a customer's mail belongs to: same company (mail domain / SAP code) and the same request (RFQ no / subject).
// One company can have many open requests at once (Ramco: every plant and buyer sends its own RFQ), so the company alone is not enough.
async function enqForMails(sql, mails) {
  const doms = [...new Set(mails.map(m => String(m.from_email || '').toLowerCase().split('@')[1]).filter(Boolean))];
  const codes = [...new Set(mails.map(m => m.card_code || m.p_card_code).filter(Boolean))];
  if (!doms.length && !codes.length) return new Map();
  const cands = await sql`SELECT id, ref, status, email, card_code, source_detail, mail_subjects, created_at FROM crm_enquiries
    WHERE (lower(split_part(email, '@', 2)) = ANY(${doms}) OR card_code = ANY(${codes})) AND created_at > now() - interval '200 days' ORDER BY id DESC`;
  const keysOf = e => [...(Array.isArray(e.mail_subjects) ? e.mail_subjects : []), subjKey((String(e.source_detail || '').match(/Mail: (.*)$/) || [])[1] || '')].filter(Boolean);
  const out = new Map();
  for (const m of mails) {
    const k = subjKey(m.subject), dom = String(m.from_email || '').toLowerCase().split('@')[1] || '', code = m.card_code || m.p_card_code || '';
    if (!k) continue;
    const e = cands.find(e => (dom && String(e.email || '').toLowerCase().endsWith('@' + dom) || code && e.card_code === code) && keysOf(e).some(x => sameRequest(k, x)));
    if (e) out.set(String(m.id), e);
  }
  return out;
}

export default route(async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const me = await needUser(req, { broker: true });
  const b = await readBody(req);
  const sql = getSql();
  // Enquiry Register (OneDrive Excel): rewrite it shortly after any enquiry / quotation change (at most once a minute; the 15-minute job catches the rest)
  const act = String(b.action || '');
  if (/^(enq_|quote_|lead_forward|mail_enq|mail_regret|mail_reread|mail_quote_draft|mail_po|outside_enq_quoted)/.test(act) && !/(_get|_list|_files|_master|_ocr|_calc|_sap_items|_file_add)$/.test(act)) {
    try { regWait(new Promise(r => res.once('finish', r)).then(() => new Promise(r => setTimeout(r, 1500))).then(() => exportRegister({ minGapMs: 45000 })).catch(e => console.error('register', e))); } catch { /* local dev */ }
  }
  /* ---------- Enquiry Register (admin): status, write now, download ---------- */
  if (['register_status', 'register_export', 'register_download'].includes(act)) {
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    if (act === 'register_export') return send(res, 200, { result: await exportRegister({ force: true }), status: await registerStatus(sql) });
    if (act === 'register_download') { const { buffer, rows } = await buildRegister(sql); return send(res, 200, { rows, b64: buffer.toString('base64') }); }
    return send(res, 200, await registerStatus(sql));
  }
  // Field-visit trips (fuel km) — not for "own leads only" accounts
  if (String(b.action || '').startsWith('trip_') && !isBroker(me)) {
    tripReady ||= tripSchema(sql).catch(e => { tripReady = null; throw e; }); await tripReady;
    if (await tripsApi(sql, me, b, res)) return;
  }
  // WhatsApp / email campaigns (admins)
  if (String(b.action || '').startsWith('camp_')) {
    campReady ||= campSchema(sql).catch(e => { campReady = null; throw e; }); await campReady;
    if (await campaignsApi(sql, me, b, res)) return;
  }
  // "Own leads only" accounts (VB): the same Leads / Enquiries / Quotations screens as everyone, read-only, showing only what came through him (Dec 2026).
  // bk = his key; every list / detail below filters on it. Anything else is refused.
  let bk = null;
  if (isBroker(me)) {
    if (['broker_leads', 'broker_lead_save'].includes(b.action)) return brokerApi(sql, me, b, res);
    if (!['meta', 'leads', 'lead_files', 'activities', 'enq_list', 'enq_get', 'enq_files', 'quote_list', 'quote_get'].includes(b.action)) return send(res, 403, { error: 'Not available for this account' });
    bk = me.email || (me.emp_code ? 'emp:' + String(me.emp_code).toLowerCase() : 'uid:' + me.id);
    if (b.action === 'activities') {   // only the history of one of his own leads / enquiries
      const okL = b.lead_id && (await sql`SELECT 1 FROM crm_leads WHERE id = ${Number(b.lead_id)} AND broker = ${bk}`).length;
      const okE = b.enquiry_id && (await sql`SELECT 1 FROM crm_enquiries WHERE id = ${Number(b.enquiry_id)} AND broker = ${bk}`).length;
      if (b.due || !(okL || okE)) return send(res, 200, { rows: [] });
    }
    if (b.action === 'lead_files' && !(await sql`SELECT 1 FROM crm_leads WHERE id = ${Number(b.id)} AND broker = ${bk}`).length) return send(res, 404, { error: 'Lead not found' });
    if (['enq_get', 'enq_files'].includes(b.action) && !(await sql`SELECT 1 FROM crm_enquiries WHERE id = ${Number(b.id)} AND broker = ${bk}`).length) return send(res, 404, { error: 'Enquiry not found' });
    if (b.action === 'quote_get' && !(await sql`SELECT 1 FROM crm_quotes q LEFT JOIN crm_enquiries e ON e.id = q.enquiry_id LEFT JOIN crm_leads l ON l.id = q.lead_id
        WHERE q.id = ${Number(b.id)} AND (e.broker = ${bk} OR l.broker = ${bk})`).length) return send(res, 404, { error: 'Quotation not found' });
  }

  // "Field visits only" accounts: the Field visits screen (visits, visiting-card OCR, photos, fuel-km trips) and nothing else; they see and log only their own visits
  let fv = null;
  if (isVisitOnly(me)) {
    fv = me.email || (me.emp_code ? 'emp:' + String(me.emp_code).toLowerCase() : 'uid:' + me.id);
    if (b.action === 'meta') return send(res, 200, { staff: [{ email: fv, name: me.name || me.emp_code, role: me.role }], quoteStaff: [{ email: fv, name: me.name || me.emp_code, role: me.role }], products: (await loadConfig()).products, stages: STAGES, appUrl: appUrl() });
    if (!['visits', 'visit_lookup', 'visit_save', 'visit_files', 'visit_ocr', 'lead_file_add'].includes(b.action)) return send(res, 403, { error: 'Not available for this account' });
    if (b.action === 'lead_file_add' && !(Number(b.visit_id) && (await sql`SELECT 1 FROM crm_visits WHERE id = ${Number(b.visit_id)} AND lead_id = ${Number(b.id)} AND (by_email = ${fv} OR created_by = ${me.email || fv})`).length))
      return send(res, 403, { error: 'Photos can only be added to your own visits' });
    if (b.action === 'visit_save') { b.by_email = fv; if (b.id && !(await sql`SELECT 1 FROM crm_visits WHERE id = ${Number(b.id)} AND (by_email = ${fv} OR created_by = ${me.email || fv})`).length) return send(res, 403, { error: 'Only your own visits' }); }
    if (b.action === 'visit_files' && b.id && !(await sql`SELECT 1 FROM crm_visits WHERE id = ${Number(b.id)} AND (by_email = ${fv} OR created_by = ${me.email || fv})`).length) return send(res, 404, { error: 'Visit not found' });
  }

  if (b.action === 'meta') {   // lists the screens need
    const cfg = await loadConfig();
    const staff = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS email, name, role, designation, dept FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') ORDER BY name, email`;
    // own-leads accounts (VB) are not salespeople for leads / enquiries, but a quotation can be in their name
    const quoteOnly = bk ? [] : await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS email, name, role, designation, dept FROM crm_users WHERE active AND role = 'broker' ORDER BY name`;
    const others = bk ? [] : await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS email, name FROM crm_users WHERE role = 'fieldvisit'`;   // names only (owner of their visit leads)
    return send(res, 200, { others, quoteStaff: [...staff, ...quoteOnly], segments: SEGMENTS, buyerTypes: BUYER_TYPES, usage: USAGE, regTypes: REG_TYPES, stages: STAGES, types: TYPES,
      sources: cfg.leadSources, products: cfg.products, lostReasons: cfg.lostReasons, rejectReasons: cfg.rejectReasons, discountPerTon: cfg.discountPerTon,
      dormantDays: cfg.dormantDays, lowScore: cfg.lowScore, staff, sapConnected: (await sapStatus()).connected, emailReady: emailReady(), whatsappReady: whatsappReady(), appUrl: appUrl() });
  }

  /* ---------------- dashboard ---------------- */
  if (b.action === 'dashboard') {
    const cfg = await loadConfig();
    const sync = await sapStatus();
    const sap = await summary();
    const dd = cfg.dormantDays;
    const [cust] = await sql`SELECT COUNT(*) FILTER (WHERE in_sap)::int AS total,
        COUNT(*) FILTER (WHERE in_sap AND last_invoice >= CURRENT_DATE - 90)::int AS active90,
        COUNT(*) FILTER (WHERE in_sap AND last_invoice < CURRENT_DATE - ${dd}::int)::int AS dormant,
        COUNT(*) FILTER (WHERE in_sap AND last_invoice IS NULL)::int AS never,
        COALESCE(SUM(balance) FILTER (WHERE in_sap AND balance > 0), 0)::float AS receivable,
        COUNT(*) FILTER (WHERE in_sap AND credit_line > 0 AND balance > credit_line)::int AS over_credit,
        COUNT(*) FILTER (WHERE in_sap AND NOT EXISTS (SELECT 1 FROM crm_kyc k WHERE k.card_code = crm_customers.card_code AND k.status IN ('approved','created')))::int AS no_kyc,
        COUNT(*) FILTER (WHERE in_sap AND NOT EXISTS (SELECT 1 FROM crm_profiles p WHERE p.card_code = crm_customers.card_code AND p.segment IS NOT NULL))::int AS no_segment
      FROM crm_customers`;
    const kyc = await sql`SELECT status, COUNT(*)::int AS n FROM crm_kyc WHERE status <> 'draft' GROUP BY status`;
    const [fb] = await sql`SELECT COUNT(*)::int AS n, ROUND(AVG(score), 2)::float AS avg,
        COUNT(*) FILTER (WHERE status = 'followup')::int AS open_issues,
        COUNT(*) FILTER (WHERE discount = 'eligible')::int AS discount_pending
      FROM crm_feedback WHERE created_at >= now() - interval '90 days'`;
    const [fbOpen] = await sql`SELECT COUNT(*) FILTER (WHERE status = 'followup')::int AS open_issues, COUNT(*) FILTER (WHERE discount = 'eligible')::int AS discount_pending FROM crm_feedback`;
    const [fu] = await sql`SELECT COUNT(*) FILTER (WHERE follow_up_at < CURRENT_DATE)::int AS overdue, COUNT(*) FILTER (WHERE follow_up_at = CURRENT_DATE)::int AS today,
        COUNT(*) FILTER (WHERE follow_up_at > CURRENT_DATE AND follow_up_at <= CURRENT_DATE + 7)::int AS week
      FROM crm_activities WHERE NOT done AND follow_up_at IS NOT NULL AND (${me.role !== 'sales'} OR owner_email = ${me.email} OR created_by = ${me.email} OR owner_email IS NULL)`;
    const leads = await sql`SELECT stage, COUNT(*)::int AS n, COALESCE(SUM(est_mt), 0)::float AS mt FROM crm_leads WHERE NOT hidden AND (review IS NULL OR review = 'regret') GROUP BY stage`;
    const top = await sql`SELECT card_code, name, sales365::float AS sales365, qty365::float AS qty365, balance::float AS balance, last_invoice
                          FROM crm_customers WHERE in_sap ORDER BY sales365 DESC LIMIT 10`;
    // Win-back list: used to buy regularly, went quiet recently.
    const winback = await sql`SELECT card_code, name, last_invoice, sales365::float AS sales365, slp_name, phone FROM crm_customers
                              WHERE in_sap AND last_invoice < CURRENT_DATE - ${dd}::int AND last_invoice >= CURRENT_DATE - ${dd + 120}::int
                              ORDER BY sales365 DESC LIMIT 12`;
    const overCredit = await sql`SELECT card_code, name, balance::float AS balance, credit_line::float AS credit_line FROM crm_customers
                                 WHERE in_sap AND credit_line > 0 AND balance > credit_line ORDER BY balance - credit_line DESC LIMIT 10`;
    const segments = await sql`SELECT COALESCE(p.segment, 'Not captured') AS segment, COUNT(*)::int AS n, COALESCE(SUM(c.sales365), 0)::float AS sales
                               FROM crm_customers c LEFT JOIN crm_profiles p ON p.card_code = c.card_code WHERE c.in_sap
                               GROUP BY 1 ORDER BY sales DESC`;
    const fbMonthly = await sql`SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS m, COUNT(*)::int AS n, ROUND(AVG(score), 2)::float AS avg
                                FROM crm_feedback WHERE created_at >= date_trunc('month', now()) - interval '11 months' GROUP BY 1 ORDER BY 1`;
    // ---- period figures (date filter at the top; default = this month so far, IST) ----
    const ist = new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10), isD = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    let from = isD(b.from) ? b.from : ist.slice(0, 8) + '01', to = isD(b.to) ? b.to : ist;
    if (from > to) [from, to] = [to, from];
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
    const pTo = new Date(Date.parse(from) - 864e5).toISOString().slice(0, 10), pFrom = new Date(Date.parse(from) - days * 864e5).toISOString().slice(0, 10);
    const [pd] = await sql`SELECT COALESCE(SUM((COALESCE((data->>'DocTotal')::numeric, 0) - COALESCE((data->>'VatSum')::numeric, 0))) FILTER (WHERE doc_date BETWEEN ${from} AND ${to}), 0)::float AS sales,
        COALESCE(SUM((data->>'Qty')::numeric) FILTER (WHERE doc_date BETWEEN ${from} AND ${to}), 0)::float AS qty,
        COUNT(*) FILTER (WHERE doc_date BETWEEN ${from} AND ${to})::int AS invoices,
        COUNT(DISTINCT card_code) FILTER (WHERE doc_date BETWEEN ${from} AND ${to})::int AS customers,
        COALESCE(SUM((COALESCE((data->>'DocTotal')::numeric, 0) - COALESCE((data->>'VatSum')::numeric, 0))) FILTER (WHERE doc_date BETWEEN ${pFrom} AND ${pTo}), 0)::float AS prev_sales,
        MIN(doc_date) AS first_date
      FROM crm_sap WHERE section = 'invoices' AND COALESCE(data->>'CANCELED', 'N') <> 'Y' AND doc_date >= ${pFrom}`;
    const [{ oldest }] = await sql`SELECT MIN(doc_date) AS oldest FROM crm_sap WHERE section = 'invoices'`;
    const topP = await sql`SELECT x.card_code, COALESCE(c.name, x.nm) AS name, x.sales, x.qty, x.n, c.last_invoice FROM (
        SELECT card_code, MAX(data->>'CardName') AS nm, SUM((COALESCE((data->>'DocTotal')::numeric, 0) - COALESCE((data->>'VatSum')::numeric, 0)))::float AS sales, COALESCE(SUM((data->>'Qty')::numeric), 0)::float AS qty, COUNT(*)::int AS n
        FROM crm_sap WHERE section = 'invoices' AND COALESCE(data->>'CANCELED', 'N') <> 'Y' AND doc_date BETWEEN ${from} AND ${to} GROUP BY card_code) x
      LEFT JOIN crm_customers c ON c.card_code = x.card_code ORDER BY x.sales DESC LIMIT 10`;
    const segP = await sql`SELECT COALESCE(p.segment, 'Not captured') AS segment, COUNT(DISTINCT i.card_code)::int AS n, COALESCE(SUM((COALESCE((i.data->>'DocTotal')::numeric, 0) - COALESCE((i.data->>'VatSum')::numeric, 0))), 0)::float AS sales
      FROM crm_sap i LEFT JOIN crm_profiles p ON p.card_code = i.card_code WHERE i.section = 'invoices' AND COALESCE(i.data->>'CANCELED', 'N') <> 'Y' AND i.doc_date BETWEEN ${from} AND ${to}
      GROUP BY 1 ORDER BY sales DESC`;
    const mine = me.role === 'sales';
    const [crmP] = await sql`SELECT
        (SELECT COUNT(*)::int FROM crm_leads WHERE NOT hidden AND COALESCE(review, '') NOT IN ('spam', 'not_bsc', 'skipped') AND (created_at + interval '330 minutes')::date BETWEEN ${from} AND ${to} AND (${!mine} OR owner_email = ${me.email})) AS leads,
        (SELECT COUNT(*)::int FROM crm_enquiries WHERE enq_date BETWEEN ${from} AND ${to} AND (${!mine} OR owner_email = ${me.email})) AS enquiries,
        (SELECT COALESCE(SUM(total_qty), 0)::float FROM crm_enquiries WHERE enq_date BETWEEN ${from} AND ${to} AND (${!mine} OR owner_email = ${me.email})) AS enq_mt,
        (SELECT COUNT(*)::int FROM crm_quotes WHERE quote_date BETWEEN ${from} AND ${to} AND parent_id IS NULL AND (${!mine} OR owner_email = ${me.email})) AS quotes,
        (SELECT COALESCE(SUM(total), 0)::float FROM crm_quotes WHERE quote_date BETWEEN ${from} AND ${to} AND parent_id IS NULL AND (${!mine} OR owner_email = ${me.email})) AS quote_value,
        (SELECT COUNT(*)::int FROM crm_enquiries WHERE (order_at + interval '330 minutes')::date BETWEEN ${from} AND ${to} AND (${!mine} OR owner_email = ${me.email})) AS orders,
        (SELECT COUNT(*)::int FROM crm_enquiries WHERE status = 'rejected' AND (updated_at + interval '330 minutes')::date BETWEEN ${from} AND ${to} AND (${!mine} OR owner_email = ${me.email})) AS regrets,
        (SELECT COUNT(*)::int FROM crm_feedback WHERE (created_at + interval '330 minutes')::date BETWEEN ${from} AND ${to}) AS feedback,
        (SELECT ROUND(AVG(score), 2)::float FROM crm_feedback WHERE (created_at + interval '330 minutes')::date BETWEEN ${from} AND ${to}) AS fb_avg`;
    const period = { from, to, days, prev_from: pFrom, prev_to: pTo, oldest, ...pd, crm: crmP, top: topP, segments: segP };
    return send(res, 200, { sap, sync,
      cust, kyc, fb, fbOpen, fu, leads, top, winback, overCredit, segments, fbMonthly, dormantDays: dd, period });
  }

  /* ---------------- activities / follow-ups ---------------- */
  if (b.action === 'activities') {
    // due: open follow-ups (overdue first). Otherwise recent activity across all customers.
    if (b.due) {
      const rows = await sql`SELECT a.*, c.name AS customer, l.company AS lead_company, e.ref AS enq_ref, e.company AS enq_company FROM crm_activities a
          LEFT JOIN crm_customers c ON c.card_code = a.card_code LEFT JOIN crm_leads l ON l.id = a.lead_id LEFT JOIN crm_enquiries e ON e.id = a.enquiry_id
          WHERE NOT a.done AND a.follow_up_at IS NOT NULL AND (${!b.mine} OR a.owner_email = ${me.email} OR a.created_by = ${me.email})
            AND COALESCE(l.review, '') NOT IN ('skipped', 'spam', 'not_bsc', 'regret')
          ORDER BY a.follow_up_at, a.follow_up_ts NULLS LAST, a.id LIMIT 1000`;
      return send(res, 200, { rows });
    }
    const rows = await sql`SELECT a.*, c.name AS customer, l.company AS lead_company, e.ref AS enq_ref, e.company AS enq_company FROM crm_activities a
        LEFT JOIN crm_customers c ON c.card_code = a.card_code LEFT JOIN crm_leads l ON l.id = a.lead_id LEFT JOIN crm_enquiries e ON e.id = a.enquiry_id
        WHERE (${!b.lead_id} OR a.lead_id = ${Number(b.lead_id) || 0}) AND (${!b.enquiry_id} OR a.enquiry_id = ${Number(b.enquiry_id) || 0})
        ORDER BY a.created_at DESC LIMIT 500`;
    return send(res, 200, { rows });
  }
  if (b.action === 'leads') {
    const cfg = await loadConfig();
    const rows = await sql`SELECT l.*, l.est_mt::float AS est_mt, k.ref AS kyc_ref, k.status AS kyc_status,
        (SELECT 'via ' || COALESCE(NULLIF(regexp_replace(upper(b.emp_code), '^BSC-', ''), ''), 'VB') || ' (' || b.name || ')' FROM crm_users b
          WHERE l.broker IS NOT NULL AND COALESCE(b.email, 'emp:' || lower(b.emp_code), 'uid:' || b.id) = l.broker) AS broker_tag,
        (SELECT MAX(created_at) FROM crm_activities a WHERE a.lead_id = l.id) AS last_activity,
        (SELECT row_to_json(f) FROM (SELECT a.id, a.follow_up_at, a.follow_up_ts, a.notes, a.reminded_at, a.remind_result FROM crm_activities a
          WHERE a.lead_id = l.id AND a.quote_id IS NULL AND a.enquiry_id IS NULL AND a.follow_up_ts IS NOT NULL AND NOT a.done ORDER BY a.id DESC LIMIT 1) f) AS fu
      FROM crm_leads l LEFT JOIN crm_kyc k ON k.id = l.kyc_id
      WHERE ${bk}::text IS NULL AND NOT l.hidden AND (l.review IS NULL OR l.review = 'regret') OR l.broker = ${bk} ORDER BY l.updated_at DESC`;
    const vq = bk ? {} : await validationQueue(sql, cfg, me);
    const sources = [...new Set([...cfg.leadSources, 'WhatsApp', 'WhatsApp ad', ...rows.map(r => r.source).filter(Boolean)])];
    const [{ n: toSort }] = bk ? [{ n: 0 }] : await sql`SELECT COUNT(*)::int AS n FROM crm_wa_contacts WHERE status = 'pending' AND last_at > now() - interval '30 days'`;
    return send(res, 200, { rows, stages: STAGES, sources, products: cfg.products, lostReasons: cfg.lostReasons,
      categories: cfg.wati.categories.map(c => ({ key: c.key, label: c.label })), toSort, ...vq });
  }
  /* ---------- Field visits (office visit / site visit) — every visit is saved into a lead ---------- */
  if (b.action === 'visits') {
    const from = dateOrNull(b.from) || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), to = dateOrNull(b.to) || new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    const rows = await sql`SELECT v.*, v.est_mt::float AS est_mt, l.stage AS lead_stage, l.company AS lead_company FROM crm_visits v LEFT JOIN crm_leads l ON l.id = v.lead_id
      WHERE (v.visit_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date AND (${!fv} OR v.by_email = ${fv} OR v.created_by = ${me.email || fv})
      ORDER BY v.visit_at DESC LIMIT 2000`;
    const cfg = await loadConfig();
    return send(res, 200, { rows, from, to, purposes: VISIT_PURPOSES, products: cfg.products });
  }
  if (b.action === 'sap_gstin_bulk') {   // admin: a list of GSTINs → the SAP customer for each (exact GSTIN; else same PAN = another branch / state of that party)
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    const g = [...new Set((Array.isArray(b.gstins) ? b.gstins : []).map(x => String(x || '').toUpperCase().replace(/[^0-9A-Z]/g, '')).filter(x => x.length === 15))].slice(0, 5000);
    if (!g.length) return send(res, 200, { rows: [] });
    const pans = [...new Set(g.map(x => x.slice(2, 12)))];
    const rows = await sql`SELECT c.card_code, c.name, upper(c.gstin) AS gstin, upper(COALESCE(NULLIF(c.pan, ''), substr(c.gstin, 3, 10))) AS pan, c.slp_name, c.group_name,
        COALESCE(NULLIF(c.city, ''), ad.data->>'City') AS city, c.state, c.frozen, c.created_sap, c.last_invoice, c.balance, c.credit_line, c.sales365, c.invoices365, c.qty365,
        COALESCE(NULLIF(c.data->>'CntctPrsn', ''), cp.data->>'Name') AS contact,
        COALESCE(NULLIF(c.data->>'Cellular', ''), NULLIF(c.phone, ''), cp.data->>'Mobile', cp.data->>'Tel1') AS phone,
        COALESCE(NULLIF(c.email, ''), cp.data->>'Email') AS email,
        COALESCE(NULLIF(concat_ws(', ', NULLIF(c.data->>'Address', ''), NULLIF(c.data->>'Block', ''), NULLIF(c.data->>'Street', '')), ''),
          NULLIF(concat_ws(', ', NULLIF(ad.data->>'Building', ''), NULLIF(ad.data->>'Street', ''), NULLIF(ad.data->>'Block', '')), '')) AS address,
        COALESCE(NULLIF(c.data->>'ZipCode', ''), ad.data->>'ZipCode') AS pincode, c.data->>'CardType' AS card_type
      FROM crm_customers c
      LEFT JOIN LATERAL (SELECT data FROM crm_sap WHERE section = 'addresses' AND card_code = c.card_code ORDER BY (data->>'Type' = 'B') DESC, key LIMIT 1) ad ON true
      LEFT JOIN LATERAL (SELECT data FROM crm_sap WHERE section = 'contacts' AND card_code = c.card_code AND COALESCE(data->>'Active', 'Y') <> 'N' ORDER BY key LIMIT 1) cp ON true
      WHERE c.in_sap AND (upper(c.gstin) = ANY(${g}) OR upper(COALESCE(NULLIF(c.pan, ''), substr(c.gstin, 3, 10))) = ANY(${pans}))
      ORDER BY c.sales365 DESC NULLS LAST`;
    return send(res, 200, { rows, asked: g.length });
  }
  if (b.action === 'sap_customer_find') {   // quotation screen: customer name / code / GSTIN / phone → SAP customers with their details (top buyers first)
    const q = clean(b.q, 80); if (q.replace(/\W/g, '').length < 2) return send(res, 200, { rows: [] });
    const like = '%' + q.toLowerCase().replace(/[%_]/g, '') + '%', dig = q.replace(/\D/g, '');
    // address: the customer's own fields, else its bill-to address (CRD1); contact: the customer's, else its first active contact person (OCPR)
    const rows = await sql`SELECT c.card_code, c.name AS company, frozen, c.gstin, c.state,
        COALESCE(NULLIF(c.data->>'CntctPrsn', ''), NULLIF(cp.data->>'Name', '')) AS contact,
        COALESCE(NULLIF(c.data->>'Cellular', ''), NULLIF(c.phone, ''), NULLIF(cp.data->>'Mobile', ''), NULLIF(cp.data->>'Tel1', '')) AS phone,
        COALESCE(NULLIF(c.email, ''), NULLIF(cp.data->>'Email', '')) AS email,
        COALESCE(NULLIF(concat_ws(', ', NULLIF(c.data->>'Address', ''), NULLIF(c.data->>'Block', ''), NULLIF(c.data->>'Street', '')), ''),
          NULLIF(concat_ws(', ', NULLIF(ad.data->>'Building', ''), NULLIF(ad.data->>'Street', ''), NULLIF(ad.data->>'Block', '')), '')) AS address,
        COALESCE(NULLIF(c.city, ''), NULLIF(ad.data->>'City', '')) AS city,
        COALESCE(NULLIF(c.data->>'ZipCode', ''), NULLIF(ad.data->>'ZipCode', '')) AS pincode
      FROM crm_customers c
      LEFT JOIN LATERAL (SELECT data FROM crm_sap WHERE section = 'addresses' AND card_code = c.card_code ORDER BY (data->>'Type' = 'B') DESC, key LIMIT 1) ad ON true
      LEFT JOIN LATERAL (SELECT data FROM crm_sap WHERE section = 'contacts' AND card_code = c.card_code AND COALESCE(data->>'Active', 'Y') <> 'N' ORDER BY key LIMIT 1) cp ON true
      WHERE c.in_sap AND (lower(c.name) LIKE ${like} OR c.card_code ILIKE ${like} OR c.gstin ILIKE ${like}
        OR (${dig.length >= 5} AND (c.phone LIKE ${'%' + dig + '%'} OR c.data->>'Cellular' LIKE ${'%' + dig + '%'})))
      ORDER BY (lower(c.name) LIKE ${q.toLowerCase().replace(/[%_]/g, '') + '%'}) DESC, c.sales365 DESC NULLS LAST, c.name LIMIT 12`;
    return send(res, 200, { rows });
  }
  if (b.action === 'visit_lookup') {   // existing customer for a field visit: earlier visits, leads and SAP customers, merged per company
    const q = clean(b.q, 80); if (q.replace(/\W/g, '').length < 2) return send(res, 200, { rows: [] });
    const like = '%' + q.toLowerCase().replace(/[%_]/g, '') + '%', dig = q.replace(/\D/g, '');
    const visits = await sql`SELECT DISTINCT ON (lower(company)) company, contact, designation, phone, email, gstin, address, city, state, pincode, product, contractor, contractor_contact, contractor_phone, contractor_email, contractor_gstin, site_address, lead_id, card_code, visit_at
      FROM crm_visits WHERE lower(company) LIKE ${like} OR gstin ILIKE ${like} OR (${dig.length >= 5} AND phone LIKE ${'%' + dig + '%'}) ORDER BY lower(company), visit_at DESC LIMIT 15`;
    const leads = await sql`SELECT id AS lead_id, company, contact, designation, phone, email, gstin, address, city, state, pincode, product, card_code, stage FROM crm_leads
      WHERE NOT hidden AND broker IS NULL AND (lower(company) LIKE ${like} OR gstin ILIKE ${like} OR (${dig.length >= 5} AND phone LIKE ${'%' + dig + '%'})) ORDER BY updated_at DESC LIMIT 15`;
    const sap = await sql`SELECT card_code, name AS company, data->>'CntctPrsn' AS contact, COALESCE(NULLIF(data->>'Cellular', ''), phone) AS phone, email, gstin, city, state, data->>'ZipCode' AS pincode,
        NULLIF(concat_ws(', ', NULLIF(data->>'Address', ''), NULLIF(data->>'Block', ''), NULLIF(data->>'Street', '')), '') AS address
      FROM crm_customers WHERE in_sap AND (lower(name) LIKE ${like} OR gstin ILIKE ${like} OR card_code ILIKE ${like} OR (${dig.length >= 5} AND (phone LIKE ${'%' + dig + '%'} OR data->>'Cellular' LIKE ${'%' + dig + '%'}))) ORDER BY sales365 DESC LIMIT 15`;
    const key = r => r.gstin || String(r.company || '').toLowerCase().replace(/\b(m\/?s|messrs|the|private|pvt|limited|ltd|llp)\b/g, '').replace(/[^a-z0-9]/g, '');
    const out = new Map(), F = ['company', 'contact', 'designation', 'phone', 'email', 'gstin', 'address', 'city', 'state', 'pincode', 'product', 'contractor', 'contractor_contact', 'contractor_phone', 'contractor_email', 'contractor_gstin', 'site_address', 'lead_id', 'card_code'];
    const add = (r, src) => { const k = key(r); if (!k) return; const o = out.get(k) || { src: [] };
      for (const f of F) if ((o[f] == null || o[f] === '') && r[f] != null && r[f] !== '') o[f] = r[f];
      if (r.visit_at && !o.last_visit) o.last_visit = r.visit_at; if (r.stage && !o.stage) o.stage = r.stage; o.src.push(src); out.set(k, o); };
    visits.forEach(r => add(r, 'visit')); leads.forEach(r => add(r, 'lead')); sap.forEach(r => add(r, 'sap'));
    return send(res, 200, { rows: [...out.values()].slice(0, 12) });
  }
  if (b.action === 'visit_save') {
    if (!canEdit(me)) return send(res, 403, { error: 'You have view-only access' });
    const kind = b.kind === 'site' ? 'site' : b.kind === 'office' ? 'office' : null;
    if (!kind) return send(res, 400, { error: 'Pick Office visit or Site visit' });
    const company = clean(b.company, 200);
    if (!company) return send(res, 400, { error: 'Enter the company name' });
    const discussion = cleanMulti(b.discussion, 4000);
    if (!discussion) return send(res, 400, { error: 'Write what was discussed' });
    const v = {
      at: b.visit_at && !isNaN(new Date(b.visit_at)) ? new Date(b.visit_at).toISOString() : new Date().toISOString(),
      contact: clean(b.contact, 120) || null, designation: clean(b.designation, 100) || null, phone: phoneDigits(b.phone) || null, email: clean(b.email, 160).toLowerCase() || null,
      gstin: clean(b.gstin, 15).toUpperCase() || null, address: clean(b.address, 400) || null, city: clean(b.city, 80) || null, state: clean(b.state, 60) || null,
      pincode: (String(b.pincode || '').match(/[1-9][0-9]{5}/) || [null])[0], purpose: clean(b.purpose, 60) || null, product: clean(b.product, 120) || null,
      est: b.est_mt === '' || b.est_mt == null ? null : Math.max(0, Number(b.est_mt) || 0), outcome: cleanMulti(b.outcome, 1000) || null,
      due: dateOrNull(b.follow_up_at), by: clean(b.by_email, 120).toLowerCase() || me.email,
      lat: Number.isFinite(Number(b.lat)) && b.lat !== '' && b.lat != null ? Number(b.lat) : null, lng: Number.isFinite(Number(b.lng)) && b.lng !== '' && b.lng != null ? Number(b.lng) : null,
      acc: b.loc_acc != null && b.loc_acc !== '' && Number.isFinite(Number(b.loc_acc)) ? Math.round(Number(b.loc_acc)) : null,
      contractor: kind === 'site' ? clean(b.contractor, 160) || null : null, cc: kind === 'site' ? clean(b.contractor_contact, 120) || null : null, cph: kind === 'site' ? phoneDigits(b.contractor_phone) || null : null,
      cem: kind === 'site' ? clean(b.contractor_email, 160).toLowerCase() || null : null, cg: kind === 'site' ? clean(b.contractor_gstin, 15).toUpperCase() || null : null, site: kind === 'site' ? clean(b.site_address, 400) || null : null, ctype: b.customer_type === 'new' ? 'new' : 'existing', card: clean(b.card_code, 40) || null
    };
    if (v.gstin) { const e = gstinProblem(v.gstin); if (e) return send(res, 400, { error: e }); }
    if (v.cg) { const e = gstinProblem(v.cg); if (e) return send(res, 400, { error: 'Contractor ' + e }); }
    if (await isBrokerKey(sql, v.by)) return send(res, 400, { error: 'Pick a BSC salesperson as the person who made the visit' });
    v.ts = v.due ? followTs(v.due, b.follow_up_time || '10:00') : null;
    const KL = kind === 'site' ? 'Site visit' : 'Office visit';
    let id = Number(b.id) || null, old = null;
    if (id) { [old] = await sql`SELECT * FROM crm_visits WHERE id = ${id}`; if (!old) return send(res, 404, { error: 'Visit not found' });
      if (!isAdmin(me) && old.created_by !== me.email && old.by_email !== me.email) return send(res, 403, { error: 'Only the person who logged this visit (or an admin) can change it' }); }
    // ---- the lead: the one picked, else the same customer's open lead (GSTIN, phone, email or company name), else a new lead
    let lead = null, made = false;
    const pick = Number(b.lead_id) || old?.lead_id || null;
    if (pick) [lead] = await sql`SELECT * FROM crm_leads WHERE id = ${pick} AND broker IS NULL`;
    if (!lead) {
      const nm = x => String(x || '').toLowerCase().replace(/\b(m\/?s|messrs|sri|shri|the|private|pvt|limited|ltd|llp|co|company|and|&)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
      const word = x => (String(x || '').toLowerCase().replace(/\b(m\/?s|messrs|sri|shri|the)\b/g, ' ').match(/[a-z0-9]{3,}/) || [''])[0];
      const two = x => (String(x || '').toLowerCase().replace(/\b(m\/?s|messrs|sri|shri|the)\b/g, ' ').match(/[a-z0-9]+/g) || []).slice(0, 2).join(' ');
      const cands = await sql`SELECT * FROM crm_leads WHERE NOT hidden AND broker IS NULL AND (
          (${v.gstin}::text IS NOT NULL AND gstin = ${v.gstin}) OR (${v.phone}::text IS NOT NULL AND phone = ${v.phone}) OR (${v.email}::text IS NOT NULL AND lower(email) = ${v.email})
          OR lower(regexp_replace(company, '[^a-zA-Z0-9]', '', 'g')) LIKE ${'%' + word(company) + '%'})
        ORDER BY (stage IN ('won', 'lost')), updated_at DESC LIMIT 50`;
      // GSTIN or same company name decides; phone / email alone only when the names agree or the lead has no real name yet (e.g. a WhatsApp number)
      const ok = l => (v.gstin && l.gstin === v.gstin) || (nm(l.company) && nm(l.company) === nm(company))
        || (((v.phone && l.phone === v.phone) || (v.email && (l.email || '').toLowerCase() === v.email)) && (!/[a-z]{3}/i.test(l.company || '') || two(l.company) === two(company)));
      lead = cands.find(l => v.gstin && l.gstin === v.gstin) || cands.find(ok) || null;
    }
    if (!lead) {
      const chk = await sapCheck(sql, { company, gstin: v.gstin, phone: v.phone, email: v.email, city: v.city, pincode: v.pincode }).catch(() => ({}));
      [lead] = await sql`INSERT INTO crm_leads (company, contact, phone, email, city, product, est_mt, source, stage, owner_email, next_action_at, notes, created_by)
        VALUES (${company}, ${v.contact}, ${v.phone}, ${v.email}, ${v.city}, ${v.product}, ${v.est}, 'Field visit', 'contacted', ${v.by}, ${v.due}, ${KL + ' ' + new Date(v.at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) + ': ' + discussion}, ${me.email}) RETURNING *`;
      await sql`UPDATE crm_leads SET gstin = ${v.gstin}, address = ${v.address}, state = ${v.state}, pincode = ${v.pincode}, designation = ${v.designation}, source_detail = ${KL},
        sap_status = ${chk.status || null}, match_basis = ${chk.basis || null}, suggest_code = ${chk.code || chk.suggest || null} WHERE id = ${lead.id}`;
      await sql`INSERT INTO crm_lead_log (lead_id, who, action, to_owner, to_stage, note) VALUES (${lead.id}, ${me.email}, 'create', ${v.by}, 'contacted', ${KL})`.catch(() => null);
      made = true;
    } else {
      // fill what the lead does not have yet; never overwrite what is there
      await sql`UPDATE crm_leads SET contact = COALESCE(contact, ${v.contact}), phone = COALESCE(phone, ${v.phone}), email = COALESCE(email, ${v.email}), city = COALESCE(city, ${v.city}),
        gstin = COALESCE(gstin, ${v.gstin}), address = COALESCE(address, ${v.address}), state = COALESCE(state, ${v.state}), pincode = COALESCE(pincode, ${v.pincode}),
        designation = COALESCE(designation, ${v.designation}), product = COALESCE(product, ${v.product}), est_mt = COALESCE(est_mt, ${v.est}),
        next_action_at = COALESCE(${v.due}, next_action_at), stage = CASE WHEN stage = 'new' THEN 'contacted' ELSE stage END, updated_at = now() WHERE id = ${lead.id}`;
    }
    // ---- the visit shows in the lead's activity (and in Follow-ups when a follow-up date is set)
    const subject = `${KL}${v.purpose ? ' — ' + v.purpose : ''}`;
    const notes = [discussion, v.outcome ? 'Outcome / next step: ' + v.outcome : '', v.product ? 'Product: ' + v.product + (v.est ? ' · ' + v.est + ' MT/month' : '') : '',
      v.contact ? 'Met: ' + v.contact + (v.designation ? ' (' + v.designation + ')' : '') : '',
      v.contractor ? 'Contractor: ' + [v.contractor, v.cc, v.cph, v.cem, v.cg ? 'GSTIN ' + v.cg : ''].filter(Boolean).join(' · ') : '', v.site ? 'Site: ' + v.site : ''].filter(Boolean).join('\n');
    let actId = old?.activity_id || null;
    if (actId) await sql`UPDATE crm_activities SET lead_id = ${lead.id}, subject = ${subject}, notes = ${notes}, follow_up_at = ${v.due}, follow_up_ts = ${v.ts}, owner_email = ${v.by},
        reminded_at = CASE WHEN follow_up_ts IS DISTINCT FROM ${v.ts}::timestamptz THEN NULL ELSE reminded_at END, updated_at = now() WHERE id = ${actId}`;
    else [{ id: actId }] = await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, follow_up_at, follow_up_ts, owner_email, done, created_by)
        VALUES (${lead.id}, 'visit', ${subject}, ${notes}, ${v.due}, ${v.ts}, ${v.by}, ${!v.due}, ${me.email}) RETURNING id`;
    if (id) await sql`UPDATE crm_visits SET kind = ${kind}, visit_at = ${v.at}, company = ${company}, contact = ${v.contact}, designation = ${v.designation}, phone = ${v.phone}, email = ${v.email},
        gstin = ${v.gstin}, address = ${v.address}, city = ${v.city}, state = ${v.state}, pincode = ${v.pincode}, purpose = ${v.purpose}, product = ${v.product}, est_mt = ${v.est},
        discussion = ${discussion}, outcome = ${v.outcome}, follow_up_at = ${v.due}, follow_up_ts = ${v.ts}, lat = COALESCE(${v.lat}, lat), lng = COALESCE(${v.lng}, lng), loc_acc = COALESCE(${v.acc}, loc_acc),
        lead_id = ${lead.id}, activity_id = ${actId}, by_email = ${v.by}, updated_at = now() WHERE id = ${id}`;
    else [{ id }] = await sql`INSERT INTO crm_visits (kind, visit_at, company, contact, designation, phone, email, gstin, address, city, state, pincode, purpose, product, est_mt,
        discussion, outcome, follow_up_at, follow_up_ts, lat, lng, loc_acc, lead_id, activity_id, new_lead, by_email, created_by)
      VALUES (${kind}, ${v.at}, ${company}, ${v.contact}, ${v.designation}, ${v.phone}, ${v.email}, ${v.gstin}, ${v.address}, ${v.city}, ${v.state}, ${v.pincode}, ${v.purpose}, ${v.product}, ${v.est},
        ${discussion}, ${v.outcome}, ${v.due}, ${v.ts}, ${v.lat}, ${v.lng}, ${v.acc}, ${lead.id}, ${actId}, ${made}, ${v.by}, ${me.email}) RETURNING id`;
    await sql`UPDATE crm_visits SET contractor_contact = ${v.cc}, contractor_phone = ${v.cph}, contractor_email = ${v.cem}, contractor_gstin = ${v.cg}, site_address = ${v.site} WHERE id = ${id}`;
    await sql`UPDATE crm_visits SET contractor = ${v.contractor}, customer_type = ${v.ctype}, card_code = COALESCE(${v.card}, card_code) WHERE id = ${id}`;
    if (v.card) await sql`UPDATE crm_leads SET card_code = COALESCE(card_code, ${v.card}) WHERE id = ${lead.id}`;
    await audit(me.email, 'visit_save', { id, kind, lead: lead.id, new_lead: made });
    return send(res, 200, { ok: true, id, lead_id: lead.id, new_lead: made, lead_company: lead.company });
  }
  if (b.action === 'visit_files') {   // files attached to one field visit (kept on the lead, tagged with the visit)
    const rows = Number(b.id) ? await sql`SELECT id, name, size, content_type, uploaded_by, created_at FROM crm_files WHERE kind = 'lead' AND doc_type = ${'visit:' + Number(b.id)} ORDER BY created_at` : [];
    return send(res, 200, { rows, storage: { ready: blobReady(), mode: blobMode(), access: blobAccess() } });
  }
  if (b.action === 'visit_ocr') {   // photo of a visiting card / letterhead / board / document → the visit form's fields
    if (!canEdit(me)) return send(res, 403, { error: 'You have view-only access' });
    const key = process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY;
    if (!key) return send(res, 400, { error: 'ANTHROPIC_API_KEY is not set in Vercel — needed to read photos' });
    const type = String(b.type || ''), data = String(b.data || '');
    if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(type)) return send(res, 400, { error: 'Only a photo (JPG/PNG) or a PDF can be read' });
    if (!data || data.length > 4.2e6) return send(res, 400, { error: 'The file is too large to read — take the photo again or use a smaller PDF' });
    const block = type === 'application/pdf' ? { type: 'document', source: { type: 'base64', media_type: type, data } } : { type: 'image', source: { type: 'base64', media_type: type, data } };
    const S = { type: 'string' };
    const TOOL = { name: 'visit_details', description: 'Details read from the photo or document', input_schema: { type: 'object', properties: {
      doc_kind: { type: 'string', description: 'visiting_card | letterhead | name_board | purchase_order | enquiry | drawing | other' },
      company: S, contact: { type: 'string', description: 'person name' }, designation: S, phone: { type: 'string', description: 'best mobile number, 10 digits if Indian' },
      other_phones: S, email: S, address: { type: 'string', description: 'full address in one line, with city and pincode' }, gstin: S, website: S,
      requirement: { type: 'string', description: 'any material / steel requirement written on it (sizes, grades, quantities), else empty' } } } };
    const { r, d } = await claudeMessages(key, { model: process.env.VISIT_OCR_MODEL || process.env.QUOTE_AI_MODEL || 'claude-sonnet-5-5', max_tokens: 1000,
      tools: [TOOL], tool_choice: { type: 'tool', name: TOOL.name },
      system: 'You read photos taken by steel salespeople on customer visits in India: visiting cards, letterheads, company name boards, purchase orders, enquiry lists. Copy text exactly as printed; never guess. Leave a field empty if it is not there.',
      messages: [{ role: 'user', content: [block, { type: 'text', text: 'Read the company and contact details from this.' }] }] }, 60000);
    if (!r.ok) return send(res, 502, { error: `Could not read the photo (Claude ${r.status}${d?.error?.message ? ': ' + d.error.message : ''})` });
    const x = (d.content || []).find(c => c.type === 'tool_use')?.input || {};
    const out = {}; for (const k of ['doc_kind', 'company', 'contact', 'designation', 'other_phones', 'email', 'address', 'gstin', 'website', 'requirement']) out[k] = clean(x[k], k === 'requirement' ? 1000 : 300);
    out.phone = phoneDigits(x.phone) || ''; out.email = out.email.toLowerCase(); out.gstin = out.gstin.toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (!Object.entries(out).some(([k, v]) => k !== 'doc_kind' && v)) return send(res, 200, { ok: false, error: 'No details could be read — take a clearer, closer photo' });
    return send(res, 200, { ok: true, details: out });
  }
  if (b.action === 'visit_delete') {
    if (!isAdmin(me)) return send(res, 403, { error: 'Only an admin can delete a visit' });
    const [x] = await sql`DELETE FROM crm_visits WHERE id = ${Number(b.id)} RETURNING activity_id`;
    if (x?.activity_id) await sql`DELETE FROM crm_activities WHERE id = ${x.activity_id}`;
    return send(res, 200, { ok: true });
  }
  /* ---------- Quotations sent outside the CRM (admin only) ---------- */
  /* ---------- Mail history (admin): one-time scan of info@ for a past period → enquiries quoted / regretted by mail ---------- */
  if (['hist_status', 'hist_start', 'hist_run', 'hist_pause', 'hist_report', 'hist_sales'].includes(b.action)) {
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    if (b.action === 'hist_start') {
      const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
      if (!ok(b.from) || !ok(b.to) || b.from > b.to) throw fail(400, 'Pick a valid From and To date');
      await histStart(sql, { from: b.from, to: b.to, by: me.email }); await audit(me.email, 'hist_start', { from: b.from, to: b.to });
    }
    if (b.action === 'hist_pause') await sql`UPDATE crm_mail_hist_run SET paused = ${!!b.paused} WHERE id = 1`;
    if (b.action === 'hist_run') return send(res, 200, { tick: await histTick({ budgetMs: 80000 }), ...(await histStatus(sql)) });
    if (b.action === 'hist_report') return send(res, 200, await histReport(sql));
    if (b.action === 'hist_sales') return send(res, 200, await histSales(sql, { from: clean(b.from, 10) || '2026-01-01', to: clean(b.to, 10) || '2026-12-31', days: Math.min(180, Math.max(7, Number(b.days) || 60)) }));
    return send(res, 200, await histStatus(sql));
  }
  if (b.action === 'outside_list') {
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    // default: from 1 Dec 2026, when the team started using the CRM (OUTSIDE_FROM to change)
    const START = process.env.OUTSIDE_FROM || '2026-12-01';
    const from = dateOrNull(b.from) || START, to = dateOrNull(b.to) || new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
    // a mail found in info@ (no single owner) is put against the salesperson behind it: the CRM quotation's owner, else the owner of
    // that customer's latest enquiry / lead (by the address it was sent to); attributed = true marks those
    const rows = await sql`SELECT o.*, o.amount::float AS amount, q.ref AS crm_quote_ref,
        COALESCE(o.staff, o.signer, q.owner_email,   -- the name in the mail's sign-off first (shared info@ box), then the quotation / enquiry / lead owner

          (SELECT e.owner_email FROM crm_enquiries e WHERE e.owner_email IS NOT NULL AND lower(e.email) = ANY(string_to_array(lower(replace(o.to_addrs, ' ', '')), ',')) ORDER BY e.created_at DESC LIMIT 1),
          (SELECT l.owner_email FROM crm_leads l WHERE l.owner_email IS NOT NULL AND lower(l.email) = ANY(string_to_array(lower(replace(o.to_addrs, ' ', '')), ',')) ORDER BY l.updated_at DESC LIMIT 1)) AS who,
        o.staff IS NULL AS via_info, oe.id AS open_enq_id, oe.ref AS open_enq_ref
      FROM crm_outside_quotes o LEFT JOIN crm_quotes q ON q.id = o.crm_quote_id
      LEFT JOIN LATERAL (SELECT e.id, e.ref FROM crm_enquiries e WHERE e.status = 'received' AND (
          lower(e.email) = ANY(string_to_array(lower(replace(o.to_addrs, ' ', '')), ','))
          OR (o.card_code IS NOT NULL AND e.card_code = o.card_code)
          OR (length(split_part(lower(COALESCE(o.customer, '')), ' ', 1)) >= 4 AND lower(e.company) LIKE split_part(lower(o.customer), ' ', 1) || '%'))
        ORDER BY e.created_at DESC LIMIT 1) oe ON true
      WHERE (o.sent_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date ORDER BY o.sent_at DESC LIMIT 1000`;
    // quotations the CRM itself sent by email in the same period, per salesperson (for the comparison)
    const via = await sql`SELECT lower(q.owner_email) AS staff, count(DISTINCT q.id)::int AS n FROM crm_quotes q, jsonb_array_elements(q.sent_log) e
      WHERE e->>'ok' = 'true' AND (e->>'at')::timestamptz AT TIME ZONE 'Asia/Kolkata' BETWEEN ${from}::date AND ${to}::date + 1 GROUP BY 1`;
    const boxes = await sql`SELECT * FROM crm_outside_scan ORDER BY ok, mailbox`;
    // per salesperson in the same period: enquiries they own, quotations they made
    const enq = await sql`SELECT lower(owner_email) AS staff, count(*)::int AS n FROM crm_enquiries WHERE enq_date BETWEEN ${from}::date AND ${to}::date AND owner_email IS NOT NULL GROUP BY 1`;
    // quotations: each quotation once (its revisions R1, R2… counted separately), proforma invoices separately
    const made = await sql`SELECT lower(owner_email) AS staff,
        count(DISTINCT regexp_replace(upper(ref), '-R[0-9]+$', '')) FILTER (WHERE COALESCE(doc_type, 'quote') <> 'proforma')::int AS n,
        (count(*) FILTER (WHERE COALESCE(doc_type, 'quote') <> 'proforma') - count(DISTINCT regexp_replace(upper(ref), '-R[0-9]+$', '')) FILTER (WHERE COALESCE(doc_type, 'quote') <> 'proforma'))::int AS revs,
        count(*) FILTER (WHERE doc_type = 'proforma')::int AS pi
      FROM crm_quotes WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN ${from}::date AND ${to}::date AND owner_email IS NOT NULL GROUP BY 1`;
    const staff = await sql`SELECT id, COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name, role, email, mailbox FROM crm_users WHERE active AND role NOT IN ('viewer') ORDER BY name`;
    return send(res, 200, { rows, via, boxes, enq, made, staff, from, to });
  }
  if (b.action === 'outside_scan') {
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    return send(res, 200, { ok: true, ...(await runOutsideScan({ budgetMs: 90000 })) });
  }
  if (b.action === 'outside_mailbox') {   // a salesperson's own Outlook address (for people who sign in with their employee code)
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    const mb = clean(b.mailbox, 160).toLowerCase();
    if (mb && !/^[^@\s]+@(bharatsteels\.in|metfraa\.com|crayonroofings\.com|thebharatsteelgroup\.com)$/.test(mb)) return send(res, 400, { error: 'Enter the person\'s company mailbox (…@bharatsteels.in)' });
    await sql`UPDATE crm_users SET mailbox = ${mb || null} WHERE id = ${Number(b.id)}`;
    return send(res, 200, { ok: true });
  }
  if (b.action === 'outside_enq_quoted') {   // admin: a quotation sent by mail outside the CRM → mark the customer's open enquiry "Quote shared"
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    const [o] = await sql`SELECT o.*, u.name AS who FROM crm_outside_quotes o
      LEFT JOIN crm_users u ON COALESCE(u.email, 'emp:' || lower(u.emp_code), 'uid:' || u.id) = COALESCE(o.staff, o.signer) WHERE o.id = ${Number(b.id)}`;
    if (!o) throw fail(404, 'Mail not found');
    const n = await markOutsideQuoted(sql, o, Number(b.enquiry_id), me.name || me.email);
    if (!n) throw fail(400, 'That enquiry is no longer at "Enquiry received"');
    await sql`UPDATE crm_outside_quotes SET status = 'reviewed', reviewed_by = ${me.email}, reviewed_at = now() WHERE id = ${o.id}`;
    return send(res, 200, { ok: true });
  }
  if (b.action === 'outside_mark') {
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    const status = ['new', 'reviewed', 'not_quote'].includes(b.status) ? b.status : 'reviewed';
    await sql`UPDATE crm_outside_quotes SET status = ${status}, note = COALESCE(${cleanMulti(b.note, 500) || null}, note), reviewed_by = ${me.email}, reviewed_at = now() WHERE id = ${Number(b.id)}`;
    return send(res, 200, { ok: true });
  }
  if (b.action === 'staff') {   // people to assign work to
    const rows = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS email, name, role FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') ORDER BY name, email`;
    return send(res, 200, { rows });
  }


  /* ---------- Mail: customer data sheets built from info@bharatsteels.in ---------- */
  if (b.action === 'mail_overview') {
    const status = await mailStatus(sql);
    const [k] = await sql`SELECT COUNT(*)::int AS mails, COUNT(*) FILTER (WHERE status = 'skipped')::int AS skipped, COUNT(*) FILTER (WHERE is_customer)::int AS customer_mails,
        COUNT(*) FILTER (WHERE status = 'error')::int AS errors, COALESCE(SUM(tokens), 0)::int AS tokens,
        COUNT(*) FILTER (WHERE is_customer AND received_at > now() - interval '30 days')::int AS customer30, MIN(received_at) AS oldest, MAX(received_at) AS newest FROM crm_mail`;
    const parties = await sql`SELECT p.id, p.company, p.contact, p.designation, p.mobile, p.phone, p.email, p.city, p.state, p.gstin, p.segment, p.products, p.last_summary, p.last_category,
        p.sap_status, p.card_code, p.match_basis, p.suggest_code, p.lead_id, p.via_portal, p.mails, p.first_at, p.last_at, c.name AS sap_name, s.name AS suggest_name, l.stage AS lead_stage,
        p.regret, p.quote_id, q.ref AS quote_ref, q.status AS quote_status,
        ARRAY(SELECT DISTINCT COALESCE(lower(m.mailbox), '') FROM crm_mail m WHERE m.party_id = p.id) AS boxes
      FROM crm_mail_party p LEFT JOIN crm_customers c ON c.card_code = p.card_code LEFT JOIN crm_customers s ON s.card_code = p.suggest_code LEFT JOIN crm_leads l ON l.id = p.lead_id LEFT JOIN crm_quotes q ON q.id = p.quote_id
      ORDER BY p.last_at DESC NULLS LAST LIMIT 3000`;
    const cats = await sql`SELECT COALESCE(category, 'skipped: ' || COALESCE(reason, '')) AS k, COUNT(*)::int AS n FROM crm_mail WHERE status <> 'error' GROUP BY 1 ORDER BY 2 DESC`;
    const [po] = await sql`SELECT COUNT(*)::int AS n FROM crm_mail WHERE category = 'customer_order'`;
    const [en] = await sql`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE m.received_at > now() - interval '30 days')::int AS n30,
        COUNT(*) FILTER (WHERE (m.received_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS today,
        COUNT(*) FILTER (WHERE m.received_at > now() - interval '30 days' AND p.sap_status IN ('new', 'possible'))::int AS new30,
        (SELECT COUNT(*)::int FROM crm_mail WHERE category = 'customer_order' AND received_at > now() - interval '30 days') AS po30
      FROM crm_mail m LEFT JOIN crm_mail_party p ON p.id = m.party_id WHERE m.category = 'customer_enquiry' AND COALESCE(p.sap_status, '') <> 'ignored'`;
    const [sp] = await sql`SELECT COUNT(*)::int AS n FROM crm_mail WHERE category IN ('spam', 'marketing_or_spam') AND received_at > now() - interval '120 days'`;
    return send(res, 200, { status, k, parties, cats, po: po.n, enq: en, spam: sp.n });
  }
  if (b.action === 'mail_party') {
    const [p] = await sql`SELECT p.*, c.name AS sap_name, s.name AS suggest_name, q.ref AS quote_ref, q.status AS quote_status FROM crm_mail_party p LEFT JOIN crm_customers c ON c.card_code = p.card_code
      LEFT JOIN crm_customers s ON s.card_code = p.suggest_code LEFT JOIN crm_quotes q ON q.id = p.quote_id WHERE p.id = ${Number(b.id)}`;
    if (!p) throw fail(404, 'Not found');
    const mails = await sql`SELECT id, received_at, from_email, from_name, subject, category, extracted->>'summary' AS summary, extracted->>'action_needed' AS action_needed,
        extracted->'products' AS products, extracted->'documents_seen' AS docs, attachments, snippet FROM crm_mail WHERE party_id = ${p.id} ORDER BY received_at DESC LIMIT 100`;
    return send(res, 200, { party: p, mails, mailbox: (await mailStatus(sql)).mailbox });
  }
  if (b.action === 'mail_po' || b.action === 'mail_enq') {   // per-mail lists: customer_order (PO received) / customer_enquiry (Enquiries, new + existing customers)
    const q = clean(b.q, 80), cat = b.action === 'mail_enq' ? 'customer_enquiry' : 'customer_order';
    const rows = await sql`SELECT m.id, m.received_at, m.from_email, m.from_name, m.subject, m.attachments, m.party_id, m.card_code, m.mailbox,
        m.extracted->>'summary' AS summary, m.extracted->'products' AS products, m.extracted->'documents_seen' AS docs, m.extracted->>'action_needed' AS action_needed,
        m.extracted->>'via_portal' AS via_portal, m.extracted->>'city' AS city,
        p.company, p.contact, p.mobile, p.phone, p.sap_status, p.match_basis, p.suggest_code, p.regret, p.lead_id, p.enquiry_id, p.quote_id, qt.status AS quote_status,
        c.name AS sap_name, e.ref AS enquiry_ref, e.status AS enquiry_status, qt.ref AS quote_ref
      FROM crm_mail m LEFT JOIN crm_mail_party p ON p.id = m.party_id LEFT JOIN crm_customers c ON c.card_code = COALESCE(m.card_code, p.card_code)
        LEFT JOIN crm_enquiries e ON e.id = p.enquiry_id LEFT JOIN crm_quotes qt ON qt.id = p.quote_id
      WHERE m.category = ${cat} AND COALESCE(p.sap_status, '') <> 'ignored' AND (${q} = '' OR m.from_email ILIKE ${'%' + q + '%'} OR m.subject ILIKE ${'%' + q + '%'} OR p.company ILIKE ${'%' + q + '%'} OR c.name ILIKE ${'%' + q + '%'})
      ORDER BY m.received_at DESC LIMIT 500`;
    // each mail row shows its own enquiry / quotation (not just the company's latest one)
    const em = await enqForMails(sql, rows.map(r => ({ id: r.id, from_email: r.from_email, subject: r.subject, card_code: r.card_code })));
    const ids = rows.map(r => String(r.id)), eids = [...new Set([...em.values()].map(e => e.id))];
    const qs = rows.length ? await sql`SELECT id, ref, status, mail_id, enquiry_id FROM crm_quotes WHERE mail_id = ANY(${ids}) OR enquiry_id = ANY(${eids}) ORDER BY id DESC` : [];
    for (const r of rows) {
      const e = em.get(String(r.id));
      if (e) { r.enquiry_id = e.id; r.enquiry_ref = e.ref; r.enquiry_status = e.status; }
      const q = qs.find(q => q.mail_id === String(r.id)) || (e && qs.find(q => q.enquiry_id === e.id));
      if (q) { r.quote_id = q.id; r.quote_ref = q.ref; r.quote_status = q.status; }
      else if (r.quote_id && e) { r.quote_id = null; r.quote_ref = null; r.quote_status = null; }   // the company's quotation is for another of its requests
    }
    // Notes (Jan 2027): a mail row shows its enquiry's note; a mail without an enquiry keeps a note of its own
    await qnSchema(sql);
    const nk = rows.length ? await sql`SELECT kind, rkey, left(note, 160) AS note FROM crm_row_notes WHERE (kind = 'mail' AND rkey = ANY(${ids}))
      OR (kind = 'enq' AND rkey = ANY(${rows.filter(r => r.enquiry_id).map(r => String(r.enquiry_id))}))` : [];
    const nm = new Map(nk.map(n => [n.kind + ':' + n.rkey, n.note]));
    for (const r of rows) r.note_text = (r.enquiry_id && nm.get('enq:' + r.enquiry_id)) || nm.get('mail:' + r.id) || null;
    return send(res, 200, { rows });
  }
  /* ---------------- spam ---------------- */
  if (b.action === 'mail_spam_list') {
    const rows = await sql`SELECT m.id, m.received_at, m.from_email, m.from_name, m.subject, m.reason, m.category, m.mailbox, m.extracted->>'summary' AS summary, m.snippet,
        (SELECT addr FROM crm_mail_spam s WHERE s.addr = m.from_email OR s.addr = '@' || split_part(m.from_email, '@', 2) LIMIT 1) AS blocked
      FROM crm_mail m WHERE m.category IN ('spam', 'marketing_or_spam') AND m.received_at > now() - interval '120 days' ORDER BY m.received_at DESC LIMIT 400`;
    const blocked = await sql`SELECT addr, by_email, at FROM crm_mail_spam ORDER BY at DESC`;
    return send(res, 200, { rows, blocked });
  }
  if (b.action === 'mail_spam_sweep') {   // check earlier mails for spam now (also runs a batch after every mail check)
    if (!isAdmin(me)) throw fail(403, 'Admins only');
    return send(res, 200, await spamSweep(sql, { batches: 3 }));
  }
  if (b.action === 'mail_spam') {   // { id, spam: true|false, block: 'email' | 'domain' | '' }
    if (!canEdit(me)) throw fail(403, 'View-only access');
    const [m] = await sql`SELECT id, from_email, party_id, category FROM crm_mail WHERE id = ${String(b.id)}`;
    if (!m) return send(res, 404, { error: 'Mail not found' });
    const em = String(m.from_email || '').toLowerCase(), dom = em.split('@')[1] || '';
    const PUBLIC = /^(gmail|googlemail|yahoo|ymail|rediffmail|hotmail|outlook|live|msn|icloud|aol|zoho|proton(mail)?|gmx|mail)\./i;
    if (b.spam) {
      let blockedAs = null;
      if (b.block === 'domain' && dom && !PUBLIC.test(dom)) blockedAs = '@' + dom; else if (b.block && em) blockedAs = em;
      if (blockedAs) await sql`INSERT INTO crm_mail_spam (addr, by_email) VALUES (${blockedAs}, ${me.email}) ON CONFLICT (addr) DO NOTHING`;
      const undone = await markSpam(sql, m, { by: me.email, reason: 'marked spam by ' + (me.name || me.email) });
      await audit(me.email, 'mail_spam', { id: m.id, blockedAs });
      return send(res, 200, { ok: true, blocked: blockedAs, undone });
    }
    // not spam: unblock the sender and let Claude read the mail again
    await sql`DELETE FROM crm_mail_spam WHERE addr = ${em} OR addr = ${'@' + dom}`;
    if (m.party_id) await sql`UPDATE crm_mail_party SET sap_status = CASE WHEN card_code IS NOT NULL THEN 'existing' ELSE 'new' END WHERE id = ${m.party_id} AND sap_status = 'ignored'`;
    let x = null; try { x = await rereadMail(m.id); } catch (e) { await sql`UPDATE crm_mail SET category = NULL, reason = 'not spam — read again on the next run', status = 'error', tries = 0 WHERE id = ${m.id}`; }
    await audit(me.email, 'mail_not_spam', { id: m.id });
    return send(res, 200, { ok: true, reread: x });
  }
  if (b.action === 'mail_log') {
    const f = String(b.filter || 'all');
    const rows = await sql`SELECT id, received_at, from_email, from_name, subject, status, reason, category, is_customer, extracted->>'summary' AS summary, party_id, card_code, mailbox
      FROM crm_mail WHERE (${f} = 'all' OR (${f} = 'skipped' AND status = 'skipped') OR (${f} = 'read' AND status = 'done' AND NOT is_customer)
        OR (${f} = 'customer' AND is_customer) OR (${f} = 'error' AND status = 'error'))
        AND (${clean(b.q, 80)} = '' OR from_email ILIKE ${'%' + clean(b.q, 80) + '%'} OR subject ILIKE ${'%' + clean(b.q, 80) + '%'})
      ORDER BY received_at DESC LIMIT 500`;
    return send(res, 200, { rows });
  }


  // Delivery log tabs: which kind of message each log row is (kind is the label written by logMsg; emails fall back on their subject)
  const MSG_GRP = `CASE WHEN kind IN ('Enquiry regret', 'Regret alert (staff)', 'Regret to customer') OR (via = 'email' AND subject ~* 'regret') THEN 'regret'
      WHEN kind IN ('Lead transfer / alert', 'Enquiry transfer / assigned', 'Lead / enquiry') THEN 'lead'
      WHEN kind = 'Follow-up reminder' THEN 'fu'
      WHEN kind IN ('Quotation / Proforma', 'Quotation') OR (via = 'email' AND subject ~* '(quotation|proforma|QT-[0-9]{2}-|PI-[0-9]{2}-)') THEN 'quote'
      WHEN kind = 'Ledger form' OR (via = 'email' AND subject ~* 'ledger') THEN 'kyc'
      WHEN kind = 'Payment reminder' THEN 'ar'
      WHEN kind = 'Feedback' THEN 'fb'
      WHEN via = 'email' AND subject ~* '(regret|enquiry|ENQ-[0-9]{2}-)' THEN 'lead'
      ELSE 'other' END`;
  /* ---------- WhatsApp / email: setup status, test send, log (Ledger forms, Receivables, Feedback) ---------- */
  if (b.action === 'delivery_log') {   // every WhatsApp / email the CRM sent, with its delivery status; b.group = one tab (see MSG_GRP)
    const q = clean(b.q, 80), via = ['whatsapp', 'email'].includes(b.via) ? b.via : null, st = clean(b.status, 20) || null;
    const grp = ['lead', 'regret', 'fu', 'quote', 'kyc', 'ar', 'fb', 'other'].includes(b.group) ? b.group : null;
    const MOB = `right(regexp_replace(u.mobile, '\\D', '', 'g'), 10) = right(regexp_replace(l.to_addr, '\\D', '', 'g'), 10) AND length(regexp_replace(COALESCE(u.mobile, ''), '\\D', '', 'g')) >= 10`;
    const rows = await sql.query(`SELECT id, at, via, kind, to_addr, subject, ok, status, status_at, detail, ${MSG_GRP} AS grp,
        (SELECT u.name FROM crm_users u WHERE l.via = 'whatsapp' AND ${MOB} LIMIT 1) AS staff
      FROM crm_msg_log l
      WHERE ($1::text IS NULL OR via = $1) AND ($2::text IS NULL OR status = $2) AND ($3::text IS NULL OR ${MSG_GRP} = $3)
        AND ($4 = '' OR to_addr ILIKE $5 OR subject ILIKE $5 OR kind ILIKE $5 OR EXISTS (SELECT 1 FROM crm_users u WHERE u.name ILIKE $5 AND ${MOB}))
      ORDER BY id DESC LIMIT 500`, [via, st, grp, q, '%' + q + '%']);
    const [c] = await sql.query(`SELECT count(*) FILTER (WHERE at > now() - interval '7 days')::int AS week,
      count(*) FILTER (WHERE at > now() - interval '7 days' AND status IN ('failed', 'bounced'))::int AS bad,
      count(*) FILTER (WHERE at > now() - interval '7 days' AND status IN ('delivered', 'read', 'replied'))::int AS delivered FROM crm_msg_log l WHERE ($1::text IS NULL OR ${MSG_GRP} = $1)`, [grp]);
    const tabs = Object.fromEntries((await sql.query(`SELECT ${MSG_GRP} AS g, count(*)::int AS n,
        count(*) FILTER (WHERE status IN ('failed', 'bounced') AND at > now() - interval '7 days')::int AS bad FROM crm_msg_log l GROUP BY 1`)).map(r => [r.g, { n: r.n, bad: r.bad }]));
    return send(res, 200, { rows, counts: c, tabs });
  }
  if (b.action === 'msg_log') {
    const kind = ['kyc', 'ar', 'feedback'].includes(b.kind) ? b.kind : 'kyc';
    const E = (k, d) => String(process.env[k] || d).trim();
    const setup = {
      whatsapp: whatsappReady(), email: emailReady(), from: E('SMTP_FROM', 'info@bharatsteels.in'),
      wati: (E('WATI_BASE_URL', '').match(/^https?:\/\/[^/]+/) || [''])[0],
      template: kind === 'kyc' ? E('WATI_KYC_TEMPLATE', 'bsc_ledger_form_8') : kind === 'ar' ? E('WATI_AR_TEMPLATE', 'bsc_payment_reminder') : E('WATI_FEEDBACK_TEMPLATE', 'bsc_feedback_request'),
      params: kind === 'kyc' ? ['name', 'company'] : kind === 'ar' ? ['company', 'amount', 'bills'] : ['company', 'invoice', 'link']
    };
    const tests = (await sql`SELECT who, detail, at FROM crm_audit WHERE action = 'test_send' AND detail->>'kind' = ${kind} ORDER BY at DESC LIMIT 30`)
      .flatMap(t => (t.detail.results || []).map(r => ({ at: t.at, by: t.who, company: 'TEST', to: r.to, via: r.via, ok: r.ok, message: r.message, test: true })));
    let real = [];
    if (kind === 'kyc') {
      real = (await sql`SELECT k.company, x.value AS s FROM crm_kyc k, jsonb_array_elements(COALESCE(k.data->'_sent', '[]'::jsonb)) x
          ORDER BY (x.value->>'at') DESC LIMIT 100`).map(r => ({ at: r.s.at, by: r.s.by, company: r.company, via: r.s.via, ok: r.s.ok, message: r.s.message }));
    } else {
      const rows = kind === 'ar'
        ? await sql`SELECT company, phone, email, wa_ok, email_ok, detail, sent_by, sent_at FROM crm_ar_reminders ORDER BY sent_at DESC LIMIT 60`
        : await sql`SELECT company, phone, email, wa_ok, email_ok, detail, sent_by, sent_at FROM crm_fb_requests ORDER BY sent_at DESC LIMIT 60`;
      real = rows.flatMap(r => [r.wa_ok != null && { at: r.sent_at, by: r.sent_by, company: r.company, to: r.phone, via: 'whatsapp', ok: r.wa_ok, message: r.detail?.wa },
        r.email_ok != null && { at: r.sent_at, by: r.sent_by, company: r.company, to: r.email, via: 'email', ok: r.email_ok, message: r.detail?.email }].filter(Boolean));
    }
    const log = [...tests, ...real].sort((a, b2) => new Date(b2.at) - new Date(a.at)).slice(0, 150);
    return send(res, 200, { setup, log });
  }


  /* ---------- Enquiries (purchase requests) ---------- */
  if (b.action === 'sap_check') {   // live check while filling a lead / enquiry form
    const r = await sapCheck(sql, { company: clean(b.company, 200), gstin: clean(b.gstin, 15).toUpperCase(), phone: b.phone, email: b.email, city: clean(b.city, 80), pincode: b.pincode });
    const g = clean(b.gstin, 15).toUpperCase(), digits = phoneDigits(b.phone).slice(-10), nm = clean(b.company, 200).toLowerCase();
    const dup = (g || digits || nm) ? await sql`SELECT id, ref, company, status, enq_date, owner_email FROM crm_enquiries
        WHERE id <> ${Number(b.id) || 0} AND status IN ('received', 'quoted') AND enq_date > CURRENT_DATE - 90
          AND ((${g} <> '' AND gstin = ${g}) OR (${digits} <> '' AND right(phone, 10) = ${digits}) OR (${nm} <> '' AND lower(company) = ${nm}))
        ORDER BY enq_date DESC LIMIT 5` : [];
    const leads = (g || digits || nm) ? await sql`SELECT id, company, stage FROM crm_leads WHERE id <> ${Number(b.lead_id) || 0}
        AND ((${g} <> '' AND gstin = ${g}) OR (${digits} <> '' AND right(phone, 10) = ${digits}) OR (${nm} <> '' AND lower(company) = ${nm})) LIMIT 5` : [];
    return send(res, 200, { ...r, open_enquiries: dup, leads });
  }
  // Enquiry master: every enquiry in the period with its medium, source, owner, stage, latest quotation and the SAP sales order it became
  if (b.action === 'enq_master') {
    const ist = n => new Date(Date.now() + 330 * 6e4 - n * 864e5).toISOString().slice(0, 10);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : ist(90), to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to : ist(0);
    const rows = await sql`SELECT e.id, e.ref, e.enq_date, e.created_at, e.company, e.city, e.source, e.source_detail, e.created_by, e.owner_email, e.status, e.lost_reason, e.reject_note,
        e.total_qty::float AS total_qty, e.quote_value::float AS quote_value, e.order_at, e.card_code, e.sap_status, e.lead_id, l.channel AS lead_channel,
        q.id AS quote_id, q.ref AS quote_ref, q.status AS quote_status, q.total::float AS quote_total, q.quote_date, q.so_num, q.so_date, q.so_total::float AS so_total, q.so_match,
        (SELECT COUNT(*)::int FROM crm_quotes x WHERE x.enquiry_id = e.id AND x.status NOT IN ('draft', 'superseded')) AS n_quotes
      FROM crm_enquiries e LEFT JOIN crm_leads l ON l.id = e.lead_id
      LEFT JOIN LATERAL (SELECT * FROM crm_quotes x WHERE x.enquiry_id = e.id AND x.status <> 'superseded'
        ORDER BY (x.so_entry IS NOT NULL) DESC, (x.status <> 'draft') DESC, x.id DESC LIMIT 1) q ON true
      WHERE e.enq_date BETWEEN ${from} AND ${to} AND e.broker IS NULL ORDER BY e.enq_date DESC, e.id DESC LIMIT 5000`;
    const [w] = await sql`SELECT COUNT(*)::int AS n FROM crm_leads WHERE review = 'pending'`;
    const [so] = await sql`SELECT MAX(updated_at) AS at, COUNT(*)::int AS n FROM crm_sap_so`;
    return send(res, 200, { from, to, rows, pendingLeads: w.n, so });
  }
  if (b.action === 'enq_list') {
    await qnSchema(sql);
    const rows = await sql`SELECT e.id, e.ref, e.enq_date, e.company, e.contact, e.phone, e.email, e.city, e.state, e.gstin, e.source, e.items, e.total_qty::float AS total_qty,
        e.required_by, e.status, e.quote_value::float AS quote_value, e.lost_reason, e.reject_note, e.po_ref, e.order_at, e.bp_at, e.owner_email, e.card_code, e.sap_status, e.match_basis, e.suggest_code, e.lead_id,
        e.created_by, e.created_at, e.updated_at, jsonb_array_length(e.transfers) AS transfers, COALESCE(e.transfers->0->>'from', e.owner_email) AS first_owner,
        COALESCE(c.name, s2.name) AS sap_name,
        (SELECT MIN(COALESCE(a.follow_up_ts, (a.follow_up_at + time '09:30') AT TIME ZONE 'Asia/Kolkata')) FROM crm_activities a WHERE a.enquiry_id = e.id AND NOT a.done AND a.follow_up_at IS NOT NULL) AS next_follow,
        (SELECT MAX(a.created_at) FROM crm_activities a WHERE a.enquiry_id = e.id) AS last_activity,
        (SELECT COALESCE(m.mailbox, 'main') FROM crm_mail m JOIN crm_mail_party mp ON mp.id = m.party_id WHERE mp.enquiry_id = e.id ORDER BY m.received_at LIMIT 1) AS mailbox,
        (SELECT MAX((x->>'at')::timestamptz) FROM jsonb_array_elements(COALESCE(e.stage_log, '[]'::jsonb)) x WHERE x->>'status' = 'quoted') AS quoted_at,
        (SELECT MAX(m.received_at) FROM crm_mail m JOIN crm_mail_party mp ON mp.id = m.party_id WHERE mp.enquiry_id = e.id AND m.received_at <= e.created_at + interval '5 minutes') AS mail_at,
        EXISTS (SELECT 1 FROM crm_row_notes n WHERE n.kind = 'enq' AND n.rkey = e.id::text) AS has_note,
        (SELECT left(n.note, 160) FROM crm_row_notes n WHERE n.kind = 'enq' AND n.rkey = e.id::text) AS note_text
      FROM crm_enquiries e LEFT JOIN crm_customers c ON c.card_code = e.card_code LEFT JOIN crm_customers s2 ON s2.card_code = e.suggest_code
      WHERE ${bk}::text IS NULL OR e.broker = ${bk}
      ORDER BY e.enq_date DESC, e.id DESC LIMIT 3000`;
    const mainBox = mailReady().mailbox; rows.forEach(r => { if (r.mailbox === 'main') r.mailbox = mainBox; });
    return send(res, 200, { rows, statuses: ENQ_STATUS, pick: ENQ_PICK, sources: ENQ_SOURCES, rejectReasons: (await loadConfig()).rejectReasons });
  }
  if (b.action === 'enq_get') {
    const [e] = await sql`SELECT e.*, e.total_qty::float AS total_qty, e.quote_value::float AS quote_value, COALESCE(c.name, s2.name) AS sap_name
      FROM crm_enquiries e LEFT JOIN crm_customers c ON c.card_code = e.card_code LEFT JOIN crm_customers s2 ON s2.card_code = e.suggest_code WHERE e.id = ${Number(b.id)}`;
    if (!e) throw fail(404, 'Enquiry not found');
    const acts = await sql`SELECT * FROM crm_activities WHERE enquiry_id = ${e.id} ORDER BY created_at DESC`;
    // forwarded by the online-leads validator (Vijayalakshmi) → its regret mail copies sales@bharatsteels.in
    const [fw] = e.lead_id ? await sql`SELECT who FROM crm_lead_log WHERE lead_id = ${e.lead_id} AND action = 'forward' ORDER BY at DESC LIMIT 1` : [];
    e.validated_by = fw?.who || null;
    return send(res, 200, { enquiry: e, activities: acts });
  }

  /* ---------------- Quotations (read) ---------------- */
  if (b.action === 'item_search') return send(res, 200, { items: await searchItems(b.q, 25) });
  /* ---------- Stock-Check: SAP stock (in stock / reserved / free) with the last quoted and last sold rate ---------- */
  if (b.action === 'stock_search') {
    const [u] = await sql`SELECT MAX(updated_at) AS at FROM crm_items WHERE in_sap`;
    return send(res, 200, { types: STOCK_TYPES, as_of: u?.at || null, items: await stockSearch({ q: clean(b.q, 120), type: clean(b.type, 20), t: b.t, w: b.w, l: b.l }) });
  }
  if (b.action === 'stock_mis') return send(res, 200, await stockMis(!!b.fresh));   // coil / plate / structural / TMT stock — the MIS portal's SAP files
  if (b.action === 'stock_check') {
    const codes = (Array.isArray(b.codes) ? b.codes : []).map(c => clean(c, 50)).filter(Boolean).slice(0, 60);
    if (!codes.length) return send(res, 200, { rows: [] });
    const items = await itemsByCode(codes);
    const qs = await sql`SELECT DISTINCT ON (l->>'item_code') l->>'item_code' AS code, (l->>'rate')::float AS rate, l->>'uom' AS uom, q.quote_date::text AS quote_date, q.ref, q.company
      FROM crm_quotes q, jsonb_array_elements(q.lines) l
      WHERE q.status NOT IN ('draft', 'superseded') AND l->>'item_code' = ANY(${codes}) AND (l->>'rate') ~ '^[0-9.]+$' AND (l->>'rate')::float > 0
      ORDER BY l->>'item_code', q.quote_date DESC, q.id DESC`;
    const lq = new Map(qs.map(r => [r.code, r]));
    const sd = new Map((await sql`SELECT item_code, last_sale::text AS d FROM crm_items WHERE item_code = ANY(${codes})`).map(r => [r.item_code, r.d]));
    const [u] = await sql`SELECT MAX(updated_at) AS at FROM crm_items WHERE in_sap`;
    const rows = codes.map(c => items.find(i => i.item_code === c)).filter(Boolean).map(i => ({ item_code: i.item_code, name: i.name, uom: i.uom,
      in_stock: i.stock, reserved: i.stock != null && i.free != null ? i.stock - i.free : null, free: i.free,
      sold: i.last_price ? { rate: i.last_price, date: sd.get(i.item_code) || null } : null,
      quoted: lq.has(i.item_code) ? { rate: lq.get(i.item_code).rate, date: lq.get(i.item_code).quote_date, ref: lq.get(i.item_code).ref, company: lq.get(i.item_code).company, uom: lq.get(i.item_code).uom } : null }));
    return send(res, 200, { rows, as_of: u?.at || null });
  }
  if (b.action === 'item_weights') {   // how SAP gives the weight (tonnage) of every item: UoM group, sales weight, user-defined fields
    const rows = await sql`SELECT item_code, name, group_name, uom, qty365::float AS qty365, data FROM crm_items WHERE in_sap AND active ORDER BY qty365 DESC NULLS LAST, name LIMIT 6000`;
    const out = rows.map(r => {
      const d = r.data || {};
      const udf = Object.fromEntries(Object.entries(d).filter(([k, v]) => /^U_/.test(k) && v !== null && v !== '' && v !== 0 && v !== '0'));
      const wt = sapWeight({ uom: r.uom, sw: d.SWeight1, swmg: d.SWght1MG, swunit: d.SWght1UnitName, uomconv: d.UomConv, uombase: d.UomBase });
      return { item_code: r.item_code, name: r.name, group: r.group_name, uom: r.uom, qty365: r.qty365, sweight: Number(d.SWeight1) || null, sweight_unit: d.SWght1UnitName || null,
        num_in_sale: Number(d.NumInSale) || null, length: Number(d.SLength1) || null, uom_base: d.UomBase || null, uom_conv: d.UomConv || null, udf, wt };
    });
    const synced = rows.some(r => r.data && ('UomConv' in r.data || 'SWght1MG' in r.data));
    return send(res, 200, { rows: out, synced });
  }
  if (b.action === 'item_match') return send(res, 200, { items: await matchItems(b.text, 5) });
  if (b.action === 'item_info') return send(res, 200, { items: await itemsByCode((Array.isArray(b.codes) ? b.codes : []).map(c => clean(c, 60)).filter(Boolean).slice(0, 100)) });
  // Conversion report: quotations sent in the period (latest revision only) → won (SAP sales order matched), accepted without an SO yet,
  // lost (rejected, or expired and no SO within the matching window) or still open — by salesperson and by month
  if (b.action === 'conversion') {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : new Date(Date.now() + 330 * 6e4 - 90 * 864e5).toISOString().slice(0, 10);
    const to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to : new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10);
    const rows = await sql`SELECT q.id, q.ref, q.company, q.owner_email, q.quote_date, q.valid_until, q.status, q.total::float AS total, q.total_qty::float AS qty,
        q.so_num, q.so_date, q.so_total::float AS so_total, q.so_match, q.reject_reason,
        CASE WHEN q.so_entry IS NOT NULL THEN 'won'
             WHEN q.status = 'accepted' THEN 'accepted'
             WHEN q.status = 'rejected' THEN 'lost'
             WHEN q.status = 'expired' AND GREATEST(q.quote_date + 45, COALESCE(q.valid_until, q.quote_date) + 30) < CURRENT_DATE THEN 'lost'
             ELSE 'open' END AS result
      FROM crm_quotes q WHERE q.status NOT IN ('draft', 'superseded') AND q.quote_date BETWEEN ${from} AND ${to} ORDER BY q.quote_date DESC, q.id DESC`;
    const so = await sql`SELECT MAX(updated_at) AS at, COUNT(*)::int AS n FROM crm_sap_so`;
    return send(res, 200, { from, to, rows, so: so[0] });
  }
  if (b.action === 'quote_list') {
    await qnSchema(sql);
    const rows = await sql`SELECT q.id, q.ref, q.base_ref, q.rev, q.doc_type, q.token, q.enquiry_id, e.ref AS enquiry_ref, q.card_code, q.company, q.contact, q.city, q.quote_date, q.valid_until,
        q.status, q.total::float AS total, q.subtotal::float AS subtotal, q.total_qty::float AS total_qty, q.owner_email, q.sent_at, q.decided_at, q.reject_reason,
        q.viewed_at, COALESCE(q.data_viewed, 0) AS views, q.sent_log, q.so_num, q.so_date, q.so_total::float AS so_total, q.so_match, jsonb_array_length(q.lines) AS n_lines, q.lines, q.created_at, q.updated_at,
        (SELECT COALESCE(a.follow_up_ts, a.follow_up_at::timestamptz) FROM crm_activities a WHERE a.quote_id = q.id AND NOT a.done ORDER BY a.id DESC LIMIT 1) AS fu_at,
        EXISTS (SELECT 1 FROM crm_row_notes n WHERE n.kind = 'quote' AND n.rkey = COALESCE(q.base_ref, q.ref)) AS has_note, q.revive_log
      FROM crm_quotes q LEFT JOIN crm_enquiries e ON e.id = q.enquiry_id
      WHERE ${bk}::text IS NULL OR e.broker = ${bk} OR EXISTS (SELECT 1 FROM crm_leads l WHERE l.id = q.lead_id AND l.broker = ${bk})
      ORDER BY q.created_at DESC LIMIT 3000`;
    // quotes entered on an enquiry by hand (no CRM quotation made for it)
    const manual = await sql`SELECT e.id AS enquiry_id, e.ref AS enquiry_ref, e.company, e.contact, e.city, e.status, e.quote_value::float AS total, e.owner_email, e.items,
        e.total_qty::float AS total_qty, e.lost_reason, e.updated_at,
        (SELECT MAX((x->>'at')::timestamptz) FROM jsonb_array_elements(COALESCE(e.stage_log, '[]'::jsonb)) x WHERE x->>'status' = 'quoted') AS quoted_at
      FROM crm_enquiries e WHERE e.quote_value > 0 AND NOT EXISTS (SELECT 1 FROM crm_quotes q WHERE q.enquiry_id = e.id) AND (${bk}::text IS NULL OR e.broker = ${bk})`;
    const [it] = await sql`SELECT COUNT(*) FILTER (WHERE in_sap AND active)::int AS n, MAX(updated_at) AS at FROM crm_items`;
    const cfg = await loadConfig();
    return send(res, 200, { rows, manual, statuses: QUOTE_STATUS, items: it, rejectReasons: cfg.rejectReasons,
      defaults: { terms: '', delivery: cfg.quote.delivery || '', payment: cfg.quote.payment || '', gst_pct: cfg.quote.gstPct, validityDays: cfg.quote.validityDays,
        chargeLabels: cfg.quote.chargeLabels, roundOff: !!cfg.quote.roundOff, make: cfg.quote.cterms?.make || '', handling: cfg.quote.cterms?.handling || '' } });
  }
  if (b.action === 'quote_get') {
    const q = await loadQuote(sql, { id: Number(b.id) });
    if (!q) return send(res, 404, { error: 'Quotation not found' });
    const revs = await sql`SELECT id, ref, doc_type, status, total::float AS total, created_at FROM crm_quotes WHERE base_ref = ${q.base_ref} ORDER BY rev`;
    delete q.token_hidden;
    const [fu] = await sql`SELECT id, follow_up_at, follow_up_ts, subject, notes, owner_email, reminded_at, remind_result FROM crm_activities
      WHERE quote_id = ${q.id} AND NOT done ORDER BY id DESC LIMIT 1`;
    const fuPast = await sql`SELECT follow_up_at, follow_up_ts, notes, owner_email FROM crm_activities WHERE quote_id = ${q.id} AND done AND follow_up_at IS NOT NULL ORDER BY COALESCE(follow_up_ts, follow_up_at::timestamptz) DESC, id DESC LIMIT 10`;
    return send(res, 200, { quote: { ...q, link: `${appUrl()}/q/${q.token}` }, revisions: revs, followup: fu || null, fu_past: fuPast, rejectReasons: (await loadConfig()).rejectReasons });
  }
  // follow-up on a quotation: one open follow-up per quotation (setting it again reschedules); the quote owner gets the WhatsApp reminder at that time
  if (b.action === 'quote_followup') {
    if (!canEdit(me)) throw fail(403, 'Read-only access');
    const [q] = await sql`SELECT id, ref, company, owner_email, created_by, card_code, lead_id, enquiry_id FROM crm_quotes WHERE id = ${Number(b.id)}`;
    if (!q) throw fail(404, 'Quotation not found');
    let [open] = await sql`SELECT id FROM crm_activities WHERE quote_id = ${q.id} AND NOT done ORDER BY id DESC LIMIT 1`;
    if (b.next && open) {   // "+ Next follow-up": the current one is done (it stays in the history) and a new one is added after it
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) throw fail(400, 'Choose the next follow-up date');
      await sql`UPDATE crm_activities SET done = true WHERE id = ${open.id}`; open = null;
    }
    if (b.done) { if (open) await sql`UPDATE crm_activities SET done = true WHERE id = ${open.id}`; return send(res, 200, { ok: true }); }
    const d = String(b.date || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw fail(400, 'Choose the follow-up date');
    const t = /^\d{2}:\d{2}$/.test(String(b.time || '')) ? b.time : '10:00';
    const ts = new Date(`${d}T${t}:00+05:30`);
    if (ts.getTime() < Date.now() - 60000) throw fail(400, 'The follow-up time has already passed');
    const owner = clean(b.owner, 160) || q.owner_email || q.created_by || me.email;
    const subject = `Follow up quotation ${q.ref}${b.note ? ' – ' + clean(b.note, 120) : ''}`;
    if (open) await sql`UPDATE crm_activities SET follow_up_at = ${d}, follow_up_ts = ${ts.toISOString()}, subject = ${subject}, notes = ${cleanMulti(b.note, 500) || null},
        owner_email = ${owner}, reminded_at = NULL, remind_result = NULL WHERE id = ${open.id}`;
    else await sql`INSERT INTO crm_activities (card_code, lead_id, enquiry_id, quote_id, type, subject, notes, follow_up_at, follow_up_ts, owner_email, created_by)
        VALUES (${q.card_code}, ${q.lead_id}, ${q.enquiry_id}, ${q.id}, 'call', ${subject}, ${cleanMulti(b.note, 500) || null}, ${d}, ${ts.toISOString()}, ${owner}, ${me.email})`;
    await audit(me.email, 'quote_followup', { id: q.id, ref: q.ref, at: ts.toISOString(), owner });
    return send(res, 200, { ok: true, at: ts.toISOString(), owner, rescheduled: !!open });
  }
  if (b.action === 'row_note_get' || b.action === 'row_note_save') {   // the Notes column on Quotations / Enquiries
    await qnSchema(sql);
    const kind = ['enq', 'mail'].includes(b.kind) ? b.kind : 'quote';
    let rkey, ref;
    if (kind === 'mail') {   // a mail with no enquiry yet (e.g. customer not reachable, kept open on purpose)
      const [m] = await sql`SELECT id, subject, from_email FROM crm_mail WHERE id::text = ${String(b.id)}`; if (!m) throw fail(404, 'Mail not found'); rkey = String(m.id); ref = m.subject || m.from_email;
    } else if (kind === 'quote') { const [q] = await sql`SELECT ref, base_ref FROM crm_quotes WHERE id = ${Number(b.id)}`; if (!q) throw fail(404, 'Quotation not found'); rkey = q.base_ref || q.ref; ref = q.ref; }
    else { const [e] = await sql`SELECT id, ref FROM crm_enquiries WHERE id = ${Number(b.id)}`; if (!e) throw fail(404, 'Enquiry not found'); rkey = String(e.id); ref = e.ref; }
    if (b.action === 'row_note_save') {
      if (!canEdit(me)) throw fail(403, 'Read-only access');
      const note = cleanMulti(b.note, 3000); if (!note) throw fail(400, 'Write the note');
      const who = me.email || me.key;
      const [cur] = await sql`SELECT note, updated_by, updated_at FROM crm_row_notes WHERE kind = ${kind} AND rkey = ${rkey}`;
      if (!cur) await sql`INSERT INTO crm_row_notes (kind, rkey, note, created_by, updated_by) VALUES (${kind}, ${rkey}, ${note}, ${who}, ${who})`;
      else if (cur.note !== note) await sql`UPDATE crm_row_notes SET note = ${note}, updated_by = ${who}, updated_at = now(),
          history = ${JSON.stringify([{ note: cur.note, by: cur.updated_by, at: cur.updated_at }])}::jsonb || history WHERE kind = ${kind} AND rkey = ${rkey}`;
    }
    const [n] = await sql`SELECT note, history, created_by, created_at, updated_by, updated_at FROM crm_row_notes WHERE kind = ${kind} AND rkey = ${rkey}`;
    return send(res, 200, { ref, note: n || null });
  }
  if (['quote_notes', 'quote_note_add', 'quote_note_del'].includes(b.action)) {
    await qnSchema(sql);
    const [q] = await sql`SELECT id, ref, base_ref FROM crm_quotes WHERE id = ${Number(b.id)}`;
    if (!q) throw fail(404, 'Quotation not found');
    const base = q.base_ref || q.ref;
    if (b.action === 'quote_note_add') {
      if (!canEdit(me)) throw fail(403, 'Read-only access');
      const note = cleanMulti(b.note, 2000); if (!note) throw fail(400, 'Write the note');
      await sql`INSERT INTO crm_quote_notes (base_ref, quote_id, how, note, created_by) VALUES (${base}, ${q.id}, ${clean(b.how, 40) || null}, ${note}, ${me.email || me.key})`;
    }
    if (b.action === 'quote_note_del') {
      const [n] = await sql`SELECT created_by FROM crm_quote_notes WHERE id = ${Number(b.note_id)} AND base_ref = ${base}`;
      if (!n) throw fail(404, 'Note not found');
      if (!isAdmin(me) && n.created_by !== (me.email || me.key)) throw fail(403, 'Only the person who wrote it (or an admin) can delete a note');
      await sql`DELETE FROM crm_quote_notes WHERE id = ${Number(b.note_id)}`;
    }
    const notes = await sql`SELECT n.id, n.how, n.note, n.created_by, n.created_at, cq.ref AS quote_ref FROM crm_quote_notes n LEFT JOIN crm_quotes cq ON cq.id = n.quote_id
      WHERE n.base_ref = ${base} ORDER BY n.id DESC`;
    return send(res, 200, { ref: q.ref, notes });
  }
  /* ---------- Lead validation: the online-leads owner forwards a new online lead (→ enquiry) or marks it spam / not BSC ---------- */
  if (['lead_forward', 'lead_keep', 'lead_spam', 'lead_notbsc', 'lead_restore', 'lead_regret'].includes(b.action)) {
    const cfg = await loadConfig();
    const validator = await channelOwner(sql, cfg, 'online').catch(() => null);
    if (!isAdmin(me) && me.email !== validator) throw fail(403, 'Only the online-leads owner (or an admin) can validate leads');
    const [l] = await sql`SELECT * FROM crm_leads WHERE id = ${Number(b.id)}`;
    if (!l) throw fail(404, 'Lead not found');
    const log = (action, d = {}) => sql`INSERT INTO crm_lead_log (lead_id, who, action, from_owner, to_owner, note) VALUES (${l.id}, ${me.email}, ${action}, ${d.from || null}, ${d.to || null}, ${d.note || d.company || null})`.catch(() => null);
    if (b.action === 'lead_restore') {   // spam / not BSC by mistake → back to validation
      await sql`UPDATE crm_leads SET review = 'pending', review_by = ${me.email}, review_at = now(), stage = CASE WHEN review = 'regret' THEN 'new' ELSE stage END, lost_reason = CASE WHEN review = 'regret' THEN NULL ELSE lost_reason END WHERE id = ${l.id}`;
      if (l.phone) await sql`UPDATE crm_wa_contacts SET status = 'bsc' WHERE right(regexp_replace(phone, '\\D', '', 'g'), 10) = right(regexp_replace(${l.phone}, '\\D', '', 'g'), 10) AND status IN ('not_lead', 'spam')`.catch(() => null);
      await log('restore'); await audit(me.email, 'lead_restore', { id: l.id });
      return send(res, 200, { ok: true });
    }
    if (l.review !== 'pending') throw fail(400, 'This lead was already validated');
    if (b.action === 'lead_regret') {   // genuine BSC lead, but we don't supply what they asked for
      const reason = clean(b.reason, 200);
      if (!reason) throw fail(400, 'Pick why we are regretting');
      const note = clean(b.note, 300) || null, company = clean(b.company, 200) || l.company;
      await sql`UPDATE crm_leads SET review = 'regret', review_by = ${me.email}, review_at = now(), stage = 'lost', lost_reason = ${'Regret: ' + reason}, company = ${company},
          category = ${clean(b.category, 40) || l.category || null}, updated_at = now() WHERE id = ${l.id}`;
      await sql`UPDATE crm_activities SET done = true WHERE lead_id = ${l.id} AND NOT done`;
      await log('regret', { note: [reason, note].filter(Boolean).join(' – ') }); await audit(me.email, 'lead_regret', { id: l.id, company, reason });
      return send(res, 200, { ok: true, reason, phone: l.phone, contact: l.contact });
    }
    if (b.action === 'lead_spam' || b.action === 'lead_notbsc') {
      const to = b.action === 'lead_spam' ? 'spam' : 'not_bsc';
      const which = to === 'not_bsc' ? (['metfraa', 'crayon', 'not_lead'].includes(b.company) ? b.company : 'not_lead') : 'not_lead';
      await sql`UPDATE crm_leads SET review = ${to}, review_by = ${me.email}, review_at = now(), lost_reason = ${to === 'spam' ? 'Spam' : COMPANY_L[which]}, updated_at = now() WHERE id = ${l.id}`;
      await sql`UPDATE crm_activities SET done = true WHERE lead_id = ${l.id} AND NOT done`;
      if (l.phone) await sql`UPDATE crm_wa_contacts SET status = ${which}, how = ${to === 'spam' ? 'spam' : 'hand'}, decided_by = 'hand', decided_at = now()
          WHERE right(regexp_replace(phone, '\\D', '', 'g'), 10) = right(regexp_replace(${l.phone}, '\\D', '', 'g'), 10)`.catch(() => null);
      await log(to, { company: which }); await audit(me.email, 'lead_' + to, { id: l.id, company: l.company });
      if (which === 'metfraa') {   // hand the PEB lead to the Metfraa Portal CRM
        const srcMap = { whatsapp: 'WhatsApp', web: 'Website', gads: 'Google Ads', mail: 'Email' };
        await forwardToMetfraa({ name: l.contact || l.company, phone: l.phone, email: l.email,
          text: l.notes, source: srcMap[l.channel] || 'WhatsApp', campaign: l.source || null });
      }
      return send(res, 200, { ok: true });
    }
    if (b.action === 'lead_keep') {   // genuine, but not an enquiry yet → stays a lead on the Leads screen, for the validator herself or another salesperson (no follow-up set)
      const owner = clean(b.owner, 160) || me.email;
      const [u] = await sql`SELECT name, role, mobile FROM crm_users WHERE active AND COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}`;
      if (!u || ['viewer', 'broker', 'fieldvisit'].includes(u.role)) throw fail(400, 'Pick who the lead is for');
      const company = clean(b.company, 200) || l.company, note = clean(b.note, 500) || null;
      await sql`UPDATE crm_leads SET review = NULL, review_by = ${me.email}, review_at = now(), owner_email = ${owner}, company = ${company},
          category = ${clean(b.category, 40) || l.category || null}, updated_at = now() WHERE id = ${l.id}`;
      await sql`UPDATE crm_activities SET owner_email = ${owner} WHERE lead_id = ${l.id} AND NOT done`;
      await log('keep_lead', { from: l.owner_email, to: owner, note });
      if (note) await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, done, owner_email, created_by) VALUES (${l.id}, 'note', 'Validated as a lead', ${note}, true, ${owner}, ${me.email})`;
      if (owner !== me.email && u.mobile) await sendLeadAssigned(u.mobile, { name: (u.name || '').split(' ')[0], lead: company, phone: l.phone || '-', message: note || l.source || 'Online lead' }).catch(() => null);
      await audit(me.email, 'lead_keep', { id: l.id, to: owner });
      return send(res, 200, { ok: true, owner: u.name || owner });
    }
    // forward → owner + enquiry
    const owner = clean(b.owner, 160);
    const [u] = owner ? await sql`SELECT name, role FROM crm_users WHERE active AND COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}` : [];
    if (!u || ['viewer', 'broker', 'fieldvisit'].includes(u.role)) throw fail(400, 'Pick the salesperson to forward to');
    const company = clean(b.company, 200) || l.company;
    const category = clean(b.category, 40) || l.category || null;
    await sql`UPDATE crm_leads SET review = NULL, review_by = ${me.email}, review_at = now(), owner_email = ${owner}, company = ${company}, category = ${category},
        stage = CASE WHEN stage = 'new' THEN 'contacted' ELSE stage END, updated_at = now() WHERE id = ${l.id}`;
    await sql`UPDATE crm_activities SET owner_email = ${owner}, reminded_at = NULL WHERE lead_id = ${l.id} AND NOT done`;
    await log('forward', { from: l.owner_email, to: owner, note: clean(b.note, 300) || null });
    const note = clean(b.note, 500);
    const items = Array.isArray(l.pending_items) && l.pending_items.length ? l.pending_items : toItems([], 'Requirement to be confirmed');
    const e = await autoEnquiry(sql, cfg, { lead_id: l.id, owner, category, source: enqSource(l.source, l.channel), source_detail: l.source_detail, company,
      contact: l.contact, phone: l.phone, email: l.email, city: l.city, remarks: [note && `Validated by ${me.name || me.email}: ${note}`, l.notes].filter(Boolean).join('\n\n'),
      items, by: me.email, notify: true, at: l.created_at });
    if (e && !e.created) await sql`UPDATE crm_enquiries SET owner_email = ${owner}, updated_at = now() WHERE id = ${e.id} AND status = 'received'`;
    if (e && !cfg.wati.notifyOwner) {   // tell the salesperson even when automatic owner alerts are off — this is a person's hand-off
      const [m] = await sql`SELECT name, mobile FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}`;
      if (m?.mobile) await sendEnquiryAssigned(m.mobile, { name: (m.name || '').split(' ')[0], ref: e.ref, company,
        details: items.slice(0, 3).map(i => [i.product, i.grade, i.size, i.qty ? i.qty + ' ' + i.unit : ''].filter(Boolean).join(' ')).join('; '), by: `${l.source || 'online'} (validated)` }).catch(() => null);
    }
    await audit(me.email, 'lead_forward', { id: l.id, to: owner, enquiry: e?.ref });
    return send(res, 200, { ok: true, enquiry: e?.ref || null, owner: u.name || owner });
  }
  if (b.action === 'lead_followup') {   // follow-up date + time on a lead: the lead owner gets a WhatsApp reminder then (shows in Follow-ups)
    if (!canEdit(me)) throw fail(403, 'Read-only access');
    const [l] = await sql`SELECT id, company, owner_email, created_by, card_code FROM crm_leads WHERE id = ${Number(b.id)}`;
    if (!l) throw fail(404, 'Lead not found');
    const [open] = await sql`SELECT id FROM crm_activities WHERE lead_id = ${l.id} AND quote_id IS NULL AND enquiry_id IS NULL AND follow_up_ts IS NOT NULL AND NOT done ORDER BY id DESC LIMIT 1`;
    if (b.done) { if (open) await sql`UPDATE crm_activities SET done = true WHERE id = ${open.id}`; return send(res, 200, { ok: true }); }
    const d = String(b.date || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw fail(400, 'Choose the follow-up date');
    const t = /^\d{2}:\d{2}$/.test(String(b.time || '')) ? b.time : '10:00';
    const ts = new Date(`${d}T${t}:00+05:30`);
    if (ts.getTime() < Date.now() - 60000) throw fail(400, 'The follow-up time has already passed');
    const owner = clean(b.owner, 160) || l.owner_email || l.created_by || me.email;
    const subject = `Follow up lead ${l.company}${b.note ? ' – ' + clean(b.note, 120) : ''}`;
    if (open) await sql`UPDATE crm_activities SET follow_up_at = ${d}, follow_up_ts = ${ts.toISOString()}, subject = ${subject}, notes = ${cleanMulti(b.note, 500) || null},
        owner_email = ${owner}, reminded_at = NULL, remind_result = NULL WHERE id = ${open.id}`;
    else await sql`INSERT INTO crm_activities (card_code, lead_id, type, subject, notes, follow_up_at, follow_up_ts, owner_email, created_by)
        VALUES (${l.card_code}, ${l.id}, 'call', ${subject}, ${cleanMulti(b.note, 500) || null}, ${d}, ${ts.toISOString()}, ${owner}, ${me.email})`;
    await sql`UPDATE crm_leads SET next_action_at = ${d}, updated_at = now() WHERE id = ${l.id}`;   // the "Next:" chip on the card follows it
    await audit(me.email, 'lead_followup', { id: l.id, at: ts.toISOString(), owner });
    return send(res, 200, { ok: true, at: ts.toISOString(), owner, rescheduled: !!open });
  }
  if (b.action === 'gst_lookup') return send(res, 200, await gstLookup(sql, b.gstin, { online: b.online !== false, refresh: !!b.refresh }));
  if (b.action === 'gst_paste') return send(res, 200, await gstFromPaste(sql, b.gstin, b.text));
  if (b.action === 'gst_poll') return send(res, 200, await gstPoll(sql, b.gstin, b.run));
  if (b.action === 'item_exact') {   // lines typed by hand: link to the SAP item whose name is exactly the same (spaces / case ignored)
    const names = (Array.isArray(b.names) ? b.names : []).map(n => clean(n, 200)).filter(Boolean).slice(0, 200);
    const norm = n => n.toLowerCase().replace(/\s+/g, ' ').trim();
    const rows = names.length ? await sql`SELECT item_code, name FROM crm_items WHERE in_sap AND active AND lower(regexp_replace(name, ${'\\s+'}, ' ', 'g')) = ANY(${names.map(norm)}::text[])` : [];
    const by = {}; for (const r of rows) { const k = norm(r.name); (by[k] = by[k] || []).push(r.item_code); }
    return send(res, 200, { codes: Object.fromEntries(names.map(n => [n, (by[norm(n)] || []).length === 1 ? by[norm(n)][0] : null])) });
  }
  if (b.action === 'quote_sap_items') {   // SAP item-master fields the SO copies onto each line (MOU, grade, thickness, width, length)
    const codes = (Array.isArray(b.codes) ? b.codes : []).map(c => clean(c, 60)).filter(Boolean).slice(0, 200);
    const rows = codes.length ? await sql`SELECT item_code, data->>'U_MOU' AS mou, data->>'U_Grade' AS grade, data->>'U_Thick' AS thick, data->>'U_Width' AS width,
        data->>'U_Length1' AS length, data->>'U_FormType' AS form_type FROM crm_items WHERE item_code = ANY(${codes}::text[])` : [];
    return send(res, 200, { items: Object.fromEntries(rows.map(r => [r.item_code, r])) });
  }
  if (b.action === 'quote_calc') {   // live totals while editing
    return send(res, 200, computeQuote(await loadConfig(), b));
  }

  // everything below changes data — except listing a lead's / enquiry's attachments, which view-only accounts may see
  if (!canEdit(me) && !['lead_files', 'enq_files'].includes(b.action)) throw fail(403, 'You have view-only access');

  if (b.action === 'activity_save') {
    const type = TYPES.includes(b.type) ? b.type : 'note';
    const card = clean(b.card_code, 40) || null, lead = b.lead_id ? Number(b.lead_id) : null, enq = b.enquiry_id ? Number(b.enquiry_id) : null;
    if (!card && !lead && !enq) return send(res, 400, { error: 'Pick a customer, lead or enquiry' });
    const subject = clean(b.subject, 200);
    if (!subject) return send(res, 400, { error: 'Write a short subject' });
    const due = dateOrNull(b.follow_up_at), ts = due ? followTs(due, b.follow_up_time) : null;
    const vals = { notes: cleanMulti(b.notes, 4000) || null, due, ts, owner: clean(b.owner_email, 120).toLowerCase() || me.email };
    let id = Number(b.id) || null;
    if (id) {
      // a new date/time re-arms the WhatsApp reminder
      await sql`UPDATE crm_activities SET type = ${type}, subject = ${subject}, notes = ${vals.notes},
                reminded_at = CASE WHEN follow_up_at IS DISTINCT FROM ${vals.due}::date OR follow_up_ts IS DISTINCT FROM ${vals.ts}::timestamptz OR owner_email IS DISTINCT FROM ${vals.owner} THEN NULL ELSE reminded_at END,
                follow_up_at = ${vals.due}, follow_up_ts = ${vals.ts}, owner_email = ${vals.owner}, done = ${!!b.done}, updated_at = now() WHERE id = ${id}`;
    } else {
      [{ id }] = await sql`INSERT INTO crm_activities (card_code, lead_id, enquiry_id, type, subject, notes, follow_up_at, follow_up_ts, owner_email, done, created_by)
        VALUES (${card}, ${lead}, ${enq}, ${type}, ${subject}, ${vals.notes}, ${vals.due}, ${vals.ts}, ${vals.owner}, ${!!b.done}, ${me.email}) RETURNING id`;
      if (lead) await sql`UPDATE crm_leads SET updated_at = now(), stage = CASE WHEN stage = 'new' THEN 'contacted' ELSE stage END WHERE id = ${lead}`;
      if (enq) await sql`UPDATE crm_enquiries SET updated_at = now(), status = CASE WHEN status = 'new' THEN 'in_progress' ELSE status END WHERE id = ${enq}`;
    }
    return send(res, 200, { ok: true, id });
  }
  if (b.action === 'activity_done') {
    await sql`UPDATE crm_activities SET done = ${b.done !== false}, updated_at = now() WHERE id = ${Number(b.id)}`;
    // Rescheduling: mark done and open the next follow-up in one go
    if (b.next_at && dateOrNull(b.next_at)) {
      const [a] = await sql`SELECT * FROM crm_activities WHERE id = ${Number(b.id)}`;
      await sql`INSERT INTO crm_activities (card_code, lead_id, enquiry_id, type, subject, notes, follow_up_at, follow_up_ts, owner_email, created_by)
        VALUES (${a.card_code}, ${a.lead_id}, ${a.enquiry_id}, ${a.type}, ${a.subject}, ${cleanMulti(b.note, 2000) || null}, ${b.next_at}, ${followTs(b.next_at, b.next_time)}, ${a.owner_email}, ${me.email})`;
    }
    return send(res, 200, { ok: true });
  }
  if (b.action === 'activity_delete') {
    const [a] = await sql`SELECT created_by FROM crm_activities WHERE id = ${Number(b.id)}`;
    if (a && a.created_by !== me.email && !isAdmin(me)) throw fail(403, 'Only the person who logged it (or an admin) can delete it');
    await sql`DELETE FROM crm_activities WHERE id = ${Number(b.id)}`;
    return send(res, 200, { ok: true });
  }

  /* ---------------- WhatsApp chats waiting to be sorted (one number for BSC, Metfraa, Crayon) ---------------- */
  if (b.action === 'wa_pending') {
    const rows = await sql`SELECT phone, name, conv, msgs, operator, ad, note, first_at, last_at FROM crm_wa_contacts
      WHERE status = 'pending' AND last_at > now() - interval '30 days' ORDER BY last_at DESC LIMIT 200`;
    const recent = await sql`SELECT phone, name, status, category, how, note, decided_by, decided_at, lead_id FROM crm_wa_contacts
      WHERE status <> 'pending' AND decided_at > now() - interval '7 days' ORDER BY decided_at DESC LIMIT 100`;
    const cfg = await loadConfig();
    return send(res, 200, { rows, recent, categories: cfg.wati.categories.map(c => ({ key: c.key, label: c.label })) });
  }
  if (b.action === 'wa_sort') {
    if (!canEdit(me)) return send(res, 403, { error: 'You have view-only access' });
    const cfg = await loadConfig();
    const t = parseTarget(b.to, cfg);
    if (!t) return send(res, 400, { error: 'Pick where this chat belongs' });
    const [c] = await sql`SELECT * FROM crm_wa_contacts WHERE phone = ${clean(b.phone, 20)}`;
    if (!c) return send(res, 404, { error: 'Chat not found' });
    if (c.lead_id) return send(res, 400, { error: 'This chat is already lead #' + c.lead_id });
    await sql`UPDATE crm_wa_contacts SET status = ${t.company}, category = ${t.category}, how = 'by hand', note = ${me.name || me.email}, decided_by = 'hand', decided_at = now() WHERE phone = ${c.phone}`;
    let lead = null;
    if (t.company === 'bsc') lead = await contactToLead(sql, cfg, { ...c, category: t.category }, b.mine ? { owner: me.email } : {});
    await audit(me.email, 'wa_sort', { phone: c.phone, to: b.to, lead: lead?.id });
    return send(res, 200, { ok: true, label: targetText(t, cfg), lead_id: lead?.id || null, owner: lead?.ownerName || null });
  }
  if (b.action === 'wa_unsort') {   // put a wrongly sorted (non-lead) chat back to "to sort"
    if (!canEdit(me)) return send(res, 403, { error: 'You have view-only access' });
    await sql`UPDATE crm_wa_contacts SET status = 'pending', category = NULL, how = NULL, decided_by = NULL, decided_at = NULL WHERE phone = ${clean(b.phone, 20)} AND lead_id IS NULL`;
    return send(res, 200, { ok: true });
  }

  if (b.action === 'lead_save') {
    const company = clean(b.company, 200);
    if (!company) return send(res, 400, { error: 'Enter the company name' });
    const stage = STAGES.includes(b.stage) ? b.stage : 'new';
    if (stage === 'lost' && !clean(b.lost_reason, 80)) return send(res, 400, { error: 'Pick why the lead was lost' });
    const v = {
      contact: clean(b.contact, 120) || null, phone: phoneDigits(b.phone) || null, email: clean(b.email, 160).toLowerCase() || null, city: clean(b.city, 80) || null,
      segment: clean(b.segment, 80) || null, product: clean(b.product, 120) || null, est: b.est_mt === '' || b.est_mt == null ? null : Math.max(0, Number(b.est_mt) || 0),
      source: clean(b.source, 60) || null, lost: stage === 'lost' ? clean(b.lost_reason, 80) : null, owner: clean(b.owner_email, 120).toLowerCase() || me.email,
      next: dateOrNull(b.next_action_at), notes: cleanMulti(b.notes, 4000) || null, card: clean(b.card_code, 40) || null,
      gstin: clean(b.gstin, 15).toUpperCase() || null, address: clean(b.address, 400) || null, state: clean(b.state, 60) || null,
      pincode: (String(b.pincode || '').match(/[1-9][0-9]{5}/) || [null])[0], designation: clean(b.designation, 100) || null,
      category: clean(b.category, 40) || null
    };
    if (v.gstin) { const e = gstinProblem(v.gstin); if (e) return send(res, 400, { error: e }); }
    if (await isBrokerKey(sql, v.owner)) return send(res, 400, { error: 'VB cannot be the owner of a lead — pick a BSC salesperson' });
    const chk = await sapCheck(sql, { company, gstin: v.gstin, phone: v.phone, email: v.email, city: v.city, pincode: v.pincode });
    if (v.card) { const [c] = await sql`SELECT 1 FROM crm_customers WHERE card_code = ${v.card}`; if (!c) return send(res, 400, { error: 'Unknown SAP customer code' }); }
    let id = Number(b.id) || null;
    const [old] = id ? await sql`SELECT owner_email, stage FROM crm_leads WHERE id = ${id}` : [];
    if (id) {
      await sql`UPDATE crm_leads SET company = ${company}, contact = ${v.contact}, phone = ${v.phone}, email = ${v.email}, city = ${v.city}, segment = ${v.segment},
                product = ${v.product}, est_mt = ${v.est}, source = ${v.source}, stage = ${stage}, lost_reason = ${v.lost}, owner_email = ${v.owner},
                next_action_at = ${v.next}, notes = ${v.notes}, card_code = ${v.card}, updated_at = now() WHERE id = ${id}`;
    } else {
      [{ id }] = await sql`INSERT INTO crm_leads (company, contact, phone, email, city, segment, product, est_mt, source, stage, lost_reason, owner_email, next_action_at, notes, card_code, created_by)
        VALUES (${company}, ${v.contact}, ${v.phone}, ${v.email}, ${v.city}, ${v.segment}, ${v.product}, ${v.est}, ${v.source}, ${stage}, ${v.lost}, ${v.owner}, ${v.next}, ${v.notes}, ${v.card}, ${me.email})
        RETURNING id`;
    }
    await sql`UPDATE crm_leads SET category = ${v.category} WHERE id = ${id}`;
    const contacts = (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 20).map(c => ({ name: clean(c.name, 120), designation: clean(c.designation, 100),
      phone: phoneDigits(c.phone) || '', email: clean(c.email, 160).toLowerCase() })).filter(c => c.name || c.phone || c.email);
    await sql`UPDATE crm_leads SET contacts = ${contacts.length ? JSON.stringify(contacts) : null}::jsonb WHERE id = ${id}`;
    await sql`UPDATE crm_leads SET gstin = ${v.gstin}, address = ${v.address}, state = ${v.state}, pincode = ${v.pincode}, designation = ${v.designation},
      sap_status = ${chk.status}, match_basis = ${chk.basis || null}, suggest_code = ${chk.code || chk.suggest || null} WHERE id = ${id}`;
    await audit(me.email, 'lead_save', { id, stage });
    // person-wise dashboard: saved / stage moved / handed to someone else
    const who = me.email || me.key;
    if (!old) await sql`INSERT INTO crm_lead_log (lead_id, who, action, to_owner, to_stage) VALUES (${id}, ${who}, 'create', ${v.owner}, ${stage})`;
    else {
      await sql`INSERT INTO crm_lead_log (lead_id, who, action, from_owner, to_owner, from_stage, to_stage)
        VALUES (${id}, ${who}, 'update', ${old.owner_email}, ${v.owner}, ${old.stage}, ${stage})`;
      if ((old.owner_email || '') !== v.owner && v.owner !== who)
        await sql`INSERT INTO crm_lead_log (lead_id, who, action, from_owner, to_owner, from_stage, to_stage) VALUES (${id}, ${who}, 'assign', ${old.owner_email}, ${v.owner}, ${old.stage}, ${stage})`;
    }
    // lead handed to someone else (e.g. Vijayalakshmi → Varsha): the new owner gets a WhatsApp message
    let notified = null;
    if ((old ? (old.owner_email || '') !== v.owner : v.owner !== who) && v.owner !== who) {
      const [u] = await sql`SELECT name, mobile FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${v.owner}`;
      const note = clean(b.transfer_note, 200);
      const msg = [`Transferred by ${me.name || me.email}`, v.product, v.est ? v.est + ' MT/month' : '', note].filter(Boolean).join(' · ');
      const r = u?.mobile ? await sendLeadAssigned(u.mobile, { name: (u.name || '').split(' ')[0], lead: [company, v.contact, v.city].filter(Boolean).join(', '), phone: v.phone || '-', message: msg })
        : { ok: false, message: 'no mobile number in Admin → Users' };
      notified = { to: u?.name || v.owner, ok: r.ok, message: r.message };
      await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, done, owner_email, created_by)
        VALUES (${id}, 'note', ${'Lead transferred to ' + (u?.name || v.owner)}, ${[note, r.ok ? 'WhatsApp sent' : 'WhatsApp not sent: ' + r.message].filter(Boolean).join(' · ')}, true, ${v.owner}, ${me.email})`;
    }
    return send(res, 200, { ok: true, id, sap: chk, notified });
  }

  /* ---------------- Files on a lead (sales team uploads + images the customer sent on WhatsApp) ---------------- */
  if (b.action === 'lead_files') {
    const [l] = await sql`SELECT id, phone FROM crm_leads WHERE id = ${Number(b.id)}`;
    if (!l) return send(res, 404, { error: 'Lead not found' });
    const p10 = String(l.phone || '').replace(/\D/g, '').slice(-10);
    const rows = await sql`SELECT f.id, f.kind, f.doc_type, f.name, f.size, f.content_type, f.uploaded_by, f.created_at, u.name AS by_name
      FROM crm_files f LEFT JOIN crm_users u ON COALESCE(u.email, 'emp:' || lower(u.emp_code), 'uid:' || u.id) = f.uploaded_by
      WHERE (f.kind = 'lead' AND f.ref = ${String(l.id)}) OR (${p10} <> '' AND f.kind = 'wa' AND f.ref = ${p10}) ORDER BY f.created_at DESC LIMIT 200`;
    return send(res, 200, { rows, storage: { ready: blobReady(), mode: blobMode(), access: blobAccess() } });
  }
  /* ---------------- Files on an enquiry (plus its lead's files and the customer's WhatsApp pictures) ---------------- */
  if (b.action === 'enq_files') {
    const [e] = await sql`SELECT id, lead_id, phone FROM crm_enquiries WHERE id = ${Number(b.id)}`;
    if (!e) return send(res, 404, { error: 'Enquiry not found' });
    const p10 = String(e.phone || '').replace(/\D/g, '').slice(-10);
    const rows = await sql`SELECT f.id, f.kind, f.doc_type, f.name, f.size, f.content_type, f.uploaded_by, f.created_at, u.name AS by_name
      FROM crm_files f LEFT JOIN crm_users u ON COALESCE(u.email, 'emp:' || lower(u.emp_code), 'uid:' || u.id) = f.uploaded_by
      WHERE (f.kind = 'enq' AND f.ref = ${String(e.id)}) OR (${e.lead_id || 0}::int > 0 AND f.kind = 'lead' AND f.ref = ${String(e.lead_id || 0)})
        OR (${p10} <> '' AND f.kind = 'wa' AND f.ref = ${p10}) ORDER BY f.created_at DESC LIMIT 200`;
    return send(res, 200, { rows, storage: { ready: blobReady(), mode: blobMode(), access: blobAccess() } });
  }
  if (b.action === 'enq_file_add') {
    if (!canEdit(me)) throw fail(403, 'View-only users cannot add files');
    const id = Number(b.id);
    const [e] = await sql`SELECT id FROM crm_enquiries WHERE id = ${id}`;
    if (!e) return send(res, 404, { error: 'Enquiry not found' });
    let host = ''; try { host = new URL(b.url).hostname; } catch { /* bad */ }
    if (!host.endsWith('.blob.vercel-storage.com') || !String(b.pathname || '').startsWith(`enq/${id}/staff/`)) return send(res, 400, { error: 'Bad file location' });
    const [r] = await sql`INSERT INTO crm_files (kind, ref, doc_type, name, size, content_type, url, pathname, uploaded_by)
      VALUES ('enq', ${String(id)}, 'file', ${clean(b.name, 160) || 'file'}, ${Math.max(0, Number(b.size) || 0)}, ${clean(b.type, 80) || null}, ${b.url}, ${b.pathname}, ${me.email || me.key}) RETURNING id`;
    return send(res, 200, { ok: true, id: r.id });
  }
  if (b.action === 'lead_file_add') {
    if (!canEdit(me)) throw fail(403, 'View-only users cannot add files');
    const id = Number(b.id);
    const [l] = await sql`SELECT id FROM crm_leads WHERE id = ${id}`;
    if (!l) return send(res, 404, { error: 'Lead not found' });
    let host = ''; try { host = new URL(b.url).hostname; } catch { /* bad */ }
    if (!host.endsWith('.blob.vercel-storage.com') || !String(b.pathname || '').startsWith(`lead/${id}/staff/`)) return send(res, 400, { error: 'Bad file location' });
    const [r] = await sql`INSERT INTO crm_files (kind, ref, doc_type, name, size, content_type, url, pathname, uploaded_by)
      VALUES ('lead', ${String(id)}, ${Number(b.visit_id) ? 'visit:' + Number(b.visit_id) : 'file'}, ${clean(b.name, 160) || 'file'}, ${Math.max(0, Number(b.size) || 0)}, ${clean(b.type, 80) || null}, ${b.url}, ${b.pathname}, ${me.email || me.key}) RETURNING id`;
    await sql`INSERT INTO crm_lead_log (lead_id, who, action, note) VALUES (${id}, ${me.email || me.key}, 'file', ${clean(b.name, 160)})`;
    await sql`UPDATE crm_leads SET updated_at = now() WHERE id = ${id}`;
    return send(res, 200, { ok: true, id: r.id });
  }
  if (b.action === 'lead_file_delete') {
    const [f] = await sql`SELECT id, url, pathname, uploaded_by, kind FROM crm_files WHERE id = ${Number(b.file_id)} AND kind IN ('lead', 'wa', 'enq')`;
    if (!f) return send(res, 200, { ok: true });
    if (f.uploaded_by !== (me.email || me.key) && !isAdmin(me)) throw fail(403, 'Only the person who added it (or an admin) can delete it');
    if (f.pathname) { try { await blobDel(f.url); } catch (e) { console.warn('blob delete failed:', e.message); } }
    await sql`DELETE FROM crm_files WHERE id = ${f.id}`;
    return send(res, 200, { ok: true });
  }

  /* ---------------- Person-wise leads dashboard ---------------- */
  if (b.action === 'lead_team') {
    const from = dateOrNull(b.from) || new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 8) + '01';
    const to = dateOrNull(b.to) || new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10);
    const F = `${from}T00:00:00+05:30`, T = `${to}T23:59:59+05:30`;
    const staff = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name, designation FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') ORDER BY name`;
    const keys = staff.map(s => s.k);
    const q = async (text, args) => Object.fromEntries((await sql.query(text, args)).map(r => [r.k, r]));
    const own = await q(`SELECT owner_email AS k, COUNT(*) FILTER (WHERE stage NOT IN ('won','lost'))::int AS open, COUNT(*) FILTER (WHERE stage = 'new')::int AS untouched,
        COUNT(*) FILTER (WHERE created_at BETWEEN $1 AND $2)::int AS received,
        COUNT(*) FILTER (WHERE stage NOT IN ('won','lost') AND next_action_at < (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS overdue
      FROM crm_leads WHERE owner_email IS NOT NULL AND NOT hidden AND COALESCE(review, '') NOT IN ('spam', 'not_bsc', 'skipped') GROUP BY owner_email`, [F, T]);
    // calls: logged by the person on a lead, or a lead call-back follow-up of theirs marked done in the period
    const calls = await q(`SELECT k, COUNT(*)::int AS calls, COUNT(DISTINCT lead_id)::int AS called_leads FROM (
        SELECT created_by AS k, lead_id FROM crm_activities WHERE lead_id IS NOT NULL AND type = 'call' AND created_at BETWEEN $1 AND $2 AND created_by = ANY($3)
        UNION ALL SELECT owner_email, lead_id FROM crm_activities WHERE lead_id IS NOT NULL AND type = 'call' AND done AND updated_at BETWEEN $1 AND $2
          AND owner_email = ANY($3) AND created_by <> owner_email) t GROUP BY k`, [F, T, keys]);
    const acts = await q(`SELECT created_by AS k, COUNT(*)::int AS acts FROM crm_activities WHERE lead_id IS NOT NULL AND created_at BETWEEN $1 AND $2 AND created_by = ANY($3) GROUP BY created_by`, [F, T, keys]);
    // updated: lead saved (audit history) or activity logged on it
    const upd = await q(`SELECT k, COUNT(DISTINCT lead_id)::int AS updated FROM (
        SELECT who AS k, (detail->>'id')::int AS lead_id FROM crm_audit WHERE action = 'lead_save' AND at BETWEEN $1 AND $2 AND who = ANY($3)
        UNION ALL SELECT created_by, lead_id FROM crm_activities WHERE lead_id IS NOT NULL AND created_at BETWEEN $1 AND $2 AND created_by = ANY($3)) t GROUP BY k`, [F, T, keys]);
    const asg = await q(`SELECT who AS k, COUNT(*)::int AS assigned_out, COUNT(DISTINCT lead_id)::int AS assigned_leads FROM crm_lead_log WHERE action = 'assign' AND at BETWEEN $1 AND $2 GROUP BY who`, [F, T]);
    const got = await q(`SELECT to_owner AS k, COUNT(*)::int AS assigned_in FROM crm_lead_log WHERE action = 'assign' AND at BETWEEN $1 AND $2 GROUP BY to_owner`, [F, T]);
    const stg = await q(`SELECT who AS k, COUNT(*) FILTER (WHERE to_stage = 'won')::int AS won, COUNT(*) FILTER (WHERE to_stage = 'lost')::int AS lost,
        COUNT(*) FILTER (WHERE to_stage = 'quoted')::int AS quoted FROM crm_lead_log WHERE action = 'update' AND from_stage IS DISTINCT FROM to_stage AND at BETWEEN $1 AND $2 GROUP BY who`, [F, T]);
    const rows = staff.map(s => ({ k: s.k, name: s.name, designation: s.designation, ...(own[s.k] || {}), ...(calls[s.k] || {}), ...(acts[s.k] || {}), ...(upd[s.k] || {}),
      ...(asg[s.k] || {}), ...(got[s.k] || {}), ...(stg[s.k] || {}) }));
    const handoffs = await sql`SELECT g.at, g.who, g.from_owner, g.to_owner, g.lead_id, l.company FROM crm_lead_log g LEFT JOIN crm_leads l ON l.id = g.lead_id
      WHERE g.action = 'assign' AND g.at BETWEEN ${F} AND ${T} ORDER BY g.at DESC LIMIT 300`;
    const [{ since }] = await sql`SELECT MIN(at) AS since FROM crm_lead_log`;
    return send(res, 200, { from, to, rows, handoffs, log_since: since });
  }


  if (b.action === 'test_send') {   // send the real template with sample values to a staff number / email
    const kind = ['kyc', 'ar', 'feedback'].includes(b.kind) ? b.kind : 'kyc';
    const phone = clean(b.phone, 30), email = clean(b.email, 160).toLowerCase();
    if (!phone && !email) return send(res, 400, { error: 'Enter a mobile number or an email to test with' });
    const base = appUrl(), logo = base + '/img/bsc-logo.png';
    const company = 'TEST – ABC Steels Pvt Ltd';
    const results = [];
    if (kind === 'kyc') {
      if (phone) results.push({ via: 'whatsapp', to: phone, ...(await sendKycWhatsApp({ phone, name: me.name || 'Test', company })) });
      if (email) results.push({ via: 'email', to: email, ...(await sendKycEmail({ to: email, name: me.name || 'Test', company, url: base + '/kyc', logoUrl: logo })) });
    } else if (kind === 'ar') {
      const g = { company, amount: 80000, maxDays: 45, bills: [
        { bill_no: '501010001', bill_date: '2026-09-01', due_date: '2026-10-01', days: 45, amount: 50000, inv_total: 250000, paid: 200000 },
        { bill_no: '501010002', bill_date: '2026-10-05', due_date: '2026-11-04', days: 11, amount: 30000, inv_total: 30000, paid: 0 }] };
      // test statement PDF too, so the PDF template can be checked once WATI approves it
      const token = crypto.randomBytes(18).toString('base64url');
      const snap = { ref: 'ST-TEST', code: 'TEST', company, amount: g.amount, notDue: 0, at: new Date().toISOString(), bills: g.bills };
      await sql`INSERT INTO crm_ar_statements (token, card_code, company, data, created_by) VALUES (${token}, 'TEST', ${company}, ${JSON.stringify(snap)}::jsonb, ${me.email || null})`;
      const pdf = email ? await arStatementPdf(await loadConfig(), snap).catch(() => null) : null;
      if (phone) results.push({ via: 'whatsapp', to: phone, ...(await sendReminderWhatsApp(phone, g, `${base}/s/${token}.pdf`)) });
      if (email) results.push({ via: 'email', to: email, ...(await sendReminderEmail(email, g, logo, pdf)) });
    } else {
      const f = { company, invoice: 'TEST/0001', link: base + '/feedback?inv=TEST%2F0001' };
      if (phone) results.push({ via: 'whatsapp', to: phone, ...(await sendFeedbackWhatsApp(phone, f)) });
      if (email) results.push({ via: 'email', to: email, ...(await sendFeedbackEmail(email, f, logo)) });
    }
    await audit(me.email, 'test_send', { kind, results: results.map(r => ({ via: r.via, to: r.to, ok: r.ok, message: r.message })) });
    return send(res, 200, { results });
  }
  if (b.action === 'mail_reread') {   // admin: read again; any staff user: "Make enquiry" on a PO mail
    if (!isAdmin(me) && !(b.enquiry && !['viewer', 'broker', 'fieldvisit'].includes(me.role))) throw fail(403, 'Admins only');
    return send(res, 200, await rereadMail(b.id, { enquiry: !!b.enquiry }));
  }
  if (b.action === 'mail_sync') {
    if (!isAdmin(me)) throw fail(403, 'Admins only');
    return send(res, 200, await runMailSync({ budgetMs: 80000, who: me.email }));
  }
  if (b.action === 'mail_party_save') {   // staff corrections, SAP link, ignore
    const id = Number(b.id); const [p] = await sql`SELECT * FROM crm_mail_party WHERE id = ${id}`;
    if (!p) throw fail(404, 'Not found');
    const F = ['company', 'contact', 'designation', 'mobile', 'phone', 'email', 'website', 'gstin', 'pan', 'address', 'city', 'state', 'pincode', 'segment'];
    const v = {}, edited = new Set(p.edited_fields);
    for (const f of F) { v[f] = p[f]; if (b.fields && f in b.fields) { const n = clean(b.fields[f], f === 'address' ? 400 : 200) || null; if (n !== p[f]) { v[f] = n; edited.add(f); } } }
    if (v.gstin) { v.gstin = v.gstin.toUpperCase(); const e = gstinProblem(v.gstin); if (e) return send(res, 400, { error: e }); }
    let { sap_status: st, card_code: card, match_basis: basis } = p;
    if (b.sap === 'ignore') { st = 'ignored'; }
    else if (b.sap === 'new') { st = 'new'; card = null; basis = 'set by staff'; }
    else if (b.sap === 'unignore') { st = card ? 'existing' : 'new'; }
    else if (b.sap) {
      const code = clean(b.sap, 40).toUpperCase(); const [c] = await sql`SELECT card_code FROM crm_customers WHERE upper(card_code) = ${code}`;
      if (!c) return send(res, 400, { error: 'No SAP customer with code ' + code });
      st = 'existing'; card = c.card_code; basis = 'set by staff';
    }
    await sql`UPDATE crm_mail_party SET company = ${v.company}, contact = ${v.contact}, designation = ${v.designation}, mobile = ${v.mobile}, phone = ${v.phone}, email = ${v.email},
        website = ${v.website}, gstin = ${v.gstin}, pan = ${v.pan}, address = ${v.address}, city = ${v.city}, state = ${v.state}, pincode = ${v.pincode}, segment = ${v.segment},
        sap_status = ${st}, card_code = ${card}, match_basis = ${basis}, suggest_code = CASE WHEN ${st} = 'existing' THEN NULL ELSE suggest_code END,
        edited_fields = ${[...edited]}, updated_at = now() WHERE id = ${id}`;
    await sql`UPDATE crm_mail SET card_code = ${st === 'existing' ? card : null} WHERE party_id = ${id}`;
    await audit(me.email, 'mail_party_save', { id, sap: b.sap || null });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'mail_party_lead') {   // new customer from mail -> lead
    const [p] = await sql`SELECT * FROM crm_mail_party WHERE id = ${Number(b.id)}`;
    if (!p) throw fail(404, 'Not found');
    if (p.lead_id) return send(res, 200, { ok: true, id: p.lead_id });
    const prod = asList(p.products).slice(0, 3).map(x => [x.item, x.grade, x.size].filter(Boolean).join(' ')).join('; ');
    const est = asList(p.products).reduce((a, x) => a + (/^(mt|ton|tons|tonne|tonnes|t)$/i.test(x.unit || '') ? Number(String(x.qty).replace(/[^\d.]/g, '')) || 0 : 0), 0);
    const notes = [p.last_summary, p.gstin && 'GSTIN ' + p.gstin, p.address, p.via_portal && 'Via ' + p.via_portal, `From ${p.mails} mail(s) to info@bharatsteels.in`].filter(Boolean).join('\n');
    const [{ id }] = await sql`INSERT INTO crm_leads (company, contact, phone, email, city, segment, product, est_mt, source, stage, owner_email, next_action_at, notes, created_by)
      VALUES (${p.company || p.contact || p.email || 'Unknown'}, ${p.contact}, ${phoneDigits(p.mobile || p.phone) || null}, ${p.email}, ${p.city}, ${null}, ${clean(prod, 120) || null},
        ${est || null}, ${p.via_portal || 'Email'}, 'new', ${clean(b.owner_email, 120).toLowerCase() || me.email}, ${new Date(Date.now() + 864e5 + 330 * 6e4).toISOString().slice(0, 10)}, ${notes}, ${me.email})
      RETURNING id`;
    await sql`UPDATE crm_mail_party SET lead_id = ${id}, updated_at = now() WHERE id = ${p.id}`;
    await audit(me.email, 'mail_party_lead', { party: p.id, lead: id });
    return send(res, 200, { ok: true, id });
  }

  if (b.action === 'mail_quote_draft') {   // quotation straight from a customer's mail: requirement lines matched to the SAP item master
    const [p] = await sql`SELECT * FROM crm_mail_party WHERE id = ${Number(b.id)}`;
    if (!p) throw fail(404, 'Not found');
    const cfg = await loadConfig();
    // only the customer's latest mail counts: its items, and the quotation is sent back as a reply to it (older mails are ignored)
    // the mail picked in the list (each mail is its own request); from the company window: its latest mail
    let [cur] = b.mail_id ? await sql`SELECT id, graph_id, mailbox, extracted, has_attachments, attachments, subject, from_email, card_code FROM crm_mail WHERE id = ${String(b.mail_id)} AND party_id = ${p.id}` : [];
    if (!cur) [cur] = await sql`SELECT id, graph_id, mailbox, extracted, has_attachments, attachments, subject, from_email, card_code FROM crm_mail WHERE party_id = ${p.id} AND status <> 'error' ORDER BY received_at DESC LIMIT 1`;
    const myEnq = cur ? (await enqForMails(sql, [{ ...cur, p_card_code: p.card_code }])).get(String(cur.id)) || null : null;
    if (cur && !b.again) {
      const [q] = await sql`SELECT id, ref, status, mail_id FROM crm_quotes WHERE mail_id = ${cur.id} OR (${myEnq?.id || 0} > 0 AND enquiry_id = ${myEnq?.id || 0} AND status <> 'superseded') ORDER BY (mail_id = ${cur.id}) DESC, id DESC LIMIT 1`;
      if (q) return send(res, 200, { existing: q });
    }
    if (!cur && p.quote_id && !b.again) {
      const [q] = await sql`SELECT id, ref, status, mail_id FROM crm_quotes WHERE id = ${p.quote_id}`;
      if (q && (!cur || !q.mail_id || q.mail_id === cur.id)) return send(res, 200, { existing: q });   // a newer mail since → new quotation
    }
    const products = cur ? asList(cur.extracted?.products).map(x => ({ item: clean(x.item, 80), grade: clean(x.grade, 40), size: clean(x.size, 80), qty: clean(x.qty, 20), unit: clean(x.unit, 12) })).filter(x => x.item) : asList(p.products);
    const enqId = myEnq ? myEnq.id : (b.mail_id ? null : p.enquiry_id);
    let d = enqId ? await draftFromEnquiry(sql, cfg, enqId) : null;   // customer details from the enquiry; its items may hold older mails too
    {
      let sapC = null;
      if (p.card_code) [sapC] = await sql`SELECT card_code, name, gstin, city, state, phone, email FROM crm_customers WHERE card_code = ${p.card_code}`;
      const lines = [];
      for (const it of products.slice(0, 40)) {
        const text = [it.item, it.grade, it.size].filter(Boolean).join(' ');
        if (!text) continue;
        const m = await matchItems(text, 3);
        const best = m[0] && m[0].score >= SURE ? m[0] : null;
        let qty = Number(String(it.qty ?? '').replace(/[^\d.]/g, '')) || 0, unit = String(it.unit || '');
        if (/^(mt|ton|tons|tonne|tonnes|t)$/i.test(unit)) unit = 'MT';
        // pieces asked for: keep the count in Nos and leave the weight (MT) for sales to fill
        const pcs = /^(nos?|pcs?|pieces?|sheets?|plates?|numbers?)$/i.test(unit) ? qty : null;
        const fu = pcs != null ? { qty: 0, uom: best?.uom || 'MT', rate: best ? priceOf(best) || 0 : 0 } : fitUnit(qty, unit, best, cfg);   // Kg (or an impossible tonnage) → Kg at a per-Kg rate
        lines.push({ item_code: best?.item_code || null, description: best ? best.name : text, hsn: best?.hsn || null, uom: fu.uom,
          nos: pcs, qty: fu.qty, rate: fu.rate, disc: 0, src: [text, it.qty && `${it.qty} ${it.unit || ''}`].filter(Boolean).join(' · '), matches: m });
      }
      const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      if (d) d.lines = lines.length ? lines : [{ uom: 'MT', qty: 0, rate: 0 }];
      else d = { company: sapC?.name || p.company || p.contact || '', contact: p.contact || '', phone: phoneDigits(p.mobile || p.phone) || sapC?.phone || '', email: p.email || sapC?.email || '',
        gstin: String(p.gstin || sapC?.gstin || '').toUpperCase(), address: p.address || '', city: p.city || sapC?.city || '', state: p.state || sapC?.state || '', pincode: p.pincode || '',
        card_code: sapC?.card_code || null, quote_date: today, lines, freight: 0, gst_pct: cfg.quote.gstPct, terms: '', delivery: cfg.quote.delivery || '', payment: cfg.quote.payment || '',
        notes: '', owner_email: me.email, source_doc: { name: 'Mail to info@bharatsteels.in', doc_type: 'email' }, create_enquiry: true };
    }
    // PDFs / photos attached to that mail or pasted in its body: read each like an uploaded RFQ (sizes, weights) — these lines replace the ones from the mail text
    const read = [];
    if (cur?.graph_id && b.files !== false) {
      const files = await freshGraphId(sql, cur).then(g => mailFiles(g, { mailbox: cur.mailbox })).catch(e => { read.push({ error: e.message }); return []; });
      const got = await Promise.all(files.slice(0, 4).map(f => ocrDocument({ data: f.data, type: f.type, name: f.name })
        .then(x => ({ name: f.name, inline: f.inline, lines: x.lines || [] })).catch(e => ({ name: f.name, inline: f.inline, lines: [], error: /No items/.test(e.message) ? 'no steel items' : e.message }))));
      read.push(...got);
      const fl = got.flatMap(g => g.lines.map(l => ({ ...l, src: [l.src, g.name].filter(Boolean).join(' · ') })));
      if (fl.length) d.lines = fl.slice(0, 60);
    }
    if (!d.lines?.length) d.lines = [{ uom: 'MT', qty: 0, rate: 0 }];
    d.mail_party_id = p.id; d.mail_id = cur?.id || null;
    d._files = read.map(r => ({ name: r.name, inline: r.inline, lines: r.lines?.length || 0, error: r.error || null }));
    return send(res, 200, { draft: { ...d, ...computeQuote(cfg, d), lines: d.lines.map(l => ({ ...l, ...computeQuote(cfg, { lines: [l] }).lines[0], matches: l.matches })) } });
  }
  if (b.action === 'mail_regret') {   // we can't supply: polite regret mail + enquiry recorded as rejected with the reason
    if (!canEdit(me)) throw fail(403, 'View-only users cannot send');
    const [p] = await sql`SELECT * FROM crm_mail_party WHERE id = ${Number(b.id)}`;
    if (!p) throw fail(404, 'Not found');
    const cfg = await loadConfig();
    const reason = clean(b.reason, 120);
    if (!cfg.rejectReasons.includes(reason)) return send(res, 400, { error: 'Pick the regret reason' });
    const note = clean(b.note, 300) || null;
    if (reason === 'Other' && !note) return send(res, 400, { error: 'Write the reason' });
    const text = cleanMulti(b.message, 6000);
    let mail = null;
    if (b.send_email !== false) {
      if (!text) return send(res, 400, { error: 'Write the message' });
      // reply inside the customer's own mail (the one picked, else their latest), not as a separate new mail
      let [th] = b.reply_to ? await sql`SELECT id, graph_id, subject, mailbox FROM crm_mail WHERE id = ${String(b.reply_to)} AND party_id = ${p.id}` : [];
      if (!th) [th] = await sql`SELECT id, graph_id, subject, mailbox FROM crm_mail WHERE party_id = ${p.id} AND status <> 'error' ORDER BY received_at DESC LIMIT 1`;
      if (th) try { await freshGraphId(sql, th, { reply: true }); } catch { th.graph_id = null; }
      const subj = clean(b.subject, 200) || (th?.subject ? (/^re:/i.test(th.subject) ? th.subject : 'Re: ' + th.subject) : 'Your enquiry – Bharat Steel (Chennai) Pvt. Ltd.');
      mail = await sendPlainEmail({ to: b.to, cc: b.cc, subject: subj, text, thread: th || null });
      if (!mail.ok) return send(res, 400, { error: mail.message });
    }
    // enquiry pipeline: mark the linked enquiry rejected, or open one already rejected so the regret is counted
    // (the enquiry of the mail picked — one company can have several requests open)
    const [rm] = b.reply_to ? await sql`SELECT id, subject, from_email, card_code, extracted FROM crm_mail WHERE id = ${String(b.reply_to)} AND party_id = ${p.id}` : [];
    const rmEnq = rm ? (await enqForMails(sql, [{ ...rm, p_card_code: p.card_code }])).get(String(rm.id)) : null;
    if (rm && asList(rm.extracted?.products).length) p.products = rm.extracted.products;
    let enq = rmEnq ? rmEnq.id : (rm ? null : p.enquiry_id);
    if (enq) {
      await sql`UPDATE crm_enquiries SET status = 'rejected', lost_reason = ${reason}, reject_note = ${note}, updated_at = now(),
        stage_log = stage_log || ${JSON.stringify([{ status: 'rejected', at: new Date().toISOString(), by: me.email, regret: true }])}::jsonb WHERE id = ${enq} AND status IN ('received', 'quoted')`;
    } else {
      enq = await enquiryFromQuote(sql, me, { company: p.company || p.contact || p.email, contact: p.contact, phone: p.mobile || p.phone, email: p.email, gstin: p.gstin,
        address: p.address, city: p.city, state: p.state, pincode: p.pincode, card_code: p.card_code, mail_party_id: p.id, _status: 'rejected',
        lines: asList(p.products).map(x => ({ description: [x.item, x.grade, x.size].filter(Boolean).join(' '), qty: Number(String(x.qty ?? '').replace(/[^\d.]/g, '')) || 0, uom: x.unit || 'MT' })) });
      await sql`UPDATE crm_enquiries SET lost_reason = ${reason}, reject_note = ${note} WHERE id = ${enq}`;
    }
    const regret = { reason, note, at: new Date().toISOString(), by: me.email || me.key, by_name: me.name || null, email: mail ? mail.message : 'not mailed', to: mail ? clean(b.to, 400) : null };
    await sql`UPDATE crm_mail_party SET regret = ${JSON.stringify(regret)}::jsonb, enquiry_id = ${enq}, updated_at = now() WHERE id = ${p.id}`;
    await audit(me.email, 'mail_regret', { party: p.id, reason, enquiry: enq });
    return send(res, 200, { ok: true, regret, message: mail ? mail.message : 'Recorded (no mail sent)' });
  }

  /* ---------------- Quotations (write) ---------------- */
  if (b.action === 'quote_draft') {   // a new quotation pre-filled from an enquiry, lines matched to the SAP item master
    const cfg = await loadConfig();
    const d = await draftFromEnquiry(sql, cfg, Number(b.enquiry_id));
    if (!d) return send(res, 404, { error: 'Enquiry not found' });
    const [open] = await sql`SELECT id, ref, status FROM crm_quotes WHERE enquiry_id = ${d.enquiry_id} AND status IN ('draft', 'sent') ORDER BY id DESC LIMIT 1`;
    return send(res, 200, { draft: { ...d, ...computeQuote(cfg, d), lines: d.lines.map(l => ({ ...l, ...computeQuote(cfg, { lines: [l] }).lines[0], matches: l.matches })) }, existing: open || null });
  }
  if (b.action === 'quote_ocr') {   // read a customer's PDF / photo and build a draft
    const f = b.file || {};
    if (!f.data || !/^(application\/pdf|image\/(jpeg|png|webp))$/.test(f.type || '')) return send(res, 400, { error: 'Upload a PDF, JPG, PNG or WEBP file' });
    if (f.data.length > 4.2e6) return send(res, 400, { error: 'File is too large — keep it under about 3 MB (a phone photo or a PDF of a few pages)' });
    const cfg = await loadConfig();
    let x; try { x = await ocrDocument({ data: f.data, type: f.type, name: f.name }); } catch (e) { return send(res, 400, { error: e.message }); }
    const cu = x.customer || {};
    const chk = await sapCheck(sql, { company: cu.company || '', phone: cu.phone, email: cu.email, gstin: cu.gstin, city: cu.city });
    let sapC = null;
    if (chk.status === 'existing' && chk.code) [sapC] = await sql`SELECT card_code, name, gstin, city, state, phone, email FROM crm_customers WHERE card_code = ${chk.code}`;
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const d = { company: sapC?.name || cu.company || '', contact: cu.contact || '', phone: phoneDigits(cu.phone) || sapC?.phone || '', email: cu.email || sapC?.email || '',
      gstin: String(cu.gstin || sapC?.gstin || '').toUpperCase(), address: cu.address || '', city: cu.city || sapC?.city || '', state: cu.state || sapC?.state || '', pincode: cu.pincode || '',
      card_code: sapC?.card_code || null, quote_date: today, lines: x.lines, freight: 0, gst_pct: cfg.quote.gstPct, terms: '',
      delivery: x.delivery || cfg.quote.delivery || '', payment: x.payment || cfg.quote.payment || '', notes: [x.doc_ref && `Your ref: ${x.doc_ref}`, x.remarks].filter(Boolean).join('\n'),
      owner_email: me.email, source_doc: { name: clean(f.name, 120), type: f.type, doc_type: x.doc_type, doc_ref: x.doc_ref } };
    return send(res, 200, { draft: { ...d, ...computeQuote(cfg, d), lines: x.lines.map(l => ({ ...l, ...computeQuote(cfg, { lines: [l] }).lines[0], matches: l.matches })) },
      sap: { status: chk.status, code: chk.code || chk.suggest || null, name: chk.name || null } });
  }
  if (b.action === 'gst_cert_file') {   // a GST certificate attached to a lead / enquiry -> company, GSTIN and address for that form
    const [f] = await sql`SELECT * FROM crm_files WHERE id = ${Number(b.file_id)} AND kind IN ('lead', 'wa', 'enq', 'kyc')`;
    if (!f) return send(res, 404, { error: 'File not found' });
    const r = await readGstCert(sql, f, { force: !!b.force });
    return send(res, 200, r);
  }
  if (b.action === 'quote_from_file') {   // a file on a lead (customer's WhatsApp photo / PDF, or one the team attached) read into a quotation for that lead
    const [f] = await sql`SELECT * FROM crm_files WHERE id = ${Number(b.file_id)} AND kind IN ('lead', 'wa', 'enq')`;
    const [en] = b.enquiry_id ? await sql`SELECT * FROM crm_enquiries WHERE id = ${Number(b.enquiry_id)}` : [];
    const [l] = b.lead_id ? await sql`SELECT * FROM crm_leads WHERE id = ${Number(b.lead_id)}` : en ? [{ ...en, id: en.lead_id, owner_email: en.owner_email }] : [];
    if (!f || !l) return send(res, 404, { error: 'File or lead not found' });
    const type = String(f.content_type || '').toLowerCase();
    if (!/^(application\/pdf|image\/(jpeg|png|webp))$/.test(type)) return send(res, 400, { error: 'Only a PDF, JPG, PNG or WEBP can be read into a quotation' });
    let buf;
    try {
      if (!f.pathname || blobAccess() === 'public') buf = Buffer.from(await (await fetch(f.url, { signal: AbortSignal.timeout(30000) })).arrayBuffer());
      else { const r = await blobGet(f.pathname, { access: 'private' }); if (!r || r.statusCode !== 200) throw new Error('not in storage'); buf = Buffer.from(await new Response(r.stream).arrayBuffer()); }
    } catch (e) { return send(res, 400, { error: 'Could not open the file: ' + e.message }); }
    if (buf.length > 4.5e6) return send(res, 400, { error: 'File is too large to read (over 4.5 MB)' });
    const cfg = await loadConfig();
    let x; try { x = await ocrDocument({ data: buf.toString('base64'), type, name: f.name }); } catch (e) { return send(res, 400, { error: e.message }); }
    const cu = x.customer || {};
    const [enq] = en ? [en] : l.id ? await sql`SELECT id FROM crm_enquiries WHERE lead_id = ${l.id} AND status IN ('received', 'quoted') ORDER BY id DESC LIMIT 1` : [];
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const d = { company: l.company || cu.company || '', contact: l.contact || cu.contact || '', phone: phoneDigits(l.phone) || phoneDigits(cu.phone) || '', email: l.email || cu.email || '',
      gstin: String(l.gstin || cu.gstin || '').toUpperCase(), address: l.address || cu.address || '', city: l.city || cu.city || '', state: l.state || cu.state || '', pincode: l.pincode || cu.pincode || '',
      card_code: l.card_code || null, lead_id: l.id, enquiry_id: enq?.id || null, create_enquiry: !enq, quote_date: today, lines: x.lines, freight: 0, gst_pct: cfg.quote.gstPct, terms: '',
      delivery: x.delivery || cfg.quote.delivery || '', payment: x.payment || cfg.quote.payment || '', notes: [x.doc_ref && `Your ref: ${x.doc_ref}`, x.remarks].filter(Boolean).join('\n'),
      owner_email: l.owner_email || me.email, source_doc: { name: clean(f.name, 120), type, doc_type: x.doc_type, doc_ref: x.doc_ref } };
    return send(res, 200, { draft: { ...d, ...computeQuote(cfg, d), lines: x.lines.map(ln => ({ ...ln, ...computeQuote(cfg, { lines: [ln] }).lines[0], matches: ln.matches })) } });
  }
  if (b.action === 'enq_ocr') {   // read a customer's PDF / photo (RFQ, BOM, PO, handwritten note, WhatsApp screenshot) into a new enquiry
    const f = b.file || {};
    if (!f.data || !/^(application\/pdf|image\/(jpeg|png|webp))$/.test(f.type || '')) return send(res, 400, { error: 'Upload a PDF, JPG, PNG or WEBP file' });
    if (f.data.length > 4.2e6) return send(res, 400, { error: 'File is too large — keep it under about 3 MB (a phone photo or a PDF of a few pages)' });
    let x; try { x = await ocrDocument({ data: f.data, type: f.type, name: f.name }); } catch (e) { return send(res, 400, { error: e.message }); }
    const cu = x.customer || {};
    const chk = await sapCheck(sql, { company: cu.company || '', phone: cu.phone, email: cu.email, gstin: cu.gstin, city: cu.city });
    let sapC = null;
    if (chk.status === 'existing' && chk.code) [sapC] = await sql`SELECT card_code, name, gstin, city, state, phone, email FROM crm_customers WHERE card_code = ${chk.code}`;
    const UNIT = u => { u = String(u || '').toLowerCase(); return /^(mt|ton|tons|tonne|tonnes|t)$/.test(u) ? 'MT' : /^kgs?$/.test(u) ? 'Kg' : /^(nos?|pcs?|pieces?|numbers?|plates?)$/.test(u) ? 'Nos'
      : /^sheets?$/.test(u) ? 'Sheets' : /^coils?$/.test(u) ? 'Coils' : /^(m|mtr|mtrs|meters?|metres?)$/.test(u) ? 'Mtr' : 'MT'; };
    const items = (x.raw || []).slice(0, 40).map(l => {
      const dims = [l.thickness_mm && l.thickness_mm + 'mm', l.width_mm, l.length_mm].filter(Boolean).join(' x ');
      const byWeight = l.weight_mt && !/^(mt|ton|tons|tonne|tonnes|t)$/i.test(l.uom || '') && UNIT(l.uom) !== 'MT';
      return { product: clean(l.product && !/^other$/i.test(l.product) ? l.product : l.description, 120), grade: clean(l.grade, 40),
        size: clean(l.section_size || dims || '', 80), qty: byWeight ? l.weight_mt : (l.qty || l.weight_mt || 0), unit: byWeight ? 'MT' : (l.qty ? UNIT(l.uom) : 'MT'),
        note: clean([l.description, l.notes].filter(Boolean).join(' · '), 300) };
    }).filter(i => i.product);
    const pre = { company: sapC?.name || cu.company || '', contact: cu.contact || '', phone: phoneDigits(cu.phone) || sapC?.phone || '', email: cu.email || sapC?.email || '',
      gstin: String(cu.gstin || sapC?.gstin || '').toUpperCase(), address: cu.address || '', city: cu.city || sapC?.city || '', state: cu.state || sapC?.state || '',
      pincode: cu.pincode || '', items: items.length ? items : [{ unit: 'MT' }], delivery_at: x.delivery || '',
      source_detail: clean([x.doc_type, x.doc_ref && 'ref ' + x.doc_ref, f.name].filter(Boolean).join(' · '), 160),
      remarks: [x.doc_ref && `Customer ref: ${x.doc_ref}`, x.payment && `Payment: ${x.payment}`, x.remarks, ...items.filter(i => i.note).map(i => `${i.product}: ${i.note}`)].filter(Boolean).join('\n').slice(0, 2500) };
    return send(res, 200, { pre, sap: { status: chk.status, code: chk.code || chk.suggest || null, name: chk.name || null }, lines: items.length });
  }
  if (b.action === 'quote_save') {
    const cfg = await loadConfig();
    try {
      // a quotation read from a document, with no enquiry yet: open one so the sales pipeline sees it
      if (!b.id && !b.enquiry_id && b.create_enquiry) b.enquiry_id = await enquiryFromQuote(sql, me, b);
      const r = await saveQuote(sql, cfg, me, b);
      await quoteLead(sql, me, r.id).catch(() => null);
      // a converted quotation edited before it reached SAP: its SAP row is built again from the new lines
      await sapOutSchema(sql);
      if ((await sql`SELECT 1 FROM crm_sap_out WHERE quote_id = ${r.id} AND status IN ('needs_fix', 'waiting_bp', 'queued', 'failed')`).length)
        await queueSapOrder(sql, cfg, r.id, { who: me.email }).catch(() => null);
      if (Number(b.mail_party_id)) {
        await sql`UPDATE crm_mail_party SET quote_id = ${r.id}, enquiry_id = COALESCE(${b.enquiry_id || null}::int, enquiry_id), updated_at = now() WHERE id = ${Number(b.mail_party_id)}`;
        const [ml] = b.mail_id ? await sql`SELECT id FROM crm_mail WHERE id = ${String(b.mail_id)} AND party_id = ${Number(b.mail_party_id)}` : [];
        if (ml) await sql`UPDATE crm_quotes SET mail_id = ${ml.id} WHERE id = ${r.id}`;
      }
      return send(res, 200, { ok: true, ...r, enquiry_id: b.enquiry_id || null });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (b.action === 'quote_send') {
    try { return send(res, 200, await sendQuote(sql, await loadConfig(), me, Number(b.id), b)); } catch (e) { return send(res, 400, { error: e.message, ...(e.confirmOther ? { confirm_other: true } : {}) }); }
  }
  if (b.action === 'quote_delete') {   // admin: remove a wrong / test quotation for good
    if (!isAdmin(me)) throw fail(403, 'Only an admin can delete a quotation');
    const [q] = await sql`SELECT id, ref, company FROM crm_quotes WHERE id = ${Number(b.id)}`;
    if (!q) return send(res, 200, { ok: true });
    await sql`UPDATE crm_mail_party SET quote_id = NULL WHERE quote_id = ${q.id}`;
    await sql`UPDATE crm_quotes SET parent_id = NULL WHERE parent_id = ${q.id}`;
    await sql`DELETE FROM crm_quotes WHERE id = ${q.id}`;
    await audit(me.email, 'quote_delete', { ref: q.ref, company: q.company });
    return send(res, 200, { ok: true, ref: q.ref });
  }
  if (b.action === 'sapout_list') return send(res, 200, { ...(await sapOrdersList(sql, { status: b.status })), settings: sapOutCfg(await loadConfig()), admin: isAdmin(me) });
  if (b.action === 'sapout_send') {   // ➜ Send to SAP (a converted quotation), or send again after fixing it
    if (!canEdit(me)) throw fail(403, 'Read-only access');
    try { const r = await queueSapOrder(sql, await loadConfig(), Number(b.quote_id), { who: me.email, mode: isAdmin(me) ? b.mode : undefined });
      await audit(me.email, 'sapout_send', { quote: r.quote_ref, status: r.status });
      return send(res, 200, { ok: true, status: r.status, problems: r.problems, mode: r.mode }); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (b.action === 'sapout_cancel') {
    if (!canEdit(me)) throw fail(403, 'Read-only access');
    const [o] = await sql`SELECT quote_id, status FROM crm_sap_out WHERE id = ${Number(b.id)}`;
    if (!o) return send(res, 404, { error: 'Not found' });
    if (!['needs_fix', 'waiting_bp', 'queued', 'failed'].includes(o.status)) return send(res, 400, { error: o.status === 'posted' ? 'Already in SAP — cancel or close it in SAP' : 'It is being sent right now' });
    await dropSapOrder(sql, o.quote_id, me.email, clean(b.reason, 120) || 'cancelled by user'); await audit(me.email, 'sapout_cancel', { id: Number(b.id) });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'sapout_settings') {
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    const v = { auto: !!b.auto, mode: b.mode === 'order' ? 'order' : 'draft' };
    await sql`UPDATE crm_config SET data = jsonb_set(data, '{sapOrders}', ${JSON.stringify(v)}::jsonb), updated_at = now(), updated_by = ${me.email} WHERE id = 1`;
    await audit(me.email, 'sapout_settings', v); return send(res, 200, { ok: true, settings: v });
  }
  if (b.action === 'sapout_quote') {   // the quotation screen: this quotation's SAP state
    await sapOutSchema(sql);
    const [o] = await sql`SELECT id, status, mode, doc_num, error, problems FROM crm_sap_out WHERE quote_id = ${Number(b.quote_id)} AND status <> 'cancelled' ORDER BY id DESC LIMIT 1`;
    return send(res, 200, { row: o || null });
  }
  if (b.action === 'quote_status') {
    try { const sap = await setQuoteStatus(sql, me, Number(b.id), String(b.status), b.reason);
      return send(res, 200, { ok: true, sap: sap && !sap.sapError ? { status: sap.status, problems: sap.problems, mode: sap.mode } : sap }); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (b.action === 'quote_revive') {   // an expired quotation brought back to Sent with a new validity date and the reason
    if (!canEdit(me)) throw fail(403, 'Read-only access');
    await qnSchema(sql);
    const [q] = await sql`SELECT id, ref, status, valid_until, company, card_code, lead_id, enquiry_id FROM crm_quotes WHERE id = ${Number(b.id)}`;
    if (!q) throw fail(404, 'Quotation not found');
    if (q.status !== 'expired') throw fail(400, `${q.ref} is not expired`);
    const reason = cleanMulti(b.reason, 500); if (!reason) throw fail(400, 'Write the reason for reviving it');
    const until = String(b.valid_until || ''), todayIst = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until < todayIst) throw fail(400, 'Pick the new "valid until" date (today or later)');
    const who = me.email || me.key, entry = { at: new Date().toISOString(), by: who, reason, from: q.valid_until, to: until };
    await sql`UPDATE crm_quotes SET status = 'sent', valid_until = ${until}, updated_at = now(), revive_log = COALESCE(revive_log, '[]'::jsonb) || ${JSON.stringify([entry])}::jsonb WHERE id = ${q.id}`;
    await sql`INSERT INTO crm_activities (card_code, lead_id, enquiry_id, quote_id, type, subject, notes, done, owner_email, created_by)
      VALUES (${q.card_code}, ${q.lead_id}, ${q.enquiry_id}, ${q.id}, 'note', ${'Quotation ' + q.ref + ' revived – valid till ' + until}, ${reason}, true, ${who}, ${who})`.catch(() => null);
    await audit(who, 'quote_revive', { ref: q.ref, until, reason });
    return send(res, 200, { ok: true, valid_until: until });
  }
  if (b.action === 'quote_revise') {
    try { return send(res, 200, await reviseQuote(sql, me, Number(b.id), b.to_type || null)); } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (b.action === 'quote_delete') {
    const [q] = await sql`SELECT id, ref, status, parent_id FROM crm_quotes WHERE id = ${Number(b.id)}`;
    if (!q) return send(res, 404, { error: 'Quotation not found' });
    if (q.status !== 'draft') return send(res, 400, { error: 'Only a draft can be deleted — a sent quotation stays on record' });
    await sql`DELETE FROM crm_quotes WHERE id = ${q.id}`;
    if (q.parent_id) await sql`UPDATE crm_quotes SET status = 'sent' WHERE id = ${q.parent_id} AND status = 'superseded'`;   // back to the previous revision
    await audit(me.email, 'quote_delete', { ref: q.ref });
    return send(res, 200, { ok: true });
  }

  if (b.action === 'enq_save') {
    const company = clean(b.company, 200), contact = clean(b.contact, 120), phone = phoneDigits(b.phone);
    if (!company) return send(res, 400, { error: 'Enter the company name' });
    // enquiries opened by themselves from a mail may have only an email; one way to reach the customer is enough
    if (phone && phone.replace(/^(91|0)(?=\d{10}$)/, '').length < 10) return send(res, 400, { error: 'Enter a valid mobile number' });
    if (!phone && !/@/.test(String(b.email || ''))) return send(res, 400, { error: 'Enter a mobile number or an email' });
    const gstin = clean(b.gstin, 15).toUpperCase() || null;
    if (gstin) { const e = gstinProblem(gstin); if (e) return send(res, 400, { error: e }); }
    let status = ENQ_PICK.includes(b.status) ? b.status : 'received';
    if (status === 'rejected' && !clean(b.lost_reason, 120)) return send(res, 400, { error: 'Pick the rejection reason' });
    if (status === 'rejected' && clean(b.lost_reason, 120) === 'Other' && !clean(b.reject_note, 300)) return send(res, 400, { error: 'Write the rejection reason' });
    if (status === 'quoted' && !(Number(b.quote_value) > 0)) return send(res, 400, { error: 'Enter the quote value when marking Quote shared' });
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 30).map(x => ({ product: clean(x.product, 120), grade: clean(x.grade, 40), size: clean(x.size, 80),
      qty: Math.max(0, Number(x.qty) || 0), unit: ['MT', 'Kg', 'Nos', 'Sheets', 'Coils', 'Mtr'].includes(x.unit) ? x.unit : 'MT' })).filter(x => x.product);
    if (!items.length) return send(res, 400, { error: 'Add at least one product line' });
    const total = items.reduce((a, x) => a + (x.unit === 'MT' ? x.qty : x.unit === 'Kg' ? x.qty / 1000 : 0), 0);
    const staffKeys = (await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit')`).map(r => r.k);
    let owner = clean(b.owner_email, 120).toLowerCase() || me.email;
    if (!staffKeys.includes(owner)) return send(res, 400, { error: 'Pick the enquiry owner from the staff list' });
    const transferTo = clean(b.transfer_to, 120).toLowerCase();
    if (transferTo && !staffKeys.includes(transferTo)) return send(res, 400, { error: 'Pick who to transfer to from the staff list' });
    // a medium no longer offered (e.g. the old "Vijayalakshmi") stays as it is when the enquiry is saved again
    const [{ source: oldSrc = null } = {}] = Number(b.id) && !ENQ_SOURCES.includes(b.source) ? await sql`SELECT source FROM crm_enquiries WHERE id = ${Number(b.id)}` : [];
    const v = { designation: clean(b.designation, 100) || null, email: clean(b.email, 160).toLowerCase() || null, address: clean(b.address, 400) || null,
      city: clean(b.city, 80) || null, state: clean(b.state, 60) || null, pincode: (String(b.pincode || '').match(/[1-9][0-9]{5}/) || [null])[0],
      source: ENQ_SOURCES.includes(b.source) || b.source === oldSrc ? b.source : 'Other', source_detail: clean(b.source_detail, 160) || null,
      required_by: dateOrNull(b.required_by), delivery_at: clean(b.delivery_at, 200) || null, remarks: cleanMulti(b.remarks, 4000) || null,
      quote: b.quote_value === '' || b.quote_value == null ? null : Math.max(0, Number(b.quote_value) || 0),
      lost: status === 'rejected' ? clean(b.lost_reason, 120) : null, reject_note: status === 'rejected' ? clean(b.reject_note, 300) || null : null,
      po_ref: clean(b.po_ref, 80) || null, lead: Number(b.lead_id) || null, enq_date: dateOrNull(b.enq_date) };
    const chk = await sapCheck(sql, { company, gstin, phone, email: v.email, city: v.city, pincode: v.pincode });
    let card = chk.status === 'existing' ? chk.code : null;
    const linkCode = clean(b.card_code, 40);   // staff linking a "possible" SAP match by hand
    if (linkCode) { const [c] = await sql`SELECT card_code FROM crm_customers WHERE upper(card_code) = ${linkCode.toUpperCase()} AND in_sap`; if (!c) return send(res, 400, { error: 'No SAP customer with code ' + linkCode }); card = c.card_code; }
    let id = Number(b.id) || null, prev = null, ref;
    // order received + customer already in SAP (BP made earlier, e.g. for an SAP quote) -> straight to BP created
    if (status === 'order_received' && card) status = 'bp_created';
    if (id) {
      [prev] = await sql`SELECT owner_email, ref, status, card_code FROM crm_enquiries WHERE id = ${id}`;
      if (!prev) throw fail(404, 'Enquiry not found');
      ref = prev.ref;
      if (!card && prev.card_code && prev.status === 'bp_created') card = prev.card_code;
      if (status === 'order_received' && prev.status === 'bp_created') status = 'bp_created';
      await sql`UPDATE crm_enquiries SET enq_date = COALESCE(${v.enq_date}::date, enq_date), company = ${company}, contact = ${contact}, designation = ${v.designation}, phone = ${phone}, email = ${v.email},
          gstin = ${gstin}, address = ${v.address}, city = ${v.city}, state = ${v.state}, pincode = ${v.pincode}, source = ${v.source}, source_detail = ${v.source_detail},
          items = ${JSON.stringify(items)}::jsonb, total_qty = ${total || null}, required_by = ${v.required_by}, delivery_at = ${v.delivery_at}, remarks = ${v.remarks},
          status = ${status}, quote_value = ${v.quote}, lost_reason = ${v.lost}, reject_note = ${v.reject_note}, po_ref = ${v.po_ref}, owner_email = ${owner}, card_code = ${card},
          sap_status = ${card ? 'existing' : chk.status},
          match_basis = ${chk.basis || null}, suggest_code = ${chk.code || chk.suggest || null}, lead_id = ${v.lead}, updated_at = now() WHERE id = ${id}`;
    } else {
      const yy = String(new Date(Date.now() + 330 * 6e4).getUTCFullYear()).slice(2);
      for (let attempt = 0; attempt < 3 && !id; attempt++) {
        const [{ n }] = await sql`SELECT COALESCE(MAX(substring(ref from 8)::int), 0) + 1 + ${attempt} AS n FROM crm_enquiries WHERE ref LIKE ${'ENQ-' + yy + '-%'}`;
        ref = `ENQ-${yy}-${String(n).padStart(4, '0')}`;
        try {
          [{ id }] = await sql`INSERT INTO crm_enquiries (ref, enq_date, company, contact, designation, phone, email, gstin, address, city, state, pincode, source, source_detail,
              items, total_qty, required_by, delivery_at, remarks, status, quote_value, lost_reason, owner_email, card_code, sap_status, match_basis, suggest_code, lead_id, created_by)
            VALUES (${ref}, COALESCE(${v.enq_date}::date, CURRENT_DATE), ${company}, ${contact}, ${v.designation}, ${phone}, ${v.email}, ${gstin}, ${v.address}, ${v.city}, ${v.state}, ${v.pincode},
              ${v.source}, ${v.source_detail}, ${JSON.stringify(items)}::jsonb, ${total || null}, ${v.required_by}, ${v.delivery_at}, ${v.remarks}, ${status}, ${v.quote}, ${v.lost},
              ${owner}, ${card}, ${card ? 'existing' : chk.status}, ${chk.basis || null}, ${chk.code || chk.suggest || null}, ${v.lead}, ${me.email}) RETURNING id`;
          await sql`UPDATE crm_enquiries SET reject_note = ${v.reject_note}, po_ref = ${v.po_ref} WHERE id = ${id}`;
        } catch (e) { if (!/duplicate key/.test(e.message)) throw e; }
      }
      if (!id) throw fail(500, 'Could not number the enquiry, please try again');
    }
    // every enquiry belongs to a lead: link the customer's existing lead (same GSTIN, mobile, email or company name), else create one
    let leadNote = null;
    {
      const [cur] = await sql`SELECT lead_id FROM crm_enquiries WHERE id = ${id}`;
      if (!cur?.lead_id) {
        const p10 = String(phone || '').replace(/\D/g, '').slice(-10), cn = String(company || '').toLowerCase().replace(/\b(m\/s|the|pvt|private|ltd|limited|llp)\b/g, '').replace(/[^a-z0-9]/g, '');
        const NONDIG = '[^0-9]', WORDS = '\\m(m/s|the|pvt|private|ltd|limited|llp)\\M', NONAL = '[^a-z0-9]';
        const [hit] = await sql`SELECT id FROM crm_leads WHERE (${gstin || ''} <> '' AND upper(gstin) = ${gstin || ''})
            OR (${p10} <> '' AND right(regexp_replace(COALESCE(phone, ''), ${NONDIG}, '', 'g'), 10) = ${p10})
            OR (${v.email || ''} <> '' AND lower(email) = ${v.email || ''})
            OR (${cn.length >= 4} AND regexp_replace(regexp_replace(lower(company), ${WORDS}, '', 'g'), ${NONAL}, '', 'g') = ${cn})
          ORDER BY (stage NOT IN ('won', 'lost')) DESC, id DESC LIMIT 1`;
        let lid = hit?.id || null, made = false;
        if (!lid) {
          const r = await ensureLead(sql, { phone, email: v.email, contact, designation: v.designation, gstin, address: v.address, city: v.city, state: v.state, pincode: v.pincode,
            source: v.source, source_detail: v.source_detail, remarks: v.remarks, by: me.email },
            { company, items, ref, owner: transferTo || owner, card, sap_status: card ? 'existing' : chk.status, basis: chk.basis || null, suggest: chk.code || chk.suggest || null });
          lid = r?.id || null; made = !!r?.created;
        }
        if (lid) {
          await sql`UPDATE crm_enquiries SET lead_id = ${lid} WHERE id = ${id}`;
          if (made) await sql`INSERT INTO crm_lead_log (lead_id, who, action, to_owner, to_stage) VALUES (${lid}, ${me.email || me.key}, 'create', ${transferTo || owner}, 'new')`.catch(() => null);
          leadNote = { id: lid, created: made };
        }
      }
    }
    // stage history + order / BP timestamps
    if (!prev || prev.status !== status) {
      await sql`UPDATE crm_enquiries SET stage_log = stage_log || ${JSON.stringify([{ status, at: new Date().toISOString(), by: me.email }])}::jsonb,
          order_at = CASE WHEN ${status} IN ('order_received', 'bp_created') THEN COALESCE(order_at, now()) ELSE order_at END,
          bp_at = CASE WHEN ${status} = 'bp_created' THEN COALESCE(bp_at, now()) ELSE bp_at END WHERE id = ${id}`;
    }
    // first follow-up straight from the form
    const due = dateOrNull(b.follow_up_at);
    if (due) await sql`INSERT INTO crm_activities (enquiry_id, card_code, type, subject, follow_up_at, follow_up_ts, owner_email, created_by)
      VALUES (${id}, ${card}, 'call', ${clean(b.follow_up_note, 200) || 'Follow up on enquiry ' + ref}, ${due}, ${followTs(due, b.follow_up_time)}, ${transferTo || owner}, ${me.email})`;
    // tell the owner on WhatsApp when someone else gives them the enquiry
    const notes = [];
    const details = items.slice(0, 3).map(x => [x.product, x.grade, x.size, x.qty ? x.qty + ' ' + x.unit : ''].filter(Boolean).join(' ')).join('; ') + (items.length > 3 ? ` +${items.length - 3} more` : '');
    const tell = async (key, why) => {
      if (key === me.email) return;
      const [u] = await sql`SELECT name, mobile FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${key}`;
      const r = u?.mobile ? await sendEnquiryAssigned(u.mobile, { name: (u.name || '').split(' ')[0], ref, company, details, by: me.name || me.email }) : { ok: false, message: 'No mobile number for ' + (u?.name || key) };
      notes.push({ why, to: u?.name || key, ok: r.ok, message: r.message });
    };
    if (transferTo && transferTo !== owner) {
      await sql`UPDATE crm_enquiries SET owner_email = ${transferTo}, transfers = transfers || ${JSON.stringify([{ from: owner, to: transferTo, by: me.email, at: new Date().toISOString(), note: clean(b.transfer_note, 300) || null }])}::jsonb WHERE id = ${id}`;
      await sql`UPDATE crm_activities SET owner_email = ${transferTo}, reminded_at = NULL, remind_result = NULL WHERE enquiry_id = ${id} AND NOT done`;
      await tell(transferTo, 'transfer');
      owner = transferTo;
    } else if (!prev ? owner !== me.email : prev.owner_email !== owner) {
      if (prev) {
        await sql`UPDATE crm_enquiries SET transfers = transfers || ${JSON.stringify([{ from: prev.owner_email, to: owner, by: me.email, at: new Date().toISOString() }])}::jsonb WHERE id = ${id}`;
        await sql`UPDATE crm_activities SET owner_email = ${owner}, reminded_at = NULL, remind_result = NULL WHERE enquiry_id = ${id} AND NOT done`;
      }
      await tell(owner, prev ? 'owner changed' : 'assigned');
    }
    // made from a lead still waiting in "To validate": the enquiry is the validation — the lead leaves the queue and goes to the enquiry owner
    if (!prev && v.lead) {
      const [pl] = await sql`SELECT id, review, owner_email FROM crm_leads WHERE id = ${v.lead}`;
      if (pl?.review === 'pending') {
        await sql`UPDATE crm_leads SET review = NULL, review_by = ${me.email}, review_at = now(), owner_email = ${owner}, company = ${company},
            stage = CASE WHEN stage = 'new' THEN 'contacted' ELSE stage END, updated_at = now() WHERE id = ${pl.id}`;
        await sql`UPDATE crm_activities SET owner_email = ${owner}, reminded_at = NULL WHERE lead_id = ${pl.id} AND NOT done`;
        await sql`INSERT INTO crm_lead_log (lead_id, who, action, from_owner, to_owner, note) VALUES (${pl.id}, ${me.email}, 'forward', ${pl.owner_email || null}, ${owner}, ${'Enquiry ' + ref + ' created'})`.catch(() => null);
      }
    }
    // Regret mail to the customer (Cc sales@bharatsteels.in by default), sent from info@ — in the customer's own mail thread when the enquiry came by mail
    if (status === 'rejected' && (!prev || prev.status !== 'rejected') && b.regret_mail && typeof b.regret_mail === 'object') {
      const rm = b.regret_mail, to = clean(rm.to, 400), text = cleanMulti(rm.text, 6000);
      let r;
      if (!/@/.test(to)) r = { ok: false, message: 'no customer email given' };
      else if (!text) r = { ok: false, message: 'message was empty' };
      else {
        const [th] = await sql`SELECT m.id, m.graph_id, m.subject, m.mailbox FROM crm_mail m JOIN crm_mail_party p ON p.id = m.party_id
            WHERE p.enquiry_id = ${id} AND m.status <> 'error' ORDER BY m.received_at DESC LIMIT 1`.catch(() => []);
        if (th) try { await freshGraphId(sql, th, { reply: true }); } catch { th.graph_id = null; }
        const subject = clean(rm.subject, 200) || (th?.subject ? (/^re:/i.test(th.subject) ? th.subject : 'Re: ' + th.subject) : `Your enquiry ${ref} – Bharat Steel (Chennai) Pvt. Ltd.`);
        r = await sendPlainEmail({ to, cc: clean(rm.cc, 400) || null, subject, text, thread: th || null }).catch(err => ({ ok: false, message: err.message }));
      }
      notes.push({ why: 'regret_mail', to, ok: r.ok, message: r.message });
      await sql`INSERT INTO crm_activities (enquiry_id, card_code, type, subject, notes, done, owner_email, created_by)
        VALUES (${id}, ${card}, 'email', ${r.ok ? 'Regret mail sent to customer' : 'Regret mail NOT sent'}, ${(r.ok ? 'To ' + to + (clean(rm.cc, 400) ? ', cc ' + clean(rm.cc, 400) : '') : r.message) || null}, true, ${owner}, ${me.email})`;
      await audit(me.email, 'enq_regret_mail', { id, ref, to, ok: r.ok });
    }
    // Regret to the customer on WhatsApp (WATI template bsc_customer_regret)
    if (status === 'rejected' && (!prev || prev.status !== 'rejected') && b.regret_wa && typeof b.regret_wa === 'object') {
      const rw = b.regret_wa, ph = phoneDigits(rw.phone);
      const r = !/^(91)?[6-9][0-9]{9}$/.test(ph || '') ? { ok: false, message: 'no valid customer mobile' }
        : await sendCustomerRegret(ph, { name: clean(rw.name, 60) || 'Sir / Madam', ref, reason: clean(rw.reason, 300) }).catch(err => ({ ok: false, message: err.message }));
      notes.push({ why: 'regret_wa', to: ph, ok: r.ok, message: r.message });
      await sql`INSERT INTO crm_activities (enquiry_id, card_code, type, subject, notes, done, owner_email, created_by)
        VALUES (${id}, ${card}, 'whatsapp', ${r.ok ? 'Regret WhatsApp sent to customer' : 'Regret WhatsApp NOT sent'}, ${(r.ok ? 'To +' + ph : r.message) || null}, true, ${owner}, ${me.email})`;
      await audit(me.email, 'enq_regret_wa', { id, ref, to: ph, ok: r.ok });
    }
    // Regret: tell the person the enquiry came from (Source — e.g. Vijayalakshmi, who passed it to Varsha) on WhatsApp, else by mail
    if (status === 'rejected' && (!prev || prev.status !== 'rejected')) {
      const [x] = await sql`SELECT COALESCE(transfers->0->>'from', owner_email) AS src FROM crm_enquiries WHERE id = ${id}`;
      const src = x?.src;
      if (src && src !== me.email) {
        const [u] = await sql`SELECT name, mobile, email FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${src}`;
        const reason = [v.lost, v.reject_note].filter(Boolean).join(' – ') || 'not given';
        let r = u?.mobile ? await sendEnquiryRegret(u.mobile, { name: (u.name || '').split(' ')[0], ref, company, reason, by: me.name || me.email }) : { ok: false, message: 'no mobile number' };
        if (!r.ok && u?.email) {
          const m = await sendPlainEmail({ kind: "Regret alert (staff)", to: u.email, subject: `Enquiry ${ref} regretted – ${company}`,
            text: `Hi ${(u.name || '').split(' ')[0] || 'there'},\n\nEnquiry ${ref} from ${company} (${details}) that you passed on has been regretted by ${me.name || me.email}.\nReason: ${reason}\n\nOpen it: ${appUrl()}/#/enq\n\n– BSC CRM` });
          if (m.ok) r = { ok: true, message: 'by email (WhatsApp: ' + String(r.message || '').slice(0, 80) + ')' };
        }
        notes.push({ why: 'regret', to: u?.name || src, ok: r.ok, message: r.message });
        await sql`INSERT INTO crm_activities (enquiry_id, card_code, type, subject, notes, done, owner_email, created_by)
          VALUES (${id}, ${card}, 'note', ${'Regretted – ' + reason}, ${(r.ok ? 'Told ' : 'Could not tell ') + (u?.name || src) + (r.ok ? '' : ': ' + r.message)}, true, ${src}, ${me.email})`;
      }
    }
    await audit(me.email, 'enq_save', { id, ref, status, owner });
    return send(res, 200, { ok: true, id, ref, sap: chk, notified: notes, lead: leadNote });
  }
  // one-off (admin): split an enquiry that collected several different mail requests (before the same-request rule, Dec 2026):
  // the enquiry keeps the items of its own first mail; every other request (other RFQ no / subject) becomes its own enquiry from what was read from that mail
  if (b.action === 'enq_split') {
    if (!isAdmin(me)) throw fail(403, 'Admins only');
    const [e] = await sql`SELECT * FROM crm_enquiries WHERE id = ${Number(b.id) || 0}`;
    if (!e) throw fail(404, 'No such enquiry');
    const cfg = await loadConfig(), dom = String(e.email || '').toLowerCase().split('@')[1] || '';
    const parties = (await sql`SELECT id FROM crm_mail_party WHERE enquiry_id = ${e.id} OR (${e.card_code || ''} <> '' AND card_code = ${e.card_code || ''})
        OR (${dom} <> '' AND lower(split_part(email, '@', 2)) = ${dom})`).map(r => r.id);
    const mails = parties.length ? await sql`SELECT m.id, m.party_id, m.received_at, m.subject, m.extracted, m.from_email, p.company, p.contact, p.designation, p.mobile, p.phone, p.email,
        p.gstin, p.address, p.city, p.state, p.pincode, p.card_code, p.via_portal FROM crm_mail m JOIN crm_mail_party p ON p.id = m.party_id
        WHERE m.party_id = ANY(${parties}) AND m.category IN ('customer_enquiry', 'customer_order') AND m.received_at >= ${e.created_at}::timestamptz - interval '1 day'
        ORDER BY m.received_at` : [];
    const ownKey = subjKey((String(e.source_detail || '').match(/Mail: (.*)$/) || [])[1] || '');
    const chaser = m => /purchase order reminder|po reminder|overdue/i.test(m.subject || '');   // reminders on POs already placed: not a new request
    const ownMails = mails.filter(m => ownKey && sameRequest(ownKey, subjKey(m.subject))), skipped = mails.filter(m => !ownMails.includes(m) && chaser(m));
    const others = mails.filter(m => !ownMails.includes(m) && !skipped.includes(m));
    const key = i => `${i.product}|${i.size}`.toLowerCase();
    const ownItems = ownMails.flatMap(m => toItems((m.extracted || {}).products || []));
    const otherKeys = new Set([...others, ...skipped].flatMap(m => toItems((m.extracted || {}).products || [])).map(key));
    const keep = [...new Map([...ownItems, ...(e.items || []).filter(i => !otherKeys.has(key(i)))].map(i => [key(i), i])).values()];
    if (!b.go) return send(res, 200, { preview: true, ref: e.ref, own: ownMails.map(m => m.subject), keep: keep.length, keepItems: keep.map(i => `${i.product} ${i.size || ''} ${i.qty || ''}${i.unit || ''}`), skipped: skipped.map(m => m.subject), was: (e.items || []).length,
      split: others.map(m => ({ at: m.received_at, from: m.from_email, subject: m.subject, items: toItems((m.extracted || {}).products || []).length })) });
    await sql`UPDATE crm_enquiries SET items = ${JSON.stringify(keep)}::jsonb, mail_subjects = ${JSON.stringify(ownKey ? [ownKey] : [])}::jsonb, updated_at = now() WHERE id = ${e.id}`;
    await sql`UPDATE crm_mail_party SET enquiry_id = NULL WHERE enquiry_id = ${e.id}`;
    const made = [];
    for (const m of others) {
      const x = m.extracted || {};
      const r = await autoEnquiry(sql, cfg, { party_id: m.party_id, kind: 'mail', subject: m.subject, ...mailSource(m.via_portal, m.subject), company: m.company, contact: m.contact,
        designation: m.designation, phone: m.mobile || m.phone, email: m.from_email || m.email, gstin: m.gstin, address: m.address, city: m.city, state: m.state, pincode: m.pincode,
        card_code: m.card_code, items: toItems(x.products || []), at: m.received_at, by: 'MAIL', notify: false, owner: e.owner_email || undefined,
        remarks: [x.summary, x.action_needed && 'Next: ' + x.action_needed].filter(Boolean).join('\n') });
      made.push({ subject: m.subject, ref: r?.ref, created: r?.created });
    }
    await audit(me.email, 'enq_split', { id: e.id, made: made.length });
    return send(res, 200, { ok: true, ref: e.ref, kept: keep.length, made });
  }
  if (b.action === 'enq_import') {   // one-off: record past mail / website / Google Ads / WhatsApp enquiries that came before auto-recording
    if (!isAdmin(me)) throw fail(403, 'Admins only');
    const days = Math.min(365, Math.max(1, Number(b.days) || 30)), t0 = Date.now(), cfg = await loadConfig();
    const out = { leads: 0, mails: 0, added: 0, updated: 0, more: false };
    const leads = await sql`SELECT l.* FROM crm_leads l WHERE l.channel IN ('whatsapp', 'web', 'gads') AND l.review IS NULL AND l.created_at > now() - make_interval(days => ${days})
      AND NOT EXISTS (SELECT 1 FROM crm_enquiries e WHERE e.lead_id = l.id) ORDER BY l.created_at LIMIT 400`;
    for (const l of leads) {
      if (Date.now() - t0 > 90000) { out.more = true; break; }
      const r = await autoEnquiry(sql, cfg, { lead_id: l.id, owner: l.owner_email, category: l.category, source: enqSource(l.source, l.channel), source_detail: l.source_detail,
        company: l.company, contact: l.contact, phone: l.phone, email: l.email, city: l.city, remarks: l.notes, at: l.created_at, by: 'import',
        items: toItems(l.product ? [{ item: l.product }] : [], (cfg.wati.categories.find(c => c.key === l.category)?.label || '') ? cfg.wati.categories.find(c => c.key === l.category).label + ' enquiry' : 'Requirement to be confirmed') }).catch(() => null);
      out.leads++; if (r) r.created ? out.added++ : out.updated++;
    }
    const mails = out.more ? [] : await sql`SELECT DISTINCT ON (m.party_id) m.party_id, m.received_at, m.subject, m.extracted, p.* FROM crm_mail m JOIN crm_mail_party p ON p.id = m.party_id
      WHERE m.category = 'customer_enquiry' AND m.received_at > now() - make_interval(days => ${days}) AND p.enquiry_id IS NULL AND p.sap_status <> 'ignored'
      ORDER BY m.party_id, m.received_at DESC LIMIT 600`;
    for (const m of mails) {
      if (Date.now() - t0 > 90000) { out.more = true; break; }
      const x = m.extracted || {};
      const r = await autoEnquiry(sql, cfg, { party_id: m.party_id, kind: 'mail', subject: m.subject, ...mailSource(m.via_portal, m.subject),
        company: m.company, contact: m.contact, designation: m.designation, phone: m.mobile || m.phone, email: m.email, gstin: m.gstin, address: m.address, city: m.city,
        state: m.state, pincode: m.pincode, card_code: m.card_code, items: toItems(x.products || m.products), at: m.received_at, by: 'import',
        remarks: [x.summary || m.last_summary, x.action_needed && 'Next: ' + x.action_needed].filter(Boolean).join('\n') }).catch(() => null);
      out.mails++; if (r) r.created ? out.added++ : out.updated++;
    }
    // enquiries recorded earlier without a lead (mail, existing customers): put them on the Leads screen too
    if (!out.more) {
      const noLead = await sql`SELECT e.*, p.id AS party_id FROM crm_enquiries e LEFT JOIN crm_mail_party p ON p.enquiry_id = e.id
        WHERE e.lead_id IS NULL AND e.created_by IN ('MAIL', 'WEB', 'GADS', 'WHATSAPP', 'import', 'auto') AND e.created_at > now() - make_interval(days => ${days}) ORDER BY e.id LIMIT 800`;
      out.leads_added = 0;
      for (const e of noLead) {
        if (Date.now() - t0 > 90000) { out.more = true; break; }
        const l = await ensureLead(sql, { phone: e.phone, email: e.email, contact: e.contact, designation: e.designation, gstin: e.gstin, address: e.address, city: e.city, state: e.state,
          pincode: e.pincode, source: e.source, source_detail: e.source_detail, remarks: e.remarks, by: 'import' },
          { ref: e.ref, company: e.company, items: e.items, owner: e.owner_email, card: e.card_code, sap_status: e.sap_status, basis: e.match_basis, suggest: e.suggest_code }).catch(() => null);
        if (l?.id) {
          await sql`UPDATE crm_enquiries SET lead_id = ${l.id} WHERE id = ${e.id}`;
          if (e.party_id) await sql`UPDATE crm_mail_party SET lead_id = COALESCE(lead_id, ${l.id}) WHERE id = ${e.party_id}`;
          if (l.created) out.leads_added++;
        }
      }
    }
    await audit(me.email, 'enq_import', { days, ...out });
    return send(res, 200, out);
  }
  if (b.action === 'enq_delete') {
    if (!isAdmin(me)) throw fail(403, 'Admins only');
    await sql`DELETE FROM crm_activities WHERE enquiry_id = ${Number(b.id)}`;
    await sql`DELETE FROM crm_enquiries WHERE id = ${Number(b.id)}`;
    await audit(me.email, 'enq_delete', { id: Number(b.id) });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'lead_delete') {
    if (!isAdmin(me)) throw fail(403, 'Admins only');
    await sql`DELETE FROM crm_activities WHERE lead_id = ${Number(b.id)}`;
    await sql`DELETE FROM crm_leads WHERE id = ${Number(b.id)}`;
    return send(res, 200, { ok: true });
  }
  return send(res, 400, { error: 'Unknown action' });
});


/* ---------------- Broker accounts (e.g. VB): only the leads that came through him ---------------- */
// The online-leads validation list (Leads screen): waiting leads with what the CRM already has for the same mobile / email
// (an open enquiry or quotation with someone → not a new lead), the people to forward to, and the last 30 days' spam / not-BSC.
const FORWARD_NAMES = ['varsha', 'archana', 'venkatesh'];
async function validationQueue(sql, cfg, me) {
  const validator = await channelOwner(sql, cfg, 'online').catch(() => null);
  const canValidate = isAdmin(me) || (!!validator && me.email === validator);
  const p10 = c => `right(regexp_replace(coalesce(${c}, ''), '\\D', '', 'g'), 10)`;
  const queue = await sql.query(`SELECT l.id, l.company, l.contact, l.phone, l.email, l.city, l.source, l.source_detail, l.channel, l.category, l.notes, l.pending_items,
      l.created_at, l.last_inbound_at, l.sap_status, l.suggest_code, l.owner_email,
      (SELECT json_agg(x) FROM (SELECT 'enquiry' AS kind, e.ref, e.status, e.owner_email, e.created_at FROM crm_enquiries e
          WHERE (e.lead_id = l.id OR (${p10('l.phone')} <> '' AND ${p10('e.phone')} = ${p10('l.phone')}) OR (coalesce(l.email, '') <> '' AND lower(e.email) = lower(l.email)))
        UNION ALL SELECT 'quote', q.ref, q.status, q.owner_email, q.created_at FROM crm_quotes q
          WHERE q.status NOT IN ('superseded') AND ((${p10('l.phone')} <> '' AND ${p10('q.phone')} = ${p10('l.phone')}) OR (coalesce(l.email, '') <> '' AND lower(q.email) = lower(l.email)))
        ORDER BY 5 DESC LIMIT 4) x) AS related
    FROM crm_leads l WHERE l.review = 'pending' ORDER BY l.created_at DESC LIMIT 300`);
  const rejected = await sql`SELECT id, company, phone, email, review, lost_reason, review_by, review_at FROM crm_leads WHERE review IN ('spam', 'not_bsc', 'regret') AND review_at > now() - interval '30 days' ORDER BY review_at DESC LIMIT 100`;
  const staff = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') ORDER BY name`;
  const set = Array.isArray(cfg.wati.forwardTo) && cfg.wati.forwardTo.length ? cfg.wati.forwardTo : null;
  const forwardTo = set ? staff.filter(u => set.includes(u.k))
    : FORWARD_NAMES.flatMap(n => staff.filter(u => String(u.name || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).includes(n)));
  return { validation: { queue, rejected, validator, canValidate, forwardTo } };
}

// A broker sees and adds his own leads only (crm_leads.broker = his key). Every lead he brings is owned by Aarthi;
// he can never be given anything, and no BSC lead, enquiry, customer, quotation or mail is ever shown to him.
async function brokerApi(sql, me, b, res) {
  const key = me.email || (me.emp_code ? 'emp:' + String(me.emp_code).toLowerCase() : 'uid:' + me.id);
  const label = `${String(me.emp_code || 'VB').toUpperCase().replace(/^BSC-/, '')} (${me.name || 'VB'})`;   // "VB (Venkatesh Babu)"
  const STAGE_TXT = { new: 'New', contacted: 'Contacted', qualified: 'Qualified', proposal: 'Quotation sent', won: 'Order received', lost: 'Lost' };
  if (b.action === 'broker_leads') {
    const rows = await sql`SELECT l.id, l.company, l.contact, l.designation, l.phone, l.email, l.city, l.state, l.gstin, l.product, l.est_mt, l.notes, l.stage,
        l.created_at, l.updated_at, u.name AS owner_name
      FROM crm_leads l LEFT JOIN crm_users u ON COALESCE(u.email, 'emp:' || lower(u.emp_code), 'uid:' || u.id) = l.owner_email
      WHERE l.broker = ${key} ORDER BY l.created_at DESC LIMIT 1000`;
    // his own enquiries (mails he sent to info@, mails to his own mailbox, leads of his that became enquiries) — stage only, no prices or other customers
    const ENQ_TXT = { received: 'Enquiry received', quoted: 'Quotation sent', rejected: 'Regret', order_received: 'Order received', bp_created: 'Order received' };
    const enq = await sql`SELECT e.ref, e.enq_date, e.company, e.contact, e.city, e.items, e.total_qty::float AS total_qty, e.status, u.name AS owner_name
      FROM crm_enquiries e LEFT JOIN crm_users u ON COALESCE(u.email, 'emp:' || lower(u.emp_code), 'uid:' || u.id) = e.owner_email
      WHERE e.broker = ${key} ORDER BY e.enq_date DESC, e.id DESC LIMIT 1000`;
    return send(res, 200, { leads: rows.map(r => ({ ...r, stage_txt: STAGE_TXT[r.stage] || r.stage })),
      enquiries: enq.map(e => ({ ...e, items: (e.items || []).map(i => [i.product, i.grade, i.size, i.qty ? i.qty + ' ' + i.unit : ''].filter(Boolean).join(' ')).join('; '), stage_txt: ENQ_TXT[e.status] || e.status, status: undefined })) });
  }
  if (b.action === 'broker_lead_save') {
    const company = clean(b.company, 200);
    if (!company) return send(res, 400, { error: 'Enter the company name' });
    const v = { contact: clean(b.contact, 120) || null, designation: clean(b.designation, 100) || null, phone: phoneDigits(b.phone) || null,
      email: clean(b.email, 160).toLowerCase() || null, city: clean(b.city, 80) || null, state: clean(b.state, 60) || null,
      gstin: clean(b.gstin, 15).toUpperCase() || null, product: clean(b.product, 120) || null,
      est: b.est_mt === '' || b.est_mt == null ? null : Math.max(0, Number(b.est_mt) || 0), notes: cleanMulti(b.notes, 4000) || null };
    if (!v.phone && !v.email) return send(res, 400, { error: 'Enter the customer\'s mobile or email' });
    if (v.gstin) { const e = gstinProblem(v.gstin); if (e) return send(res, 400, { error: e }); }
    let id = Number(b.id) || null;
    if (id) {
      const [own] = await sql`SELECT id FROM crm_leads WHERE id = ${id} AND broker = ${key}`;
      if (!own) return send(res, 404, { error: 'Lead not found' });
      await sql`UPDATE crm_leads SET company = ${company}, contact = ${v.contact}, designation = ${v.designation}, phone = ${v.phone}, email = ${v.email}, city = ${v.city},
        state = ${v.state}, gstin = ${v.gstin}, product = ${v.product}, est_mt = ${v.est}, notes = ${v.notes}, updated_at = now() WHERE id = ${id} AND broker = ${key}`;
      await audit(key, 'broker_lead_save', { id });
      return send(res, 200, { ok: true, id });
    }
    const owner = await brokerOwner(sql);
    [{ id }] = await sql`INSERT INTO crm_leads (company, contact, designation, phone, email, city, state, gstin, product, est_mt, notes, source, channel, stage, owner_email,
        next_action_at, broker, created_by)
      VALUES (${company}, ${v.contact}, ${v.designation}, ${v.phone}, ${v.email}, ${v.city}, ${v.state}, ${v.gstin}, ${v.product}, ${v.est}, ${v.notes},
        ${'Via ' + label}, 'other', 'new', ${owner}, ${new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10)}, ${key}, ${key}) RETURNING id`;
    await sql`INSERT INTO crm_lead_log (lead_id, who, action, to_owner, to_stage) VALUES (${id}, ${key}, 'create', ${owner}, 'new')`;
    await audit(key, 'broker_lead_save', { id, created: true });
    // tell the owner (Aarthi) on WhatsApp
    let notified = null;
    if (owner) {
      const [u] = await sql`SELECT name, mobile FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}`;
      const r = u?.mobile ? await sendLeadAssigned(u.mobile, { name: (u.name || '').split(' ')[0], lead: [company, v.contact, v.city].filter(Boolean).join(', '), phone: v.phone || '-',
        message: [`Via ${label}`, v.product, v.est ? v.est + ' MT' : ''].filter(Boolean).join(' · ') }).catch(e => ({ ok: false, message: e.message }))
        : { ok: false, message: 'no mobile number' };
      notified = { ok: !!r.ok };
      await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, done, owner_email, created_by)
        VALUES (${id}, 'note', ${'Lead via ' + label}, ${r.ok ? 'WhatsApp sent to ' + (u?.name || owner) : 'WhatsApp not sent: ' + r.message}, true, ${owner}, ${key})`;
    }
    return send(res, 200, { ok: true, id, created: true, notified });
  }
  return send(res, 403, { error: 'Not available for this account' });
}
