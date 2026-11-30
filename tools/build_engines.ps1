# Builds data/engines.json: for every vehicle model the app knows (numeric Ministry of Transport
# make/model codes), the engine codes (degem_manoa) and fuel from the public vehicle registry on data.gov.il.
# The app uses it to offer kits of another model with the same engine. Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File tools\build_engines.ps1
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$resource = '053cea08-09bc-40ec-8f7a-156f0677aff3'
$read = { param($f) [IO.File]::ReadAllText((Join-Path (Get-Location) $f), [Text.Encoding]::UTF8) | ConvertFrom-Json }
$pairs = @{}
foreach ($m in (& $read 'data\models.json')) { $pairs["$($m.make)-$($m.model)"] = $m }
foreach ($k in (& $read 'data\kits.json')) { $pairs["$($k.make)-$($k.model)"] = $k }
$keys = $pairs.Keys | Where-Object { $_ -match '^\d+-\d+$' } | Sort-Object
Write-Host "models to look up: $($keys.Count)"
$out = [ordered]@{}
$failed = 0
$i = 0
foreach ($key in $keys) {
  $i++
  $mk, $md = $key.Split('-')
  $filters = '{"tozeret_cd":' + $mk + ',"degem_cd":' + $md + '}'
  $url = "https://data.gov.il/api/3/action/datastore_search?resource_id=$resource&fields=degem_manoa,sug_delek_nm&distinct=true&limit=20&filters=" + [Uri]::EscapeDataString($filters)
  $recs = $null
  for ($try = 0; $try -lt 3 -and $null -eq $recs; $try++) {
    try { $recs = (Invoke-RestMethod -Uri $url -TimeoutSec 20).result.records } catch { Start-Sleep -Seconds 2 }
  }
  if ($null -eq $recs) { $failed++; continue }
  $eng = @($recs | ForEach-Object { "$("$($_.degem_manoa)".Trim())|$("$($_.sug_delek_nm)".Trim())" } | Where-Object { $_ -notmatch '^\|' } | Select-Object -Unique)
  if ($eng.Count) { $out[$key] = $eng }
  if ($i % 100 -eq 0) { Write-Host "$i / $($keys.Count)" }
}
$json = $out | ConvertTo-Json -Depth 3 -Compress
[IO.File]::WriteAllText((Join-Path (Get-Location) 'data\engines.json'), $json, (New-Object Text.UTF8Encoding $false))
Write-Host "models with engine: $($out.Count), failed lookups: $failed"
