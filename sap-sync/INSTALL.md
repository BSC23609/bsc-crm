# SAP → CRM scheduled task (on the SAP server)

Same setup as `refresh_stock.ps1`: a PowerShell job in Task Scheduler, every 15 minutes, reading SAP Business One
(`BSC_FINAL_2707`) read-only and sending the data to https://crm.bharatsteels.in. Nothing is pushed to GitHub.

## 1. Files
Copy `refresh_crm.ps1` to `C:\scripts\`.

## 2. config.ini
Add two lines to `C:\scripts\config.ini` (the file refresh_stock.ps1 already uses — server, database, username, password stay as they are):

    crm_url=https://crm.bharatsteels.in
    crm_push_secret=<long random text — the SAME value as SAP_PUSH_SECRET in the CRM's Vercel settings>

Make a secret in PowerShell: `[Convert]::ToBase64String((1..36 | % {Get-Random -Max 256}))`

Optional (recommended): a read-only SQL login just for this job — run `readonly-login.sql` in SSMS, then add
`crm_db_user=crm_reader` and `crm_db_password=...`. Without these it uses the existing `username` / `password`.

## 3. First run by hand
PowerShell (not cmd):

    powershell -ExecutionPolicy Bypass -File C:\scripts\refresh_crm.ps1 -Full

Watch `C:\scripts\refresh_crm.log`. A good run ends with `Done.` and shows counts for customers, open orders, invoices,
payments, monthly rows, addresses and contacts. The first full run sends 24 months of invoices, so it takes a few minutes.
If a query fails, the log names the SAP column — send that line over.

## 4. Schedule every 15 minutes
Administrator Command Prompt (one line):

    schtasks /Create /TN "BSC CRM Refresh" /RU SYSTEM /RL HIGHEST /SC MINUTE /MO 15 /F /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\scripts\refresh_crm.ps1"

Run it now: `schtasks /Run /TN "BSC CRM Refresh"`.
The first run each day is a full run (24 months); the others send only what changed in the last 3 days, plus every
customer's balance and the open orders. Force a full run any time with `-Full`.

## Checks
- The CRM header shows the time of the last SAP update. If the task stops for 45 minutes, or a run fails, the CRM shows a
  warning banner with the error.
- Stop: `schtasks /End /TN "BSC CRM Refresh"`. Remove: `schtasks /Delete /TN "BSC CRM Refresh" /F`.

---

# CRM → SAP: converted quotations into SAP (sap_orders.ps1, Jan 2027)

When a quotation is marked **✓ Converted** in the CRM, it is queued on the CRM's **SAP Orders** screen. This task, on the SAP server,
picks it up every 2 minutes and posts it through the SAP **Service Layer** — as a **Sales Order draft** by default (the team opens
Drafts in SAP, checks it and clicks Add), or straight as a Sales Order if an admin switches that on in the CRM. The SAP document number,
or SAP's error message, shows on the SAP Orders screen. A quotation is never posted twice (it checks SAP for "CRM <quotation no>" in Remarks).

## 1. File
Copy `sap_orders.ps1` to `C:\scripts\`.

## 2. config.ini — add four lines (start with the TEST company)

    sl_url=https://localhost:50000/b1s/v1
    sl_company_db=TestBSC_211226
    sl_user=<SAP user the CRM posts as>
    sl_password=<that SAP user's password>

The password stays only in this file — never send it by mail or chat. When the test drafts look right, change
`sl_company_db=BSC_FINAL`.

## 3. First run by hand (after marking one test quotation converted)

    powershell -ExecutionPolicy Bypass -File C:\scripts\sap_orders.ps1

Watch `C:\scripts\sap_orders.log`: `QT-26-xxxx -> Drafts DocNum nnn` means it worked.

## 4. Every 2 minutes

    schtasks /Create /TN "BSC CRM SAP Orders" /RU SYSTEM /RL HIGHEST /SC MINUTE /MO 2 /F /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\scripts\sap_orders.ps1"

It does nothing (and takes a second) when no quotation is waiting.
