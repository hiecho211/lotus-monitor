# Starts the Lotus mining monitor if it is not already running, then opens its window.
param([switch]$Background)
$here = $PSScriptRoot
$url = 'http://localhost:4599/'

# Uses 127.0.0.1 because Windows can spend seconds trying IPv6 first for "localhost".
function Test-Monitor {
  try { (Invoke-WebRequest 'http://127.0.0.1:4599/api/state' -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { $false }
}
function Show-Message($text) {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($text, 'Lotus Monitor')
}

if (-not (Test-Monitor)) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { Show-Message 'Node.js is needed to run the monitor. Install it from nodejs.org, then try again.'; exit 1 }
  Start-Process $node -ArgumentList 'keep-running.mjs' -WorkingDirectory $here -WindowStyle Hidden
  $ready = $false
  foreach ($i in 1..20) { Start-Sleep -Milliseconds 500; if (Test-Monitor) { $ready = $true; break } }
  if (-not $ready) { Show-Message 'The monitor did not start. Another program may be using port 4599.'; exit 1 }
}
if (-not $Background) {
  # Open in its own window with Chrome when it is installed, otherwise in the default browser.
  $chrome = 'HKCU:', 'HKLM:' | ForEach-Object { (Get-ItemProperty "$_\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" -ErrorAction SilentlyContinue).'(default)' } |
    Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if ($chrome) { Start-Process $chrome -ArgumentList "--app=$url" } else { Start-Process $url }
}
