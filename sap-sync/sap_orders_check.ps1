<#
  sap_orders_check.ps1 - READ-ONLY check of the CRM -> SAP Orders setup. Changes nothing in SAP or the CRM.

  Run on the SAP server:
      powershell -ExecutionPolicy Bypass -File C:\scripts\sap_orders_check.ps1
  Result on screen and in C:\scripts\sap_orders_check.txt (no passwords are written) - send that file back.
#>
$Cfg = "C:\scripts\config.ini"
$Out = "C:\scripts\sap_orders_check.txt"
"" | Set-Content $Out -Encoding UTF8
function W($m, $c = 'Gray'){ Write-Host $m -ForegroundColor $c; Add-Content $Out $m -Encoding UTF8 }
function OK($m){ W "  [OK]   $m" 'Green' }
function BAD($m){ W "  [FAIL] $m" 'Red' }
function INFO($m){ W "  [..]   $m" 'Yellow' }
W "SAP Orders check - $(Get-Date -Format 'dd MMM yyyy HH:mm')  on $env:COMPUTERNAME" 'Cyan'

# 1. config.ini
W "`n1. config.ini" 'Cyan'
if (-not (Test-Path $Cfg)) { BAD "$Cfg not found"; exit 1 }
$ini=@{}; Get-Content $Cfg | ForEach-Object { if($_ -match '^\s*([^=;#\[]+)=(.*)$'){ $ini[$matches[1].Trim().ToLower()]=$matches[2].Trim() } }
foreach($k in 'server','database','crm_url','crm_push_secret','sl_url','sl_company_db','sl_user','sl_password'){
  $v = $ini[$k]
  if (-not $v) { BAD "$k is missing" }
  elseif ($v -match '^<.*>$') { BAD "$k still has the example text $v - type the real value" }
  elseif ($k -match 'password|secret') { OK "$k is set ($($v.Length) characters)" }
  else { OK "$k = $v" }
}
$Db = $ini.sl_company_db; $Sl = "$($ini.sl_url)".TrimEnd('/'); $Crm = "$($ini.crm_url)".TrimEnd('/')
$dbUser = if($ini.crm_db_user){$ini.crm_db_user}elseif($ini.username){$ini.username}else{$ini.user}
$dbPass = if($ini.crm_db_user){$ini.crm_db_password}else{$ini.password}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if (-not ([System.Management.Automation.PSTypeName]'TrustAll').Type) {
  Add-Type @"
using System.Net; using System.Security.Cryptography.X509Certificates;
public class TrustAll : ICertificatePolicy { public bool CheckValidationResult(ServicePoint s, X509Certificate c, WebRequest r, int p) { return true; } }
"@ }
[Net.ServicePointManager]::CertificatePolicy = New-Object TrustAll


# Service Layer calls through .NET directly, with SAP's session cookie set by hand (PowerShell's own cookie handling drops it -> "Invalid session")
$script:ck = ''
function SlCall($method, $path, $json){
  $req = [Net.HttpWebRequest]::Create("$Sl/$path"); $req.Method = $method; $req.Timeout = 120000; $req.ContentType = 'application/json; charset=utf-8'; $req.Accept = 'application/json'
  if ($script:ck) { $req.Headers.Add('Cookie', $script:ck) }
  if ($json) { $b = [Text.Encoding]::UTF8.GetBytes($json); $req.ContentLength = $b.Length; $s = $req.GetRequestStream(); $s.Write($b, 0, $b.Length); $s.Close() } elseif ($method -ne 'GET') { $req.ContentLength = 0 }
  try { $resp = $req.GetResponse() } catch {
    $ex = $_.Exception; while ($ex.InnerException -and -not $ex.Response) { $ex = $ex.InnerException }
    $r = $ex.Response; if (-not $r) { throw $ex.Message }
    $t = (New-Object IO.StreamReader($r.GetResponseStream())).ReadToEnd(); $m = "HTTP $([int]$r.StatusCode): $t"
    try { $j = $t | ConvertFrom-Json; if ($j.error.message.value) { $m = $j.error.message.value } elseif ($j.error.message) { $m = [string]$j.error.message } } catch {}
    throw $m }
  $set = $resp.Headers['Set-Cookie']; $t = (New-Object IO.StreamReader($resp.GetResponseStream())).ReadToEnd(); $resp.Close()
  if ($path -eq 'Login') { $parts = @(); foreach ($n in 'B1SESSION', 'ROUTEID') { if ($set -match "$n=([^;,]+)") { $parts += "$n=$($matches[1])" } }; $script:ck = $parts -join '; ' }
  if ($t) { return ($t | ConvertFrom-Json) }
}

# 2. CRM
W "`n2. CRM ($Crm)" 'Cyan'
try {
  $r = Invoke-RestMethod -Method Post -Uri "$Crm/api/sap-push" -Headers @{ Authorization = "Bearer $($ini.crm_push_secret)" } -ContentType 'application/json' `
        -Body (@{ run = 'check'; section = 'orders_out_result'; id = 0 } | ConvertTo-Json) -TimeoutSec 30
  OK "CRM reached and the push secret is accepted"
} catch { BAD "CRM: $($_.Exception.Message)  (401 = crm_push_secret differs from SAP_PUSH_SECRET in Vercel)" }

# 3. SQL (read-only) in the company the orders go to
W "`n3. SAP database $Db on $($ini.server) (read-only)" 'Cyan'
$connStr = "Server=$($ini.server);Database=$Db;User Id=$dbUser;Password=$dbPass;TrustServerCertificate=True;Connect Timeout=20;ApplicationIntent=ReadOnly"
function Sql($q){ $c = New-Object System.Data.SqlClient.SqlConnection $connStr; $c.Open(); try { $cmd = $c.CreateCommand(); $cmd.CommandText = $q; $cmd.CommandTimeout = 60
  $t = New-Object System.Data.DataTable; [void](New-Object System.Data.SqlClient.SqlDataAdapter $cmd).Fill($t); return ,$t } finally { $c.Close() } }
$sqlOk = $false
try { $t = Sql "SELECT CompnyName FROM OADM"; OK "connected - company name: $($t.Rows[0].CompnyName)"; $sqlOk = $true } catch { BAD "SQL: $($_.Exception.Message)" }
if ($sqlOk) {
  # line user fields the CRM fills, by their SAP label
  $want = 'Form','Nos','RATE','MOU','Item Grade','Thickness','Width','Length','Loc.'
  $f = Sql "SELECT AliasID, Descr FROM CUFD WHERE TableID = 'RDR1'"
  foreach($w in $want){ $h = @($f.Rows | Where-Object { ([string]$_.Descr).Trim() -eq $w })
    if ($h.Count) { OK ("SO line field '{0}' -> {1}" -f $w, (($h | ForEach-Object { 'U_' + $_.AliasID }) -join ', ')) } else { INFO "SO line field '$w' not found - that value is left empty" } }
  $w11 = Sql "SELECT WhsCode, WhsName, Inactive FROM OWHS WHERE WhsCode = '11'"
  if ($w11.Rows.Count) { OK "warehouse 11 = $($w11.Rows[0].WhsName) (inactive: $($w11.Rows[0].Inactive))" } else { BAD "warehouse 11 not found" }
  try { $tx = Sql "SELECT Code, Name FROM OSTC WHERE Code IN ('CSGST18','IGST18','CSGST12','IGST12')"; foreach($x in $tx.Rows){ OK "tax code $($x.Code) = $($x.Name)" }
        if (-not ($tx.Rows | Where-Object { $_.Code -eq 'CSGST18' })) { BAD "tax code CSGST18 not found" } } catch { INFO "tax codes: $($_.Exception.Message)" }
  $m = Sql "SELECT TOP 10 CardCode, CardName, CardType, frozenFor, validFor, LicTradNum AS GSTIN FROM OCRD WHERE CardName LIKE '%METFRAA%' OR CardName LIKE '%METFRA%' ORDER BY CardCode"
  if ($m.Rows.Count) { foreach($x in $m.Rows){ INFO ("Metfraa in SAP: {0}  {1}  type {2}  frozen {3}  active {4}  GSTIN {5}" -f $x.CardCode, $x.CardName, $x.CardType, $x.frozenFor, $x.validFor, $x.GSTIN) } }
  else { INFO "no Business Partner with 'Metfraa' in its name in $Db" }
  $d = Sql "SELECT TOP 5 DocEntry, DocNum, CardCode, DocDate, CAST(Comments AS nvarchar(120)) AS Comments FROM ODRF WHERE ObjType = '17' AND CAST(Comments AS nvarchar(20)) LIKE 'CRM %' ORDER BY DocEntry DESC"
  if ($d.Rows.Count) { foreach($x in $d.Rows){ OK ("CRM draft already in SAP: DocNum {0}  {1}  {2}" -f $x.DocNum, $x.CardCode, $x.Comments) } } else { INFO "no CRM drafts in SAP yet" }
}

# 4. Service Layer sign-in
W "`n4. SAP Service Layer ($Sl)" 'Cyan'
try {
  $login = SlCall 'POST' 'Login' (@{ CompanyDB = $Db; UserName = $ini.sl_user; Password = $ini.sl_password } | ConvertTo-Json)
  if (-not $script:ck) { $script:ck = "B1SESSION=$($login.SessionId)" }
  OK "signed in to $Db as $($ini.sl_user)"
  try { $x = SlCall 'GET' "Warehouses('11')?`$select=WarehouseCode,WarehouseName" $null; OK "Service Layer can read SAP (warehouse 11 = $($x.WarehouseName))" } catch { INFO "read test: $($_.Exception.Message)" }
  try { SlCall 'POST' 'Logout' $null | Out-Null } catch {}
} catch {
  $msg = $_.Exception.Message
  BAD "sign-in failed: $msg"
  INFO "if it cannot connect at all, try sl_url=https://10.10.250.13:50000/b1s/v1"
}

# 5. scheduled task
W "`n5. Scheduled task" 'Cyan'
$task = Get-ScheduledTask -TaskName "BSC CRM SAP Orders" -ErrorAction SilentlyContinue
if ($task) { $i = $task | Get-ScheduledTaskInfo; OK ("task exists - state {0}, last run {1}, result {2}, next run {3}" -f $task.State, $i.LastRunTime, $i.LastTaskResult, $i.NextRunTime) }
else { BAD "task 'BSC CRM SAP Orders' not created yet (the CRM shows 'not checking')" }
if (Test-Path "C:\scripts\sap_orders.ps1") { OK "C:\scripts\sap_orders.ps1 is there" } else { BAD "C:\scripts\sap_orders.ps1 is missing" }
if (Test-Path "C:\scripts\sap_orders.log") { W "`n   Last lines of sap_orders.log:"; Get-Content "C:\scripts\sap_orders.log" -Tail 8 | ForEach-Object { W "     $_" } }

W "`nDone. Send this file back: $Out" 'Cyan'
