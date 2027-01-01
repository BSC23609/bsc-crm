// Every enquiry that comes in by itself — mail to info@, website form, Google Ads lead form, WhatsApp — is recorded on the
// Enquiries screen as "Received", with the customer, the requirement lines, the source and an owner.
// One open enquiry per customer contact: a second mail / form while the first is still Received or Quote shared adds to it
// instead of opening a duplicate.
import { clean, cleanMulti, phoneDigits, audit } from './_lib.js';
import { sapCheck } from './_mail.js';
import { keywordSort, pickOwner } from './_leads.js';
import { sendEnquiryAssigned } from './_notify.js';

const UNITS = ['MT', 'Kg', 'Nos', 'Sheets', 'Coils', 'Mtr'];
// a mail subject as a request key: its RFQ / PR / indent numbers (e.g. ARYRFQ/002179/2026) and the plain subject words
export function subjKey(subject) {
  const t = String(subject || '');
  if (!t.trim()) return null;
  const refs = [...new Set((t.toUpperCase().match(/[A-Z0-9]+(?:[\/][A-Z0-9]+)+/g) || []).filter(r => /\d/.test(r) && r.length >= 6 && !/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(r)))];
  const text = t.toLowerCase().replace(/^\s*((re|fw|fwd|reminder|gentle reminder|rfq reminder mail|rfq details|urgent)\s*[:\-–]\s*)+/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return { refs, text };
}
export const sameRequest = (a, b) => !!(a && b) && (a.refs.length && b.refs.length ? a.refs.some(r => b.refs.includes(r)) : !!a.text && a.text === b.text);
const d10 = col => `right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 10)`;

// a mail, possibly forwarded by a B2B portal (IndiaMART, BildMart, TradeIndia…): IndiaMART has its own source, the rest are Email "via <portal>"
export function mailSource(via, subject) {
  const v = String(via || '').trim();
  return { source: /indiamart/i.test(v) ? 'IndiaMART' : 'Email', source_detail: clean([v && !/indiamart/i.test(v) ? 'Via ' + v : '', 'Mail: ' + (subject || '')].filter(Boolean).join(' · '), 160) };
}
// Same customer comes back → same salesperson: the owner of their latest lead or enquiry (matched by mobile, email,
// SAP code or exact company name), if that person is still an active user.
export async function previousOwner(sql, x) {
  const p10 = String(phoneDigits(x.phone || '') || '').replace(/\D/g, '').slice(-10), email = clean(x.email, 160).toLowerCase(), card = clean(x.card_code, 40);
  const co = clean(x.company, 200).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!p10 && !email && !card && co.length < 6) return null;
  const rows = await sql.query(`SELECT owner_email, at FROM (
      SELECT owner_email, created_at AS at, phone, email, card_code, company FROM crm_enquiries
      UNION ALL SELECT owner_email, created_at, phone, email, card_code, company FROM crm_leads) t
    WHERE owner_email IS NOT NULL AND (($1 <> '' AND ${d10('phone')} = $1) OR ($2 <> '' AND lower(email) = $2) OR ($3 <> '' AND card_code = $3)
      OR (length($4) >= 6 AND trim(regexp_replace(lower(company), '[^a-z0-9]+', ' ', 'g')) = $4))
    ORDER BY at DESC LIMIT 5`, [p10, email, card, co]);
  if (!rows.length) return null;
  const live = new Set((await sql.query(`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k FROM crm_users WHERE active AND role NOT IN ('broker', 'fieldvisit')`)).map(r => r.k));
  return rows.map(r => r.owner_email).find(o => live.has(o)) || null;
}

// First owner by channel (Dec 2026): every online lead (website form, Google Ads form, WhatsApp / WATI) goes to Vijayalakshmi,
// every mail to info@ to Varsha (mails into VB's mailbox, or sent by VB: Aarthi). Admin → WATI → "First owner of new leads" can change the person ('' = off for online leads only,
// then the old rules apply: same customer → previous owner, else by category). Not set yet → found by name.
const CH_DEFAULT = { online: 'vijayalakshmi', mail: 'varsha' };
export async function channelOwner(sql, cfg, kind) {
  const set = cfg?.wati?.[kind + 'Owner'];
  // Dec 2026: every mail into info@ goes to Varsha — "off" is not allowed for mail any more
  if (set === '' && kind !== 'mail') return null;
  const staff = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') ORDER BY id`;
  if (set && staff.some(u => u.k === set)) return set;
  const want = CH_DEFAULT[kind];
  const hit = staff.filter(u => String(u.name || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).includes(want));
  return hit.length ? hit[0].k : null;
}

