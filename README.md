# Customer CRM — Bharat Steel (Chennai) Pvt. Ltd.

**https://crm.bharatsteels.in** · Static page + Vercel serverless routes + Neon Postgres (same setup as SAIL Branding). Customer data comes from **SAP Business One through a scheduled task on the SAP server every 15 minutes** — the same model as refresh_stock.ps1 for MIS/QMS.

## What's in it

| Screen | What it does |
|---|---|
| **Dashboard** | Sales this month / FY (from SAP), receivable ageing, customers over credit limit, top customers, *win-back* list (regular buyers gone quiet), dormant count, follow-ups due, ledger forms to review, feedback score, open leads, sales by industry segment |
| **Customers** | Every SAP customer (refreshed every 15 min) with search, salesperson / segment / dormant / over-limit / "My customers" filters, Excel export |
| **Customer page** | From SAP (≤15 min old): balance vs credit limit, open orders, monthly purchases, ageing, invoices (24 months), payments, open invoices, addresses, contacts. Plus CRM: activity timeline, follow-ups, feedback, ledger form, segment / buyer type / tags / owner, other ledgers with the same PAN. One-click WhatsApp, feedback link per invoice, ledger form invite |
| **Ledger forms (KYC)** | Same questions as the Google Form "SAP Ledger Creation Data Sheet". Public form at **/kyc** (with GST certificate + cancelled cheque upload, GSTIN check-digit validation, pincode → district/state and IFSC → bank lookup). Personal pre-filled links per customer/lead. Review flow *New → Under review → Approved → Created in SAP*, duplicate checks against SAP (same GSTIN / same PAN), state-vs-GSTIN and PAN-type warnings, SAP-ready Excel sheet, import of old Google Form responses. Auto-links to the SAP customer when the GSTIN appears in SAP |
| **Feedback** | Same 9 questions as the Microsoft Form. Public form at **/feedback** (`/feedback?inv=…` pre-fills the invoice). Each response is matched to the SAP invoice → customer + salesperson. Analytics: average score, CSAT %, score by question (distribution), monthly trend, by salesperson, by segment, comments. Low scores open a follow-up automatically. Tracks the Rs.50/ton discount (due / given / not applicable). Import of old Microsoft Forms responses |
| **Follow-ups** | Overdue / today / next 7 days, mine vs everyone; mark done and set the next one |
| **Leads** | WhatsApp leads captured automatically (section 11); pipeline board (New → Contacted → Quoted → Negotiation → Won / Lost) with MT/month potential, lost reasons, activity, and "send ledger form" when won |
| **Receivables** | Open invoices from the same `receivables.csv` the MIS portal uses: ageing, overdue / over-60 totals, by executive, per-customer bills, WhatsApp payment reminder, log a payment call, Excel export |
| **Mail** | info@bharatsteels.in read by Claude every 15 min: customer mails only, one data sheet per company (contact, phones, GSTIN, address, requirement), checked against SAP (In SAP / Check match / New), one-click lead or ledger form, Excel export, full log of every mail (section 7) |
| **Enquiries** | Purchase enquiries with product lines, source, stages (received → quote shared / rejected → order received → BP created, auto from SAP), owner and transfer (WhatsApp to the new owner), SAP check, follow-up date + time with WhatsApp reminder, Excel export (section 10) |
| **Admin** | Users & roles (Admin / Sales / Viewer), link users to their SAP sales employee, settings (discount, low-score level, dormant days, lead sources, products), activity log |

SAP is **read-only** from the CRM — nothing is written to SAP.

## How SAP data reaches the CRM

```
SAP server: Task Scheduler every 15 min → C:\scripts\refresh_crm.ps1 → reads BSC_FINAL_2707 (SELECT only)
            → HTTPS POST with a secret key → crm.bharatsteels.in/api/sap-push → Neon
```

