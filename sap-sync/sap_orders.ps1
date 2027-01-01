<#
  sap_orders.ps1 - CRM -> SAP: posts converted quotations into SAP Business One (Jan 2027).

  Runs on the SAP server every 2 minutes (Task Scheduler "BSC CRM SAP Orders"), next to refresh_crm.ps1:
    1. asks https://crm.bharatsteels.in for quotations marked "Converted" that are waiting for SAP
    2. posts each through the SAP Service Layer - as a Sales Order DRAFT (the team checks it in SAP and clicks Add)
       or straight as a Sales Order, whichever the CRM's Admin setting says
    3. tells the CRM the SAP document number, or SAP's error message (shown on the CRM's SAP Orders screen)

  Never posts the same quotation twice: before posting it looks in SAP for a document whose Remarks start with "CRM <quotation no>".

  C:\scripts\config.ini needs (besides what refresh_crm.ps1 already uses):
      sl_url=https://localhost:50000/b1s/v1
      sl_company_db=TestBSC_211226        (the test company first; BSC_FINAL once the test orders look right)
      sl_user=<SAP user for the CRM>
      sl_password=<that user's SAP password>   (only in this file - never in mail or chat)

  Run by hand:  powershell -ExecutionPolicy Bypass -File C:\scripts\sap_orders.ps1
  Log:          C:\scripts\sap_orders.log
