// Campaigns: one WhatsApp (WATI template) and/or email message to a chosen audience.
// Audience: everyone | leads + open enquiries (not yet customers) | SAP customers only — filtered by product type
// (HR Plate & Structurals / Trading / TMT, from the lead category, the enquiry items and the customer's SAP invoices).
// WhatsApp goes to WATI in ONE call, so WATI shows it as a single campaign; replies are matched back to the campaign.
// Email goes from connect@bharatsteels.in (Microsoft 365, Graph) a little at a time (Microsoft allows ~30 mails a minute),
// carried on by the 15-minute job and by the Campaigns screen while it is open; every mail has an unsubscribe link.
import crypto from 'node:crypto';
import { send, audit, clean, cleanMulti, isAdmin, loadConfig } from './_lib.js';
import { waNumber, watiBase, watiTplList, graphSend, graphReady, whatsappReady, appUrl } from './_notify.js';

const MAILBOX = () => String(process.env.CAMPAIGN_MAILBOX || 'connect@bharatsteels.in').trim();
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const p10 = v => String(v || '').replace(/\D/g, '').slice(-10);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function campSchema(sql) {
  await sql`CREATE TABLE IF NOT EXISTS crm_campaigns (id SERIAL PRIMARY KEY, name TEXT NOT NULL, channels JSONB NOT NULL DEFAULT '[]', audience TEXT NOT NULL,
    products JSONB NOT NULL DEFAULT '[]', wa_template TEXT, wa_params JSONB NOT NULL DEFAULT '{}', em_subject TEXT, em_html TEXT, mailbox TEXT,
    status TEXT NOT NULL DEFAULT 'sending', wa_result TEXT, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), done_at TIMESTAMPTZ)`;
  await sql`CREATE TABLE IF NOT EXISTS crm_campaign_rcpt (id SERIAL PRIMARY KEY, campaign_id INT NOT NULL, kind TEXT, ref TEXT, company TEXT, contact TEXT,
    phone TEXT, email TEXT, products TEXT,
    wa_status TEXT, wa_ext TEXT, wa_at TIMESTAMPTZ, wa_err TEXT,
    em_status TEXT, em_at TIMESTAMPTZ, em_err TEXT,
    replied_at TIMESTAMPTZ, reply_text TEXT, unsub_at TIMESTAMPTZ)`;
  await sql`CREATE INDEX IF NOT EXISTS crm_campaign_rcpt_c ON crm_campaign_rcpt(campaign_id)`;
  await sql`CREATE INDEX IF NOT EXISTS crm_campaign_rcpt_p ON crm_campaign_rcpt(phone)`;
  await sql`CREATE INDEX IF NOT EXISTS crm_campaign_rcpt_em ON crm_campaign_rcpt(em_status)`;
  await sql`CREATE TABLE IF NOT EXISTS crm_campaign_optout (address TEXT PRIMARY KEY, channel TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(), campaign_id INT)`;
}

