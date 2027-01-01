// Quotations sent OUTSIDE the CRM (admin only).
// The CRM sends every quotation from info@ (or a broker's own box) and logs it in crm_msg_log. A price offer found in a salesperson's own
// Sent Items, or one sent by hand from info@ that the CRM did not log, went out straight from Outlook. This scans those Sent Items
// (Microsoft Graph, the same app login the Mail tab uses — needs Mail.Read for those mailboxes), picks likely quotations with a quick
// filter, has Claude confirm them, and lists them for the admin. Runs with the 15-minute mail job and from Admin → "Scan now".
import { getSql, clean } from './_lib.js';
import { graph } from './_mail.js';
import { claudeMessages } from './_ai.js';

const env = (...n) => { for (const k of n) if (process.env[k]) return process.env[k].trim(); return ''; };
const OWN = ['bharatsteels.in', 'metfraa.com', 'crayonroofings.com', 'thebharatsteelgroup.com', 'vestrics.com', 'g2steel.in'];
const own = e => { const d = String(e || '').toLowerCase().split('@')[1] || ''; return OWN.some(o => d === o || d.endsWith('.' + o)); };
const BACKFILL_DAYS = () => Math.max(1, Number(env('OUTSIDE_BACKFILL_DAYS')) || 30);
// words that make a sent mail worth a closer look (subject / attachment names / body)
const HINT_SUBJ = /\b(quot|quotation|qtn|offer|proforma|p\.?\s?i\b|price|rate|revised|commercial|indent|our best)/i;
const HINT_FILE = /(quot|qtn|offer|proforma|\bpi\b|price|rate|tech|comm|\b(qt|pi)[-_ ]?\d{2}[-_ ]?\d{3})/i;
const HINT_BODY = /(quotation|our offer|revised offer|proforma|per\s*(mt|ton|tonne|kg)|\/\s*(mt|kg)\b|rate\s*[:\-]|basic\s*(rate|price)|gst\s*(extra|@|18)|ex[-\s]?works|delivered\s*(price|rate)|₹\s*\d|rs\.?\s*\d{2}|inr\s*\d|validity|payment\s*terms?)/i;
const REF = /\b(QT|PI)-\d{2}-\d{3,5}(-R\d+)?\b/i;

