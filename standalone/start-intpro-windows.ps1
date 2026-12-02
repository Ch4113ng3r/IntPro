# IntPro standalone launcher for Windows (no extension, no admin rights, no proxy settings).
# Starts Google Chrome or Microsoft Edge with its own IntPro profile and a local-only debugging port,
# then opens IntPro.   -Browser auto (default: Chrome if installed, else Edge) | chrome | edge
param([ValidateSet('auto', 'chrome', 'edge')][string]$Browser = 'auto')
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$paths = @{
  chrome = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LocalAppData\Google\Chrome\Application\chrome.exe")
  edge = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LocalAppData\Microsoft\Edge\Application\msedge.exe")
}
$order = if ($Browser -eq 'auto') { @('chrome', 'edge') } else { @($Browser) }
$exe = $null; $name = $null
foreach ($b in $order) {
  $hit = $paths[$b] | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if ($hit) { $exe = $hit; $name = $b; break }
}
if (-not $exe) { Write-Host "No supported browser found ($($order -join ', '))."; Read-Host 'Press Enter to close'; exit 1 }
$profile = Join-Path $env:LocalAppData "IntPro\$name-profile"
New-Item -ItemType Directory -Force -Path $profile | Out-Null
$portFile = Join-Path $profile 'DevToolsActivePort'

# Reuse an IntPro browser that is still running with its debugging port open (checks 127.0.0.1 only).
function Test-Alive {
  if (-not (Test-Path $portFile)) { return $false }
  $l = @(Get-Content $portFile)
  if ($l.Count -lt 2) { return $false }
  $c = New-Object System.Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', [int]$l[0]); return $true } catch { return $false } finally { $c.Close() }
}
if (Test-Alive) {
  Write-Host 'IntPro browser is already running; opening the IntPro page in it.'
} else {
Remove-Item -Force -ErrorAction SilentlyContinue $portFile
# Port 0 = the browser picks a free port, bound to 127.0.0.1 only. remote-allow-origins=null admits only
# local file pages, which also need the secret per-launch browser id from DevToolsActivePort.
Start-Process -FilePath $exe -ArgumentList @("--user-data-dir=`"$profile`"", '--remote-debugging-port=0', '--remote-allow-origins=null', '--no-first-run', '--no-default-browser-check', 'about:blank')
$i = 0
while (-not ((Test-Path $portFile) -and (@(Get-Content $portFile).Count -ge 2))) {
  Start-Sleep -Milliseconds 200; $i++
  if ($i -gt 100) { Write-Host 'The browser did not open its debugging port. Close every IntPro browser window (or end it in Task Manager) and retry. Your organisation may also block remote debugging by policy.'; Read-Host 'Press Enter to close'; exit 1 }
}
}
$lines = Get-Content $portFile
$page = (Join-Path $dir 'IntPro.html') -replace '\\', '/'
$url = "file:///$page#ws=ws://127.0.0.1:$($lines[0])$($lines[1])"
Start-Process -FilePath $exe -ArgumentList @("--user-data-dir=`"$profile`"", '--new-window', "`"$url`"")
Write-Host "IntPro started in $name. Browse in that window; use the IntPro tab to inspect traffic."
