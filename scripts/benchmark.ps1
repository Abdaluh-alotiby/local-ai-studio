<#
.SYNOPSIS
  Runs real GPU benchmarks and writes benchmarks\results.json and results.md.
.EXAMPLE
  .\scripts\benchmark.ps1                       # default set
  .\scripts\benchmark.ps1 -Cases zimage-balanced,wan5b-i2v-draft -Warm
#>
[CmdletBinding()]
param(
    [string[]]$Cases = @('zimage-draft', 'zimage-balanced', 'zimage-high', 'zimage-ultra', 'zimage-i2i',
                         'wan5b-i2v-draft', 'wan5b-i2v-balanced', 'wan14b-i2v-draft', 'wan14b-i2v-balanced'),
    [switch]$Warm
)
. "$PSScriptRoot\common.ps1"
if (Test-Gateway) { Write-Warn2 'The studio is running; benchmarks share the GPU with it. Stop it for clean numbers.' }
$a = @('-m', 'studio.bench')
foreach ($c in $Cases) { $a += @('--case', $c) }
if ($Warm) { $a += '--warm' }
Invoke-Backend @a
Write-Ok "Results: $(Join-Path $RepoRoot 'benchmarks\results.md')"
