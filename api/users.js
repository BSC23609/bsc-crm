import crypto from 'node:crypto';
import { route, send, readBody, getSql, needUser, hashPassword, audit, loadConfig, DEFAULT_CFG, emailOk, clean, commonPassword, phoneDigits } from './_lib.js';
import { TEMPLATES, tplName, tplReset, watiPing, whatsappReady, appUrl } from './_notify.js';
import { handleWati, handleWeb, handleGads, contactToLead } from './_leads.js';
import { channelOwner } from './_autoenq.js';

const ROLES = ['admin', 'sales', 'viewer', 'broker', 'fieldvisit'];   // fieldvisit = the Field visits screen only   // broker = an outside account like VB: own leads only (shown as "Own leads only")

// POST {action: list | add | import | update | reset_password | delete | config | save_config | audit}   (admins)
const mobileOf = v => { const d = phoneDigits(v); return /^[6-9]\d{9}$/.test(d) ? d : null; };
const roleFor = (role, dept) => ROLES.includes(String(role || '').toLowerCase()) ? String(role).toLowerCase() : /management/i.test(dept || '') ? 'admin' : 'sales';
export default route(async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  const me = await needUser(req, { admin: true });
  const b = await readBody(req);
  const sql = getSql();

  if (b.action === 'list') {
    const users = await sql`SELECT id, email, name, role, slp_code, active, created_at, emp_code, mobile, designation, landline, dept, must_change FROM crm_users ORDER BY active DESC, name, email`;
    const slps = await sql`SELECT slp_code, MAX(slp_name) AS slp_name, COUNT(*)::int AS customers FROM crm_customers
                           WHERE slp_code IS NOT NULL GROUP BY slp_code ORDER BY MAX(slp_name)`;
    return send(res, 200, { users, slps });
  }
  if (b.action === 'add') {
    const email = String(b.email || '').trim().toLowerCase() || null;
    const emp = clean(b.emp_code, 30).toUpperCase() || null;
    if (email && !emailOk(email)) return send(res, 400, { error: 'Enter a valid email' });
    if (!email && !emp) return send(res, 400, { error: 'Enter an email or an employee code (used to sign in)' });
    const mobile = b.mobile ? mobileOf(b.mobile) : null;
    if (b.mobile && !mobile) return send(res, 400, { error: 'Mobile must be a 10-digit Indian number' });
    const rows = await sql`INSERT INTO crm_users (email, emp_code, mobile, name, designation, dept, role, slp_code, pw_hash, must_change)
      VALUES (${email}, ${emp}, ${mobile}, ${clean(b.name, 80)}, ${clean(b.designation, 80) || null}, ${clean(b.dept, 40) || null},
              ${roleFor(b.role, b.dept)}, ${b.slp_code ? Number(b.slp_code) : null}, ${hashPassword(commonPassword())}, true)
      ON CONFLICT DO NOTHING RETURNING id`;
    if (!rows.length) return send(res, 400, { error: 'That email or employee code already has an account' });
    await audit(me.email, 'user_add', { email, emp });
    return send(res, 200, { ok: true, password: commonPassword() });
  }
  if (b.action === 'import') {
    // Rows pasted from Excel: Emp No | Name | Designation | Dept | Mobile [| Email] [| Role]. Existing employee codes are updated.
    let added = 0, updated = 0; const problems = [];
    for (const r of (Array.isArray(b.rows) ? b.rows : []).slice(0, 500)) {
      const emp = clean(r.emp_code, 30).toUpperCase(), name = clean(r.name, 80);
      if (!emp || !name) { problems.push(`Skipped a row without Emp No / Name (${emp || name || 'blank'})`); continue; }
      const mobile = r.mobile ? mobileOf(r.mobile) : null;
      if (r.mobile && !mobile) problems.push(`${emp}: mobile "${r.mobile}" is not a 10-digit Indian number — saved without mobile`);
      const email = String(r.email || '').trim().toLowerCase();
      const em = email && emailOk(email) ? email : null;
      const [ex] = await sql`SELECT id FROM crm_users WHERE upper(emp_code) = ${emp} OR (${!!em} AND lower(email) = ${em || ''}) LIMIT 1`;
      if (ex) {
        await sql`UPDATE crm_users SET emp_code = ${emp}, name = ${name}, designation = ${clean(r.designation, 80) || null}, dept = ${clean(r.dept, 40) || null},
                  mobile = COALESCE(${mobile}, mobile), email = COALESCE(email, ${em}) WHERE id = ${ex.id}`;
        updated++;
      } else {
        await sql`INSERT INTO crm_users (email, emp_code, mobile, name, designation, dept, role, pw_hash, must_change)
                  VALUES (${em}, ${emp}, ${mobile}, ${name}, ${clean(r.designation, 80) || null}, ${clean(r.dept, 40) || null},
                          ${roleFor(r.role, r.dept)}, ${hashPassword(commonPassword())}, true)`;
        added++;
      }
    }
    await audit(me.email, 'user_import', { added, updated });
    return send(res, 200, { ok: true, added, updated, problems, password: commonPassword() });
  }
  if (b.action === 'update') {
    const id = Number(b.id);
    if (id === me.id && (b.role !== 'admin' || b.active === false)) return send(res, 400, { error: 'You cannot remove your own admin access' });
    const mobile = b.mobile === undefined ? undefined : (b.mobile ? mobileOf(b.mobile) : null);
    if (b.mobile && !mobile) return send(res, 400, { error: 'Mobile must be a 10-digit Indian number' });
    await sql`UPDATE crm_users SET name = ${clean(b.name, 80)}, role = ${ROLES.includes(b.role) ? b.role : 'sales'},
              slp_code = ${b.slp_code ? Number(b.slp_code) : null}, active = ${b.active !== false} WHERE id = ${id}`;
    if (mobile !== undefined) await sql`UPDATE crm_users SET mobile = ${mobile} WHERE id = ${id}`;
    if (b.designation !== undefined) await sql`UPDATE crm_users SET designation = ${clean(b.designation, 80) || null} WHERE id = ${id}`;
    if (b.landline !== undefined) await sql`UPDATE crm_users SET landline = ${clean(b.landline, 30) || null} WHERE id = ${id}`;
    await audit(me.email, 'user_update', { id, role: b.role, active: b.active !== false });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'reset_password') {
    await sql`UPDATE crm_users SET pw_hash = ${hashPassword(commonPassword())}, must_change = true WHERE id = ${Number(b.id)}`;
    await audit(me.email, 'user_reset', { id: Number(b.id) });
    return send(res, 200, { ok: true, password: commonPassword() });
  }
  if (b.action === 'delete') {
    if (Number(b.id) === me.id) return send(res, 400, { error: 'You cannot delete yourself' });
    await sql`DELETE FROM crm_users WHERE id = ${Number(b.id)}`;
    await audit(me.email, 'user_delete', { id: Number(b.id) });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'config') return send(res, 200, { config: await loadConfig() });
  if (b.action === 'save_config') {
    const cur = await loadConfig();
    const c = b.config || {};
    const list = (v, d) => Array.isArray(v) ? v.map(x => clean(x, 80)).filter(Boolean).slice(0, 40) : d;
    const next = {
      ...cur,
      discountPerTon: Math.max(0, Number(c.discountPerTon ?? cur.discountPerTon) || 0),
      lowScore: Math.min(4, Math.max(1, Number(c.lowScore ?? cur.lowScore) || 2)),
      dormantDays: Math.min(730, Math.max(30, Number(c.dormantDays ?? cur.dormantDays) || 90)),
      kycOpen: c.kycOpen !== false, feedbackOpen: c.feedbackOpen !== false,
      leadSources: list(c.leadSources, cur.leadSources || DEFAULT_CFG.leadSources),
      products: list(c.products, cur.products || DEFAULT_CFG.products),
      lostReasons: list(c.lostReasons, cur.lostReasons || DEFAULT_CFG.lostReasons)
    };
    await sql`UPDATE crm_config SET data = ${JSON.stringify(next)}::jsonb, updated_at = now(), updated_by = ${me.email} WHERE id = 1`;
    await audit(me.email, 'settings', {});
    return send(res, 200, { ok: true, config: next });
  }
  /* ---------------- Admin → WATI ---------------- */
  if (b.action === 'wati_get') {
    const cfg = await loadConfig();
    const staff = await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k, name, designation, mobile FROM crm_users WHERE active AND role NOT IN ('viewer', 'broker', 'fieldvisit') ORDER BY name`;
    const templates = [];
    for (const [k, [envKey, def, label, params]] of Object.entries(TEMPLATES))
      templates.push({ key: k, label, params, def, env: process.env[envKey] ? envKey : null, override: cfg.watiTemplates[k] || '', used: await tplName(k) });
    const events = await sql`SELECT id, channel, received_at, phone, name, text, result, lead_id, operator, ad FROM crm_lead_events WHERE channel LIKE 'wati%' ORDER BY id DESC LIMIT 60`;
    const [st] = await sql`SELECT COUNT(*) FILTER (WHERE result LIKE 'new lead%')::int AS leads, COUNT(*)::int AS events, MAX(received_at) AS last
      FROM crm_lead_events WHERE channel = 'wati' AND received_at > now() - interval '30 days'`;
    const sorted = await sql`SELECT status, COUNT(*)::int AS n FROM crm_wa_contacts WHERE first_at > now() - interval '30 days' GROUP BY status`;
    // operators and ads seen in WATI messages, so they can be mapped to a company
    const operators = (await sql`SELECT operator AS k, COUNT(*)::int AS n FROM crm_lead_events WHERE operator IS NOT NULL GROUP BY operator ORDER BY n DESC LIMIT 50`);
    const ads = (await sql`SELECT ad AS k, COUNT(*)::int AS n, MAX(received_at) AS last FROM crm_lead_events WHERE ad IS NOT NULL GROUP BY ad ORDER BY last DESC LIMIT 50`);
    for (const k of Object.keys(cfg.wati.operators)) if (!operators.some(o => o.k === k)) operators.push({ k, n: 0 });
    for (const k of Object.keys(cfg.wati.ads)) if (!ads.some(o => o.k === k)) ads.push({ k, n: 0 });
    const chOwners = { online: await channelOwner(sql, cfg, 'online'), mail: await channelOwner(sql, cfg, 'mail') };
    return send(res, 200, { wati: cfg.wati, chOwners, templates, staff, events, stats: st, sorted, operators, ads, ready: whatsappReady(), baseSet: !!process.env.WATI_BASE_URL, tokenSet: !!process.env.WATI_TOKEN,
      aiReady: !!(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY), hookUrl: `${appUrl()}/hook/wati?t=${cfg.hookToken}` });
  }
  if (b.action === 'wati_save') {
    const cur = await loadConfig(), w = b.wati || {};
    const staffKeys = (await sql`SELECT COALESCE(email, 'emp:' || lower(emp_code), 'uid:' || id) AS k FROM crm_users WHERE active AND role NOT IN ('broker', 'fieldvisit')`).map(r => r.k);
    const people = v => (Array.isArray(v) ? v : []).map(x => clean(x, 120)).filter(x => staffKeys.includes(x)).slice(0, 30);
    const words = v => (Array.isArray(v) ? v : []).map(x => clean(x, 40).toLowerCase()).filter(Boolean).slice(0, 120);
    const cats = cur.wati.categories.map(c => { const n = (w.categories || []).find(x => x.key === c.key) || {}; return { ...c, owners: people(n.owners ?? c.owners), words: n.words ? words(n.words) : c.words }; });
    const others = {}; for (const [k, o] of Object.entries(cur.wati.others)) others[k] = { ...o, words: w.others?.[k]?.words ? words(w.others[k].words) : o.words };
    const TARGETS = ['bsc', 'metfraa', 'crayon', 'not_lead', ...cats.map(c => 'bsc:' + c.key)];
    const mapOf = v => Object.fromEntries(Object.entries(v || {}).map(([k, t]) => [clean(k, 300), t]).filter(([k, t]) => k && TARGETS.includes(t)).slice(0, 200));
    const wati = {
      ...cur.wati,
      capture: !!w.capture, skipCustomers: w.skipCustomers !== false, skipStaff: w.skipStaff !== false, notifyOwner: !!w.notifyOwner, followUp: w.followUp !== false,
      autoAssign: w.autoAssign !== false, useAi: w.useAi !== false, categories: cats, generalOwners: people(w.generalOwners), others,
      operators: mapOf(w.operators), ads: mapOf(w.ads), ignoreWords: words(w.ignoreWords).slice(0, 40)
    };
    for (const k of ['onlineOwner', 'mailOwner']) if (w[k] !== undefined) wati[k] = w[k] === '' ? '' : (staffKeys.includes(clean(w[k], 120)) ? clean(w[k], 120) : cur.wati[k]);
    delete wati.assign; delete wati.owners; wati.ownersManual = true; wati.generalSetup = { ...(cur.wati.generalSetup || {}), done: true };
    const watiTemplates = {};
    for (const k of Object.keys(TEMPLATES)) { const v = clean((b.templates || {})[k], 80); if (v && !/^[a-z0-9_]+$/.test(v)) return send(res, 400, { error: `Template name "${v}" can only have lower-case letters, numbers and _` }); if (v) watiTemplates[k] = v; }
    await sql`UPDATE crm_config SET data = ${JSON.stringify({ ...cur, wati, watiTemplates })}::jsonb, updated_at = now(), updated_by = ${me.email} WHERE id = 1`;
    tplReset();
    await audit(me.email, 'wati_settings', { capture: wati.capture });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'wati_token_new') {
    await sql`UPDATE crm_config SET data = jsonb_set(data, '{hookToken}', to_jsonb(${crypto.randomBytes(18).toString('base64url')}::text)) WHERE id = 1`;
    await audit(me.email, 'wati_token_new', {});
    return send(res, 200, { ok: true });
  }
  if (b.action === 'wati_test') return send(res, 200, await watiPing());

  /* ---------------- Admin → Quotation settings ---------------- */
  if (b.action === 'quote_settings_save') {
    const cur = await loadConfig(), x = b.quote || {};
    const gstin = clean(x.companyGstin, 15).toUpperCase();
    if (gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) return send(res, 400, { error: 'Company GSTIN looks wrong' });
    const quote = { ...cur.quote,
      companyGstin: gstin, companyPan: clean(x.companyPan, 10).toUpperCase(), cin: clean(x.cin, 25).toUpperCase(),
      phone: clean(x.phone, 40) || cur.quote.phone, email: clean(x.email, 80) || cur.quote.email, website: clean(x.website, 80) || cur.quote.website,
      branchOffice: clean(x.branchOffice, 200), signatory: clean(x.signatory, 80) || cur.quote.signatory,
      validityDays: Math.min(90, Math.max(1, Number(x.validityDays) || 7)), gstPct: Math.min(28, Math.max(0, Number(x.gstPct ?? 18))),
      delivery: clean(x.delivery, 200), payment: clean(x.payment, 200),
      bank: { name: clean(x.bank?.name, 80), branch: clean(x.bank?.branch, 80), account: clean(x.bank?.account, 30), ifsc: clean(x.bank?.ifsc, 11).toUpperCase() },
      terms: String(x.terms || '').split('\n').map(t => clean(t, 300)).filter(Boolean).slice(0, 25) };
    await sql`UPDATE crm_config SET data = ${JSON.stringify({ ...cur, quote })}::jsonb, updated_at = now(), updated_by = ${me.email} WHERE id = 1`;
    await audit(me.email, 'quote_settings', {});
    return send(res, 200, { ok: true });
  }

  /* ---------------- Admin → Website & Google Ads ---------------- */
  if (b.action === 'web_get') {
    const cfg = await loadConfig();
    const events = await sql`SELECT id, channel, received_at, phone, name, text, result, lead_id FROM crm_lead_events WHERE channel LIKE 'web%' OR channel LIKE 'gads%' ORDER BY id DESC LIMIT 60`;
    const stats = await sql`SELECT source, COUNT(*)::int AS n FROM crm_leads WHERE created_at > now() - interval '30 days' AND channel IN ('web', 'gads', 'whatsapp') GROUP BY source ORDER BY n DESC`;
    return send(res, 200, { web: cfg.web, tags: cfg.wati.tags, events, stats, base: appUrl(), gadsKey: cfg.gadsKey });
  }
  if (b.action === 'web_save') {
    const cur = await loadConfig();
    const origins = (Array.isArray(b.origins) ? b.origins : []).map(o => clean(o, 120).replace(/\/+$/, '').toLowerCase()).filter(o => /^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(o)).slice(0, 20);
    if (!origins.length) return send(res, 400, { error: 'Add at least one website address, e.g. https://bharatsteels.in' });
    const tags = (Array.isArray(b.tags) ? b.tags : []).map(t => ({ phrase: clean(t.phrase, 80), source: clean(t.source, 60) })).filter(t => t.phrase && t.source).slice(0, 20);
    await sql`UPDATE crm_config SET data = ${JSON.stringify({ ...cur, web: { ...cur.web, capture: !!b.capture, origins }, wati: { ...cur.wati, tags } })}::jsonb, updated_at = now(), updated_by = ${me.email} WHERE id = 1`;
    await audit(me.email, 'web_settings', { capture: !!b.capture });
    return send(res, 200, { ok: true });
  }
  if (b.action === 'web_key_new') {
    await sql`UPDATE crm_config SET data = jsonb_set(data, '{gadsKey}', to_jsonb(${crypto.randomBytes(15).toString('base64url')}::text)) WHERE id = 1`;
    await audit(me.email, 'gads_key_new', {});
    return send(res, 200, { ok: true });
  }
  // catch up WATI messages that arrived while lead capture was off: run them again, oldest first, without alerts;
  // a lead made from them keeps the date of the customer's first message. Call again while 'left' > 0.
  if (b.action === 'wati_replay') {
    const cfg = await loadConfig();
    if (!cfg.wati.capture) throw fail(400, 'Turn on lead capture first (Admin → WATI)');
    const days = Math.min(60, Math.max(1, Number(b.days) || 30)), t0 = Date.now();
    const rows = await sql`SELECT id, payload, received_at FROM crm_lead_events WHERE channel = 'wati' AND result LIKE 'not captured: lead capture is off%'
      AND received_at > now() - make_interval(days => ${days}) ORDER BY id LIMIT 400`;
    let n = 0, leads = 0;
    for (const r of rows) {
      if (Date.now() - t0 > 45000) break;
      const out = await handleWati(r.payload, { replayId: r.id }).catch(e => ({ result: 'error: ' + e.message }));
      if (out.lead_id && /^new lead/.test(out.result || '')) { leads++; await sql`UPDATE crm_leads SET created_at = LEAST(created_at, ${r.received_at}) WHERE id = ${out.lead_id}`; }
      n++;
    }
    const [left] = await sql`SELECT COUNT(*)::int AS n FROM crm_lead_events WHERE channel = 'wati' AND result LIKE 'not captured: lead capture is off%' AND received_at > now() - make_interval(days => ${days})`;
    await audit(me.email, 'wati_replay', { days, done: n, leads, left: left.n });
    return send(res, 200, { done: n, leads, left: left.n });
  }
  // WhatsApp chats waiting in To sort (Claude unsure) → BSC leads in the To validate list (greeting-only chats keep waiting)
  if (b.action === 'wa_pending_to_validate') {
    const cfg0 = await loadConfig(), cfg = { ...cfg0, wati: { ...cfg0.wati, notifyOwner: false } }, t0 = Date.now();
    const rows = await sql`SELECT * FROM crm_wa_contacts WHERE status = 'pending' AND lead_id IS NULL AND COALESCE(note, '') NOT LIKE 'only greetings%' AND COALESCE(conv, '') <> '' ORDER BY first_at LIMIT 200`;
    let n = 0;
    for (const c of rows) {
      if (Date.now() - t0 > 45000) break;
      await sql`UPDATE crm_wa_contacts SET status = 'bsc', how = 'to validate', decided_by = 'auto', decided_at = now() WHERE phone = ${c.phone}`;
      const r = await contactToLead(sql, cfg, { ...c, category: null }).catch(() => null);
      if (r?.id) { n++; await sql`UPDATE crm_leads SET created_at = LEAST(created_at, ${c.first_at}) WHERE id = ${r.id}`; }
    }
    const [left] = await sql`SELECT COUNT(*)::int AS n FROM crm_wa_contacts WHERE status = 'pending' AND lead_id IS NULL AND COALESCE(note, '') NOT LIKE 'only greetings%' AND COALESCE(conv, '') <> ''`;
    await audit(me.email, 'wa_pending_to_validate', { leads: n, left: left.n });
    return send(res, 200, { leads: n, left: left.n });
  }
  // WhatsApp leads from the catch-up that came before a date: left out of the app (kept in the database as 'skipped');
  // if such a customer writes again, the lead comes back to To validate
  if (b.action === 'wa_backlog_skip') {
    const before = /^\d{4}-\d{2}-\d{2}$/.test(b.before || '') ? b.before : null;
    if (!before) throw fail(400, 'Give the date (YYYY-MM-DD)');
    const rows = await sql`UPDATE crm_leads SET review = 'skipped', review_by = ${me.email}, review_at = now()
      WHERE review = 'pending' AND channel = 'whatsapp' AND created_at < (${before}::date - interval '330 minutes') RETURNING id`;
    if (rows.length) await sql`UPDATE crm_activities SET done = true WHERE NOT done AND lead_id = ANY(${rows.map(r => r.id)}::int[])`;   // off Follow-ups, no reminders
    await audit(me.email, 'wa_backlog_skip', { before, n: rows.length });
    return send(res, 200, { skipped: rows.length });
  }
  if (b.action === 'web_test') {   // made-up website / Google Ads lead through the same steps (works with capture off)
    const num = phoneDigits(b.phone);
    if (!/^[6-9]\d{9}$/.test(num)) return send(res, 400, { error: 'Enter a 10-digit mobile number' });
    const msg = clean(b.message, 500) || 'Need HR plate 12mm, 8 MT';
    if (b.kind === 'gads') return send(res, 200, await handleGads({ lead_id: 'test-' + Date.now(), campaign_id: 'TEST', form_id: 'TEST',
      user_column_data: [{ column_id: 'FULL_NAME', string_value: clean(b.name, 80) || 'Test contact' }, { column_id: 'PHONE_NUMBER', string_value: '+91' + num },
        { column_id: 'COMPANY_NAME', string_value: clean(b.company, 120) }, { column_id: 'CITY', string_value: 'Chennai' }, { column_name: 'What do you need?', column_id: 'QUESTION_1', string_value: msg }] }, { test: true }));
    return send(res, 200, await handleWeb({ id: 'test-' + Date.now(), f: { name: clean(b.name, 80) || 'Test contact', company: clean(b.company, 120), phone: num, message: msg },
      a: b.kind === 'paid' ? { gclid: 'TEST', utm_campaign: 'test campaign', landing: 'https://bharatsteels.in/' } : { landing: 'https://bharatsteels.in/', referrer: 'https://www.google.com/' },
      page: 'https://bharatsteels.in/contact.html', ms: 10000 }, { test: true }));
  }
  if (b.action === 'wati_simulate') {   // runs a made-up incoming message through the same steps (works even with capture off)
    const num = phoneDigits(b.phone);
    if (!/^[6-9]\d{9}$/.test(num)) return send(res, 400, { error: 'Enter a 10-digit mobile number' });
    const r = await handleWati({ eventType: 'message', id: 'test-' + Date.now(), waId: '91' + num, senderName: clean(b.name, 80) || 'Test contact',
      text: clean(b.text, 500) || 'Hi, need price for HR plate 10mm, 5 MT', type: 'text', owner: false, sourceUrl: b.ad ? 'https://fb.me/test-ad' : null }, { test: true });
    return send(res, 200, r);
  }

  if (b.action === 'audit') {
    const rows = await sql`SELECT who, action, detail, at FROM crm_audit ORDER BY id DESC LIMIT 300`;
    return send(res, 200, { rows });
  }
  return send(res, 400, { error: 'Unknown action' });
});
