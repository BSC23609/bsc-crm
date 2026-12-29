// Sends the ledger-form link to a customer by email (from info@bharatsteels.in) and WhatsApp (WATI).
// Same settings names the other group apps use (Vercel → Environment Variables):
//   SMTP_HOST (smtp.office365.com), SMTP_PORT (587), SMTP_USER, SMTP_PASS, SMTP_FROM (info@bharatsteels.in), SMTP_FROM_NAME
//   WATI_BASE_URL, WATI_TOKEN, WATI_KYC_TEMPLATE (default bsc_ledger_form_8)
import nodemailer from 'nodemailer';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { BSC_MARK } from './_logo.js';
import { loadConfig, getSql } from './_lib.js';

// WhatsApp template names: Admin → WATI override > Vercel env var > default
export const TEMPLATES = {
  ar: ['WATI_AR_TEMPLATE', 'bsc_payment_reminder', 'Payment reminder (Receivables) — text only, used until the PDF one is approved', '{{company}} {{amount}} {{bills}}'],
  arimg: ['WATI_AR_IMG_TEMPLATE', 'bsc_overdue_statement_image1', 'Payment reminder with statement picture (Image header) — sent first', 'header {{statement}} (image) · body {{company}} {{amount}} {{bills}} · sample image: /s/sample.png'],
  arduimg: ['WATI_AR_DUE_IMG_TEMPLATE', 'bsc_payment_due_image', 'Payment reminder when nothing is overdue yet — with statement picture (Image header), sent first', 'header {{statement}} (image) · body {{company}} {{amount}} {{bills}} {{due}} · sample image: /s/sample.png'],
  ardue: ['WATI_AR_DUE_TEMPLATE', 'bsc_payment_due', 'Payment reminder when nothing is overdue yet (bills due today / later) — text only', '{{company}} {{amount}} {{bills}} {{due}} {{link}}'],
  arpdf: ['WATI_AR_PDF_TEMPLATE', 'bsc_payment_statement', 'Payment reminder with PDF statement (Document header)', 'header {{statement}} · body {{company}} {{amount}} {{bills}}'],
  feedback: ['WATI_FEEDBACK_TEMPLATE', 'bsc_feedback_request', 'Feedback request', '{{company}} {{invoice}} {{link}}'],
  enq: ['WATI_ENQ_TEMPLATE', 'bsc_enquiry_assigned', 'Enquiry assigned / transferred (to staff)', '{{name}} {{ref}} {{company}} {{details}} {{by}}'],
  followup: ['WATI_FOLLOWUP_TEMPLATE', 'bsc_followup_reminder', 'Follow-up reminder (to staff)', '{{name}} {{customer}} {{task}} {{time}}'],
  lead: ['WATI_LEAD_TEMPLATE', 'bsc_lead_assigned', 'New WhatsApp lead (to staff)', '{{name}} {{lead}} {{phone}} {{message}}'],
  quotepdf: ['WATI_QUOTE_PDF_TEMPLATE', 'bsc_quotation_pdf', 'Quotation to customer with the PDF attached (Document header) — sent first', 'header {{quotation}} (document) · body {{name}} {{ref}} {{total}} {{valid}} · sample document: /q/sample.pdf'],
  pipdf: ['WATI_PROFORMA_PDF_TEMPLATE', 'bsc_proforma_pdf', 'Proforma invoice to customer with the PDF attached (Document header)', 'header {{proforma}} (document) · body {{name}} {{ref}} {{total}} {{valid}} · sample document: /q/sample-pi.pdf'],
  quote: ['WATI_QUOTE_TEMPLATE', 'bsc_quotation', 'Quotation to customer with a link (used only if the PDF template is not approved)', '{{name}} {{ref}} {{total}} {{valid}} {{link}}'],
  custregret: ['WATI_CUSTOMER_REGRET_TEMPLATE', 'bsc_customer_regret', 'Regret to the customer (when an enquiry is regretted)', '{{name}} {{ref}} {{reason}}  — e.g. Dear {{name}}, thank you for your enquiry {{ref}}. We regret that we are unable to offer for it at present, as {{reason}}. We look forward to serving you in the future. – Bharat Steel (Chennai) Pvt. Ltd.'],
  regret: ['WATI_REGRET_TEMPLATE', 'bsc_enquiry_regret', 'Enquiry regretted (to the person who gave it)', '{{name}} {{ref}} {{company}} {{reason}} {{by}}'],
  kyc: ['WATI_KYC_TEMPLATE', 'bsc_ledger_form_8', 'Ledger form link', '(existing template)']
};
let _tc = null, _tcAt = 0;
// WATI answers result:true + validWhatsAppNumber:false when the number has no WhatsApp account
export function waWhy(d, text, to) {
  // WATI also raises validWhatsAppNumber:false for template problems (not approved / wrong name / variables), opted-out
  // contacts etc., so always show WATI's own words instead of guessing "not on WhatsApp".
  const said = (d && (d.info || d.message || d.error)) || String(text || '').slice(0, 200);
  if (d && d.validWhatsAppNumber === false)
    return `WATI could not deliver to +${to} (WATI flagged the number as invalid${said && !/^\{/.test(said) ? ': ' + said : ''}). If the number is on WhatsApp, check the template is Approved in WATI and the contact is not opted out. WATI reply: ${String(text || '').slice(0, 200)}`;
  return said;
}
export async function tplName(key) {
  const [envKey, def] = TEMPLATES[key];
  if (!_tc || Date.now() - _tcAt > 60000) { try { _tc = (await loadConfig()).watiTemplates || {}; } catch { _tc = {}; } _tcAt = Date.now(); }
  return String(_tc[key] || '').trim() || env(envKey) || def;
}
export function tplReset() { _tc = null; }