Same pattern as `refresh_stock.ps1` (same `config.ini`, same SQL connection code, lock file and log). The one difference: it posts the data straight to the CRM and does not commit CSVs to GitHub. `bsc-stock-data` is a public repository, and this data is customer balances, GSTINs, phone numbers and invoices. Nothing on the SAP server is opened to the internet.

Each run sends every customer (balances, credit limits, roll-ups) and the open sales orders. The first run of the day also sends 24 months of invoices and payments, 13 months of net sales per customer, and all addresses and contacts. Later runs send only what changed in the last 3 days. Cancelled invoices and payments are removed.

### 1. Scheduled task on the SAP server

Follow `sap-sync/INSTALL.md`: copy `refresh_crm.ps1` to `C:\scripts`, add `crm_url` and `crm_push_secret` to `config.ini`, run it once by hand with `-Full`, then create the 15-minute task with the `schtasks` line given there. If a query fails because of a column name in your SAP version, the log names it — send that line over.

### 2. Deploy the CRM (Vercel + Neon)

1. **GitHub** – repo `BSC23609/bsc-crm` (the `sap-sync` folder can stay in it; Vercel ignores it).
2. **Neon** – new project `bsc-crm`, region Singapore, copy the **pooled** connection string.
3. **Vercel** – Add New → Project → import `BSC23609/bsc-crm`, Framework **Other**, no build command. Environment variables:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | Neon connection string |
   | `SESSION_SECRET` | long random text (32+ characters) |
   | `ADMIN_EMAIL` / `ADMIN_PASSWORD` | first admin (only used while there are no users; remove the password after first sign-in) |
   | `SAP_PUSH_SECRET` | random text, 16+ characters — the same value as `crm_push_secret` in config.ini |
   | `CRON_SECRET` | random text (daily clean-up of abandoned form drafts, and the 15-minute mail check — step 7) |
   | `GROUP_SSO_SECRET` | from the group portal: Admin → Apps → Customer CRM → Show the secret |

   Tables are created automatically on first load.
4. **File storage** – Vercel → Storage → Create → **Blob** (Private) → connect to the project → redeploy. Needed for the GST certificate / cheque uploads (without it the form still works and says documents will be collected separately).
5. **Domain** – Vercel → Settings → Domains → `crm.bharatsteels.in`; DNS: CNAME `crm` → `cname.vercel-dns.com`.

### 3. Group portal tile

PR **BSC23609/bsg-hub#1** adds "Customer CRM" (single sign-on, email identity) to app.thebharatsteelgroup.com. Merge it, then copy the app secret into `GROUP_SSO_SECRET` above. People opening the CRM from the portal get a Sales account automatically; admins change roles under Admin → Users.

### 4. Move existing data in

- **Ledger forms**: Google Form → Responses → download .csv → CRM → Ledger forms → *Import Google Form responses*. Drive links to the uploaded documents are kept.
- **Feedback**: Microsoft Forms → Responses → *Open results in Excel* → CRM → Feedback → *Import Microsoft Forms*.
- Change the feedback e-mail link `bit.ly/bsc-customer-feedback-form` to point at `https://crm.bharatsteels.in/feedback` (and regenerate the QR from the Feedback page). Replace the Google Form link with `https://crm.bharatsteels.in/kyc`.

### 5. Email and WhatsApp for the ledger-form link

"Send ledger form" (Ledger forms page, customer page or lead) sends the **standard** form link
`https://crm.bharatsteels.in/kyc` and its QR code: an **email from info@bharatsteels.in** (button + QR) and a **WhatsApp
message via WATI**. Every customer gets the same link and QR. When the customer submits the form with the same mobile,
email or GSTIN, the submission is matched to the request (SAP code, lead and send history carried over).
"Send link again" re-sends it; every send is logged on the request.

Add to Vercel → bsc-crm → Environment Variables, then redeploy:

