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
| Qwen-Image 2.1 | balanced | 1328×1328, 25 steps | 20.6 s | 16.1 s | 15.9 GB | 32 GB |
| Ming-Image 0.2 | balanced | 1536×1536, 12 steps | 19.5 s | 8.6 s | 15.8 GB | 37 GB |
| Ming-Image 0.2 | high | 2048×2048, 12 steps | 24.8 s | not measured | 15.7 GB | 37 GB |
| MiniMax H3-Image | balanced | 1536×1536, 6 steps | 17.0 s | 3.7 s | 15.8 GB | 44 GB |
| MiniMax H3-Image | high | 2048×2048, 6 steps | 16.0 s | not measured | 15.8 GB | 44 GB |

The three large image models were also given a poster prompt with three lines of text
(`qwen21-text`, `ming-text`, `h3img-text`): all three spelled every word correctly, in
20.7 s, 16.8 s and 14.3 s from unloaded.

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
- **H3-Image is the fastest large image model once loaded, and the most RAM-hungry.** Its
  Qwen3-VL 32B text encoder waits in system RAM (ComfyUI held 15 GB; the system peaked at 44 GB),
  so on a 32 GB PC it would page. Ming-Image's unloaded time is mostly its 19.5 GB text encoder
  (6 to 9 s); once loaded, a 1536×1536 picture takes 7 s.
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

## Film director: scenes (1) against shots (2)

One story (a detective, a courier, a letter handed over, read and burned; 30 s, 6 shots, "fast" LTX-2.5,
"balanced" size), the same character and place pictures, on the RTX 5080. Director 2 ran twice: before and after
each shot size spelled out what fills the frame (`studio.director.FRAMING`). Scores are from one fixed
checker prompt (Qwen3-VL 8B, the film director's own model) applied to every film's final frames and clips
afterwards; 1-5, 3 = acceptable. Measured, not estimated; a single story, so treat small differences as noise.

| | Director 1 | Director 2 (first) | Director 2 (framing) |
|---|---|---|---|
| Wall time (s) | 1030 | 980 | 920 |
| GPU time (s) | 568 (incl. 47 drawing the cast) | 744 | 837 |
| Planning (s) | 65 | 145 | 152 |
| Clips filmed again by the checks | - | 3 | 1 |
| Frames facing the room's other side | 0 | 3 | 2 |
| Frame-to-frame difference (dhash bits of 64) | 25.8 | 32.4 | 27.4 |
| Identity / place / same people | 5 / 5 / 5 | 5 / 5 / 5 | 5 / 5 / 5 |
| Frame matches its description | 4.67 | 3.0 | 3.33 |
| Action carried out | 4.33 | 4.33 | 4.5 |
| Clips judged idle or repetitive | 1 | 0 | 0 |

What the numbers do and do not say:

* Identity and place were 5 for every frame of every film: the checker cannot tell these films apart there, so
  it shows no gain and no loss.
* "Matches its description" is lower for director 2 because its descriptions are far stricter (lens, angle,
  screen side, what each hand holds). The checker's notes name what the frame model does not follow: the
  requested screen side ("framed to the left, looking right") almost never, high and low angles often not.
* Seen side by side, director 2 with the framing words is the first to have a real close-up, an over-the-
  shoulder shot, the letter being set alight on screen and shots from the other side of the room; director 1's
  frames are all medium-wide from one direction.
* The checker's "repetitive" flag contradicted itself (true next to action 5 and "problems: none"), so it only
  rejects a clip together with an incomplete action. Motion floors (0.6, wide shots 0.4) come from these 18
  clips (0.46-1.82).

Not done: depth, pose or segmentation guidance (no such ComfyUI nodes are installed), and LTX last-frame
guides (`LTXVAddGuide`) for continuous shots, which start from the previous clip's last frame instead.
