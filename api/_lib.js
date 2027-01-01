// Shared helpers (files starting with "_" are not exposed as routes on Vercel)
import { neon } from '@neondatabase/serverless';
import crypto from 'node:crypto';

let _sql = null;
export function getSql() {
  if (_sql) return _sql;
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Add your Neon connection string in Vercel → Settings → Environment Variables.');
  _sql = neon(url);
  return _sql;
}
export function setSql(fn) { _sql = fn; _ready = null; } // local tests only

/* ============================== form definitions ============================== */
// Ledger (KYC) form — same questions and options as "BHARAT STEEL GROUP - LEDGER DATA" (Google Form).
export const BUYER_TYPES = ['OEM', 'Government Contractor Project', 'Fabricator', 'Capex / Expansion Work', 'Individual House Buyer', 'Maintenance Activity', 'Re-seller'];
export const SEGMENTS = ['Agriculture', 'Auto Ancillary/Body', 'Auto OEM', 'Boilers & Pressure Valves', 'Cold - Forming', 'Containers', 'Defence',
  'Earth Moving Equipments', 'Electrical Equipment', 'Electrode manufacturer', 'Forging', 'Furniture', 'General fabrication', 'Heavy Machinery',
  'Housing Construction', 'Infrastructure', 'LPG Cylinder', 'Machine Tools', 'MSME Plant Based', 'Packaging', 'Power', 'Pre-eng Building Str',
  'Railways', 'Re Sale', 'Re-rolling', 'Ship building', 'Distributor', 'Project Sales', 'Tube-making'];
export const USAGE = ['Once', 'Monthly Requirement'];
export const REG_TYPES = ['PVT LTD', 'GOVT PSU', 'LLP', 'Proprietorship'];
export const KYC_DOCS = { gst_billing: 'GST Certificate (Billing Address)', cheque: 'Cancelled Cheque Copy', gst_shipping: 'GST Certificate (Shipping Address)' };
export const KYC_STATUSES = ['invited', 'submitted', 'review', 'approved', 'created', 'rejected'];

// Feedback form — same questions as "Customer Feedback Form – Bharat Steel (Chennai) Pvt Ltd" (Microsoft Form).
const SAT = ['Very satisfied', 'Somewhat satisfied', 'Neither satisfied nor dissatisfied', 'Somewhat dissatisfied', 'Very dissatisfied'];
const RATE5 = ['Excellent', 'Good', 'Fair', 'Poor', 'Very poor'];
export const FEEDBACK_QS = [
  { key: 'q_delivery', n: 2, short: 'Delivery', text: 'How satisfied are you with our delivery commitment (timeliness and reliability)?', options: SAT, required: true },
  { key: 'q_quality', n: 3, short: 'Material quality', text: 'How would you rate the quality of the supplied material?', options: ['Excellent', 'Very good', 'Good', 'Fair', 'Poor'], required: true },
  { key: 'q_response', n: 4, short: 'Query response', text: 'How satisfied are you with our response to your queries, issues, or complaints?', options: SAT, required: true },
  { key: 'q_comm', n: 5, short: 'Communication', text: 'How clear and timely is our communication with you?', options: RATE5, required: true },
  { key: 'q_relation', n: 6, short: 'Relationship', text: 'How would you rate your overall working relationship with us?', options: RATE5, required: true },
  { key: 'q_docs', n: 7, short: 'Documentation', text: 'How satisfied are you with the documentation provided (Invoice, DC, Test Certificates, etc.)?', options: SAT, required: true },
  { key: 'q_pricing', n: 8, short: 'Pricing & terms', text: 'How satisfied are you with our pricing and commercial terms?', options: SAT, required: true }
];
// First option = 5 points … last option = 1 point.
export const scoreOf = (q, label) => { const i = q.options.indexOf(label); return i < 0 ? null : 5 - i; };

