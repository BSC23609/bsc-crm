// Mail history (Dec 2026, one-time, admin): reads info@ for a past period and works out, from the mails alone,
// how many customer enquiries came in and which of them got a quotation or a regret by mail.
// Every mail in the period is read once (all folders): incoming ones are checked "customer enquiry or not",
// outgoing ones "quotation / regret / other reply". Replies are matched to the enquiry by mail thread (conversationId),
// else by the customer's address within 45 days. Runs in the background with the 15-minute mail job and from Admin → Mail history.
import { getSql, clean } from './_lib.js';
import { graph } from './_mail.js';
import { claudeMessages } from './_ai.js';

const env = (...n) => { for (const k of n) if (process.env[k]) return process.env[k].trim(); return ''; };
const OWN = ['bharatsteels.in', 'metfraa.com', 'crayonroofings.com', 'thebharatsteelgroup.com', 'vestrics.com', 'g2steel.in'];
const dom = e => String(e || '').toLowerCase().split('@')[1] || '';
const own = e => { const d = dom(e); return OWN.some(o => d === o || d.endsWith('.' + o)); };
// text safe for Postgres: no NUL bytes, no half emoji (lone surrogates)
const safe = (v, n) => { const t = clean(String(v ?? '').replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ''), n); return t ? t.replace(/[\uD800-\uDBFF]$/, '') : t; };
const BOX = () => (env('MAIL_MAILBOX') || 'info@bharatsteels.in').toLowerCase();

// quick filters before Claude (cheap): mails that clearly are not enquiries / quotations are not sent to Claude
const PORTAL = /(indiamart|tradeindia|justdial|exportersindia|go4worldbusiness|alibaba|udaan|moglix|tolexo|sulekha)/i;
const NOISE_FROM = /(no-?reply|noreply|donotreply|do-not-reply|mailer-daemon|postmaster|notification|alerts?@|newsletter|news@|marketing@|info@(linkedin|google|microsoft)|bounce)/i;
const NOISE_SUBJ = /(undeliver|delivery status|out of office|automatic reply|auto(matic)?[- ]?reply|newsletter|webinar|unsubscribe|otp\b|password|invoice no|payment (advice|received|reminder)|remittance|statement of account|ledger|tds|gstr|e-?way ?bill|e-?invoice|salary|leave|interview|resume|cv\b|job|vacancy|recruit|seo|website design|digital marketing|loan|insurance|credit card)/i;
const IN_HINT = /(enq|inq|requir|rfq|r\.f\.q|quot|qtn|price|rate|offer|budgetary|purchase|procure|indent|supply|need|want|kindly|urgent|avail|stock|plate|sheet|coil|tmt|rebar|angle|channel|beam|joist|ismb|ismc|isa\b|npb|wpb|pipe|tube|flat|round|chequer|hr\b|cr\b|ms\b|gi\b|gp\b|ppgi|steel|metal|mt\b|tons?\b|tonnes?|kgs?\b|nos\b|e250|e350|is ?2062|sail|jsw|tata|vizag|rinl)/i;
const OUT_HINT = /(quot|qtn|offer|proforma|\bpi\b|price|rate|revised|commercial|our best|per\s*(mt|ton|tonne|kg)|\/\s*(mt|kg)\b|basic|gst|ex[-\s]?works|validity|payment terms|regret|sorry|unable|not able|not available|no stock|out of stock|cannot|can't|do not deal|don't deal|not dealing|not in our|not supply|moq|minimum (order|qty|quantity))/i;

