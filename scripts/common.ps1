# Shared helpers for Local AI Studio scripts. Dot-source: . "$PSScriptRoot\common.ps1"
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Script:RepoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Script:BackendDir = Join-Path $RepoRoot 'backend'
$Script:DataDir    = if ($env:LAS_DATA_DIR) { $env:LAS_DATA_DIR } else { Join-Path $RepoRoot 'data' }
$Script:ComfyDir   = Join-Path $DataDir 'runtime\comfyui'
$Script:ComfyPy    = Join-Path $ComfyDir '.venv\Scripts\python.exe'
$Script:PidFile    = Join-Path $DataDir 'runtime\studio.pid'
$Script:Lock       = Get-Content (Join-Path $PSScriptRoot 'runtime.lock.json') -Raw | ConvertFrom-Json
$Script:ApiPort    = if ($env:LAS_API_PORT) { [int]$env:LAS_API_PORT } else { 8420 }
$env:UV_LINK_MODE  = 'copy'
$env:PYTHONUTF8    = '1'

function Write-Step([string]$msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg)   { Write-Host "    [ok]   $msg" -ForegroundColor Green }
function Write-Warn2([string]$msg){ Write-Host "    [warn] $msg" -ForegroundColor Yellow }
function Write-Fail([string]$msg) { Write-Host "    [fail] $msg" -ForegroundColor Red }

function Test-Command([string]$name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Invoke-Native {
    # Runs a native command, streams its output, and throws on a non-zero exit code.
    param([Parameter(Mandatory)][string]$File, [string[]]$Arguments = @(), [string]$WorkDir = $RepoRoot)
    Push-Location $WorkDir
    try {
        & $File @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
    } finally { Pop-Location }
}

function Invoke-Backend {
    # Runs a Python module inside the backend environment: Invoke-Backend -m studio.model_manager list
    Invoke-Native -File 'uv' -Arguments (@('run', '--project', $BackendDir, 'python') + $args) -WorkDir $BackendDir
}

function Get-GpuInfo {
    if (-not (Test-Command 'nvidia-smi')) { return $null }
    $line = & nvidia-smi --query-gpu=name,memory.total,driver_version,compute_cap --format=csv,noheader,nounits 2>$null |
        Select-Object -First 1
    if (-not $line) { return $null }
    $p = $line.Split(',') | ForEach-Object { $_.Trim() }
    [pscustomobject]@{ Name = $p[0]; VramMB = [int]$p[1]; Driver = $p[2]; ComputeCap = $p[3] }
}

function Get-StudioPids {
    if (-not (Test-Path $PidFile)) { return $null }
    try { Get-Content $PidFile -Raw | ConvertFrom-Json } catch { $null }
}

function Test-Gateway {
    try { (Invoke-RestMethod "http://127.0.0.1:$ApiPort/api/v1/health" -TimeoutSec 3).status -eq 'ok' } catch { $false }
}
