// GST registration certificate (Form GST REG-06, a PDF or a photo) -> GSTIN, legal / trade name, constitution and the
// principal place of business. Read with Claude (the same key the quotation OCR uses); the answer is kept on the file
// row (crm_files.ocr) so a certificate is read only once.
import { get as blobGet } from '@vercel/blob';
import { claudeMessages } from './_ai.js';
import { blobAccess } from './_blob.js';
import { clean, gstinProblem, STATE_CODES } from './_lib.js';

const env = (...k) => { for (const n of k) { const v = String(process.env[n] ?? '').trim(); if (v) return v; } return ''; };

const TOOL = { name: 'save_gst_certificate', description: 'Record the details printed on the GST registration certificate', input_schema: { type: 'object', properties: {
  is_gst_certificate: { type: 'boolean', description: 'false when the document is not a GST registration certificate (REG-06)' },
  gstin: { type: 'string', description: '15-character GSTIN / registration number' },
  legal_name: { type: 'string' }, trade_name: { type: 'string', description: 'trade name, if any' },
  constitution: { type: 'string', description: 'constitution of business: Private Limited Company, Proprietorship, Partnership, LLP, Public Limited Company…' },
  address_line: { type: 'string', description: 'principal place of business: building, street, locality — WITHOUT city, district, state and pincode' },
  city: { type: 'string' }, district: { type: 'string' }, state: { type: 'string' }, pincode: { type: 'string' },
  registration_type: { type: 'string', description: 'Regular, Composition…' }, liability_date: { type: 'string', description: 'date of liability / validity from, as printed' },
  issue_date: { type: 'string' }, additional_places: { type: 'number', description: 'number of additional places of business listed (Annexure A)' } }, required: ['is_gst_certificate'] } };