/* ============================== settings ============================== */
export const DEFAULT_CFG = {
  discountPerTon: 100,           // promised on the feedback form: Rs.100 per ton on the next purchase
  lowScore: 2,                   // any answer at or below this score opens a follow-up
  kycOpen: true,                 // public /kyc form accepts responses
  feedbackOpen: true,            // public /feedback form accepts responses
  dormantDays: 90,               // no invoice for this many days = dormant
  leadSources: ['Website', 'WhatsApp', 'WhatsApp ad', 'Phone call', 'Referral', 'Existing customer', 'IndiaMART', 'Email', 'Exhibition', 'Field visit', 'Vijayalakshmi', 'Other'],
  products: ['HR Coil', 'HR Sheet / Plate', 'CR Coil / Sheet', 'Structural (Beam/Channel/Angle)', 'Chequered Plate', 'Slitting / CTL job work', 'Ready-to-use (base plates, flanges, webs, flats)', 'Other'],
  lostReasons: ['Price', 'Delivery time', 'Grade / size not available', 'Credit terms', 'Went to competitor', 'Requirement dropped', 'Other'],
  // WhatsApp lead capture (WATI webhook) — edited in Admin → WATI
  // One WhatsApp number serves BSC, Metfraa and Crayon: each chat is sorted (WATI operator > ad > keywords > Claude > by hand)
  // and only BSC chats become leads, routed by BSC category.
  wati: { capture: true, skipCustomers: true, skipStaff: true, ignoreWords: ['resume', 'vacancy', 'career', 'internship'],
          notifyOwner: false, followUp: true, autoAssign: true, useAi: true,
          categories: [
            { key: 'plates', label: 'HR Plate & Structurals', owners: [], words: ['hr plate', 'plate', 'plates', 'ms plate', 'chequered', 'base plate', 'beam', 'beams', 'ismb', 'ismc', 'isa', 'npb', 'wpb', 'channel', 'angle', 'joist', 'structural', 'structurals', 'flat', 'flats', 'flange', 'web', 'e250', 'e350', 'e450', 'e550', 'is2062', 'is 2062', 'cut to length', 'ctl', 'slitting', 'shearing', 'profile cutting', 'job work', 'hr sheet'] },
            { key: 'trading', label: 'Trading', owners: [], words: ['ppgi', 'ppgl', 'pre painted', 'pre-painted', 'hr coil', 'cr coil', 'crca', 'coil', 'coils', 'cr sheet', 'gp sheet', 'gp coil', 'gi coil', 'gi sheet', 'galvanised', 'galvanized', 'hrpo', 'pipe', 'pipes', 'tube', 'tubes', 'sail', 'rinl', 'jsw', 'tata steel'] },
            { key: 'tmt', label: 'TMT', owners: [], words: ['tmt', 'rebar', 'rebars', 'fe500', 'fe 500', 'fe500d', 'fe550', 'fe 550', 'fe550d', 'saria', 'sariya', 'rod', 'rods', 'binding wire', 'tor steel'] }
          ],
          generalOwners: [],      // BSC chats whose category is not clear
          others: {
            metfraa: { label: 'Metfraa', words: ['peb', 'pre engineered', 'pre-engineered', 'preengineered', 'steel building', 'warehouse', 'factory shed', 'industrial shed', 'shed', 'godown', 'mezzanine', 'factory building', 'building construction', 'turnkey', 'metfraa'] },
            crayon: { label: 'Crayon', words: ['roofing', 'roof', 'roof sheet', 'colour coated', 'color coated', 'profile sheet', 'polycarbonate', 'screw', 'screws', 'self drilling', 'sds', 'electrode', 'electrodes', 'welding rod', 'grinding wheel', 'cutting wheel', 'turbo ventilator', 'ventilator', 'purlin', 'purlins', 'agrico', 'colouron', 'pragati', 'deck sheet', 'crayon'] }
          },
          // pre-filled WhatsApp texts (website button, Google Ads message asset): first message containing the phrase
          // gets that lead source and is treated as a Bharat Steel chat straight away
          tags: [{ phrase: '(website - google ads)', source: 'Google Ads – website WhatsApp' }, { phrase: '(website)', source: 'Website – WhatsApp' }, { phrase: '(google ads)', source: 'Google Ads – WhatsApp' },
                 { phrase: 'welcome to bharat steel', source: 'Website – WhatsApp' }],   // the site's existing WhatsApp button text
          operators: {},          // WATI operator email/name -> 'bsc' | 'bsc:plates' | 'metfraa' | 'crayon' | 'not_lead'
          ads: {} },              // ad id / ad link -> same values
  watiTemplates: {},
  // Quotations — Admin → Quotation settings
  quote: {
    homeState: 'Tamil Nadu', gstPct: 18, validityDays: 3, rateUnit: 'MT', roundOff: false,
    // header and layout follow the SAP B1 quotation print (Proforma_Quotation)
    companyName: 'BHARAT STEEL (CHENNAI) PRIVATE LIMITED',
    regdOffice: 'NO 147, SURVEY NO. 133, THIRUNILAI VILLAGE, CHENNAI - 600103',
    branchOffice: '',
    phone: '044-67917800', email: 'info@bharatsteels.in', website: 'www.bharatsteels.in',
    companyGstin: '33AACCB3537G1Z2', companyPan: '', cin: '',
    tagline: 'TIER I SAIL STRUCTURALS & TIER II SAIL TMT DISTRIBUTOR | JSW DISTRIBUTOR | RINL DISTRIBUTOR',
    greeting: 'We Thank you For Your Esteemed Enquiry And We Are Pleased To Submit Our Lowest Offer.',
    bank: { name: 'HDFC BANK LTD', branch: 'KILPAUK', account: '57500000463229', ifsc: 'HDFC0000124' },
    signatory: 'For BHARAT STEEL (CHENNAI) PRIVATE LIMITED',
    chargeLabels: ['Cutting charges', 'Loading charges', 'Transport charges'],
    delivery: '', payment: 'Advance 100%',
    // "Commercial Terms & Conditions" table on page 1 (Payment Terms and Transport come from each quotation)
    cterms: {
      tax: 'Mention as above', make: 'SAIL/VSP', handling: 'weightment charges extra at actual',
      inspection: 'Pre- inspection of material is mandatory we do not accept any return or replacement of material',
      priceValidity: 'If any increase in price /taxes & Duties by Govt/Manufacturer the same will be charged extra at the time of delivery',
      weightment: 'Weight variations upto(+)or(-)by 50kgs/truck load of 9-10tons and 100kgs/trailer load of 18-20tons respectively have to be accepted by both of us.In case of dispute weighment bills are compulsory.',
      others: 'Material subject to availability at time of confirmation'
    },
    // page 2 "TERMS OF SALES" (headings end with ':')
    salesTerms: [
      'WEIGHMENT:',
      'Our weighbridges are regular calibrated by govt agencies on regular basis hence there is very remote chances of weighment shortage beyond the tolerance limit, however in occasion of shortage beyond tolerance limit, below terms and conditions are applicable',
      '-- Standard Weighment tolerance of 100kgs per 10tons is to be accepted',
      '-- Any claim for weighment shortage will be entered on below conditions only',
      "-- BSC doesn't hold liability of any weighment shortage if the transaction is on EX works bases",
      '-- BSC performs single weighment for multiple items loaded in single vehicle, hence item wise weight split up is done as per theoretical section weight of the product. In such cases marginal weighment variation item wise should be acceptable',
      '-- BSC bills material based on weighment only and not no of pieces, since steel products are bulky and heavy in nature, approx no of pieces is mentioned in the invoice, no weighment shortage is claimable in the event of weighment difference due to shortage/access no of pieces mentioned in invoice.',
      "-- BSC doesn't hold liability of any weighment shortage claims if vehicle is pre loaded from third party place upon arrival at over yard",
      'a. Information with proof to be provided at the time of emptying the vehicle, and Invoice/LR should mention the same',
      'b. Proper loaded and empty weighment statement.slip required for comparison',
      'c. No claim will be acceptable if mismatch is on the basis of difference due to theoretical section weight calculation of material.',
      'RETURNS/REPLACEMENT:',
      '--Goods once Invoiced will not be applicable for return/replacement on any circumstances',
      '--BSC is not aware of the application/use of the buyer, hence it is compulsory to inspect the material at time of dispatch.',
      '--If no inspection is made, the material is deemed to be accepted and buyer has no right to request for return/replacement of the material',
      'MATERIAL TC:',
      '--MTC will not be given for items purchased less than 1ton',
      '--MTC will not be given for Re-Rolled material/ Pipe material',
      '--Incase Endorsed TC is required the same to be informed prior.',
      '--We provide only soft copy of TC, if hard copies are required the same may be collected at time of dispatch',
      'VALIDITY & PAYMENTS:',
      '--All quotation and sales order as per date mentioned in the document',
      '--Validity of our document/price stands as per receipt of payment/Purchase order whichever is later.',
      '--BSC will hold no liability of sales in case of payment/PO received after the validity of the material in any condition',
      'GENERAL CONDITIONS:',
      '--All material is handled by EOT/GANTRY/MOBILE Cranes only, no manual loading is performed',
      '--BSC will not unload/shift any material sent on vehicle by customer on any circumstances, such vehicles having non steel material will not be permitted inside the yard',
      '--Any accidental damages caused to BSC property by your vehicle will be penalised and halted until the financial damages are ascertained and settled.',
      '--Material will be loaded only as per Purchase order / Delivery order by customer, any verbal changes to the same will not be updated in the system',
      '--Bill once generated is not changeable or cancellable on any condition due to error made by customer in respect to billing/shipping details or any other error',
      '',
      'ALL THE ABOVE TERMS AND CONDITIONS ARE DEEMED TO BE ACCEPTED BY CUSTOMER UPON RECEIPT OF PURCHASE ORDER/PAYMENT IRRESPECTIVE OF CUSTOMERS PURCHASE ORDER TERMS AND CONDITION UNLESS AND UNTIL DISCUSSED AND AGREED MUTUALLY OTHEREWISE IN WRITTEN.'
    ],
    terms: []
  },
  // Website forms (bharatsteels.in, plain HTML + /lead.js) and Google Ads lead forms (webhook) — Admin → Website & Google Ads
  web: { capture: true, origins: ['https://bharatsteels.in', 'https://www.bharatsteels.in'] },             // template-name overrides: { ar, feedback, enq, followup, lead, kyc }
  rejectReasons: ['MOQ not met', 'Product not available', 'Grade / size not available', 'Requirement for Secondary make', 'Price not matching', 'Delivery timeline not possible', 'Credit / payment terms', 'Customer not responding', 'Went to competitor', 'Requirement dropped', 'Other']
};
// One-time owner set-up asked for on 30 Nov 2026: HR Plate & Structurals -> Varsha, Aarthi, Swathika; TMT -> Venkatesh, Swetha;
// Trading -> Dhanraj, Archana. Staff are found by first name in Admin -> Users. Re-tried at each start until everyone is found,
// and stops for good once an admin saves the WATI settings by hand.
const WATI_PRESET = { plates: [['varsha'], ['aarthi', 'arthi', 'aarti'], ['swathika', 'swadhika', 'swathiga']], tmt: [['venkatesh', 'venkatesan'], ['swetha', 'shwetha', 'sweta']], trading: [['dhanraj', 'dhanaraj', 'dhanraaj'], ['archana']] };
async function presetWatiOwners(sql) {
  const [row] = await sql`SELECT data FROM crm_config WHERE id = 1`;
  const w = row?.data?.wati || {};
  if (w.ownersManual || w.ownerSetup?.done) return;
  const staff = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit')`;
  // any word of the name counts, so "S Swetha" and "Swetha S" both match (initials are skipped)
  const words = n => String(n || '').toLowerCase().replace(/[^a-z ]/g, ' ').trim().split(/\s+/).filter(w => w.length > 1);
  const cats = (Array.isArray(w.categories) && w.categories.length ? w.categories : DEFAULT_CFG.wati.categories).map(c => ({ ...c }));
  const missing = [], ambiguous = [];
  for (const c of cats) {
    const want = WATI_PRESET[c.key]; if (!want) continue;
    const owners = [];
    for (const names of want) {
      const hit = staff.filter(u => words(u.name).some(w => names.includes(w)));
      if (hit.length === 1) owners.push(hit[0].k);
      else (hit.length ? ambiguous : missing).push(names[0][0].toUpperCase() + names[0].slice(1) + (hit.length ? ` (${hit.map(u => u.name).join(' / ')})` : ''));
    }
    c.owners = [...new Set([...(c.owners || []), ...owners])];
  }
  const done = !missing.length && !ambiguous.length;
  const next = { ...w, categories: cats, autoAssign: true, ownerSetup: { done, missing, ambiguous, at: new Date().toISOString() } };
  await sql`UPDATE crm_config SET data = jsonb_set(data, '{wati}', ${JSON.stringify(next)}::jsonb) WHERE id = 1`;
}
// 30 Nov 2026: BSC chats whose category is not clear go to Varsha's team (same people as HR Plate & Structurals).
// Applied once, only while "Category not clear" is still empty, so a later hand-made choice is never overwritten.
async function presetGeneralOwners(sql) {
  const [row] = await sql`SELECT data FROM crm_config WHERE id = 1`;
  const w = row?.data?.wati || {};
  if (w.generalSetup?.done || (!w.generalSetup && (w.generalOwners || []).length)) return;   // done, or someone already chose by hand
  const staff = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit')`;
  // any word of the name counts, so "S Swetha" and "Swetha S" both match (initials are skipped)
  const words = n => String(n || '').toLowerCase().replace(/[^a-z ]/g, ' ').trim().split(/\s+/).filter(w => w.length > 1);
  const owners = [], missing = [];
  for (const names of WATI_PRESET.plates) {
    const hit = staff.filter(u => words(u.name).some(w => names.includes(w)));
    if (hit.length === 1) owners.push(hit[0].k); else missing.push(names[0]);
  }
  const done = !missing.length;
  const next = { ...w, generalOwners: [...new Set([...(w.generalOwners || []), ...owners])], generalSetup: { done, missing, at: new Date().toISOString() } };
  await sql`UPDATE crm_config SET data = jsonb_set(data, '{wati}', ${JSON.stringify(next)}::jsonb) WHERE id = 1`;
}
export async function loadConfig() {
  const rows = await getSql()`SELECT data FROM crm_config WHERE id = 1`;
  const d = rows[0]?.data || {};
  const w = { ...DEFAULT_CFG.wati, ...(d.wati || {}) };
  w.others = { ...DEFAULT_CFG.wati.others, ...(d.wati?.others || {}) };
  if (!Array.isArray(w.categories) || !w.categories.length) w.categories = DEFAULT_CFG.wati.categories;
  if (!Array.isArray(w.tags)) w.tags = DEFAULT_CFG.wati.tags;
  const filled = o => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== '' && v != null));
  const q = { ...DEFAULT_CFG.quote, ...filled(d.quote) };
  q.bank = { ...DEFAULT_CFG.quote.bank, ...filled(d.quote?.bank) }; q.cterms = { ...DEFAULT_CFG.quote.cterms, ...filled(d.quote?.cterms) };
  if (!Array.isArray(q.salesTerms) || !q.salesTerms.length) q.salesTerms = DEFAULT_CFG.quote.salesTerms;
  // reasons added later always appear, even when the admin saved the list before they existed
  const rr = Array.isArray(d.rejectReasons) && d.rejectReasons.length ? [...d.rejectReasons] : [...DEFAULT_CFG.rejectReasons];
  for (const x of ['Requirement for Secondary make']) if (!rr.includes(x)) { const i = rr.indexOf('Other'); rr.splice(i < 0 ? rr.length : i, 0, x); }
  d.rejectReasons = rr;
  return { ...DEFAULT_CFG, ...d, wati: w, web: { ...DEFAULT_CFG.web, ...(d.web || {}) }, quote: q, watiTemplates: { ...(d.watiTemplates || {}) } };
}

