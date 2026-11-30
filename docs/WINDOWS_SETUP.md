# Windows setup

The PC runs the server: a FastAPI gateway on port 8420, a GPU worker, and a private ComfyUI
inference engine that only listens on `127.0.0.1`. Phones talk to the gateway, never to ComfyUI.

## Requirements

| | Minimum | Tested |
|---|---|---|
| OS | Windows 10 22H2 (Windows 11 recommended) | Windows 11 Pro build 26300 |
| GPU | NVIDIA RTX, 12 GB VRAM | RTX 5080 16 GB (Blackwell, `sm_120`) |
| Driver | 580.00 or newer (CUDA 13 wheels) | 621.14 |
| RAM | 32 GB (image and the 5B video model) | 64 GB (needed for the 14B video model, which peaks at 46 GB) |
| Disk | 100 GB free recommended (all three models take 67.7 GB) | |
| Tools | `uv`, `git`, `ffmpeg` (setup prints the `winget` command for each one that's missing) | |

Nothing needs a CUDA Toolkit. The PyTorch wheels ship their own CUDA 13.0 runtime.

## Install

```powershell
git clone <your fork or the release zip> D:\LocalAIStudio
cd D:\LocalAIStudio
.\scripts\setup.ps1
```

`setup.ps1` is safe to re-run. It:

1. Checks the OS, GPU, driver, VRAM, RAM, free disk and long-path support.
2. Installs uv-managed Python and the backend environment (`backend/.venv`).
3. Installs the pinned ComfyUI (v0.46.0) with `torch 2.14.1+cu130` into `data\runtime\comfyui`.
   Versions come from `scripts/runtime.lock.json`.
4. Checks FFmpeg.
5. Creates or migrates the database (`data\studio.db`).
6. Offers each model, showing its size and license, and **asks before downloading**. Files are
   resumable and checked against SHA-256.
7. Runs a real CUDA matmul on the GPU to prove the stack works.
8. With `-ConfigureFirewall`, offers a firewall rule (see below).

Useful flags:

```powershell
.\scripts\setup.ps1 -SkipModels                                   # runtime only
.\scripts\setup.ps1 -Models z-image-turbo,wan2.2-ti2v-5b -Yes     # pick models, no prompts
```

Model IDs: `z-image-turbo`, `wan2.2-ti2v-5b`, `wan2.2-i2v-14b`. You can also download models from
the phone (Models tab), which shows the size and license and asks first.

Everything the app creates lives in `data\` (models, media, thumbnails, logs, database,
secrets). It is git-ignored. To put it elsewhere, copy `.env.example` to `.env` and set
`LAS_DATA_DIR`.

## Firewall (needed for phones on Wi-Fi)

Windows blocks inbound connections to port 8420 by default. To allow it **on Private networks
only**, run this once from an **Administrator** PowerShell; it asks before changing anything:

```powershell
.\scripts\setup.ps1 -SkipModels -ConfigureFirewall
```

Make sure your home Wi-Fi is set to *Private* in Settings → Network & internet. Public networks
stay blocked. The rule is named "Local AI Studio Gateway"; remove it with
`Remove-NetFirewallRule -DisplayName 'Local AI Studio Gateway'`.

## Run

```powershell
.\scripts\start.ps1               # foreground, shows a pairing QR code; Ctrl+C stops it
.\scripts\start.ps1 -Background   # hidden; logs in data\logs
.\scripts\stop.ps1
.\scripts\restart.ps1
.\scripts\doctor.ps1              # checks GPU, runtimes, services, firewall, models, disk
```

A supervisor process starts the gateway and the worker and restarts either one if it crashes.
The worker starts ComfyUI on demand and restarts it if it dies.

Logs: `data\logs\gateway.log`, `worker.log`, `comfyui.log`, `supervisor.log`. The phone can read
them too (Settings → Logs).

## Pair a phone

```powershell
.\scripts\pair.ps1
```

This prints the server address(es), an 8-character code (single use, valid for 5 minutes), and a QR code. In
the app, tap **Scan QR code**, or type the address and code. Each phone gets its own revocable
token (Settings → Paired devices).

### Away from home

Install [Tailscale](https://tailscale.com) on the PC and the phone, sign both into your
tailnet, and pair using the PC's `100.x.y.z` address. **Never port-forward 8420 to the
internet.**

## Sleep and power

While a job is queued or running, the worker asks Windows not to sleep
(`SetThreadExecutionState`, the same mechanism video players use). When the queue is empty it
releases the request, so your normal sleep settings apply again. The display can still turn
off. The power plan is never changed.

If the PC is asleep, the phone can't wake it. Either leave it awake while you want to use it,
or set sleep yourself in Settings → System → Power.

## GPU memory

- **Idle unload.** Models are unloaded after 10 idle minutes by default (change it in the app
  under Settings → Studio → Free GPU memory when idle). "Free GPU memory now" unloads immediately.
- **Out of memory.** If CUDA runs out of memory, the worker frees everything and retries the job
  once. If it fails again, the job fails with `out_of_memory` and a suggestion to use a smaller
  preset.
- **Other GPU apps.** Games, browsers with hardware acceleration and other AI tools share the
  16 GB. The app warns when free VRAM is low before a job starts.
- **Sysmem fallback (optional, your choice).** When VRAM is full, the NVIDIA driver can quietly
  spill into system RAM, which makes generation 30–60× slower (measured on an RTX 5080) instead of failing. The stall
  watchdog detects this and fails the job with `gpu_stalled`. If you'd rather get a fast
  out-of-memory error, you can set **NVIDIA Control Panel → Manage 3D settings → Program
  settings → python.exe → CUDA - Sysmem Fallback Policy → Prefer No Sysmem Fallback**. The app
  never changes this setting for you.

## Update

```powershell
.\scripts\update.ps1
```

It stops the server if it's running, runs `git pull --ff-only`, re-runs `setup.ps1 -SkipModels`
(which migrates the database), and starts the server again. Models and media are kept.

## Benchmarks

```powershell
.\scripts\benchmark.ps1                                   # every case, each from unloaded
.\scripts\benchmark.ps1 -Cases zimage-balanced -Warm      # one case, model kept loaded
```

Results go to `benchmarks\results.md` and `results.json`, with sample outputs in
`benchmarks\samples`. See [BENCHMARKS.md](BENCHMARKS.md).

## Uninstall

`.\scripts\stop.ps1`, remove the firewall rule if you added one, then delete the folder.
Everything, including models and media, is inside it (unless you set `LAS_DATA_DIR`).

If something goes wrong, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