| Name | Value |
|---|---|
| `SMTP_HOST` | `smtp.office365.com` |
| `SMTP_PORT` | `587` |
| `SMTP_USER` | `info@bharatsteels.in` |
| `SMTP_PASS` | the mailbox password (or app password) |
| `SMTP_FROM` | `info@bharatsteels.in` |
| `SMTP_FROM_NAME` | `Bharat Steel (Chennai) Pvt. Ltd.` (optional) |
| `WATI_BASE_URL` | same as in the other group apps |
| `WATI_TOKEN` | same as in the other group apps |
| `WATI_KYC_TEMPLATE` | `bsc_ledger_form_8` (optional, this is the default) |

Microsoft 365: *Authenticated SMTP* must be enabled for the info@ mailbox (M365 admin centre → Users → info@ → Mail → Manage email apps → tick **Authenticated SMTP**).

WATI: template **bsc_ledger_form_8** (category **Utility**):

- **Header:** Image → **Upload Media** → `public/img/ledger-form-qr.png` (the standard QR for https://crm.bharatsteels.in/kyc)
- **Body:** uses `{{name}}` and `{{company}}`
- **Button:** Visit website, **Static**, `https://crm.bharatsteels.in/kyc`

The CRM sends `name` (contact person) and `company`.

### 6. Staff sign-in

- Staff sign in with their **email, employee code (e.g. BSC/017) or mobile**. Admin → Users → **Import staff** takes rows pasted
  from Excel (Emp No · Name · Designation · Dept · Mobile [· Email · Role]); Dept "Management" becomes Admin, others Sales.
- New and reset accounts get the common starting password (`Bsg@1234`, change with `COMMON_PASSWORD`) and must choose their own at first sign-in.
- **Forgot password?** on the sign-in page sends a 6-digit code to the account's mobile by WhatsApp (WATI template
  `otp_password2`, `{{1}}` = code; change with `WATI_OTP_TEMPLATE`). Valid 10 minutes, 5 tries, one code per minute.


- Feedback Q3 in the current Microsoft Form shows "Fair" twice; the CRM uses Excellent / Very good / Good / Fair / Poor.
- Scores: first option = 5 … last = 1. CSAT = share of answers in the top two options.
- Invoice matching uses the digits at the end of what the customer types (e.g. `BSC/25-26/24005` → DocNum 24005) and prefers the series whose printed number matches. Feedback for an invoice made in the last 15 minutes is matched on the next SAP run.
- The header shows the time of the last SAP update; a failed run or no update for 45 minutes shows a warning with the reason.
- Sales figures are taxable value (DocTotal − VAT/GST); quantities are the invoice line quantity (MT for steel items).

### 7. Mail reader (info@bharatsteels.in → Claude → customer data sheets)

Every 15 minutes the CRM reads new mail in info@bharatsteels.in (all folders). Internal mail, newsletters, auto-replies and no-reply senders are filtered out without AI. Every other mail goes to **Claude** (Anthropic API). Claude reads the body, the signature and any PDF or image attachments (GST certificate, PO, enquiry list, visiting card). It decides whether the sender is a customer and extracts the company, contact, phones, emails, GSTIN, address and the products and quantities asked for. Each company gets one **data sheet** (Mail tab), checked against the SAP customers by GSTIN, then email, phone, email domain and company name. The result is **In SAP**, **Check match** or **New customer**. New customers can be turned into a lead or sent the ledger form in one click. Existing customers' mails also appear on their customer page (Mails tab). The first run goes back `MAIL_BACKFILL_DAYS` (90) days; after that it only reads new mail. IndiaMART / TradeIndia / JustDial buy-leads are read too, taking the buyer's details rather than the portal's.