const env = (k, d = '') => String(process.env[k] ?? d).trim().replace(/^['"]|['"]$/g, '').trim();
const smtpReady = () => !!(env('SMTP_HOST') && env('SMTP_USER') && env('SMTP_PASS'));
export const graphReady = () => !!(env('MS_TENANT_ID') && env('MS_CLIENT_ID') && env('MS_CLIENT_SECRET'));
export const emailReady = () => smtpReady() || graphReady();
export const whatsappReady = () => !!(watiBase() && env('WATI_TOKEN'));
// Links sent to customers always use the official address, whichever address staff opened the CRM on.
export const appUrl = () => {
  const u = env('APP_URL').replace(/\/+$/, '');
  return u && !/\.vercel\.app$/i.test(u) ? u : 'https://crm.bharatsteels.in';   // never hand customers a *.vercel.app address
};

export function watiBase() {
  let b = env('WATI_BASE_URL').replace(/\/+$/, '');
  for (const t of ['/api/v1/sendTemplateMessage', '/api/v1', '/api/v2']) if (b.endsWith(t)) b = b.slice(0, -t.length);
  return b;
}
// A picture / document a customer sent on WhatsApp: WATI's webhook gives a link (…/showFile?fileName=data/images/x.jpg) that
// needs our WATI token; fetch it through the API (getMedia), else the link itself.
export async function watiMedia(ref) {
  const token = env('WATI_TOKEN');
  if (!watiBase() || !token) throw new Error('WATI is not set up (WATI_BASE_URL / WATI_TOKEN)');
  const auth = /^bearer /i.test(token) ? token : `Bearer ${token}`;
  let fileName = null, isUrl = false;
  try { const u = new URL(ref); isUrl = true; fileName = u.searchParams.get('fileName'); } catch { fileName = String(ref || ''); }
  const tries = [...(fileName ? [`${watiBase()}/api/v1/getMedia?fileName=${encodeURIComponent(fileName)}`] : []), ...(isUrl ? [ref] : [])];
  let why = 'no media link';
  for (const url of tries) {
    try {
      const r = await fetch(url, { headers: { Authorization: auth, 'User-Agent': 'Mozilla/5.0 (compatible; BSC-CRM/1.0)' }, signal: AbortSignal.timeout(30000) });
      const type = (r.headers.get('content-type') || '').split(';')[0].trim();
      if (!r.ok || /json|html/.test(type)) { why = `WATI HTTP ${r.status}`; continue; }
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length) { why = 'empty file'; continue; }
      return { buf, type: type || 'application/octet-stream', name: (fileName || '').split('/').pop() || 'whatsapp-file' };
    } catch (e) { why = e.message; }
  }
  throw new Error('Could not download the file from WATI: ' + why);
}
export function waNumber(raw) {
  // SAP fields often hold several numbers ("98401 81909, 9840067170, 044-42107549"): use the first Indian mobile.
  const parts = String(raw || '').split(/[,;/|]|\s{2,}|\bor\b|&/i).map(p => p.replace(/\D/g, '')).filter(Boolean);
  for (let d of parts.length ? parts : ['']) {
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 10 && /^[6-9]/.test(d)) return '91' + d;
  }
  const all = String(raw || '').replace(/\D/g, '');   // a single number written with odd separators
  if (all.length === 10 && /^[6-9]/.test(all)) return '91' + all;
  if (all.length === 12 && /^91[6-9]/.test(all)) return all;
  return null;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function sendKycEmail({ to, name, company, url, logoUrl }) {
  if (!emailReady()) return { ok: false, message: 'Email is not set up (SMTP_* or MS_* settings)' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(to || ''))) return { ok: false, message: 'No valid email address' };
  const qr = await qrPng(url, 420);
  const hello = name ? `Dear ${esc(name)},` : 'Dear Sir / Madam,';
  const html = `<!doctype html><html><body style="margin:0;background:#F4F6F8;font-family:Arial,Helvetica,sans-serif;color:#1E1D1D">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:24px 0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
  <tr><td style="height:6px;background:#0A2B66"></td></tr>
  <tr><td style="padding:22px 28px 6px"><img src="${esc(logoUrl)}" alt="Bharat Steel (Chennai) Pvt. Ltd." height="44" style="display:block;height:44px"></td></tr>
  <tr><td style="padding:10px 28px 0;font-size:15px;line-height:1.55">
    <p style="margin:0 0 12px">${hello}</p>
    <p style="margin:0 0 12px">Thank you for choosing Bharat Steel (Chennai) Pvt. Ltd. To open${company ? ` the customer ledger for <b>${esc(company)}</b>` : ' your customer ledger'} in our system, please fill in the Ledger Creation Data Sheet using the button or QR code below. It takes about 5 minutes.</p>
    <p style="margin:0 0 6px">Please keep these ready to upload:</p>
    <ul style="margin:0 0 16px;padding-left:20px"><li>GST certificate (billing address, and shipping address if different)</li><li>Cancelled cheque</li></ul>
  </td></tr>
  <tr><td align="center" style="padding:4px 28px 8px">
    <a href="${esc(url)}" style="display:inline-block;background:#0A2B66;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:13px 30px;border-radius:8px">Fill the ledger form</a>
  </td></tr>
  <tr><td align="center" style="padding:14px 28px 4px"><img src="cid:kycqr" alt="QR code for the ledger form" width="180" height="180" style="display:block;width:180px;height:180px"></td></tr>
  <tr><td align="center" style="padding:0 28px 18px;font-size:12px;color:#5b6475">Scan with your phone camera to open the form.<br>Or open: <a href="${esc(url)}" style="color:#01578C;word-break:break-all">${esc(url)}</a></td></tr>
  <tr><td style="padding:0 28px 24px;font-size:14px;line-height:1.5">For any help, reply to this email or WhatsApp us at <a href="https://wa.me/919500680093" style="color:#01578C">+91 95006 80093</a>.<br><br>Regards,<br><b>Bharat Steel (Chennai) Pvt. Ltd.</b></td></tr>
  <tr><td style="background:#F4F6F8;padding:14px 28px;font-size:11.5px;color:#5b6475;line-height:1.5">No.147, Survey No. 133, Thirunilai Village, Ponneri Taluk, Chennai - 600103 · 044 6791 7800 · info@bharatsteels.in · www.bharatsteels.in</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${name ? 'Dear ' + name : 'Dear Sir / Madam'},\n\nTo open${company ? ' the customer ledger for ' + company : ' your customer ledger'} with Bharat Steel (Chennai) Pvt. Ltd., please fill in the Ledger Creation Data Sheet:\n${url}\n\nKeep your GST certificate and a cancelled cheque ready to upload.\n\nRegards,\nBharat Steel (Chennai) Pvt. Ltd.\n044 6791 7800 · info@bharatsteels.in`;
  try {
    const t = mailer();
    const from = env('SMTP_FROM', 'info@bharatsteels.in');
    await t.sendMail({ from: { name: env('SMTP_FROM_NAME', 'Bharat Steel (Chennai) Pvt. Ltd.'), address: from }, replyTo: from, to,
      subject: `Ledger creation form – Bharat Steel (Chennai) Pvt. Ltd.${company ? ' | ' + company : ''}`, text, html,
      attachments: [{ filename: 'ledger-form-qr.png', content: qr, cid: 'kycqr', contentType: 'image/png' }] });
    return { ok: true, message: 'Email sent to ' + to };
  } catch (e) {
    const hint = /535|auth/i.test(e.message) && !/Mail\.Send/.test(e.message) ? ' (check SMTP_USER / SMTP_PASS, and that SMTP AUTH is allowed for this mailbox in Microsoft 365)' : '';
    return { ok: false, message: 'Email failed: ' + String(e.message).slice(0, 300) + hint };
  }
}

// WhatsApp template "bsc_ledger_form_8" (approved in WATI):
//   Header  Image — the standard ledger-form QR (public/img/ledger-form-qr.png, uploaded once in WATI)
//   Body    Dear {{name}}, ... ledger for {{company}} ...
//   Button  Visit website, static  https://crm.bharatsteels.in/kyc
export async function sendKycWhatsApp(o) {
  const r = await sendKycWhatsApp0(o);
  await logMsg({ via: 'whatsapp', kind: 'Ledger form', to: waNumber(o.phone) ? '+' + waNumber(o.phone) : o.phone, subject: env('WATI_KYC_TEMPLATE', 'bsc_ledger_form_8') + (o.company ? ' · ' + o.company : ''), ok: r.ok, detail: r.ok ? '' : r.message, ext_id: r.ext_id });
  return r;
}
async function sendKycWhatsApp0({ phone, name, company }) {
  if (!whatsappReady()) return { ok: false, message: 'WhatsApp is not set up (WATI_* settings)' };
  const to = waNumber(phone);
  if (!to) return { ok: false, message: 'No valid mobile number' };
  const token = env('WATI_TOKEN');
  try {
    const r = await fetch(`${watiBase()}/api/v1/sendTemplateMessage?whatsappNumber=${to}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; BSC-CRM/1.0)',
                 Authorization: /^bearer /i.test(token) ? token : `Bearer ${token}` },
      body: JSON.stringify({ template_name: await tplName('kyc'), broadcast_name: 'CRM_Ledger_form',
        parameters: [{ name: 'name', value: name || 'Sir / Madam' }, { name: 'company', value: company || 'your company' }] }),
      signal: AbortSignal.timeout(15000)
    });
    const text = await r.text();
    let d = {}; try { d = JSON.parse(text); } catch { /* not json */ }
    if (!r.ok) return { ok: false, message: `WhatsApp failed: WATI HTTP ${r.status}${r.status === 401 ? ' (WATI_TOKEN wrong or expired)' : ''} ${text.slice(0, 120)}` };
    if (d.result === false || d.result === 'false')
      return { ok: false, message: 'WhatsApp failed: ' + waWhy(d, text, to) };
    const rc = (d.receivers || [])[0] || {};
    return { ok: true, message: 'WhatsApp sent to +' + to, ext_id: String(rc.localMessageId || d.localMessageId || d.id || d.messageId || '') || null };
  } catch (e) { return { ok: false, message: 'WhatsApp failed: ' + e.message }; }
}

// QR code with the BSC mark in the centre. Error correction H (30%) keeps it scannable with the centre covered.
export async function qrPng(url, size = 600) {
  const qr = await QRCode.toBuffer(url, { errorCorrectionLevel: 'H', width: size, margin: 2, color: { dark: '#0A2B66', light: '#FFFFFF' } });
  const badge = Math.round(size * 0.26), mark = Math.round(badge * 0.86);
  const plate = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${badge}" height="${badge}"><circle cx="${badge / 2}" cy="${badge / 2}" r="${badge / 2}" fill="#fff"/></svg>`);
  const logo = await sharp(BSC_MARK).resize(mark, mark, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } }).png().toBuffer();
  const at = v => Math.round((size - v) / 2);
  return sharp(qr).composite([{ input: plate, left: at(badge), top: at(badge) }, { input: logo, left: at(mark), top: at(mark) }]).png().toBuffer();
}

