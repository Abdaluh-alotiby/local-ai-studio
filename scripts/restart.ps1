<#
.SYNOPSIS
  Restarts Local AI Studio in the background. Queued jobs are preserved; a job that was running
  is marked interrupted and can be retried.
#>
[CmdletBinding()]
param()
& "$PSScriptRoot\stop.ps1"
& "$PSScriptRoot\start.ps1" -Background