1. **Microsoft 365 app**: reuse the existing **Enquiry Capture** app registration (Azure portal → Entra ID → App registrations). It needs the application permission **Mail.Read** with admin consent. Note its **Directory (tenant) ID** and **Application (client) ID**, and create a new **client secret** under Certificates & secrets if you no longer have the old one.
2. **Claude**: console.anthropic.com → API keys → create a key `bsc-crm-mail` (or reuse the key the Enquiry Capture pipeline used).
3. **Vercel** → Settings → Environment Variables, then **Redeploy**:

   | Name | Value |
   |---|---|
   | `MS_TENANT_ID` | Directory (tenant) ID |
   | `MS_CLIENT_ID` | Application (client) ID |
   | `MS_CLIENT_SECRET` | client secret **value** |
   | `ANTHROPIC_API_KEY` | `sk-ant-…` |
   | `MAIL_MAILBOX` | optional, default `info@bharatsteels.in` |
   | `MAIL_BACKFILL_DAYS` | optional, default `90` |
   | `MAIL_AI_MODEL` | optional, default `claude-haiku-5-5` |
   | `MAIL_IGNORE_DOMAINS` | optional, extra domains never to read, comma separated |

4. **Cron job, every 15 minutes** (cron-job.org or any scheduler):
   - URL: `https://crm.bharatsteels.in/api/cron?job=mail`, method **GET**
   - Header: `Authorization` = `Bearer <CRON_SECRET>`, with the same value as `CRON_SECRET` in Vercel
   - Schedule: every 15 minutes. The CRM answers at once (`202 started`) and keeps reading in the background for up to 4 minutes, so a 30-second timeout is fine.
   - To run it at once: **Check mail now** on the Mail tab (admins). Add `&wait=1` to the URL to wait for the result when testing.
5. **Retire the old pipeline**: in the old Enquiry Capture repo, Actions → its workflow → ⋯ → **Disable workflow**, so mails are not processed twice.

The first run of 90 days of mail takes a few runs (about 100–150 mails a run); the Mail tab shows "more to go" until it catches up. Cost: roughly ₹0.3–1 per mail read by Claude (more when PDFs are read); filtered mail costs nothing. "All mails" on the Mail tab shows every mail and what was done with it, including token usage.

### 8. Payment reminders (Receivables tab)

**Send** on a customer row, or **Send reminder** (choose several companies), sends each company:
Only **overdue** bills (unpaid and past the due date) are included; companies with nothing overdue are not sent anything.
- **Email** from info@bharatsteels.in (same SMTP settings as step 5): company name, overdue amount and a table of the overdue bills.
- **WhatsApp** through WATI using a template. Create it in WATI → Templates → New, category **Utility**, name `bsc_payment_reminder` (or set `WATI_AR_TEMPLATE` to your name), language English, with this body:

  > Dear {{company}}, this is a gentle reminder from Bharat Steel (Chennai) Pvt. Ltd. An amount of {{amount}} is overdue in your account with us against {{bills}} bill(s) past the due date. Kindly arrange the payment at the earliest. Please ignore this message if already paid. For queries call 044 6791 7800.

  Sample values for approval: company `ABC Steels Pvt Ltd`, amount `₹80,000`, bills `2`.

Amounts and contacts are read fresh from the receivables file when sending, never from the screen. The mobile and email are the ones in SAP. Every reminder is logged: "Sent <date>" on the row, an activity on the customer page, and the admin activity log. Optional: `AR_REMINDER_CC` (copy every reminder email to e.g. accounts@bharatsteels.in) and `AR_REMINDER_REPLY_TO`.

### 9. Feedback requests (Feedback tab → Customer list)

**Customer list** shows every customer invoiced in the selected period, with invoices, quantity (sortable, like every column), value, last invoice, last feedback and when the form was last sent. **Send** on a row, or **Send feedback** (choose several), sends the feedback form link with that customer's latest invoice number already filled in:
- **Email** from info@bharatsteels.in with a button and the QR code.
- **WhatsApp** through WATI using a template. Create it in WATI, category **Utility**, name `bsc_feedback_request` (or set `WATI_FEEDBACK_TEMPLATE`), with this body:

  > Dear {{company}}, thank you for buying from Bharat Steel (Chennai) Pvt. Ltd. We would value your feedback on invoice {{invoice}}. It takes 2 minutes: {{link}} Thank you.

  Sample values: company `ABC Steels Pvt Ltd`, invoice `BSC/5101`, link `https://crm.bharatsteels.in/feedback?inv=BSC%2F5101`.

