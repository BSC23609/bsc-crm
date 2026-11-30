// Inbound lead capture. WhatsApp (WATI webhook) now; website and Google Ads forms reuse createInboundLead later.
//
// WATI → Settings → Webhooks → add  https://crm.bharatsteels.in/hook/wati?t=<token from Admin → WATI>
//   events: "Message Received" (and optionally "New Contact Message Received").
// WATI retries a failed delivery many times, so every event is recorded once per message id (crm_lead_events)
// and the reply is always 200 once the token is right.
import { getSql, clean, cleanMulti, loadConfig, audit } from './_lib.js';
import { sapCheck } from './_mail.js';
import { sendLeadAssigned } from './_notify.js';

const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const DIGITS10 = "right(regexp_replace(coalesce(%s, ''), '\\D', '', 'g'), 10)";
const d10 = col => DIGITS10.replace('%s', col);

// WhatsApp id "919876543210" -> "9876543210"; other countries keep "+<number>"
export function waPhone(waId) {
  const d = String(waId || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 10) return d;
  return d ? '+' + d : '';
}

async function pickOwner(sql, cfg) {
  const w = cfg.wati, owners = (w.owners || []).filter(Boolean);
  if (!owners.length || w.assign === 'none') return null;
  // only active staff can own a lead
  const live = (await sql.query(`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k FROM crm_users WHERE active`)).map(r => r.k);
  const ok = owners.filter(o => live.includes(o));
  if (!ok.length) return null;
  if (w.assign === 'fixed') return ok[0];
  const [r] = await sql`INSERT INTO crm_mail_state (key, value) VALUES ('wati_rr', '0') ON CONFLICT (key)
    DO UPDATE SET value = (COALESCE(crm_mail_state.value, '0')::int + 1)::text, at = now() RETURNING value`;
  return ok[Number(r.value) % ok.length];
}

// one "WhatsApp message received" note per lead/customer every 2 hours (the full chat stays in WATI)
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

// x: { channel, name, company, phone, email, city, text, source, source_detail }
export async function createInboundLead(sql, cfg, x) {
  const owner = await pickOwner(sql, cfg);
  const chk = await sapCheck(sql, { company: x.company || '', phone: x.phone, email: x.email, city: x.city });
  const company = clean(x.company || x.name || (x.phone ? 'WhatsApp ' + x.phone : 'Unknown'), 200);
  const notes = [x.text ? `First message: ${cleanMulti(x.text, 1500)}` : '', x.company ? '' : 'Company name not given yet — update it after the first call.'].filter(Boolean).join('\n');
  const rows = await sql`INSERT INTO crm_leads (company, contact, phone, email, city, source, source_detail, channel, stage, owner_email, notes, created_by, last_inbound_at,
      sap_status, match_basis, suggest_code)
    VALUES (${company}, ${clean(x.name, 120) || null}, ${x.phone || null}, ${x.email || null}, ${x.city || null}, ${x.source}, ${x.source_detail || null}, ${x.channel},
      'new', ${owner}, ${notes || null}, ${x.channel.toUpperCase()}, now(), ${chk.status}, ${chk.basis || null}, ${chk.code || chk.suggest || null})
    ON CONFLICT DO NOTHING RETURNING id`;
  if (!rows.length) return { duplicate: true };
  const id = rows[0].id;
  const out = { id, owner, sap: chk, notified: null };
  if (owner && cfg.wati.notifyOwner) {
    const [u] = await sql`SELECT name, mobile FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${owner}`;
    out.notified = u?.mobile ? await sendLeadAssigned(u.mobile, { name: (u.name || '').split(' ')[0], lead: company, phone: x.phone, message: x.text })
      : { ok: false, message: 'Owner has no mobile number in the CRM' };
  }
  if (cfg.wati.followUp) {
    const sent = out.notified?.ok;
    await sql`INSERT INTO crm_activities (lead_id, type, subject, notes, follow_up_at, done, owner_email, created_by, reminded_at, remind_result)
      VALUES (${id}, 'call', ${'Call back new ' + (x.source || '') + ' lead'}, ${x.text ? cleanMulti(x.text, 1000) : null}, ${istToday()}, false, ${owner}, ${x.channel.toUpperCase()},
        ${sent ? new Date().toISOString() : null}, ${sent ? 'Told about the new lead on WhatsApp' : null})`;
  }
  return out;
}

