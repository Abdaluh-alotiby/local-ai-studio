<#
.SYNOPSIS
  Installs or repairs Local AI Studio on Windows. Safe to re-run (idempotent).

.DESCRIPTION
  1. Checks Windows, the NVIDIA GPU, driver, VRAM, RAM and free disk space.
  2. Installs uv-managed Python and the backend environment.
  3. Installs the pinned ComfyUI runtime with CUDA PyTorch (Blackwell sm_120 capable).
  4. Verifies FFmpeg (offers the winget command if missing).
  5. Initializes or migrates the database.
  6. Optionally downloads models (asks first; shows sizes and licenses).
  7. Verifies real CUDA execution on the GPU.
  8. Optionally adds a Windows Firewall rule for the gateway (private networks only, asks first).

.EXAMPLE
  .\scripts\setup.ps1
  .\scripts\setup.ps1 -Models z-image-turbo,wan2.2-ti2v-5b -Yes
  .\scripts\setup.ps1 -SkipModels
#>
[CmdletBinding()]
param(
    [string[]]$Models,
    [switch]$SkipModels,
    [switch]$Yes,
    [switch]$ConfigureFirewall
)
. "$PSScriptRoot\common.ps1"

Write-Host "Local AI Studio setup" -ForegroundColor White
Write-Host "Repository: $RepoRoot`nData:       $DataDir`n"

# 1. System checks ---------------------------------------------------------------------------------
Write-Step 'Checking system'
$os = Get-CimInstance Win32_OperatingSystem
if ([int]$os.BuildNumber -lt 22000) { Write-Warn2 "Windows build $($os.BuildNumber): Windows 11 is recommended" }
else { Write-Ok "$($os.Caption) build $($os.BuildNumber)" }

$gpu = Get-GpuInfo
if (-not $gpu) { Write-Fail 'No NVIDIA GPU detected (nvidia-smi not found). Install the NVIDIA driver first.'; exit 1 }
Write-Ok "$($gpu.Name), $($gpu.VramMB) MB VRAM, driver $($gpu.Driver), compute capability $($gpu.ComputeCap)"
if ([version]$gpu.Driver -lt [version]$Lock.min_driver) {
    Write-Fail "Driver $($gpu.Driver) is older than $($Lock.min_driver), which CUDA 13 wheels need. Update the NVIDIA driver."
    exit 1
}
if ($gpu.VramMB -lt $Lock.min_vram_mb) { Write-Warn2 "Less than $($Lock.min_vram_mb) MB VRAM: video models may not run" }

$ramGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 1)
if ($ramGB -lt 32) { Write-Warn2 "$ramGB GB RAM: 64 GB is recommended for the 14B video model" } else { Write-Ok "$ramGB GB RAM" }

New-Item -ItemType Directory -Force $DataDir | Out-Null
$drive = (Get-Item $DataDir).PSDrive
$freeGB = [math]::Round($drive.Free / 1GB, 1)
if ($freeGB -lt $Lock.min_free_disk_gb) { Write-Warn2 "Only $freeGB GB free on ${drive}: (models need 20-70 GB)" }
else { Write-Ok "$freeGB GB free on ${drive}:" }
$longPaths = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -ErrorAction SilentlyContinue).LongPathsEnabled
if ($longPaths -ne 1) { Write-Warn2 'Windows long path support is off. Keep the repo in a short path, or enable LongPathsEnabled.' }

# 2. Tooling ----------------------------------------------------------------------------------------
Write-Step 'Checking tools'
foreach ($tool in 'git', 'uv') {
    if (-not (Test-Command $tool)) {
        $hint = if ($tool -eq 'uv') { 'winget install --id astral-sh.uv' } else { 'winget install --id Git.Git' }
        Write-Fail "$tool is not installed. Install it with:  $hint"; exit 1
    }
    Write-Ok "$tool found"
}
if (-not (Test-Command 'ffmpeg') -or -not (Test-Command 'ffprobe')) {
    Write-Fail 'FFmpeg is not installed. Install it with:  winget install --id Gyan.FFmpeg   then re-run setup.'
    exit 1
}
$nvenc = (& ffmpeg -hide_banner -encoders 2>&1 | Out-String) -match 'h264_nvenc'
Write-Ok ("FFmpeg found" + $(if ($nvenc) { ' (NVENC available)' } else { ' (no NVENC; CPU encoding will be used)' }))

# 3. Backend environment ----------------------------------------------------------------------------
Write-Step 'Installing backend environment'
Invoke-Native -File 'uv' -Arguments @('python', 'install', $Lock.python)
Invoke-Native -File 'uv' -Arguments @('sync', '--python', $Lock.python) -WorkDir $BackendDir
Write-Ok 'backend environment ready'