export async function histSchema(sql) {
  await sql`CREATE TABLE IF NOT EXISTS crm_mail_hist (
      id BIGSERIAL PRIMARY KEY, msg_id TEXT UNIQUE, graph_id TEXT, conv_id TEXT, dir TEXT NOT NULL, at TIMESTAMPTZ NOT NULL,
      from_addr TEXT, from_name TEXT, to_addrs TEXT, subject TEXT, preview TEXT, files TEXT,
      kind TEXT, customer TEXT, items TEXT, reason TEXT, signer TEXT, checked BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  await sql`CREATE INDEX IF NOT EXISTS crm_mail_hist_conv ON crm_mail_hist (conv_id)`;
  await sql`CREATE INDEX IF NOT EXISTS crm_mail_hist_at ON crm_mail_hist (at)`;
  await sql`CREATE TABLE IF NOT EXISTS crm_mail_hist_run (
      id INT PRIMARY KEY DEFAULT 1, mailbox TEXT, date_from TEXT, date_to TEXT, cursor_at TIMESTAMPTZ, done BOOLEAN NOT NULL DEFAULT false, paused BOOLEAN NOT NULL DEFAULT false,
      seen INT NOT NULL DEFAULT 0, checked INT NOT NULL DEFAULT 0, started_at TIMESTAMPTZ, finished_at TIMESTAMPTZ, last_run TIMESTAMPTZ, error TEXT, started_by TEXT)`;
  await sql`ALTER TABLE crm_mail_hist_run ADD COLUMN IF NOT EXISTS lock_until TIMESTAMPTZ`;
  // the period is read in parallel parts ("lanes"), each with its own cursor and lock
  await sql`CREATE TABLE IF NOT EXISTS crm_mail_hist_lane (lane INT PRIMARY KEY, t_from TIMESTAMPTZ NOT NULL, t_to TIMESTAMPTZ NOT NULL, cursor_at TIMESTAMPTZ NOT NULL,
      done BOOLEAN NOT NULL DEFAULT false, lock_until TIMESTAMPTZ, seen INT NOT NULL DEFAULT 0)`;
}

const LANES = 6;
async function makeLanes(sql, fromIso, toIso) {
  const a = Math.floor(new Date(fromIso).getTime() / 1000) * 1000, b = new Date(toIso).getTime(), step = Math.max(1000, Math.ceil((b - a) / LANES / 1000) * 1000);
  await sql`DELETE FROM crm_mail_hist_lane`;
  for (let i = 0; i < LANES; i++) {
    const f = new Date(a + i * step), t = new Date(Math.min(b, a + (i + 1) * step) - (i < LANES - 1 ? 1000 : 0));
    if (f.getTime() > b) break;
    await sql`INSERT INTO crm_mail_hist_lane (lane, t_from, t_to, cursor_at) VALUES (${i}, ${f.toISOString()}, ${t.toISOString()}, ${f.toISOString()})`;
  }
}
export async function histStart(sql, { from, to, by }) {
  await histSchema(sql);
  await sql`INSERT INTO crm_mail_hist_run (id, mailbox, date_from, date_to, cursor_at, done, paused, seen, checked, started_at, finished_at, last_run, error, started_by)
    VALUES (1, ${BOX()}, ${from}, ${to}, ${from + 'T00:00:00+05:30'}, false, false, 0, 0, now(), null, null, null, ${by})
    ON CONFLICT (id) DO UPDATE SET mailbox = EXCLUDED.mailbox, date_from = EXCLUDED.date_from, date_to = EXCLUDED.date_to, cursor_at = EXCLUDED.cursor_at,
      done = false, paused = false, seen = 0, checked = 0, started_at = now(), finished_at = null, last_run = null, error = null, started_by = EXCLUDED.started_by`;
  await makeLanes(sql, from + 'T00:00:00+05:30', to + 'T23:59:59+05:30');
}

async function verdict(m, dir, body, files) {
  const key = env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY'); if (!key) return null;
  const TOOL = { name: 'verdict', description: 'Sort one mail of the Bharat Steel (Chennai) sales mailbox', input_schema: { type: 'object', properties: {
    kind: { type: 'string', enum: dir === 'in' ? ['enquiry', 'other'] : ['quotation', 'regret', 'reply', 'other'],
      description: dir === 'in'
        ? 'enquiry = a customer (or a buyer via a portal such as IndiaMART) asks Bharat Steel for a price / quotation / supply of steel or other goods. other = everything else: suppliers offering material or rates to us, mills, transporters, payments, dispatch, documents, follow-ups on an order already placed, internal, spam.'
        : 'quotation = gives the customer prices / rates / a quotation or proforma (in the text, or an attached quotation). regret = tells the customer we cannot supply / quote (not available, size not stocked, MOQ, we do not deal). reply = any other reply to a customer about an enquiry (asking details, acknowledging). other = not about a customer enquiry (suppliers, payments, dispatch, internal).' },
    customer: { type: 'string', description: 'customer company or person name' },
    items: { type: 'string', description: 'short list of products / sizes / qty asked or quoted' },
    reason: { type: 'string', description: 'one short line why (for a regret: the reason given)' } }, required: ['kind'] } };
  const text = `${dir === 'in' ? 'RECEIVED' : 'SENT'} mail\nFrom: ${m.from?.emailAddress?.name || ''} <${m.from?.emailAddress?.address || ''}>\nTo: ${(m.toRecipients || []).map(r => r.emailAddress?.address).join(', ')}\nSubject: ${m.subject || ''}\nAttachments: ${files.join(', ') || 'none'}\n\n${String(body || '').slice(0, 2500)}`;
  for (let a = 0; a < 3; a++) {
    try {
      const { r, d } = await claudeMessages(key, { model: env('HIST_AI_MODEL', 'OUTSIDE_AI_MODEL', 'MAIL_AI_MODEL') || 'claude-haiku-5-5', max_tokens: 300, tools: [TOOL], tool_choice: { type: 'tool', name: 'verdict' },
        system: 'You sort mails of info@bharatsteels.in, the sales mailbox of Bharat Steel (Chennai), a steel stockist and processor (plates, sheets, coils, structurals, TMT, pipes). Judge only what this mail itself says.',
        messages: [{ role: 'user', content: text }] }, 40000);
      if (r.status === 429 || r.status >= 500) { await new Promise(s => setTimeout(s, 2000 * (a + 1))); continue; }
      if (!r.ok) return null;
      return (d.content || []).find(c => c.type === 'tool_use')?.input || null;
    } catch { await new Promise(s => setTimeout(s, 1500)); }
  }
  return null;
}

async function signerNames(sql) {
  return (await sql`SELECT name FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') AND COALESCE(name, '') <> ''`)
    .map(u => ({ name: u.name, n: String(u.name).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim() })).filter(u => u.n.length >= 4);
}
function signer(body, staff) {
  const tail = String(body || '').slice(-700).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ');
  let best = null; for (const s of staff) if (tail.includes(s.n) && (!best || s.n.length > best.n.length)) best = s;
  if (best) return best.name;
  const first = staff.map(s => ({ ...s, f: s.n.split(' ').sort((a, b) => b.length - a.length)[0] })).filter(s => s.f.length >= 4 && new RegExp(`(regards|thanks|thank you)[^a-z]{0,40}\\b${s.f}\\b`).test(tail));
  return first.length === 1 ? first[0].name : null;
}