// Google Drive links (ledger forms imported from Google Forms) -> direct download address
export function driveId(u) {
  const s = String(u || ''); if (!/drive\.google\.com|docs\.google\.com/.test(s)) return null;
  return (s.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || s.match(/\/d\/([A-Za-z0-9_-]{10,})/) || [])[1] || null;
}
async function driveBuffer(id) {
  let r = await fetch(`https://drive.google.com/uc?export=download&id=${id}`, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
  let buf = Buffer.from(await r.arrayBuffer());
  if (/^\s*</.test(buf.slice(0, 200).toString())) {   // big files: Drive's "can't scan for viruses" page carries a confirm form
    const html = buf.toString(), uuid = html.match(/name="uuid" value="([^"]+)"/)?.[1], conf = html.match(/name="confirm" value="([^"]+)"/)?.[1];
    if (uuid || conf) { r = await fetch(`https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=${conf || 't'}${uuid ? '&uuid=' + uuid : ''}`, { signal: AbortSignal.timeout(30000) }); buf = Buffer.from(await r.arrayBuffer()); }
  }
  if (/^\s*</.test(buf.slice(0, 200).toString())) throw new Error('the Google Drive file is not shared — in Google Drive, share the form\'s uploads folder as "Anyone with the link can view"');
  return buf;
}
// what the bytes are, whatever the stored type says
export function sniff(buf, type, name) {
  const h = buf.slice(0, 12);
  if (h.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  if (h[0] === 0xff && h[1] === 0xd8) return 'image/jpeg';
  if (h[0] === 0x89 && h.slice(1, 4).toString() === 'PNG') return 'image/png';
  if (h.slice(0, 4).toString() === 'RIFF' && h.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return String(type || '').toLowerCase() || (/\.pdf$/i.test(name || '') ? 'application/pdf' : '');
}
export async function fileBuffer(f) {
  const did = !f.pathname && driveId(f.url);
  if (did) return driveBuffer(did);
  if (!f.pathname || blobAccess() === 'public') return Buffer.from(await (await fetch(f.url, { signal: AbortSignal.timeout(30000) })).arrayBuffer());
  const r = await blobGet(f.pathname, { access: 'private' });
  if (!r || r.statusCode !== 200) throw new Error('file not in storage');
  return Buffer.from(await new Response(r.stream).arrayBuffer());
}

const tidy = s => clean(s, 300).replace(/\s+,/g, ',').replace(/,{2,}/g, ',').replace(/^[,\s]+|[,\s]+$/g, '');

// f = a crm_files row. Returns { ok, cert } or { ok:false, error }.
export async function readGstCert(sql, f, { force = false } = {}) {
  if (!force && f.ocr && f.ocr.kind === 'gst') return { ok: true, cert: f.ocr, cached: true };
  const key = env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY');
  if (!key) return { ok: false, error: 'ANTHROPIC_API_KEY is not set in Vercel — needed to read documents' };
  let buf; try { buf = await fileBuffer(f); } catch (e) { return { ok: false, error: 'Could not open the file: ' + e.message }; }
  const type = sniff(buf, f.content_type, f.name), isPdf = type === 'application/pdf';
  if (!isPdf && !/^image\/(jpeg|png|webp)$/.test(type)) return { ok: false, error: 'Only a PDF, JPG, PNG or WEBP certificate can be read' };
  if (buf.length > 4.5e6) return { ok: false, error: 'The file is too large to read (over 4.5 MB)' };
  const media = isPdf ? 'application/pdf' : type;
  const block = isPdf ? { type: 'document', source: { type: 'base64', media_type: media, data: buf.toString('base64') } }
    : { type: 'image', source: { type: 'base64', media_type: media, data: buf.toString('base64') } };
  const { r, d } = await claudeMessages(key, { model: env('GST_CERT_MODEL', 'QUOTE_AI_MODEL') || 'claude-sonnet-5-5', max_tokens: 1200, tools: [TOOL], tool_choice: { type: 'tool', name: TOOL.name },
    system: 'You read Indian GST registration certificates (Form GST REG-06). Copy the details exactly as printed; never guess. Leave a field empty if it is not on the document.',
    messages: [{ role: 'user', content: [block, { type: 'text', text: `File: ${f.name || 'certificate'}. Read the GST registration certificate.` }] }] }, 90000);
  if (!r.ok) return { ok: false, error: `Could not read the certificate (Claude ${r.status}${d?.error?.message ? ': ' + d.error.message : ''})` };
  const x = (d.content || []).find(c => c.type === 'tool_use')?.input;
  if (!x) return { ok: false, error: 'Nothing could be read from the file' };
  if (x.is_gst_certificate === false && !x.gstin) return { ok: false, error: 'This file does not look like a GST registration certificate' };
  const gstin = String(x.gstin || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const pin = String(x.pincode || '').match(/[1-9]\d{5}/)?.[0] || String(x.address_line || '').match(/\b[1-9]\d{5}\b/)?.[0] || '';
  const cert = { kind: 'gst', gstin, gstin_ok: !gstinProblem(gstin), legal_name: clean(x.legal_name, 200), trade_name: clean(x.trade_name, 200),
    constitution: clean(x.constitution, 80), address: tidy(String(x.address_line || '').replace(/\b[1-9]\d{5}\b/, '')), city: clean(x.city, 80), district: clean(x.district, 80),
    state: clean(x.state, 60) || STATE_CODES[gstin.slice(0, 2)] || '', pincode: pin, registration_type: clean(x.registration_type, 40),
    liability_date: clean(x.liability_date, 30), issue_date: clean(x.issue_date, 30), additional_places: Number(x.additional_places) || 0, read_at: new Date().toISOString() };
  if (sql && f.id) await sql`UPDATE crm_files SET ocr = ${JSON.stringify(cert)}::jsonb WHERE id = ${f.id}`;
  return { ok: true, cert };
}

// what the customer typed vs the certificate: [{field, label, typed, cert}]
const norm = s => String(s || '').toLowerCase().replace(/\b(private|pvt|limited|ltd|m\/s|the)\b/g, '').replace(/[^a-z0-9]/g, '');
export function certDiff(d, c) {
  const out = [], add = (field, label, typed, cert, same) => { if (cert && !(same ?? (norm(typed) === norm(cert)))) out.push({ field, label, typed: typed || '', cert }); };
  add('gstin', 'GST number', d.gstin, c.gstin, String(d.gstin || '').toUpperCase() === c.gstin);
  const nm = c.legal_name || c.trade_name;
  add('company', 'Company name', d.company, nm, [c.legal_name, c.trade_name].some(n => n && norm(n) === norm(d.company)));
  add('bill_address', 'Billing address', d.bill_address, c.address, !!d.bill_address && norm(d.bill_address).includes(norm(c.address).slice(0, 12)));
  add('bill_pincode', 'Pincode', d.bill_pincode, c.pincode);
  add('bill_district', 'District', d.bill_district, c.district || c.city);
  add('bill_state', 'State', d.bill_state, c.state);
  return out;
}