// product types from free text, with the same words the WhatsApp sorter uses
function typer(cfg) {
  const cats = (cfg.wati?.categories || []).map(c => ({ key: c.key, label: c.label, re: (c.words || []).length
    ? new RegExp(`\\b(${c.words.map(w => String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i') : null }));
  return { cats, of: (txt, known) => { const s = new Set(); if (known && cats.some(c => c.key === known)) s.add(known);
    const t = String(txt || ''); cats.forEach(c => { if (c.re && c.re.test(t)) s.add(c.key); }); return s; } };
}

// everyone who can receive the campaign, one entry per person (merged on mobile or email)
export async function buildAudience(sql, cfg, { audience = 'all', products = [] }) {
  const T = typer(cfg), want = new Set((products || []).filter(Boolean)), out = [];
  const byPhone = new Map(), byMail = new Map();
  const add = r => {
    r.phone = waNumber(r.phone) || ''; r.email = String(r.email || '').split(/[;,\s]+/).find(e => EMAIL_RE.test(e))?.toLowerCase() || '';
    if (!r.phone && !r.email) return;
    const hit = (r.phone && byPhone.get(p10(r.phone))) || (r.email && byMail.get(r.email));
    if (hit?.customer) return;
    if (hit) {   // same person: keep the first (customers are added first), fill what it lacks
      if (!hit.phone && r.phone) { hit.phone = r.phone; byPhone.set(p10(r.phone), hit); }
      if (!hit.email && r.email) { hit.email = r.email; byMail.set(r.email, hit); }
      r.types.forEach(t => hit.types.add(t)); return;
    }
    out.push(r); if (r.phone) byPhone.set(p10(r.phone), r); if (r.email) byMail.set(r.email, r);
  };
  const custCodes = new Set();
  if (audience === 'all' || audience === 'customers') {
    const inv = await sql`SELECT card_code, string_agg(data->>'Items', ' ') AS items FROM crm_sap WHERE section = 'invoices' AND doc_date > now() - interval '730 days' GROUP BY card_code`;
    const I = new Map(inv.map(x => [x.card_code, x.items]));
    const cs = await sql`SELECT card_code, name, phone, email, data FROM crm_customers WHERE in_sap AND NOT frozen`;
    for (const c of cs) {
      custCodes.add(c.card_code);
      add({ kind: 'customer', ref: c.card_code, company: c.name, contact: clean(c.data?.CntctPrsn || '', 120), phone: c.phone || c.data?.Cellular || c.data?.Phone1, email: c.email || c.data?.E_Mail,
        types: T.of(I.get(c.card_code) || '') });
    }
  }
  if (audience === 'leads') {   // "not yet customers": also leave out anyone whose mobile / email belongs to an SAP customer
    const cs = await sql`SELECT card_code, phone, email, data FROM crm_customers WHERE in_sap`;
    cs.forEach(c => { custCodes.add(c.card_code); const ph = p10(c.phone || c.data?.Cellular || c.data?.Phone1), em = String(c.email || c.data?.E_Mail || '').toLowerCase().trim();
      if (ph.length === 10) byPhone.set(ph, { customer: true, types: new Set() }); if (em) byMail.set(em, { customer: true, types: new Set() }); });
  }
  if (audience === 'all' || audience === 'leads') {
    const isCust = x => x.card_code && (custCodes.has(x.card_code) || x.sap_status === 'existing');
    const leads = await sql`SELECT id, company, contact, phone, email, category, product, notes, card_code, sap_status FROM crm_leads
      WHERE stage NOT IN ('won', 'lost') AND NOT hidden AND (review IS NULL OR review = 'regret')`;
    for (const l of leads) if (!(audience === 'leads' && (l.card_code || l.sap_status === 'existing')) && !isCust(l))
      add({ kind: 'lead', ref: String(l.id), company: l.company, contact: l.contact, phone: l.phone, email: l.email, types: T.of(`${l.product || ''} ${l.notes || ''}`, l.category) });
    const enq = await sql`SELECT id, ref, company, contact, phone, email, items, card_code, sap_status FROM crm_enquiries WHERE status IN ('received', 'quoted', 'rejected')`;
    for (const e of enq) if (!(audience === 'leads' && (e.card_code || e.sap_status === 'existing')) && !isCust(e))
      add({ kind: 'enquiry', ref: e.ref, company: e.company, contact: e.contact, phone: e.phone, email: e.email,
        types: T.of((Array.isArray(e.items) ? e.items : []).map(i => `${i.product || ''} ${i.grade || ''} ${i.size || ''}`).join(' ')) });
  }
  const opt = new Set((await sql`SELECT address FROM crm_campaign_optout`).map(o => o.address));
  const list = out.filter(r => !want.size || [...r.types].some(t => want.has(t))).map(r => ({ ...r,
    wa_ok: !!r.phone && !opt.has('wa:' + p10(r.phone)), em_ok: !!r.email && !opt.has('em:' + r.email) }));
  return { list, cats: T.cats.map(c => ({ key: c.key, label: c.label })) };
}

const fill = (txt, r) => String(txt || '').replace(/\{\s*(name|contact)\s*\}/gi, r.contact || r.company || 'Sir / Madam').replace(/\{\s*company\s*\}/gi, r.company || '');
const sign = id => crypto.createHmac('sha256', process.env.SESSION_SECRET || 'x').update('unsub:' + id).digest('base64url').slice(0, 16);
export const unsubLink = id => `${appUrl()}/u/${id}.${sign(id)}`;

function emailHtml(c, r) {
  const raw = fill(c.em_html, r);
  const body = /<(p|div|table|br|h\d|img|a)\b/i.test(raw) ? raw : `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#1E1D1D">${esc(raw).replace(/\n/g, '<br>')}</div>`;
  return `${body}<div style="font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#8a8f98;margin-top:28px;border-top:1px solid #e3e8f0;padding-top:10px">
    Bharat Steel (Chennai) Pvt. Ltd. · www.bharatsteels.in · You received this because you are in touch with us.
    <a href="${unsubLink(r.id)}" style="color:#8a8f98">Unsubscribe</a> from these mails.</div>`;
}

// WhatsApp: the whole list in one WATI call → one campaign in WATI
async function sendWhatsApp(sql, c, rcpts) {
  if (!whatsappReady()) return 'WhatsApp is not set up (WATI_* settings)';
  const token = String(process.env.WATI_TOKEN || '').trim();
  const params = r => Object.entries(c.wa_params || {}).map(([name, v]) => ({ name,
    value: String((v?.src === 'name' ? (r.contact || r.company || 'Sir / Madam') : v?.src === 'company' ? (r.company || 'Sir / Madam') : fill(v?.text, r)) || '-').slice(0, 900) }));
  const broadcast = ('CRM_Campaign_' + c.name).replace(/[^A-Za-z0-9]+/g, '_').slice(0, 80);
  const results = [];
  for (let i = 0; i < rcpts.length; i += 2000) {   // one call per 2,000 numbers (a normal campaign is a single call)
    const part = rcpts.slice(i, i + 2000);
    try {
      const r = await fetch(`${watiBase()}/api/v1/sendTemplateMessages`, { method: 'POST', signal: AbortSignal.timeout(60000),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: /^bearer /i.test(token) ? token : `Bearer ${token}` },
        body: JSON.stringify({ template_name: c.wa_template, broadcast_name: broadcast, receivers: part.map(r => ({ whatsappNumber: r.phone, customParams: params(r) })) }) });
      const text = await r.text(); let d = {}; try { d = JSON.parse(text); } catch { /* not json */ }
      if (!r.ok || d.result === false) {
        const why = `WATI ${r.status}: ${String(d.info || d.message || text).slice(0, 200)}`;
        await sql`UPDATE crm_campaign_rcpt SET wa_status = 'failed', wa_err = ${why}, wa_at = now() WHERE id = ANY(${part.map(x => x.id)})`;
        results.push(why); continue;
      }
      const got = new Map((d.receivers || []).map(x => [p10(x.waId || x.whatsappNumber), x]));
      for (const x of part) {
        const g = got.get(p10(x.phone));
        const bad = g && (g.isValidWhatsAppNumber === false || (g.errors && g.errors.length));
        await sql`UPDATE crm_campaign_rcpt SET wa_status = ${bad ? 'failed' : 'sent'}, wa_ext = ${g?.localMessageId ? String(g.localMessageId) : null},
          wa_err = ${bad ? String(JSON.stringify(g.errors || 'not a WhatsApp number')).slice(0, 200) : null}, wa_at = now() WHERE id = ${x.id}`;
      }
      results.push(`${part.length} sent to WATI`);
    } catch (e) {
      await sql`UPDATE crm_campaign_rcpt SET wa_status = 'failed', wa_err = ${e.message.slice(0, 200)}, wa_at = now() WHERE id = ANY(${part.map(x => x.id)})`;
      results.push(e.message);
    }
  }
  return results.join('; ') + ` · WATI campaign "${broadcast}"`;
}

// emails waiting in any running campaign: a few at a time, ~28 a minute (Microsoft's limit is 30)
export async function campTick(sql, budgetMs = 50000) {
  const t0 = Date.now(); let sent = 0, failed = 0;
  if (!graphReady()) return { sent, failed, note: 'Microsoft 365 sending is not set up' };
  while (Date.now() - t0 < budgetMs - 4000) {
    const [r] = await sql`UPDATE crm_campaign_rcpt SET em_status = 'sending', em_at = now() WHERE id = (
        SELECT r.id FROM crm_campaign_rcpt r JOIN crm_campaigns c ON c.id = r.campaign_id
        WHERE c.status = 'sending' AND (r.em_status = 'pending' OR (r.em_status = 'sending' AND r.em_at < now() - interval '10 minutes'))
        ORDER BY r.id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
    if (!r) break;
    const [c] = await sql`SELECT * FROM crm_campaigns WHERE id = ${r.campaign_id}`;
    const [o] = await sql`SELECT 1 FROM crm_campaign_optout WHERE address = ${'em:' + r.email}`;
    if (o) { await sql`UPDATE crm_campaign_rcpt SET em_status = 'skipped', em_err = 'unsubscribed' WHERE id = ${r.id}`; continue; }
    try {
      await graphSend({ box: c.mailbox || MAILBOX(), to: r.email, subject: fill(c.em_subject, r), html: emailHtml(c, r) });
      await sql`UPDATE crm_campaign_rcpt SET em_status = 'sent', em_at = now(), em_err = NULL WHERE id = ${r.id}`; sent++;
    } catch (e) {
      const msg = String(e.message || e).slice(0, 300);
      // throttled / mailbox not allowed: stop this round and try again later (not the person's fault)
      if (/429|throttl|ApplicationThrottled|MailboxConcurrency/i.test(msg)) { await sql`UPDATE crm_campaign_rcpt SET em_status = 'pending' WHERE id = ${r.id}`; break; }
      if (/403|AccessDenied|ErrorAccessDenied|not authorized/i.test(msg)) {
        await sql`UPDATE crm_campaign_rcpt SET em_status = 'pending', em_err = ${msg} WHERE id = ${r.id}`;
        await sql`UPDATE crm_campaigns SET wa_result = COALESCE(wa_result, '') || ${' · Email paused: ' + msg.slice(0, 160)} WHERE id = ${c.id} AND COALESCE(wa_result, '') NOT LIKE '%Email paused%'`;
        return { sent, failed, error: msg };
      }
      await sql`UPDATE crm_campaign_rcpt SET em_status = 'failed', em_err = ${msg} WHERE id = ${r.id}`; failed++;
    }
    await new Promise(z => setTimeout(z, 2100));
  }
  await sql`UPDATE crm_campaigns c SET status = 'done', done_at = now() WHERE status = 'sending'
    AND NOT EXISTS (SELECT 1 FROM crm_campaign_rcpt r WHERE r.campaign_id = c.id AND r.em_status IN ('pending', 'sending'))`;
  return { sent, failed };
}

// a WhatsApp message from someone a campaign reached in the last 30 days: counted as a reply to that campaign
export async function campaignReply(sql, phone, text) {
  const k = p10(phone); if (!k) return null;
  const [r] = await sql`SELECT r.id, c.name FROM crm_campaign_rcpt r JOIN crm_campaigns c ON c.id = r.campaign_id
    WHERE right(r.phone, 10) = ${k} AND r.wa_status IN ('sent', 'delivered', 'read', 'replied') AND r.wa_at > now() - interval '30 days' ORDER BY r.wa_at DESC LIMIT 1`;
  if (!r) return null;
  await sql`UPDATE crm_campaign_rcpt SET wa_status = 'replied', replied_at = COALESCE(replied_at, now()),
    reply_text = left(CASE WHEN reply_text IS NULL THEN ${String(text || '')} ELSE reply_text || E'\n' || ${String(text || '')} END, 1000) WHERE id = ${r.id}`;
  if (/^\s*(stop|unsubscribe|remove me|don'?t send)\b/i.test(String(text || ''))) await sql`INSERT INTO crm_campaign_optout (address, channel) VALUES (${'wa:' + k}, 'whatsapp') ON CONFLICT DO NOTHING`;
  return r.name;
}
// WATI delivery / read status for a campaign message
export async function campaignStatus(sql, ids, phone, st) {
  const rank = { sent: 0, delivered: 1, read: 2, replied: 3 };
  let rows = ids.length ? await sql`SELECT id, wa_status FROM crm_campaign_rcpt WHERE wa_ext = ANY(${ids})` : [];
  if (!rows.length && phone) rows = await sql`SELECT id, wa_status FROM crm_campaign_rcpt WHERE right(phone, 10) = ${p10(phone)} AND wa_at > now() - interval '3 days' ORDER BY wa_at DESC LIMIT 1`;
  for (const r of rows) if (st === 'failed' ? r.wa_status === 'sent' : (rank[st] ?? -1) > (rank[r.wa_status] ?? -1))
    await sql`UPDATE crm_campaign_rcpt SET wa_status = ${st} WHERE id = ${r.id}`;
  return rows.length;
}
export async function campUnsub(sql, t) {
  const [id, sig] = String(t || '').split('.');
  if (!/^\d+$/.test(id || '') || sig !== sign(Number(id))) return false;
  const [r] = await sql`UPDATE crm_campaign_rcpt SET unsub_at = COALESCE(unsub_at, now()) WHERE id = ${Number(id)} RETURNING email, campaign_id`;
  if (r?.email) await sql`INSERT INTO crm_campaign_optout (address, channel, campaign_id) VALUES (${'em:' + r.email}, 'email', ${r.campaign_id}) ON CONFLICT DO NOTHING`;
  return !!r;
}

export async function campaignsApi(sql, me, b, res) {
  const a = String(b.action || '');
  if (!a.startsWith('camp_')) return false;
  if (!isAdmin(me)) { send(res, 403, { error: 'Campaigns are for admins' }); return true; }
  const cfg = await loadConfig();

  if (a === 'camp_meta') {
    let templates = [];
    try { templates = (await watiTplList(!!b.fresh)).filter(t => /approved/i.test(String(t.status || ''))).map(t => {
      const names = txt => [...String(txt || '').matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g)].map(m => m[1]);
      return { name: t.elementName, category: t.category || '', body: String(t.bodyOriginal || t.body || '').slice(0, 1000),
        header: t.header?.typeString || t.header?.type || '', vars: [...new Set([...names(JSON.stringify(t.header || '')), ...names(t.bodyOriginal || t.body || '')])] };
    }).sort((x, y) => x.name.localeCompare(y.name)); } catch { /* WATI unreachable */ }
    send(res, 200, { templates, cats: typer(cfg).cats.map(c => ({ key: c.key, label: c.label })), mailbox: MAILBOX(), wa: whatsappReady(), email: graphReady() }); return true;
  }
  if (a === 'camp_preview') {
    const { list, cats } = await buildAudience(sql, cfg, { audience: b.audience, products: b.products });
    const by = k => list.filter(r => r.kind === k).length;
    const per = Object.fromEntries(cats.map(c => [c.key, list.filter(r => r.types.has(c.key)).length]));
    send(res, 200, { total: list.length, wa: list.filter(r => r.wa_ok).length, em: list.filter(r => r.em_ok).length,
      kinds: { customer: by('customer'), lead: by('lead'), enquiry: by('enquiry') }, per, untyped: list.filter(r => !r.types.size).length,
      sample: list.slice(0, 15).map(r => ({ kind: r.kind, company: r.company, phone: r.phone, email: r.email, types: [...r.types] })) });
    return true;
  }
  if (a === 'camp_test') {   // to the admin's own number / address, with made-up name and company
    const fake = { id: 0, contact: 'Test Name', company: 'Test Company' }, c = { name: 'Test', wa_template: clean(b.wa_template, 120), wa_params: b.wa_params || {},
      em_subject: clean(b.em_subject, 200), em_html: String(b.em_html || '').slice(0, 200000), mailbox: MAILBOX() };
    const out = {};
    if (b.phone) {
      const ph = waNumber(b.phone); if (!ph) out.wa = 'Not a valid mobile number';
      else { const tmp = await sql`INSERT INTO crm_campaign_rcpt (campaign_id, kind, company, contact, phone) VALUES (0, 'test', 'Test Company', 'Test Name', ${ph}) RETURNING *`;
        out.wa = await sendWhatsApp(sql, c, tmp); const [z] = await sql`SELECT wa_status, wa_err FROM crm_campaign_rcpt WHERE id = ${tmp[0].id}`;
        out.wa = z.wa_status === 'sent' ? 'Sent to WATI — check the phone' : 'Failed: ' + (z.wa_err || out.wa);
        await sql`DELETE FROM crm_campaign_rcpt WHERE id = ${tmp[0].id}`; }
    }
    if (b.email) {
      if (!EMAIL_RE.test(String(b.email).trim())) out.em = 'Not a valid email';
      else try { await graphSend({ box: MAILBOX(), to: String(b.email).trim(), subject: '[TEST] ' + fill(c.em_subject, fake), html: emailHtml(c, fake) }); out.em = `Sent from ${MAILBOX()} — check the inbox`; }
      catch (e) { out.em = 'Failed: ' + e.message + (/403|AccessDenied/i.test(e.message) ? ` — ${MAILBOX()} must be added to the Microsoft 365 group the CRM app is allowed to send from` : ''); }
    }
    send(res, 200, out); return true;
  }
  if (a === 'camp_send') {
    const name = clean(b.name, 120), ch = (b.channels || []).filter(x => ['whatsapp', 'email'].includes(x));
    if (!name) { send(res, 400, { error: 'Give the campaign a name' }); return true; }
    if (!ch.length) { send(res, 400, { error: 'Pick WhatsApp, Email or both' }); return true; }
    if (!['all', 'leads', 'customers'].includes(b.audience)) { send(res, 400, { error: 'Pick who it goes to' }); return true; }
    if (ch.includes('whatsapp') && !clean(b.wa_template, 120)) { send(res, 400, { error: 'Pick the WhatsApp template' }); return true; }
    if (ch.includes('email') && (!clean(b.em_subject, 200) || !String(b.em_html || '').trim())) { send(res, 400, { error: 'Write the email subject and message' }); return true; }
    const { list } = await buildAudience(sql, cfg, { audience: b.audience, products: b.products });
    const wa = ch.includes('whatsapp') ? list.filter(r => r.wa_ok) : [], em = ch.includes('email') ? list.filter(r => r.em_ok) : [];
    if (!wa.length && !em.length) { send(res, 400, { error: 'Nobody in this audience has a WhatsApp number / email to send to' }); return true; }
    const [c] = await sql`INSERT INTO crm_campaigns (name, channels, audience, products, wa_template, wa_params, em_subject, em_html, mailbox, created_by)
      VALUES (${name}, ${JSON.stringify(ch)}::jsonb, ${b.audience}, ${JSON.stringify(b.products || [])}::jsonb, ${clean(b.wa_template, 120) || null}, ${JSON.stringify(b.wa_params || {})}::jsonb,
        ${clean(b.em_subject, 200) || null}, ${String(b.em_html || '').slice(0, 200000) || null}, ${MAILBOX()}, ${me.email}) RETURNING *`;
    const rows = list.filter(r => (ch.includes('whatsapp') && r.wa_ok) || (ch.includes('email') && r.em_ok));
    for (let i = 0; i < rows.length; i += 500) {
      const part = rows.slice(i, i + 500);
      await sql.query(`INSERT INTO crm_campaign_rcpt (campaign_id, kind, ref, company, contact, phone, email, products, wa_status, em_status)
        SELECT $1, x.kind, x.ref, x.company, x.contact, x.phone, x.email, x.products, x.wa, x.em FROM jsonb_to_recordset($2::jsonb)
        AS x(kind text, ref text, company text, contact text, phone text, email text, products text, wa text, em text)`,
        [c.id, JSON.stringify(part.map(r => ({ kind: r.kind, ref: r.ref, company: r.company, contact: r.contact || '', phone: ch.includes('whatsapp') && r.wa_ok ? r.phone : null,
          email: ch.includes('email') && r.em_ok ? r.email : null, products: [...r.types].join(','),
          wa: ch.includes('whatsapp') && r.wa_ok ? 'queued' : null, em: ch.includes('email') && r.em_ok ? 'pending' : null })))]);
    }
    let waRes = null;
    if (wa.length) {
      const rc = await sql`SELECT * FROM crm_campaign_rcpt WHERE campaign_id = ${c.id} AND wa_status = 'queued' ORDER BY id`;
      waRes = await sendWhatsApp(sql, c, rc);
      await sql`UPDATE crm_campaigns SET wa_result = ${waRes} WHERE id = ${c.id}`;
    }
    if (!em.length) await sql`UPDATE crm_campaigns SET status = 'done', done_at = now() WHERE id = ${c.id}`;
    await audit(me.email, 'campaign_send', { id: c.id, name, audience: b.audience, products: b.products, wa: wa.length, em: em.length });
    send(res, 200, { ok: true, id: c.id, wa: wa.length, em: em.length, wa_result: waRes }); return true;
  }
  if (a === 'camp_list') {
    const rows = await sql`SELECT c.id, c.name, c.channels, c.audience, c.products, c.wa_template, c.em_subject, c.status, c.wa_result, c.created_by, c.created_at, c.done_at,
      COUNT(r.id) FILTER (WHERE r.wa_status IS NOT NULL)::int AS wa_total,
      COUNT(r.id) FILTER (WHERE r.wa_status IN ('sent', 'delivered', 'read', 'replied'))::int AS wa_sent,
      COUNT(r.id) FILTER (WHERE r.wa_status IN ('delivered', 'read', 'replied'))::int AS wa_delivered,
      COUNT(r.id) FILTER (WHERE r.wa_status IN ('read', 'replied'))::int AS wa_read,
      COUNT(r.id) FILTER (WHERE r.wa_status = 'replied')::int AS wa_replied,
      COUNT(r.id) FILTER (WHERE r.wa_status = 'failed')::int AS wa_failed,
      COUNT(r.id) FILTER (WHERE r.em_status IS NOT NULL)::int AS em_total,
      COUNT(r.id) FILTER (WHERE r.em_status = 'sent')::int AS em_sent,
      COUNT(r.id) FILTER (WHERE r.em_status IN ('pending', 'sending'))::int AS em_pending,
      COUNT(r.id) FILTER (WHERE r.em_status = 'failed')::int AS em_failed,
      COUNT(r.id) FILTER (WHERE r.unsub_at IS NOT NULL)::int AS unsub
      FROM crm_campaigns c LEFT JOIN crm_campaign_rcpt r ON r.campaign_id = c.id GROUP BY c.id ORDER BY c.id DESC LIMIT 200`;
    send(res, 200, { rows }); return true;
  }
  if (a === 'camp_get') {
    const [c] = await sql`SELECT * FROM crm_campaigns WHERE id = ${Number(b.id)}`;
    if (!c) { send(res, 404, { error: 'Not found' }); return true; }
    const rcpts = await sql`SELECT * FROM crm_campaign_rcpt WHERE campaign_id = ${c.id} ORDER BY (replied_at IS NULL), id LIMIT 20000`;
    send(res, 200, { c, rcpts }); return true;
  }
  if (a === 'camp_tick') { send(res, 200, await campTick(sql, 45000)); return true; }
  if (a === 'camp_stop') {
    await sql`UPDATE crm_campaigns SET status = 'stopped', done_at = now() WHERE id = ${Number(b.id)} AND status = 'sending'`;
    await sql`UPDATE crm_campaign_rcpt SET em_status = 'skipped', em_err = 'campaign stopped' WHERE campaign_id = ${Number(b.id)} AND em_status = 'pending'`;
    await audit(me.email, 'campaign_stop', { id: Number(b.id) });
    send(res, 200, { ok: true }); return true;
  }
  send(res, 400, { error: 'Unknown campaign action' }); return true;
}