// Password-reset code by WhatsApp: WATI template otp_password2 (the one the group portal uses), {{1}} = the code.
export async function sendOtpWhatsApp(phone, code) {
  const r = await sendOtpWhatsApp0(phone, code);
  await logMsg({ via: 'whatsapp', kind: 'Login code', to: waNumber(phone) ? '+' + waNumber(phone) : phone, subject: 'login code (not shown)', ok: r.ok, detail: r.ok ? '' : r.message });
  return r;
}
async function sendOtpWhatsApp0(phone, code) {
  if (!whatsappReady()) return { ok: false, message: 'WhatsApp is not set up' };
  const to = waNumber(phone);
  if (!to) return { ok: false, message: 'No valid mobile number on this account' };
  const token = env('WATI_TOKEN');
  try {
    const r = await fetch(`${watiBase()}/api/v1/sendTemplateMessage?whatsappNumber=${to}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; BSC-CRM/1.0)',
                 Authorization: /^bearer /i.test(token) ? token : `Bearer ${token}` },
      body: JSON.stringify({ template_name: env('WATI_OTP_TEMPLATE', 'otp_password2'), broadcast_name: 'CRM_Password_reset', parameters: [{ name: '1', value: code }] }),
      signal: AbortSignal.timeout(15000)
    });
    const text = await r.text(); let d = {}; try { d = JSON.parse(text); } catch { /* not json */ }
    if (!r.ok || d.result === false || d.result === 'false' || d.validWhatsAppNumber === false)
      return { ok: false, message: 'Could not send the WhatsApp code: ' + (d.validWhatsAppNumber === false ? waWhy(d, '', to) : (d.info || d.message || `WATI HTTP ${r.status}`)) };
    return { ok: true };
  } catch (e) { return { ok: false, message: 'Could not send the WhatsApp code: ' + e.message }; }
}

/* ---------------- Payment reminders (Receivables tab) ---------------- */
// WhatsApp template (create + get approved in WATI, category Utility), name in WATI_AR_TEMPLATE (default bsc_payment_reminder):
//   Body: Dear {{company}}, this is a gentle reminder from Bharat Steel (Chennai) Pvt. Ltd. An amount of {{amount}} is overdue
//         in your account with us against {{bills}} bill(s) past the due date. Kindly arrange the payment at the earliest.
//         Please ignore this message if already paid. For queries call 044 6791 7800.
// Only overdue bills (unpaid and past the due date) are included; g.amount is the overdue total.
// The template as WATI has it (cached 10 min): its {{variables}}, header first then body, so our values can be matched
// to whatever names (or numbers {{1}} {{2}}) the template was created with.
const _tpl = new Map(); let _tplList = null, _tplAt = 0;
export async function watiTplList(fresh = false) {
  if (!fresh && _tplList && Date.now() - _tplAt < 600000) return _tplList;
  const token = env('WATI_TOKEN'), all = [];
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(`${watiBase()}/api/v1/getMessageTemplates?pageSize=100&pageNumber=${page}`, {
      headers: { Accept: 'application/json', Authorization: /^bearer /i.test(token) ? token : `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) break;
    const list = (await r.json()).messageTemplates || [];
    all.push(...list); if (list.length < 100) break;
  }
  if (all.length) { _tplList = all; _tplAt = Date.now(); }
  return all;
}
// the template WATI has under this name — or, when the name was typed slightly differently, the one approved template
// that starts the same way (e.g. "bsc_overdue_statement_image" vs "bsc_overdue_statement_img")
export async function watiTplVars(name) {
  const hit = _tpl.get(name); if (hit && Date.now() - hit.at < 600000) return hit.v;
  let v = null;
  try {
    let list = await watiTplList();
    let t = list.find(x => x.elementName === name);
    if (!t) { list = await watiTplList(true); t = list.find(x => x.elementName === name); }   // template created after the list was cached
    if (!t && name.length >= 12) {
      // a renamed copy of OUR template (e.g. "…_image1" for "…_image") — never a different, shorter template such as bsc_payment_due for bsc_payment_due_image
      const ok = list.filter(x => /approved/i.test(String(x.status || '')) && String(x.elementName || '').length >= name.length);
      for (let n = name.length - 1; n >= 12 && !t; n--) { const c = ok.filter(x => String(x.elementName || '').startsWith(name.slice(0, n))); if (c.length === 1) t = c[0]; else if (c.length > 1) break; }
    }
    if (t) {
      const names = txt => [...String(txt || '').matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)].map(m => m[1]);
      const head = names(JSON.stringify(t.header || '')), body = names(t.bodyOriginal || t.body || '');
      const all = [...new Set([...head, ...body, ...(t.customParams || []).map(c => c.paramName).filter(Boolean)])];
      v = { name: t.elementName, status: String(t.status || ''), vars: all };
    }
  } catch { /* use our names as they are */ }
  _tpl.set(name, { at: v ? Date.now() : Date.now() - 540000, v }); return v;   // a miss is retried after a minute
}
// our values under the template's own variable names: same names → as they are; otherwise in order (header, then body)
async function fitParams(template, params) {
  const ours = Object.entries(params).map(([name, value]) => ({ name, value: String(value) }));
  const info = await watiTplVars(template);
  if (!info || !info.vars.length) return ours;
  if (info.vars.every(n => n in params)) return info.vars.map(n => ({ name: n, value: String(params[n] ?? '') || '-' }));
  return info.vars.map((n, i) => ({ name: n, value: (n in params ? String(params[n]) : (ours[i]?.value ?? '')) || '-' }));   // never blank: WATI refuses blank text
}
// Delivery log (Dec 2026): every WhatsApp template and email the CRM sends. WhatsApp rows are moved on to delivered / read / failed by
// WATI's status webhook; email rows to "bounced" when an Undeliverable report comes back to the mailbox (see _mail.js).
const KIND = { crm_quote: 'Quotation / Proforma', crm_ar: 'Payment reminder', crm_kyc: 'Ledger form', crm_fb: 'Feedback', crm_regret: 'Regret alert (staff)', crm_regretc: 'Regret to customer', crm_lead: 'Lead transfer / alert', crm_enq: 'Enquiry transfer / assigned', crm_fu: 'Follow-up reminder', crm_otp: 'Login code', crm: 'Other' };
export async function logMsg(r) {
  try {
    await getSql()`INSERT INTO crm_msg_log (via, kind, to_addr, subject, ok, status, status_at, detail, ext_id)
      VALUES (${r.via}, ${r.kind || null}, ${String(r.to || '').slice(0, 300)}, ${String(r.subject || '').slice(0, 300)}, ${!!r.ok}, ${r.ok ? 'sent' : 'failed'}, now(),
        ${String(r.detail || '').slice(0, 500)}, ${r.ext_id || null})`;
  } catch { /* logging never blocks sending */ }
}
const subjKind = s => /quotation|proforma/i.test(s) ? 'Quotation' : /reminder|outstanding|overdue|statement/i.test(s) ? 'Payment reminder' : /ledger/i.test(s) ? 'Ledger form'
  : /feedback/i.test(s) ? 'Feedback' : /regret/i.test(s) ? 'Enquiry regret' : /lead|enquiry/i.test(s) ? 'Lead / enquiry' : 'Other';

