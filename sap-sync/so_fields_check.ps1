<#
  so_fields_check.ps1 - ONE-OFF, READ-ONLY check of how Sales Orders are filled in SAP B1.
  Used to decide which SO columns the CRM's "SAP SO Excel" export can fill.

  Run on the SAP server (same box and C:\scripts\config.ini as refresh_crm.ps1):
      powershell -ExecutionPolicy Bypass -File C:\scripts\so_fields_check.ps1
  Output: C:\scripts\so_check.zip  (send this file back)

  It only runs SELECT queries (ApplicationIntent=ReadOnly). Nothing in SAP is changed.
#>
$ErrorActionPreference = 'Stop'
$Cfg = "C:\scripts\config.ini"
$Out = "C:\scripts\so_check"
$Zip = "C:\scripts\so_check.zip"

$ini=@{}; Get-Content $Cfg | ForEach-Object { if($_ -match '^\s*([^=;#\[]+)=(.*)$'){ $ini[$matches[1].Trim().ToLower()]=$matches[2].Trim() } }
$dbUser = if($ini.crm_db_user){$ini.crm_db_user}elseif($ini.username){$ini.username}else{$ini.user}
$dbPass = if($ini.crm_db_user){$ini.crm_db_password}else{$ini.password}
$db = if($ini.database){$ini.database}else{'BSC_FINAL_2707'}
$connStr="Server=$($ini.server);Database=$db;User Id=$dbUser;Password=$dbPass;TrustServerCertificate=True;Connect Timeout=30;ApplicationIntent=ReadOnly"

function Q($name, $sql){
  try {
    $conn=New-Object System.Data.SqlClient.SqlConnection $connStr; $conn.Open()
    $cmd=$conn.CreateCommand(); $cmd.CommandText=$sql; $cmd.CommandTimeout=300
    $dt=New-Object System.Data.DataTable; [void](New-Object System.Data.SqlClient.SqlDataAdapter $cmd).Fill($dt); $conn.Close()
    $dt | Export-Csv -Path (Join-Path $Out "$name.csv") -NoTypeInformation -Encoding UTF8
    Write-Host ("{0,-28} {1,6} rows" -f $name, $dt.Rows.Count)
  } catch { Write-Host ("{0,-28} FAILED: {1}" -f $name, $_.Exception.Message) -ForegroundColor Yellow; "$_" | Set-Content (Join-Path $Out "$name.ERROR.txt") }
}

if(Test-Path $Out){ Remove-Item $Out -Recurse -Force }; New-Item -ItemType Directory $Out | Out-Null
Write-Host "Reading SAP ($db) ..."

# 1. the last 300 sales-order lines, every column (shows which columns your team fills and with what)
Q 'so_lines_sample' "SELECT TOP 300 H.DocNum, H.DocDate, H.CardCode, H.CardName, L.* FROM RDR1 L JOIN ORDR H ON H.DocEntry = L.DocEntry ORDER BY L.DocEntry DESC, L.LineNum"
# 2. the last 100 sales-order headers
Q 'so_headers_sample' "SELECT TOP 100 * FROM ORDR ORDER BY DocEntry DESC"
# 3. freight / additional expenses on those orders, and the freight code list
Q 'so_freight_sample' "SELECT TOP 500 H.DocNum, F.* FROM RDR3 F JOIN ORDR H ON H.DocEntry = F.DocEntry ORDER BY F.DocEntry DESC"
Q 'freight_codes' "SELECT ExpnsCode, ExpnsName, RevAcct, TaxLiable FROM OEXD ORDER BY ExpnsCode"
# 4. user-defined fields on SO lines / headers, and their allowed values (dropdown lists)
Q 'udf_fields' "SELECT TableID, FieldID, AliasID, Descr, TypeID, EditType, SizeID, Dflt, NotNull, RTable FROM CUFD WHERE TableID IN ('RDR1','ORDR') ORDER BY TableID, FieldID"
Q 'udf_valid_values' "SELECT V.TableID, F.AliasID, F.Descr, V.FldValue, V.Descr AS ValueDescr FROM UFD1 V JOIN CUFD F ON F.TableID = V.TableID AND F.FieldID = V.FieldID WHERE V.TableID IN ('RDR1','ORDR') ORDER BY V.TableID, F.AliasID, V.IndexID"
# 5. tax codes, and which tax code is used for which ship-to state (last 6 months)
Q 'tax_codes' "SELECT * FROM OSTC"
Q 'tax_code_by_state' "SELECT ISNULL(C.State,'') AS ShipToState, L.TaxCode, COUNT(*) AS Lines FROM RDR1 L JOIN ORDR H ON H.DocEntry = L.DocEntry LEFT JOIN CRD1 C ON C.CardCode = H.CardCode AND C.Address = H.ShipToCode AND C.AdresType = 'S' WHERE H.DocDate >= DATEADD(month,-6,GETDATE()) GROUP BY C.State, L.TaxCode ORDER BY Lines DESC"
# 6. warehouses, units of measure, distribution rules - and how often each is used on SO lines (last 6 months)
Q 'warehouses' "SELECT WhsCode, WhsName, Inactive FROM OWHS ORDER BY WhsCode"
Q 'uom' "SELECT UomEntry, UomCode, UomName FROM OUOM ORDER BY UomEntry"
Q 'usage_whs_uom_ocr' "SELECT L.WhsCode, L.UomCode, L.unitMsr, L.OcrCode, L.OcrCode2, COUNT(*) AS Lines FROM RDR1 L JOIN ORDR H ON H.DocEntry = L.DocEntry WHERE H.DocDate >= DATEADD(month,-6,GETDATE()) GROUP BY L.WhsCode, L.UomCode, L.unitMsr, L.OcrCode, L.OcrCode2 ORDER BY Lines DESC"
Q 'distribution_rules' "SELECT OcrCode, OcrName, DimCode, Active FROM OOCR ORDER BY DimCode, OcrCode"
# 7. item fields the SO may copy from the item master (sales unit, default warehouse, UDFs)
Q 'item_fields_sample' "SELECT TOP 200 I.* FROM OITM I WHERE I.ItemCode IN (SELECT TOP 200 L.ItemCode FROM RDR1 L ORDER BY L.DocEntry DESC)"

Compress-Archive -Path "$Out\*" -DestinationPath $Zip -Force
Write-Host ""
Write-Host "Done. Send this file back: $Zip" -ForegroundColor Green
