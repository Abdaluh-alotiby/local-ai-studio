# Troubleshooting

Start with the doctor. It checks the GPU, driver, disk, runtime, models, ports, firewall and
recent errors:

```powershell
.\scripts\doctor.ps1
```

Logs are in `data\logs\`: `gateway.log` (API), `worker.log` (jobs), `comfyui.log` (inference),
`supervisor.log`, `model-download.log`. `GET /api/v1/system/logs` returns the tail of each with
secrets redacted.

## Generation is suddenly very slow, or the app says "GPU stalled"

**Cause**: another application took GPU memory while a job was running. On Windows the NVIDIA
driver doesn't fail with "out of memory" by default. It quietly moves GPU memory into system RAM
("sysmem fallback"), and every step becomes 30–60× slower. Measured on an RTX 5080: Z-Image steps
went from 1.6 s to 105 s.

**What the studio does**: the worker notices that a step takes far longer than the previous ones.
It stops the job, frees GPU memory and runs the job again once, planned around the memory that's
actually free. You'll see a `gpu_stalled` warning. If it stalls a second time, the job fails with
advice.

**What you can do**:
- Close games, GPU-accelerated video, other AI tools and browser tabs playing video before long
  video jobs.
- Use a lower preset, resolution or frame count.
- Optional, system-wide, and affects every application: NVIDIA Control Panel → Manage 3D Settings →
  "CUDA - Sysmem Fallback Policy" → "Prefer No Sysmem Fallback". Stalls then become real
  out-of-memory errors, which the studio recovers from the same way. Setup never changes this for you.

## "Only N MB of GPU memory is free" warning

Other processes are holding VRAM before the job starts. The job still runs. ComfyUI offloads part
of the model to system RAM, which is slower but stable. Measured: Z-Image balanced took 27.7 s
with 300 MB free instead of 8 s.

## out_of_memory error

The GPU ran out of memory twice, even after unloading every model. Lower the resolution, frames
or preset. For Wan 2.2 14B, the Draft preset (640×368, 49 frames) uses the least memory.

## The phone can't connect

1. On the PC: `Invoke-RestMethod http://127.0.0.1:8420/api/v1/health` should return `ok`.
2. Same Wi-Fi? The phone must reach the PC's LAN address shown by `.\scripts\pair.ps1`.
3. Windows Firewall: the API needs an inbound rule for TCP 8420 on the **Private** profile.
   `.\scripts\setup.ps1 -ConfigureFirewall` adds it after asking (administrator required). Make
   sure your home network is set to *Private*, not *Public*.
4. Away from home: install Tailscale on both devices. The pairing QR lists the Tailscale address
   first.
5. "Paired device revoked" or 401: pair again with `.\scripts\pair.ps1`.
6. iPhone: Settings → Privacy & Security → **Local Network** → Local AI Studio must be on. iOS
   asks once; if it was denied, the app can't reach any LAN address.
7. iPhone, app won't open at all: a sideloaded app signed with a free Apple ID expires after 7
   days. Re-sign and reinstall the same IPA ([IOS_SIDELOADING.md](IOS_SIDELOADING.md)); your
   pairing and media are kept.
8. Is the PC asleep? The server keeps Windows awake only while jobs are queued, and a sleeping PC
   can't be woken from the phone.

## The studio won't start

- `Gateway did not start`: read `data\logs\supervisor.log.err` and `gateway.log`. Port 8420 in
  use? Set `LAS_API_PORT` in `.env`.
- `ComfyUI runtime missing`: run `.\scripts\setup.ps1 -SkipModels`.
- ComfyUI exits immediately: read `data\logs\comfyui.log`. Driver older than 580? Update it.

## Model download problems

- Downloads resume automatically. Run the same command again, or press Resume in the app.
- `hash mismatch`: the file is renamed `*.corrupt` and downloaded again. If it keeps happening,
  check the disk (`chkdsk`) and RAM.
- `401/403`: the model is gated. These models aren't gated, so check the network or proxy.
- Not enough disk: the studio keeps a 50 GB safety margin (`LAS_DISK_SAFETY_MARGIN_GB`).

## ComfyUI crashed during a job

The worker restarts ComfyUI automatically. The affected job is marked **interrupted**, and you can
retry it from the app. Repeated crashes are logged in `worker.log` with a restart count.

## Windows PowerShell 5.1 quirks (for contributors)

- `Set-Content -Encoding utf8` writes a BOM, which breaks `pyproject.toml`. Write files with
  `[IO.File]::WriteAllText($p, $t, (New-Object Text.UTF8Encoding $false))`.
- `Start-Process -ArgumentList` doesn't quote items, so paths with spaces must be quoted manually
  (see `scripts/start.ps1`).
- Passing `python -c "..."` from PowerShell strips the inner double quotes. Use a script file.
