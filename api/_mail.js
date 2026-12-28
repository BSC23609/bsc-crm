// Mailbox reader for info@bharatsteels.in — and each broker's own mailbox (vb@bharatsteels.in): his customers' mails become his enquiries (owner Aarthi).
//   Microsoft Graph (app-only, Mail.Read)  ->  quick local filter  ->  Claude reads body + signature (+ PDF/image attachments)
//   ->  checked against the SAP customers already in the CRM  ->  one "customer data sheet" per company (crm_mail_party).
// Runs from /api/cron?job=mail (GitHub Actions every 15 min) or the "Check mail now" button.
import { getSql, gstinProblem, phoneDigits, clean, loadConfig , brokerOwner } from './_lib.js';
import { claudeMessages } from './_ai.js';
import { autoEnquiry, toItems, mailSource } from './_autoenq.js';

const env = (...names) => { for (const n of names) if (process.env[n]) return process.env[n].trim(); return ''; };
const G = () => ({
  tenant: env('MS_TENANT_ID', 'AZURE_TENANT_ID', 'GRAPH_TENANT_ID', 'TENANT_ID'),
  client: env('MS_CLIENT_ID', 'AZURE_CLIENT_ID', 'GRAPH_CLIENT_ID', 'CLIENT_ID'),
  secret: env('MS_CLIENT_SECRET', 'AZURE_CLIENT_SECRET', 'GRAPH_CLIENT_SECRET', 'CLIENT_SECRET'),
  mailbox: env('MAIL_MAILBOX') || 'info@bharatsteels.in'
});
const AI_KEY = () => env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY');
const AI_MODEL = () => env('MAIL_AI_MODEL') || 'claude-haiku-5-5';
const BACKFILL_DAYS = () => Math.max(0, Number(env('MAIL_BACKFILL_DAYS')) || 90);
export const mailReady = () => { const g = G(); return { graph: !!(g.tenant && g.client && g.secret), ai: !!AI_KEY(), mailbox: g.mailbox, model: AI_MODEL() }; };

// Metfraa and Crayon are group companies that BUY steel from BSC: their mails are read like any customer's (not skipped as internal)
const OWN_DOMAINS = ['bharatsteels.in', 'thebharatsteelgroup.com', 'vestrics.com', 'g2steel.in',
  ...env('MAIL_IGNORE_DOMAINS').toLowerCase().split(/[,\s]+/).filter(Boolean)];
const OWN_PHONES = ['4467917800', '9444085016', '9500680093', '9884042222', '7401233000'];
export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'ymail.com', 'rediffmail.com', 'rediff.com', 'hotmail.com',
  'outlook.com', 'outlook.in', 'live.com', 'live.in', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'protonmail.com', 'proton.me', 'zoho.com', 'zohomail.in', 'mail.com', 'gmx.com']);
const PORTALS = ['indiamart.com', 'tradeindia.com', 'justdial.com', 'exportersindia.com', 'sulekha.com', 'steelmint.com', 'bigmint.co', 'indiamart.in'];
const domainOf = e => String(e || '').toLowerCase().split('@')[1] || '';
const isOwn = d => OWN_DOMAINS.some(o => d === o || d.endsWith('.' + o));
const isPortal = d => PORTALS.some(o => d === o || d.endsWith('.' + o));

