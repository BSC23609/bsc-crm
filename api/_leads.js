// Inbound lead capture. WhatsApp (WATI webhook) now; website and Google Ads forms reuse createInboundLead later.
import { campaignReply, campaignStatus } from './_campaigns.js';
//
// WATI → Webhooks → add  https://crm.bharatsteels.in/hook/wati?t=<token from Admin → WATI>, event "Message Received".
// WATI retries a failed delivery, so every event is recorded once per message id (crm_lead_events).
//
// One WhatsApp number serves Bharat Steel, Metfraa and Crayon. Each number's chat is sorted once (crm_wa_contacts):
//   1. the WATI operator the chat is assigned to (Admin → WATI maps operators to a company / BSC category)
//   2. the Click-to-WhatsApp ad it came from (mapped the same way)
//   3. keywords in the messages so far (BSC categories, Metfraa, Crayon)
//   4. Claude reading the messages, when keywords give nothing or point to two companies
//   5. otherwise it waits ("to sort") for more messages or for someone to pick on the Leads screen.
// Only chats sorted to BSC become leads, owned by the salespeople of their BSC category.
import { getSql, clean, cleanMulti, loadConfig, audit, phoneDigits, emailOk } from './_lib.js';
import { sapCheck } from './_mail.js';
import { sendLeadAssigned, watiMedia } from './_notify.js';
import { put } from '@vercel/blob';
import { blobReady, blobAccess } from './_blob.js';
import { ocrDocument } from './_quotes.js';
import { claudeMessages } from './_ai.js';
import { autoEnquiry, toItems, enqSource, previousOwner, channelOwner } from './_autoenq.js';

