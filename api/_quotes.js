// Quotations: numbering, totals and GST, building from an enquiry, reading a customer's PDF / photo (OCR via Claude),
// linking to the enquiry's stage, and sending (email with the PDF, WhatsApp with a link).
import { getSql, clean, cleanMulti, loadConfig, audit, phoneDigits, emailOk, randomToken } from './_lib.js';
import { matchItems, itemByCode, priceOf, SURE, learnItems } from './_items.js';
import { appUrl, sendQuoteEmail, sendQuoteWhatsApp } from './_notify.js';
import { quotePdf } from './_quote_pdf.js';
import { claudeMessages } from './_ai.js';
import { freshGraphId } from './_mail.js';

const env = (...ks) => { for (const k of ks) { const v = String(process.env[k] ?? '').trim().replace(/^['"]|['"]$/g, ''); if (v) return v; } return ''; };
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const QUOTE_STATUS = ['draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded'];

// Same state as us (or GSTIN state code 33 = Tamil Nadu) -> CGST + SGST, otherwise IGST
export function gstMode(cfg, { state, gstin }) {
  const g = String(gstin || '').trim();
  if (/^\d{2}/.test(g)) return g.slice(0, 2) === '33' ? 'intra' : 'inter';
  if (!state) return 'intra';
  return String(state).trim().toLowerCase() === String(cfg.quote.homeState || '').toLowerCase() ? 'intra' : 'inter';
}

export const PLATE_SHEET = /\b(plates?|sheets?|plt|chequered)\b/i;   // no cutting charge on these
export const CUTTING = /\bcut/i;
const MT_UNIT = /^(mt|mts|ton|tons|tonne|tonnes|tonnage)$/i;
// lines: [{item_code, description, hsn, uom, qty, rate, disc}] -> amounts, subtotal, GST, round-off, total
export function computeQuote(cfg, q) {
  const lines = (Array.isArray(q.lines) ? q.lines : []).map(l => {
    const qty = Math.max(0, Number(l.qty) || 0), rate = Math.max(0, Number(l.rate) || 0), disc = Math.min(100, Math.max(0, Number(l.disc) || 0));
    return { item_code: clean(l.item_code, 50) || null, description: clean(l.description, 300), hsn: String(l.hsn || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 12) || null, uom: clean(l.uom, 12) || cfg.quote.rateUnit,
      nos: l.nos === '' || l.nos == null ? null : Math.max(0, Math.round(Number(l.nos) || 0)),
      qty: r2(qty * 1000) / 1000, rate: r2(rate), disc: r2(disc), amount: r2(qty * rate * (1 - disc / 100)), note: clean(l.note, 200) || null,
      src: clean(l.src, 300) || null, tpc: clean(l.tpc, 30) || null, tpc_manual: !!l.tpc_manual || undefined, unit_ok: !!l.unit_ok || undefined,   // tpc: Tonnage / pc
      ftext: clean(l.ftext, 60) || null, form: clean(l.form, 40) || null,
      cut: typeof l.cut === 'boolean' ? l.cut : undefined };   // ✂ Cutting tick: this line's quantity is charged for cutting   // SAP-style Free text (e.g. X6300) and Form (Cut to Length…)
  }).filter(l => l.description || l.item_code);
  const subtotal = r2(lines.reduce((a, l) => a + l.amount, 0));
  // other charges (cutting / loading / transport…), all taxable. Old quotations only had one freight figure.
  // a charge is per MT (rate × total MT of the quotation) or a lump sum; saved before Dec 2026 = lump sum
  const mtQty = r2(lines.reduce((a, l) => a + (/^kgs?$/i.test(String(l.uom || '').trim()) ? l.qty / 1000 : l.qty), 0) * 1000) / 1000;   // all charges on the total quantity of all lines (Kg lines in tonnes)
  // cutting charges: plates and sheets are not charged for cutting, so their tonnage is left out
  // Dec 2026: only lines ticked "✂ Cutting"; lines saved before the tick box keep the old rule (all but plates / sheets)
  const cutQty = r2(lines.filter(l => typeof l.cut === 'boolean' ? l.cut : !PLATE_SHEET.test(`${l.description || ''} ${l.item_code || ''}`)).reduce((a, l) => a + (/^kgs?$/i.test(String(l.uom || '').trim()) ? l.qty / 1000 : l.qty), 0) * 1000) / 1000;
  let charges = (Array.isArray(q.charges) ? q.charges : []).map(c => {
    const basis = c.basis === 'mt' ? 'mt' : 'lump', rate = r2(Math.max(0, Number(c.rate) || 0)), cq = CUTTING.test(c.label || '') ? cutQty : mtQty;
    return basis === 'mt' ? { label: clean(c.label, 60), basis, rate, qty: cq, amount: r2(rate * cq) } : { label: clean(c.label, 60), basis, amount: r2(Math.max(0, Number(c.amount) || 0)) };
  }).filter(c => c.label && c.amount);
  if (!Array.isArray(q.charges) && Number(q.freight) > 0) charges = [{ label: q.freight_note ? `Transport charges (${clean(q.freight_note, 60)})` : 'Transport charges', amount: r2(Number(q.freight)) }];
  const freight = r2(charges.reduce((a, c) => a + c.amount, 0));
  const gst_pct = Number.isFinite(Number(q.gst_pct)) && q.gst_pct !== '' && q.gst_pct != null ? Number(q.gst_pct) : cfg.quote.gstPct;
  const mode = gstMode(cfg, q), taxable = subtotal + freight, gst = r2(taxable * gst_pct / 100);
  const cgst = mode === 'intra' ? r2(gst / 2) : 0, sgst = mode === 'intra' ? r2(gst - cgst) : 0, igst = mode === 'inter' ? gst : 0;
  const exact = r2(taxable + cgst + sgst + igst), total = cfg.quote.roundOff ? Math.round(exact) : exact;
  return { lines, charges, subtotal, freight, gst_pct, gst_mode: mode, cgst, sgst, igst, round_off: r2(total - exact), total,
    total_qty: mtQty };
}

export const DOC_L = { quote: 'Quotation', proforma: 'Proforma Invoice' };
async function nextRef(sql, type = 'quote') {
  const yy = istToday().slice(2, 4), pre = type === 'proforma' ? 'PI' : 'QT';
  const [r] = await sql`SELECT COUNT(*)::int + 1 AS n FROM crm_quotes WHERE ref ~ ${'^' + pre + '-' + yy + '-[0-9]{4}$'}`;
  let n = r.n;
  for (;;) {   // skip a number already taken (deleted drafts leave gaps)
    const ref = `${pre}-${yy}-${String(n).padStart(4, '0')}`;
    const [x] = await sql`SELECT 1 FROM crm_quotes WHERE ref = ${ref}`;
    if (!x) return ref;
    n++;
  }
}

// A new quote pre-filled from an enquiry: customer details, and each requirement line matched to a SAP item with its price
// The customer's unit decides the rate: Kg asked → quantity stays in Kg and the SAP per-MT price becomes per Kg (₹58,000/MT → ₹58/Kg).
// A "tonnes" quantity over KG_IF_OVER per line is asked about on the quotation screen (Kg or MT?).
export const KG_IF_OVER = 300;
export function fitUnit(qty, unit, best, cfg) {
  const u = String(unit || '').trim(), q = Number(qty) || 0;
  const kg = /^kgs?$/i.test(u);   // a large "tonnes" figure is not guessed here — the quotation screen asks the user Kg or MT
  const p = best ? priceOf(best) || 0 : 0;
  if (kg) return { qty: q, uom: 'Kg', rate: Math.round(p / 1000 * 100) / 100 };
  return { qty: q, uom: best?.uom || (MT_UNIT.test(u) || !u ? 'MT' : u) || cfg?.quote?.rateUnit || 'MT', rate: p };
}
export async function draftFromEnquiry(sql, cfg, enquiryId) {
  const [e] = await sql`SELECT * FROM crm_enquiries WHERE id = ${enquiryId}`;
  if (!e) return null;
  let cust = {};
  if (e.card_code) {
    const [c] = await sql`SELECT name, gstin, city, state, data FROM crm_customers WHERE card_code = ${e.card_code}`;
    if (c) cust = { gstin: c.gstin, city: c.city, state: c.state };
  }
  const lines = [];
  for (const it of (e.items || [])) {
    const text = [it.product, it.grade, it.size].filter(Boolean).join(' ');
    const m = text ? await matchItems(text, 3) : [];
    const best = m[0] && m[0].score >= SURE ? m[0] : null;
    const fu = fitUnit(it.qty, it.unit, best, cfg);   // Kg stays Kg with a per-Kg rate
    lines.push({ item_code: best?.item_code || null, description: best ? best.name : text, hsn: best?.hsn || null, uom: fu.uom,
      qty: fu.qty, rate: fu.rate, disc: 0, src: text, matches: m, note: it.notes || null });
  }
  const today = istToday();
  return { enquiry_id: e.id, enquiry_ref: e.ref, lead_id: e.lead_id, card_code: e.card_code, company: e.company, contact: e.contact, phone: e.phone, email: e.email,
    gstin: e.gstin || cust.gstin || '', address: e.address || '', city: e.city || cust.city || '', state: e.state || cust.state || '', pincode: e.pincode || '',
    quote_date: today, valid_until: addDays(today, cfg.quote.validityDays), lines, freight: 0, gst_pct: cfg.quote.gstPct,
    terms: '', delivery: cfg.quote.delivery || '', payment: cfg.quote.payment || '', owner_email: e.owner_email, status: 'draft' };
}

// Move the linked enquiry along: a sent quote -> "Quote shared" with its value; accepted -> "Order received"; rejected -> "Rejected"
async function touchEnquiry(sql, q, who, kind, reason) {
  if (!q.enquiry_id) return;
  const [e] = await sql`SELECT id, status FROM crm_enquiries WHERE id = ${q.enquiry_id}`;
  if (!e) return;
  const log = (status, extra = {}) => JSON.stringify([{ status, at: new Date().toISOString(), by: who, quote: q.ref, ...extra }]);
  if (kind === 'sent' && ['received', 'quoted'].includes(e.status)) {
    await sql`UPDATE crm_enquiries SET quote_value = ${q.total}, updated_at = now(),
      status = 'quoted', stage_log = CASE WHEN status = 'quoted' THEN stage_log ELSE stage_log || ${log('quoted')}::jsonb END WHERE id = ${e.id}`;
  } else if (kind === 'undecided' && ['order_received', 'rejected'].includes(e.status)) {   // user took back "converted / not converted"
    await sql`UPDATE crm_enquiries SET status = 'quoted', lost_reason = NULL, reject_note = NULL, order_at = NULL, updated_at = now(),
      stage_log = stage_log || ${log('quoted', { note: 'conversion undone' })}::jsonb WHERE id = ${e.id}`;
  } else if (kind === 'accepted' && ['received', 'quoted', 'rejected'].includes(e.status)) {
    await sql`UPDATE crm_enquiries SET status = 'order_received', quote_value = ${q.total}, order_at = now(), updated_at = now(),
      stage_log = stage_log || ${log('order_received')}::jsonb WHERE id = ${e.id}`;
  } else if (kind === 'rejected' && ['received', 'quoted', 'order_received'].includes(e.status)) {
    await sql`UPDATE crm_enquiries SET status = 'rejected', lost_reason = ${reason || 'Other'}, reject_note = ${'Quotation ' + q.ref + ' rejected'}, updated_at = now(),
      stage_log = stage_log || ${log('rejected', { reason })}::jsonb WHERE id = ${e.id}`;
  }
}

export async function saveQuote(sql, cfg, me, b) {
  const v = {
    company: clean(b.company, 200), contact: clean(b.contact, 120) || null, phone: phoneDigits(b.phone) || null,
    email: emailOk(b.email) ? clean(b.email, 160).toLowerCase() : null, gstin: clean(b.gstin, 15).toUpperCase() || null,
    address: cleanMulti(b.address, 400) || null, city: clean(b.city, 80) || null, state: clean(b.state, 60) || null,
    pincode: (String(b.pincode || '').match(/[1-9]\d{5}/) || [null])[0],
    quote_date: /^\d{4}-\d{2}-\d{2}$/.test(b.quote_date || '') ? b.quote_date : istToday(),
    terms: cleanMulti(b.terms, 4000) || null, notes: cleanMulti(b.notes, 2000) || null, delivery: clean(b.delivery, 200) || null,
    payment: clean(b.payment, 200) || null, freight_note: clean(b.freight_note, 120) || null,
    owner_email: clean(b.owner_email, 160) || me.email, card_code: clean(b.card_code, 40) || null,
    enquiry_id: b.enquiry_id ? Number(b.enquiry_id) : null, lead_id: b.lead_id ? Number(b.lead_id) : null
  };
  // shipping address, PO / LC no, remark and the per-quote commercial terms (printed like the SAP quotation)
  const x = b.extra || {}, sh = x.ship || {};
  const extra = {
    ship: sh.same === false ? { same: false, name: clean(sh.name, 200), address: cleanMulti(sh.address, 400), city: clean(sh.city, 80), pincode: clean(sh.pincode, 6), gstin: clean(sh.gstin, 15).toUpperCase(), state: clean(sh.state, 60) } : { same: true },
    po_no: clean(x.po_no, 60), lc_no: clean(x.lc_no, 60), handler: clean(x.handler, 160), remark: cleanMulti(x.remark, 300),
    make: clean(x.make, 120), transport: clean(x.transport, 200), handling: clean(x.handling, 200), ...(Number(x.v) >= 2 ? { v: 2 } : {})
  };
  v.valid_until = /^\d{4}-\d{2}-\d{2}$/.test(b.valid_until || '') ? b.valid_until : addDays(v.quote_date, cfg.quote.validityDays);
  if (!v.terms && !b.id) v.terms = '';   // a new quotation always carries the standard terms
  if (!v.company) throw new Error('Enter the customer / company name');
  if (v.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v.gstin)) throw new Error('GSTIN looks wrong — check it or leave it empty');
  const c = computeQuote(cfg, { ...b, state: v.state, gstin: v.gstin });
  if (!c.lines.length) throw new Error('Add at least one item');
  for (const l of c.lines) if (l.item_code && !l.hsn) l.hsn = (await itemByCode(l.item_code))?.hsn || null;
  await learnItems(sql, (b.lines || []).filter(l => l && l.src && l.item_code));   // remember which SAP item these customer words mean

  if (b.id) {
    const [old] = await sql`SELECT id, status, ref FROM crm_quotes WHERE id = ${Number(b.id)}`;
    if (!old) throw new Error('Quotation not found');
    // any quotation can be corrected in place (Dec 2026: converted / not converted / expired too); only a revised one is replaced by its newer version
    if (old.status === 'superseded') throw new Error('This quotation was revised — open the newer version to change it');
    await sql`UPDATE crm_quotes SET company = ${v.company}, contact = ${v.contact}, phone = ${v.phone}, email = ${v.email}, gstin = ${v.gstin}, address = ${v.address},
      city = ${v.city}, state = ${v.state}, pincode = ${v.pincode}, quote_date = ${v.quote_date}, valid_until = ${v.valid_until}, lines = ${JSON.stringify(c.lines)}::jsonb,
      subtotal = ${c.subtotal}, freight = ${c.freight}, freight_note = ${v.freight_note}, gst_pct = ${c.gst_pct}, gst_mode = ${c.gst_mode}, cgst = ${c.cgst}, sgst = ${c.sgst},
      igst = ${c.igst}, round_off = ${c.round_off}, total = ${c.total}, total_qty = ${c.total_qty}, terms = ${v.terms}, notes = ${v.notes}, delivery = ${v.delivery},
      payment = ${v.payment}, owner_email = ${v.owner_email}, card_code = ${v.card_code}, charges = ${JSON.stringify(c.charges)}::jsonb, extra = ${JSON.stringify(extra)}::jsonb,
      updated_at = now() WHERE id = ${old.id}`;
    return { id: old.id, ref: old.ref, ...c };
  }
  const docType = b.doc_type === 'proforma' ? 'proforma' : 'quote';
  const ref = await nextRef(sql, docType);
  const [r] = await sql`INSERT INTO crm_quotes (ref, base_ref, rev, enquiry_id, lead_id, card_code, company, contact, phone, email, gstin, address, city, state, pincode,
      quote_date, valid_until, status, lines, subtotal, freight, freight_note, gst_pct, gst_mode, cgst, sgst, igst, round_off, total, total_qty, terms, notes, delivery, payment,
      owner_email, created_by, token, source_doc)
    VALUES (${ref}, ${ref}, 0, ${v.enquiry_id}, ${v.lead_id}, ${v.card_code}, ${v.company}, ${v.contact}, ${v.phone}, ${v.email}, ${v.gstin}, ${v.address}, ${v.city}, ${v.state},
      ${v.pincode}, ${v.quote_date}, ${v.valid_until}, 'draft', ${JSON.stringify(c.lines)}::jsonb, ${c.subtotal}, ${c.freight}, ${v.freight_note}, ${c.gst_pct}, ${c.gst_mode},
      ${c.cgst}, ${c.sgst}, ${c.igst}, ${c.round_off}, ${c.total}, ${c.total_qty}, ${v.terms}, ${v.notes}, ${v.delivery}, ${v.payment}, ${v.owner_email}, ${me.email},
      ${randomToken(18)}, ${b.source_doc ? JSON.stringify(b.source_doc) : null}::jsonb)
    RETURNING id`;
  await sql`UPDATE crm_quotes SET charges = ${JSON.stringify(c.charges)}::jsonb, extra = ${JSON.stringify(extra)}::jsonb, doc_type = ${docType} WHERE id = ${r.id}`;
  await audit(me.email, 'quote_create', { id: r.id, ref, enquiry: v.enquiry_id, doc_type: docType });
  return { id: r.id, ref, ...c };
}

// A revision copies the quote as QT-…-R1 (editable draft) and marks the old one superseded.
// toType: 'proforma' turns a quotation into a Proforma Invoice (its own number PI-yy-nnnn, kept in the same revision chain),
// 'quote' turns a Proforma Invoice back into a quotation; same type: …-R1, -R2 on the document's own number.
export async function reviseQuote(sql, me, id, toType = null) {
  const [q] = await sql`SELECT * FROM crm_quotes WHERE id = ${id}`;
  if (!q) throw new Error('Quotation not found');
  const from = q.doc_type === 'proforma' ? 'proforma' : 'quote', to = toType === 'proforma' || toType === 'quote' ? toType : from;
  const [{ n }] = await sql`SELECT COALESCE(MAX(rev), 0)::int + 1 AS n FROM crm_quotes WHERE base_ref = ${q.base_ref}`;
  let ref;
  if (to !== from) ref = await nextRef(sql, to);   // QT → PI or PI → QT: a fresh number of that kind
  else {
    const root = String(q.ref).replace(/-R\d+$/, '');
    const [{ k }] = await sql`SELECT COUNT(*)::int + 1 AS k FROM crm_quotes WHERE ref ~ ${'^' + root.replace(/[-]/g, '\\-') + '-R[0-9]+$'}`;
    ref = `${root}-R${k}`;
    for (let i = 0; (await sql`SELECT 1 FROM crm_quotes WHERE ref = ${ref}`).length && i < 50; i++) ref = `${root}-R${k + i + 1}`;
  }
  const [r] = await sql`INSERT INTO crm_quotes (ref, base_ref, rev, parent_id, enquiry_id, lead_id, card_code, company, contact, phone, email, gstin, address, city, state, pincode,
      quote_date, valid_until, status, lines, subtotal, freight, freight_note, gst_pct, gst_mode, cgst, sgst, igst, round_off, total, total_qty, terms, notes, delivery, payment,
      owner_email, created_by, token, source_doc, charges, extra, mail_id)
    SELECT ${ref}, base_ref, ${n}, id, enquiry_id, lead_id, card_code, company, contact, phone, email, gstin, address, city, state, pincode,
      CURRENT_DATE, valid_until, 'draft', lines, subtotal, freight, freight_note, gst_pct, gst_mode, cgst, sgst, igst, round_off, total, total_qty, terms, notes, delivery, payment,
      owner_email, ${me.email}, ${randomToken(18)}, source_doc, charges, extra, mail_id FROM crm_quotes WHERE id = ${id} RETURNING id`;
  await sql`UPDATE crm_quotes SET doc_type = ${to} WHERE id = ${r.id}`;
  if (['draft', 'sent'].includes(q.status)) await sql`UPDATE crm_quotes SET status = 'superseded', updated_at = now() WHERE id = ${id}`;
  await audit(me.email, 'quote_revise', { from: q.ref, to: ref, doc_type: to });
  return { id: r.id, ref, doc_type: to };
}

export async function setQuoteStatus(sql, me, id, status, reason) {
  const [q] = await sql`SELECT * FROM crm_quotes WHERE id = ${id}`;
  if (!q) throw new Error('Quotation not found');
  if (!['accepted', 'rejected', 'sent', 'draft'].includes(status)) throw new Error('Unknown status');
  if (status === 'rejected' && !clean(reason)) throw new Error('Pick the reason it was rejected');
  await sql`UPDATE crm_quotes SET status = ${status}, reject_reason = ${status === 'rejected' ? clean(reason, 120) : null},
    decided_at = ${['accepted', 'rejected'].includes(status) ? new Date().toISOString() : null}, updated_at = now() WHERE id = ${id}`;
  const kind = status === 'sent' && ['accepted', 'rejected'].includes(q.status) ? 'undecided' : status;
  await touchEnquiry(sql, { ...q, ref: q.ref }, me.email, kind, reason);
  if (status === 'accepted' && q.enquiry_id) {   // check SAP right away: the customer may already have a BP
    const { bpCheck } = await import('./_mail.js'); await bpCheck(sql).catch(() => null);
  }
  await audit(me.email, 'quote_status', { ref: q.ref, status, reason });
  // SAP Orders: a converted quotation goes to SAP by itself (Admin can switch this off); undoing the conversion takes it out of the queue
  const so = await import('./_sapout.js');
  if (status === 'accepted' && q.status !== 'accepted') {
    const { loadConfig } = await import('./_lib.js'); const cfg = await loadConfig();
    if (so.sapOutCfg(cfg).auto) { try { return await so.queueSapOrder(sql, cfg, id, { who: me.email, auto: true }); } catch (e) { return { sapError: e.message }; } }
  } else if (status !== 'accepted') await so.dropSapOrder(sql, id, me.email, 'quotation marked ' + status);
  return null;
}

export async function loadQuote(sql, where) {
  const rows = where.token
    ? await sql`SELECT q.*, e.ref AS enquiry_ref FROM crm_quotes q LEFT JOIN crm_enquiries e ON e.id = q.enquiry_id WHERE q.token = ${where.token}`
    : await sql`SELECT q.*, e.ref AS enquiry_ref FROM crm_quotes q LEFT JOIN crm_enquiries e ON e.id = q.enquiry_id WHERE q.id = ${where.id}`;
  const q = rows[0];
  if (!q) return null;
  const [u] = q.owner_email ? await sql`SELECT name, mobile, designation, landline, role FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${q.owner_email}` : [];
  q.owner_name = u?.name || '';
  q.owner_mobile = u?.mobile || '';
  // "Handled by" on the quotation (defaults to the owner): their name and mobile go on the PDF; name, designation, mobile, landline in the mail
  // an "own leads only" owner (Venkades Babu) is always the person printed on his quotations
  const hk = u?.role === 'broker' ? null : q.extra && q.extra.handler;
  const [h] = hk && hk !== q.owner_email ? await sql`SELECT name, mobile, designation, landline FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${hk}` : [];
  const hu = h || u || {};
  q.handler_name = h ? (h.name || hk) : q.owner_name;
  q.handler_mobile = h ? (h.mobile || '') : q.owner_mobile;
  q.handler_designation = hu.designation || '';
  q.handler_landline = hu.landline || '';
  await fixAmounts(sql, q);
  return q;
}

// A line's amount is always Qty × Rate (less discount). A quotation saved with a different stored amount (e.g. during the short-lived
// "Amount = Rate" change on 5 Dec 2026) printed / mailed that wrong figure while the app showed Qty × Rate — re-work and store it.
async function fixAmounts(sql, q) {
  const lines = Array.isArray(q.lines) ? q.lines : [];
  const off = lines.some(l => Math.abs(r2((Number(l.qty) || 0) * (Number(l.rate) || 0) * (1 - Math.min(100, Number(l.disc) || 0) / 100)) - (Number(l.amount) || 0)) > 0.01);
  if (!off || !['draft', 'sent'].includes(q.status)) return;
  const c = computeQuote(await loadConfig(), q);
  if (c.lines.length !== lines.length) return;
  q.lines = lines.map((l, i) => ({ ...l, amount: c.lines[i].amount }));
  Object.assign(q, { subtotal: c.subtotal, freight: c.freight, cgst: c.cgst, sgst: c.sgst, igst: c.igst, round_off: c.round_off, total: c.total, total_qty: c.total_qty, charges: c.charges });
  await sql`UPDATE crm_quotes SET lines = ${JSON.stringify(q.lines)}::jsonb, subtotal = ${c.subtotal}, freight = ${c.freight}, cgst = ${c.cgst}, sgst = ${c.sgst}, igst = ${c.igst},
    round_off = ${c.round_off}, total = ${c.total}, total_qty = ${c.total_qty}, charges = ${JSON.stringify(c.charges)}::jsonb WHERE id = ${q.id}`;
}

// The customer mail a quotation answers (so it goes back in the same mail thread): the mail it was made from (any revision),
// else the latest mail of the Mail-tab party linked to this quotation or its enquiry, else the latest mail from the recipient (90 days)
export async function quoteThread(sql, q, toEmail, fromBox = null) {
  const pick = async id => id ? (await sql`SELECT id, graph_id, subject, mailbox FROM crm_mail WHERE id = ${id}`)[0] || null : null;
  const [m] = await sql`SELECT mail_id FROM crm_quotes WHERE (id = ${q.id} OR (base_ref = ${q.base_ref || ''} AND base_ref <> '')) AND mail_id IS NOT NULL ORDER BY (id = ${q.id}) DESC, id DESC LIMIT 1`;
  let t = await pick(m?.mail_id);
  if (!t) [t] = await sql`SELECT ml.id, ml.graph_id, ml.subject, ml.mailbox FROM crm_mail ml JOIN crm_mail_party p ON p.id = ml.party_id
      WHERE ml.status <> 'error' AND (p.quote_id IN (SELECT id FROM crm_quotes WHERE base_ref = ${q.base_ref || ''} OR id = ${q.id}) OR (${q.enquiry_id || 0}::int > 0 AND p.enquiry_id = ${q.enquiry_id || 0}))
      ORDER BY ml.received_at DESC LIMIT 1`;
  const em = String(toEmail || '').split(/[;,\s]+/)[0].toLowerCase();
  if (!t && em) [t] = await sql`SELECT id, graph_id, subject, mailbox FROM crm_mail WHERE lower(from_email) = ${em} AND status <> 'error' AND received_at > now() - interval '90 days' ORDER BY received_at DESC LIMIT 1`;
  if (t) try { await freshGraphId(sql, t, fromBox ? { replyFrom: fromBox } : { reply: true }); } catch { t.graph_id = null; }   // moved mail: find it again; gone: plain reply with In-Reply-To
  return t || null;
}
export async function quotePdfFor(sql, cfg, where) {
  const q = await loadQuote(sql, where);
  return q ? { q, pdf: await quotePdf(cfg, q, { ownerName: q.handler_name, ownerMobile: q.handler_mobile }) } : null;
}

// Email (PDF attached) and/or WhatsApp (link to the PDF); a sent quote moves its enquiry to "Quote shared"
export async function sendQuote(sql, cfg, me, id, opt) {
  const q = await loadQuote(sql, { id });
  if (!q) throw new Error('Quotation not found');
  if (['superseded', 'rejected', 'expired'].includes(q.status)) throw new Error(`This quotation is ${q.status}`);
  const bad = (q.lines || []).findIndex(l => !Number(l.qty) || !Number(l.rate));
  if (bad >= 0) throw new Error(`Line ${bad + 1} has no quantity or rate — fill it in and save before sending`);
  const mob = x => { const d = phoneDigits(x); return /^[6-9][0-9]{9}$/.test(d || '') ? d : null; };   // Indian 10-digit mobile only
  const mainNums = String(opt.phone || '').split(/[,;/\n]+/).map(mob).filter(Boolean);   // "98410 12345," or two numbers in the main box both work
  const to = { email: emailOk(opt.email) ? String(opt.email).trim() : q.email, phone: mainNums[0] || q.phone };
  // the quotation is made out to one company: stop it going to another company's email / number by mistake (Dec 2026 — a quotation
  // for BCIM went to EEYA Metal). A different person at the same company (same mail domain / same company name) is fine.
  if (!opt.other_ok) {
    const norm = x => String(x || '').toLowerCase().replace(/\b(m\/s\.?|pvt|private|ltd|limited|llp|the|and|co|company|india|engineering|engineers|industries)\b/g, '').replace(/[^a-z0-9]/g, '');
    const same = c => { const a = norm(c), b = norm(q.company); return !!a && !!b && (a === b || a.startsWith(b.slice(0, 6)) || b.startsWith(a.slice(0, 6))); };
    const PUB = /^(gmail|googlemail|yahoo|ymail|rediffmail|rediff|hotmail|outlook|live|msn|icloud|aol|zoho|proton(mail)?|gmx|mail)\./i, dom = e => String(e || '').toLowerCase().split('@')[1] || '';
    const owners = async (email, phone) => (await sql`SELECT DISTINCT company FROM (
        SELECT company FROM crm_enquiries WHERE ${email || ''} <> '' AND lower(email) = ${String(email || '').toLowerCase()}
        UNION ALL SELECT company FROM crm_mail_party WHERE ${email || ''} <> '' AND lower(email) = ${String(email || '').toLowerCase()}
        UNION ALL SELECT name AS company FROM crm_customers WHERE ${email || ''} <> '' AND lower(email) LIKE ${'%' + String(email || '').toLowerCase() + '%'}
        UNION ALL SELECT company FROM crm_enquiries WHERE ${phone || ''} <> '' AND right(regexp_replace(COALESCE(phone, ''), '\D', '', 'g'), 10) = ${String(phone || '').slice(-10)}
        UNION ALL SELECT name AS company FROM crm_customers WHERE ${phone || ''} <> '' AND right(regexp_replace(COALESCE(phone, ''), '\D', '', 'g'), 10) = ${String(phone || '').slice(-10)}
      ) x WHERE company IS NOT NULL LIMIT 5`).map(r => r.company);
    const why = [];
    if (opt.send_email && to.email && String(to.email).toLowerCase() !== String(q.email || '').toLowerCase()) {
      const other = (await owners(to.email, null)).filter(c => !same(c));
      const domDiff = q.email && !PUB.test(dom(to.email)) && dom(to.email) !== dom(q.email);
      if (other.length) why.push(`the email ${to.email} belongs to ${other[0]}`);
      else if (domDiff) why.push(`the email ${to.email} is not at ${q.company}'s mail domain (@${dom(q.email)})`);
    }
    if (opt.send_wa && mainNums[0] && mainNums[0] !== phoneDigits(q.phone)?.slice(-10)) {
      const other = (await owners(null, mainNums[0])).filter(c => !same(c));
      if (other.length) why.push(`the mobile ${mainNums[0]} belongs to ${other[0]}`);
    }
    if (why.length) { const e = new Error(`This quotation is made out to ${q.company}${q.contact ? ' (' + q.contact + ')' : ''}, but ${why.join(' and ')}. A quotation for another customer must be made on that customer — open their enquiry or mail and make a new quotation.`); e.confirmOther = true; throw e; }
  }
  const link = `${appUrl()}/q/${q.token}`;
  const out = [];
  // the same quotation already went to the same address in the last 15 minutes: don't send it again unless the person confirmed ("Send again")
  const recent = (via, addr) => { if (opt.force) return null; const k = String(addr || '').toLowerCase().replace(/[^a-z0-9@.]/g, '').slice(-40);
    return (q.sent_log || []).filter(x => x.via === via && x.ok && Date.now() - new Date(x.at) < 15 * 60e3 && String(x.to || '').toLowerCase().replace(/[^a-z0-9@.]/g, '').slice(-40).endsWith(k.slice(-10))).pop(); };
  const tm = x => new Date(x.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  if (opt.send_email && to.email && recent('email', to.email)) { const r = recent('email', to.email); out.push({ via: 'email', ok: false, dup: true, message: `Not sent again — already emailed to ${to.email} at ${tm(r)}${r.by_name ? ' by ' + r.by_name : ''}` }); opt = { ...opt, send_email: false }; }
  if (opt.send_email) {
    if (!to.email) out.push({ via: 'email', ok: false, message: 'No email address' });
    else {
      const pdf = await quotePdf(cfg, { ...q, status: q.status === 'draft' ? 'sent' : q.status }, { ownerName: q.handler_name, ownerMobile: q.handler_mobile });
      // VB's customer (enquiry / lead brought by VB): the quotation goes from vb@bharatsteels.in, in that customer's mail chain
      const [vb] = await sql`SELECT lower(u.email) AS email FROM crm_users u WHERE u.role = 'broker' AND u.active AND u.email ~* '@bharatsteels[.]in$'
        AND COALESCE(u.email, 'emp:' || lower(u.emp_code), 'uid:' || u.id) IN (SELECT broker FROM crm_enquiries WHERE id = ${q.enquiry_id || 0} AND broker IS NOT NULL
          UNION SELECT broker FROM crm_leads WHERE id = ${q.lead_id || 0} AND broker IS NOT NULL) LIMIT 1`;
      const fromBox = vb?.email || null;
      const thread = await quoteThread(sql, q, to.email, fromBox).catch(() => null);
      out.push({ via: 'email', ...(await sendQuoteEmail({ to: to.email, q, pdf, link, ownerName: q.handler_name, thread, fromBox, logoUrl: `${appUrl()}/img/bsc-logo.png`,
        sig: { name: q.handler_name, designation: q.handler_designation, mobile: q.handler_mobile, landline: q.handler_landline } })) });
    }
  }
  if (opt.send_wa) {
    // main number (from the box, else the quotation's) + any additional numbers typed in the send window; each gets its own WhatsApp
    const extra = String(opt.phone2 || '').split(/[,;/\n]+/).map(mob).filter(Boolean);
    const nums = [...new Set([to.phone, ...mainNums.slice(1), ...extra].filter(Boolean))];
    const bad = (String(opt.phone || '') + ',' + String(opt.phone2 || '')).split(/[,;/\n]+/).map(x => x.trim()).filter(x => x && !mob(x));
    for (const b of bad) out.push({ via: 'whatsapp', ok: false, to: b, message: `"${b}" is not a valid mobile number` });
    if (!nums.length) out.push({ via: 'whatsapp', ok: false, message: 'No mobile number' });
    for (const n of nums) { const dup = recent('whatsapp', n);
      if (dup) { out.push({ via: 'whatsapp', ok: false, dup: true, to: n, message: `Not sent again — already sent on WhatsApp to +91${n.slice(-10)} at ${tm(dup)}${dup.by_name ? ' by ' + dup.by_name : ''}` }); continue; }
      const r = await sendQuoteWhatsApp(n, { name: (q.contact || 'Sir / Madam').split(' ')[0], ref: q.ref, total: q.total, valid: q.valid_until, link, proforma: q.doc_type === 'proforma' });
      out.push({ via: 'whatsapp', to: n, ...r, message: (nums.length > 1 ? n + ': ' : '') + (r.message || '') }); }
  }
  const log = out.filter(x => !x.dup).map(x => ({ via: x.via, ok: x.ok, message: x.message, at: new Date().toISOString(), by: me.email, by_name: me.name || '',
    to: x.via === 'email' ? to.email || '' : x.to || to.phone || '', ...(x.via === 'whatsapp' ? { pdf: !!x.pdf } : {}) }));
  const anyOk = out.some(x => x.ok);
  await sql`UPDATE crm_quotes SET sent_log = sent_log || ${JSON.stringify(log)}::jsonb,
    status = CASE WHEN ${anyOk} AND status = 'draft' THEN 'sent' ELSE status END,
    sent_at = CASE WHEN ${anyOk} THEN now() ELSE sent_at END, updated_at = now() WHERE id = ${id}`;
  if (anyOk) await touchEnquiry(sql, q, me.email, 'sent');
  if (anyOk && q.enquiry_id) await sql`INSERT INTO crm_activities (enquiry_id, card_code, type, subject, notes, done, owner_email, created_by)
    VALUES (${q.enquiry_id}, ${q.card_code}, 'note', ${'Quotation ' + q.ref + ' sent'}, ${out.map(x => x.message).join('\n')}, true, ${q.owner_email}, ${me.email})`;
  return { results: out, link };
}

// Conversion (Dec 2026): did a quotation become a sales order in SAP? Auto-match only — same customer (the quote's SAP code, or the BP
// created later for its enquiry / lead / GSTIN), SO dated from the quote date to 45 days after it (or 30 days after validity, if later),
// and the SO shares at least one item with the quote (quotes without SAP item codes: customer + date only). Each SO counts for one
// quotation; the best pairs (most shared items, then nearest date) are taken first. A matched quote is marked accepted (Order received).
export async function matchQuoteOrders(sql) {
  const quotes = await sql`SELECT q.id, q.ref, q.status, q.quote_date::text AS quote_date, q.valid_until::text AS valid_until, q.total, q.lines, q.enquiry_id, q.owner_email,
      COALESCE(q.card_code, e.card_code, l.card_code, (SELECT c.card_code FROM crm_customers c WHERE q.gstin IS NOT NULL AND upper(c.gstin) = upper(q.gstin) AND c.in_sap ORDER BY c.card_code LIMIT 1)) AS card
    FROM crm_quotes q LEFT JOIN crm_enquiries e ON e.id = q.enquiry_id LEFT JOIN crm_leads l ON l.id = q.lead_id
    WHERE q.status IN ('sent', 'accepted', 'expired') AND q.so_entry IS NULL AND q.quote_date > CURRENT_DATE - 200`;
  const withCard = quotes.filter(q => q.card);
  if (!withCard.length) return { matched: 0 };
  const cards = [...new Set(withCard.map(q => q.card))];
  const sos = await sql`SELECT doc_entry, doc_num, card_code, doc_date::text AS doc_date, total, items FROM crm_sap_so
    WHERE NOT canceled AND card_code = ANY(${cards}::text[]) AND doc_date > CURRENT_DATE - 260
      AND doc_entry NOT IN (SELECT so_entry FROM crm_quotes WHERE so_entry IS NOT NULL)`;
  const day = 864e5, dt = v => new Date(String(v).slice(0, 10) + 'T00:00:00Z').getTime();
  const pairs = [];
  for (const q of withCard) {
    const codes = new Set((q.lines || []).map(l => l.item_code).filter(Boolean));
    const from = dt(q.quote_date), to = Math.max(from + 45 * day, q.valid_until ? dt(q.valid_until) + 30 * day : 0);
    for (const o of sos) {
      if (o.card_code !== q.card) continue;
      const t = dt(o.doc_date); if (t < from || t > to) continue;
      const soCodes = new Set((o.items || []).map(i => i.code).filter(Boolean));
      const shared = [...codes].filter(c => soCodes.has(c)).length;
      if (codes.size && !shared) continue;
      pairs.push({ q, o, shared, of: codes.size, gap: Math.round((t - from) / day) });
    }
  }
  pairs.sort((a, b) => b.shared - a.shared || a.gap - b.gap);
  const usedQ = new Set(), usedO = new Set(); let matched = 0;
  for (const p of pairs) {
    if (usedQ.has(p.q.id) || usedO.has(p.o.doc_entry)) continue;
    usedQ.add(p.q.id); usedO.add(p.o.doc_entry);
    const how = `${p.of ? `${p.shared} of ${p.of} items` : 'customer + date (quote has no SAP item codes)'} · SO ${p.gap} day${p.gap === 1 ? '' : 's'} after the quote`;
    const r = await sql`UPDATE crm_quotes SET so_entry = ${p.o.doc_entry}, so_num = ${p.o.doc_num}, so_date = ${String(p.o.doc_date).slice(0, 10)}, so_total = ${p.o.total}, so_match = ${how},
        won_at = now(), card_code = COALESCE(card_code, ${p.q.card}), status = 'accepted', decided_at = COALESCE(decided_at, now()), updated_at = now()
      WHERE id = ${p.q.id} AND so_entry IS NULL RETURNING id`;
    if (!r.length) continue;
    matched++;
    await touchEnquiry(sql, { ...p.q, ref: p.q.ref }, 'SAP', 'accepted').catch(() => null);
    await audit('SAP', 'quote_won', { ref: p.q.ref, so: p.o.doc_num, how });
  }
  return { matched };
}

// Expire sent quotes past their validity (called by the 15-minute job)
export async function expireQuotes(sql) {
  const r = await sql`UPDATE crm_quotes SET status = 'expired', updated_at = now() WHERE status = 'sent' AND valid_until < CURRENT_DATE RETURNING id`;
  return r.length;
}

/* ---------------- OCR: read a customer's RFQ / BOM / PO (PDF or photo) ---------------- */
const OCR_TOOL = { name: 'save_requirement', description: 'Record the customer and every item line found in the document', input_schema: { type: 'object', properties: {
  doc_type: { type: 'string', description: 'RFQ, enquiry, BOM, purchase order, drawing, handwritten note, other' },
  doc_ref: { type: 'string', description: 'their reference / PO / enquiry number, if any' },
  customer: { type: 'object', properties: { company: { type: 'string' }, contact: { type: 'string' }, phone: { type: 'string' }, email: { type: 'string' },
    gstin: { type: 'string' }, address: { type: 'string' }, city: { type: 'string' }, state: { type: 'string' }, pincode: { type: 'string' } } },
  lines: { type: 'array', items: { type: 'object', properties: {
    description: { type: 'string', description: 'the line as the customer wrote it, cleaned up' },
    product: { type: 'string', description: 'normalised product: HR plate, MS plate, chequered plate, HR coil, HR sheet, CR sheet, GP sheet, PPGI sheet, ISMB, ISMC, ISA angle, flat, TMT bar, pipe, base plate, flange, other' },
    grade: { type: 'string', description: 'e.g. E250, E350, IS2062, Fe550D' },
    thickness_mm: { type: 'number' }, width_mm: { type: 'number' }, length_mm: { type: 'number' },
    section_size: { type: 'string', description: 'for sections/bars: e.g. 200x100, 12 mm dia' },
    qty: { type: 'number' }, uom: { type: 'string', description: 'MT, kg, nos, sheets, metres' },
    weight_mt: { type: 'number', description: 'total weight in MT if given or clearly computable' },
    notes: { type: 'string' } }, required: ['description'] } },
  delivery: { type: 'string' }, payment_terms: { type: 'string' }, remarks: { type: 'string' } }, required: ['lines'] } };

export async function ocrDocument({ data, type, name }) {
  const key = env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY');
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set in Vercel — needed to read documents');
  const isPdf = /pdf/i.test(type) || /\.pdf$/i.test(name || '');
  const media = isPdf ? 'application/pdf' : (/png/i.test(type) ? 'image/png' : /webp/i.test(type) ? 'image/webp' : 'image/jpeg');
  const block = isPdf ? { type: 'document', source: { type: 'base64', media_type: media, data } } : { type: 'image', source: { type: 'base64', media_type: media, data } };
  const { r, d } = await claudeMessages(key, { model: env('QUOTE_AI_MODEL') || 'claude-sonnet-5-5', max_tokens: 4000, tools: [OCR_TOOL], tool_choice: { type: 'tool', name: 'save_requirement' },
      system: 'You read steel purchase requirements (RFQs, BOMs, purchase orders, handwritten notes, WhatsApp screenshots) for Bharat Steel (Chennai), a steel stockist. Extract every item line exactly; never invent quantities or sizes. Sizes like "10 x 2500 x 6300" mean thickness x width x length in mm. Keep units as written.',
      messages: [{ role: 'user', content: [block, { type: 'text', text: `File: ${name || 'document'}. Extract the customer details and every steel item line.` }] }] }, 100000);
  if (!r.ok) throw new Error(`Could not read the document (Claude ${r.status}${d?.error?.message ? ': ' + d.error.message : ''})`);
  const x = (d.content || []).find(c => c.type === 'tool_use')?.input;
  if (!x) throw new Error('No items found in the document');
  const lines = [];
  for (const l of x.lines || []) {
    const dims = [l.thickness_mm, l.width_mm, l.length_mm].filter(v => v).join(' x ');
    const text = [l.product, l.section_size, dims, l.grade].filter(Boolean).join(' ') || l.description;
    const m = await matchItems(`${text} ${l.description}`, 3);
    const best = m[0] && m[0].score >= SURE ? m[0] : null;
    const isWeight = /^(mt|ton|tons|tonne|tonnes)$/i.test(l.uom || ''), isKg = /^kgs?$/i.test(l.uom || '');
    const fu = l.weight_mt && !isKg ? fitUnit(l.weight_mt, 'MT', best, null) : isWeight || isKg ? fitUnit(l.qty, l.uom, best, null) : { qty: l.qty || 0, uom: best?.uom || l.uom || 'MT', rate: best ? priceOf(best) || 0 : 0 };
    lines.push({ item_code: best?.item_code || null, description: best ? best.name : clean(l.description, 300), hsn: best?.hsn || null,
      uom: fu.uom, qty: fu.qty, rate: fu.rate, disc: 0,
      src: clean(l.description, 300), matches: m,
      note: [l.weight_mt || isWeight ? '' : (l.qty ? `${l.qty} ${l.uom || ''} — enter weight in MT` : ''), l.notes].filter(Boolean).join('; ') || null });
  }
  return { doc_type: x.doc_type || null, doc_ref: x.doc_ref || null, customer: x.customer || {}, lines, raw: x.lines || [], delivery: x.delivery || null, payment: x.payment_terms || null, remarks: x.remarks || null };
}
