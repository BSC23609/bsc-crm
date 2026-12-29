import { route, send, readBody, getSql, needUser, query, audit, clean, cleanMulti, SEGMENTS, BUYER_TYPES, USAGE, REG_TYPES } from './_lib.js';
import { sapStatus, customer360, moreRows } from './_sap.js';
import { arStatementPdf } from './_ar_pdf.js';
import { loadConfig } from './_lib.js';
import crypto from 'node:crypto';
import { sendReminderWhatsApp, sendReminderEmail, appUrl } from './_notify.js';

// Accounts receivable: the same receivables.csv the MIS portal reads (published by refresh_receivables.ps1 on the SAP box).
const AR_URL = () => process.env.AR_CSV_URL || 'https://raw.githubusercontent.com/BSC23609/bsc-stock-data/main/receivables.csv';
let arCache = null;
function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.some(x => x.trim()));
  return body.map(r => Object.fromEntries((head || []).map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}
// When the SAP server last pushed receivables.csv: the time of the last GitHub commit to that file (cached 5 min).
let arMade = null;
async function arMadeAt() {
  if (arMade && Date.now() - arMade.at < 300000) return arMade.v;
  let v = arMade?.v || null;
  try {
    const m = AR_URL().match(/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+?)(?:\?|$)/);
    if (m) {
      const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'bsc-crm' };
      const tok = process.env.AR_CSV_TOKEN || process.env.GITHUB_TOKEN; if (tok) headers.Authorization = `token ${tok}`;
      const r = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}/commits?path=${encodeURIComponent(m[4])}&sha=${m[3]}&per_page=1`, { headers, signal: AbortSignal.timeout(8000) });
      const j = await r.json().catch(() => null);
      if (r.ok && Array.isArray(j) && j[0]) v = j[0].commit?.committer?.date || j[0].commit?.author?.date || v;
    }
  } catch { /* keep the last known time */ }
  arMade = { at: Date.now(), v };
  return v;
}
// Payments received "on account" in SAP (not yet matched to a bill) leave the bills open in the A/R file, so the file shows more
// than the customer's SAP account balance. Bring each customer's bills down to that balance, oldest bill first.
async function receivablesNet() {
  const ar = await receivables();
  const codes = [...new Set(ar.rows.map(r => r.card_code))];
  const bal = codes.length ? await getSql()`SELECT card_code, balance::float AS balance FROM crm_customers WHERE card_code = ANY(${codes}::text[])` : [];
  const B = Object.fromEntries(bal.map(b => [b.card_code, b.balance]));
  const out = [];
  for (const code of codes) {
    const bills = ar.rows.filter(r => r.card_code === code).map(r => ({ ...r, bill_amount: r.amount }));
    const open = bills.reduce((a, r) => a + r.amount, 0);
    let credit = B[code] == null ? 0 : Math.round((open - Math.max(0, B[code])) * 100) / 100;
    if (credit > 1) {
      bills.sort((x, y) => String(x.bill_date).localeCompare(String(y.bill_date)) || String(x.bill_no).localeCompare(String(y.bill_no)));
      for (const r of bills) { if (credit <= 0) break; const cut = Math.min(r.amount, credit); r.amount = Math.round((r.amount - cut) * 100) / 100; credit -= cut; r.on_account = Math.round(cut * 100) / 100; }
    }
    bills.filter(r => r.amount > 0.5).forEach(r => out.push(r));
  }
  return { ...ar, rows: out };
}
// a bill as shown to the customer: invoice no., date, invoice amount, already paid, due amount, due date, days
const billOut = r => ({ bill_no: r.bill_no, bill_date: r.bill_date, due_date: r.due_date, days: r.days, amount: r.amount,
  inv_total: r.inv_total || null, paid: r.inv_total ? Math.max(0, Math.round((r.inv_total - r.amount) * 100) / 100) : null });
async function receivables() {
  if (arCache && Date.now() - arCache.at < 60000) return arCache;
  const headers = { 'Cache-Control': 'no-cache' };
  if (process.env.AR_CSV_TOKEN) headers.Authorization = `token ${process.env.AR_CSV_TOKEN}`;   // if the data repo is made private
  const r = await fetch(AR_URL() + '?t=' + Date.now(), { headers, signal: AbortSignal.timeout(15000) });
  if (!r.ok) { const e = new Error(`Receivables file not reachable (${r.status})`); e.status = 502; throw e; }
  const rows = parseCsv(await r.text()).map(x => ({
    branch: x.Branch, card_code: x.CardCode, name: x.CardName, bill_no: x.BillNo, bill_date: x.BillDate, due_date: x.DueDate,
    days: parseInt(x.DelayDays, 10) || 0, executive: x.Executive, amount: Number(x.Outstanding) || 0, mobile: x.Mobile, phone: x.Phone, email: x.Email
  }));
  // the receivables file carries only the last digits of the invoice (DocNum 501015736 → "5736"): take the full invoice no. and the
  // invoice amount from the SAP invoice push (same customer, same date, number ending in those digits)
  try {
    const codes = [...new Set(rows.map(r => r.card_code))], dates = [...new Set(rows.map(r => r.bill_date).filter(Boolean))];
    const inv = codes.length ? await getSql()`SELECT card_code, data->>'InvoiceNo' AS no, data->>'DocNum' AS num, data->>'DocDate' AS d, (data->>'DocTotal')::float AS total
      FROM crm_sap WHERE section = 'invoices' AND card_code = ANY(${codes}::text[]) AND data->>'DocDate' = ANY(${dates}::text[]) AND COALESCE(data->>'CANCELED', 'N') = 'N'` : [];
    const by = new Map(); inv.forEach(i => { const k = i.card_code + '|' + i.d; (by.get(k) || by.set(k, []).get(k)).push(i); });
    for (const r of rows) {
      const bn = String(r.bill_no || '').trim(); if (!bn) continue;
      const hit = (by.get(r.card_code + '|' + r.bill_date) || []).filter(i => String(i.num).endsWith(bn) || String(i.no).endsWith(bn));
      if (hit.length === 1) { r.bill_short = bn; r.bill_no = hit[0].no || hit[0].num; r.inv_total = hit[0].total; }
    }
  } catch { /* keep the short numbers */ }
  arCache = { at: Date.now(), fetched: new Date().toISOString(), made: await arMadeAt(), rows };
  return arCache;
}

// GET                      -> all customers (as pushed from SAP every 15 min) + CRM details
// GET ?code=C10001         -> customer 360 (SAP data + CRM history)
// GET ?code=..&more=invoices|payments&limit=200
// POST {action:'profile', code, ...}
// For the confirm prompt: overdue amount and bills per customer from the SAP receivables file (read fresh),
// plus the open invoices from the SAP push, so a payment booked in SAP since the file was made shows up as a difference.
async function arPreview(codes) {
  const ar = await receivablesNet();
  const st = await sapStatus();
  const open = await getSql()`SELECT card_code, data, (CURRENT_DATE - (data->>'DocDueDate')::date) AS days FROM crm_sap
    WHERE section = 'invoices' AND card_code = ANY(${codes}::text[]) AND data->>'DocStatus' = 'O'`;
  const items = codes.map(code => {
    const inv = ar.rows.filter(r => r.card_code === code);
    let due = inv.filter(r => r.days > 0 && r.amount > 0).sort((x, y) => y.days - x.days), mode = 'overdue';
    if (!due.length) { due = inv.filter(r => r.amount > 0).sort((x, y) => String(x.due_date).localeCompare(String(y.due_date))); mode = 'due'; }   // nothing overdue: all open bills
    const amount = due.reduce((a, r) => a + r.amount, 0);
    const mine = open.filter(r => r.card_code === code).map(r => ({ amt: (Number(r.data.DocTotal) || 0) - (Number(r.data.PaidToDate) || 0), days: Number(r.days) })).filter(r => r.amt > 0.5);
    const sapOverdue = mine.length ? mine.filter(r => r.days > 0).reduce((a, r) => a + r.amt, 0) : null;
    return { code, company: inv[0]?.name || code, amount, mode, notDue: mode === 'due' ? 0 : inv.filter(r => r.days <= 0).reduce((a, r) => a + r.amount, 0),
      bills: due.map(billOut),
      sapOverdue, differs: sapOverdue != null && Math.abs(sapOverdue - amount) > 1 };
  });
  return { checkedAt: new Date().toISOString(), sapSyncedAt: st.at || null, sapStale: !!st.stale, items };
}

// Reminder recipients: SAP numbers / emails plus any extra ones, cleaned and de-duplicated (numbers by their last 10 digits).
const tenDigit = p => { const d = String(p || '').replace(/\D/g, '').replace(/^(91|0)(?=[6-9]\d{9}$)/, ''); return /^[6-9]\d{9}$/.test(d) ? d : ''; };
const uniqPhones = list => [...new Set(list.flatMap(x => String(x || '').split(/[,;\/\n]+/)).map(tenDigit).filter(Boolean))].slice(0, 20);
const uniqEmails = list => [...new Set(list.flatMap(x => String(x || '').split(/[,;\s]+/)).map(e => e.trim().toLowerCase()).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))].slice(0, 10);
const sapPhones = inv => uniqPhones(inv.flatMap(r => [r.mobile, r.phone]));
const sapEmails = inv => uniqEmails(inv.map(r => r.email));

export default route(async (req, res) => {
  const sql = getSql();
  if (req.method === 'POST') {
    const me = await needUser(req, { edit: true });
    const b = await readBody(req);
    if (b.action === 'profile') {
      const code = clean(b.code, 40);
      const [c] = await sql`SELECT card_code FROM crm_customers WHERE card_code = ${code}`;
      if (!c) return send(res, 404, { error: 'Unknown customer' });
      const segment = SEGMENTS.includes(b.segment) ? b.segment : clean(b.segment, 80) || null;
      const buyers = (Array.isArray(b.buyer_types) ? b.buyer_types : []).map(x => clean(x, 60)).filter(Boolean).slice(0, 10);
      const tags = (Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(',')).map(x => clean(x, 30)).filter(Boolean).slice(0, 12);
      await sql`INSERT INTO crm_profiles (card_code, segment, buyer_types, usage, reg_type, owner_email, tags, notes, updated_at, updated_by)
        VALUES (${code}, ${segment}, ${buyers}, ${USAGE.includes(b.usage) ? b.usage : null}, ${REG_TYPES.includes(b.reg_type) ? b.reg_type : null},
                ${clean(b.owner_email, 120).toLowerCase() || null}, ${tags}, ${cleanMulti(b.notes, 4000) || null}, now(), ${me.email})
        ON CONFLICT (card_code) DO UPDATE SET segment = EXCLUDED.segment, buyer_types = EXCLUDED.buyer_types, usage = EXCLUDED.usage,
          reg_type = EXCLUDED.reg_type, owner_email = EXCLUDED.owner_email, tags = EXCLUDED.tags, notes = EXCLUDED.notes,
          updated_at = now(), updated_by = EXCLUDED.updated_by`;
      await audit(me.email, 'profile', { code });
      return send(res, 200, { ok: true });
    }
    if (b.action === 'ar_preview') {   // fresh overdue figures for the confirm prompt, checked against the SAP open-invoice push
      const codes = [...new Set((Array.isArray(b.codes) ? b.codes : []).map(c => clean(c, 40)).filter(Boolean))].slice(0, 150);
      if (!codes.length) return send(res, 400, { error: 'Select at least one customer' });
      arCache = null;
      return send(res, 200, await arPreview(codes));
    }
    if (b.action === 'ar_remind') {   // payment reminder by WhatsApp + email; amounts are re-read here, never taken from the browser
      const codes = [...new Set((Array.isArray(b.codes) ? b.codes : []).map(c => clean(c, 40)).filter(Boolean))].slice(0, 150);
      if (!codes.length) return send(res, 400, { error: 'Select at least one customer' });
      if (b.expect) arCache = null;   // confirmed from the prompt: read SAP figures fresh again
      const ar = await receivablesNet();
      const logo = appUrl() + '/img/bsc-logo.png';
      const cfg = await loadConfig();
      const known = new Set((await sql`SELECT card_code FROM crm_customers WHERE card_code = ANY(${codes}::text[])`).map(r => r.card_code));
      // per-customer numbers / emails chosen in the dialog; "extra" ones can be remembered for next time
      const targets = b.targets && typeof b.targets === 'object' ? b.targets : {};
      for (const [code, t] of Object.entries(targets)) {
        if (!codes.includes(code) || !t || !t.save) continue;
        const ph = Array.isArray(t.extraPhones) ? uniqPhones(t.extraPhones) : null, em = Array.isArray(t.extraEmails) ? uniqEmails(t.extraEmails) : null;
        if (ph) await sql`INSERT INTO crm_ar_contacts (card_code, phones, updated_by) VALUES (${code}, ${ph}, ${me.email})
          ON CONFLICT (card_code) DO UPDATE SET phones = EXCLUDED.phones, updated_by = EXCLUDED.updated_by, updated_at = now()`;
        if (em) await sql`INSERT INTO crm_ar_contacts (card_code, emails, updated_by) VALUES (${code}, ${em}, ${me.email})
          ON CONFLICT (card_code) DO UPDATE SET emails = EXCLUDED.emails, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      }
      const saved = Object.fromEntries((await sql`SELECT card_code, phones, emails FROM crm_ar_contacts WHERE card_code = ANY(${codes}::text[])`).map(r => [r.card_code, r]));
      const one = async code => {
        const inv = ar.rows.filter(r => r.card_code === code);
        if (!inv.length) return { code, ok: false, message: 'No open bills any more' };
        // Overdue bills (unpaid, past the due date) when there are any; otherwise every open bill, worded as "outstanding, due on …" (mode 'due').
        let due = inv.filter(r => r.days > 0 && r.amount > 0).sort((x, y) => y.days - x.days), mode = 'overdue';
        if (!due.length) { due = inv.filter(r => r.amount > 0).sort((x, y) => String(x.due_date).localeCompare(String(y.due_date))); mode = 'due'; }
        const g = { company: inv[0].name, amount: due.reduce((a, r) => a + r.amount, 0), bills: due.map(billOut), maxDays: due.length ? due[0].days : 0, mode };
        if (g.amount <= 0) return { code, company: g.company, ok: false, message: 'Nothing outstanding — no reminder sent' };
        const exp = b.expect && Number(b.expect[code]);
        if (exp && Math.abs(exp - g.amount) > 1) return { code, company: g.company, ok: false, changed: true, amount: g.amount,
          message: `Not sent — the ${mode === 'due' ? 'outstanding' : 'overdue'} amount in SAP changed to ${Math.round(g.amount).toLocaleString('en-IN')} since you checked. Check again and send.` };
        const t = targets[code] || {};
        const phones = Array.isArray(t.phones) ? uniqPhones(t.phones) : uniqPhones([...sapPhones(inv), ...(saved[code]?.phones || [])]);
        const emails = Array.isArray(t.emails) ? uniqEmails(t.emails) : uniqEmails([...sapEmails(inv), ...(saved[code]?.emails || [])]);
        const phone = phones.join(', '), email = emails.join(', ');
        // statement of overdue bills: a snapshot + unguessable link (WhatsApp document header) and the same PDF for the email
        const token = crypto.randomBytes(18).toString('base64url');
        const snap = { ref: `ST-${code}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`, code, company: g.company, amount: g.amount, mode,
          notDue: mode === 'due' ? 0 : inv.filter(r => r.days <= 0).reduce((a, r) => a + r.amount, 0), at: new Date().toISOString(),
          bills: due.map(billOut) };
        await sql`INSERT INTO crm_ar_statements (token, card_code, company, data, created_by) VALUES (${token}, ${code}, ${g.company}, ${JSON.stringify(snap)}::jsonb, ${me.email || me.key || null})`;
        const pdfUrl = `${appUrl()}/s/${token}.pdf`;
        const pdf = b.email === false ? null : await arStatementPdf(cfg, snap).catch(() => null);
        const waOne = async () => {
          if (!phones.length) return { ok: false, message: 'No mobile number' };
          const rs = [];
          for (const p of phones) rs.push({ p, r: await sendReminderWhatsApp(p, g, pdfUrl) });
          const okN = rs.filter(x => x.r.ok).length;
          return { ok: okN > 0, sent: okN, total: rs.length, pdf: rs.some(x => x.r.pdf), message: rs.map(x => `${x.p}: ${x.r.ok ? (x.r.img ? 'sent with statement picture' : x.r.pdf ? 'sent with PDF statement' : (x.r.message || 'sent without statement')) : x.r.message}`).join(' · ') };
        };
        const [wa, em] = await Promise.all([b.whatsapp === false ? null : waOne(), b.email === false ? null : sendReminderEmail(email, g, logo, pdf)]);
        await sql`INSERT INTO crm_ar_reminders (card_code, company, amount, overdue, bills, phone, email, wa_ok, email_ok, detail, sent_by)
          VALUES (${code}, ${g.company}, ${g.amount}, ${g.amount}, ${g.bills.length}, ${phone || null}, ${email || null}, ${wa ? wa.ok : null}, ${em ? em.ok : null},
                  ${JSON.stringify({ wa: wa?.message, email: em?.message })}::jsonb, ${me.email})`;
        if (known.has(code) && (wa?.ok || em?.ok)) await sql`INSERT INTO crm_activities (card_code, type, subject, notes, done, owner_email, created_by)
          VALUES (${code}, ${wa?.ok ? 'whatsapp' : 'email'}, ${'Payment reminder sent – ' + Math.round(g.amount).toLocaleString('en-IN')},
                  ${[wa?.message, em?.message].filter(Boolean).join('\n')}, true, ${me.email}, ${me.email})`;
        return { code, company: g.company, amount: g.amount, ok: !!(wa?.ok || em?.ok), wa, email: em, statement: pdfUrl };
      };
      const results = [];
      for (let i = 0; i < codes.length; i += 4) results.push(...await Promise.all(codes.slice(i, i + 4).map(c => one(c).catch(e => ({ code: c, ok: false, message: e.message })))));
      await audit(me.email, 'ar_remind', { n: codes.length, ok: results.filter(r => r.ok).length });
      return send(res, 200, { results });
    }
    return send(res, 400, { error: 'Unknown action' });
  }

  const me = await needUser(req);
  const q = query(req);

  if (q.get('ar')) {
    const ar = await receivablesNet();
    const codes = [...new Set(ar.rows.map(r => r.card_code))];
    const known = codes.length ? await sql.query(`SELECT c.card_code, c.credit_line::float AS credit_line, c.slp_name, p.owner_email,
        (SELECT MAX(created_at) FROM crm_activities a WHERE a.card_code = c.card_code) AS last_activity,
        (SELECT COUNT(*)::int FROM crm_activities a WHERE a.card_code = c.card_code AND NOT a.done AND a.follow_up_at IS NOT NULL) AS open_followups
      FROM crm_customers c LEFT JOIN crm_profiles p ON p.card_code = c.card_code WHERE c.card_code = ANY($1::text[])`, [codes]) : [];
    // last WhatsApp and last email reminder per customer, kept apart so each column shows its own status
    const remWa = codes.length ? await sql`SELECT DISTINCT ON (card_code) card_code, sent_at, sent_by, wa_ok AS ok, phone AS sent_to, detail->>'wa' AS message FROM crm_ar_reminders
      WHERE card_code = ANY(${codes}::text[]) AND wa_ok IS NOT NULL ORDER BY card_code, sent_at DESC` : [];
    const remEm = codes.length ? await sql`SELECT DISTINCT ON (card_code) card_code, sent_at, sent_by, email_ok AS ok, email AS sent_to, detail->>'email' AS message FROM crm_ar_reminders
      WHERE card_code = ANY(${codes}::text[]) AND email_ok IS NOT NULL ORDER BY card_code, sent_at DESC` : [];
    const contacts = codes.length ? await sql`SELECT card_code, phones, emails FROM crm_ar_contacts WHERE card_code = ANY(${codes}::text[])` : [];
    const by = rows => Object.fromEntries(rows.map(r => [r.card_code, r]));
    // Executive = the customer master's sales employee in SAP (falls back to the one on the invoice when the master has none);
    // the invoice's own sales employee is kept as bill_executive
    const master = Object.fromEntries(known.map(k => [k.card_code, String(k.slp_name || '').trim()]));
    const rows = ar.rows.map(r => { const m = master[r.card_code]; const use = m && !/^-?\s*no sales employee/i.test(m) ? m : r.executive;
      return { ...r, executive: use, bill_executive: r.executive }; });
    return send(res, 200, { rows, fetched: ar.fetched, made: ar.made, customers: Object.fromEntries(known.map(k => [k.card_code, k])), remWa: by(remWa), remEm: by(remEm), contacts: by(contacts) });
  }

  const code = q.get('code');
  if (code && q.get('more')) {
    const kind = q.get('more') === 'payments' ? 'payments' : 'invoices';
    return send(res, 200, { [kind]: await moreRows(code, kind, Number(q.get('limit')) || 200) });
  }

  if (code) {
    const [cached] = await sql`SELECT * FROM crm_customers WHERE card_code = ${code}`;
    if (!cached) return send(res, 404, { error: 'Customer not found (it reaches the CRM within 15 minutes of being created in SAP)' });
    const live = await customer360(code);
    const sap = await sapStatus();
    const [profile] = await sql`SELECT * FROM crm_profiles WHERE card_code = ${code}`;
    const kyc = await sql`SELECT id, ref, status, company, gstin, source, submitted_at, created_at, data->>'segment' AS segment FROM crm_kyc
                          WHERE card_code = ${code} OR (gstin IS NOT NULL AND gstin = ${cached?.gstin || '#'}) ORDER BY id DESC`;
    const feedback = await sql`SELECT id, invoice_no, invoice_date, score, comment, comment_en, comment_lang, status, discount, created_at,
                                      q_delivery, q_quality, q_response, q_comm, q_relation, q_docs, q_pricing
                               FROM crm_feedback WHERE card_code = ${code} ORDER BY created_at DESC`;
    const activities = await sql`SELECT * FROM crm_activities WHERE card_code = ${code} ORDER BY created_at DESC LIMIT 200`;
    const leads = await sql`SELECT id, company, stage, product, est_mt, updated_at FROM crm_leads WHERE card_code = ${code} ORDER BY id DESC`;
    // Other SAP ledgers of the same company (same PAN, different GSTIN/state) — helps spot duplicates and branches.
    const related = cached?.pan ? await sql`SELECT card_code, name, gstin, state FROM crm_customers WHERE pan = ${cached.pan} AND card_code <> ${code}` : [];
    const mails = await sql`SELECT m.id, m.received_at, m.from_email, m.from_name, m.subject, m.category, m.party_id, m.attachments,
        m.extracted->>'summary' AS summary, m.extracted->>'action_needed' AS action_needed, m.extracted->'products' AS products
      FROM crm_mail m WHERE m.card_code = ${code} ORDER BY m.received_at DESC LIMIT 100`;
    return send(res, 200, { cached, live, sap, profile: profile || null, kyc, feedback, activities, leads, related, mails });
  }

  const rows = await sql`
    SELECT c.card_code, c.name, c.gstin, c.slp_code, c.slp_name, c.group_name, c.city, c.state, c.phone, c.email,
           c.balance::float AS balance, c.orders_bal::float AS orders_bal, c.credit_line::float AS credit_line,
           c.sales365::float AS sales365, c.sales90::float AS sales90, c.qty365::float AS qty365, c.invoices365,
           c.last_invoice, c.frozen, c.in_sap, c.created_sap,
           p.segment, p.buyer_types, p.usage, p.owner_email, p.tags,
           f.n AS fb_count, f.avg AS fb_avg,
           a.open AS open_followups, a.last_at AS last_activity
    FROM crm_customers c
    LEFT JOIN crm_profiles p ON p.card_code = c.card_code
    LEFT JOIN (SELECT card_code, COUNT(*)::int AS n, ROUND(AVG(score), 2)::float AS avg FROM crm_feedback WHERE card_code IS NOT NULL GROUP BY card_code) f
           ON f.card_code = c.card_code
    LEFT JOIN (SELECT card_code, COUNT(*) FILTER (WHERE follow_up_at IS NOT NULL AND NOT done)::int AS open, MAX(created_at) AS last_at
               FROM crm_activities WHERE card_code IS NOT NULL GROUP BY card_code) a ON a.card_code = c.card_code
    ORDER BY c.name`;
  return send(res, 200, { customers: rows, sync: await sapStatus(), me: { slp_code: me.slp_code } });
});