// one background slice: reads the next mails after the cursor, sorts the likely ones with Claude (16 at a time)
export async function histTick({ budgetMs = 200000 } = {}) {
  const sql = getSql(), t0 = Date.now(); await histSchema(sql);
  const [run] = await sql`SELECT * FROM crm_mail_hist_run WHERE id = 1`;
  if (!run || run.done || run.paused) return { idle: true, done: !!run?.done, paused: !!run?.paused };
  // a run started before lanes existed: split what is left of it into lanes
  const [nl] = await sql`SELECT COUNT(*)::int AS n FROM crm_mail_hist_lane`;
  if (!nl.n) await makeLanes(sql, new Date(run.cursor_at).toISOString(), new Date(String(run.date_to).slice(0, 10) + 'T23:59:59+05:30').toISOString()).catch(() => null);
  // take a free lane (each lane is read by one runner at a time)
  const [lane] = await sql`UPDATE crm_mail_hist_lane SET lock_until = now() + ${Math.ceil(budgetMs / 1000) + 90} * interval '1 second'
    WHERE lane = (SELECT lane FROM crm_mail_hist_lane WHERE NOT done AND (lock_until IS NULL OR lock_until < now()) ORDER BY lane LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`;
  if (!lane) {
    // every lane is busy: split the one with the most left (over 2 days) so an idle runner can share it
    const [big] = await sql`SELECT lane, cursor_at, t_to FROM crm_mail_hist_lane WHERE NOT done AND t_to - cursor_at > interval '2 days' ORDER BY t_to - cursor_at DESC LIMIT 1`;
    if (big) {
      const mid = new Date(Math.floor((new Date(big.cursor_at).getTime() + new Date(big.t_to).getTime()) / 2000) * 1000);
      const [mx] = await sql`SELECT COALESCE(MAX(lane), -1) + 1 AS n FROM crm_mail_hist_lane`;
      const [moved] = await sql`UPDATE crm_mail_hist_lane SET t_to = ${new Date(mid.getTime() - 1000).toISOString()} WHERE lane = ${big.lane} AND t_to = ${big.t_to} RETURNING lane`;
      if (moved) await sql`INSERT INTO crm_mail_hist_lane (lane, t_from, t_to, cursor_at) VALUES (${mx.n}, ${mid.toISOString()}, ${big.t_to}, ${mid.toISOString()})`;
      return { busy: true, split: !!moved };
    }
    const [left] = await sql`SELECT COUNT(*)::int AS n FROM crm_mail_hist_lane WHERE NOT done`;
    if (!left.n) { await sql`UPDATE crm_mail_hist_run SET done = true, finished_at = COALESCE(finished_at, now()) WHERE id = 1`; return { idle: true, done: true }; }
    return { busy: true };
  }
  try { return await tickBody(sql, run, lane, budgetMs, t0); } finally { await sql`UPDATE crm_mail_hist_lane SET lock_until = null WHERE lane = ${lane.lane}`.catch(() => null); }
}
async function tickBody(sql, run, lane, budgetMs, t0) {
  const box = run.mailbox, end = new Date(lane.t_to), staff = await signerNames(sql);
  let cursor = new Date(lane.cursor_at), checked = 0;
  try {
    while (Date.now() - t0 < budgetMs) {
      const url = `/users/${encodeURIComponent(box)}/messages?$filter=receivedDateTime ge ${cursor.toISOString()} and receivedDateTime le ${end.toISOString()}&$orderby=receivedDateTime asc&$top=80`
        + `&$select=id,internetMessageId,conversationId,subject,from,toRecipients,receivedDateTime,sentDateTime,hasAttachments,bodyPreview,uniqueBody`;
      const page = await graph(url, { Prefer: 'outlook.body-content-type="text"' });
      const list = page.value || [];
      if (!list.length) { await sql`UPDATE crm_mail_hist_lane SET done = true, cursor_at = ${end.toISOString()} WHERE lane = ${lane.lane}`; break; }
      const have = new Set((await sql`SELECT msg_id FROM crm_mail_hist WHERE msg_id = ANY(${list.map(m => m.internetMessageId || m.id)})`).map(r => r.msg_id));
      const todo = [];
      for (const m of list) {
        const mid = m.internetMessageId || m.id; if (have.has(mid)) continue;
        const from = String(m.from?.emailAddress?.address || '').toLowerCase(), to = (m.toRecipients || []).map(r => String(r.emailAddress?.address || '').toLowerCase()).filter(Boolean);
        const dir = own(from) ? 'out' : 'in', subj = m.subject || '', prev = m.bodyPreview || '';
        let keep;
        if (dir === 'in') keep = (PORTAL.test(from) || !NOISE_FROM.test(from)) && !NOISE_SUBJ.test(subj) && IN_HINT.test(subj + ' ' + prev);
        else keep = to.some(e => !own(e)) && !NOISE_SUBJ.test(subj) && (OUT_HINT.test(subj + ' ' + prev) || m.hasAttachments);
        todo.push({ m, mid, dir, from, to, keep });
      }
      // sort the likely ones, 16 at a time
      for (let i = 0; i < todo.length; i += 16) {
        await Promise.all(todo.slice(i, i + 16).map(async x => {
          const { m } = x; let files = [], v = null;
          const body = String(m.uniqueBody?.content || m.bodyPreview || '').split(/\n\s*(From:|-----\s*Original Message|On .{5,80} wrote:)/i)[0];
          if (x.keep) {
            if (m.hasAttachments) try { files = ((await graph(`/users/${encodeURIComponent(box)}/messages/${encodeURIComponent(m.id)}/attachments?$select=name,isInline`)).value || []).filter(a => !a.isInline).map(a => a.name); } catch { /* names only */ }
            if (x.dir === 'out' && !OUT_HINT.test(m.subject + ' ' + body + ' ' + files.join(' '))) x.keep = false;
            if (x.keep) { v = await verdict(m, x.dir, body, files); checked++; }
          }
          const kind = x.keep ? (v?.kind || 'unsorted') : 'skipped';
          try { await sql`INSERT INTO crm_mail_hist (msg_id, graph_id, conv_id, dir, at, from_addr, from_name, to_addrs, subject, preview, files, kind, customer, items, reason, signer, checked)
            VALUES (${safe(x.mid, 500)}, ${m.id}, ${m.conversationId || null}, ${x.dir}, ${m.receivedDateTime || m.sentDateTime}, ${safe(x.from, 300)}, ${safe(m.from?.emailAddress?.name || '', 160) || null},
              ${safe(x.to.join(', '), 2000)}, ${safe(m.subject, 300)}, ${safe(body, 500)}, ${safe(files.join(', '), 1000) || null}, ${kind}, ${safe(v?.customer || '', 200) || null},
              ${safe(v?.items || '', 400) || null}, ${safe(v?.reason || '', 300) || null}, ${x.dir === 'out' && v && v.kind !== 'other' ? signer(body, staff) : null}, ${!!v})
            ON CONFLICT (msg_id) DO NOTHING`; } catch (err) { console.error('mail history row', x.mid, err.message); }
        }));
      }
      const lastAt = new Date(list[list.length - 1].receivedDateTime);
      // move on; when a whole page shares one second, step past it
      cursor = lastAt > cursor ? lastAt : new Date(cursor.getTime() + 1000);
      await sql`UPDATE crm_mail_hist_lane SET cursor_at = ${cursor.toISOString()}, seen = seen + ${todo.length} WHERE lane = ${lane.lane}`;
      await sql`UPDATE crm_mail_hist_run SET seen = seen + ${todo.length}, checked = checked + ${checked}, last_run = now(), error = null WHERE id = 1`;
      checked = 0;
      if (list.length < 80) { await sql`UPDATE crm_mail_hist_lane SET done = true WHERE lane = ${lane.lane}`; break; }
    }
  } catch (e) {
    await sql`UPDATE crm_mail_hist_run SET error = ${String(e.message || e).slice(0, 300)}, last_run = now() WHERE id = 1`;
    return { error: e.message };
  }
  return { ok: true, ms: Date.now() - t0 };
}