// payload = WATI webhook body. Returns a short result line (also stored in crm_lead_events).
export async function handleWati(payload, { test = false } = {}) {
  const sql = getSql();
  const p = payload || {};
  const ev = String(p.eventType || '');
  if (!['message', 'newContactMessageReceived'].includes(ev)) return { result: `ignored (${ev || 'no eventType'})`, logged: false };
  if (p.owner === true || p.owner === 'true') return { result: 'ignored (our own outgoing message)', logged: false };
  const phone = waPhone(p.waId);
  if (!phone) return { result: 'ignored (no number)', logged: false };
  const name = clean(p.senderName, 120);
  const text = ev === 'message' ? cleanMulti(p.text || p.listReply?.title || p.buttonReply?.text || p.interactiveButtonReply?.title || (p.type && p.type !== 'text' ? `[${p.type}]` : ''), 2000) : '';
  const ext = String(p.whatsappMessageId || p.id || `${p.waId}-${p.timestamp || p.created || Date.now()}`) + (ev === 'message' ? '' : ':new');
  const ins = await sql`INSERT INTO crm_lead_events (channel, ext_id, phone, name, text, payload) VALUES (${test ? 'wati-test' : 'wati'}, ${ext}, ${phone}, ${name || null}, ${text || null}, ${JSON.stringify(p)}::jsonb)
    ON CONFLICT (channel, ext_id) DO NOTHING RETURNING id`;
  if (!ins.length) return { result: 'duplicate (already received)', logged: false };
  const evId = ins[0].id;
  const done = async (result, leadId = null) => { await sql`UPDATE crm_lead_events SET result = ${result}, lead_id = ${leadId} WHERE id = ${evId}`; return { result, lead_id: leadId, logged: true }; };

  const cfg = await loadConfig();
  if (!cfg.wati.capture && !test) return done('not captured: lead capture is off (Admin → WATI)');
  const p10 = phone.replace(/\D/g, '').slice(-10);

  if (cfg.wati.skipStaff) {
    const [st] = await sql.query(`SELECT name FROM crm_users WHERE ${d10('mobile')} = $1 LIMIT 1`, [p10]);
    if (st) return done(`ignored: staff number (${st.name})`);
  }
  const [lead] = await sql.query(`SELECT id, owner_email, company FROM crm_leads WHERE ${d10('phone')} = $1 ORDER BY id DESC LIMIT 1`, [p10]);
  if (lead) {
    await sql`UPDATE crm_leads SET last_inbound_at = now() WHERE id = ${lead.id}`;
    const logged = await logMessage(sql, { leadId: lead.id, owner: lead.owner_email, text });
    return done(`existing lead #${lead.id} (${lead.company})${logged ? ': message added to its timeline' : ''}`, lead.id);
  }
  const words = (cfg.wati.ignoreWords || []).map(w => String(w).trim().toLowerCase()).filter(Boolean);
  const hit = words.find(w => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text));
  if (hit) return done(`ignored: message mentions "${hit}" (Admin → WATI → ignore words)`);

  const ad = !!(p.sourceUrl || p.sourceId);
  const chk = await sapCheck(sql, { company: '', phone });
  if (chk.status === 'existing' && cfg.wati.skipCustomers) {
    const logged = await logMessage(sql, { card: chk.code, text });
    return done(`existing SAP customer ${chk.code} (${chk.name || ''}) — not added as a lead${logged ? '; message added to the customer timeline' : ''}`);
  }
  const r = await createInboundLead(sql, cfg, { channel: 'whatsapp', name, phone, text, source: ad ? 'WhatsApp ad' : 'WhatsApp', source_detail: ad ? clean(p.sourceUrl || `Click-to-WhatsApp ad ${p.sourceId}`, 300) : null });
  if (r.duplicate) return done('duplicate lead (same number arrived twice at once)');
  await audit('WATI', 'lead_captured', { id: r.id, phone });
  const [on] = r.owner ? await sql`SELECT name FROM crm_users WHERE COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) = ${r.owner}` : [];
  const who = r.owner ? `assigned to ${on?.name || r.owner}` : 'unassigned';
  const note = r.notified ? (r.notified.ok ? ', owner told on WhatsApp' : `, owner not told: ${r.notified.message}`) : '';
  return done(`new lead #${r.id}${ad ? ' from a WhatsApp ad' : ''}, ${who}${note}${chk.status === 'possible' ? `; may be SAP customer ${chk.suggest}` : ''}`, r.id);
}
