<#
.SYNOPSIS
  Starts the Local AI Studio gateway and GPU worker (which starts ComfyUI).
.PARAMETER Background
  Run detached; logs go to data\logs. Otherwise runs in this window (Ctrl+C stops it).
#>
[CmdletBinding()]
param([switch]$Background, [switch]$NoQr)
. "$PSScriptRoot\common.ps1"

if (Test-Gateway) { Write-Ok "Local AI Studio is already running on port $ApiPort"; exit 0 }
if (-not (Test-Path $ComfyPy)) { Write-Fail 'ComfyUI runtime missing. Run .\scripts\setup.ps1 first.'; exit 1 }

$args2 = @('run', '--project', $BackendDir, 'python', '-m', 'studio.supervisor')
if ($NoQr -or $Background) { $args2 += '--no-qr' }
if ($Background) {
    $log = Join-Path $DataDir 'logs\supervisor.log'
    New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
    # Windows PowerShell 5.1 joins -ArgumentList items with spaces without quoting them, and the
    # repository path may contain spaces, so quote every item that needs it.
    $argLine = ($args2 | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
    Start-Process -FilePath 'uv' -ArgumentList $argLine -WorkingDirectory $BackendDir -WindowStyle Hidden `
        -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    for ($i = 0; $i -lt 60 -and -not (Test-Gateway); $i++) { Start-Sleep -Seconds 1 }
    if (Test-Gateway) { Write-Ok "Started in the background. Pair a device with: .\scripts\pair.ps1" }
    else { Write-Fail "Gateway did not start; see $log"; exit 1 }
} else {
    Invoke-Native -File 'uv' -Arguments $args2 -WorkDir $BackendDir
}