# 4. ComfyUI runtime --------------------------------------------------------------------------------
Write-Step "Installing ComfyUI $($Lock.comfyui.tag) runtime"
if (-not (Test-Path (Join-Path $ComfyDir '.git'))) {
    New-Item -ItemType Directory -Force (Split-Path $ComfyDir) | Out-Null
    Invoke-Native -File 'git' -Arguments @('clone', '--depth', '1', '--branch', $Lock.comfyui.tag, $Lock.comfyui.repo, $ComfyDir)
} else {
    $current = (& git -C $ComfyDir describe --tags 2>$null)
    if ($current -ne $Lock.comfyui.tag) {
        Write-Host "    switching ComfyUI $current -> $($Lock.comfyui.tag)"
        Invoke-Native -File 'git' -Arguments @('-C', $ComfyDir, 'fetch', '--depth', '1', 'origin', "tag", $Lock.comfyui.tag)
        Invoke-Native -File 'git' -Arguments @('-C', $ComfyDir, 'checkout', $Lock.comfyui.tag)
    }
}
if (-not (Test-Path $ComfyPy)) {
    Invoke-Native -File 'uv' -Arguments @('venv', '.venv', '--python', $Lock.python) -WorkDir $ComfyDir
}
$pipArgs = @('pip', 'install', '--python', $ComfyPy, '-r', 'requirements.txt') + $Lock.torch.packages +
           @('--extra-index-url', $Lock.torch.index_url, '--index-strategy', 'unsafe-best-match')
Invoke-Native -File 'uv' -Arguments $pipArgs -WorkDir $ComfyDir
Write-Ok 'ComfyUI runtime installed'

# 5. CUDA verification ------------------------------------------------------------------------------
Write-Step 'Verifying CUDA on the GPU'
$check = @'
import torch, sys
assert torch.cuda.is_available(), "CUDA not available"
cap = torch.cuda.get_device_capability(0)
arch = f"sm_{cap[0]}{cap[1]}"
assert arch in torch.cuda.get_arch_list(), f"{arch} missing from {torch.cuda.get_arch_list()}"
x = torch.randn(2048, 2048, device="cuda", dtype=torch.bfloat16)
y = (x @ x).float().sum().item()
print(f"torch {torch.__version__} CUDA {torch.version.cuda} on {torch.cuda.get_device_name(0)} ({arch}) bf16 matmul ok")
'@
$out = $check | & $ComfyPy -
if ($LASTEXITCODE -ne 0) { Write-Fail 'CUDA check failed'; exit 1 }
Write-Ok $out

# 6. Database ---------------------------------------------------------------------------------------
Write-Step 'Initializing database'
Invoke-Backend -c "from studio.db import init_db; init_db(); print('database at head revision')"

# 7. Models -----------------------------------------------------------------------------------------
if (-not $SkipModels) {
    Write-Step 'Models'
    Invoke-Backend -m studio.model_manager list
    if (-not $Models) {
        Write-Host "`nModels to download (comma-separated IDs, Enter to skip):" -NoNewline
        $answer = Read-Host ' '
        $Models = $answer.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }
    }
    if ($Models) {
        $dlArgs = @('-m', 'studio.model_manager', 'download') + $Models
        if ($Yes) { $dlArgs += '--yes' }
        Invoke-Backend @dlArgs
    }
}

# 8. Firewall ---------------------------------------------------------------------------------------
if ($ConfigureFirewall) {
    Write-Step "Windows Firewall rule for TCP $ApiPort (Private profile only)"
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $isAdmin) { Write-Warn2 'Run this script as Administrator to create the firewall rule.' }
    elseif (Get-NetFirewallRule -DisplayName 'Local AI Studio Gateway' -ErrorAction SilentlyContinue) { Write-Ok 'rule already exists' }
    else {
        $confirm = if ($Yes) { 'y' } else { Read-Host "Allow inbound TCP $ApiPort on Private networks? [y/N]" }
        if ($confirm -eq 'y') {
            New-NetFirewallRule -DisplayName 'Local AI Studio Gateway' -Direction Inbound -Protocol TCP -LocalPort $ApiPort `
                -Profile Private -Action Allow | Out-Null
            Write-Ok 'firewall rule created (Private profile only; ComfyUI port stays closed)'
        }
    }
}

Write-Host "`nSetup complete. Start the server with:  .\scripts\start.ps1" -ForegroundColor Green