async function mailboxes(sql) {
  // each active staff member's own Outlook box: the "Mailbox" set on Admin → Quotes outside CRM, else their sign-in email
  const users = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name, lower(COALESCE(NULLIF(mailbox, ''), email)) AS box
    FROM crm_users WHERE active AND role NOT IN ('viewer') ORDER BY name`;
  const info = (env('MAIL_MAILBOX') || 'info@bharatsteels.in').toLowerCase();
  // Microsoft 365 here only lets the CRM's app read info@ (application access policy), so staff mailboxes are checked only when
  // OUTSIDE_STAFF_BOXES=1 is set in Vercel (after the M365 admin has opened access to them)
  const list = env('OUTSIDE_STAFF_BOXES') !== '1' ? [] : users.filter(u => /@(bharatsteels\.in|metfraa\.com|crayonroofings\.com|thebharatsteelgroup\.com)$/.test(u.box || '')).map(u => ({ box: u.box, staff: u.k, name: u.name }));
  if (!list.some(x => x.box === info)) list.unshift({ box: info, staff: null, name: 'info@ (shared)' });
  return list;
}

// a sent mail the CRM itself sent (same recipient within 15 minutes, from crm_msg_log)
async function crmSent(sql, to, at) {
  if (!to.length) return false;
  const [x] = await sql`SELECT 1 FROM crm_msg_log WHERE via = 'email' AND lower(to_addr) = ANY(${to}) AND at BETWEEN ${at}::timestamptz - interval '15 minutes' AND ${at}::timestamptz + interval '15 minutes' LIMIT 1`;
  return !!x;
}

async function classify(m, body, files) {
  const key = env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY'); if (!key) return null;
  const TOOL = { name: 'verdict', description: 'Is this sent mail a price quotation / offer to a customer?', input_schema: { type: 'object', properties: {
    is_quotation: { type: 'boolean', description: 'true only if the mail (or its attachment, judged by name) gives prices / rates for steel or goods to a customer' },
    confidence: { type: 'integer', description: '0-100' }, customer: { type: 'string' }, items: { type: 'string', description: 'short list of products / sizes / qty, if given' },
    amount: { type: 'number', description: 'total value in rupees if stated, else 0' }, reason: { type: 'string', description: 'one short line why' } }, required: ['is_quotation', 'confidence'] } };
  const text = `Subject: ${m.subject || ''}\nTo: ${(m.toRecipients || []).map(r => r.emailAddress?.address).join(', ')}\nAttachments: ${files.join(', ') || 'none'}\n\n${String(body || '').slice(0, 3500)}`;
  try {
    const { r, d } = await claudeMessages(key, { model: env('OUTSIDE_AI_MODEL', 'MAIL_AI_MODEL') || 'claude-haiku-5-5', max_tokens: 400, tools: [TOOL], tool_choice: { type: 'tool', name: 'verdict' },
      system: 'You check mails sent by salespeople of Bharat Steel (Chennai), a steel stockist. Decide whether the mail sends a customer a quotation / price offer / proforma (rates per MT or Kg, a total, or a quotation attachment). Enquiries to suppliers, payment follow-ups, dispatch updates, internal mails and thank-you notes are NOT quotations.',
      messages: [{ role: 'user', content: text }] }, 40000);
    if (!r.ok) return null;
    return (d.content || []).find(c => c.type === 'tool_use')?.input || null;
  } catch { return null; }
}

// Who actually sent a mail from the shared info@ box: the salesperson's name in the sign-off ("Regards, Venkatesh Prasad").
// Matched against the staff list — the longest full name found in the last part of the mail's own text wins.
async function staffNames(sql) {
  return (await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') AND COALESCE(name, '') <> ''`)
    .map(u => ({ k: u.k, n: String(u.name).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim() })).filter(u => u.n.length >= 4);
}
function signerOf(body, staff) {
  const t = ' ' + String(body || '').toLowerCase().replace(/[^a-z\n ]/g, ' ').replace(/[ \t]+/g, ' ') + ' ';
  const tail = t.slice(-700);                                     // the sign-off is at the end of what this mail wrote
  const flat = tail.replace(/\s+/g, ' ');
  let best = null;
  for (const u of staff) {
    const full = ' ' + u.n + ' ';
    if (flat.includes(full) && (!best || u.n.length > best.n.length)) best = u;
  }
  if (best) return best.k;
  // single first name in the sign-off line ("Regards,\nVarsha") — only when that first name belongs to one person
  const m = tail.match(/(regards|thanks|thank you|sincerely|warm regards|best regards|yours)[\s,]*\n?\s*([a-z]{3,})(\s+[a-z]{1,3})?\s/);
  if (m) { const hit = staff.filter(u => u.n.split(' ')[0] === m[2]); if (hit.length === 1) return hit[0].k; }
  return null;
}

// Mark an enquiry "Quote shared" because the quotation went by mail outside the CRM (stage date = the mail's sent time)
export async function markOutsideQuoted(sql, o, enquiryId, by) {
  const log = JSON.stringify([{ status: 'quoted', at: new Date(o.sent_at || Date.now()).toISOString(), by: o.who || by || 'Mail',
    note: `Quotation sent by mail from ${o.mailbox || 'info@'} (outside the CRM)${o.subject ? ': ' + String(o.subject).slice(0, 120) : ''}` }]);
  const r = await sql`UPDATE crm_enquiries SET status = 'quoted', updated_at = now(), stage_log = COALESCE(stage_log, '[]'::jsonb) || ${log}::jsonb
    WHERE id = ${enquiryId} AND status = 'received' RETURNING id`;
  return r.length;
}