Every send is logged on the row ("Feedback sent") and as an activity on the customer page.

### 10. Enquiries, SAP check and follow-up reminders

- **Enquiries** tab: purchase enquiries (separate from **Leads**, which is the marketing database of prospects). Each enquiry has a number (ENQ-26-0001), product lines, source, an **Enquiry owner** and **Transfer to**. The owner gets a WhatsApp message when an enquiry is given to them or transferred to them, and open follow-ups move with it.
- **Stages** (marked by the sales user in the enquiry form):
  1. **Enquiry received**: the starting stage.
  2. **Quote shared** (quote value required) or **Rejected** (reason required: MOQ not met, Product not available, Price not matching… with a details box; "Other" needs the details). Edit the reasons in Admin → settings `rejectReasons`.
  3. **Order received** (optional customer PO ref).
  4. **BP created**: set automatically, never picked by hand. When an order is marked received, the CRM checks SAP; if the customer's BP already exists (made earlier for a quote) it moves straight to BP created. Otherwise every SAP push (15 min) and every cron run re-checks, and the enquiry moves to BP created with the SAP code the moment the BP appears. A "possible" match can be confirmed in the form with **Yes, link CODE** or by typing the code.
  - Every stage change is logged with who and when (stage history in the form; SAP sync shows as "SAP sync"). Excel export carries the stage, rejection reason, PO ref, order date, BP date and SAP code.
- **SAP check**: every lead and enquiry is checked against the SAP customers by GSTIN, email, phone, company name and address (city / pincode). It shows **Existing SAP customer**, **Possibly an SAP customer** or **New customer**, and flags any open enquiry from the same company.
- **Follow-ups** have a date **and time**. The person assigned gets a WhatsApp reminder at that time, or at 9:30 am if no time is given. This runs from the same 15-minute cron job (`/api/cron?job=mail`), so there is nothing extra to set up. Reminders are only sent for follow-ups that fell due in the last 6 hours.
- Staff need their **mobile number** in Admin → Users to get these messages.

Two WhatsApp templates are needed (WATI → Templates, category **Utility**, language English, no header, no buttons):

`bsc_enquiry_assigned` (or set `WATI_ENQ_TEMPLATE`):
> Hello {{name}}, enquiry {{ref}} from {{company}} has been assigned to you in the CRM. Requirement: {{details}}. Assigned by {{by}}. Please follow up with the customer.

Samples: name `Varsha`, ref `ENQ-26-0001`, company `ABC Steels Pvt Ltd`, details `HR Coil E250 2mm 25 MT`, by `Paramaguru S`.

`bsc_followup_reminder` (or set `WATI_FOLLOWUP_TEMPLATE`):
> Hello {{name}}, reminder: follow up with {{customer}} at {{time}}. Task: {{task}}. Please update the CRM once done.

Samples: name `Varsha`, customer `ABC Steels Pvt Ltd`, time `30-11-2026 11:30 AM`, task `ENQ-26-0001 – Send quotation`.

### 11. WhatsApp lead capture (WATI)

One WATI number serves Bharat Steel, Metfraa and Crayon, so each new chat is **sorted** first and only Bharat Steel chats become **leads**, routed by BSC category (HR Plate & Structurals, Trading, TMT). Set up in **Admin → WATI (WhatsApp)**:

