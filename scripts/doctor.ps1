<#
.SYNOPSIS
  Diagnoses a Local AI Studio installation and prints what is wrong and how to fix it.
#>
[CmdletBinding()]
param()
. "$PSScriptRoot\common.ps1"
$ErrorActionPreference = 'Continue'
$problems = 0

Write-Step 'GPU'
$gpu = Get-GpuInfo
if ($gpu) { Write-Ok "$($gpu.Name) | $($gpu.VramMB) MB | driver $($gpu.Driver) | sm_$($gpu.ComputeCap.Replace('.',''))" }
else { Write-Fail 'nvidia-smi not found'; $problems++ }

Write-Step 'Runtimes'
foreach ($t in 'uv', 'git', 'ffmpeg', 'ffprobe') { if (Test-Command $t) { Write-Ok $t } else { Write-Fail "$t missing"; $problems++ } }
if (Test-Path $ComfyPy) {
    $torch = & $ComfyPy -c "import torch;print(torch.__version__, torch.version.cuda, torch.cuda.is_available(), 'sm_120' in torch.cuda.get_arch_list())" 2>&1
    if ($torch -match 'True True$') { Write-Ok "ComfyUI torch: $torch" } else { Write-Fail "ComfyUI torch problem: $torch"; $problems++ }
    Write-Ok ("ComfyUI " + (& git -C $ComfyDir describe --tags 2>$null))
} else { Write-Fail 'ComfyUI runtime missing (run setup.ps1)'; $problems++ }

Write-Step 'Services'
if (Test-Gateway) {
    Write-Ok "gateway responding on port $ApiPort"
    try { $null = Invoke-RestMethod 'http://127.0.0.1:8188/system_stats' -TimeoutSec 3; Write-Ok 'ComfyUI responding on 127.0.0.1:8188 (loopback only)' }
    catch { Write-Warn2 'ComfyUI not responding (the worker restarts it automatically)' }
} else { Write-Warn2 'gateway not running (start with .\scripts\start.ps1)' }
$listen = Get-NetTCPConnection -LocalPort 8188 -State Listen -ErrorAction SilentlyContinue
if ($listen | Where-Object { $_.LocalAddress -notin '127.0.0.1', '::1' }) { Write-Fail 'ComfyUI is listening on a non-loopback address!'; $problems++ }

Write-Step 'Models and storage'
Invoke-Backend -m studio.model_manager list
$drive = (Get-Item $DataDir).PSDrive
Write-Ok ("{0:N1} GB free on {1}:" -f ($drive.Free / 1GB), $drive.Name)

Write-Step 'Firewall'
$rule = Get-NetFirewallRule -DisplayName 'Local AI Studio Gateway' -ErrorAction SilentlyContinue
if ($rule) { Write-Ok "rule present (profile: $($rule.Profile))" } else { Write-Warn2 'no firewall rule; phones on Wi-Fi may be blocked (setup.ps1 -ConfigureFirewall)' }

Write-Step 'Recent errors'
foreach ($log in 'worker', 'gateway') {
    $p = Join-Path $DataDir "logs\$log.log"
    if (Test-Path $p) { Get-Content $p -Tail 400 | Select-String -Pattern 'ERROR|Traceback' | Select-Object -Last 5 | ForEach-Object { Write-Warn2 "${log}: $($_.Line)" } }
}

if ($problems) { Write-Host "`n$problems problem(s) found." -ForegroundColor Red; exit 1 }
Write-Host "`nNo blocking problems found." -ForegroundColor Green