export async function watiTemplate(phone, template, params, tag = 'crm', opt = {}) {
  const res = await watiTemplate0(phone, template, params, tag);
  if (opt.noLogFail && !res.ok) return res;   // a first try that has a fallback: only the final outcome goes in the delivery log
  const what = Object.entries(params || {}).filter(([k, v]) => v != null && v !== '' && !/link|statement|quotation|proforma|url/i.test(k)).slice(0, 5).map(([k, v]) => `${k}: ${String(v).slice(0, 60)}`).join(' · ');
  await logMsg({ via: 'whatsapp', kind: KIND[tag] || KIND[String(tag).replace(/_.*$/, '')] || tag, to: waNumber(phone) ? '+' + waNumber(phone) : phone,
    subject: ((await watiTplVars(template).catch(() => null))?.name || template) + (what ? ' — ' + what : ''),
    ok: res.ok, detail: res.ok ? (res.unconfirmed ? 'WATI accepted it but could not confirm the number yet — wait for Delivered / Failed' : '') : res.message, ext_id: res.ext_id });
  return res;
}
// WATI → Campaigns: one stable name per app + message kind (e.g. CRM_Payment_reminder), so searching "CRM_" lists everything the CRM sent
const crmBroadcast = tag => 'CRM_' + String(KIND[tag] || KIND[String(tag).replace(/_.*$/, '')] || String(tag).replace(/^crm_?/i, '') || 'Message').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
async function watiTemplate0(phone, template, params, tag = 'crm') {
  if (!whatsappReady()) return { ok: false, message: 'WhatsApp is not set up (WATI_* settings)' };
  const to = waNumber(phone);
  if (!to) return { ok: false, message: 'No valid mobile number' };
  const token = env('WATI_TOKEN');
  try {
    const r = await fetch(`${watiBase()}/api/v1/sendTemplateMessage?whatsappNumber=${to}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; BSC-CRM/1.0)',
                 Authorization: /^bearer /i.test(token) ? token : `Bearer ${token}` },
      body: JSON.stringify({ template_name: (await watiTplVars(template))?.name || template, broadcast_name: crmBroadcast(tag), parameters: await fitParams(template, params) }),
      signal: AbortSignal.timeout(15000)
    });
    const text = await r.text(); let d = {}; try { d = JSON.parse(text); } catch { /* not json */ }
    const tinfo = async () => { const i = await watiTplVars(template); return i ? ` [template "${i.name}" is ${i.status || 'unknown status'} in WATI, variables: ${i.vars.join(', ') || 'none'}]` : ` [template "${template}" not found in WATI]`; };
    if (!r.ok) return { ok: false, message: `WhatsApp failed: WATI HTTP ${r.status}${r.status === 401 ? ' (WATI_TOKEN wrong or expired)' : ''} ${text.slice(0, 120)}${await tinfo()}` };
    if (d.result === false || d.result === 'false') return { ok: false, message: 'WhatsApp failed: ' + waWhy(d, text, to) + (await tinfo()) };
    // result:true with validWhatsAppNumber:false = WATI took the message but could not confirm the number yet (common for a contact it has
    // not messaged before). Not a failure: the delivery log shows Delivered / Failed when WATI reports back — and re-sending would duplicate it.
    if (d.validWhatsAppNumber === false) { const rc0 = (d.receivers || [])[0] || {};
      return { ok: true, unconfirmed: true, message: `WhatsApp sent to +${to} (WATI could not confirm the number yet — see the Delivery log for Delivered / Failed)`,
        ext_id: String(rc0.localMessageId || d.localMessageId || d.id || d.messageId || '') || null }; }
    const rc = (d.receivers || [])[0] || {};
    return { ok: true, message: 'WhatsApp sent to +' + to, ext_id: String(rc.localMessageId || d.localMessageId || d.id || d.messageId || '') || null };
  } catch (e) { return { ok: false, message: 'WhatsApp failed: ' + e.message }; }
}
const inr = v => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN');
// a date column can arrive as a JS Date (shown as "Thu Dec 10 2026 00:00:00 GMT+0000…") — read it in IST
const dmy = s => { const v = s instanceof Date ? new Date(s.getTime() + 330 * 6e4).toISOString() : String(s || ''); const d = v.slice(0, 10).split('-'); return d.length === 3 && /^\d{4}$/.test(d[0]) ? `${d[2]}-${d[1]}-${d[0]}` : v; };
let _tx = null;
function smtp() {
  if (_tx) return _tx;
  const port = Number(env('SMTP_PORT', '587'));
  _tx = nodemailer.createTransport({ host: env('SMTP_HOST'), port, secure: port === 465, requireTLS: port !== 465 && env('SMTP_REQUIRE_TLS', '1') !== '0', pool: true, maxConnections: 2,
    auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') }, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 });
  return _tx;
}
// Microsoft Graph sendMail from the info@ mailbox (needs the Mail.Send application permission on the Microsoft 365 app)
let _gtok = null;
async function graphToken() {
  if (!_gtok || _gtok.exp < Date.now() + 60000) {
    const r = await fetch(`https://login.microsoftonline.com/${env('MS_TENANT_ID')}/oauth2/v2.0/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env('MS_CLIENT_ID'), client_secret: env('MS_CLIENT_SECRET'), scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Microsoft sign-in failed: ' + String(d.error_description || d.error || r.status).split('\r')[0]);
    _gtok = { v: d.access_token, exp: Date.now() + (d.expires_in || 3000) * 1000 };
  }
  return _gtok.v;
}
const gList = v => (Array.isArray(v) ? v : String(v || '').split(/[;,]+/)).map(x => typeof x === 'string' ? x.trim() : x?.address).filter(Boolean).map(address => ({ emailAddress: { address } }));
const gFail = async (r, what) => {
  const d = await r.json().catch(() => ({}));
  const why = d.error?.message || r.status;
  return new Error(r.status === 403 ? `Microsoft 365 refused (${why}) — give the CRM app the Mail.Send permission in Azure` : `Microsoft 365 ${what} failed: ${why}`);
};
// Reply inside the customer's own mail thread (same conversation in Outlook and in their inbox, original quoted below)
async function graphReply(graphId, m, fromBox = null) {
  const tok = await graphToken();
  const box = encodeURIComponent(fromBox || env('MAIL_MAILBOX') || env('SMTP_FROM', 'info@bharatsteels.in'));
  const H = { Authorization: 'Bearer ' + tok, 'content-type': 'application/json' };
  // Reply ALL: everyone the customer had on their mail (To and Cc) stays copied — the customer's colleagues, a consultant, our own staff
  let r = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${encodeURIComponent(graphId)}/createReplyAll`, { method: 'POST', headers: H, body: '{}', signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw await gFail(r, 'reply');
  const draft = await r.json();
  const me = decodeURIComponent(box).toLowerCase(), addr = x => String(x?.emailAddress?.address || x || '').trim().toLowerCase();
  const to = gList(m.to), toSet = new Set(to.map(addr));
  const seen = new Set([...toSet, me, String(env('MAIL_MAILBOX') || env('SMTP_FROM', 'info@bharatsteels.in')).toLowerCase()]), cc = [];
  for (const x of [...gList(m.cc), ...(draft.toRecipients || []), ...(draft.ccRecipients || [])]) {
    const a = addr(x); if (!a || seen.has(a) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) continue;
    seen.add(a); cc.push({ emailAddress: { address: a, ...(x?.emailAddress?.name ? { name: x.emailAddress.name } : {}) } });
  }
  const quoted = draft.body?.contentType === 'html' ? draft.body.content : `<pre>${esc(draft.body?.content || '')}</pre>`;
  r = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${encodeURIComponent(draft.id)}`, { method: 'PATCH', headers: H, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ toRecipients: to, ccRecipients: cc.slice(0, 30), ...(m.subject ? { subject: m.subject } : {}), body: { contentType: 'HTML', content: m.html + '<br>' + quoted } }) });
  if (!r.ok) throw await gFail(r, 'reply');
  for (const a of m.attachments || []) {
    r = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${encodeURIComponent(draft.id)}/attachments`, { method: 'POST', headers: H, signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.filename, contentType: a.contentType || 'application/octet-stream',
        contentBytes: Buffer.from(a.content).toString('base64'), ...(a.cid ? { contentId: a.cid, isInline: true } : {}) }) });
    if (!r.ok) throw await gFail(r, 'attachment');
  }
  r = await fetch(`https://graph.microsoft.com/v1.0/users/${box}/messages/${encodeURIComponent(draft.id)}/send`, { method: 'POST', headers: H, signal: AbortSignal.timeout(30000) });
  if (!(r.status === 202 || r.ok)) throw await gFail(r, 'send');
  return cc.slice(0, 30).map(addr);
}
const ccNote = c => c && c.length ? ` (cc: ${c.join(', ')})` : '';
export async function graphSend(m) {
  await graphToken();
  const list = v => (Array.isArray(v) ? v : String(v || '').split(/[;,]+/)).map(x => typeof x === 'string' ? x.trim() : x?.address).filter(Boolean).map(address => ({ emailAddress: { address } }));
  const box = m.box || env('MAIL_MAILBOX') || (typeof m.from === 'object' ? m.from.address : m.from) || env('SMTP_FROM', 'info@bharatsteels.in');
  const message = { subject: m.subject || '', body: m.html ? { contentType: 'HTML', content: m.html } : { contentType: 'Text', content: m.text || '' },
    toRecipients: list(m.to), ccRecipients: list(m.cc), replyTo: list(m.replyTo),
    attachments: (m.attachments || []).map(a => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.filename, contentType: a.contentType || 'application/octet-stream',
      contentBytes: Buffer.from(a.content).toString('base64'), ...(a.cid ? { isInline: true, contentId: a.cid } : {}) })) };
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(box)}/sendMail`, { method: 'POST',
    headers: { Authorization: 'Bearer ' + _gtok.v, 'content-type': 'application/json' }, body: JSON.stringify({ message, saveToSentItems: true }), signal: AbortSignal.timeout(30000) });
  if (r.status === 202 || r.ok) return;
  throw await gFail(r, 'send');
}
// every customer mail goes through here: SMTP when it works, else Graph
// every mail through here is written to the delivery log (sendThreaded logs its own, so it calls mailer(true))
function mailer(nolog = false) {
  return { sendMail: async m => {
    if (nolog) return mailer0(m);
    const to = [m.to, m.cc].flat().filter(Boolean).map(x => typeof x === 'string' ? x : x.address).join(', ');
    try { const r = await mailer0(m); await logMsg({ via: 'email', kind: subjKind(m.subject || ''), to, subject: m.subject, ok: true }); return r; }
    catch (e) { await logMsg({ via: 'email', kind: subjKind(m.subject || ''), to, subject: m.subject, ok: false, detail: e.message }); throw e; }
  } };
}
async function mailer0(m) {
  {
    let smtpErr = null;
    if (smtpReady()) { try { return await smtp().sendMail(m); } catch (e) { smtpErr = e; _tx = null; } }
    if (graphReady()) {
      try { return await graphSend(m); }
      catch (e) { throw new Error(smtpErr ? `SMTP: ${String(smtpErr.message).slice(0, 120)} · ${e.message}` : e.message); }
    }
    throw smtpErr || new Error('Email is not set up');
  }
}
// Regret / any plain staff-written mail to a customer, from the info@ mailbox
// thread: { id (internetMessageId), graph_id } of the customer's mail — the regret then goes as a reply in that same mail thread
export async function sendPlainEmail({ to, cc, subject, text, replyTo, thread, kind = 'Regret to customer' }) {
  if (!emailReady()) return { ok: false, message: 'Email is not set up (SMTP_* or MS_* settings)' };
  const list = String(to || '').split(/[;,\s]+/).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 10);
  if (!list.length) return { ok: false, message: 'No valid email address' };
  const ccl = String(cc || '').split(/[;,\s]+/).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 10);
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1E1D1D">${esc(text).replace(/\n/g, '<br>')}</div>`;
  return sendThreaded({ list, ccl, subject, text, html, replyTo, thread, kind });
}
// Send as a reply in the customer's own mail thread when we know their mail (Outlook reply via Microsoft 365,
// else SMTP with In-Reply-To / References); a normal new mail otherwise.
async function sendThreaded(o) {
  const r = await sendThreaded0(o);
  // kind from the caller (a quote or regret sent in the customer's thread has their subject, e.g. "Re: RFQ …", so the subject alone can't tell)
  await logMsg({ via: 'email', kind: o.kind || subjKind(o.subject || ''), to: [...(o.list || []), ...(o.ccl || [])].join(', '), subject: o.subject + (o.logRef && !String(o.subject).includes(o.logRef) ? ` · ${o.logRef}` : ''), ok: r.ok, detail: r.ok ? (r.threaded ? 'in the customer\'s mail thread' : '') : r.message });
  return r;
}
async function sendThreaded0({ list, ccl = [], subject, text, html, replyTo, thread, attachments = [], fromBox = null }) {
  try {
    const from = env('SMTP_FROM', 'info@bharatsteels.in');
    let gErr = null;
    // send as another company mailbox (VB's quotations go from vb@bharatsteels.in): Microsoft 365 only (needs Mail.Send).
    // If that is refused, it still goes from info@ in the same thread, with that mailbox copied and set as the reply-to address.
    if (fromBox && graphReady()) {
      try {
        if (thread?.graph_id) { const c = await graphReply(thread.graph_id, { to: list, cc: ccl, subject, html, attachments }, fromBox); return { ok: true, threaded: true, message: `Replied from ${fromBox} in the same mail thread to ${list.join(', ')}${ccNote(c)}` }; }
        await graphSend({ box: fromBox, to: list, cc: ccl, subject, html, text, attachments });
        return { ok: true, threaded: false, message: `Email sent from ${fromBox} to ${list.join(', ')}` };
      } catch (e) { gErr = e; }
    }
    if (fromBox) {
      const hdr = thread?.id ? { inReplyTo: thread.id, references: thread.id } : {};
      const cc2 = [...new Set([...ccl, fromBox])];
      await mailer(true).sendMail({ from: { name: env('SMTP_FROM_NAME', 'Bharat Steel (Chennai) Pvt. Ltd.'), address: from }, replyTo: fromBox, to: list, cc: cc2, subject, text, html, ...hdr, ...(attachments.length ? { attachments } : {}) });
      return { ok: true, threaded: !!thread?.id, message: `Sent from ${from} (could not send from ${fromBox}${gErr ? ': ' + String(gErr.message).slice(0, 120) : ' — Microsoft 365 sending is not set up'}), ${fromBox} copied, to ${list.join(', ')}` };
    }
    if (thread?.graph_id && graphReady()) {
      try { const c = await graphReply(thread.graph_id, { to: list, cc: ccl, subject, html, attachments }); return { ok: true, threaded: true, message: 'Replied in the same mail thread to ' + list.join(', ') + ccNote(c) }; }
      catch (e) { gErr = e; }
    }
    // SMTP (or Graph sendMail) with In-Reply-To / References, so the customer's mail app still files it in the same thread
    const hdr = thread?.id ? { inReplyTo: thread.id, references: thread.id } : {};
    await mailer(true).sendMail({ from: { name: env('SMTP_FROM_NAME', 'Bharat Steel (Chennai) Pvt. Ltd.'), address: from }, replyTo: replyTo || from, to: list, ...(ccl.length ? { cc: ccl } : {}), subject, text, html, ...hdr,
      ...(attachments.length ? { attachments } : {}) });
    return { ok: true, threaded: !!thread?.id, message: (thread?.id ? 'Sent as a reply to the customer\'s mail, to ' : 'Email sent to ') + list.join(', ') + (gErr ? ` (Outlook thread reply failed: ${String(gErr.message).slice(0, 120)})` : '') };
  } catch (e) {
    _tx = null;
    const hint = /535|auth/i.test(e.message) && !/Mail\.Send/.test(e.message) ? ' (check SMTP_USER / SMTP_PASS)' : '';
    return { ok: false, message: 'Email failed: ' + String(e.message).slice(0, 300) + hint };
  }
}
// g: { company, amount, overdue, bills:[{bill_no,bill_date,due_date,days,amount}] }
const dueWhen = b => b.days === 0 ? 'today' : b.days < 0 ? `in ${-b.days} day${b.days === -1 ? '' : 's'}` : `${b.days} days overdue`;
export function reminderText(g) {
  if (g.mode === 'due') return `Dear ${g.company}, this is a gentle reminder from Bharat Steel (Chennai) Pvt. Ltd. An amount of ${inr(g.amount)} is outstanding in your account with us against ${g.bills.length} bill(s), the first due on ${dmy(g.bills[0]?.due_date)}. Kindly arrange the payment on or before the due date. Please ignore this message if already paid. For queries call 044 6791 7800.`;
  return `Dear ${g.company}, this is a gentle reminder from Bharat Steel (Chennai) Pvt. Ltd. An amount of ${inr(g.amount)} is overdue in your account with us against ${g.bills.length} bill(s) past the due date. Kindly arrange the payment at the earliest. Please ignore this message if already paid. For queries call 044 6791 7800.`;
}
// With a statement link: the statement PICTURE template first (image header {{statement}} = /s/<token>.png),
// then the PDF template (document header), then the text-only reminder — whichever WATI has approved.
export async function sendReminderWhatsApp(phone, g, pdfUrl) {
  const body = { company: g.company, amount: inr(g.amount), bills: g.bills.length };
  // nothing overdue yet: the overdue templates' wording would be wrong, so use the "due" templates —
  // the statement PICTURE one first (same picture as the overdue reminder, titled "Statement of outstanding bills"), else the text one with the link
  if (g.mode === 'due') {
    const due = dmy(g.bills[0]?.due_date), nI = await tplName('arduimg');
    if (pdfUrl) {
      const i = await watiTemplate(phone, nI, { statement: pdfUrl.replace(/\.pdf$/i, '.png'), ...body, due, link: pdfUrl }, 'crm_ar');
      if (i.ok || /flagged the number as invalid|No valid mobile|not set up/.test(i.message || '')) return { ...i, pdf: i.ok, img: i.ok };
      const t = await watiTemplate(phone, await tplName('ardue'), { ...body, due, link: pdfUrl }, 'crm_ar');
      return { ...t, pdf: false, message: t.ok ? `${t.message || 'Sent'} as text with the statement link — WATI refused picture template "${nI}": ${String(i.message || '').replace(/^WhatsApp failed: /, '').slice(0, 110)}` : t.message };
    }
    return watiTemplate(phone, await tplName('ardue'), { ...body, due, link: appUrl() }, 'crm_ar');
  }
  if (pdfUrl) {
    const hard = m => /flagged the number as invalid|No valid mobile|not set up/.test(m || '');
    const nI = await tplName('arimg'), nP = await tplName('arpdf'), why = x => String(x.message || '').replace(/^WhatsApp failed: /, '').slice(0, 110);
    const i = await watiTemplate(phone, nI, { statement: pdfUrl.replace(/\.pdf$/i, '.png'), ...body, due: dmy(g.bills[0]?.due_date), link: pdfUrl }, 'crm_ar');
    if (i.ok || hard(i.message)) return { ...i, pdf: i.ok, img: i.ok };
    const r = await watiTemplate(phone, nP, { statement: pdfUrl, ...body, due: dmy(g.bills[0]?.due_date), link: pdfUrl }, 'crm_ar');
    if (r.ok || hard(r.message)) return { ...r, pdf: r.ok, message: r.ok ? `${r.message} (as PDF — picture template: ${String(i.message || '').replace(/^WhatsApp failed: /, '').slice(0, 80)})` : r.message };
    const t = await watiTemplate(phone, await tplName('ar'), body, 'crm_ar');
    return { ...t, pdf: false, message: t.ok ? `${t.message || 'Sent'} without statement — WATI refused "${nI}": ${why(i)}; and "${nP}": ${why(r)}` : t.message };
  }
  return watiTemplate(phone, await tplName('ar'), body, 'crm_ar');
}
export async function sendReminderEmail(to, g, logoUrl, pdf) {
  if (!emailReady()) return { ok: false, message: 'Email is not set up (SMTP_* or MS_* settings)' };
  const list = String(to || '').split(/[;,\s]+/).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 10);
  if (!list.length) return { ok: false, message: 'No valid email address' };
  const td = (v, r, x = '') => `<td style="padding:6px 8px;border-bottom:1px solid #e3e8f0;${r ? 'text-align:right;' : ''}${x}">${v}</td>`;
  const rows = g.bills.map(b => `<tr>${td(esc(b.bill_no))}${td(esc(dmy(b.bill_date)))}${td(b.inv_total ? inr(b.inv_total) : '-', 1)}${td(b.paid != null ? inr(b.paid) : '-', 1)}${td('<b>' + inr(b.amount) + '</b>', 1)}
    ${td(esc(dmy(b.due_date)))}${td(g.mode === 'due' ? dueWhen(b) : b.days > 0 ? b.days : '-', 1, b.days > 0 ? 'color:#B42318;font-weight:bold' : '')}</tr>`).join('');
  const html = `<!doctype html><html><body style="margin:0;background:#F4F6F8;font-family:Arial,Helvetica,sans-serif;color:#1E1D1D">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:24px 0"><tr><td align="center">
<table role="presentation" width="720" cellpadding="0" cellspacing="0" style="max-width:720px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
  <tr><td style="height:6px;background:#0A2B66"></td></tr>
  <tr><td style="padding:22px 28px 6px"><img src="${esc(logoUrl)}" alt="Bharat Steel (Chennai) Pvt. Ltd." height="44" style="display:block;height:44px"></td></tr>
  <tr><td style="padding:10px 28px 0;font-size:15px;line-height:1.55">
    <p style="margin:0 0 12px">Dear <b>${esc(g.company)}</b>,</p>
    <p style="margin:0 0 12px">This is a gentle reminder that an amount of <b style="color:#B42318">${inr(g.amount)}</b> ${g.mode === 'due' ? 'is outstanding in your account with Bharat Steel (Chennai) Pvt. Ltd. The open bills and their due dates are listed below.' : 'is overdue in your account with Bharat Steel (Chennai) Pvt. Ltd. The bills past their due date are listed below.'}</p>
  </td></tr>
  <tr><td style="padding:4px 28px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;border-collapse:collapse">
    <tr style="background:#0A2B66;color:#ffffff">${[['Invoice no.', 'left'], ['Invoice date', 'left'], ['Invoice amount', 'right'], ['Already paid', 'right'], ['Due amount', 'right'], ['Due date', 'left'], [g.mode === 'due' ? 'Due' : 'Days overdue', 'right']].map(([h, a]) => `<th align="${a}" style="padding:7px 8px">${h}</th>`).join('')}</tr>
    ${rows}
    <tr><td colspan="4" style="padding:8px;font-weight:bold;border-top:2px solid #0A2B66">${g.mode === 'due' ? 'Total outstanding' : 'Total overdue'}</td><td style="padding:8px;text-align:right;font-weight:bold;color:#B42318;border-top:2px solid #0A2B66">${inr(g.amount)}</td><td colspan="2" style="border-top:2px solid #0A2B66"></td></tr>
  </table></td></tr>
  <tr><td style="padding:16px 28px 24px;font-size:14px;line-height:1.55">${g.mode === 'due' ? 'Kindly arrange the payment on or before the due date' : 'Kindly arrange the payment at the earliest'} and share the payment details by reply to this email. Please ignore this reminder if the payment has already been made.<br><br>For any clarification call 044 6791 7800 or WhatsApp <a href="https://wa.me/919500680093" style="color:#01578C">+91 95006 80093</a>.<br><br>Regards,<br><b>Accounts – Bharat Steel (Chennai) Pvt. Ltd.</b></td></tr>
  <tr><td style="background:#F4F6F8;padding:14px 28px;font-size:11.5px;color:#5b6475;line-height:1.5">No.147, Survey No. 133, Thirunilai Village, Ponneri Taluk, Chennai - 600103 · 044 6791 7800 · info@bharatsteels.in · www.bharatsteels.in</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${reminderText(g)}\n\n${g.bills.map(b => `${b.bill_no}  dt ${dmy(b.bill_date)}${b.inv_total ? `  invoice ${inr(b.inv_total)}  paid ${inr(b.paid)}` : ''}  due ${inr(b.amount)} on ${dmy(b.due_date)}${g.mode === 'due' ? `  (due ${dueWhen(b)})` : b.days > 0 ? `  (${b.days} days overdue)` : ''}`).join('\n')}\n\nRegards,\nAccounts – Bharat Steel (Chennai) Pvt. Ltd.`;
  try {
    const from = env('SMTP_FROM', 'info@bharatsteels.in');
    const cc = env('AR_REMINDER_CC');
    await mailer().sendMail({ from: { name: env('SMTP_FROM_NAME', 'Bharat Steel (Chennai) Pvt. Ltd.'), address: from }, replyTo: env('AR_REMINDER_REPLY_TO', from), to: list, ...(cc ? { cc } : {}),
      subject: `Payment reminder – ${inr(g.amount)} ${g.mode === 'due' ? 'outstanding' : 'overdue'} | ${g.company}`, text, html,
      attachments: pdf ? [{ filename: `Statement of ${g.mode === 'due' ? 'outstanding' : 'overdue'} bills - ${String(g.company).replace(/[^\w .-]+/g, '').slice(0, 60)}.pdf`, content: pdf, contentType: 'application/pdf' }] : [] });
    return { ok: true, message: 'Email sent to ' + list.join(', ') + (pdf ? ' (statement PDF attached)' : '') };
  } catch (e) {
    _tx = null;
    const hint = /535|auth/i.test(e.message) && !/Mail\.Send/.test(e.message) ? ' (check SMTP_USER / SMTP_PASS)' : '';
    return { ok: false, message: 'Email failed: ' + String(e.message).slice(0, 300) + hint };
  }
}

