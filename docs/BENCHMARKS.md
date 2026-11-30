# Benchmarks

Every speed and memory number this project publishes comes from a real run of
`python -m studio.bench` on the PC. Nothing is estimated. The raw table is generated into
[`benchmarks/results.md`](../benchmarks/results.md), with full per-stage timings and telemetry in
`benchmarks/results.json` and every output in `benchmarks/samples/`.

## Machine

RTX 5080 16 GB (driver 621.14, CUDA driver 13.5, 360 W limit), Intel Core Ultra 7 265K, 64 GB
DDR5, Windows 11 Pro build 26300, `torch 2.14.1+cu130`, ComfyUI v0.46.0.

## Summary

"Unloaded" means every model was freed from VRAM first; the weights may still be in the Windows
file cache. "Warm" means the model was already in VRAM.

| Model | Preset | Output | Unloaded total | Warm total | Peak VRAM | Peak system RAM |
|---|---|---|---|---|---|---|
| Z-Image Turbo | draft | 768×768, 6 steps | 4.9 s | 2.6 s | 15.9 GB | 33 GB |
| Z-Image Turbo | balanced | 1024×1024, 8 steps | 7.5 s | 8.0 s | 15.9 GB | 34 GB |
| Z-Image Turbo | high | 1280×1280, 10 steps | 13.3 s | 11.3 s | 15.6 GB | 34 GB |
| Z-Image Turbo | ultra | 1536×1536, 12 steps | 22.3 s | 20.3 s | 15.4 GB | 35 GB |
| Z-Image Turbo | image-to-image | 1024×1024, 8 steps | 8.1 s | 11.5 s | 15.8 GB | 35 GB |
| Wan 2.2 TI2V 5B | draft | 832×480, 49 frames, 12 steps | 23.9 s | 21.3 s | 15.9 GB | 27 GB |
| Wan 2.2 TI2V 5B | balanced | 1280×704, 73 frames, 20 steps | 132.3 s | 129.4 s | 14.3 GB | 32 GB |
| Wan 2.2 I2V 14B | draft | 640×368, 49 frames, 4 steps | 28.6 s | not measured | 15.8 GB | 34 GB |
| Wan 2.2 I2V 14B | balanced | 832×480, 81 frames, 4 steps | 68.4 s | not measured | 13.9 GB | 46 GB |

Reading the numbers:

- **The first run after a reboot is slower.** The very first Z-Image run took 30.0 s instead of
  7.5 s because the 18 GB of weights had to come off the disk. Later "unloaded" runs read them
  from the Windows file cache.
- **Peak VRAM is device-wide.** NVML can't attribute VRAM to a process on Windows, so the figure
  includes the desktop and other apps (2.5–2.8 GB idle on this machine). ComfyUI also keeps a
  cache, so "peak" is close to the card's 16.3 GB on most runs. That's expected, and not a sign
  of running out.
- **Warm isn't always faster.** With the model resident, less VRAM is left for activations, so
  ComfyUI offloads more. The image-to-image warm run (11.5 s) followed a text-to-image run in the
  same process.
- **The 14B model needs 64 GB of RAM.** Its two 14.3 GB experts take turns in VRAM and wait in
  system RAM; balanced peaked at 46 GB.
- **Draft 14B is within 0.5 GB of full VRAM.** Another GPU-heavy app can push it into the
  driver's system-memory fallback, which the stall watchdog then reports as `gpu_stalled`.

## Running them

```powershell
.\scripts\benchmark.ps1                                   # every case, from unloaded
.\scripts\benchmark.ps1 -Cases zimage-balanced,wan5b-i2v-draft -Warm
```

Cases: `zimage-draft`, `zimage-balanced`, `zimage-high`, `zimage-ultra`, `zimage-i2i`,
`wan5b-i2v-draft`, `wan5b-i2v-balanced`, `wan14b-i2v-draft`, `wan14b-i2v-balanced`.

The benchmark uses the same inference provider and server-owned templates as the app, but calls
them directly, bypassing the job queue. Every run gets a fresh seed so ComfyUI's output cache can't
fake a result. For each case it records:

- total time, and time in each stage (loading the model, encoding, generating, decoding),
  taken from ComfyUI's execution events;
- peak VRAM against the idle baseline;
- peak system RAM and ComfyUI resident memory;
- peak power and temperature;
- for videos, the real frame count, fps and codec (via `ffprobe`).

New results are appended to `results.json`, and `results.md` is regenerated. Close other
GPU-heavy apps first, and don't use the PC during a run.

## End-to-end checks

`python -m studio.e2e` goes through the public API instead: it pairs, creates jobs, follows the
WebSocket, and checks the results: text-to-image, image-to-image, both image-to-video models
(progress, previews, dimensions, frame counts, HTTP range streaming), cancellation, model
switching, idle unload, CUDA out-of-memory recovery (including another app grabbing VRAM
mid-job), and recovery from a ComfyUI crash followed by a retry. It writes
`benchmarks/e2e-report.json`. `python -m studio.api_sweep` calls every endpoint, including the
error cases, and checks each status code and error code.