#>
$ErrorActionPreference = 'Stop'
$Cfg = "C:\scripts\config.ini"
$Log = "C:\scripts\sap_orders.log"
function L($m){ $line = "{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $m; Add-Content -Path $Log -Value $line -Encoding UTF8; Write-Host $line }
if ((Test-Path $Log) -and (Get-Item $Log).Length -gt 5MB) { Move-Item $Log "$Log.old" -Force }

$ini=@{}; Get-Content $Cfg | ForEach-Object { if($_ -match '^\s*([^=;#\[]+)=(.*)$'){ $ini[$matches[1].Trim().ToLower()]=$matches[2].Trim() } }
foreach($k in 'crm_url','crm_push_secret','sl_url','sl_company_db','sl_user','sl_password'){ if(-not $ini[$k]){ L "config.ini is missing $k - stopping"; exit 1 } }
$Crm = $ini.crm_url.TrimEnd('/'); $Sl = $ini.sl_url.TrimEnd('/'); $Db = $ini.sl_company_db
$dbUser = if($ini.crm_db_user){$ini.crm_db_user}elseif($ini.username){$ini.username}else{$ini.user}
$dbPass = if($ini.crm_db_user){$ini.crm_db_password}else{$ini.password}
$connStr = "Server=$($ini.server);Database=$Db;User Id=$dbUser;Password=$dbPass;TrustServerCertificate=True;Connect Timeout=30;ApplicationIntent=ReadOnly"

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# the Service Layer on the server itself uses SAP's own (self-signed) certificate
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

$Run = "so-" + (Get-Date -Format 'yyyyMMddHHmmss')
function Crm($body){
  $body.run = $Run
  $json = $body | ConvertTo-Json -Depth 8 -Compress
  Invoke-RestMethod -Method Post -Uri "$Crm/api/sap-push" -Headers @{ Authorization = "Bearer $($ini.crm_push_secret)" } `
    -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 60
}
function Sql($q, $params){
  $conn = New-Object System.Data.SqlClient.SqlConnection $connStr; $conn.Open()
  try { $cmd = $conn.CreateCommand(); $cmd.CommandText = $q; $cmd.CommandTimeout = 60
    if($params){ foreach($k in $params.Keys){ [void]$cmd.Parameters.AddWithValue($k, $params[$k]) } }
    $dt = New-Object System.Data.DataTable; [void](New-Object System.Data.SqlClient.SqlDataAdapter $cmd).Fill($dt); return ,$dt }
  finally { $conn.Close() }
}
function SlError($e){
  try { $r = $e.Exception.Response; if($r){ $sr = New-Object IO.StreamReader($r.GetResponseStream()); $t = $sr.ReadToEnd(); $j = $t | ConvertFrom-Json
        if($j.error.message.value){ return $j.error.message.value } elseif($j.error.message){ return [string]$j.error.message }; return $t } } catch {}
  return $e.Exception.Message
}

# 1. work from the CRM
try { $r = Crm @{ section = 'orders_out_pull'; company_db = $Db } } catch { L "CRM not reachable: $($_.Exception.Message)"; exit 1 }
$jobs = @($r.jobs)
if (-not $jobs.Count) { Write-Host "Connected to the CRM - no converted quotations waiting for SAP."; exit 0 }
L "$($jobs.Count) quotation(s) to post into $Db"

# 2. SAP line user fields by their label (Form, Nos, RATE, MOU, Item Grade, Thickness, Width, Length, Loc.) -> U_ field names
$udf = @{}
try { foreach($row in (Sql "SELECT AliasID, Descr FROM CUFD WHERE TableID = 'RDR1'" $null).Rows){ $k = ([string]$row.Descr).Trim().ToLower(); if(-not $udf[$k]){ $udf[$k] = @() }; $udf[$k] += "U_" + $row.AliasID } }
catch { L "Could not read SAP user fields (CUFD): $($_.Exception.Message) - lines go without them" }

# 3. Service Layer sign-in
$ws = $null
try { $login = SlCall 'POST' 'Login' (@{ CompanyDB = $Db; UserName = $ini.sl_user; Password = $ini.sl_password } | ConvertTo-Json)
      if (-not $script:ck) { $script:ck = "B1SESSION=$($login.SessionId)" } }
catch { $msg = "SAP Service Layer sign-in failed: " + (SlError $_); L $msg
  try { Crm @{ section = 'orders_out_error'; company_db = $Db; message = $msg } | Out-Null } catch {}
  foreach($j in $jobs){ try { Crm @{ section = 'orders_out_result'; id = $j.id; ok = $false; company_db = $Db; error = $msg } | Out-Null } catch {} }
  exit 1 }

foreach($j in $jobs){
  $ref = [string]$j.ref; $draft = $j.mode -ne 'order'
  try {
    # already in SAP? (an earlier run posted it but could not report back)
    $tbl = if($draft){ "ODRF" } else { "ORDR" }
    $q = "SELECT TOP 1 DocEntry, DocNum FROM $tbl WHERE CANCELED = 'N' AND (CAST(Comments AS nvarchar(300)) = @c OR CAST(Comments AS nvarchar(300)) LIKE @p)" + $(if($draft){ " AND ObjType = '17'" } else { "" }) + " ORDER BY DocEntry DESC"
    $have = (Sql $q @{ '@c' = "CRM $ref"; '@p' = "CRM $ref " + '%' }).Rows
    if ($have.Count) { Crm @{ section = 'orders_out_result'; id = $j.id; ok = $true; existing = $true; doc_entry = $have[0].DocEntry; doc_num = [string]$have[0].DocNum; company_db = $Db } | Out-Null
      L "$ref already in SAP ($tbl $($have[0].DocNum)) - not posted again"; continue }

    $doc = [ordered]@{}
    foreach($p in $j.header.PSObject.Properties){ if($null -ne $p.Value -and "$($p.Value)" -ne ''){ $doc[$p.Name] = $p.Value } }
    if ($draft) { $doc['DocObjectCode'] = 'oOrders' }
    $lines = @(); $skipped = @()
    foreach($l in $j.lines){
      $ln = [ordered]@{}
      foreach($p in $l.PSObject.Properties){ if($p.Name -ne 'udf' -and $null -ne $p.Value -and "$($p.Value)" -ne ''){ $ln[$p.Name] = $p.Value } }
      if ($l.udf) { foreach($p in $l.udf.PSObject.Properties){ if($null -eq $p.Value -or "$($p.Value)" -eq ''){ continue }
          $names = $udf[$p.Name.Trim().ToLower()]; if(-not $names){ $skipped += $p.Name; continue }
          foreach($n in $names){ $ln[$n] = $p.Value } } }
      $lines += $ln
    }
    $doc['DocumentLines'] = $lines
    $path = if($draft){ "Drafts" } else { "Orders" }
    $json = $doc | ConvertTo-Json -Depth 8
    $res = SlCall 'POST' $path $json
    $warn = if($skipped.Count){ "SAP has no line field named: " + (($skipped | Select-Object -Unique) -join ', ') } else { $null }
    Crm @{ section = 'orders_out_result'; id = $j.id; ok = $true; doc_entry = $res.DocEntry; doc_num = [string]$res.DocNum; company_db = $Db; warning = $warn } | Out-Null
    L "$ref -> $path DocNum $($res.DocNum) (DocEntry $($res.DocEntry))$(if($warn){' - ' + $warn})"
  } catch {
    $msg = SlError $_; L "$ref FAILED: $msg"
    try { Crm @{ section = 'orders_out_result'; id = $j.id; ok = $false; company_db = $Db; error = $msg } | Out-Null } catch { L "could not report to CRM: $($_.Exception.Message)" }
  }
}
try { SlCall 'POST' 'Logout' $null | Out-Null } catch {}
L "Done."