/* ---------------- Feedback requests (Feedback tab → Customer list) ---------------- */
// WhatsApp template (create + get approved in WATI, category Utility), name in WATI_FEEDBACK_TEMPLATE (default bsc_feedback_request):
//   Body: Dear {{company}}, thank you for buying from Bharat Steel (Chennai) Pvt. Ltd. We would value your feedback on invoice {{invoice}}.
//         It takes 2 minutes: {{link}} Thank you.
export async function sendFeedbackWhatsApp(phone, f) {
  return watiTemplate(phone, await tplName('feedback'), { company: f.company, invoice: f.invoice || '-', link: f.link }, 'crm_fb');
}
export async function sendFeedbackEmail(to, f, logoUrl) {
  if (!emailReady()) return { ok: false, message: 'Email is not set up (SMTP_* or MS_* settings)' };
  const list = String(to || '').split(/[;,\s]+/).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 3);
  if (!list.length) return { ok: false, message: 'No valid email address' };
  const qr = await qrPng(f.link, 420);
  const html = `<!doctype html><html><body style="margin:0;background:#F4F6F8;font-family:Arial,Helvetica,sans-serif;color:#1E1D1D">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:24px 0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
  <tr><td style="height:6px;background:#0A2B66"></td></tr>
  <tr><td style="padding:22px 28px 6px"><img src="${esc(logoUrl)}" alt="Bharat Steel (Chennai) Pvt. Ltd." height="44" style="display:block;height:44px"></td></tr>
  <tr><td style="padding:10px 28px 0;font-size:15px;line-height:1.55">
    <p style="margin:0 0 12px">Dear <b>${esc(f.company)}</b>,</p>
    <p style="margin:0 0 12px">Thank you for buying from Bharat Steel (Chennai) Pvt. Ltd. We would value your feedback on our material, delivery and service${f.invoice ? ` for invoice <b>${esc(f.invoice)}</b>` : ''}. It takes about 2 minutes and helps us serve you better.</p>
  </td></tr>
  <tr><td align="center" style="padding:6px 28px 8px"><a href="${esc(f.link)}" style="display:inline-block;background:#0A2B66;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:13px 30px;border-radius:8px">Give feedback</a></td></tr>
  <tr><td align="center" style="padding:14px 28px 4px"><img src="cid:fbqr" alt="QR code for the feedback form" width="170" height="170" style="display:block;width:170px;height:170px"></td></tr>
  <tr><td align="center" style="padding:0 28px 18px;font-size:12px;color:#5b6475">Scan with your phone camera, or open: <a href="${esc(f.link)}" style="color:#01578C;word-break:break-all">${esc(f.link)}</a></td></tr>
  <tr><td style="padding:0 28px 24px;font-size:14px;line-height:1.5">Regards,<br><b>Bharat Steel (Chennai) Pvt. Ltd.</b></td></tr>
  <tr><td style="background:#F4F6F8;padding:14px 28px;font-size:11.5px;color:#5b6475;line-height:1.5">No.147, Survey No. 133, Thirunilai Village, Ponneri Taluk, Chennai - 600103 · 044 6791 7800 · info@bharatsteels.in · www.bharatsteels.in</td></tr>
</table></td></tr></table></body></html>`;
  const text = `Dear ${f.company},\n\nThank you for buying from Bharat Steel (Chennai) Pvt. Ltd. We would value your feedback${f.invoice ? ' on invoice ' + f.invoice : ''}. It takes about 2 minutes:\n${f.link}\n\nRegards,\nBharat Steel (Chennai) Pvt. Ltd.\n044 6791 7800 · info@bharatsteels.in`;
  try {
    const from = env('SMTP_FROM', 'info@bharatsteels.in');
    await mailer().sendMail({ from: { name: env('SMTP_FROM_NAME', 'Bharat Steel (Chennai) Pvt. Ltd.'), address: from }, replyTo: from, to: list,
      subject: `Your feedback please${f.invoice ? ' – invoice ' + f.invoice : ''} | Bharat Steel (Chennai) Pvt. Ltd.`, text, html,
      attachments: [{ filename: 'feedback-qr.png', content: qr, cid: 'fbqr' }] });
    return { ok: true, message: 'Email sent to ' + list.join(', ') };
  } catch (e) {
    _tx = null;
    return { ok: false, message: 'Email failed: ' + String(e.message).slice(0, 300) + (/535|auth/i.test(e.message) && !/Mail\.Send/.test(e.message) ? ' (check SMTP_USER / SMTP_PASS)' : '') };
  }
}