// lead / form source text -> the Enquiries source list
export function enqSource(src = '', channel = '') {
  const s = `${src} ${channel}`.toLowerCase();
  if (/indiamart/.test(s)) return 'IndiaMART';
  if (/google ads|gads/.test(s)) return /whatsapp|wati/.test(s) ? 'WATI' : 'Google Ads';
  if (/whatsapp|wati/.test(s)) return /campaign|broadcast/.test(s) ? 'WATI Campaign' : 'WATI';   // chats on the WATI number (Dec 2026)
  if (/paid|campaign|cpc|ads/.test(s)) return 'Website – paid campaign';
  if (/web|site|organic|form/.test(s)) return 'Website – organic';
  if (/mail/.test(s)) return 'Email';
  return 'Other';
}

// products as read from a mail / form -> enquiry item lines
export function toItems(products = [], fallback = '') {
  const items = (Array.isArray(products) ? products : products ? [products] : []).slice(0, 30).map(p => {
    let qty = Number(String(p.qty ?? '').replace(/[^\d.]/g, '')) || 0;
    const u = String(p.unit || '').toLowerCase();
    const unit = /^(mt|ton|tons|tonne|tonnes|t)$/.test(u) ? 'MT' : /^kgs?$/.test(u) ? 'Kg' : /^(nos?|pcs?|pieces?|numbers?|plates?)$/.test(u) ? 'Nos'
      : /^sheets?$/.test(u) ? 'Sheets' : /^coils?$/.test(u) ? 'Coils' : /^(m|mtr|mtrs|meters?|metres?)$/.test(u) ? 'Mtr' : 'MT';
    if (!u && !qty) qty = 0;
    return { product: clean(p.item || p.product, 120), grade: clean(p.grade, 40), size: clean(p.size, 80), qty, unit: UNITS.includes(unit) ? unit : 'MT' };
  }).filter(i => i.product);
  if (!items.length && fallback) items.push({ product: clean(fallback, 120), grade: '', size: '', qty: 0, unit: 'MT' });
  return items;
}
const totalMt = items => items.reduce((a, x) => a + (x.unit === 'MT' ? x.qty : x.unit === 'Kg' ? x.qty / 1000 : 0), 0);

async function nextRef(sql, attempt) {
  const yy = String(new Date(Date.now() + 330 * 6e4).getUTCFullYear()).slice(2);
  const [{ n }] = await sql`SELECT COALESCE(MAX(substring(ref from 8)::int), 0) + 1 + ${attempt} AS n FROM crm_enquiries WHERE ref LIKE ${'ENQ-' + yy + '-%'}`;
  return `ENQ-${yy}-${String(n).padStart(4, '0')}`;
}