/* ---------------- Microsoft Graph ---------------- */
let tok = null;
export async function graphToken() { return token(); }
async function token() {
  if (tok && tok.exp > Date.now() + 60000) return tok.value;
  const g = G();
  const r = await fetch(`https://login.microsoftonline.com/${g.tenant}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: g.client, client_secret: g.secret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Microsoft sign-in failed: ' + (d.error_description || d.error || r.status).toString().split('\r')[0]);
  tok = { value: d.access_token, exp: Date.now() + (d.expires_in || 3000) * 1000 };
  return tok.value;
}
export async function graph(path, extraHeaders = {}) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch('https://graph.microsoft.com/v1.0' + path, { headers: { Authorization: 'Bearer ' + await token(), ...extraHeaders }, signal: AbortSignal.timeout(30000) });
    if ((r.status === 429 || r.status >= 500) && attempt < 2) { await sleep(Math.min(20, Number(r.headers.get('retry-after')) || 5) * 1000); continue; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Mailbox read failed (${r.status}): ${d.error?.message || ''}`);
    return d;
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Outlook changes a mail's Graph id whenever the mail is moved to another folder (by a person, a rule, after replying…),
// so a saved graph_id can go stale ("The specified object was not found in the store", 404). The internet message id never
// changes: when the saved id fails, find the mail again by it, save the new id and return it. row: { id (internetMessageId), graph_id }.
const boxOf = row => (row && row.mailbox) || G().mailbox;
// reply: the id is for replying from info@ — a mail that came into a broker's mailbox cannot be replied to from there, so the reply
// goes as a plain mail in the same thread (In-Reply-To) instead
export async function freshGraphId(sql, row, { reply = false, replyFrom = null } = {}) {
  if (!row) return null;
  // replying works only from the mailbox the mail is in: info@ for info@ mails, vb@ for mails that came into VB's mailbox
  if (reply || replyFrom) { const want = String(replyFrom || G().mailbox).toLowerCase(); if (String(boxOf(row)).toLowerCase() !== want) { row.graph_id = null; return null; } }
  const mb = encodeURIComponent(boxOf(row));
  if (row.graph_id) {
    try { await graph(`/users/${mb}/messages/${encodeURIComponent(row.graph_id)}?$select=id`); return row.graph_id; }
    catch (e) { if (!/\((404|400)\)/.test(e.message)) throw e; }
  }
  if (!/@/.test(row.id || '')) throw new Error(`This mail is no longer in the ${boxOf(row)} mailbox (moved or deleted)`);
  const f = encodeURIComponent(`internetMessageId eq '${String(row.id).replace(/'/g, "''")}'`);
  const d = await graph(`/users/${mb}/messages?$filter=${f}&$select=id,parentFolderId&$top=5`);
  const id = (d.value || [])[0]?.id;
  if (!id) throw new Error(`This mail is no longer in the ${boxOf(row)} mailbox (deleted)`);
  if (id !== row.graph_id) await sql`UPDATE crm_mail SET graph_id = ${id} WHERE id = ${row.id}`;
  row.graph_id = id;
  return id;
}

// Files worth reading in a mail: PDF / image attachments, plus photos pasted into the body (inline images over ~25 KB —
// smaller ones are logos and signature icons). Returns [{ name, type, data (base64) }] when withData.
const INLINE_MIN = 25000;
export async function mailFiles(graphId, { withData = true, max = 5, mailbox = null } = {}) {
  const box = encodeURIComponent(mailbox || G().mailbox);
  const a = await graph(`/users/${box}/messages/${encodeURIComponent(graphId)}/attachments?$select=id,name,contentType,size,isInline`);
  const list = (a.value || []).filter(x => x['@odata.type'] === '#microsoft.graph.fileAttachment')
    .map(x => ({ id: x.id, name: x.name || 'file', inline: !!x.isInline, size: x.size || 0, type: String(x.contentType || '').toLowerCase() }))
    .map(x => ({ ...x, type: ATT_TYPES[x.type] ? x.type : (extType(x.name) || x.type) }))
    .filter(x => ATT_TYPES[x.type] && x.size <= 4.5e6 && (!x.inline || (ATT_TYPES[x.type] === 'image' && x.size >= INLINE_MIN)))
    .slice(0, max);
  if (!withData) return list;
  const out = [];
  for (const f of list) {
    try { const d = await graph(`/users/${box}/messages/${encodeURIComponent(graphId)}/attachments/${encodeURIComponent(f.id)}`);
      if (d.contentBytes) out.push({ ...f, type: f.type === 'image/jpg' ? 'image/jpeg' : f.type, data: d.contentBytes }); } catch { /* skip that file */ }
  }
  return out;
}
const SELECT = 'id,internetMessageId,receivedDateTime,from,sender,toRecipients,ccRecipients,subject,body,hasAttachments,isDraft,internetMessageHeaders';

/* ---------------- quick filter (no AI) ---------------- */
const BOT_LOCAL = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?|alerts?|newsletter|news|updates|marketing|promotions?|digest|support-noreply|system|automated|auto-?confirm)([._+-].*)?$/i;
const AUTO_SUBJ = /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|undeliverable|delivery (status|has failed)|mail delivery|returned mail|read:|not read:|accepted:|declined:|tentative:)/i;
function prefilter(m) {
  const from = (m.from?.emailAddress?.address || m.sender?.emailAddress?.address || '').toLowerCase();
  const d = domainOf(from), local = from.split('@')[0];
  if (m.isDraft) return 'draft';
  if (!from) return 'no sender';
  if (isOwn(d)) return 'internal / group mail';
  if (isPortal(d)) return null;                                     // IndiaMART etc. buy-leads go to Claude even though they look automated
  if (AUTO_SUBJ.test(m.subject || '')) return 'auto-reply / delivery report';
  if (BOT_LOCAL.test(local)) return 'automated sender';
  const h = Object.fromEntries((m.internetMessageHeaders || []).map(x => [String(x.name).toLowerCase(), String(x.value)]));
  if (h['list-unsubscribe'] || /bulk|list|junk/i.test(h.precedence || '')) return 'newsletter / bulk mail';
  if (/^auto-(generated|replied)/i.test(h['auto-submitted'] || '')) return 'auto-generated';
  // Microsoft's own spam verdict on the mail (spam confidence level 5+ / filtered as spam or phishing)
  const scl = Number(h['x-ms-exchange-organization-scl']);
  if ((scl >= 5 && scl <= 9) || /SFV:(SPM|SKS)|CAT:(SPM|HSPM|PHSH|HPHSH|MALW)/i.test(h['x-forefront-antispam-report'] || '') || /^yes/i.test(h['x-spam-flag'] || '')) return 'spam (Outlook spam filter)';
  return null;
}
const htmlToText = h => String(h || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"');
const tidy = t => String(t || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();

/* ---------------- Claude ---------------- */
const CATEGORIES = ['customer_enquiry', 'customer_order', 'customer_payment_or_accounts', 'customer_complaint_or_quality', 'customer_documents_or_kyc', 'customer_other',
  'vendor_or_supplier', 'transporter_or_logistics', 'bank_or_finance', 'government_or_tax', 'job_application', 'marketing_or_spam', 'other'];
const S = { type: 'string' }, SA = { type: 'array', items: { type: 'string' } };
const TOOL = {
  name: 'save_mail',
  description: 'Save what this email is and the customer details found in it.',
  input_schema: {
    type: 'object',
    properties: {
      category: { type: 'string', enum: CATEGORIES },
      is_customer: { type: 'boolean', description: 'true only if the sender (or the buyer in a lead-portal mail) buys or wants to buy from us' },
      confidence: { type: 'number', description: '0 to 1' },
      via_portal: { type: 'string', description: 'IndiaMART / TradeIndia / JustDial etc. if this is a lead-portal mail, else empty' },
      company: S, contact_name: S, designation: S,
      emails: SA, mobiles: SA, landlines: SA, website: S,
      gstin: { type: 'string', description: '15-character GSTIN exactly as written, only if present' }, pan: S,
      address: S, city: S, state: S, pincode: S,
      segment: { type: 'string', description: 'their business/industry if clear, e.g. Fabricator, OEM, Contractor, Trader, Auto ancillary, PEB, Boilers' },
      products: { type: 'array', items: { type: 'object', properties: { item: S, grade: S, size: S, qty: S, unit: S } } },
      summary: { type: 'string', description: 'one plain-English line: what they want / what this mail is' },
      action_needed: { type: 'string', description: 'what our sales team should do next, short; empty if nothing' },
      attachments_worth_reading: { type: 'boolean', description: 'true if the attachments probably hold customer details or requirements (GST certificate, PO, enquiry list, drawing, visiting card, letterhead)' },
      documents_seen: { ...SA, description: 'kinds of documents in the attachments, e.g. GST certificate, Purchase order, Enquiry list' }
    },
    required: ['category', 'is_customer', 'summary']
  }
};
const SYSTEM = `You read emails that arrive at info@bharatsteels.in, the shared mailbox of Bharat Steel (Chennai) Pvt. Ltd. (BSC), a steel stockist and processor in Chennai and Salem (HR/CR coils and sheets, plates, structural sections, slitting and cut-to-length). Group companies: Metfraa Steel Buildings (pre-engineered buildings), Crayon Roofings & Structures (roofing), G2 Steel Services.

Decide what each email is and extract the customer's details for our CRM. Always answer by calling save_mail.

Who is a customer: a business or person that buys or may buy from us — enquiries/RFQs, quotations they asked for, purchase orders, order or dispatch follow-ups, payment or remittance advice from a buyer, account statements from a buyer, complaints, KYC / GST documents for opening their account. NOT customers: steel producers and suppliers sending us offers or invoices, transporters, service providers, software or marketing vendors, banks, government/GST notices, job seekers, newsletters, internal mail.

Group companies: Metfraa Steel Buildings (metfraa.com) and Crayon Roofings & Structures (crayonroofings.com) buy steel from Bharat Steel. A material requirement, RFQ, purchase order or follow-up from them is a customer mail like any other (the company is Metfraa / Crayon; forwarded RFQs from their own clients are still Metfraa's / Crayon's requirement). Their internal mails not about buying from us (housekeeping items, returns, accounts admin) are not customer mails.

Lead-portal emails (IndiaMART, TradeIndia, JustDial ...): the BUYER described in the email is the customer. Set via_portal and take the buyer's name, company, phone, city and requirement from the email body — never the portal's own details.

Rules:
- Take details from the sender's own latest message and email signature first; earlier quoted messages may help, but never extract OUR details: domain bharatsteels.in; phones 044 6791 7800, 94440 85016, 95006 80093; our Ponneri / Thirunilai / Coimbatore addresses; our GSTIN.
- Use only what is written. Leave a field empty rather than guess. Copy GSTIN, PAN, phone numbers and emails exactly.
- products: each item they ask about or order, with grade, size/thickness and quantity as written (e.g. item "HR Plate", grade "E250", size "10mm x 2500 x 6300", qty "15", unit "MT").
- marketing_or_spam: unsolicited sales pitches TO us (SEO / website / app / software / digital marketing services, loans, business data lists, event or award invitations, "we are manufacturers / suppliers of …" offering their products), scams, phishing ("verify your account", fake invoices or payment links, prize or lottery), and mass mailers. These are never a customer_enquiry, even when they mention steel or ask for a reply; set is_customer false.
- customer_enquiry vs customer_order: customer_order only when they actually place or confirm an order — a PO attached or quoted by number, "please supply / dispatch", "we confirm the order" — or follow up on an order already placed (dispatch, loading, vehicle, delivery status). Asking for a price, rate, door-delivery price, payment / LC / credit terms, availability or delivery time BEFORE placing the PO is a customer_enquiry, even when they say they will place the PO after (e.g. "send door delivery price and LC 90 days terms to place PO" = customer_enquiry). An RFQ, or an LOI that still asks for rates, is also a customer_enquiry.
- summary: one short line, e.g. "Enquiry for 20 MT E350 plates 12mm for a PEB project, Hosur".`;

async function claude(content) {
  for (let attempt = 0; ; attempt++) {
    const { r, d } = await claudeMessages(AI_KEY(), { model: AI_MODEL(), max_tokens: 6000, system: SYSTEM, tools: [TOOL], tool_choice: { type: 'tool', name: 'save_mail' }, messages: [{ role: 'user', content }] }, 90000);
    if ((r.status === 429 || r.status === 529 || r.status >= 500) && attempt < 2) { await sleep(Math.min(30, Number(r.headers.get('retry-after')) || 8) * 1000); continue; }
    if (!r.ok) { const e = new Error(`Claude API ${r.status}: ${d.error?.message || ''}`); e.transient = r.status === 429 || r.status >= 500 || r.status === 401; throw e; }
    const use = (d.content || []).find(c => c.type === 'tool_use');
    if (!use) throw new Error('Claude did not return the details');
    return { x: use.input || {}, tokens: (d.usage?.input_tokens || 0) + (d.usage?.output_tokens || 0) };
  }
}
const ATT_TYPES = { 'application/pdf': 'document', 'image/jpeg': 'image', 'image/jpg': 'image', 'image/png': 'image', 'image/webp': 'image', 'image/gif': 'image' };
const extType = n => ({ pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' })[String(n).split('.').pop().toLowerCase()];

/* ---------------- SAP matching ---------------- */
const STOP = new Set(['m', 's', 'ms', 'the', 'pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'and', 'india', 'inc', 'corp', 'corporation', 'opc']);
const ABBR = { engg: 'engineering', eng: 'engineering', engineerings: 'engineering', inds: 'industries', ind: 'industries', industry: 'industries', ent: 'enterprises', enterprise: 'enterprises',
  mfg: 'manufacturing', mfrs: 'manufacturers', fab: 'fabricators', fabs: 'fabricators', fabrication: 'fabricators', fabricator: 'fabricators', intl: 'international', bros: 'brothers', tech: 'technologies',
  technology: 'technologies', sys: 'systems', svcs: 'services', service: 'services', steels: 'steel', structurals: 'structural', works: 'works', wks: 'works' };
export const normName = s => String(s || '').toLowerCase().replace(/m\/s\.?/g, ' ').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').split(' ')
  .filter(w => w && !STOP.has(w)).map(w => ABBR[w] || w).join(' ');
const p10 = v => { const d = phoneDigits(v); return d.length >= 10 ? d.slice(-10) : ''; };
const splitEmails = v => String(v || '').toLowerCase().split(/[;,\s]+/).filter(e => e.includes('@'));
export async function loadMatcher(sql) {
  const cust = await sql`SELECT card_code, name, gstin, phone, email, data FROM crm_customers WHERE in_sap`;
  const extra = await sql`SELECT section, card_code, data FROM crm_sap WHERE section IN ('contacts', 'addresses') AND card_code IS NOT NULL`;
  const M = { gst: new Map(), email: new Map(), domain: new Map(), phone: new Map(), name: new Map(), names: [], byCode: new Map(), place: new Map() };
  const addPlace = (code, city, zip) => { const p = M.place.get(code) || { cities: new Set(), pins: new Set() };
    const c = normName(city); if (c) p.cities.add(c); const z = String(zip || '').match(/[1-9][0-9]{5}/); if (z) p.pins.add(z[0]); M.place.set(code, p); };
  const addSet = (map, k, code) => { if (!k) return; if (!map.has(k)) map.set(k, new Set()); map.get(k).add(code); };
  const addEmail = (e, code) => { for (const x of splitEmails(e)) { if (!M.email.has(x)) M.email.set(x, code); const d = domainOf(x); if (d && !FREE_MAIL.has(d) && !isOwn(d)) addSet(M.domain, d, code); } };
  for (const c of cust) {
    M.byCode.set(c.card_code, c.name);
    addPlace(c.card_code, c.data?.City, c.data?.ZipCode); addPlace(c.card_code, c.data?.BillCity, null);
    if (c.gstin) M.gst.set(c.gstin.toUpperCase(), c.card_code);
    addEmail(c.email, c.card_code); addEmail(c.data?.E_Mail, c.card_code);
    for (const p of [c.phone, c.data?.Phone1, c.data?.Phone2, c.data?.Cellular]) { const k = p10(p); if (k && !OWN_PHONES.includes(k)) addSet(M.phone, k, c.card_code); }
    const n = normName(c.name); if (n) { addSet(M.name, n, c.card_code); M.names.push([n, c.card_code]); }
  }
  for (const r of extra) {
    if (r.section === 'addresses' && r.data?.GSTIN) { const g = String(r.data.GSTIN).toUpperCase().trim(); if (g && !M.gst.has(g)) M.gst.set(g, r.card_code); }
    if (r.section === 'addresses') addPlace(r.card_code, r.data?.City, r.data?.ZipCode);
    if (r.section === 'contacts') { addEmail(r.data?.Email, r.card_code); for (const p of [r.data?.Mobile, r.data?.Tel1]) { const k = p10(p); if (k && !OWN_PHONES.includes(k)) addSet(M.phone, k, r.card_code); } }
  }
  return M;
}
const one = set => (set && set.size === 1 ? [...set][0] : null);
const jaccard = (a, b) => { const A = new Set(a.split(' ')), B = new Set(b.split(' ')); let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i); };
// x: {gstin, emails[], phones[], company, domain}
export function matchSap(M, x) {
  if (x.gstin && M.gst.has(x.gstin)) return { status: 'existing', code: M.gst.get(x.gstin), basis: 'GSTIN' };
  for (const e of x.emails || []) if (M.email.has(e)) return { status: 'existing', code: M.email.get(e), basis: 'email address' };
  for (const p of x.phones || []) { const c = one(M.phone.get(p)); if (c) return { status: 'existing', code: c, basis: 'phone number' }; }
  if (x.domain) { const s = M.domain.get(x.domain); if (s && s.size === 1) return { status: 'existing', code: [...s][0], basis: 'email domain' }; if (s) return { status: 'possible', suggest: [...s][0], basis: 'same email domain as ' + s.size + ' SAP customers' }; }
  const cityWords = new Set(normName(x.city).split(' ').filter(Boolean));
  const n = normName(x.company).split(' ').filter(w => !cityWords.has(w)).join(' ');
  const pin = (String(x.pincode || '').match(/[1-9][0-9]{5}/) || [''])[0], city = normName(x.city);
  const samePlace = code => { const p = M.place.get(code); return !!p && ((pin && p.pins.has(pin)) || (city && p.cities.has(city))); };
  if (n) {
    const exact = M.name.get(n);
    if (exact && exact.size === 1) { const c = [...exact][0]; return { status: 'existing', code: c, basis: samePlace(c) ? 'company name + address' : 'company name' }; }
    if (exact && exact.size > 1) { const here = [...exact].filter(samePlace); if (here.length === 1) return { status: 'existing', code: here[0], basis: 'company name + address' };
      return { status: 'possible', suggest: [...exact][0], basis: `same name as ${exact.size} SAP customers — check the address` }; }
    let best = null; for (const [nn, code] of M.names) { const j = jaccard(n, nn) + (samePlace(code) ? 0.15 : 0); if (j >= 0.6 && (!best || j > best.j)) best = { j, code }; }
    if (best) return best.j >= 0.9 && samePlace(best.code) ? { status: 'existing', code: best.code, basis: 'similar name + same address' }
      : { status: 'possible', suggest: best.code, basis: `similar name${samePlace(best.code) ? ' + same city/pincode' : ''} (${Math.round(Math.min(1, best.j) * 100)}%)` };
  }
  for (const p of x.phones || []) { const s = M.phone.get(p); if (s && s.size > 1) return { status: 'possible', suggest: [...s][0], basis: 'phone shared by several SAP customers' }; }
  return { status: 'new' };
}

/* ---------------- data sheet (one row per company) ---------------- */
const FIELDS = ['company', 'contact', 'designation', 'mobile', 'phone', 'email', 'website', 'gstin', 'pan', 'address', 'city', 'state', 'pincode', 'segment'];
function sheetFrom(x, fromEmail, fromName) {
  const emails = [...new Set([fromEmail, ...(x.emails || []).map(e => String(e).toLowerCase().trim())].filter(e => e && e.includes('@') && !isOwn(domainOf(e))))];
  const portal = !!clean(x.via_portal, 40);
  if (portal) emails.splice(emails.indexOf(fromEmail), 1);           // the portal's address is not the buyer's
  const mobiles = (x.mobiles || []).map(p10).filter(p => p && !OWN_PHONES.includes(p));
  const lands = (x.landlines || []).map(v => phoneDigits(v)).filter(p => p.length >= 8 && !OWN_PHONES.includes(p.slice(-10)));
  let gstin = String(x.gstin || '').toUpperCase().replace(/\s/g, ''); if (gstin && gstinProblem(gstin)) gstin = '';
  const dom = emails.map(domainOf).find(d => d && !FREE_MAIL.has(d) && !isPortal(d)) || '';
  return {
    company: clean(x.company, 200), contact: clean(x.contact_name, 120) || (portal ? '' : clean(fromName, 120)), designation: clean(x.designation, 100),
    mobile: mobiles[0] || '', phone: lands[0] || mobiles[1] || '', email: emails[0] || '', emails, website: clean(x.website, 160).toLowerCase(), domain: dom,
    gstin, pan: (String(x.pan || '').toUpperCase().match(/[A-Z]{5}[0-9]{4}[A-Z]/) || [gstin ? gstin.slice(2, 12) : ''])[0],
    address: clean(x.address, 400), city: clean(x.city, 80), state: clean(x.state, 60), pincode: (String(x.pincode || '').match(/[1-9][0-9]{5}/) || [''])[0],
    segment: clean(x.segment, 80), via_portal: clean(x.via_portal, 40),
    // Claude sometimes gives one product as a plain object or text instead of a list — take it either way
    products: prodList(x.products).slice(0, 40).map(p => ({ item: clean(p.item, 80), grade: clean(p.grade, 40), size: clean(p.size, 80), qty: clean(p.qty, 20), unit: clean(p.unit, 12) })).filter(p => p.item),
    phones: [...mobiles, ...lands.map(l => l.slice(-10))]
  };
}
async function upsertParty(sql, M, sh, mail, x) {
  // the same company may already have a sheet: same GSTIN, same company domain, or one of the same email addresses
  let [p] = sh.gstin ? await sql`SELECT * FROM crm_mail_party WHERE gstin = ${sh.gstin} LIMIT 1` : [];
  if (!p && sh.domain) [p] = await sql`SELECT * FROM crm_mail_party WHERE domain = ${sh.domain} ORDER BY id LIMIT 1`;
  if (!p && sh.emails.length) [p] = await sql`SELECT * FROM crm_mail_party WHERE emails && ${sh.emails}::text[] ORDER BY id LIMIT 1`;
  if (!p && sh.mobile) [p] = await sql`SELECT * FROM crm_mail_party WHERE mobile = ${sh.mobile} ORDER BY id LIMIT 1`;
  const at = mail.received_at;
  if (!p) {
    const m = matchSap(M, sh);
    const [{ id }] = await sql`INSERT INTO crm_mail_party (company, contact, designation, mobile, phone, email, emails, website, domain, gstin, pan, address, city, state, pincode, segment,
        products, last_summary, last_category, sap_status, card_code, match_basis, suggest_code, via_portal, mails, first_at, last_at)
      VALUES (${sh.company || null}, ${sh.contact || null}, ${sh.designation || null}, ${sh.mobile || null}, ${sh.phone || null}, ${sh.email || null}, ${sh.emails}, ${sh.website || null},
        ${sh.domain || null}, ${sh.gstin || null}, ${sh.pan || null}, ${sh.address || null}, ${sh.city || null}, ${sh.state || null}, ${sh.pincode || null}, ${sh.segment || null},
        ${JSON.stringify(sh.products)}::jsonb, ${clean(x.summary, 300)}, ${x.category}, ${m.status}, ${m.code || null}, ${m.basis || null}, ${m.suggest || null}, ${sh.via_portal || null}, 1, ${at}, ${at})
      RETURNING id`;
    return { id, card: m.code || null };
  }
  // fill only the blanks, never overwrite what staff edited; newest summary wins
  const v = {}; for (const f of FIELDS) v[f] = p[f] || (p.edited_fields.includes(f) ? p[f] : sh[f]) || null;
  const emails = [...new Set([...(p.emails || []), ...sh.emails])].slice(0, 20);
  const junk = q => /^\s*\[?\s*\{\s*"/.test(String(q?.item || ''));   // an earlier read that saved raw JSON text as one item
  const seen = new Set(asList(p.products).filter(q => !junk(q)).map(q => (q.item + '|' + q.size).toLowerCase()));
  const products = [...asList(sh.products).filter(q => !seen.has((q.item + '|' + q.size).toLowerCase())), ...asList(p.products).filter(q => !junk(q))].slice(0, 40);
  let { sap_status: st, card_code: card, match_basis: basis, suggest_code: sug } = p;
  if (st !== 'ignored' && basis !== 'set by staff') {
    const m = matchSap(M, { gstin: v.gstin, emails, phones: [v.mobile, v.phone, ...sh.phones].map(p10).filter(Boolean), company: v.company, domain: p.domain || sh.domain });
    st = m.status; card = m.code || null; basis = m.basis || null; sug = m.suggest || null;
  }
  const newer = !p.last_at || new Date(at) >= new Date(p.last_at);
  await sql`UPDATE crm_mail_party SET company = ${v.company}, contact = ${v.contact}, designation = ${v.designation}, mobile = ${v.mobile}, phone = ${v.phone}, email = ${v.email},
      emails = ${emails}, website = ${v.website}, domain = COALESCE(domain, ${sh.domain || null}), gstin = ${v.gstin}, pan = ${v.pan}, address = ${v.address}, city = ${v.city}, state = ${v.state},
      pincode = ${v.pincode}, segment = ${v.segment}, products = ${JSON.stringify(products)}::jsonb,
      last_summary = CASE WHEN ${newer} THEN ${clean(x.summary, 300)} ELSE last_summary END, last_category = CASE WHEN ${newer} THEN ${x.category} ELSE last_category END,
      sap_status = ${st}, card_code = ${card}, match_basis = ${basis}, suggest_code = ${sug}, via_portal = COALESCE(via_portal, ${sh.via_portal || null}),
      mails = mails + 1, first_at = LEAST(first_at, ${at}), last_at = GREATEST(last_at, ${at}), updated_at = now() WHERE id = ${p.id}`;
  return { id: p.id, card };
}

/* ---------------- one email ---------------- */
async function handle(sql, M, m, stats, opt = {}) {
  const id = m.internetMessageId || m.id;
  const [seen] = await sql`SELECT status FROM crm_mail WHERE id = ${id}`;
  if (seen && seen.status !== 'error') return;
  const from = (m.from?.emailAddress?.address || m.sender?.emailAddress?.address || '').toLowerCase(), fromName = m.from?.emailAddress?.name || '';
  const bodyText = tidy(m.body?.contentType === 'html' ? htmlToText(m.body?.content) : m.body?.content);
  // delivery log: an "Undeliverable" report for a mail the CRM sent → that mail is marked bounced
  if (/^(undeliverable|delivery (status notification|has failed)|mail delivery (failed|subsystem)|returned mail|failure notice)/i.test(m.subject || '') || /mailer-daemon|postmaster|microsoftexchange/i.test(from)) {
    const addrs = [...new Set((bodyText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).map(a => a.toLowerCase()).filter(a => !/bharatsteels\.in$|mailer-daemon|postmaster|microsoft|outlook\.com$/.test(a)))].slice(0, 5);
    for (const a of addrs) await sql`UPDATE crm_msg_log SET status = 'bounced', ok = false, status_at = now(), detail = ${'Bounced: ' + clean(String(m.subject || ''), 150)}
      WHERE id = (SELECT id FROM crm_msg_log WHERE via = 'email' AND lower(to_addr) LIKE ${'%' + a + '%'} AND at > now() - interval '7 days' AND status <> 'bounced' ORDER BY id DESC LIMIT 1)`.catch(() => null);
  }
  const base = { id, graph: m.id, at: m.receivedDateTime, from, fromName, subject: clean(m.subject, 300), snippet: clean(bodyText, 400), att: !!m.hasAttachments };
  const BOX = opt.mailbox || G().mailbox, boxCol = opt.mailbox || null;
  const save = (status, reason, extra = {}) => sql`INSERT INTO crm_mail (id, graph_id, received_at, from_email, from_name, subject, snippet, has_attachments, attachments, status, reason,
      category, is_customer, extracted, party_id, card_code, tokens, spam_checked, mailbox)
    VALUES (${base.id}, ${base.graph}, ${base.at}, ${from}, ${clean(fromName, 160)}, ${base.subject}, ${base.snippet}, ${base.att}, ${JSON.stringify(extra.atts || [])}::jsonb, ${status}, ${reason || null},
      ${extra.category || null}, ${!!extra.customer}, ${extra.x ? JSON.stringify(extra.x) : null}::jsonb, ${extra.party || null}, ${extra.card || null}, ${extra.tokens || 0}, now(), ${boxCol})
    ON CONFLICT (id) DO UPDATE SET spam_checked = now(), mailbox = EXCLUDED.mailbox, graph_id = EXCLUDED.graph_id, status = EXCLUDED.status, reason = EXCLUDED.reason, category = EXCLUDED.category, is_customer = EXCLUDED.is_customer, extracted = EXCLUDED.extracted,
      party_id = EXCLUDED.party_id, card_code = EXCLUDED.card_code, tokens = crm_mail.tokens + EXCLUDED.tokens, attachments = EXCLUDED.attachments, snippet = EXCLUDED.snippet
    WHERE crm_mail.status = 'error'`;
  // a mail from a broker account (e.g. vb@bharatsteels.in) is his customer's requirement: read it even though it is our own domain; owner Aarthi
  // in a broker's own mailbox: his own sent mails are skipped (they reach info@ when meant for us); the rest is read normally and a
  // customer enquiry found there becomes HIS enquiry (owner Aarthi, tagged "via VB")
  const inBox = opt.owner || null;
  const [bkFrom] = inBox ? [] : await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name, emp_code AS code FROM crm_users WHERE role = 'broker' AND active AND lower(email) = ${from}`;
  if (inBox && from === String(inBox.email || '').toLowerCase()) { stats.skipped++; return save('skipped', 'sent by the broker himself'); }
  const bk = bkFrom || inBox;
  const skip = opt.force ? null : bkFrom ? (AUTO_SUBJ.test(m.subject || '') ? 'auto-reply / delivery report' : null) : prefilter(m);   // a mail an admin asked to read again is never filtered out
  if (skip) { stats.skipped++; return save('skipped', skip, /^spam/.test(skip) ? { category: 'spam' } : {}); }
  if (!opt.force) {   // a sender the team marked as spam (the address, or the whole domain)
    const [blk] = await sql`SELECT addr FROM crm_mail_spam WHERE addr = ${from} OR addr = ${'@' + from.split('@')[1]} LIMIT 1`;
    if (blk) { stats.skipped++; return save('skipped', 'spam: sender marked as spam', { category: 'spam' }); }
  }

  // attachment names first (cheap) so Claude knows what is attached
  let atts = [];
  if (m.hasAttachments || /<img[^>]+src=["']?cid:/i.test(m.body?.content || '')) {
    try {
      const a = await graph(`/users/${encodeURIComponent(BOX)}/messages/${encodeURIComponent(m.id)}/attachments?$select=id,name,contentType,size,isInline`);
      atts = (a.value || []).filter(x => x['@odata.type'] === '#microsoft.graph.fileAttachment' && (!x.isInline || ((x.size || 0) >= INLINE_MIN && /^image\//i.test(x.contentType || ''))))
        .map(x => ({ id: x.id, name: x.name, type: (x.contentType || '').toLowerCase(), size: x.size, inline: !!x.isInline }));   // photos pasted in the body count too
    } catch { /* names are optional */ }
  }
  const head = (inBox ? `NOTE: this mail arrived in the own mailbox of our associate VB (${inBox.name || 'VB'}, ${inBox.email}), not at info@. A buyer writing to him is his customer — take the buyer's details. Decide the category normally (it may also be spam, a supplier, or not for us).\n` : '')
    + (bkFrom ? `NOTE: this mail is from our associate VB (${bk.name || 'VB'}) (${from}), passing on his customer's requirement. The customer is the buyer named in the mail or its attachments — take the customer's details, never VB's. Treat it as a customer enquiry.\n` : '')
    + `From: ${fromName} <${from}>\nTo: ${(m.toRecipients || []).map(r => r.emailAddress?.address).join(', ')}\nDate: ${m.receivedDateTime}\nSubject: ${m.subject || ''}\n`
    + (atts.length ? `Attachments: ${atts.map(a => a.name).join(', ')}\n` : '') + '\n';
  let { x, tokens } = await claude([{ type: 'text', text: head + bodyText.slice(0, 14000) }]);

  // second look with the PDFs / images when the mail is from a customer and the files are likely useful
  const readable = atts.map(a => ({ ...a, type: ATT_TYPES[a.type] ? a.type : extType(a.name) })).filter(a => ATT_TYPES[a.type] && a.size <= 4.5e6).slice(0, 4);
  if (x.is_customer && readable.length && x.attachments_worth_reading !== false) {
    const blocks = [];
    for (const a of readable) {
      try { const f = await graph(`/users/${encodeURIComponent(BOX)}/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(a.id)}`);
        if (f.contentBytes) blocks.push({ type: ATT_TYPES[a.type], source: { type: 'base64', media_type: a.type === 'image/jpg' ? 'image/jpeg' : a.type, data: f.contentBytes } }); a.read = true;
      } catch { /* skip that file */ }
    }
    if (blocks.length) {
      try {
        const r2 = await claude([...blocks, { type: 'text', text: head + bodyText.slice(0, 8000) + '\n\n---\nThe attached files are included above. Read them too (GST certificate, PO, enquiry list, visiting card, letterhead) and give the complete details.' }]);
        x = { ...x, ...Object.fromEntries(Object.entries(r2.x).filter(([, v]) => v !== '' && v != null && !(Array.isArray(v) && !v.length))) }; tokens += r2.tokens;
      } catch (e) { if (e.transient) throw e; }
    }
  }
  if (opt.enquiry || bkFrom) { x.is_customer = true; x.category = 'customer_enquiry'; }   // admin: "this is an enquiry" / a mail from the broker
  const category = CATEGORIES.includes(x.category) ? x.category : 'other';
  x.category = category;
  const attList = atts.map(a => ({ name: a.name, size: a.size, read: !!readable.find(r => r.id === a.id && r.read) }));
  stats.read++; stats.tokens += tokens;
  if (!x.is_customer) return save('done', null, { category, x: { summary: x.summary, category, confidence: x.confidence }, tokens, atts: attList });
  const sh = sheetFrom(x, from, fromName);
  const { id: party, card } = await upsertParty(sql, M, sh, { received_at: base.at }, x);
  stats.customers++;
  // an enquiry mail goes straight onto the Enquiries screen (added to the customer's open enquiry if there is one)
  // Order / PO mails too (Dec 2026): staff have no Mail tab, so a PO or price-before-PO mail must also reach the Enquiries screen
  // (added to the customer's open enquiry / quote when there is one, else a new enquiry for Varsha, as every info@ mail)
  if (category === 'customer_enquiry' || category === 'customer_order') {
    try {
      const e = await autoEnquiry(sql, await loadConfig(), { party_id: party, kind: 'mail', subject: base.subject, ...mailSource(sh.via_portal, base.subject), ...(bk ? { broker: bk.k, owner: await brokerOwner(sql), source_detail: `Via ${String(bk.code || 'VB').toUpperCase().replace(/^BSC-/, '')} (${bk.name || 'VB'})` } : {}),
        company: sh.company, contact: sh.contact, designation: sh.designation, phone: sh.mobile || sh.phone, email: sh.email, gstin: sh.gstin, address: sh.address, city: sh.city,
        state: sh.state, pincode: sh.pincode, card_code: card, items: toItems(sh.products), remarks: [x.summary, x.action_needed && 'Next: ' + x.action_needed].filter(Boolean).join('\n'),
        at: base.at, by: 'MAIL', order: category === 'customer_order' && (sh.products || []).length > 0, notify: Date.now() - new Date(base.at).getTime() < 2 * 864e5 });
      if (e?.created) stats.enquiries = (stats.enquiries || 0) + 1;
    } catch (err) { stats.enqErrors = (stats.enqErrors || 0) + 1; }
  }
  return save('done', null, { category, customer: true, x: { ...x, documents_seen: x.documents_seen || [] }, party, card, tokens, atts: attList });
}

/* ---------------- read one mail again (admin, from the Mail log) ---------------- */
// opt.enquiry: treat it as a customer enquiry whatever Claude decides (it then goes to Enquiries and the Enquiries screen)
export async function rereadMail(id, opt = {}) {
  const sql = getSql(), r = mailReady();
  if (!r.graph || !r.ai) throw new Error('Mailbox / Claude not connected');
  const [row] = await sql`SELECT id, graph_id, mailbox FROM crm_mail WHERE id = ${String(id)}`;
  if (!row) throw new Error('Mail not found');
  const owner = row.mailbox ? (await brokerBoxes(sql)).find(b => b.email === row.mailbox) || null : null;
  const m = await graph(`/users/${encodeURIComponent(boxOf(row))}/messages/${encodeURIComponent(await freshGraphId(sql, row))}?$select=${SELECT}`, { Prefer: 'outlook.body-content-type="text"' });
  await sql`UPDATE crm_mail SET status = 'error', tries = 0 WHERE id = ${row.id}`;   // lets handle() overwrite the earlier result
  const stats = { listed: 1, skipped: 0, read: 0, customers: 0, errors: 0, tokens: 0 };
  await handle(sql, await loadMatcher(sql), m, stats, { force: true, enquiry: !!opt.enquiry, mailbox: row.mailbox || null, owner });
  const [d] = await sql`SELECT status, reason, category, is_customer, extracted->>'summary' AS summary, party_id, extracted->'products' AS products FROM crm_mail WHERE id = ${row.id}`;
  // its enquiry, still untouched, got raw JSON text as its only item from the earlier read: give it the items read now
  let fixed = null;
  if (d?.party_id) {
    const [e] = await sql`SELECT e.id, e.ref, e.items FROM crm_enquiries e JOIN crm_mail_party p ON p.enquiry_id = e.id WHERE p.id = ${d.party_id} AND e.status = 'received'`;
    const bad = i => /^\s*\[?\s*\{\s*"/.test(String(i.product || ''));
    const kept = (e?.items || []).filter(i => !bad(i));
    const items = e && (kept.length ? kept : toItems(prodList(d.products)));
    if (e && items.length && (e.items || []).some(bad)) {
      const mt = items.reduce((t, i) => t + (/^mt$/i.test(i.unit || '') ? Number(i.qty) || 0 : 0), 0);
      await sql`UPDATE crm_enquiries SET items = ${JSON.stringify(items)}::jsonb, total_qty = ${mt || null}, updated_at = now() WHERE id = ${e.id}`; fixed = e.ref;
    }
  }
  const { party_id, products, ...out } = d || {};
  return { ok: true, ...out, enquiries: stats.enquiries || 0, fixed };
}

/* ---------------- run ---------------- */
/* ---------------- spam ---------------- */
// one mail -> Spam; the auto-made enquiry / lead from it (untouched) is closed. Returns what was closed.
export async function markSpam(sql, m, { by = 'auto', reason = 'spam' } = {}) {
  await sql`UPDATE crm_mail SET category = 'spam', is_customer = false, reason = ${clean(reason, 300)}, spam_checked = now() WHERE id = ${m.id}`;
  const undone = [];
  if (!m.party_id) return undone;
  const [p] = await sql`SELECT id, enquiry_id, lead_id FROM crm_mail_party WHERE id = ${m.party_id}`;
  const [o] = await sql`SELECT COUNT(*)::int AS n FROM crm_mail WHERE party_id = ${m.party_id} AND id <> ${m.id} AND is_customer AND category <> 'spam'`;
  if (!p || o.n) return undone;
  await sql`UPDATE crm_mail_party SET sap_status = 'ignored' WHERE id = ${p.id}`;
  if (p.enquiry_id) {
    const [e] = await sql`UPDATE crm_enquiries SET status = 'rejected', lost_reason = 'Spam mail', updated_at = now(),
        stage_log = stage_log || ${JSON.stringify([{ status: 'rejected', at: new Date().toISOString(), by }])}::jsonb
      WHERE id = ${p.enquiry_id} AND status = 'received' AND created_by = 'auto' AND NOT EXISTS (SELECT 1 FROM crm_quotes q WHERE q.enquiry_id = crm_enquiries.id) RETURNING ref`;
    if (e) undone.push(e.ref + ' closed');
  }
  if (p.lead_id) {
    const [l] = await sql`UPDATE crm_leads SET stage = 'lost', lost_reason = 'Spam', updated_at = now() WHERE id = ${p.lead_id} AND stage = 'new' AND created_by = 'auto'
      AND NOT EXISTS (SELECT 1 FROM crm_enquiries e WHERE e.lead_id = crm_leads.id AND e.status <> 'rejected') RETURNING id`;
    if (l) undone.push('lead closed');
  }
  return undone;
}
// Mails read before the spam rules existed: Claude looks again at sender + subject + first lines, 25 at a time.
const SWEEP_TOOL = { name: 'spam_verdicts', description: 'Say for each mail whether it is spam', input_schema: { type: 'object', properties: {
  verdicts: { type: 'array', items: { type: 'object', properties: { i: { type: 'number' }, spam: { type: 'boolean' }, why: { type: 'string', description: 'a few words' } }, required: ['i', 'spam'] } } }, required: ['verdicts'] } };
export async function spamSweep(sql, { batches = 2 } = {}) {
  if (!AI_KEY()) return { ok: false, error: 'Claude not connected' };
  let checked = 0, found = 0; const closed = [];
  for (let n = 0; n < batches; n++) {
    const rows = await sql`SELECT id, from_email, from_name, subject, snippet, party_id, category FROM crm_mail
      WHERE spam_checked IS NULL AND status = 'done' AND category IN ('customer_enquiry', 'customer_other', 'other', 'vendor_or_supplier') AND received_at > now() - interval '365 days'
      ORDER BY received_at DESC LIMIT 25`;
    if (!rows.length) break;
    const list = rows.map((r, i) => `#${i}\nFrom: ${r.from_name || ''} <${r.from_email}>\nSubject: ${r.subject || ''}\n${String(r.snippet || '').slice(0, 400)}`).join('\n\n');
    const { r, d } = await claudeMessages(AI_KEY(), { model: AI_MODEL(), max_tokens: 2000, tools: [SWEEP_TOOL], tool_choice: { type: 'tool', name: 'spam_verdicts' },
      system: 'You sort mails that reached info@bharatsteels.in, the shared mailbox of Bharat Steel (Chennai), a steel stockist. Spam = unsolicited sales pitches TO us (SEO / website / app / software / digital marketing, loans, data lists, award or event invitations, "we are manufacturers / suppliers of …" offering their own products), scams and phishing (verify account, fake invoice or payment link, prize), and mass mailers. NOT spam = anyone asking us for a price, quotation or material, customers\' orders, payments, complaints or documents, and genuine vendors we deal with. When unsure, it is NOT spam.',
      messages: [{ role: 'user', content: `Give a verdict for every mail:\n\n${list}` }] }, 90000);
    if (!r.ok) return { ok: false, error: `Claude ${r.status}`, checked, found, closed };
    const v = (d.content || []).find(c => c.type === 'tool_use')?.input?.verdicts || [];
    for (const [i, row] of rows.entries()) {
      const x = v.find(y => Number(y.i) === i);
      if (x && x.spam) { found++; closed.push(...await markSpam(sql, row, { reason: 'spam (found by Claude): ' + clean(x.why || '', 120) })); }
      else await sql`UPDATE crm_mail SET spam_checked = now() WHERE id = ${row.id}`;
    }
    checked += rows.length;
  }
  const [{ left }] = await sql`SELECT COUNT(*)::int AS left FROM crm_mail WHERE spam_checked IS NULL AND status = 'done' AND category IN ('customer_enquiry', 'customer_other', 'other', 'vendor_or_supplier') AND received_at > now() - interval '365 days'`;
  return { ok: true, checked, found, closed, left };
}
const asList = v => Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : typeof v === 'string' && v.trim() ? [{ item: v }] : [];
// products as Claude gave them: normally a list; sometimes one object, or the list as JSON text (even cut off on a long RFQ) — keep every whole item
function prodList(v) {
  if (Array.isArray(v)) return v.filter(p => p && typeof p === 'object');
  if (v && typeof v === 'object') return [v];
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t) return [];
  try { const j = JSON.parse(t); return prodList(j); } catch { /* cut-off JSON: take the complete {...} items */ }
  const out = [];
  for (const m of t.matchAll(/\{[^{}]*\}/g)) { try { const o = JSON.parse(m[0]); if (o && o.item) out.push(o); } catch { /* skip a broken item */ } }
  return out.length ? out : [{ item: t.slice(0, 80) }];
}
export async function runMailSync({ budgetMs = 240000, who = 'cron' } = {}) {
  const t0 = Date.now(), sql = getSql(), r = mailReady();
  if (!r.graph) return { ok: false, error: 'Mailbox not connected — add MS_TENANT_ID, MS_CLIENT_ID and MS_CLIENT_SECRET in Vercel' };
  if (!r.ai) return { ok: false, error: 'Claude not connected — add ANTHROPIC_API_KEY in Vercel' };
  // one run at a time
  const [lock] = await sql`INSERT INTO crm_mail_state (key, value, at) VALUES ('lock', ${who}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now() WHERE crm_mail_state.at < now() - interval '6 minutes' RETURNING key`;
  if (!lock) return { ok: false, busy: true, error: 'Another mail check is already running' };
  const stats = { listed: 0, skipped: 0, read: 0, customers: 0, errors: 0, tokens: 0, more: false, boxes: {} };
  try {
    const M = await loadMatcher(sql);
    const brokers = await brokerBoxes(sql);
    // one-off (14 Dec 2026, asked by admin): Loganathan G (KRR) asked for a door-delivery price and LC terms before his PO —
    // it was read as Order / PO; make it an enquiry (owner Varsha, as every info@ mail). Stops by itself once it is an enquiry.
    for (const f of await sql`SELECT id FROM crm_mail WHERE lower(from_email) = 'loganathan.g@krr.co.in' AND category = 'customer_order'
        AND received_at >= '2026-12-14' AND received_at < '2026-12-15' LIMIT 3`) {
      try { await rereadMail(f.id, { enquiry: true }); } catch (err) { console.error('one-off enquiry fix', err.message); }
    }
    // retry mails that failed earlier (up to 3 tries each), each from its own mailbox
    for (const e of await sql`SELECT id, graph_id, mailbox FROM crm_mail WHERE status = 'error' AND tries < 3 AND graph_id IS NOT NULL ORDER BY received_at LIMIT 8`) {
      const owner = e.mailbox ? brokers.find(b => b.email === e.mailbox) || null : null;
      if (e.mailbox && !owner) continue;
      try { await handle(sql, M, await graph(`/users/${encodeURIComponent(boxOf(e))}/messages/${encodeURIComponent(await freshGraphId(sql, e))}?$select=${SELECT}`, { Prefer: 'outlook.body-content-type="text"' }), stats, owner ? { mailbox: e.mailbox, owner } : {}); stats.retried = (stats.retried || 0) + 1; }
      catch (err) { await sql`UPDATE crm_mail SET tries = tries + 1, reason = ${clean(err.message, 300)} WHERE id = ${e.id}`; if (err.transient) throw err; }
    }
    await readBox(sql, M, G().mailbox, null, stats, t0, budgetMs);
    // brokers' mailboxes: a failure there (e.g. the Azure app may not read that mailbox) is reported but never stops info@
    for (const b of brokers) {
      if (Date.now() - t0 > budgetMs - 20000) { stats.more = true; break; }
      const before = { listed: stats.listed, enquiries: stats.enquiries || 0 };
      try { await readBox(sql, M, b.email, b, stats, t0, budgetMs); stats.boxes[b.email] = { ok: true, listed: stats.listed - before.listed, enquiries: (stats.enquiries || 0) - before.enquiries }; }
      catch (e) { stats.boxes[b.email] = { ok: false, error: /\(403\)|Access is denied|ErrorAccessDenied/i.test(e.message) ? `${e.message} — allow the Azure app "Enquiry Capture" to read ${b.email}` : e.message }; stats.lastError = `${b.email}: ${stats.boxes[b.email].error}`; }
    }
    if (Date.now() - t0 < budgetMs - 60000) { try { const sw = await spamSweep(sql, { batches: 1 }); stats.spamFound = sw.found || 0; } catch { /* next run */ } }
    if (Date.now() - t0 >= budgetMs) stats.more = true;
    await saveRun(sql, { ok: true, ...stats, ms: Date.now() - t0, who });
    return { ok: true, ...stats };
  } catch (e) {
    await saveRun(sql, { ok: false, error: e.message, ...stats, ms: Date.now() - t0, who });
    return { ok: false, error: e.message, ...stats };
  } finally {
    await sql`DELETE FROM crm_mail_state WHERE key = 'lock'`;
  }
}
// read one mailbox from its own cursor (owner = the broker whose mailbox it is, else the main info@ mailbox)
async function readBox(sql, M, box, owner, stats, t0, budgetMs) {
  const ckey = owner ? 'cursor:' + box : 'cursor';
  const [c] = await sql`SELECT value FROM crm_mail_state WHERE key = ${ckey}`;
  let cursor = c?.value || new Date(Date.now() - (owner ? 30 : BACKFILL_DAYS()) * 864e5).toISOString();   // a broker mailbox starts with its last 30 days
  const mb = encodeURIComponent(box);
  try {
      outer: while (Date.now() - t0 < budgetMs) {
        const q = `$filter=${encodeURIComponent(`receivedDateTime ge ${cursor.replace(/\.\d+Z$/, 'Z')}`)}&$orderby=receivedDateTime%20asc&$top=40&$select=${SELECT}`;
        const page = (await graph(`/users/${mb}/messages?${q}`, { Prefer: 'outlook.body-content-type="text"' })).value || [];
        if (!page.length) break;
        stats.listed += page.length;
        const ids = page.map(m => m.internetMessageId || m.id);
        const done = new Set((await sql`SELECT id FROM crm_mail WHERE id = ANY(${ids}::text[]) AND status <> 'error'`).map(x => x.id));
        const todo = page.filter(m => !done.has(m.internetMessageId || m.id));
        if (!todo.length) {   // whole page already handled — step past it
          const last = page[page.length - 1].receivedDateTime;
          cursor = last === cursor ? new Date(Date.parse(last) + 1000).toISOString() : last;
          if (page.length < 40) break; else continue;
        }
        for (let i = 0; i < todo.length; i += 4) {
          if (Date.now() - t0 > budgetMs) { stats.more = true; break outer; }
          const chunk = todo.slice(i, i + 4);
          const res = await Promise.allSettled(chunk.map(m => handle(sql, M, m, stats, owner ? { mailbox: box, owner } : {})));
          let stopAt = null; const errs = [];
          res.forEach((x, k) => {
            if (x.status === 'fulfilled') return;
            const e = x.reason;
            if (e?.transient || /Mailbox read failed|sign-in/.test(e?.message || '')) { if (!stopAt || chunk[k].receivedDateTime < stopAt) stopAt = chunk[k].receivedDateTime; stats.lastError = e.message; }
            else { stats.errors++; stats.lastError = e?.message; errs.push(sql`INSERT INTO crm_mail (id, graph_id, received_at, from_email, subject, status, reason, mailbox) VALUES (${chunk[k].internetMessageId || chunk[k].id}, ${chunk[k].id},
                ${chunk[k].receivedDateTime}, ${(chunk[k].from?.emailAddress?.address || '').toLowerCase()}, ${clean(chunk[k].subject, 300)}, 'error', ${clean(e?.message, 300)}, ${owner ? box : null}) ON CONFLICT (id) DO UPDATE SET tries = crm_mail.tries + 1, reason = EXCLUDED.reason WHERE crm_mail.status = 'error'`.catch(() => {})); }
          });
          await Promise.all(errs);
          if (stopAt) { cursor = stopAt; stats.more = true; throw Object.assign(new Error(stats.lastError), { keepCursor: cursor }); }
          cursor = chunk[chunk.length - 1].receivedDateTime;
          await sql`INSERT INTO crm_mail_state (key, value, at) VALUES (${ckey}, ${cursor}, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now()`;
        }
        if (page.length < 40) break;          // reached the newest mail
      }
  } catch (e) {
    if (e.keepCursor) cursor = e.keepCursor;
    throw e;
  } finally {
    await sql`INSERT INTO crm_mail_state (key, value, at) VALUES (${ckey}, ${cursor}, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now()`;
  }
}
// brokers' own mailboxes (active broker accounts with a company mail address, e.g. vb@bharatsteels.in)
export async function brokerBoxes(sql) {
  const rows = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, lower(email) AS email, name, emp_code AS code FROM crm_users
    WHERE role = 'broker' AND active AND email ~* '@bharatsteels[.]in$'`;
  return rows.filter(r => r.email && r.email !== String(G().mailbox).toLowerCase());
}

async function saveRun(sql, run) {
  await sql`INSERT INTO crm_mail_state (key, value, at) VALUES ('last_run', ${JSON.stringify({ ...run, at: new Date().toISOString() })}, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = now()`;
}
export async function mailStatus(sql) {
  const rows = await sql`SELECT key, value, at FROM crm_mail_state WHERE key IN ('cursor', 'last_run', 'lock')`;
  const k = Object.fromEntries(rows.map(r => [r.key, r]));
  let last = null; try { last = k.last_run ? JSON.parse(k.last_run.value) : null; } catch { /* */ }
  const extra = (await brokerBoxes(sql).catch(() => [])).map(b => ({ email: b.email, name: b.name, last: last?.boxes?.[b.email] || null }));
  return { ...mailReady(), app: G().client || null, cursor: k.cursor?.value || null, last, running: !!k.lock, extra };   // app: the Azure app (client) ID — not a secret
}

/* ---------------- SAP check for leads / enquiries (cached matcher) ---------------- */
let _m = null;
export async function sapCheck(sql, x) {
  if (!_m || Date.now() - _m.at > 300000) _m = { at: Date.now(), M: await loadMatcher(sql) };
  const emails = String(x.email || '').toLowerCase().split(/[;,\s]+/).filter(e => e.includes('@'));
  const dom = emails.map(e => e.split('@')[1]).find(d => d && !FREE_MAIL.has(d)) || '';
  const g = String(x.gstin || '').toUpperCase().replace(/\s/g, '');
  const phones = [x.phone, x.mobile].map(p => { const d = phoneDigits(p); return d.length >= 10 ? d.slice(-10) : ''; }).filter(Boolean);
  const m = matchSap(_m.M, { gstin: g, emails, phones, company: x.company, domain: dom, city: x.city, pincode: x.pincode });
  const code = m.code || m.suggest;
  return { ...m, name: code ? _m.M.byCode.get(code) || null : null };
}

/* ---------------- Order received -> BP created ----------------
   After each SAP sync (and every 15 minutes), enquiries marked "Order received" are checked against SAP again.
   As soon as the customer is found (GSTIN, email, phone, exact name or name + address) the enquiry moves to "BP created". */
export async function bpCheck(sql) {
  const open = await sql`SELECT id, ref, company, gstin, phone, email, city, pincode, owner_email FROM crm_enquiries WHERE status = 'order_received'`;
  if (!open.length) return { checked: 0, created: 0 };
  _m = null;   // always use the freshest SAP data here
  let created = 0;
  for (const e of open) {
    const r = await sapCheck(sql, e);
    if (r.status !== 'existing') {
      await sql`UPDATE crm_enquiries SET sap_status = ${r.status}, match_basis = ${r.basis || null}, suggest_code = ${r.suggest || null} WHERE id = ${e.id}`;
      continue;
    }
    await sql`UPDATE crm_enquiries SET status = 'bp_created', card_code = ${r.code}, sap_status = 'existing', match_basis = ${r.basis}, suggest_code = ${r.code},
        bp_at = now(), updated_at = now(), stage_log = stage_log || ${JSON.stringify([{ status: 'bp_created', at: new Date().toISOString(), by: 'SAP', code: r.code }])}::jsonb
      WHERE id = ${e.id} AND status = 'order_received'`;
    await sql`INSERT INTO crm_activities (enquiry_id, card_code, type, subject, notes, done, owner_email, created_by)
      VALUES (${e.id}, ${r.code}, 'note', ${'BP created in SAP: ' + r.code}, ${'Matched by ' + r.basis + ' — ' + (r.name || '')}, true, ${e.owner_email}, 'SAP')`;
    created++;
  }
  return { checked: open.length, created };
}