/* ---------------- Staff WhatsApp: enquiry assigned / transferred, follow-up reminder ---------------- */
// Templates (WATI, category Utility). Body text is in README section 10.
//   bsc_enquiry_assigned : {{name}} {{ref}} {{company}} {{details}} {{by}}
//   bsc_followup_reminder: {{name}} {{customer}} {{task}} {{time}}
export async function sendEnquiryAssigned(phone, f) {
  return watiTemplate(phone, await tplName('enq'),
    { name: f.name || 'Team', ref: f.ref, company: f.company, details: f.details || '-', by: f.by || 'CRM' }, 'crm_enq');
}
//   bsc_enquiry_regret   : Hi {{name}}, enquiry {{ref}} from {{company}} that you passed on has been regretted. Reason: {{reason}}. By {{by}}.
// Regret to the CUSTOMER on WhatsApp (template bsc_customer_regret: {{name}} {{ref}} {{reason}})
export async function sendCustomerRegret(phone, f) {
  return watiTemplate(phone, await tplName('custregret'), { name: f.name || 'Sir / Madam', ref: f.ref || 'your enquiry', reason: f.reason || 'the material is not available with us at present' }, 'crm_regretc');
}
export async function sendEnquiryRegret(phone, f) {
  return watiTemplate(phone, await tplName('regret'),
    { name: f.name || 'Team', ref: f.ref, company: f.company, reason: f.reason || '-', by: f.by || 'CRM' }, 'crm_regret');
}
export async function sendFollowupReminder(phone, f) {
  return watiTemplate(phone, await tplName('followup'),
    { name: f.name || 'Team', customer: f.customer || '-', task: f.task || '-', time: f.time }, 'crm_fu');
}