// Every enquiry also has a lead record (hidden from the Leads screen when added here): reuse the customer's open lead (same mobile or
// email, not won / lost), otherwise open one. Returns the lead id.
const CHANNEL = { 'WhatsApp': 'whatsapp', 'Google Ads': 'gads', 'Website – organic': 'web', 'Website – paid campaign': 'web', 'Email': 'mail', 'IndiaMART': 'mail' };
export async function ensureLead(sql, x, enq) {
  const phone = phoneDigits(x.phone || '') || null, email = clean(x.email, 160).toLowerCase() || null;
  const p10 = (phone || '').replace(/\D/g, '').slice(-10);
  if (p10 || email) {
    const [l] = await sql.query(`SELECT id FROM crm_leads WHERE stage NOT IN ('won', 'lost') AND broker IS NOT DISTINCT FROM $3
      AND (($1 <> '' AND ${d10('phone')} = $1) OR ($2 <> '' AND lower(email) = $2)) ORDER BY id DESC LIMIT 1`, [p10, email || '', x.broker || null]);
    if (l) {
      await sql`UPDATE crm_leads SET last_inbound_at = now(), updated_at = now() WHERE id = ${l.id}`.catch(() => null);
      return { id: l.id, created: false };
    }
  }
  const prod = (enq.items || []).filter(i => !/to be confirmed/i.test(i.product)).slice(0, 3).map(i => [i.product, i.grade, i.size].filter(Boolean).join(' ')).join('; ');
  const notes = [x.remarks, x.gstin && 'GSTIN ' + x.gstin, x.address, `Enquiry ${enq.ref} (${x.source}${x.source_detail ? ' · ' + x.source_detail : ''})`].filter(Boolean).join('\n');
  const [{ id }] = await sql`INSERT INTO crm_leads (company, contact, designation, phone, email, gstin, address, city, state, pincode, product, est_mt, source, source_detail,
      channel, category, stage, owner_email, next_action_at, notes, card_code, sap_status, match_basis, suggest_code, created_by, last_inbound_at)
    VALUES (${enq.company}, ${clean(x.contact, 120) || null}, ${clean(x.designation, 100) || null}, ${phone}, ${email}, ${clean(x.gstin, 15).toUpperCase() || null},
      ${clean(x.address, 400) || null}, ${clean(x.city, 80) || null}, ${clean(x.state, 60) || null}, ${(String(x.pincode || '').match(/[1-9][0-9]{5}/) || [null])[0]},
      ${clean(prod, 120) || null}, ${totalMt(enq.items || []) || null}, ${x.source}, ${clean(x.source_detail, 300) || null}, ${CHANNEL[x.source] || 'other'}, ${x.category || null},
      'new', ${enq.owner || null}, ${new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10)}, ${cleanMulti(notes, 3000) || null},
      ${enq.card || null}, ${enq.sap_status || null}, ${enq.basis || null}, ${enq.suggest || null}, ${x.by || 'auto'}, now())
    ON CONFLICT DO NOTHING RETURNING id`;
  if (id && x.broker) await sql`UPDATE crm_leads SET broker = ${x.broker} WHERE id = ${id}`;
  // added by itself from a mail / enquiry / quotation: the customer is already being handled, so it stays off the Leads screen
  // (kept in the database for matching and history; a broker's own leads stay visible to him)
  if (id && !x.broker) await sql`UPDATE crm_leads SET hidden = true WHERE id = ${id}`;
  return id ? { id, created: true } : null;
}

/**
 * x: { source, source_detail, company, contact, designation, phone, email, gstin, address, city, state, pincode, card_code,
 *      items, remarks, owner, lead_id, party_id, at, by, category, notify }
 * returns { id, ref, created } or null when there is nothing to record
 */