export async function runOutsideScan({ budgetMs = 60000 } = {}) {
  const sql = getSql(), t0 = Date.now(), out = { boxes: 0, seen: 0, candidates: 0, found: 0, errors: [] };
  const staffN = await staffNames(sql);
  // one-off (15 Dec 2026, asked by admin): GHCL Textiles — Venkatesh Prasad sent the quotation by mail from info@; its open enquiry → "Quote shared"
  for (const o of await sql`SELECT o.*, u.name AS who FROM crm_outside_quotes o
      LEFT JOIN crm_users u ON COALESCE(u.email, 'emp:' || lower(u.emp_code), 'uid:' || u.id) = COALESCE(o.staff, o.signer)
      WHERE (o.customer ILIKE '%ghcl%' OR o.subject ILIKE '%ghcl%' OR o.to_addrs ILIKE '%ghcl%') AND COALESCE(o.is_quote, true) ORDER BY o.sent_at DESC LIMIT 1`) {
    for (const e of await sql`SELECT id FROM crm_enquiries WHERE company ILIKE '%ghcl%' AND status = 'received' ORDER BY created_at DESC LIMIT 3`)
      await markOutsideQuoted(sql, o, e.id, 'Mail').catch(() => null);
  }
  // mails already listed with no sender found yet: read their sign-off again (no AI), a few each run
  for (const o of await sql`SELECT id, mailbox, graph_id, preview FROM crm_outside_quotes WHERE staff IS NULL AND signer IS NULL AND COALESCE(signer_checked, false) = false ORDER BY sent_at DESC LIMIT 25`) {
    if (Date.now() - t0 > budgetMs / 3) break;
    let body = o.preview || '';
    try { if (o.graph_id) body = (await graph(`/users/${encodeURIComponent(o.mailbox)}/messages/${encodeURIComponent(o.graph_id)}?$select=body`, { Prefer: 'outlook.body-content-type="text"' })).body?.content || body; } catch { /* keep the preview */ }
    body = String(body).split(/\n\s*(From:|-----\s*Original Message|On .{5,80} wrote:)/i)[0];
    await sql`UPDATE crm_outside_quotes SET signer = ${signerOf(body, staffN)}, signer_checked = true WHERE id = ${o.id}`;
  }
  for (const mb of await mailboxes(sql)) {
    if (Date.now() - t0 > budgetMs) break;
    const [st] = await sql`SELECT * FROM crm_outside_scan WHERE mailbox = ${mb.box}`;
    // never earlier than 1 Dec 2026 (CRM go-live; OUTSIDE_FROM to change)
    const floor = new Date((env('OUTSIDE_FROM') || '2026-12-01') + 'T00:00:00+05:30');
    let since = st?.last_sent ? new Date(new Date(st.last_sent).getTime() - 60000) : new Date(Date.now() - BACKFILL_DAYS() * 864e5);
    if (since < floor) since = floor;
    let last = st?.last_sent || null, seen = 0;
    try {
      let url = `/users/${encodeURIComponent(mb.box)}/mailFolders/SentItems/messages?$filter=sentDateTime ge ${since.toISOString()}&$orderby=sentDateTime asc&$top=50`
        + `&$select=id,internetMessageId,subject,toRecipients,ccRecipients,sentDateTime,hasAttachments,bodyPreview,webLink`;
      while (url && Date.now() - t0 < budgetMs) {
        const page = await graph(url.replace('https://graph.microsoft.com/v1.0', ''), { Prefer: 'outlook.body-content-type="text"' });
        for (const m of page.value || []) {
          seen++; last = m.sentDateTime;
          const to = (m.toRecipients || []).map(r => String(r.emailAddress?.address || '').toLowerCase()).filter(Boolean);
          const cc = (m.ccRecipients || []).map(r => String(r.emailAddress?.address || '').toLowerCase()).filter(Boolean);
          if (!to.some(e => !own(e))) continue;                          // only mails going outside the group
          const [dup] = await sql`SELECT 1 FROM crm_outside_quotes WHERE msg_id = ${m.internetMessageId}`; if (dup) continue;
          let files = [];
          if (m.hasAttachments) try { files = ((await graph(`/users/${encodeURIComponent(mb.box)}/messages/${encodeURIComponent(m.id)}/attachments?$select=name,isInline`)).value || []).filter(a => !a.isInline).map(a => a.name); } catch { /* names only */ }
          const hinted = HINT_SUBJ.test(m.subject || '') || files.some(f => HINT_FILE.test(f)) || HINT_BODY.test(m.bodyPreview || '');
          if (!hinted) continue;
          if (await crmSent(sql, to, m.sentDateTime)) continue;          // the CRM sent it (info@ / vb@)
          out.candidates++;
          let body = m.bodyPreview || '';
          try { body = (await graph(`/users/${encodeURIComponent(mb.box)}/messages/${encodeURIComponent(m.id)}?$select=body`, { Prefer: 'outlook.body-content-type="text"' })).body?.content || body; } catch { /* preview */ }
          // reply text below the first quoted header is old mail — keep only what this mail wrote
          body = String(body).split(/\n\s*(From:|-----\s*Original Message|On .{5,80} wrote:)/i)[0];
          if (!HINT_SUBJ.test(m.subject || '') && !files.some(f => HINT_FILE.test(f)) && !HINT_BODY.test(body)) continue;
          const v = await classify(m, body, files);
          const ref = ((m.subject || '') + ' ' + files.join(' ')).match(REF)?.[0]?.toUpperCase() || null;
          const [cq] = ref ? await sql`SELECT id FROM crm_quotes WHERE upper(ref) = ${ref} LIMIT 1` : [];
          // the customer: an SAP customer or a lead with one of these addresses
          const ext = to.filter(e => !own(e));
          const [cu] = await sql`SELECT card_code, name FROM crm_customers WHERE lower(email) = ANY(${ext}) LIMIT 1`;
          const [ld] = cu ? [] : await sql`SELECT id, company FROM crm_leads WHERE lower(email) = ANY(${ext}) ORDER BY updated_at DESC LIMIT 1`;
          const isQ = v ? !!v.is_quotation : true;
          if (v && !isQ) continue;                                        // Claude says it is not a quotation: not listed
          const signer = mb.staff ? null : signerOf(body, staffN);
          await sql`INSERT INTO crm_outside_quotes (mailbox, staff, graph_id, msg_id, sent_at, to_addrs, cc_addrs, subject, preview, attachments, web_link,
              is_quote, confidence, customer, items, amount, reason, card_code, lead_id, crm_quote_id, crm_ref, signer, signer_checked)
            VALUES (${mb.box}, ${mb.staff}, ${m.id}, ${m.internetMessageId}, ${m.sentDateTime}, ${to.join(', ')}, ${cc.join(', ')}, ${clean(m.subject, 300)}, ${clean(body, 600)},
              ${JSON.stringify(files)}, ${m.webLink || null}, ${isQ}, ${v ? Math.max(0, Math.min(100, Number(v.confidence) || 0)) : null},
              ${clean(v?.customer || cu?.name || ld?.company || '', 200) || null}, ${clean(v?.items || '', 500) || null}, ${Number(v?.amount) > 0 ? Number(v.amount) : null},
              ${clean(v?.reason || (v ? '' : 'Claude not set up — matched by keywords'), 300) || null}, ${cu?.card_code || null}, ${ld?.id || null}, ${cq?.id || null}, ${ref}, ${signer}, true)
            ON CONFLICT (msg_id) DO NOTHING`;
          out.found++;
        }
        url = page['@odata.nextLink'] || null;
      }
      await sql`INSERT INTO crm_outside_scan (mailbox, staff, last_sent, ok, error, scanned_at, seen) VALUES (${mb.box}, ${mb.staff}, ${last}, true, null, now(), ${seen})
        ON CONFLICT (mailbox) DO UPDATE SET staff = EXCLUDED.staff, last_sent = COALESCE(EXCLUDED.last_sent, crm_outside_scan.last_sent), ok = true, error = null, scanned_at = now(), seen = crm_outside_scan.seen + ${seen}`;
    } catch (e) {
      const msg = String(e.message || e).slice(0, 300); out.errors.push(`${mb.box}: ${msg}`);
      await sql`INSERT INTO crm_outside_scan (mailbox, staff, ok, error, scanned_at) VALUES (${mb.box}, ${mb.staff}, false, ${msg}, now())
        ON CONFLICT (mailbox) DO UPDATE SET ok = false, error = EXCLUDED.error, scanned_at = now()`;
    }
    out.boxes++; out.seen += seen;
  }
  return out;
}