// bsc_lead_assigned: {{name}} {{lead}} {{phone}} {{message}}  (body text in README section 11)
export async function sendLeadAssigned(phone, f) {
  return watiTemplate(phone, await tplName('lead'),
    { name: f.name || 'Team', lead: f.lead || '-', phone: f.phone || '-', message: (f.message || '-').replace(/\s+/g, ' ').slice(0, 300) }, 'crm_lead');
}
// Admin → WATI → "Test connection": a read-only call that only succeeds with a working URL + token.
export async function watiPing() {
  if (!whatsappReady()) return { ok: false, message: 'WATI_BASE_URL / WATI_TOKEN are not set in Vercel' };
  const token = env('WATI_TOKEN');
  try {
    const r = await fetch(`${watiBase()}/api/v1/getMessageTemplates?pageSize=1&pageNumber=1`, {
      headers: { Accept: 'application/json', Authorization: /^bearer /i.test(token) ? token : `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return { ok: false, message: `WATI HTTP ${r.status}${r.status === 401 ? ' — WATI_TOKEN is wrong or expired' : r.status === 404 ? ' — check WATI_BASE_URL' : ''}` };
    _tplList = null;   // fresh list (all pages, not only the first 100)
    const list = (await watiTplList()).map(t => ({ name: t.elementName, status: t.status }));
    return { ok: true, message: 'Connected to WATI', templates: list };
  } catch (e) { return { ok: false, message: 'Could not reach WATI: ' + e.message }; }
}

/* ---------------- Quotations ---------------- */
// WhatsApp template (Utility) bsc_quotation:
//   Dear {{name}}, thank you for your enquiry with Bharat Steel (Chennai) Pvt. Ltd. Our quotation {{ref}} for {{total}} (valid till {{valid}}) is ready.
//   View / download: {{link}} For any clarification, reply to this message.
// The quotation PDF itself goes as the document header of bsc_quotation_pdf (header {{quotation}} = <link>.pdf, so WhatsApp
// shows "QT-26-0035.pdf"); if WATI refuses that template, the link template above is used instead.
export async function sendQuoteWhatsApp(phone, f) {
  const body = { name: f.name || 'Sir / Madam', ref: f.ref, total: inr(f.total), valid: dmy(f.valid) };
  const nP = await tplName(f.proforma ? 'pipdf' : 'quotepdf');   // Proforma Invoice: its own template (bsc_proforma_pdf), header {{proforma}}
  const final = /flagged the number as invalid|No valid mobile|not set up/;
  const p = await watiTemplate(phone, nP, { quotation: `${f.link}.pdf`, proforma: `${f.link}.pdf`, ...body, link: f.link }, 'crm_quote', { noLogFail: true });
  if (!p.ok && final.test(p.message || '')) await logMsg({ via: 'whatsapp', kind: 'Quotation / Proforma', to: waNumber(phone) ? '+' + waNumber(phone) : phone, subject: `${nP} — ref: ${f.ref}`, ok: false, detail: p.message });
  if (p.ok || final.test(p.message || '')) return { ...p, pdf: p.ok };
  const t = await watiTemplate(phone, await tplName('quote'), { ...body, link: f.link }, 'crm_quote');
  return { ...t, pdf: false, message: t.ok ? `${t.message || 'Sent'} as a link — WATI refused the PDF template "${nP}": ${String(p.message || '').replace(/^WhatsApp failed: /, '').slice(0, 110)}` : t.message };
}
// sig: { name, designation, mobile, landline } of the person handling the quotation; thread: the customer's mail it answers
const fmtMob = m => { const d = String(m || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : String(m || ''); };
export async function sendQuoteEmail({ to, q, pdf, link, ownerName, sig = {}, thread, logoUrl, fromBox = null }) {
  if (!emailReady()) return { ok: false, message: 'Email is not set up (SMTP_* or MS_* settings)' };
  const list = String(to || '').split(/[;,\s]+/).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 3);
  if (!list.length) return { ok: false, message: 'No valid email address' };
  const name = sig.name || ownerName || 'Sales team';
  const phones = [sig.mobile && fmtMob(sig.mobile), sig.landline].filter(Boolean);
  const lines = (q.lines || []).slice(0, 12).map(l => `<tr><td style="padding:6px 8px;border-bottom:1px solid #e3e8f0">${esc(l.description)}</td>
    <td style="padding:6px 8px;border-bottom:1px solid #e3e8f0;text-align:right">${esc(String(l.qty))} ${esc(l.uom || '')}</td>
    <td style="padding:6px 8px;border-bottom:1px solid #e3e8f0;text-align:right">${inr(l.rate)}</td></tr>`).join('');
  const html = `<!doctype html><html><body style="margin:0;background:#F4F6F8;font-family:Arial,Helvetica,sans-serif;color:#1E1D1D">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:24px 0"><tr><td align="center">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden">
  <tr><td style="height:6px;background:#0A2B66"></td></tr>
  <tr><td style="padding:22px 28px 6px">${logoUrl ? `<img src="${esc(logoUrl)}" alt="Bharat Steel (Chennai) Pvt. Ltd." height="44" style="display:block;height:44px">` : ''}</td></tr>
  <tr><td style="padding:10px 28px 0;font-size:15px;line-height:1.55">
    <p style="margin:0 0 12px">Dear ${esc(q.contact || 'Sir / Madam')},</p>
    <p style="margin:0 0 12px">Thank you for your enquiry. Please find attached our ${q.doc_type === 'proforma' ? 'Proforma Invoice' : 'quotation'} <b>${esc(q.ref)}</b> for <b>${esc(q.company)}</b>, for a total of <b>${inr(q.total)}</b> including GST, valid till <b>${esc(dmy(q.valid_until))}</b>.</p>
  </td></tr>
  <tr><td style="padding:4px 28px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;border-collapse:collapse">
    <tr style="background:#0A2B66;color:#ffffff"><th align="left" style="padding:7px 8px">Item</th><th align="right" style="padding:7px 8px">Qty</th><th align="right" style="padding:7px 8px">Rate</th></tr>
    ${lines}</table></td></tr>
  <tr><td style="padding:16px 28px 24px;font-size:14px;line-height:1.55">The full ${q.doc_type === 'proforma' ? 'Proforma Invoice' : 'quotation'} with GST, terms and conditions is attached as a PDF${link ? `, and can also be viewed <a href="${esc(link)}" style="color:#01578C">here</a>` : ''}.<br><br>
    To confirm the order or for any clarification, reply to this email${phones.length ? ' or call ' + phones.map(esc).join(' / ') : ''}.<br><br>
    Regards,<br><b>${esc(name)}</b>${sig.designation ? `<br>${esc(sig.designation)}` : ''}<br>Bharat Steel (Chennai) Pvt. Ltd.
    ${sig.mobile ? `<br>Mobile: ${esc(fmtMob(sig.mobile))}` : ''}${sig.landline ? `<br>Landline: ${esc(sig.landline)}` : ''}</td></tr>
  <tr><td style="background:#F4F6F8;padding:14px 28px;font-size:11.5px;color:#5b6475;line-height:1.5">No.147, Survey No. 133, Thirunilai Village, Ponneri Taluk, Chennai - 600103 · ${esc(fromBox || 'info@bharatsteels.in')} · www.bharatsteels.in</td></tr>
</table></td></tr></table></body></html>`;
  const text = `Dear ${q.contact || 'Sir / Madam'},\n\nPlease find attached our ${q.doc_type === 'proforma' ? 'Proforma Invoice' : 'quotation'} ${q.ref} for ${q.company}, total ${inr(q.total)} incl. GST, valid till ${dmy(q.valid_until)}.${link ? '\nView: ' + link : ''}\n\nTo confirm the order or for any clarification, reply to this email${phones.length ? ' or call ' + phones.join(' / ') : ''}.\n\nRegards,\n${name}${sig.designation ? '\n' + sig.designation : ''}\nBharat Steel (Chennai) Pvt. Ltd.${sig.mobile ? '\nMobile: ' + fmtMob(sig.mobile) : ''}${sig.landline ? '\nLandline: ' + sig.landline : ''}`;
  const subject = thread?.subject ? (/^re:/i.test(thread.subject) ? thread.subject : 'Re: ' + thread.subject) : `${q.doc_type === 'proforma' ? 'Proforma Invoice' : 'Quotation'} ${q.ref} – Bharat Steel (Chennai) Pvt. Ltd.`;
  return sendThreaded({ list, subject, text, html, thread, fromBox, kind: 'Quotation / Proforma', logRef: q.ref,
    attachments: pdf ? [{ filename: `${q.ref} - ${String(q.company).replace(/[^\w .-]+/g, '').slice(0, 60)}.pdf`, content: pdf, contentType: 'application/pdf' }] : [] });
}