export async function histStatus(sql) {
  await histSchema(sql);
  const [run] = await sql`SELECT * FROM crm_mail_hist_run WHERE id = 1`;
  const kinds = await sql`SELECT dir, kind, COUNT(*)::int AS n FROM crm_mail_hist GROUP BY dir, kind ORDER BY dir, kind`;
  const lanes = await sql`SELECT lane, t_from, t_to, cursor_at, done, seen, (lock_until > now()) AS busy FROM crm_mail_hist_lane ORDER BY lane`;
  let pct = run?.done ? 100 : 0;
  if (run && !run.done && lanes.length) {
    const a = new Date(String(run.date_from).slice(0, 10) + 'T00:00:00+05:30').getTime(), b = new Date(String(run.date_to).slice(0, 10) + 'T23:59:59+05:30').getTime(), l0 = new Date(lanes[0].t_from).getTime();
    const doneMs = (l0 - a) + lanes.reduce((x, l) => x + (l.done ? new Date(l.t_to) - new Date(l.t_from) : new Date(l.cursor_at) - new Date(l.t_from)), 0);
    pct = Math.max(0, Math.min(99, Math.round(100 * doneMs / (b - a))));
  }
  return { run: run || null, kinds, lanes, pct };
}

// the enquiry list: one row per enquiry thread, with what we sent back
export async function histReport(sql) {
  await histSchema(sql);
  const [run] = await sql`SELECT * FROM crm_mail_hist_run WHERE id = 1`;
  const rows = await sql`SELECT id, conv_id, dir, at, from_addr, from_name, to_addrs, subject, kind, customer, items, reason, signer FROM crm_mail_hist
    WHERE dir = 'in' AND kind = 'enquiry' OR dir = 'out' AND kind IN ('quotation', 'regret', 'reply') ORDER BY at`;
  const enq = [], byConv = new Map(), seenThread = new Set();
  for (const r of rows.filter(r => r.dir === 'in')) {
    const key = r.conv_id || `${r.from_addr}|${String(r.subject || '').toLowerCase().replace(/^(re|fw|fwd)\s*:\s*/gi, '').trim()}`;
    if (seenThread.has(key)) continue; seenThread.add(key);
    const e = { ...r, key, quote: null, regret: null, reply: null }; enq.push(e); if (r.conv_id) byConv.set(r.conv_id, e);
  }
  const out = rows.filter(r => r.dir === 'out');
  const set = (e, r) => { if (!e || new Date(r.at) < new Date(e.at)) return; const k = r.kind === 'quotation' ? 'quote' : r.kind; if (!e[k]) e[k] = r; };
  for (const r of out) {
    let e = r.conv_id ? byConv.get(r.conv_id) : null;
    if (!e) {   // same customer address, within 45 days after the enquiry
      const tos = String(r.to_addrs || '').split(/,\s*/);
      e = enq.filter(x => tos.includes(x.from_addr) && new Date(r.at) >= new Date(x.at) && new Date(r.at) - new Date(x.at) < 45 * 864e5).pop() || null;
    }
    set(e, r);
  }
  return { run: run || null, enquiries: enq.map(e => ({ at: e.at, from_addr: e.from_addr, from_name: e.from_name, subject: e.subject, customer: e.customer, items: e.items,
    outcome: e.quote ? 'Quoted' : e.regret ? 'Regret' : e.reply ? 'Replied, no quote' : 'No reply found',
    quote_at: e.quote?.at || null, quote_by: e.quote?.signer || null, quote_subject: e.quote?.subject || null,
    regret_at: e.regret?.at || null, regret_by: e.regret?.signer || null, regret_reason: e.regret?.reason || null,
    reply_at: e.reply?.at || null, reply_by: e.reply?.signer || null })) };
}

