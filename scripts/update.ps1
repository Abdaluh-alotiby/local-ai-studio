<#
.SYNOPSIS
  Updates Local AI Studio: pulls the repository, re-syncs dependencies, applies database
  migrations and moves ComfyUI to the pinned version. Models and media are untouched.
#>
[CmdletBinding()]
param([switch]$NoPull)
. "$PSScriptRoot\common.ps1"

$wasRunning = Test-Gateway
if ($wasRunning) { & "$PSScriptRoot\stop.ps1" }
if (-not $NoPull) {
    Write-Step 'Pulling repository'
    Invoke-Native -File 'git' -Arguments @('-C', $RepoRoot, 'pull', '--ff-only')
}
& "$PSScriptRoot\setup.ps1" -SkipModels
if ($wasRunning) { & "$PSScriptRoot\start.ps1" -Background }