1. Copy the **webhook address** shown there (`https://crm.bharatsteels.in/hook/wati?t=…`). In WATI → **Webhooks** → Add webhook, paste it, event **Message Received**, Enabled, save.
2. **Sorting** card: salespeople per BSC category were preset (HR Plate & Structurals and "category not clear" → Varsha, Aarthi, Swathika; TMT → Venkatesh, Swetha; Trading → Dhanraj, Archana — matched by first name in Admin → Users; a warning shows anyone not found). Change the ticks any time (more than one = they take turns) and for "category not clear". Adjust the keywords if needed.
3. Tick **Capture leads**, save.
4. Optional owner alert — WATI template `bsc_lead_assigned` (Utility):
   `Hello {{name}}, a new WhatsApp lead has been assigned to you in the CRM: {{lead}} ({{phone}}). Their message: {{message}}. Please call them back today.`

How a chat is sorted (first rule that decides wins):
1. **WATI operator** the chat is assigned to — once operators appear in Admin → WATI, map each to a company / BSC category.
2. **Ad** it came from — Click-to-WhatsApp ads appear in Admin → WATI after their first chat; tag each with its company.
3. **Keywords** in the messages so far (longer phrases first, so "welding rod" is Crayon, not TMT "rod"). Words for two companies → step 4.
4. **Claude** reads the messages (needs `ANTHROPIC_API_KEY`, already set for the Mail tab); used only when it is confident.
5. Otherwise the chat waits under **Leads → To sort** (e.g. just "Hi"); each new message re-tries the sorting, or a salesperson picks BSC category / Metfraa / Crayon / Not a lead. Wrongly sorted non-lead chats can be put back with **Re-sort**.

Other rules: retried WATI deliveries are counted once; numbers already in Leads get the message in that lead's timeline (one note per 2 hours, full chat stays in WATI); SAP customers are skipped (message goes to the customer's timeline); staff mobiles are skipped; first messages with the ignore words are marked "not a lead". Metfraa / Crayon chats stay out of the CRM. Every received message and the decision is listed at the bottom of Admin → WATI. Template names for all CRM WhatsApp messages can be changed on the same page.

### 12. Website and Google Ads leads

All set up in **Admin → Website & Google Ads**. Every lead is checked against SAP, put in a BSC category by its keywords and assigned to that category's salespeople (same rules as WhatsApp, section 11). Already a lead → call-back follow-up for its owner. Existing SAP customer → call-back follow-up for the customer's salesperson.

**Website forms (plain HTML)**
1. Add once to every page, before `</body>`: `<script src="https://crm.bharatsteels.in/lead.js" defer></script>`
2. Add `data-crm` to each enquiry `<form>` (the form keeps sending as it does now; the CRM gets a copy), or `data-crm="only" data-crm-thanks="…"` to use the CRM only.
3. Boxes are recognised by name (name, company, phone/mobile, email, city, product/requirement, message); anything else goes to the notes.
- Source: **Google Ads – website** (Google Ads click id in the landing URL, remembered 90 days), **Website – paid campaign** (utm_medium cpc/paid…), else **Website – organic**. Campaign and landing page are kept on the lead.
- Spam protection: only the allowed websites, hidden spam trap, too-fast submissions dropped, 20 per hour per network.
- The script also adds a pre-filled message to the site's wa.me links: "… (website)" or "… (website - google ads)".

**Google Ads lead forms** — Lead form asset → Lead delivery → Webhook: URL `https://crm.bharatsteels.in/hook/gads` and the key shown in Admin. "Send test data" appears in the log (not added as a lead). Use it only on Bharat Steel campaigns.

**WhatsApp from Google Ads** — set the WhatsApp message asset's pre-filled text to `Hi Bharat Steel, I have an enquiry (google ads)`. First messages containing a listed phrase get that source (Google Ads – WhatsApp, Website – WhatsApp, Google Ads – website WhatsApp) and count as Bharat Steel at once.

**Calls from Google Ads** — not connected yet: needs the phone system (IVR / cloud telephony) the ad's number rings on.

### 13. Quotations