/* ============================== schema ============================== */
let _ready = null;
export function ensureSchema() {
  if (!_ready) _ready = (async () => {
    const sql = getSql();
    await sql`CREATE TABLE IF NOT EXISTS crm_users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'sales',          -- admin | sales | viewer
      slp_code INT,                                -- SAP sales employee, for "My customers"
      pw_hash TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    // Staff sign in with email, employee code (BSC/017) or mobile; password reset by WhatsApp code.
    await sql`ALTER TABLE crm_users ALTER COLUMN email DROP NOT NULL`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS emp_code TEXT`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS mobile TEXT`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS designation TEXT`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS landline TEXT`;   // desk number for the quotation mail signature
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS dept TEXT`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS must_change BOOLEAN NOT NULL DEFAULT false`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS reset_hash TEXT`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS reset_expires TIMESTAMPTZ`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS reset_tries INT NOT NULL DEFAULT 0`;
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS reset_sent_at TIMESTAMPTZ`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS crm_users_emp ON crm_users (upper(emp_code)) WHERE emp_code IS NOT NULL`;
    await sql`CREATE TABLE IF NOT EXISTS crm_config (id INT PRIMARY KEY DEFAULT 1, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by TEXT)`;
    // Customer master from SAP, pushed every 15 minutes by the scheduled task on the SAP server (see /api/sap-push).
    await sql`CREATE TABLE IF NOT EXISTS crm_customers (
      card_code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      gstin TEXT,
      pan TEXT,
      slp_code INT,
      slp_name TEXT,
      group_name TEXT,
      city TEXT,
      state TEXT,
      phone TEXT,
      email TEXT,
      balance NUMERIC(16,2) NOT NULL DEFAULT 0,
      orders_bal NUMERIC(16,2) NOT NULL DEFAULT 0,
      credit_line NUMERIC(16,2) NOT NULL DEFAULT 0,
      sales365 NUMERIC(16,2) NOT NULL DEFAULT 0,
      sales90 NUMERIC(16,2) NOT NULL DEFAULT 0,
      qty365 NUMERIC(16,3) NOT NULL DEFAULT 0,
      invoices365 INT NOT NULL DEFAULT 0,
      last_invoice DATE,
      frozen BOOLEAN NOT NULL DEFAULT false,
      created_sap DATE,
      data JSONB NOT NULL,
      in_sap BOOLEAN NOT NULL DEFAULT true,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_customers_gstin ON crm_customers(gstin)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_customers_pan ON crm_customers(pan)`;
    await sql`ALTER TABLE crm_customers ADD COLUMN IF NOT EXISTS run_id TEXT`;
    await sql`CREATE TABLE IF NOT EXISTS crm_sync (id INT PRIMARY KEY DEFAULT 1, at TIMESTAMPTZ, ok BOOLEAN, message TEXT, count INT, full_at TIMESTAMPTZ)`;
    await sql`ALTER TABLE crm_sync ADD COLUMN IF NOT EXISTS full_at TIMESTAMPTZ`;
    // Other SAP data pushed by the scheduled task, kept with SAP's own column names.
    await sql`CREATE TABLE IF NOT EXISTS crm_sap (
      section TEXT NOT NULL,                     -- addresses | contacts | orders | invoices | payments | monthly
      key TEXT NOT NULL,
      card_code TEXT,
      doc_date DATE,
      data JSONB NOT NULL,
      run_id TEXT,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (section, key)
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_sap_card ON crm_sap(section, card_code, doc_date)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_sap_docnum ON crm_sap((data->>'DocNum')) WHERE section = 'invoices'`;
    // CRM-side details about a customer (segment, buyer type ... from the ledger form; owner and tags from staff).
    await sql`CREATE TABLE IF NOT EXISTS crm_profiles (
      card_code TEXT PRIMARY KEY,
      segment TEXT,
      buyer_types TEXT[] NOT NULL DEFAULT '{}',
      usage TEXT,
      reg_type TEXT,
      owner_email TEXT,
      tags TEXT[] NOT NULL DEFAULT '{}',
      notes TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT
    )`;
    await sql`CREATE TABLE IF NOT EXISTS crm_kyc (
      id SERIAL PRIMARY KEY,
      ref TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'submitted',
      token TEXT UNIQUE,                         -- invite link token (/kyc?t=...)
      draft_key TEXT,                            -- lets the public form attach files to its own draft only
      card_code TEXT,                            -- SAP customer once created / linked
      company TEXT,
      gstin TEXT,
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      source TEXT NOT NULL DEFAULT 'form',       -- form | invite | import | staff
      invited_by TEXT,
      lead_ref INT,
      reviewed_by TEXT,
      review_note TEXT,
      ip TEXT,
      submitted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_kyc_status ON crm_kyc(status)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_kyc_card ON crm_kyc(card_code)`;
    await sql`CREATE TABLE IF NOT EXISTS crm_files (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL,                        -- kyc
      ref TEXT NOT NULL,                         -- kyc id
      doc_type TEXT NOT NULL,
      name TEXT NOT NULL,
      size BIGINT NOT NULL DEFAULT 0,
      content_type TEXT,
      url TEXT NOT NULL,
      pathname TEXT,                             -- null for outside links (e.g. Google Drive files from imported responses)
      uploaded_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_files_ref ON crm_files(kind, ref)`;
    await sql`CREATE TABLE IF NOT EXISTS crm_feedback (
      id SERIAL PRIMARY KEY,
      invoice_no TEXT,
      card_code TEXT,
      customer_name TEXT,
      invoice_date DATE,
      invoice_qty NUMERIC(14,3),
      slp_name TEXT,
      q_delivery SMALLINT, q_quality SMALLINT, q_response SMALLINT, q_comm SMALLINT,
      q_relation SMALLINT, q_docs SMALLINT, q_pricing SMALLINT,
      score NUMERIC(4,2),
      comment TEXT,
      answers JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'new',        -- new | followup | closed
      assigned_to TEXT,
      action_note TEXT,
      closed_at TIMESTAMPTZ,
      discount TEXT NOT NULL DEFAULT 'eligible', -- eligible | applied | na
      discount_note TEXT,
      source TEXT NOT NULL DEFAULT 'form',       -- form | import
      ip TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_feedback_card ON crm_feedback(card_code)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_feedback_created ON crm_feedback(created_at)`;
    await sql`CREATE TABLE IF NOT EXISTS crm_leads (
      id SERIAL PRIMARY KEY,
      company TEXT NOT NULL,
      contact TEXT, phone TEXT, email TEXT, city TEXT,
      segment TEXT, product TEXT, est_mt NUMERIC(12,2), source TEXT,
      stage TEXT NOT NULL DEFAULT 'new',         -- new | contacted | quoted | negotiation | won | lost
      lost_reason TEXT,
      owner_email TEXT,
      next_action_at DATE,
      notes TEXT,
      card_code TEXT, kyc_id INT,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE TABLE IF NOT EXISTS crm_activities (
      id SERIAL PRIMARY KEY,
      card_code TEXT,
      lead_id INT,
      feedback_id INT,
      type TEXT NOT NULL,                        -- call | visit | whatsapp | email | meeting | complaint | note
      subject TEXT NOT NULL DEFAULT '',
      notes TEXT,
      follow_up_at DATE,
      done BOOLEAN NOT NULL DEFAULT false,
      owner_email TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_act_card ON crm_activities(card_code)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_act_follow ON crm_activities(follow_up_at) WHERE done = false`;
    await sql`CREATE TABLE IF NOT EXISTS crm_audit (id SERIAL PRIMARY KEY, who TEXT, action TEXT NOT NULL, detail JSONB, at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    // Mailbox reader (info@bharatsteels.in): every mail read, and one "customer data sheet" per company found in them.
    await sql`CREATE TABLE IF NOT EXISTS crm_mail (
      id TEXT PRIMARY KEY,                       -- internetMessageId
      graph_id TEXT,
      received_at TIMESTAMPTZ NOT NULL,
      from_email TEXT, from_name TEXT, subject TEXT, snippet TEXT,
      has_attachments BOOLEAN NOT NULL DEFAULT false,
      attachments JSONB NOT NULL DEFAULT '[]',
      status TEXT NOT NULL,                      -- skipped | done | error
      reason TEXT,                               -- why skipped / error text
      category TEXT, is_customer BOOLEAN NOT NULL DEFAULT false,
      extracted JSONB,
      party_id INT, card_code TEXT,
      tokens INT NOT NULL DEFAULT 0, tries INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_mail_recv ON crm_mail(received_at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_mail_by_party ON crm_mail(party_id)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_mail_card ON crm_mail(card_code) WHERE card_code IS NOT NULL`;
    await sql`CREATE TABLE IF NOT EXISTS crm_mail_party (
      id SERIAL PRIMARY KEY,
      company TEXT, contact TEXT, designation TEXT, mobile TEXT, phone TEXT, email TEXT, emails TEXT[] NOT NULL DEFAULT '{}',
      website TEXT, domain TEXT, gstin TEXT, pan TEXT, address TEXT, city TEXT, state TEXT, pincode TEXT,
      segment TEXT, products JSONB NOT NULL DEFAULT '[]', last_summary TEXT, last_category TEXT,
      sap_status TEXT NOT NULL DEFAULT 'new',    -- existing | possible | new | ignored
      card_code TEXT, match_basis TEXT, suggest_code TEXT,
      lead_id INT, via_portal TEXT,
      mails INT NOT NULL DEFAULT 0, first_at TIMESTAMPTZ, last_at TIMESTAMPTZ,
      edited_fields TEXT[] NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_party_gstin ON crm_mail_party(gstin)`;
    // actions taken on a mail enquiry: quotation made from it, or a regret sent
    await sql`ALTER TABLE crm_mail_party ADD COLUMN IF NOT EXISTS enquiry_id INT`;
    await sql`ALTER TABLE crm_mail_party ADD COLUMN IF NOT EXISTS quote_id INT`;
    await sql`ALTER TABLE crm_mail_party ADD COLUMN IF NOT EXISTS regret JSONB`;
    // who did what on a lead (saved, stage changed, handed to someone else, file added) — for the person-wise leads dashboard
    await sql`CREATE TABLE IF NOT EXISTS crm_lead_log (id SERIAL PRIMARY KEY, lead_id INT NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL,
      from_owner TEXT, to_owner TEXT, from_stage TEXT, to_stage TEXT, note TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE INDEX IF NOT EXISTS crm_lead_log_who ON crm_lead_log(who, at)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_lead_log_lead ON crm_lead_log(lead_id)`;
    // feedback form: who filled it, form language, and the comment in English (voice / Tamil / Hindi … translated)
    for (const c of ['contact_name', 'company_name', 'comment_en', 'comment_lang', 'form_lang']) await sql.query(`ALTER TABLE crm_feedback ADD COLUMN IF NOT EXISTS ${c} TEXT`);
    // lead source "Vijayalakshmi" added once to a saved source list (Dec 2026); an admin can still remove it afterwards
    await sql`UPDATE crm_config SET data = jsonb_set(jsonb_set(data, '{leadSources}', (data->'leadSources') || '["Vijayalakshmi"]'::jsonb), '{srcVijayalakshmi}', 'true'::jsonb)
      WHERE id = 1 AND jsonb_typeof(data->'leadSources') = 'array' AND NOT (data->'leadSources') ? 'Vijayalakshmi' AND NOT data ? 'srcVijayalakshmi'`;
    // a mail read with one product as an object / text (not a list) broke the Mail tab: turn those into one-item lists
    if ((await sql`SELECT to_regclass('crm_mail_party') AS t`)[0]?.t) await sql`UPDATE crm_mail_party SET products = CASE jsonb_typeof(products)
        WHEN 'object' THEN jsonb_build_array(products) WHEN 'string' THEN jsonb_build_array(jsonb_build_object('item', products)) ELSE '[]'::jsonb END
      WHERE jsonb_typeof(products) <> 'array'`.catch(() => null);
    // enquiries holding a raw-JSON item (from a cut-off mail read) next to proper items: drop the raw one
    if ((await sql`SELECT to_regclass('crm_enquiries') AS t`)[0]?.t) await sql`UPDATE crm_enquiries e SET items = (SELECT jsonb_agg(i) FROM jsonb_array_elements(e.items) i WHERE NOT (i->>'product') ~ '^\\s*\\[?\\s*\\{\\s*"')
      WHERE jsonb_typeof(e.items) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(e.items) i WHERE (i->>'product') ~ '^\\s*\\[?\\s*\\{\\s*"')
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(e.items) i WHERE NOT (i->>'product') ~ '^\\s*\\[?\\s*\\{\\s*"')`.catch(() => null);
    // lead source "Email" added once to a saved source list, before "Other" (Dec 2026); an admin can still remove it afterwards
    await sql`UPDATE crm_config SET data = jsonb_set(jsonb_set(data, '{leadSources}',
        COALESCE((SELECT jsonb_agg(x ORDER BY o) FROM (SELECT x, CASE WHEN x = '"Other"'::jsonb THEN 2 ELSE 0 END * 1000 + o AS o FROM jsonb_array_elements(data->'leadSources') WITH ORDINALITY t(x, o)
          UNION ALL SELECT '"Email"'::jsonb, 1500) z), '[]'::jsonb)), '{srcEmail}', 'true'::jsonb)
      WHERE id = 1 AND jsonb_typeof(data->'leadSources') = 'array' AND NOT (data->'leadSources') ? 'Email' AND NOT data ? 'srcEmail'`;
    // mail enquiries recorded with source "Other" (came through a B2B portal such as BildMart): source Email, "Via <portal>" in the detail
    if ((await sql`SELECT to_regclass('crm_enquiries') AS t`)[0]?.t) await sql`UPDATE crm_enquiries e SET source = 'Email', source_detail = left('Via ' || p.via_portal || ' · ' || COALESCE(e.source_detail, ''), 160)
      FROM crm_mail_party p WHERE p.enquiry_id = e.id AND e.source = 'Other' AND e.created_by IN ('MAIL', 'import') AND COALESCE(e.source_detail, '') LIKE 'Mail:%'`;
    await sql`CREATE INDEX IF NOT EXISTS crm_party_domain ON crm_mail_party(domain)`;
    // Enquiries: actual purchase requests (separate from leads, which are the marketing database of prospects)
    await sql`CREATE TABLE IF NOT EXISTS crm_enquiries (
      id SERIAL PRIMARY KEY, ref TEXT UNIQUE,
      enq_date DATE NOT NULL DEFAULT CURRENT_DATE,
      company TEXT NOT NULL, contact TEXT, designation TEXT, phone TEXT, email TEXT, gstin TEXT,
      address TEXT, city TEXT, state TEXT, pincode TEXT,
      source TEXT, source_detail TEXT,
      items JSONB NOT NULL DEFAULT '[]', total_qty NUMERIC(14,3),
      required_by DATE, delivery_at TEXT, remarks TEXT,
      status TEXT NOT NULL DEFAULT 'new',           -- new | in_progress | quoted | won | lost | on_hold
      quote_value NUMERIC(16,2), lost_reason TEXT,
      owner_email TEXT, transfers JSONB NOT NULL DEFAULT '[]',
      card_code TEXT, sap_status TEXT, match_basis TEXT, suggest_code TEXT, lead_id INT,
      created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_enq_owner ON crm_enquiries(owner_email, status)`;
    await sql`ALTER TABLE crm_enquiries ADD COLUMN IF NOT EXISTS mail_subjects JSONB NOT NULL DEFAULT '[]'::jsonb`;   // request keys of the mails in this enquiry (same-request merging)
    // Stages: received -> quoted | rejected (reason) -> order_received -> bp_created (set automatically when the customer appears in SAP)
    await sql`ALTER TABLE crm_enquiries ADD COLUMN IF NOT EXISTS stage_log JSONB NOT NULL DEFAULT '[]'`;
    await sql`ALTER TABLE crm_enquiries ADD COLUMN IF NOT EXISTS reject_note TEXT`;
    await sql`ALTER TABLE crm_enquiries ADD COLUMN IF NOT EXISTS po_ref TEXT`;
    await sql`ALTER TABLE crm_enquiries ADD COLUMN IF NOT EXISTS order_at TIMESTAMPTZ`;
    await sql`ALTER TABLE crm_enquiries ADD COLUMN IF NOT EXISTS bp_at TIMESTAMPTZ`;
    await sql`ALTER TABLE crm_enquiries ALTER COLUMN status SET DEFAULT 'received'`;
    await sql`UPDATE crm_enquiries SET status = CASE status WHEN 'won' THEN 'order_received' WHEN 'lost' THEN 'rejected' WHEN 'quoted' THEN 'quoted' ELSE 'received' END
      WHERE status IN ('new', 'in_progress', 'on_hold', 'won', 'lost')`;
    await sql`CREATE INDEX IF NOT EXISTS crm_enq_date ON crm_enquiries(enq_date DESC)`;
    // Follow-ups: date AND time, enquiry link, WhatsApp reminder bookkeeping
    await sql`ALTER TABLE crm_activities ADD COLUMN IF NOT EXISTS follow_up_ts TIMESTAMPTZ`;
    await sql`ALTER TABLE crm_activities ADD COLUMN IF NOT EXISTS enquiry_id INT`;
    await sql`ALTER TABLE crm_activities ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ`;
    await sql`ALTER TABLE crm_activities ADD COLUMN IF NOT EXISTS remind_result TEXT`;
    await sql`ALTER TABLE crm_activities ADD COLUMN IF NOT EXISTS quote_id INT`;
    await sql`CREATE INDEX IF NOT EXISTS crm_act_remind ON crm_activities(follow_up_ts) WHERE done = false AND reminded_at IS NULL`;
    // Leads: more contact detail and the SAP check result
    for (const col of ['gstin', 'address', 'state', 'pincode', 'designation', 'sap_status', 'match_basis', 'suggest_code'])
      await sql.query(`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS ${col} TEXT`);
    // Feedback requests sent from the Feedback tab (customer list)
    await sql`CREATE TABLE IF NOT EXISTS crm_fb_requests (
      id SERIAL PRIMARY KEY, card_code TEXT NOT NULL, company TEXT, invoice_no TEXT, link TEXT, phone TEXT, email TEXT,
      wa_ok BOOLEAN, email_ok BOOLEAN, detail JSONB, sent_by TEXT, sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_fbreq_card ON crm_fb_requests(card_code, sent_at DESC)`;
    // Payment reminders sent from the Receivables tab
    await sql`CREATE TABLE IF NOT EXISTS crm_ar_reminders (
      id SERIAL PRIMARY KEY, card_code TEXT NOT NULL, company TEXT, amount NUMERIC(16,2), overdue NUMERIC(16,2), bills INT,
      phone TEXT, email TEXT, wa_ok BOOLEAN, email_ok BOOLEAN, detail JSONB, sent_by TEXT, sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS crm_ar_rem_card ON crm_ar_reminders(card_code, sent_at DESC)`;
    // Statement-of-overdue-bills PDFs sent with reminders: /s/<token>.pdf rebuilds the PDF from this snapshot
    await sql`CREATE TABLE IF NOT EXISTS crm_ar_statements (token TEXT PRIMARY KEY, card_code TEXT, company TEXT, data JSONB NOT NULL,
      created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), views INT NOT NULL DEFAULT 0)`;
    // Extra WhatsApp numbers / emails for payment reminders, remembered per customer (on top of the SAP ones)
    await sql`CREATE TABLE IF NOT EXISTS crm_ar_contacts (card_code TEXT PRIMARY KEY, phones TEXT[] NOT NULL DEFAULT '{}', emails TEXT[] NOT NULL DEFAULT '{}',
      updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE TABLE IF NOT EXISTS crm_mail_state (key TEXT PRIMARY KEY, value TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`INSERT INTO crm_config (id, data) VALUES (1, ${JSON.stringify(DEFAULT_CFG)}::jsonb) ON CONFLICT (id) DO NOTHING`;
    // secret part of the inbound-lead webhook address (/hook/wati?t=...), made once
    await sql`UPDATE crm_config SET data = jsonb_set(data, '{hookToken}', to_jsonb(${crypto.randomBytes(18).toString('base64url')}::text)) WHERE id = 1 AND NOT (data ? 'hookToken')`;
    // every inbound lead event (WATI now; website / Google Ads later), deduplicated per channel + message id
    await sql`CREATE TABLE IF NOT EXISTS crm_lead_events (
      id SERIAL PRIMARY KEY, channel TEXT NOT NULL, ext_id TEXT NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      phone TEXT, name TEXT, text TEXT, result TEXT, lead_id INT, payload JSONB, UNIQUE (channel, ext_id))`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS source_detail TEXT`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS channel TEXT`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS last_inbound_at TIMESTAMPTZ`;
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS crm_leads_wa_phone ON crm_leads(phone) WHERE channel = 'whatsapp'`;
    // Quotations (QT-YY-NNNN, revisions QT-YY-NNNN-R1 …)
    await sql`CREATE TABLE IF NOT EXISTS crm_quotes (
      id SERIAL PRIMARY KEY, ref TEXT UNIQUE, base_ref TEXT, rev INT NOT NULL DEFAULT 0, parent_id INT,
      enquiry_id INT, lead_id INT, card_code TEXT,
      company TEXT NOT NULL, contact TEXT, phone TEXT, email TEXT, gstin TEXT, address TEXT, city TEXT, state TEXT, pincode TEXT,
      quote_date DATE NOT NULL DEFAULT CURRENT_DATE, valid_until DATE, status TEXT NOT NULL DEFAULT 'draft',
      lines JSONB NOT NULL DEFAULT '[]', subtotal NUMERIC NOT NULL DEFAULT 0, freight NUMERIC NOT NULL DEFAULT 0, freight_note TEXT,
      gst_pct NUMERIC NOT NULL DEFAULT 18, gst_mode TEXT NOT NULL DEFAULT 'intra', cgst NUMERIC NOT NULL DEFAULT 0, sgst NUMERIC NOT NULL DEFAULT 0,
      igst NUMERIC NOT NULL DEFAULT 0, round_off NUMERIC NOT NULL DEFAULT 0, total NUMERIC NOT NULL DEFAULT 0, total_qty NUMERIC NOT NULL DEFAULT 0,
      terms TEXT, notes TEXT, delivery TEXT, payment TEXT, owner_email TEXT, created_by TEXT,
      token TEXT UNIQUE, sent_at TIMESTAMPTZ, sent_log JSONB NOT NULL DEFAULT '[]', reject_reason TEXT, decided_at TIMESTAMPTZ,
      source_doc JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE INDEX IF NOT EXISTS crm_quotes_enq ON crm_quotes(enquiry_id)`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS data_viewed INT`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS viewed_at TIMESTAMPTZ`;
    // SAP-style print: other charges (cutting / loading / transport…), shipping address, PO / LC no, per-quote commercial terms
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS charges JSONB NOT NULL DEFAULT '[]'`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS extra JSONB NOT NULL DEFAULT '{}'`;
    // the customer mail a quotation answers: it is sent as a reply in that mail thread
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS mail_id TEXT`;
    // Varsha's signature details (Dec 2026), set once; an admin can change them afterwards in Admin → Users
    const [vf] = await sql`SELECT 1 FROM crm_config WHERE id = 1 AND data ? 'sigVarsha'`;
    if (!vf) {
      await sql`UPDATE crm_users SET mobile = '9500680900', designation = 'Senior Sales Executive', landline = '044 6791 7812' WHERE active AND name ILIKE 'varsha%'`;
      await sql`UPDATE crm_config SET data = jsonb_set(data, '{sigVarsha}', 'true'::jsonb) WHERE id = 1`;
    }
    // Dec 2026: Varsha's landline is 7812 (not 7809) — corrected once
    const [vl] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_varsha_landline_7812', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (vl) await sql`UPDATE crm_users SET landline = '044 6791 7812' WHERE name ILIKE 'varsha%' AND regexp_replace(COALESCE(landline, ''), '\\D', '', 'g') LIKE '%7809'`;
    // SAP item master (OITM), pushed on the daily full run — used for quotation lines
    await sql`CREATE TABLE IF NOT EXISTS crm_items (
      item_code TEXT PRIMARY KEY, name TEXT NOT NULL, frgn_name TEXT, group_name TEXT, uom TEXT, hsn TEXT,
      on_hand NUMERIC, committed NUMERIC, on_order NUMERIC, list_price NUMERIC, last_price NUMERIC, last_sale DATE,
      avg_price90 NUMERIC, qty365 NUMERIC, active BOOLEAN NOT NULL DEFAULT true, in_sap BOOLEAN NOT NULL DEFAULT true,
      run_id TEXT, data JSONB, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS category TEXT`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS contacts JSONB`;
    await sql`ALTER TABLE crm_files ADD COLUMN IF NOT EXISTS ocr JSONB`;
    await sql`ALTER TABLE crm_mail ADD COLUMN IF NOT EXISTS spam_checked TIMESTAMPTZ`;   // earlier mails checked again for spam
    await sql`CREATE TABLE IF NOT EXISTS crm_mail_spam (addr TEXT PRIMARY KEY, by_email TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now(), note TEXT)`;   // blocked senders: an email or '@domain'   // what was read from the file (GST certificate details)   // more people at the customer: [{name, designation, phone, email}]
    await sql`ALTER TABLE crm_lead_events ADD COLUMN IF NOT EXISTS ip TEXT`;
    // broker accounts (Dec 2026): a broker sees only the leads that came through him; his leads and mails are owned by BSC staff
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS broker TEXT`;
    await sql`ALTER TABLE crm_enquiries ADD COLUMN IF NOT EXISTS broker TEXT`;
    await sql`UPDATE crm_config SET data = jsonb_set(data, '{gadsKey}', to_jsonb(${crypto.randomBytes(15).toString('base64url')}::text)) WHERE id = 1 AND NOT (data ? 'gadsKey')`;
    await presetWatiOwners(sql);
    const [m2] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_web_getquote', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (m2) {   // bharatsteels.in/get-quote: PPGI / PPGL product -> Trading; site WhatsApp button text -> Website – WhatsApp
      const [row] = await sql`SELECT data FROM crm_config WHERE id = 1`;
      const w = row?.data?.wati;
      if (w) {
        if (Array.isArray(w.categories)) for (const c of w.categories) if (c.key === 'trading') for (const x of ['ppgi', 'ppgl', 'pre painted', 'pre-painted']) if (!(c.words || []).includes(x)) (c.words ||= []).unshift(x);
        if (Array.isArray(w.tags) && !w.tags.some(t => /welcome to bharat steel/i.test(t.phrase))) w.tags.push({ phrase: 'welcome to bharat steel', source: 'Website – WhatsApp' });
        await sql`UPDATE crm_config SET data = jsonb_set(data, '{wati}', ${JSON.stringify(w)}::jsonb) WHERE id = 1`;
      }
    }
    await presetGeneralOwners(sql);
    await sql`ALTER TABLE crm_lead_events ADD COLUMN IF NOT EXISTS operator TEXT`;
    await sql`ALTER TABLE crm_lead_events ADD COLUMN IF NOT EXISTS ad TEXT`;
    // one row per WhatsApp number: which company the chat belongs to, and the conversation so far (for sorting)
    await sql`CREATE TABLE IF NOT EXISTS crm_wa_contacts (
      phone TEXT PRIMARY KEY, name TEXT, status TEXT NOT NULL DEFAULT 'pending',   -- pending | bsc | metfraa | crayon | not_lead
      category TEXT, conv TEXT NOT NULL DEFAULT '', msgs INT NOT NULL DEFAULT 0, operator TEXT, ad TEXT,
      how TEXT, note TEXT, decided_by TEXT, decided_at TIMESTAMPTZ, lead_id INT,
      first_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`ALTER TABLE crm_wa_contacts ADD COLUMN IF NOT EXISTS src TEXT`;
    // customer wording → SAP item, learned from saved quotations (a salesperson linked "ISA 50X50X6" to VIZAG MS ANGLE 50X50X6MM)
    await sql`CREATE TABLE IF NOT EXISTS crm_item_alias (phrase TEXT NOT NULL, item_code TEXT NOT NULL, n INT NOT NULL DEFAULT 1, last_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (phrase, item_code))`;
    // GSTIN lookups (GST portal via Apify), cached so the same GSTIN is never paid for twice within 90 days
    await sql`CREATE TABLE IF NOT EXISTS crm_gst_cache (gstin TEXT PRIMARY KEY, data JSONB NOT NULL, fetched_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    // Quotations sent outside the CRM (straight from Outlook): found in staff Sent Items by the mail scanner (admin only)
    await sql`CREATE TABLE IF NOT EXISTS crm_outside_quotes (id BIGSERIAL PRIMARY KEY, mailbox TEXT NOT NULL, staff TEXT, graph_id TEXT, msg_id TEXT UNIQUE,
      sent_at TIMESTAMPTZ, to_addrs TEXT, cc_addrs TEXT, subject TEXT, preview TEXT, attachments JSONB NOT NULL DEFAULT '[]', web_link TEXT,
      is_quote BOOLEAN, confidence INT, customer TEXT, items TEXT, amount NUMERIC(14,2), reason TEXT, card_code TEXT, lead_id INT, crm_quote_id INT, crm_ref TEXT,
      status TEXT NOT NULL DEFAULT 'new', note TEXT, reviewed_by TEXT, reviewed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE INDEX IF NOT EXISTS crm_outside_quotes_at ON crm_outside_quotes(sent_at DESC)`;
    await sql`ALTER TABLE crm_outside_quotes ADD COLUMN IF NOT EXISTS signer TEXT, ADD COLUMN IF NOT EXISTS signer_checked BOOLEAN NOT NULL DEFAULT false`;   // who signed a mail sent from info@ (Dec 2026)
    await sql`ALTER TABLE crm_users ADD COLUMN IF NOT EXISTS mailbox TEXT`;   // the person's own Outlook address, for the Quotes-outside-CRM scan (when they sign in by code)
    await sql`CREATE TABLE IF NOT EXISTS crm_outside_scan (mailbox TEXT PRIMARY KEY, staff TEXT, last_sent TIMESTAMPTZ, ok BOOLEAN, error TEXT, scanned_at TIMESTAMPTZ, seen INT NOT NULL DEFAULT 0)`;
    await sql`CREATE TABLE IF NOT EXISTS crm_msg_log (id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), via TEXT NOT NULL, kind TEXT, to_addr TEXT, subject TEXT,
      ok BOOLEAN, status TEXT, status_at TIMESTAMPTZ, detail TEXT, ext_id TEXT)`;
    // Delivery log (Dec 2026): quotation mails sent in the customer's own thread were logged as "Other" (their subject is the customer's "Re: …") —
    // relabel the ones that match a quotation's email send (same recipient, within 3 minutes), once
    if ((await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_dlog_kind', 'done') ON CONFLICT DO NOTHING RETURNING key`).length && (await sql`SELECT to_regclass('crm_msg_log') AS t`)[0]?.t) {
      await sql`UPDATE crm_msg_log l SET kind = 'Quotation / Proforma', subject = l.subject || ' · ' || m.ref FROM (
          SELECT DISTINCT ON (l2.id) l2.id, q.ref FROM crm_msg_log l2 JOIN crm_quotes q ON (q.email IS NOT NULL AND position(lower(split_part(q.email, ',', 1)) IN lower(l2.to_addr)) > 0)
            JOIN LATERAL jsonb_array_elements(COALESCE(q.sent_log, '[]'::jsonb)) x ON x->>'via' = 'email' AND abs(extract(epoch FROM ((x->>'at')::timestamptz - l2.at))) < 180
          WHERE l2.via = 'email' AND l2.kind = 'Other' ORDER BY l2.id) m WHERE l.id = m.id`.catch(() => null);
      await sql`UPDATE crm_msg_log SET kind = 'Enquiry regret' WHERE via = 'email' AND kind = 'Other' AND subject ~* 'regret'`.catch(() => null);
    }
    await sql`CREATE INDEX IF NOT EXISTS crm_msg_log_at ON crm_msg_log (at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS crm_msg_log_ext ON crm_msg_log (ext_id)`;
    await sql`CREATE TABLE IF NOT EXISTS crm_gst_sess (sid TEXT PRIMARY KEY, cookie TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    // Dec 2026: WATI lead capture was never switched on (every WhatsApp message logged as "capture is off") — switched on once
    const [wc] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_wati_capture_on', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (wc) await sql`UPDATE crm_config SET data = jsonb_set(data, '{wati,capture}', 'true'::jsonb, true) WHERE id = 1 AND data ? 'wati'`;
    // Dec 2026: leads left out (old WhatsApp backlog), spam or not BSC have no open follow-ups / call-backs — closed once
    const [fs] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_close_skipped_followups', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (fs) await sql`UPDATE crm_activities SET done = true WHERE NOT done AND lead_id IN (SELECT id FROM crm_leads WHERE review IN ('skipped', 'spam', 'not_bsc'))`.catch(() => null);
    // Lead validation (Dec 2026): online leads (WATI / website / Google Ads) wait for the online-leads owner (Vijayalakshmi) to forward or mark spam;
    // review: 'pending' | 'spam' | 'not_bsc' | NULL (validated / normal). hidden: contact added by itself from a mail / enquiry / quotation — kept, not listed.
    // a broker's own mailbox (vb@bharatsteels.in) is read too; NULL = the main mailbox (info@)
    await sql`ALTER TABLE crm_mail ADD COLUMN IF NOT EXISTS mailbox TEXT`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS review TEXT`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS review_by TEXT`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS review_at TIMESTAMPTZ`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS pending_items JSONB`;
    await sql`ALTER TABLE crm_leads ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false`;
    // Field visits: office visit (customer came to our office) / site visit (we went to the customer's site); each one is saved into a lead too
    await sql`CREATE TABLE IF NOT EXISTS crm_visits (
      id SERIAL PRIMARY KEY, kind TEXT NOT NULL,          -- office | site
      visit_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      company TEXT NOT NULL, contact TEXT, designation TEXT, phone TEXT, email TEXT, gstin TEXT,
      address TEXT, city TEXT, state TEXT, pincode TEXT,
      purpose TEXT, product TEXT, est_mt NUMERIC(12,2), discussion TEXT, outcome TEXT,
      follow_up_at DATE, follow_up_ts TIMESTAMPTZ,
      lat DOUBLE PRECISION, lng DOUBLE PRECISION, loc_acc INT,
      lead_id INT, activity_id INT, new_lead BOOLEAN NOT NULL DEFAULT false,
      by_email TEXT, created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE INDEX IF NOT EXISTS crm_visits_at ON crm_visits(visit_at DESC)`;
    await sql`ALTER TABLE crm_visits ADD COLUMN IF NOT EXISTS contractor TEXT`;
    await sql`ALTER TABLE crm_visits ADD COLUMN IF NOT EXISTS customer_type TEXT`;
    await sql`ALTER TABLE crm_visits ADD COLUMN IF NOT EXISTS card_code TEXT`;
    for (const col of ['contractor_contact', 'contractor_phone', 'contractor_email', 'contractor_gstin', 'site_address']) await sql.query(`ALTER TABLE crm_visits ADD COLUMN IF NOT EXISTS ${col} TEXT`);
    await sql`CREATE INDEX IF NOT EXISTS crm_leads_review ON crm_leads(review) WHERE review IS NOT NULL`;
    const [mh] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_hide_auto_leads', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (mh) await sql`UPDATE crm_leads SET hidden = true WHERE notes ~ 'Enquiry ENQ-[0-9]{2}-[0-9]+ [(]' AND COALESCE(created_by, '') NOT IN ('WHATSAPP', 'WEB', 'GADS') AND broker IS NULL`;
    // Conversion (Dec 2026): SAP sales orders (24 months) matched to sent quotations
    await sql`CREATE TABLE IF NOT EXISTS crm_sap_so (doc_entry INT PRIMARY KEY, doc_num TEXT, card_code TEXT, doc_date DATE, total NUMERIC(16,2), qty NUMERIC(16,3),
      ref TEXT, canceled BOOLEAN NOT NULL DEFAULT false, items JSONB, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE INDEX IF NOT EXISTS crm_sap_so_card ON crm_sap_so(card_code, doc_date)`;
    await sql`ALTER TABLE crm_sap_so ADD COLUMN IF NOT EXISTS run_id TEXT`;
    // Dec 2026: a document is a Quotation (QT-…) or a Proforma Invoice (PI-…); a revision can turn one into the other
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS doc_type TEXT NOT NULL DEFAULT 'quote'`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS so_entry INT`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS so_num TEXT`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS so_date DATE`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS so_total NUMERIC(16,2)`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS so_match TEXT`;
    await sql`ALTER TABLE crm_quotes ADD COLUMN IF NOT EXISTS won_at TIMESTAMPTZ`;
    // One-time (Dec 2026): mails that failed with a stale Graph id (moved folder, 404) get 3 fresh tries now that the CRM finds them by message id
    const [m404] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_retry_404', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (m404) await sql`UPDATE crm_mail SET tries = 0 WHERE status = 'error' AND reason LIKE 'Mailbox read failed (404)%'`;
    // One-time change (Nov 2026): feedback discount Rs.50 -> Rs.100 per ton. Runs once; later edits in Admin → Settings stay.
    const [mig] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_discount_100', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (mig) await sql`UPDATE crm_config SET data = jsonb_set(data, '{discountPerTon}', '100'::jsonb) WHERE id = 1 AND (data->>'discountPerTon')::numeric = 50`;
    const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM crm_users`;
    const em = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    const pw = process.env.ADMIN_PASSWORD || '';
    if (n === 0 && em && pw) {
      await sql`INSERT INTO crm_users (email, name, role, pw_hash) VALUES (${em}, 'Admin', 'admin', ${hashPassword(pw)}) ON CONFLICT (email) DO NOTHING`;
    }
    // broker account VB (Dec 2026), added once when there are staff accounts; starts with the common password
    const [mvb] = n > 0 ? await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_user_vb', 'done') ON CONFLICT (key) DO NOTHING RETURNING key` : [];   // once only: deleting it later keeps it deleted
    if (mvb) await sql`INSERT INTO crm_users (email, emp_code, name, designation, role, pw_hash, must_change)
      SELECT 'vb@bharatsteels.in', 'BSC-VB', 'VB', NULL, 'broker', ${hashPassword(commonPassword())}, true
      WHERE NOT EXISTS (SELECT 1 FROM crm_users WHERE lower(email) = 'vb@bharatsteels.in' OR upper(emp_code) = 'BSC-VB')`;
    // Dec 2026: VB is not to be called a broker anywhere on screen — old tags / sources / designation reworded once
    const [mvb3] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_no_broker_word', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (mvb3) {
      await sql`UPDATE crm_enquiries SET source_detail = regexp_replace(source_detail, '^Broker ', 'Via ') WHERE source_detail LIKE 'Broker %'`;
      await sql`UPDATE crm_leads SET source = regexp_replace(source, '^Broker – ', 'Via ') WHERE source LIKE 'Broker – %'`;
      await sql`UPDATE crm_users SET designation = NULL WHERE role = 'broker' AND designation = 'Broker'`;
    }
    const [mvb2] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_user_vb_name', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (mvb2) await sql`UPDATE crm_users SET name = 'Venkatesh Babu' WHERE role = 'broker' AND (lower(email) = 'vb@bharatsteels.in' OR upper(emp_code) = 'BSC-VB') AND name = 'VB'`;
    // Jan 2027: Ganapathy (G2S/058) — "Field visits only" account, common password (changed at first sign-in); once only
    const [mg] = n > 0 ? await sql`INSERT INTO crm_mail_state (key, value) VALUES ('migr_user_g2s058', 'done') ON CONFLICT (key) DO NOTHING RETURNING key` : [];
    if (mg) {
      const up = await sql`UPDATE crm_users SET role = 'fieldvisit', active = true WHERE upper(emp_code) = 'G2S/058' RETURNING id`;
      if (!up.length) await sql`INSERT INTO crm_users (emp_code, name, role, pw_hash, must_change) VALUES ('G2S/058', 'Ganapathy', 'fieldvisit', ${hashPassword(commonPassword())}, true)`;
    }
  })().catch(e => { _ready = null; throw e; });
  return _ready;
}

export async function audit(who, action, detail = {}) {
  try { await getSql()`INSERT INTO crm_audit (who, action, detail) VALUES (${who || null}, ${action}, ${JSON.stringify(detail)}::jsonb)`; }
  catch (e) { console.warn('audit failed', e.message); }
}

/* ============================== passwords & sessions ============================== */
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function checkPassword(pw, stored) {
  try {
    const [alg, s, h] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const hash = crypto.scryptSync(String(pw), Buffer.from(s, 'hex'), 64);
    return crypto.timingSafeEqual(hash, Buffer.from(h, 'hex'));
  } catch { return false; }
}
export const randomToken = (n = 24) => crypto.randomBytes(n).toString('base64url');

const COOKIE = 'crm_session';
const DAYS = 30;
function secret() {
  const s = process.env.SESSION_SECRET || '';
  if (s.length < 16) throw new Error('SESSION_SECRET is not set (use at least 16 random characters) in Vercel → Settings → Environment Variables.');
  return s;
}
const b64 = s => Buffer.from(s).toString('base64url');
function sign(payload) {
  const body = b64(JSON.stringify(payload));
  return `${body}.${crypto.createHmac('sha256', secret()).update(body).digest('base64url')}`;
}
function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const good = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  if (mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
}
function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(c => { const i = c.indexOf('='); if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim()); });
  return out;
}
const secureFlag = req => (req.headers['x-forwarded-proto'] === 'http' || /^localhost|^127\./.test(req.headers.host || '')) ? '' : '; Secure';
export function setSession(req, res, uid) {
  const tok = sign({ uid, exp: Date.now() + DAYS * 864e5 });
  res.setHeader('Set-Cookie', `${COOKIE}=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}${secureFlag(req)}`);
}
export function clearSession(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag(req)}`);
}
// One identity string per staff member, used for owners / assigned-to / created-by: their email, else emp:<code>.
export const userKey = u => u.email || (u.emp_code ? 'emp:' + String(u.emp_code).toLowerCase() : 'uid:' + u.id);
export const USER_KEY_SQL = "COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id)";
export async function currentUser(req) {
  const p = verify(cookies(req)[COOKIE]);
  if (!p) return null;
  const rows = await getSql()`SELECT id, email, name, role, slp_code, emp_code, mobile, must_change FROM crm_users WHERE id = ${p.uid} AND active = true`;
  const u = rows[0] || null;
  if (u) { u.login_email = u.email; u.email = userKey(u); }   // staff imported without email are keyed by employee code
  return u;
}
// The common starting password for new and imported staff (they must change it at first sign-in).
export const commonPassword = () => String(process.env.COMMON_PASSWORD || 'Bsg@1234');
export function passwordProblem(pw) {
  pw = String(pw || '');
  if (pw.length < 8) return 'Password must be at least 8 characters';
  if (/^\d+$/.test(pw) || /^[a-z]+$/i.test(pw)) return 'Use a mix of letters and numbers';
  if (pw === commonPassword()) return 'Choose your own password, not the common starting one';
  return null;
}
// Find a staff account by email, employee code or mobile number.
export async function findUser(id) {
  const v = String(id || '').trim();
  if (!v) return null;
  const digits = v.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  const [u] = await getSql()`SELECT * FROM crm_users WHERE lower(email) = ${v.toLowerCase()} OR upper(emp_code) = ${v.toUpperCase()}
                             OR (${digits.length === 10} AND mobile = ${digits}) ORDER BY active DESC LIMIT 1`;
  return u || null;
}
export const canEdit = u => u && (u.role === 'admin' || u.role === 'sales' || u.role === 'fieldvisit');   // fieldvisit: only reaches the Field visits actions (crm.js)
export const isAdmin = u => u && u.role === 'admin';
export const isBroker = u => u && u.role === 'broker';
export const isVisitOnly = u => u && u.role === 'fieldvisit';   // "Field visits only" account (Jan 2027, e.g. Ganapathy G2S/058)
// Owner of everything that comes through a broker (his leads, his mails): Aarthi
export async function brokerOwner(sql) {
  const rows = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name FROM crm_users WHERE active AND role IN ('admin', 'sales') ORDER BY id`;
  const hit = rows.find(u => String(u.name || '').toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).some(w => ['aarthi', 'arthi', 'aarti', 'arti'].includes(w)));
  return hit ? hit.k : null;
}
// a broker can never be made the owner of anything
export async function isBrokerKey(sql, key) {
  if (!key) return false;
  const [u] = await sql`SELECT 1 FROM crm_users WHERE role = 'broker' AND COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${key}`;
  return !!u;
}

/* ============================== validation ============================== */
export const STATE_CODES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana',
  '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory'
};
const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinProblem(g) {
  g = String(g || '').toUpperCase().trim();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return 'GSTIN must be 15 characters like 33AAACB1234C1Z5';
  if (!STATE_CODES[g.slice(0, 2)]) return 'GSTIN state code ' + g.slice(0, 2) + ' is not valid';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GST_CHARS.indexOf(g[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(v / 36) + (v % 36);
  }
  if (GST_CHARS[(36 - (sum % 36)) % 36] !== g[14]) return 'GSTIN check digit does not match — please re-check the number';
  return null;
}
export const panOf = g => (g && g.length >= 12 ? String(g).toUpperCase().slice(2, 12) : null);
export const ifscOk = v => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(v || '').toUpperCase().trim());
export const pinOk = v => /^[1-9][0-9]{5}$/.test(String(v || '').trim());
export const phoneDigits = v => String(v || '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
export const emailOk = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim());
export const clean = (v, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const cleanMulti = (v, max = 1000) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);

/* ============================== http ============================== */
export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
export async function readBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}
export const query = req => new URL(req.url, 'http://x').searchParams;
export const clientIp = req => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
export function route(fn) {
  return async (req, res) => {
    try { await ensureSchema(); await fn(req, res); }
    catch (e) { console.error(e); send(res, e.status || 500, { error: e.message || 'Server error' }); }
  };
}
export function fail(status, message) { const e = new Error(message); e.status = status; return e; }
export async function needUser(req, { edit = false, admin = false, broker = false } = {}) {
  const me = await currentUser(req);
  if (!me) throw fail(401, 'Please sign in');
  if ((me.role === 'broker' || me.role === 'fieldvisit') && !broker) throw fail(403, 'Not available for this account');
  if (admin && !isAdmin(me)) throw fail(403, 'Admins only');
  if (edit && !canEdit(me)) throw fail(403, 'You have view-only access');
  return me;
}
// Public forms: at most `max` submissions from one address per hour.
export async function rateLimit(table, ip, max = 15) {
  if (!ip) return;
  const sql = getSql();
  const rows = table === 'crm_kyc'
    ? await sql`SELECT COUNT(*)::int AS n FROM crm_kyc WHERE ip = ${ip} AND created_at > now() - interval '1 hour'`
    : await sql`SELECT COUNT(*)::int AS n FROM crm_feedback WHERE ip = ${ip} AND created_at > now() - interval '1 hour'`;
  if (rows[0].n >= max) throw fail(429, 'Too many submissions from this network. Please try again in an hour.');
}
