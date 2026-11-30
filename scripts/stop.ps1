<#
.SYNOPSIS
  Stops the Local AI Studio supervisor, gateway, worker and ComfyUI.
#>
[CmdletBinding()]
param()
. "$PSScriptRoot\common.ps1"

$pids = Get-StudioPids
if (-not $pids) { Write-Ok 'Local AI Studio is not running'; exit 0 }
foreach ($name in 'supervisor', 'gateway', 'worker') {
    $procId = $pids.PSObject.Properties[$name].Value
    if ($procId -and (Get-Process -Id $procId -ErrorAction SilentlyContinue)) {
        # /T stops the whole tree (the worker's ComfyUI child included).
        & taskkill /PID $procId /T /F | Out-Null
        Write-Ok "stopped $name (pid $procId)"
    }
}
Remove-Item $PidFile -ErrorAction SilentlyContinue
Write-Ok 'Local AI Studio stopped'
