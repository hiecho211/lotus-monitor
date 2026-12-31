# Adds the Lotus Monitor desktop icon and starts the monitor when you sign in to Windows.
# Run with -Remove to undo both. Your saved history (data.json) is left alone.
param(
  [switch]$Remove,
  [string]$DesktopFolder = [Environment]::GetFolderPath('Desktop'),
  [string]$StartupFolder = [Environment]::GetFolderPath('Startup'),
  [switch]$NoStart
)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$links = @(
  @{ Path = Join-Path $here '1 - Open Lotus Monitor.lnk'; Extra = '' },
  @{ Path = Join-Path $DesktopFolder 'Lotus Monitor.lnk'; Extra = '' },
  @{ Path = Join-Path $StartupFolder 'Lotus Monitor.lnk'; Extra = ' -Background' }
)
if ($Remove) {
  foreach ($link in $links) { if (Test-Path $link.Path) { Remove-Item $link.Path } }
  try { [void](Invoke-WebRequest 'http://127.0.0.1:4599/api/stop' -Method Post -Headers @{ Origin = 'http://127.0.0.1:4599' } -UseBasicParsing -TimeoutSec 4) } catch { }
  Write-Host 'Stopped the monitor and removed the desktop icon and automatic start.'
  exit
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is needed. Install it from nodejs.org, then run this again.' }
$major = [int]((& node -p 'process.versions.node') -split '\.')[0]
if ($major -lt 20) { throw "Node.js 20 or newer is needed. You have version $major. Update it from nodejs.org, then run this again." }
$shell = New-Object -ComObject WScript.Shell
foreach ($link in $links) {
  $s = $shell.CreateShortcut($link.Path)
  $s.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $s.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$here\start-monitor.ps1`"$($link.Extra)"
  $s.WorkingDirectory = $here
  $s.IconLocation = "$here\lotus.ico"
  $s.WindowStyle = 7
  $s.Description = 'Lotus mining monitor'
  $s.Save()
}
Write-Host 'Added the Lotus Monitor icon to your desktop. It will also start when you sign in.'
if (-not $NoStart) { & "$here\start-monitor.ps1" }