const env = (...ks) => { for (const k of ks) { const v = String(process.env[k] ?? '').trim().replace(/^['"]|['"]$/g, ''); if (v) return v; } return ''; };
const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const d10 = col => `right(regexp_replace(coalesce(${col}, ''), '\\D', '', 'g'), 10)`;
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const COMPANY_L = { bsc: 'Bharat Steel', metfraa: 'Metfraa', crayon: 'Crayon', not_lead: 'Not a lead', pending: 'To sort' };

// Forward a Metfraa-sorted lead to the Metfraa Portal CRM intake door
// (app.metfraa.com/crm/api/intake). Fire-and-forget: a failure here must never
// break BSC lead handling. Needs METFRAA_INTAKE_URL + METFRAA_INTAKE_TOKEN in env.
export async function forwardToMetfraa(x) {
  const url = (process.env.METFRAA_INTAKE_URL || '').trim();
  const token = (process.env.METFRAA_INTAKE_TOKEN || '').trim();
  if (!url || !token) return { ok: false, skipped: 'not configured' };
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Intake-Token': token },
      body: JSON.stringify({
        token,
        source: x.source || 'WhatsApp',
        campaign: x.campaign || null,
        contact_name: x.name || null,
        phone: x.phone || null,
        email: x.email || null,
        message: x.text || null,
      }),
      signal: AbortSignal.timeout(10000),
    });
    return { ok: r.ok, status: r.status };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

export function waPhone(waId) {
  const d = String(waId || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 10) return d;
  return d ? '+' + d : '';
}
const catLabel = (cfg, k) => cfg.wati.categories.find(c => c.key === k)?.label || '';
// 'bsc:plates' -> { company: 'bsc', category: 'plates' }
export function parseTarget(v, cfg) {
  const [company, category] = String(v || '').split(':');
  if (!['bsc', 'metfraa', 'crayon', 'not_lead'].includes(company)) return null;
  return { company, category: company === 'bsc' && cfg.wati.categories.some(c => c.key === category) ? category : null };
}
export const targetText = (t, cfg) => !t ? '' : t.company === 'bsc' ? `Bharat Steel${t.category ? ' – ' + catLabel(cfg, t.category) : ''}` : COMPANY_L[t.company];

/* ---------------- keyword sorting ---------------- */
// Longer phrases are matched first and removed, so "welding rod" (Crayon) is not also counted as "rod" (TMT).
export function keywordSort(text, cfg) {
  let t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9.\- ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
  const buckets = [...cfg.wati.categories.map(c => ({ company: 'bsc', category: c.key, words: c.words || [] })),
    ...Object.entries(cfg.wati.others).map(([k, o]) => ({ company: k, category: null, words: o.words || [] }))];
  const all = buckets.flatMap((b, i) => b.words.map(w => ({ w: String(w).toLowerCase().trim(), i }))).filter(x => x.w).sort((a, b) => b.w.length - a.w.length);
  const hits = buckets.map(() => []);
  for (const { w, i } of all) {
    const re = new RegExp(`(?<=[^a-z0-9])${reEsc(w)}(?:s|es)?(?=[^a-z0-9])`, 'g');   // plural forms count too
    if (re.test(t)) { hits[i].push(w); t = t.replace(re, ' # '); }
  }
  const byCo = {};
  buckets.forEach((b, i) => { if (hits[i].length) (byCo[b.company] ||= []).push({ category: b.category, n: hits[i].length, words: hits[i] }); });
  const cos = Object.keys(byCo);
  if (!cos.length) return { found: false };
  if (cos.length > 1) return { found: false, mixed: true, words: cos.map(c => `${COMPANY_L[c]}: ${byCo[c].flatMap(x => x.words).join(', ')}`).join('; ') };
  const co = cos[0], cats = byCo[co].sort((a, b) => b.n - a.n);
  const category = co === 'bsc' && (cats.length === 1 || cats[0].n > cats[1].n) ? cats[0].category : null;
  return { found: true, company: co, category, words: cats.flatMap(x => x.words).join(', ') };
}
const GREETING = /^(hi+|hello+|hey|hai|good (morning|afternoon|evening)|ok(ay)?|thanks?( you)?|thank u|yes|no|sir|madam|mam|\[[a-z]+\]|\W)*$/i;

/* ---------------- Claude sorting ---------------- */
async function aiSort(conv, cfg) {
  if (!env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY') || !cfg.wati.useAi) return null;
  const cats = cfg.wati.categories.map(c => `"${c.key}" = ${c.label}`).join(', ');
  const system = `You sort incoming WhatsApp chats for the Bharat Steel Group, Chennai. One WhatsApp number serves three companies:
- "bsc" Bharat Steel (Chennai) Pvt. Ltd.: steel stockist and processor. BSC categories: ${cats}. HR plates, beams, channels, angles, structural steel, cut-to-length/slitting job work = plates; HR/CR/GP coils and sheets, pipes, general steel trading = trading; TMT bars / rebars = tmt.
- "metfraa" Metfraa Steel Buildings: pre-engineered buildings (PEB), factory/warehouse sheds, steel building construction projects.
- "crayon" Crayon Roofings & Structures: metal roofing sheets, colour coated sheets, purlins, self-drilling screws, welding electrodes, grinding/cutting wheels, ventilators.
- "not_lead": job seekers, vendors selling to us, spam, personal messages, payment/dispatch questions from existing buyers.
- "unclear": only greetings or not enough to tell.
Messages may be in English, Tamil, Hindi or Tanglish. Decide from what the person asks for.`;
  const tool = { name: 'sort_chat', description: 'Record which company the chat is for', input_schema: { type: 'object', properties: {
    company: { type: 'string', enum: ['bsc', 'metfraa', 'crayon', 'not_lead', 'unclear'] },
    category: { type: 'string', enum: [...cfg.wati.categories.map(c => c.key), 'none'], description: 'BSC category, or none' },
    confidence: { type: 'number', description: '0 to 1' },
    product: { type: 'string', description: 'what they asked for, a few words, empty if nothing' } }, required: ['company', 'category', 'confidence'] } };
  try {
    const { r, d } = await claudeMessages(env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY'), { model: env('MAIL_AI_MODEL') || 'claude-haiku-5-5', max_tokens: 300, system, tools: [tool], tool_choice: { type: 'tool', name: 'sort_chat' },
        messages: [{ role: 'user', content: `Chat so far (customer's messages, oldest first):\n${conv.slice(-2500)}` }] }, 20000);
    if (!r.ok) return { error: `Claude ${r.status}` };
    return (d.content || []).find(c => c.type === 'tool_use')?.input || null;
  } catch (e) { return { error: e.message }; }
}

// Decide the company for a contact row. Returns { company, category, how, note } or { pending: true, note }.
export async function sortContact(c, cfg) {
  const op = c.operator && cfg.wati.operators[c.operator];
  const t1 = parseTarget(op, cfg);
  if (t1) return { ...t1, how: 'WATI operator', note: `assigned to ${c.operator} in WATI` };
  const t2 = c.ad && parseTarget(cfg.wati.ads[c.ad], cfg);
  if (t2) return { ...t2, how: 'ad', note: `came from ad ${c.ad}` };
  const k = keywordSort(c.conv, cfg);
  if (k.found) return { company: k.company, category: k.category, how: 'keywords', note: k.words };
  const said = c.conv.split('\n').map(l => l.trim()).filter(Boolean);
  if (!k.mixed && said.every(l => GREETING.test(l))) return { pending: true, note: 'only greetings so far' };
  const a = await aiSort(c.conv, cfg);
  if (a && !a.error && a.company !== 'unclear' && Number(a.confidence) >= 0.7) {
    const t = parseTarget(a.company + (a.category && a.category !== 'none' ? ':' + a.category : ''), cfg);
    if (t) return { ...t, how: 'Claude', note: `${a.product || ''}${k.mixed ? ` (keywords mixed: ${k.words})` : ''}`.trim() };
  }
  return { pending: true, note: k.mixed ? `keywords point to more than one company (${k.words})` : a?.error ? `Claude not available (${a.error})` : a ? `Claude unsure${a.product ? ': ' + a.product : ''}` : 'no keywords matched' };
}

/* ---------------- owners and lead creation ---------------- */
export async function pickOwner(sql, cfg, category) {
  if (!cfg.wati.autoAssign) return null;
  const cat = cfg.wati.categories.find(c => c.key === category);
  let list = (cat?.owners || []).filter(Boolean);
  if (!list.length) list = (cfg.wati.generalOwners || []).filter(Boolean);
  if (!list.length) return null;
  const live = (await sql.query(`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k FROM crm_users WHERE active AND role NOT IN ('broker', 'fieldvisit')`)).map(r => r.k);
  const ok = list.filter(o => live.includes(o));
  if (!ok.length) return null;
  if (ok.length === 1) return ok[0];
  const key = 'wati_rr_' + (cat ? category : 'general');
  const [r] = await sql`INSERT INTO crm_mail_state (key, value) VALUES (${key}, '0') ON CONFLICT (key)
    DO UPDATE SET value = (COALESCE(crm_mail_state.value, '0')::int + 1)::text, at = now() RETURNING value`;
  return ok[Number(r.value) % ok.length];
}

async function logMessage(sql, { leadId = null, card = null, owner = null, text }) {
  if (!text) return false;
  const recent = leadId
    ? await sql`SELECT 1 FROM crm_activities WHERE lead_id = ${leadId} AND type = 'whatsapp' AND created_by = 'WATI' AND created_at > now() - interval '2 hours' LIMIT 1`
    : await sql`SELECT 1 FROM crm_activities WHERE card_code = ${card} AND type = 'whatsapp' AND created_by = 'WATI' AND created_at > now() - interval '2 hours' LIMIT 1`;
  if (recent.length) return false;
  await sql`INSERT INTO crm_activities (lead_id, card_code, type, subject, notes, done, owner_email, created_by)
    VALUES (${leadId}, ${card}, 'whatsapp', 'WhatsApp message received', ${cleanMulti(text, 2000)}, true, ${owner}, 'WATI')`;
  return true;
}

// x: { channel, name, company, phone, email, city, text, source, source_detail, category, owner? }
// Online leads wait for validation (Dec 2026): the online-leads owner (Vijayalakshmi) forwards them to a salesperson — only then
// is an enquiry opened — or marks them spam / not BSC. Admin → WATI "Validate online leads" off = old behaviour (enquiry at once).
export const validating = (cfg, channel) => cfg?.wati?.validate !== false && ['whatsapp', 'web', 'gads'].includes(channel);
// items / text that came in while the lead waits: kept on the lead, they become the enquiry lines when it is forwarded
export async function addPending(sql, id, items = [], text = '') {
  const [l] = await sql`SELECT pending_items FROM crm_leads WHERE id = ${id}`;
  const have = (l?.pending_items || []).filter(i => !(items.length && /to be confirmed/i.test(i.product)));
  const seen = new Set(have.map(i => `${i.product}|${i.size}`.toLowerCase()));
  const merged = [...have, ...items.filter(i => !/to be confirmed/i.test(i.product) && !seen.has(`${i.product}|${i.size}`.toLowerCase()))].slice(0, 40);
  await sql`UPDATE crm_leads SET pending_items = ${JSON.stringify(merged.length ? merged : items)}::jsonb, last_inbound_at = now(),
    notes = CASE WHEN ${text || ''} = '' THEN notes ELSE right(COALESCE(notes || E'\n', '') || ${text || ''}, 3000) END WHERE id = ${id}`;
}
export async function createInboundLead(sql, cfg, x) {
  const review = validating(cfg, x.channel) ? 'pending' : null;
  // online leads (website, Google Ads, WhatsApp) → the online-leads owner first; else same customer → previous owner, else by category
  const owner = review ? await channelOwner(sql, cfg, 'online').catch(() => null) : x.owner !== undefined ? x.owner : ((await channelOwner(sql, cfg, 'online').catch(() => null))
    || (await previousOwner(sql, { phone: x.phone, email: x.email, company: x.company }).catch(() => null)) || await pickOwner(sql, cfg, x.category));
  const chk = await sapCheck(sql, { company: x.company || '', phone: x.phone, email: x.email, city: x.city });
  const company = clean(x.company || x.name || (x.phone ? 'WhatsApp ' + x.phone : 'Unknown'), 200);
  const notes = [x.text ? `${x.textLabel || 'Messages so far'}:\n${cleanMulti(x.text, 1500)}` : '', x.company ? '' : 'Company name not given yet — update it after the first call.'].filter(Boolean).join('\n');
  const product = x.category ? catLabel(cfg, x.category) : null;
  const rows = await sql`INSERT INTO crm_leads (company, contact, phone, email, city, source, source_detail, channel, category, stage, owner_email, notes, created_by, last_inbound_at,
      sap_status, match_basis, suggest_code)
    VALUES (${company}, ${clean(x.name, 120) || null}, ${x.phone || null}, ${x.email || null}, ${x.city || null}, ${x.source}, ${x.source_detail || null}, ${x.channel}, ${x.category || null},
      'new', ${owner}, ${notes || null}, ${x.channel.toUpperCase()}, now(), ${chk.status}, ${chk.basis || null}, ${chk.code || chk.suggest || null})
    ON CONFLICT DO NOTHING RETURNING id`;
  if (!rows.length) return { duplicate: true };
  const id = rows[0].id;
  const items = toItems(x.product ? [{ item: x.product }] : [], product ? product + ' enquiry' : 'Requirement to be confirmed');
  if (review) await sql`UPDATE crm_leads SET review = 'pending', pending_items = ${JSON.stringify(items)}::jsonb WHERE id = ${id}`;
  const out = { id, owner, sap: chk, notified: null, review };
  if (owner && cfg.wati.notifyOwner) {
    const [u] = await sql`SELECT name, mobile FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}`;
    out.notified = u?.mobile ? await sendLeadAssigned(u.mobile, { name: (u.name || '').split(' ')[0], lead: company + (product ? ` (${product})` : ''), phone: x.phone, message: (x.text || '').split('\n').pop() })
      : { ok: false, message: 'Owner has no mobile number in the CRM' };
  }
  // Dec 2026: no automatic call-back follow-up for a lead waiting for validation — Vijayalakshmi validates it first, the salesperson sets follow-ups
  if (cfg.wati.followUp && !review) {
    const sent = out.notified?.ok;
    await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, follow_up_at, done, owner_email, created_by, reminded_at, remind_result)
      VALUES (${id}, 'call', ${'Call back new ' + (x.source || '') + ' lead'}, ${x.text ? cleanMulti(x.text, 1000) : null}, ${istToday()}, false, ${owner}, ${x.channel.toUpperCase()},
        ${sent ? new Date().toISOString() : null}, ${sent ? 'Told about the new lead on WhatsApp' : null})`;
  }
  if (owner) { const [on] = await sql`SELECT name FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}`; out.ownerName = on?.name || owner; }
  // every new lead is also an enquiry on the Enquiries screen — a lead waiting for validation only once it is forwarded
  if (!review) try {
    out.enquiry = await autoEnquiry(sql, cfg, { lead_id: id, owner, category: x.category, source: enqSource(x.source, x.channel), source_detail: x.source_detail,
      company, contact: x.name, phone: x.phone, email: x.email, city: x.city, remarks: x.text, by: x.channel.toUpperCase(),
      items });
  } catch { /* the lead is saved; the enquiry can be added by hand */ }
  return out;
}

// Turn a contact that is now sorted to BSC into a lead (used by the webhook and by manual sorting).
export async function contactToLead(sql, cfg, c, { owner } = {}) {
  const r = await createInboundLead(sql, cfg, { channel: 'whatsapp', name: c.name, phone: c.phone, text: c.conv, category: c.category, owner,
    source: c.src || (c.ad ? 'WhatsApp ad' : 'WhatsApp'), source_detail: c.ad ? clean(c.ad, 300) : null });
  if (r.duplicate) {
    const [l] = await sql.query(`SELECT id FROM crm_leads WHERE ${d10('phone')} = $1 ORDER BY id DESC LIMIT 1`, [c.phone.replace(/\D/g, '').slice(-10)]);
    if (l) await sql`UPDATE crm_wa_contacts SET lead_id = ${l.id} WHERE phone = ${c.phone}`;
    return { ...r, id: l?.id };
  }
  await sql`UPDATE crm_wa_contacts SET lead_id = ${r.id} WHERE phone = ${c.phone}`;
  await audit('WATI', 'lead_captured', { id: r.id, phone: c.phone, category: c.category });
  return r;
}

/* ---------------- pictures / documents customers send on WhatsApp ---------------- */
// Saved to file storage (shown under Attachments on the customer's lead, matched by mobile) and, for a photo or PDF,
// read by Claude like an uploaded RFQ: the steel items become enquiry lines.
const MEDIA = ['image', 'document', 'video', 'audio', 'voice', 'sticker'];
async function saveWaMedia(sql, p, p10) {
  const m = await watiMedia(p.data || p.mediaUrl || p.fileName);
  const out = { name: m.name, type: m.type, items: [], summary: '', fileId: null };
  if (m.buf.length > 15 * 1024 * 1024) { out.note = 'over 15 MB, not saved'; return out; }
  if (blobReady()) {
    const safe = (m.name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '') || 'file').slice(-100);
    const b = await put(`wa/${p10}/${safe}`, m.buf, { access: blobAccess(), contentType: m.type, addRandomSuffix: true });
    const [f] = await sql`INSERT INTO crm_files (kind, ref, doc_type, name, size, content_type, url, pathname, uploaded_by)
      VALUES ('wa', ${p10}, ${clean(p.type, 20) || 'file'}, ${clean(m.name, 160)}, ${m.buf.length}, ${m.type}, ${b.url}, ${b.pathname}, 'WATI') RETURNING id`;
    out.fileId = f.id;
  } else out.note = 'file storage not connected — not saved';
  const readable = /^image\/(jpeg|png|webp)$/.test(m.type) || /pdf/.test(m.type);
  if (readable && m.buf.length < 4.5e6 && (process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY)) {
    try {
      const x = await ocrDocument({ data: m.buf.toString('base64'), type: m.type, name: m.name });
      out.items = (x.raw || []).map(r => {
        const dims = [r.thickness_mm, r.width_mm, r.length_mm].filter(v => v).join(' x ');
        return { item: r.product || r.description, grade: r.grade, size: r.section_size || dims, qty: r.weight_mt || r.qty, unit: r.weight_mt ? 'MT' : r.uom };
      }).filter(i => i.item);
      out.summary = out.items.slice(0, 6).map(i => [i.item, i.grade, i.size, i.qty ? `${i.qty} ${i.unit || ''}`.trim() : ''].filter(Boolean).join(' ')).join('; ') + (out.items.length > 6 ? ` +${out.items.length - 6} more` : '');
    } catch (e) { out.ocr = /No items/.test(e.message) ? 'no steel items seen' : e.message; }
  }
  return out;
}

/* ---------------- webhook ---------------- */
export async function handleWati(payload, { test = false, replayId = null } = {}) {
  const sql = getSql();
  const p = payload || {};
  const ev = String(p.eventType || '');
  // delivery log: WATI status events for the messages we sent (tick these events in WATI → Webhooks)
  const st = /fail/i.test(ev + (p.statusString || '')) ? 'failed' : /read/i.test(ev + (p.statusString || '')) ? 'read' : /deliver/i.test(ev + (p.statusString || '')) ? 'delivered'
    : /replied/i.test(ev) ? 'replied' : null;
  if (st && ev !== 'message') {
    const ids = [p.localMessageId, p.id, p.whatsappMessageId].filter(Boolean).map(String), wa = waPhone(p.waId);
    const rank = { sent: 0, delivered: 1, read: 2, replied: 3, failed: 9 };
    let rows = ids.length ? await sql`SELECT id, status FROM crm_msg_log WHERE via = 'whatsapp' AND ext_id = ANY(${ids}) ORDER BY id DESC LIMIT 1` : [];
    if (!rows.length && wa) rows = await sql`SELECT id, status FROM crm_msg_log WHERE via = 'whatsapp' AND right(regexp_replace(to_addr, '\D', '', 'g'), 10) = ${String(wa).slice(-10)}
      AND at > now() - interval '3 days' AND ok ORDER BY id DESC LIMIT 1`;
    const r = rows[0];
    if (r && (st === 'failed' || (rank[st] ?? 0) > (rank[r.status] ?? 0)))
      await sql`UPDATE crm_msg_log SET status = ${st}, status_at = now(), ok = ${st !== 'failed'},
        detail = CASE WHEN ${st === 'failed'} THEN ${String(p.failedDetail || p.failedReason || p.statusString || 'failed').slice(0, 300)} ELSE detail END WHERE id = ${r.id}`;
    // a quotation's WhatsApp that WATI accepted but WhatsApp later refused: mark it failed in that quotation's send log too
    if (st === 'failed' && wa) await (async () => {
      const k = String(wa).slice(-10), why = String(p.failedDetail || p.failedReason || p.statusString || 'failed').slice(0, 200);
      const qs = await sql`SELECT id, sent_log FROM crm_quotes WHERE sent_at > now() - interval '3 days' ORDER BY sent_at DESC LIMIT 60`;
      for (const q of qs) {
        const L = Array.isArray(q.sent_log) ? q.sent_log : [];
        let i = -1; L.forEach((x, j) => { if (x.via === 'whatsapp' && x.ok && String(x.to || '').replace(/\D/g, '').slice(-10) === k && Date.now() - new Date(x.at) < 3 * 864e5) i = j; });
        if (i < 0) continue;
        L[i] = { ...L[i], ok: false, wati_failed: true, message: `WhatsApp FAILED to +91${k} — ${why}` };
        await sql`UPDATE crm_quotes SET sent_log = ${JSON.stringify(L)}::jsonb WHERE id = ${q.id}`;
        break;
      }
    })().catch(e => console.error('quote wa status', e));
    const cn = await campaignStatus(sql, ids, wa, st).catch(() => 0);
    return { result: r ? `delivery status ${st}` : cn ? `campaign message ${st}` : `status ${st} (message not in the log)`, logged: false };
  }
  if (!['message', 'newContactMessageReceived'].includes(ev)) return { result: `ignored (${ev || 'no eventType'})`, logged: false };
  if (p.owner === true || p.owner === 'true') return { result: 'ignored (our own outgoing message)', logged: false };
  const phone = waPhone(p.waId);
  if (!phone) return { result: 'ignored (no number)', logged: false };
  const name = clean(p.senderName, 120);
  let text = ev === 'message' ? cleanMulti(p.text || p.listReply?.title || p.buttonReply?.text || p.interactiveButtonReply?.title || (p.type && p.type !== 'text' ? `[${p.type}]` : ''), 2000) : '';
  const operator = clean(p.operatorEmail || p.operatorName, 160).toLowerCase() || null;
  const ad = clean(p.sourceId || p.sourceUrl, 300) || null;
  const ext = String(p.whatsappMessageId || p.id || `${p.waId}-${p.timestamp || p.created || Date.now()}`) + (ev === 'message' ? '' : ':new');
  // replayId: a message logged earlier but not processed (e.g. while capture was off) is run again on its own log line
  const ins = replayId ? [{ id: replayId }] : await sql`INSERT INTO crm_lead_events (channel, ext_id, phone, name, text, operator, ad, payload)
    VALUES (${test ? 'wati-test' : 'wati'}, ${ext}, ${phone}, ${name || null}, ${text || null}, ${operator}, ${ad}, ${JSON.stringify(p)}::jsonb)
    ON CONFLICT (channel, ext_id) DO NOTHING RETURNING id`;
  if (!ins.length) return { result: 'duplicate (already received)', logged: false };
  const evId = ins[0].id;
  // a reply to one of our WhatsApp campaigns: counted on that campaign (and a new lead from it gets the source WATI Campaign)
  const camp = ev === 'message' && !replayId ? await campaignReply(sql, phone, text).catch(() => null) : null;
  const done = async (result, leadId = null) => { await sql`UPDATE crm_lead_events SET result = ${result}, lead_id = ${leadId} WHERE id = ${evId}`; return { result, lead_id: leadId, logged: true }; };

  let cfg = await loadConfig();
  if (!cfg.wati.capture && !test) return done('not captured: lead capture is off (Admin → WATI)');
  if (replayId) cfg = { ...cfg, wati: { ...cfg.wati, notifyOwner: false } };   // catching up old messages: no WhatsApp alert per lead
  const p10 = phone.replace(/\D/g, '').slice(-10);

  if (cfg.wati.skipStaff) {
    const [st] = await sql.query(`SELECT name FROM crm_users WHERE ${d10('mobile')} = $1 LIMIT 1`, [p10]);
    if (st) return done(`ignored: staff number (${st.name})`);
  }
  // a picture / PDF the customer sent: save it and read the steel items in it
  let media = null;
  const [prior] = await sql`SELECT status, lead_id FROM crm_wa_contacts WHERE phone = ${phone}`;
  const otherCo = prior && !prior.lead_id && ['metfraa', 'crayon', 'not_lead'].includes(prior.status);   // Metfraa / Crayon chats: their pictures are not ours to keep
  if (ev === 'message' && !otherCo && MEDIA.includes(String(p.type || '').toLowerCase()) && (p.data || p.mediaUrl)) {
    media = await saveWaMedia(sql, p, p10).catch(e => ({ error: e.message, items: [] }));
    const cap = cleanMulti(p.text, 1000);
    text = [cap, `[${p.type}${media.summary ? ': ' + media.summary : media.error ? ' — not saved: ' + media.error : media.note ? ' — ' + media.note : ' saved'}]`].filter(Boolean).join('\n');
    await sql`UPDATE crm_lead_events SET text = ${text} WHERE id = ${evId}`;
  }
  const mediaTxt = media ? (media.error ? `; ${p.type} not saved (${media.error})` : `; ${p.type} ${media.note || 'saved'}${media.items.length ? `, ${media.items.length} item(s) read` : media.ocr ? ` (${media.ocr})` : ''}`) : '';
  const mediaEnquiry = async (leadId, owner, company) => {
    if (!media?.items?.length) return '';
    const [lr] = await sql`SELECT review FROM crm_leads WHERE id = ${leadId}`;
    if (lr?.review === 'pending') { await addPending(sql, leadId, toItems(media.items)); return `; ${media.items.length} item(s) kept on the lead for validation`; }
    const e = await autoEnquiry(sql, cfg, { lead_id: leadId, owner, source: 'WhatsApp', company, phone, by: 'WATI', items: toItems(media.items),
      remarks: `From a WhatsApp ${p.type}: ${media.summary}` }).catch(() => null);
    return e ? `; enquiry ${e.ref} ${e.created ? 'opened' : 'updated'} with the items` : '';
  };

  // already a BSC lead -> message goes to its timeline
  const [lead] = await sql.query(`SELECT id, owner_email, company, review FROM crm_leads WHERE ${d10('phone')} = $1 ORDER BY id DESC LIMIT 1`, [p10]);
  if (lead?.review === 'spam') return done(`spam number (lead #${lead.id} marked spam) — dropped`, lead.id);
  if (lead?.review === 'not_bsc') return done(`marked not a BSC lead (lead #${lead.id}) — dropped`, lead.id);
  // an old WhatsApp lead left out of the app (backlog before 7 Dec 2026): the customer wrote again → back to To validate
  if (lead?.review === 'skipped' || lead?.review === 'regret') { await sql`UPDATE crm_leads SET review = 'pending', created_at = now(), updated_at = now() WHERE id = ${lead.id}`; lead.review = 'pending'; }
  if (lead) {
    await sql`UPDATE crm_leads SET last_inbound_at = now() WHERE id = ${lead.id}`;
    let logged;
    if (media) {   // every picture gets its own timeline entry (normal messages are grouped per 2 hours)
      await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, done, owner_email, created_by)
        VALUES (${lead.id}, 'whatsapp', ${`WhatsApp ${p.type} received — see Attachments`}, ${text}, true, ${lead.owner_email}, 'WATI')`;
      logged = true;
    } else logged = await logMessage(sql, { leadId: lead.id, owner: lead.owner_email, text });
    const en = await mediaEnquiry(lead.id, lead.owner_email, lead.company);
    return done(`existing lead #${lead.id} (${lead.company})${logged ? ': message added to its timeline' : ''}${mediaTxt}${en}`, lead.id);
  }

  // remember the chat for this number
  const [c] = await sql`INSERT INTO crm_wa_contacts (phone, name, conv, msgs, operator, ad)
    VALUES (${phone}, ${name || null}, ${text}, ${text ? 1 : 0}, ${operator}, ${ad})
    ON CONFLICT (phone) DO UPDATE SET name = COALESCE(EXCLUDED.name, crm_wa_contacts.name),
      conv = right(CASE WHEN EXCLUDED.conv = '' THEN crm_wa_contacts.conv WHEN crm_wa_contacts.conv = '' THEN EXCLUDED.conv ELSE crm_wa_contacts.conv || E'\\n' || EXCLUDED.conv END, 3000),
      msgs = crm_wa_contacts.msgs + EXCLUDED.msgs, operator = COALESCE(EXCLUDED.operator, crm_wa_contacts.operator), ad = COALESCE(crm_wa_contacts.ad, EXCLUDED.ad), last_at = now()
    RETURNING *`;
  if (camp && !c.src) { c.src = 'WATI Campaign'; await sql`UPDATE crm_wa_contacts SET src = ${c.src} WHERE phone = ${phone}`; }

  // sorted earlier: Metfraa / Crayon / not a lead stay out, unless a WATI operator mapping now says BSC
  if (c.status !== 'pending') {
    const t = operator && c.decided_by !== 'hand' ? parseTarget(cfg.wati.operators[operator], cfg) : null;
    if (!(t && t.company === 'bsc')) return done(`${COMPANY_L[c.status] || c.status} chat — not a BSC lead`);
    c.status = 'pending';
  }

  // first message of a new number: ignore words, existing SAP customers
  if (c.msgs <= 1) {
    const words = (cfg.wati.ignoreWords || []).map(w => String(w).trim().toLowerCase()).filter(Boolean);
    const hit = words.find(w => new RegExp(`\\b${reEsc(w)}`, 'i').test(text));
    if (hit) { await sql`UPDATE crm_wa_contacts SET status = 'not_lead', how = 'ignore words', note = ${hit}, decided_at = now() WHERE phone = ${phone}`; return done(`not a lead: message mentions "${hit}" (Admin → WATI → ignore words)`); }
  }
  const chk = await sapCheck(sql, { company: '', phone });
  if (chk.status === 'existing' && cfg.wati.skipCustomers) {
    const logged = await logMessage(sql, { card: chk.code, text });
    return done(`existing SAP customer ${chk.code} (${chk.name || ''}) — not added as a lead${logged ? '; message added to the customer timeline' : ''}`);
  }

  // pre-filled text from the website / Google Ads WhatsApp button: source known and it is a Bharat Steel chat
  const tag = !c.src && (cfg.wati.tags || []).find(t => t.phrase && c.conv.toLowerCase().includes(String(t.phrase).toLowerCase()));
  if (tag) { c.src = clean(tag.source, 60); await sql`UPDATE crm_wa_contacts SET src = ${c.src} WHERE phone = ${phone}`; }
  let s;
  if (tag) { const k = keywordSort(c.conv, cfg); s = { company: 'bsc', category: k.found && k.company === 'bsc' ? k.category : null, how: 'pre-filled message', note: `${tag.phrase} → ${c.src}` }; }
  else s = await sortContact(c, cfg);
  // Dec 2026: with Vijayalakshmi validating every online lead, a chat Claude cannot place (e.g. "I need steel", "Get a Quote" + photos)
  // goes to her To validate list as a BSC lead — she forwards it or marks it Metfraa / Crayon / not a lead — instead of waiting in To sort
  if (s.pending && validating(cfg, 'whatsapp') && !/^only greetings/.test(s.note || '')) s = { company: 'bsc', category: null, how: 'to validate', note: s.note };
  if (s.pending) { await sql`UPDATE crm_wa_contacts SET note = ${s.note} WHERE phone = ${phone}`; return done(`to sort: ${s.note} — waiting for more messages or for someone to pick the company on the Leads screen`); }
  await sql`UPDATE crm_wa_contacts SET status = ${s.company}, category = ${s.category}, how = ${s.how}, note = ${s.note}, decided_by = 'auto', decided_at = now() WHERE phone = ${phone}`;
  const label = targetText(s, cfg);
  if (s.company === 'metfraa') {   // PEB enquiry on the shared number → send to the Metfraa Portal CRM
    const fwd = await forwardToMetfraa({ name: c.name, phone, text: c.conv, source: 'WhatsApp', campaign: c.src || c.ad || null });
    return done(`Metfraa chat (${s.how}${s.note ? ': ' + s.note : ''}) — ${fwd.ok ? 'sent to Metfraa CRM' : 'not a BSC lead'}`);
  }
  if (s.company !== 'bsc') return done(`${label} chat (${s.how}${s.note ? ': ' + s.note : ''}) — not a BSC lead`);
  const r = await contactToLead(sql, cfg, { ...c, category: s.category });
  if (r.duplicate && !r.id) return done('duplicate lead (same number arrived twice at once)');
  const who = r.owner ? `assigned to ${r.ownerName}` : 'unassigned';
  const note = r.notified ? (r.notified.ok ? ', owner told on WhatsApp' : `, owner not told: ${r.notified.message}`) : '';
  const en = r.id ? await mediaEnquiry(r.id, r.owner, c.name) : '';
  return done(`new lead #${r.id} — ${label} (${s.how}${s.note ? ': ' + s.note : ''}), ${who}${note}${chk.status === 'possible' ? `; may be SAP customer ${chk.suggest}` : ''}${mediaTxt}${en}`, r.id);
}

/* ---------------- website forms and Google Ads lead forms ---------------- */
const pick = (o, re) => { for (const [k, v] of Object.entries(o)) if (re.test(k) && String(v ?? '').trim()) return String(v).trim(); return ''; };
const FIELD = {
  name: /^(full[_ -]?name|name|your[_ -]?name|contact[_ -]?(name|person)|fname|first[_ -]?name)$/i,
  company: /company|firm|organi[sz]ation|business/i,
  phone: /phone|mobile|contact[_ -]?no|whatsapp|^tel/i,
  email: /e-?mail/i,
  city: /city|location|place|district/i,
  product: /product|material|category|item|service/i,
  message: /message|enquiry|inquiry|comments?|details|query|description|remarks|requirement/i
};
// paid or organic, from what /lead.js remembered about the visitor's first landing (gclid / utm_*)
export function webSource(a = {}) {
  const med = String(a.utm_medium || '').toLowerCase(), src = String(a.utm_source || '').toLowerCase();
  const camp = [a.utm_campaign, a.utm_term].filter(Boolean).join(' / ');
  const page = a.landing ? `landed on ${String(a.landing).replace(/^https?:\/\/[^/]+/, '').split('?')[0] || '/'}` : '';
  if (a.gclid || a.gbraid || a.wbraid || (src === 'google' && /cpc|ppc|paid/.test(med))) return { source: 'Google Ads – website', detail: [camp || 'Google Ads click', page].filter(Boolean).join(' · ') };
  if (/cpc|ppc|paid|display|cpm|social[_-]?paid/.test(med)) return { source: 'Website – paid campaign', detail: [src, camp, page].filter(Boolean).join(' · ') };
  const ref = a.referrer ? String(a.referrer).replace(/^https?:\/\//, '').split('/')[0] : '';
  return { source: 'Website – organic', detail: [src && `utm ${src}`, ref && !/bharatsteels\.in$/i.test(ref) ? `from ${ref}` : '', page].filter(Boolean).join(' · ') || null };
}

// x: { channel: 'web'|'gads', ext, ip, name, company, phone, email, city, product, message, extra, source, detail, test }
const formEnquiry = (sql, cfg, x, o) => autoEnquiry(sql, cfg, { source: enqSource(x.source, x.channel), source_detail: clean(x.detail, 160), company: o.company || x.name,
  contact: x.name, phone: o.phone, email: o.email, city: x.city, remarks: o.text, owner: o.owner, lead_id: o.lead_id, card_code: o.card_code, by: x.channel.toUpperCase(),
  items: toItems(x.product ? [{ item: x.product }] : [], 'Requirement to be confirmed') }).catch(() => null);
async function captureForm(x) {
  const sql = getSql();
  const phone = (() => { const d = phoneDigits(x.phone); return /^[6-9]\d{9}$/.test(d) ? d : d.length >= 8 ? '+' + d : ''; })();
  const email = emailOk(x.email) ? String(x.email).trim().toLowerCase() : '';
  const text = [x.product && `Product: ${x.product}`, x.message, x.extra].filter(Boolean).join('\n');
  const ins = await sql`INSERT INTO crm_lead_events (channel, ext_id, phone, name, text, ip, payload)
    VALUES (${x.test ? x.channel + '-test' : x.channel}, ${String(x.ext || Date.now() + Math.random())}, ${phone || email || null}, ${clean(x.name || x.company, 120) || null}, ${text || null}, ${x.ip || null}, ${JSON.stringify(x.raw || {})}::jsonb)
    ON CONFLICT (channel, ext_id) DO NOTHING RETURNING id`;
  if (!ins.length) return { result: 'duplicate (already received)' };
  const evId = ins[0].id;
  const done = async (result, leadId = null) => { await sql`UPDATE crm_lead_events SET result = ${result}, lead_id = ${leadId} WHERE id = ${evId}`; return { result, lead_id: leadId }; };
  const cfg = await loadConfig();
  if (!cfg.web.capture && !x.test) return done('not captured: website / Google Ads capture is off (Admin → Website & Google Ads)');
  if (x.dry) return done(`Google Ads test lead received OK (${clean(x.name, 60) || 'no name'}) — test leads are not added`);
  if (!phone && !email) return done('ignored: no phone number or email in the form');
  const p10 = phone.replace(/\D/g, '').slice(-10);
  const label = x.channel === 'gads' ? 'Google Ads lead form' : 'Website form';

  // already a lead -> note on it (and its owner sees it as a follow-up)
  const [lead] = await sql.query(`SELECT id, owner_email, company, review FROM crm_leads WHERE ($1 <> '' AND ${d10('phone')} = $1) OR ($2 <> '' AND lower(email) = $2) ORDER BY id DESC LIMIT 1`, [p10 || '', email]);
  if (lead?.review === 'spam') return done(`spam contact (lead #${lead.id} marked spam) — dropped`, lead.id);
  if (lead?.review === 'not_bsc') return done(`marked not a BSC lead (lead #${lead.id}) — dropped`, lead.id);
  if (lead?.review === 'regret') { await sql`UPDATE crm_leads SET review = 'pending', updated_at = now() WHERE id = ${lead.id}`; lead.review = 'pending'; }
  if (lead?.review === 'pending') {
    await addPending(sql, lead.id, toItems(x.product ? [{ item: x.product }] : [], ''), `${label} filled again:\n${text}`);
    return done(`lead #${lead.id} (${lead.company}) is waiting for validation — the new form is added to it`, lead.id);
  }
  if (lead && validating(cfg, x.channel)) {   // Dec 2026: a known lead filling the form again goes back to To validate (no automatic follow-up)
    await sql`UPDATE crm_leads SET review = 'pending', last_inbound_at = now(), updated_at = now() WHERE id = ${lead.id}`;
    await addPending(sql, lead.id, toItems(x.product ? [{ item: x.product }] : [], ''), `${label} filled again:\n${text}`);
    return done(`existing lead #${lead.id} (${lead.company}) filled the form again — back in To validate`, lead.id);
  }
  if (lead) {
    await sql`UPDATE crm_leads SET last_inbound_at = now() WHERE id = ${lead.id}`;
    await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, follow_up_at, done, owner_email, created_by)
      VALUES (${lead.id}, 'call', ${label + ' filled again — call back'}, ${text || null}, ${istToday()}, false, ${lead.owner_email}, ${x.channel.toUpperCase()})`;
    const e = await formEnquiry(sql, cfg, x, { phone, email, text, lead_id: lead.id, owner: lead.owner_email, company: x.company || lead.company });
    return done(`existing lead #${lead.id} (${lead.company}): call-back follow-up added for its owner${e ? `; enquiry ${e.ref}${e.created ? ' opened' : ' updated'}` : ''}`, lead.id);
  }
  // existing SAP customer -> follow-up for the customer's salesperson (not a new lead)
  const chk = await sapCheck(sql, { company: x.company || '', phone, email, city: x.city });
  // existing SAP customers also wait for validation when it is on (Dec 2026); the old direct call-back path only runs with validation off
  if (chk.status === 'existing' && cfg.wati.skipCustomers && !validating(cfg, x.channel)) {
    const [u] = await sql`SELECT COALESCE(us.email, 'emp:' || lower(us.emp_code), 'uid:' || us.id) AS k, us.name FROM crm_customers c JOIN crm_users us ON us.slp_code = c.slp_code AND us.active
      WHERE c.card_code = ${chk.code} LIMIT 1`;
    const k = keywordSort(text, cfg);
    const owner = u?.k || await pickOwner(sql, cfg, k.found && k.company === 'bsc' ? k.category : null);
    await sql`INSERT INTO crm_activities (card_code, type, subject, notes, follow_up_at, done, owner_email, created_by)
      VALUES (${chk.code}, 'call', ${label + ' from existing customer — call back'}, ${[x.name && 'From: ' + x.name, text].filter(Boolean).join('\n') || null}, ${istToday()}, false, ${owner}, ${x.channel.toUpperCase()})`;
    const [on] = !u && owner ? await sql`SELECT name FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}` : [];
    const e = await formEnquiry(sql, cfg, x, { phone, email, text, owner, card_code: chk.code, company: chk.name || x.company });
    return done(`existing SAP customer ${chk.code} (${chk.name || ''}) — call-back follow-up for ${u?.name || on?.name || 'nobody (no owner set)'}${e ? `; enquiry ${e.ref}${e.created ? ' opened' : ' updated'}` : ''}`);
  }
  const k = keywordSort([x.product, x.message].join(' '), cfg);
  const category = k.found && k.company === 'bsc' ? k.category : null;
  const r = await createInboundLead(sql, cfg, { channel: x.channel, name: x.name, company: x.company, phone, email, city: x.city, text, textLabel: label,
    source: x.source, source_detail: clean(x.detail, 300) || null, category, product: clean(x.product, 120) });
  if (r.duplicate) return done('duplicate lead');
  await audit(x.channel.toUpperCase(), 'lead_captured', { id: r.id, source: x.source });
  const cat = category ? ' – ' + catLabel(cfg, category) : '';
  return done(`new lead #${r.id} (${x.source}${cat}), ${r.review ? 'waiting for validation by ' + (r.ownerName || 'the online-leads owner') : r.owner ? 'assigned to ' + r.ownerName : 'unassigned'}${r.notified ? (r.notified.ok ? ', owner told on WhatsApp' : ', owner not told: ' + r.notified.message) : ''}`, r.id);
}

// body from /lead.js: { id, f: {form fields}, a: {gclid, utm_*, landing, referrer}, page, ms, hp }
export async function handleWeb(body, { ip, test = false } = {}) {
  const b = body || {}, f = b.f && typeof b.f === 'object' ? b.f : {};
  if (b.hp) return { result: 'ignored (spam trap)' };
  if (!test && Number(b.ms) > 0 && Number(b.ms) < 2500) return { result: 'ignored (filled too fast — bot)' };
  if (ip && !test) {
    const [{ n }] = await getSql()`SELECT COUNT(*)::int AS n FROM crm_lead_events WHERE channel = 'web' AND ip = ${ip} AND received_at > now() - interval '1 hour'`;
    if (n >= 20) return { result: 'ignored (too many from this network)' };
  }
  const used = new Set(), get = key => { for (const [k, v] of Object.entries(f)) if (!used.has(k) && FIELD[key].test(k) && String(v ?? '').trim()) { used.add(k); return clean(v, key === 'message' ? 2000 : 200); } return ''; };
  const v = {}; for (const key of ['email', 'phone', 'name', 'company', 'city', 'product', 'message']) v[key] = get(key);
  const extra = Object.entries(f).filter(([k, val]) => !used.has(k) && !/^(_|g-recaptcha|cf-|submit|website_url|hp)/i.test(k) && String(val ?? '').trim()).map(([k, val]) => `${k}: ${clean(val, 300)}`).join('\n');
  const src = webSource(b.a || {});
  return captureForm({ channel: 'web', ext: b.id, ip, ...v, extra, source: src.source, detail: [src.detail, b.page && `form on ${String(b.page).replace(/^https?:\/\/[^/]+/, '')}`].filter(Boolean).join(' · '), test, raw: { f, a: b.a, page: b.page } });
}

// Google Ads lead form webhook: { google_key, lead_id, user_column_data:[{column_id, column_name, string_value}], campaign_id, form_id, gcl_id, is_test }
export async function handleGads(body, { test = false } = {}) {
  const b = body || {};
  const cols = Array.isArray(b.user_column_data) ? b.user_column_data : [];
  const val = id => clean(cols.find(c => String(c.column_id || '').toUpperCase() === id)?.string_value, 300);
  const KNOWN = ['FULL_NAME', 'FIRST_NAME', 'LAST_NAME', 'PHONE_NUMBER', 'EMAIL', 'WORK_EMAIL', 'COMPANY_NAME', 'CITY', 'POSTAL_CODE', 'JOB_TITLE', 'WORK_PHONE'];
  const name = val('FULL_NAME') || [val('FIRST_NAME'), val('LAST_NAME')].filter(Boolean).join(' ');
  const extra = cols.filter(c => !KNOWN.includes(String(c.column_id || '').toUpperCase()) && c.string_value)
    .map(c => `${clean(c.column_name || c.column_id, 120)}: ${clean(c.string_value, 500)}`).join('\n');
  // Google's "Send test data" always uses the same lead_id, so each test click is logged under its own id (real leads keep theirs: retries stay single)
  // the form's own "which product…" question becomes the enquiry's product line
  const prodCol = cols.find(c => !KNOWN.includes(String(c.column_id || '').toUpperCase()) && /product|material|item/i.test(String(c.column_name || c.column_id || '')) && c.string_value);
  const r = await captureForm({ channel: 'gads', ext: b.is_test ? `test:${b.lead_id || ''}:${Date.now()}` : (b.lead_id || null), name, company: val('COMPANY_NAME'), phone: val('PHONE_NUMBER') || val('WORK_PHONE'), email: val('EMAIL') || val('WORK_EMAIL'),
    city: [val('CITY'), val('POSTAL_CODE')].filter(Boolean).join(' '), message: [val('JOB_TITLE') && 'Job title: ' + val('JOB_TITLE'), extra].filter(Boolean).join('\n'),
    product: prodCol ? clean(prodCol.string_value, 120) : '', source: 'Google Ads – lead form', detail: [b.campaign_id && `campaign ${b.campaign_id}`, b.form_id && `form ${b.form_id}`, b.is_test && 'TEST'].filter(Boolean).join(' · '),
    test, dry: !!b.is_test && !test, raw: b });
  return r;
}