// Sales from the mail enquiries (Dec 2026): each enquiry (repeats from the same sender + subject within 7 days = one) is linked to its SAP customer
// by sender email / company domain / name, then to SAP sales orders and invoices of that customer dated 0–60 days after it.
// Each order / invoice is counted once, against the latest enquiry before it from that customer.
export async function histSales(sql, { from = '2026-01-01', to = '2026-12-31', days = 60 } = {}) {
  const { loadMatcher, matchSap } = await import('./_mail.js');
  const rep = await histReport(sql), M = await loadMatcher(sql);
  const ist = t => new Date(new Date(t).getTime() + 330 * 6e4).toISOString();
  const norm = s => String(s || '').toLowerCase().replace(/^\s*((re|fw|fwd|reminder|gentle reminder)\s*[:\-]\s*)+/g, '').replace(/\s+/g, ' ').trim();
  const OC = { Quoted: 'Q', Regret: 'R', 'Replied, no quote': 'P', 'No reply found': 'N' }, RANK = { Q: 4, R: 3, P: 2, N: 1 };
  const enq = [], last = {};
  for (const x of rep.enquiries) {
    const d = ist(x.at).slice(0, 10); if (d < from || d > to) continue;
    const k = x.from_addr + '|' + norm(x.subject), g = last[k], t = new Date(x.at).getTime();
    if (g && t - g.lastT < 7 * 864e5) { g.lastT = t; g.n++; const oc = OC[x.outcome]; if (RANK[oc] > RANK[g.oc]) { g.oc = oc; g.src = x; } continue; }
    const ng = { lastT: t, n: 1, oc: OC[x.outcome], src: x, first: x }; enq.push(ng); last[k] = ng;
  }
  const dom = e => String(e || '').toLowerCase().split('@')[1] || '';
  for (const g of enq) {
    const m = matchSap(M, { emails: [String(g.first.from_addr || '').toLowerCase()], domain: dom(g.first.from_addr), company: g.first.customer || g.first.from_name || '' });
    g.code = m?.status === 'existing' ? m.code : null; g.basis = m?.status === 'existing' ? m.basis : null;
  }
  const codes = [...new Set(enq.map(g => g.code).filter(Boolean))];
  const inv = codes.length ? await sql`SELECT card_code, doc_date::text AS d, data->>'DocNum' AS num, (COALESCE((data->>'DocTotal')::numeric, 0) - COALESCE((data->>'VatSum')::numeric, 0))::float AS v,
      COALESCE((data->>'Qty')::numeric, 0)::float AS q FROM crm_sap WHERE section = 'invoices' AND COALESCE(data->>'CANCELED', 'N') <> 'Y' AND card_code = ANY(${codes}) AND doc_date >= ${from}` : [];
  const sos = codes.length ? await sql`SELECT card_code, doc_date::text AS d, doc_num AS num, total::float AS v, COALESCE(qty, 0)::float AS q FROM crm_sap_so
      WHERE NOT canceled AND card_code = ANY(${codes}) AND doc_date >= ${from}` : [];
  const [span] = await sql`SELECT (SELECT MIN(doc_date)::text FROM crm_sap WHERE section = 'invoices') AS inv_from, (SELECT MAX(doc_date)::text FROM crm_sap WHERE section = 'invoices') AS inv_to,
      (SELECT MIN(doc_date)::text FROM crm_sap_so) AS so_from, (SELECT MAX(doc_date)::text FROM crm_sap_so) AS so_to`;
  const byCode = new Map(); for (const g of enq) if (g.code) { if (!byCode.has(g.code)) byCode.set(g.code, []); byCode.get(g.code).push(g); }
  for (const g of enq) Object.assign(g, { so_n: 0, so_v: 0, so_q: 0, inv_n: 0, inv_v: 0, inv_q: 0, so_nums: [], inv_nums: [] });
  const attach = (docs, k) => { for (const r of docs) {
    const L = byCode.get(r.card_code); if (!L) continue; const t = new Date(r.d + 'T23:59:59+05:30').getTime();
    const g = L.filter(x => new Date(x.first.at).getTime() <= t && t - new Date(x.first.at).getTime() <= days * 864e5).pop(); if (!g) continue;
    g[k + '_n']++; g[k + '_v'] += r.v || 0; g[k + '_q'] += r.q || 0; g[k + '_nums'].push(r.num); } };
  attach(sos, 'so'); attach(inv, 'inv');
  return { span, days, from, to, enquiries: enq.map(g => ({ at: g.first.at, customer: g.first.customer || g.first.from_name || '', from_addr: g.first.from_addr, subject: g.first.subject, items: g.first.items,
    outcome: g.oc, repeats: g.n, card_code: g.code, sap_name: g.code ? M.byCode.get(g.code) || '' : '', basis: g.basis,
    so_n: g.so_n, so_v: Math.round(g.so_v), so_q: Math.round(g.so_q * 1000) / 1000, so_nums: g.so_nums.join(', '), inv_n: g.inv_n, inv_v: Math.round(g.inv_v), inv_q: Math.round(g.inv_q * 1000) / 1000, inv_nums: g.inv_nums.join(', ') })) };
}