export async function autoEnquiry(sql, cfg, x) {
  const phone = phoneDigits(x.phone || '') || null, email = clean(x.email, 160).toLowerCase() || null;
  const company = clean(x.company || x.contact || email || phone || '', 200);
  if (!company) return null;
  const items = x.items && x.items.length ? x.items : [{ product: 'Requirement to be confirmed', grade: '', size: '', qty: 0, unit: 'MT' }];
  const remarks = cleanMulti(x.remarks, 3000) || null;
  const stamp = x.at ? new Date(x.at) : new Date();
  const stampTxt = new Date(stamp.getTime() + 5.5 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

  // already an open enquiry for this customer contact? add to it — for mails only when it is the SAME request (Dec 2026):
  // same RFQ / PR number or same subject (a reminder, reply or revision). A new RFQ from the same company (another plant or buyer)
  // with its own items is its own enquiry — before this, every Ramco plant's RFQ piled into one enquiry and items past 40 were lost.
  const mailKey = subjKey(x.subject);
  let open = null;
  if (x.kind === 'mail' && mailKey) {   // first: the customer's open enquiry for this very request (same RFQ no / subject), wherever it is
    const dom = (email || '').split('@')[1] || '', co = clean(x.company, 200).toLowerCase();
    const cands = await sql`SELECT id, ref, items, remarks, mail_subjects, source_detail FROM crm_enquiries WHERE status IN ('received', 'quoted') AND broker IS NULL
        AND created_at > now() - interval '120 days' AND ((${dom} <> '' AND lower(split_part(email, '@', 2)) = ${dom}) OR (${x.card_code || ''} <> '' AND card_code = ${x.card_code || ''})
          OR (${co} <> '' AND lower(company) = ${co})) ORDER BY id DESC LIMIT 30`;
    open = cands.find(o => [...(o.mail_subjects || []), subjKey((String(o.source_detail || '').match(/Mail: (.*)$/) || [])[1] || '')].some(k => sameRequest(k, mailKey))) || null;
    if (open && x.broker) open = null;
  }
  if (!open && x.party_id) [open] = await sql`SELECT e.id, e.ref, e.items, e.remarks FROM crm_mail_party p JOIN crm_enquiries e ON e.id = p.enquiry_id
      WHERE p.id = ${x.party_id} AND e.status IN ('received', 'quoted')`;
  if (!open && x.lead_id) [open] = await sql`SELECT id, ref, items, remarks FROM crm_enquiries WHERE lead_id = ${x.lead_id} AND status IN ('received', 'quoted') ORDER BY id DESC LIMIT 1`;
  if (!open && (phone || email)) {
    const p10 = (phone || '').replace(/\D/g, '').slice(-10);
    [open] = await sql.query(`SELECT id, ref, items, remarks FROM crm_enquiries WHERE status IN ('received', 'quoted') AND created_at > now() - interval '30 days'
      AND (($1 <> '' AND ${d10('phone')} = $1) OR ($2 <> '' AND lower(email) = $2)) ORDER BY id DESC LIMIT 1`, [p10, email || '']);
  }
  if (open && x.kind === 'mail' && x.subject) {
    const realItems = (x.items || []).some(i => !/to be confirmed/i.test(i.product || ''));
    const [o] = await sql`SELECT mail_subjects, source_detail FROM crm_enquiries WHERE id = ${open.id}`;
    const keys = [...(o?.mail_subjects || []), subjKey((String(o?.source_detail || '').match(/Mail: (.*)$/) || [])[1] || '')].filter(k => k && (k.refs.length || k.text));
    if (realItems && !keys.some(k => sameRequest(k, mailKey))) open = null;   // a new request with its own items → its own enquiry
  }
  if (open && x.broker !== undefined) {   // a broker's enquiry is never added to a BSC one (and the other way round)
    const [o] = await sql`SELECT broker FROM crm_enquiries WHERE id = ${open.id}`;
    if ((o?.broker || null) !== (x.broker || null)) open = null;
  } else if (open) {
    const [o] = await sql`SELECT broker FROM crm_enquiries WHERE id = ${open.id}`;
    if (o?.broker) open = null;
  }
  if (open) {
    const seen = new Set((open.items || []).map(i => `${i.product}|${i.size}`.toLowerCase()));
    const add = (x.items || []).filter(i => !/to be confirmed/i.test(i.product) && !seen.has(`${i.product}|${i.size}`.toLowerCase()));
    // drop placeholders, and raw JSON text saved as an item by an earlier cut-off mail read
    const merged = [...(open.items || []).filter(i => !(add.length && (/to be confirmed/i.test(i.product) || /^\s*\[?\s*\{\s*"/.test(String(i.product || ''))))), ...add].slice(0, 150);
    const note = remarks ? `${open.remarks ? open.remarks + '\n\n' : ''}[${stampTxt} · ${x.source}] ${remarks}`.slice(-3800) : open.remarks;
    if (x.order) {   // a PO mail for a request already open / quoted: the customer has ordered (Dec 2026)
      const [c] = await sql`SELECT card_code FROM crm_enquiries WHERE id = ${open.id}`;
      const st = (c?.card_code || x.card_code) ? 'bp_created' : 'order_received';
      await sql`UPDATE crm_enquiries SET status = ${st}, order_at = COALESCE(order_at, ${stamp.toISOString()}::timestamptz),
          stage_log = COALESCE(stage_log, '[]'::jsonb) || ${JSON.stringify([{ status: st, at: stamp.toISOString(), by: x.by || 'auto', note: 'PO received by mail' }])}::jsonb
        WHERE id = ${open.id}`;
    }
    await sql`UPDATE crm_enquiries SET items = ${JSON.stringify(merged)}::jsonb, total_qty = ${totalMt(merged) || null}, remarks = ${note},
        phone = COALESCE(phone, ${phone}), email = COALESCE(email, ${email}), lead_id = COALESCE(lead_id, ${x.lead_id || null}),
        mail_subjects = CASE WHEN ${mailKey ? JSON.stringify(mailKey) : null}::jsonb IS NULL THEN mail_subjects ELSE mail_subjects || ${mailKey ? JSON.stringify(mailKey) : null}::jsonb END, updated_at = now() WHERE id = ${open.id}`;
    if (x.party_id) await sql`UPDATE crm_mail_party SET enquiry_id = ${open.id} WHERE id = ${x.party_id}`;
    if (x.lead_id) await sql`UPDATE crm_leads SET last_inbound_at = now() WHERE id = ${x.lead_id}`.catch(() => null);
    return { id: open.id, ref: open.ref, created: false };
  }

  // owner: given (lead owner) -> by BSC category of the requirement (Admin → WATI categories, round robin) -> general owners
  let owner = x.owner || null;
  if (!owner && x.kind && !x.broker) owner = await channelOwner(sql, cfg, x.kind).catch(() => null);   // info@ mail → Varsha
  if (!owner && !x.broker) owner = await previousOwner(sql, { phone, email, card_code: x.card_code, company }).catch(() => null);
  if (!owner) {
    const k = keywordSort([x.category ? '' : items.map(i => [i.product, i.grade, i.size].join(' ')).join(' '), remarks || ''].join(' '), cfg);
    owner = await pickOwner(sql, cfg, x.category || (k.found && k.company === 'bsc' ? k.category : null));
  }
  const chk = await sapCheck(sql, { company, phone, email, gstin: x.gstin, city: x.city });
  const card = x.card_code || (chk.status === 'existing' ? chk.code : null);
  const enqDate = new Date(stamp.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
  let id = null, ref = null;
  for (let attempt = 0; attempt < 4 && !id; attempt++) {
    ref = await nextRef(sql, attempt);
    try {
      [{ id }] = await sql`INSERT INTO crm_enquiries (ref, enq_date, company, contact, designation, phone, email, gstin, address, city, state, pincode, source, source_detail,
          items, total_qty, remarks, status, owner_email, card_code, sap_status, match_basis, suggest_code, lead_id, created_by, stage_log, mail_subjects)
        VALUES (${ref}, ${enqDate}, ${company}, ${clean(x.contact, 120) || null}, ${clean(x.designation, 100) || null}, ${phone}, ${email}, ${clean(x.gstin, 15).toUpperCase() || null},
          ${clean(x.address, 400) || null}, ${clean(x.city, 80) || null}, ${clean(x.state, 60) || null}, ${(String(x.pincode || '').match(/[1-9][0-9]{5}/) || [null])[0]},
          ${x.source}, ${clean(x.source_detail, 160) || null}, ${JSON.stringify(items)}::jsonb, ${totalMt(items) || null}, ${remarks}, 'received', ${owner},
          ${card}, ${card ? 'existing' : chk.status}, ${chk.basis || null}, ${chk.code || chk.suggest || null}, ${x.lead_id || null}, ${x.by || 'auto'},
          ${JSON.stringify([{ status: 'received', at: stamp.toISOString(), by: x.by || 'auto' }])}::jsonb, ${JSON.stringify(mailKey ? [mailKey] : [])}::jsonb) RETURNING id`;
    } catch (e) { if (!/duplicate key/.test(e.message)) throw e; }
  }
  if (!id) return null;
  if (x.order) {   // a direct PO mail (Dec 2026): it is an order, not an enquiry — Order received (customer already in SAP → BP created)
    const st = card ? 'bp_created' : 'order_received';
    await sql`UPDATE crm_enquiries SET status = ${st}, order_at = ${stamp.toISOString()}::timestamptz,
        stage_log = stage_log || ${JSON.stringify([{ status: st, at: stamp.toISOString(), by: x.by || 'auto', note: 'PO received by mail' }])}::jsonb WHERE id = ${id}`;
  }
  if (x.broker) await sql`UPDATE crm_enquiries SET broker = ${x.broker} WHERE id = ${id}`;
  if (x.party_id) await sql`UPDATE crm_mail_party SET enquiry_id = ${id} WHERE id = ${x.party_id}`;
  // and on the Leads screen
  let leadId = x.lead_id || null;
  if (!leadId) {
    const l = await ensureLead(sql, x, { ref, company, items, owner, card, sap_status: card ? 'existing' : chk.status, basis: chk.basis, suggest: chk.code || chk.suggest }).catch(() => null);
    if (l?.id) {
      leadId = l.id;
      await sql`UPDATE crm_enquiries SET lead_id = ${leadId} WHERE id = ${id}`;
      if (x.party_id) await sql`UPDATE crm_mail_party SET lead_id = COALESCE(lead_id, ${leadId}) WHERE id = ${x.party_id}`;
    }
  }
  await audit(x.by || 'auto', 'enq_auto', { id, ref, source: x.source });
  // tell the owner (mail enquiries; form / WhatsApp leads already told the owner about the lead)
  if (x.notify && owner && cfg.wati.notifyOwner) {
    const [u] = await sql`SELECT name, mobile FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}`;
    if (u?.mobile) {
      const details = items.slice(0, 3).map(i => [i.product, i.grade, i.size, i.qty ? i.qty + ' ' + i.unit : ''].filter(Boolean).join(' ')).join('; ') + (items.length > 3 ? ` +${items.length - 3} more` : '');
      await sendEnquiryAssigned(u.mobile, { name: (u.name || '').split(' ')[0], ref, company, details, by: x.source }).catch(() => null);
    }
  }
  return { id, ref, created: true, owner, lead_id: leadId };
}
