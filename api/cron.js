// ?job=mail  -> read new mail from info@bharatsteels.in (see _mail.js)
// Daily clean-up of abandoned ledger-form drafts (and their uploaded files). Called by Vercel Cron.
//   GET /api/cron   header  Authorization: Bearer <CRON_SECRET>   (Vercel adds it automatically)
import { del } from '@vercel/blob';
import { route, send, getSql, query, readBody, loadConfig, clientIp } from './_lib.js';
import { handleWati, handleWeb, handleGads } from './_leads.js';
import { runMailSync } from './_mail.js';
import { runOutsideScan } from './_outside.js';
import { histTick } from './_history.js';
import { exportRegister } from './_register.js';
import { runReminders } from './_reminders.js';
import { quotePdfFor } from './_quotes.js';
import { quotePdf } from './_quote_pdf.js';
import { waitUntil } from '@vercel/functions';
import { arStatementPdf } from './_ar_pdf.js';
import { arStatementPng } from './_ar_img.js';

import { campUnsub, campTick, campSchema } from './_campaigns.js';
export default route(async (req, res) => {
  // campaign email unsubscribe: /u/<id>.<sig>
  if (query(req).get('doc') === 'unsub') {
    const sql0 = getSql(); await campSchema(sql0);
    const ok = await campUnsub(sql0, query(req).get('t')).catch(() => false);
    res.statusCode = ok ? 200 : 404; res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font-family:Arial;padding:40px;color:#1E1D1D;max-width:560px;margin:auto">
      <h2>${ok ? 'You are unsubscribed' : 'Link not valid'}</h2><p>${ok ? 'You will not receive these mails from Bharat Steel (Chennai) Pvt. Ltd. again.' : 'This unsubscribe link is not valid.'}</p></body>`);
  }
  // Customer's quotation link: /q/<token> (rewritten to /api/cron?doc=quote&t=…) shows the PDF; the token is unguessable
  if (query(req).get('doc') === 'quote') {
    const t = String(query(req).get('t') || '').replace(/\.pdf$/i, '');   // /q/<token>.pdf: the WhatsApp document header needs a .pdf name
    if (t === 'sample' || t === 'sample-pi') {   // sample-pi: a made-up Proforma Invoice (sample for bsc_proforma_pdf)   // made-up quotation: the sample document when creating the WATI template bsc_quotation_pdf
      const cfg = await loadConfig(), L = (d, q, r) => ({ description: d, hsn: '72163100', qty: q, uom: 'MT', rate: r, amount: q * r });
      const lines = [L('SAIL MS CHANNEL 200X75MM', 0.535, 63000), L('VIZAG MS ANGLE 50X50X6MM', 1.2, 64500)], sub = lines.reduce((a, l) => a + l.amount, 0);
      const pi = t === 'sample-pi', pdf = await quotePdf(cfg, { doc_type: pi ? 'proforma' : 'quote', ref: pi ? 'PI-SAMPLE' : 'QT-SAMPLE', company: 'ABC STEELS PVT LTD', state: 'Tamil Nadu', quote_date: new Date().toISOString().slice(0, 10),
        valid_until: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), lines, total_qty: 1.735, subtotal: sub, charges: [], gst_pct: 18, cgst: sub * 0.09, sgst: sub * 0.09, total: sub * 1.18, extra: {} }, { ownerName: 'Sales' });
      res.statusCode = 200; res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${pi ? 'PI' : 'QT'}-SAMPLE.pdf"`);
      return res.end(pdf);
    }
    const r = /^[A-Za-z0-9_-]{16,40}$/.test(t) ? await quotePdfFor(getSql(), await loadConfig(), { token: t }) : null;
    if (!r || r.q.status === 'superseded') {
      res.statusCode = 404; res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<!doctype html><meta name="viewport" content="width=device-width"><body style="font-family:Arial;padding:40px;color:#1E1D1D"><h2>Quotation not available</h2><p>This link has been replaced by a newer quotation or is no longer valid. Please contact Bharat Steel (Chennai) Pvt. Ltd. on 044 6791 7800.</p>');
    }
    // opened from inside the CRM (view / print / download — those links carry v, print or dl): not counted as the customer viewing it
    const qp = query(req), staff = qp.has('v') || qp.has('print') || qp.has('dl');
    if (!staff) await getSql()`UPDATE crm_quotes SET data_viewed = COALESCE(data_viewed, 0) + 1, viewed_at = now() WHERE id = ${r.q.id}`.catch(() => null);
    res.statusCode = 200; res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `${qp.has('dl') ? 'attachment' : 'inline'}; filename="${r.q.ref}.pdf"`);
    return res.end(r.pdf);
  }
  // Statement of overdue bills sent with a payment reminder: /s/<token>.pdf (rewritten to /api/cron?doc=ars&t=…)
  if (query(req).get('doc') === 'ars') {
    const t0 = String(query(req).get('t') || ''), png = /\.png$/i.test(t0), t = t0.replace(/\.(pdf|png)$/i, '');
    // /s/sample.pdf: a made-up statement, used as the sample document when creating the WATI template
    // /s/sample-due.png: the same, worded for bills not yet overdue (sample for the bsc_payment_due_image template)
    const sample = t === 'sample-due' ? { data: { ref: 'ST-SAMPLE', code: 'C00000', company: 'ABC STEELS PVT LTD', amount: 80000, mode: 'due', notDue: 0, at: new Date().toISOString(),
      bills: [{ bill_no: '501012637', bill_date: '2026-11-04', due_date: new Date().toISOString().slice(0, 10), days: 0, amount: 50000, inv_total: 250000, paid: 200000 }, { bill_no: '501012714', bill_date: '2026-11-20', due_date: new Date(Date.now() + 16 * 864e5).toISOString().slice(0, 10), days: -16, amount: 30000, inv_total: 30000, paid: 0 }] } }
      : t === 'sample' ? { data: { ref: 'ST-SAMPLE', code: 'C00000', company: 'ABC STEELS PVT LTD', amount: 80000, notDue: 0, at: new Date().toISOString(),
      bills: [{ bill_no: '501012637', bill_date: '2026-09-01', due_date: '2026-10-01', days: 61, amount: 50000, inv_total: 250000, paid: 200000 }, { bill_no: '501012714', bill_date: '2026-10-05', due_date: '2026-11-04', days: 27, amount: 30000, inv_total: 30000, paid: 0 }] } } : null;
    const [st] = sample ? [sample] : /^[A-Za-z0-9_-]{16,40}$/.test(t) ? await getSql()`SELECT data FROM crm_ar_statements WHERE token = ${t}` : [];
    if (!st) { res.statusCode = 404; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); return res.end('Statement not found'); }
    if (!sample) await getSql()`UPDATE crm_ar_statements SET views = views + 1 WHERE token = ${t}`.catch(() => null);
    // statements sent before 29 Dec 2026 carry only the last digits of the invoice: fill in the full no. and amounts from SAP
    if (!sample && (st.data.bills || []).some(b => !b.inv_total)) try {
      const bl = st.data.bills, dates = [...new Set(bl.map(b => b.bill_date))];
      const inv = await getSql()`SELECT data->>'InvoiceNo' AS no, data->>'DocNum' AS num, data->>'DocDate' AS d, (data->>'DocTotal')::float AS total FROM crm_sap
        WHERE section = 'invoices' AND card_code = ${st.data.code} AND data->>'DocDate' = ANY(${dates}::text[]) AND COALESCE(data->>'CANCELED', 'N') = 'N'`;
      for (const b of bl) { if (b.inv_total) continue; const bn = String(b.bill_no || '');
        const h = inv.filter(i => i.d === b.bill_date && (String(i.num).endsWith(bn) || String(i.no).endsWith(bn)));
        if (h.length === 1) Object.assign(b, { bill_no: h[0].no || h[0].num, inv_total: h[0].total, paid: Math.max(0, Math.round((h[0].total - b.amount) * 100) / 100) }); }
    } catch { /* show it as it was */ }
    if (png) {   // picture of the statement: the WhatsApp image header
      const img = arStatementPng(await loadConfig(), st.data);
      res.statusCode = 200; res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'private, max-age=3600');
      return res.end(img);
    }
    const pdf = await arStatementPdf(await loadConfig(), st.data);
    res.statusCode = 200; res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Disposition', `inline; filename="Statement of ${st.data.mode === 'due' ? 'outstanding' : 'overdue'} bills - ${String(st.data.company || '').replace(/[^\w .-]+/g, '').slice(0, 60)}.pdf"`);
    return res.end(pdf);
  }
  // Inbound lead webhooks: /hook/wati?t=<token>  (rewritten to /api/cron?hook=wati). Token is in Admin → WATI.
  const hook = query(req).get('hook');
  if (hook === 'web') {
    // website forms (bharatsteels.in plain HTML + /lead.js). Public, so: allowed origins only, spam trap, time check, rate limit.
    const cfg = await loadConfig();
    const origin = String(req.headers.origin || '').replace(/\/+$/, '');
    const ok = origin && cfg.web.origins.some(o => o.replace(/\/+$/, '').toLowerCase() === origin.toLowerCase());
    if (ok) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); }
    if (req.method === 'OPTIONS') { res.statusCode = ok ? 204 : 403; return res.end(); }
    if (req.method !== 'POST') return send(res, 200, { ok: true, hook, note: 'Website lead address is correct. The /lead.js script posts forms here.' });
    if (!ok) return send(res, 403, { error: 'This website is not allowed to send leads (Admin → Website & Google Ads → allowed websites)' });
    let body; try { body = await readBody(req); } catch { return send(res, 400, { error: 'bad form data' }); }
    const r = await handleWeb(body, { ip: clientIp(req) });
    return send(res, 200, { ok: true, received: !/^ignored/.test(r.result || '') });
  }
  if (hook === 'gads') {
    // Google Ads lead form webhook: the key is sent inside the body (google_key), set in Google Ads next to the URL
    const cfg = await loadConfig();
    if (req.method !== 'POST') return send(res, 200, { ok: true, hook, note: 'Google Ads webhook address is correct.' });
    let body; try { body = await readBody(req); } catch { return send(res, 400, { error: 'bad data' }); }
    if (!cfg.gadsKey || body.google_key !== cfg.gadsKey) {
      // keep a note so Admin → Website & Google Ads shows that Google did send something, and why it was refused
      const why = !cfg.gadsKey ? 'refused: no Google Ads key made in the CRM yet' : !body.google_key ? 'refused: Google Ads sent no key — paste the key in the lead form webhook settings'
        : 'refused: wrong key — the key in Google Ads does not match Admin → Website & Google Ads';
      await getSql()`INSERT INTO crm_lead_events (channel, ext_id, text, result, ip, payload) VALUES ('gads-refused', ${'r' + Date.now() + Math.random()},
        ${body.is_test ? 'Google Ads test data' : 'Google Ads lead'}, ${why}, ${clientIp(req)}, ${JSON.stringify({ form_id: body.form_id, campaign_id: body.campaign_id, is_test: body.is_test })}::jsonb)`.catch(() => null);
      return send(res, 401, { error: 'bad key' });
    }
    const r = await handleGads(body);
    return send(res, 200, { ok: true, result: r.result });
  }
  if (hook) {
    const cfg = await loadConfig();
    if (!cfg.hookToken || query(req).get('t') !== cfg.hookToken) return send(res, 401, { error: 'bad token' });
    if (req.method !== 'POST') return send(res, 200, { ok: true, hook, note: 'Webhook address is correct. WATI sends POST requests here.' });
    if (hook === 'wati') {
      const body = await readBody(req);
      // answer WATI at once (it retries slow replies); sorting may ask Claude, so it finishes in the background
      waitUntil(handleWati(body).catch(e => console.error('wati hook', e)));
      return send(res, 200, { ok: true, received: true });
    }
    return send(res, 404, { error: 'unknown hook' });
  }
  const want = process.env.CRON_SECRET || '';
  if (!want || req.headers.authorization !== `Bearer ${want}`) return send(res, 401, { error: 'bad cron secret' });
  // Mailbox reader: called every 15 minutes by an external cron job (cron-job.org / Task Scheduler).
  // Answers at once and keeps reading in the background (up to ~4 min), so short cron timeouts are fine.
  // Add &wait=1 to wait for the result instead.
  if (query(req).get('job') === 'reminders') return send(res, 200, await runReminders());
  if (query(req).get('job') === 'mail') {
    // one-off (Dec 2026): call-back follow-ups the CRM added by itself for online leads come off the Follow-ups screen (kept as done, tagged, reversible)
    try { await getSql()`UPDATE crm_activities SET done = true, remind_result = 'Auto call-back removed 15 Dec 2026 (validation first)', updated_at = now()
      WHERE NOT done AND follow_up_at IS NOT NULL AND created_by IN ('WEB', 'GADS', 'WHATSAPP') AND created_at < '2026-12-15T13:30:00Z'
        AND (subject LIKE 'Call back new %' OR subject LIKE '% filled again — call back' OR subject LIKE '% from existing customer — call back')`; } catch (e) { console.error('auto fu cleanup', e); }
    // the same 15-minute call also sends follow-up reminders (quick) before reading mail
    let rem = null; try { rem = await runReminders(); } catch (e) { rem = { error: e.message }; }
    // then staff Sent Items for quotations sent straight from Outlook (Admin → Outside quotes)
    // campaign emails waiting to go out (about 28 a minute): sent alongside, in the background
    waitUntil((async () => { const sq = getSql(); await campSchema(sq); return campTick(sq, 230000); })().catch(e => console.error('campaign tick', e)));
    // Enquiry Register on OneDrive: rewritten when enquiries / quotations changed since the last write (incl. mail-made enquiries)
    waitUntil(new Promise(r => setTimeout(r, 120000)).then(() => exportRegister({ minGapMs: 30000 })).catch(e => console.error('register', e)));
    // Admin → Mail history: a one-time scan of a past period, a slice each run until it is done (nothing to do once finished)
    waitUntil(histTick({ budgetMs: 170000 }).catch(e => console.error('mail history', e)));
    const run = runMailSync({ budgetMs: 200000, who: 'schedule' }).then(async r => { try { r.outside = await runOutsideScan({ budgetMs: 60000 }); } catch (e) { r.outside = { error: e.message }; } return r; });
    if (query(req).get('wait')) return send(res, 200, { ...(await run), reminders: rem });
    waitUntil(run.catch(() => {}));
    return send(res, 202, { ok: true, started: true, reminders: rem, note: 'Reading mail in the background; see the Mail tab for the result' });
  }
  const sql = getSql();
  const stale = await sql`SELECT id FROM crm_kyc WHERE status = 'draft' AND created_at < now() - interval '3 days'`;
  for (const { id } of stale) {
    const files = await sql`SELECT url, pathname FROM crm_files WHERE kind = 'kyc' AND ref = ${String(id)}`;
    for (const f of files) if (f.pathname) { try { await del(f.url); } catch { /* ignore */ } }
    await sql`DELETE FROM crm_files WHERE kind = 'kyc' AND ref = ${String(id)}`;
    await sql`DELETE FROM crm_kyc WHERE id = ${id}`;
  }
  return send(res, 200, { ok: true, draftsRemoved: stale.length });
});
