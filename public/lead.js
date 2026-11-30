/* Bharat Steel CRM — website lead capture for plain HTML pages.
   Add once per page, before </body>:
     <script src="https://crm.bharatsteels.in/lead.js" defer></script>
   Then mark each enquiry form:   <form data-crm> ... </form>
     data-crm          send a copy to the CRM; the form keeps working as before (mail service, etc.)
     data-crm="only"   the CRM is the only destination: the page stays, and the form is replaced by a thank-you message
                       (text from data-crm-thanks="..." on the form)
   Or add data-auto to the script tag to capture every form that has a phone or email box.
   What it also does:
     - remembers how the visitor arrived (Google Ads click id / utm_* tags, first page, referrer) for 90 days,
       so the CRM can mark the lead "Google Ads – website", "Website – paid campaign" or "Website – organic";
     - adds a pre-filled message to wa.me WhatsApp links ("… (website)" or "… (website - google ads)"),
       so WhatsApp chats started from the site are tagged too. Turn off with data-wa="off" on the script tag. */
(function () {
  var me = document.currentScript || document.querySelector('script[src*="lead.js"]');
  var base = (me && me.src ? me.src.replace(/\/lead\.js.*$/, '') : 'https://crm.bharatsteels.in');
  var URL_ = (me && me.getAttribute('data-endpoint')) || base + '/hook/web';
  var KEY = 'bsc_crm_attr', DAY = 864e5, t0 = Date.now();

  function store(k, v) { try { v === undefined ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  function load(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }

  // ---- how the visitor arrived ----
  var q = new URLSearchParams(location.search), now = {}, paid = false;
  ['gclid', 'gbraid', 'wbraid', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'].forEach(function (k) { var v = q.get(k); if (v) now[k] = v.slice(0, 200); });
  paid = !!(now.gclid || now.gbraid || now.wbraid || /cpc|ppc|paid|display|cpm/i.test(now.utm_medium || ''));
  var attr = load(KEY);
  if (attr && Date.now() - (attr.at || 0) > 90 * DAY) attr = null;
  // a new ad click (or tagged link) replaces what we had; otherwise keep the first landing
  if (!attr || paid || (Object.keys(now).length && !attr.paid)) {
    attr = Object.assign({}, now, { landing: location.href.split('#')[0].slice(0, 300), referrer: (document.referrer || '').slice(0, 300), at: Date.now(), paid: paid });
    store(KEY, attr);
  }
  var cameFromAds = !!(attr && (attr.gclid || attr.gbraid || attr.wbraid || (/google/i.test(attr.utm_source || '') && /cpc|ppc|paid/i.test(attr.utm_medium || ''))));

  // ---- forms ----
  function rid() { return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function fields(form) {
    var o = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.disabled || /^(file|password|submit|button|reset|image)$/i.test(el.type)) return;
      if ((el.type === 'checkbox' || el.type === 'radio') && !el.checked) return;
      var v = String(el.value || '').trim(); if (!v) return;
      o[el.name] = o[el.name] ? o[el.name] + ', ' + v : v.slice(0, 2000);
    });
    return o;
  }
  function send(form) {
    var hp = form.querySelector('input[name="website_url"]');
    var body = JSON.stringify({ id: form.__crmId || (form.__crmId = rid()), f: fields(form), a: load(KEY) || {}, page: location.href.split('#')[0].slice(0, 300),
      ms: Date.now() - (form.__crmT || t0), hp: hp ? hp.value : '' });
    var blob = new Blob([body], { type: 'text/plain' });
    if (navigator.sendBeacon && navigator.sendBeacon(URL_, blob)) return;
    try { fetch(URL_, { method: 'POST', body: body, headers: { 'Content-Type': 'text/plain' }, mode: 'no-cors', keepalive: true }); } catch (e) { /* ignore */ }
  }
  function hook(form) {
    if (form.__crm) return; form.__crm = true;
    // spam trap: a box people never see; bots fill it in
    var trap = document.createElement('input');
    trap.type = 'text'; trap.name = 'website_url'; trap.tabIndex = -1; trap.autocomplete = 'off'; trap.setAttribute('aria-hidden', 'true');
    trap.style.cssText = 'position:absolute;left:-9999px;width:1px;height:1px;opacity:0';
    form.appendChild(trap);
    form.addEventListener('focusin', function () { if (!form.__crmT) form.__crmT = Date.now(); });
    form.addEventListener('submit', function (e) {
      if (typeof form.checkValidity === 'function' && !form.checkValidity()) return;   // browser shows what is missing
      send(form);
      if (trap.parentNode) trap.parentNode.removeChild(trap);   // keep it out of the form's own submission
      if (form.getAttribute('data-crm') === 'only') {
        e.preventDefault();
        var msg = document.createElement('div');
        msg.className = 'crm-thanks';
        msg.style.cssText = 'padding:18px;border-radius:8px;background:#eef6ee;color:#1d5e2a;font-weight:600';
        msg.textContent = form.getAttribute('data-crm-thanks') || 'Thank you! Our team will contact you shortly.';
        form.parentNode.replaceChild(msg, form);
      }
    }, true);
  }
  function scan() {
    var auto = me && me.hasAttribute('data-auto');
    Array.prototype.forEach.call(document.querySelectorAll('form'), function (f) {
      if (f.hasAttribute('data-crm') || (auto && f.querySelector('input[type=tel],input[type=email],input[name*=phone i],input[name*=mobile i],input[name*=mail i]'))) hook(f);
    });
  }

  // ---- WhatsApp links ----
  function tagWhatsApp() {
    if (me && me.getAttribute('data-wa') === 'off') return;
    var text = 'Hi Bharat Steel, I have an enquiry ' + (cameFromAds ? '(website - google ads)' : '(website)');
    Array.prototype.forEach.call(document.querySelectorAll('a[href*="wa.me/"],a[href*="api.whatsapp.com/send"]'), function (a) {
      try {
        var u = new URL(a.href);
        var cur = u.searchParams.get('text') || '';
        if (/\((website|google ads)/i.test(cur)) return;
        // keep a message already on the button and add the source tag after it
        u.searchParams.set('text', cur ? cur.trim() + ' ' + (cameFromAds ? '(website - google ads)' : '(website)') : text); a.href = u.toString();
      } catch (e) { /* ignore */ }
    });
  }

  function go() { scan(); tagWhatsApp(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  window.BSCcrm = { capture: hook, send: send };
})();
