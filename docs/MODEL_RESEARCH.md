# Model research and selection

Date: 2026-11-29. Hardware: NVIDIA GeForce RTX 5080 (16 GB GDDR7, Blackwell, compute capability
12.0 / `sm_120`), Intel Core Ultra 7 265K, 64 GB DDR5, Windows 11 Pro build 26300, NVIDIA driver
621.14 (CUDA driver API 13.5).

Everything in this document was checked against a primary source on the date above: the Hugging
Face API (repository, revision, file sizes, SHA-256, license field), the PyTorch wheel index, and
the running ComfyUI's own node definitions. Measured speed and memory numbers are **not** in this
file. They are in [`benchmarks/results.md`](../benchmarks/results.md) and are only filled in by
real runs.

## LTX 2.3 distilled FP8 — 2026-12-07

The catalog entry uses a single-stage ComfyUI workflow for text-to-video, image-to-video,
and source-guided video edits. The registry pins 38,979,586,280 bytes in two artifacts.
The checkpoint uses the [LTX-2 Community License](https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2).

| File | Source revision | Bytes |
| --- | --- | ---: |
| `ltx-2.3-22b-distilled-fp8.safetensors` | [Lightricks/LTX-2.3-fp8](https://huggingface.co/Lightricks/LTX-2.3-fp8/commit/1d756cd27fa11c0896c4dfee093cd1bf36c7f7a1) | 29,531,884,062 |
| `gemma_3_12B_it_fp4_mixed.safetensors` | [Comfy-Org/ltx-2](https://huggingface.co/Comfy-Org/ltx-2/commit/fff639871e076110fc09c4cc43353c82a1b15ef1) | 9,447,702,218 |

Registry and template binding tests passed. The downloader attempt stopped before receiving
bytes because the execution environment could not resolve Hugging Face. Both artifacts remain
missing and local SHA-256 and GPU inference are pending. Benchmark cases are
`ltx23-t2v-draft` and `ltx23-t2v-balanced`.

## 1. CUDA and runtime compatibility (verified)

| Check | Result |
|---|---|
| Driver | 621.14, CUDA driver API 13.5 |
| PyTorch wheels for Windows, Python 3.13 | `cu130`: up to 2.14.1. `cu132`: up to 2.15.0. `cu128`: up to 2.11.0 |
| Selected | `torch 2.14.1+cu130`, `torchvision 0.29.1+cu130` |
| `torch.cuda.get_arch_list()` | `sm_75, sm_80, sm_86, sm_90, sm_100, sm_120` (includes Blackwell consumer `sm_120`) |
| Real GPU execution | 4096×4096 BF16 matmul on `cuda:0 NVIDIA GeForce RTX 5080` succeeded |
| ComfyUI | v0.46.0 (latest release), reports `cuda:0 NVIDIA GeForce RTX 5080 : cudaMallocAsync` |
| torchaudio | No 2.14 `cu130` Windows wheel exists (newest is 2.11). Not required by ComfyUI, so not installed |
| Installed CUDA Toolkit 12.6 (`nvcc`) | Not used. The wheels ship their own CUDA 13.0 runtime. A 12.6 toolkit cannot build `sm_120` kernels, so source-built extensions are avoided |

Why `cu130` 2.14.1 rather than `cu132` 2.15.0: 2.14.1 is a patch release that the existing
ComfyUI ecosystem already uses, and nothing in the selected workflows needs 2.15. Attention
kernels: ComfyUI uses PyTorch SDPA by default, which needs no extra compiled extensions on
`sm_120`. SageAttention and FlashAttention builds are optional and will only be enabled after a
benchmark shows a gain (see `docs/DECISIONS.md`).

## 2. Selected models

All three are Apache-2.0, ungated, and pinned to an exact repository revision. Every file is
verified by SHA-256 after download (`models/registry.yaml`).

### Image: Z-Image Turbo (default image model)

| | |
|---|---|
| Upstream | `Tongyi-MAI/Z-Image-Turbo` (6B parameters, distilled, 8 steps) |
| Files from | `Comfy-Org/z_image_turbo` @ `6fc90a3b1b653e935a0d175e260736de25b84df5` |
| Diffusion model | `z_image_turbo_bf16.safetensors`, 12.31 GB, **BF16** |
| Text encoder | `qwen_3_4b_fp8_mixed.safetensors`, 5.63 GB, **FP8 mixed** |
| VAE | `ae.safetensors`, 0.34 GB |
| Total download | **18.28 GB** |
| License | Apache-2.0 |
| Tasks implemented | text-to-image, image-to-image |
| Workflow | `workflows/z_image_t2i.json`, `z_image_i2i.json` (from the official ComfyUI template `image_z_image_turbo`) |

Why: it is the most consistently recommended open model for 16 GB cards, the license is
permissive, and ComfyUI supports it natively. It needs no custom nodes. The BF16 weights
(12.3 GB) fit in VRAM once the text encoder has been offloaded after encoding. Smaller
`int8_convrot` (5.8 GB) and `nvfp4` (4.2 GB) variants exist and are candidates for a faster preset
after benchmarking.

Not selected, and why:
- **FLUX.2 [dev]** (`Comfy-Org/flux2-dev`): license "other" (FLUX non-commercial), and much larger.
- **Qwen-Image / Qwen-Image-Edit** (Apache-2.0): about 20B parameters, so 16 GB needs FP8 or 4-bit
  plus offloading. It's the planned **editing** model (P1). It's not the default because of speed.
- **Krea 2 Turbo**: community license with seat limits.
- **SDXL**: older, and lower prompt adherence. Kept as a possible low-VRAM LoRA fallback.
- **SD 3.5 Large**: already in your Hugging Face cache, but its license is the Stability Community
  License, and it's larger and slower than Z-Image Turbo.

### Video, quality: Wan 2.2 I2V A14B (FP8) with lightx2v 4-step LoRAs (default video model)

| | |
|---|---|
| Upstream | `Wan-AI/Wan2.2-I2V-A14B` (two 14B experts: high-noise and low-noise) |
| Files from | `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` @ `5df3a4a3ed0628002308022198249dbbbd045d09` |
| High-noise expert | `wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors`, 14.29 GB, **FP8 scaled** |
| Low-noise expert | `wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors`, 14.29 GB, **FP8 scaled** |
| 4-step LoRAs | `wan2.2_i2v_lightx2v_4steps_lora_v1_{high,low}_noise.safetensors`, 1.23 GB each |
| Text encoder | `umt5_xxl_fp8_e4m3fn_scaled.safetensors`, 6.74 GB, **FP8** (shared with the 5B model) |
| VAE | `wan_2.1_vae.safetensors`, 0.25 GB |
| Total download | **38.0 GB** (31.3 GB beyond the shared encoder) |
| License | Apache-2.0 |
| Native output | 16 fps. 832×480 (balanced) up to 1280×720. 81 frames ≈ 5 s |
| Workflow | `workflows/wan22_i2v_14b.json` (from the official template `video_wan2_2_14B_i2v`, 4-step path) |

Why: the strongest open image-to-video option that is realistic on 16 GB. It has good motion,
temporal consistency and identity preservation. Each expert is 14.3 GB in FP8, so they can't both
sit in VRAM. ComfyUI loads the high-noise expert for the first half of the steps, then swaps in
the low-noise one, using system RAM (64 GB) as the staging area.

Measured on the RTX 5080 (all files downloaded and SHA-256 verified; see `docs/BENCHMARKS.md`):

| Preset | Output | Total (from unloaded) | Sampling | Peak VRAM | Peak system RAM |
|---|---|---|---|---|---|
| Draft | 640×368, 49 frames | 28.6 s | 20.2 s | 15.8 GB of 16.3 | 34.0 GB |
| Balanced | 832×480, 81 frames | 68.4 s | 54.8 s | 13.9 GB of 16.3 | 46.3 GB |

The end-to-end API check (`python -m studio.e2e --only i2v14b`) also passed: 81 H.264 frames at
the input image's aspect (624×640), monotonic progress, live previews and HTTP range streaming.
Two caveats follow from these numbers. Draft peaks within 0.5 GB of the card's capacity, so another
GPU-heavy app running at the same time can push it into the Windows system-memory fallback (the
stall watchdog then reports `gpu_stalled`). The expert swap needs roughly 46 GB of system RAM, so
this model needs a 64 GB machine; on 32 GB, use the 5B model.

### Video, fast: Wan 2.2 TI2V 5B

| | |
|---|---|
| Files from | `Comfy-Org/Wan_2.2_ComfyUI_Repackaged` @ `5df3a4a3…` |
| Diffusion model | `wan2.2_ti2v_5B_fp16.safetensors`, 10.00 GB, **FP16** |
| Text encoder | shared `umt5_xxl_fp8_e4m3fn_scaled` (6.74 GB) |
| VAE | `wan2.2_vae.safetensors`, 1.41 GB (high-compression Wan 2.2 VAE) |
| Total download | **18.14 GB** |
| License | Apache-2.0 |
| Native output | 24 fps, 1280×704 or 704×1280 |
| Tasks | image-to-video, text-to-video |

### Not selected for video

- **LTX-2.3 (Lightricks)**: native audio, but the official repository only ships 22B
  checkpoints at **42.98 GB** each (BF16) with no official FP8. That's too heavy for 16 GB without
  unofficial quantizations. Its license is "other" (LTX community license). It will be
  re-evaluated when an official reduced-precision build exists, because it is the only candidate
  with native audio.
- **LTX-2.5**: third-party reports say it needs 32 GB of VRAM. Not verified on this machine.
- **HunyuanVideo 1.5** (`Comfy-Org/HunyuanVideo_1.5_repackaged`): license "other" (Tencent
  community license, with territorial restrictions). It's a P1 benchmark candidate.
- **Stable Video Diffusion**: superseded; kept only as a historical baseline.

## 3. Totals

| Set | Download |
|---|---|
| Z-Image Turbo | 18.28 GB |
| Wan 2.2 TI2V 5B | 18.14 GB |
| Wan 2.2 I2V 14B (excluding the shared encoder) | 31.26 GB |
| **All three** | **67.68 GB** on `D:\projects\Local AI Studio\data\models` |

## 4. Planned additions (P1), each subject to a benchmark before it is exposed in the app

- Editing and inpainting: Qwen-Image-Edit (Apache-2.0) in FP8 or GGUF.
- Image upscaling: Real-ESRGAN x4plus or 4x-UltraSharp (`.safetensors` only).
- Video upscaling: SeedVR2 (when a safetensors build fits).
- Frame interpolation: RIFE (ComfyUI-Frame-Interpolation requires custom nodes and `.pth` weights.
  Pickle-format weights violate the registry policy, so this waits for a safetensors port or an
  explicit allow-list entry).
- First-and-last-frame video: Wan 2.2 14B FLF2V (official template `video_wan2_2_14B_flf2v`
  exists and reuses the same experts).

## Sources

- Hugging Face API, read 2026-11-29: `api/models/{repo}` and `api/models/{repo}/tree/main` for
  Comfy-Org/z_image_turbo, Tongyi-MAI/Z-Image-Turbo, Comfy-Org/Wan_2.2_ComfyUI_Repackaged,
  Lightricks/LTX-2.3, Lightricks/LTX-2, Comfy-Org/HunyuanVideo_1.5_repackaged, Comfy-Org/flux2-dev,
  Comfy-Org/Qwen-Image-Edit_ComfyUI
- PyTorch wheel index: https://download.pytorch.org/whl/cu128/torch/, …/cu130/torch/, …/cu132/torch/
- ComfyUI release v0.46.0: https://github.com/comfyanonymous/ComfyUI/releases
- ComfyUI official workflow templates (`comfyui-workflow-templates` 0.11.111):
  `image_z_image_turbo`, `video_wan2_2_5B_ti2v`, `video_wan2_2_14B_i2v`
- ComfyUI Wan 2.2 docs: https://docs.comfy.org/tutorials/video/wan/wan2_2
- Secondary (used only to choose which candidates to check): thundercompute.com guides to Z-Image
  Turbo and open video models, vdf.ai guide to local video models, freakyjolly.com image-model
  roundups, smeltcore.com Krea 2 on RTX 5080