**Quotation** tab (menu: Dashboard → Leads → Follow-ups → Enquiries → **Quotation** → Customers …). Three ways to start one:
1. **From an enquiry** — the Quotation page's *From enquiry* button, or **📄 Create quotation** inside an enquiry. Customer details and every requirement line are copied; each line is matched to the SAP item master and given its last selling price.
2. **Read PDF / photo** — upload the customer's RFQ, BOM, PO, handwritten note or WhatsApp screenshot (PDF / JPG / PNG, up to ~3 MB). Claude reads it (`ANTHROPIC_API_KEY`, model `QUOTE_AI_MODEL`, default claude-sonnet-5-5), finds the customer (checked against SAP) and every item line, matches the lines to SAP items, and fills a draft. Saving it also opens an enquiry so the pipeline sees it.
3. **+ New quotation** — blank.

In the editor each line searches the **SAP item master** as you type (code, name, group, unit, HSN, free stock, last price / 90-day average / list price). Lines not linked to a SAP item are flagged, with "Did you mean" suggestions. Totals: CGST + SGST for Tamil Nadu customers (GSTIN starting 33, or state Tamil Nadu), IGST otherwise; freight is taxable; rounded to the rupee with the amount in words.

PDF in the same layout as the SAP Business One quotation print (framed page, billing / shipping / document boxes, S.No · Description · Nos · HSN · Quantity · UOM · Rate · Amount, cutting / loading / transport charges + CGST/SGST or IGST + Net Amount, Commercial Terms & Conditions, Prepared by / Checked / Authorised signatory; page 2 = Terms of Sales — all text editable in the `quote` settings) (`/q/<token>` link, numbered QT-YY-NNNN; revisions QT-YY-NNNN-R1 …). **Save & send** emails the PDF and/or WhatsApps the link; the quotation becomes **Sent**, the enquiry moves to **Quote shared** with the quote value, and a note goes in its timeline. The list shows when the customer opened the link (👁). **Accepted** → enquiry **Order received** (then BP created from SAP as usual); **Rejected** needs a reason → enquiry **Rejected**; sent quotations past their validity become **Expired** automatically. **Revise** makes a new version and retires the old link.

Set up once:
- **SAP item master:** copy the updated `sap-sync/refresh_crm.ps1` over the one on the SAP server. Items are sent on the daily full run (or run it with the full switch once). Until then item search is empty and lines are typed by hand — the Quotation page says so.
- **Admin → Quotation:** company GSTIN, PAN, bank details, validity days, GST %, default delivery / payment, terms & conditions.
- **WATI template** `bsc_quotation` (Utility; or set the name in Admin → WATI → Template names):
  `Dear {{name}}, thank you for your enquiry with Bharat Steel (Chennai) Pvt. Ltd. Our quotation {{ref}} for {{total}} (valid till {{valid}}) is ready. View / download: {{link}} For any clarification, reply to this message.`
- Email needs the info@bharatsteels.in mailbox working (SMTP).

## Files

```
api/_lib.js       schema, sessions, validation (GSTIN check digit), form definitions
api/_sap.js       reads the SAP data in Neon (customer page, dashboard, invoice lookup)
api/sap-push.js   receives the data from the SAP scheduled task
api/customers.js  customer list + customer 360          api/kyc.js       ledger form (public + review)
api/feedback.js   feedback form (public + analytics)    api/crm.js       dashboard, activities, leads
api/users.js      users, settings, log (admins)         api/sso.js       group portal sign-in
api/upload.js     direct-to-Blob uploads                api/files.js     open / register / delete documents
api/cron.js       daily draft clean-up
public/index.html + app.js + app.css   staff app        public/kyc.html, feedback.html   customer forms
sap-sync/         refresh_crm.ps1 (all SQL), INSTALL.md, readonly-login.sql
scripts/dev.js    local test server    tests/  api_smoke.py, simulate_push.js (plays the SAP task with demo data)
```
