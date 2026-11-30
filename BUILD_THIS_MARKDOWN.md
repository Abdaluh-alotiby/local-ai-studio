# Local AI Studio — Full-Stack AI Image & Video Generation Platform

Act as a senior software architect, full-stack engineer, AI inference engineer, React Native developer, UI/UX designer, cybersecurity engineer, and DevOps engineer.

Your mission is to research, design, implement, test, benchmark, and deploy a complete production-ready local AI image and video generation platform.

The platform must consist of a FastAPI backend running on my Windows PC and two clients that connect to it: a modern React Native mobile application and an Electron desktop application. All AI inference must execute locally on my NVIDIA GPU.

Do not simply provide code snippets, recommendations, or an implementation plan. Actually build the application, create the necessary files, install dependencies, run tests, perform real inference, fix errors, and configure automated builds.

# 0. Scope, priorities, and human checkpoints

This document describes the full vision. It is too large to build in one pass. Treat it as a prioritized backlog: ship a working vertical slice first, then widen it.

## Priority tiers

Every feature in this document belongs to one of these tiers. When a section does not say, use this table.

| Tier | Meaning | Contents |
|------|---------|----------|
| **P0 — MVP** | Required for the first usable release (`v0.1.0`) | Windows setup and doctor scripts; FastAPI gateway plus a separate GPU worker; device pairing and tokens; persistent job queue; **one** image model (text-to-image + image-to-image); **one** image-to-video model; real progress over WebSocket; media storage, thumbnails, and range streaming; mobile Home, Create (image + video), Generation, Gallery (grid, viewer, save to Photos), Settings (pairing, server status); unsigned IPA and APK through GitHub Actions; README, Windows setup, iOS sideloading, and model research docs |
| **P1 — Core studio** | Next releases | Electron desktop app (section 3A) with backend control and the same Create/Generation/Gallery flows as mobile; Model Manager UI with downloads; quality presets derived from benchmarks; inpainting and mask editor; upscaling (image + video); frame interpolation; LoRA; first-and-last-frame video; text-to-video; collections, search, and favorites; benchmark framework and reports; Arabic and RTL; light mode |
| **P2 — Extended** | Only after P1 is stable | Outpainting; background replacement; video extension; audio generation; additional providers; multiple server profiles; WebM and GIF export; queue reordering; the ideas in section 38 |

Do not start P1 work until the P0 slice works end to end on the real hardware. Do not start P2 until P1 is stable.

## Vertical slice first

Before building breadth, make this single path work for real:

1. The phone pairs with the PC.
2. The phone submits a text-to-image job.
3. The RTX 5080 generates the image.
4. The phone shows real progress and then the image.
5. The phone turns that image into a short video.
6. The video plays natively and saves to iOS Photos.

Every later feature extends this path. It does not replace it.

## Human checkpoints

Some steps need me and cannot be completed autonomously. Stop and ask me clearly when you reach one, then continue with other work while you wait:

- Creating or choosing the GitHub repository, and pushing to it
- Adding GitHub Secrets (Android keystore, optional tokens)
- Providing a Hugging Face access token, and accepting licenses for gated models (some FLUX variants, for example), in my own browser
- Approving each large model download (show the size and license first)
- Changing Windows Firewall, power, or startup settings
- Signing and sideloading the IPA, and any test on the physical iPhone
- Any action that costs money or creates an account

Never ask me to paste passwords, Apple ID credentials, or private keys into the chat.

## Decision log

Record every significant decision in `docs/DECISIONS.md`: what was chosen, the alternatives, the evidence, and the date. This covers model choice, provider choice, quantization, and any requirement in this document that turned out to be impractical.

# 1. My hardware and environment

## PC specifications

- GPU: NVIDIA GeForce RTX 5080
- VRAM: 16 GB GDDR7
- GPU architecture: NVIDIA Blackwell
- CPU: Intel Core Ultra 7 265K
- RAM: 64 GB DDR5
- Operating system: Windows 11
- Hardware acceleration: CUDA

## Mobile device

- iPhone 14 Pro Max
- Support Android devices as well.
- I do not have a physical Mac.
- Use GitHub Actions macOS runners to generate the iOS IPA file.
- I will sign and sideload the IPA using 3uTools or Sideloadly.

## Storage planning

Modern image and video models are large. A realistic set (one high-quality image model, one fast image model, one editing model, one or two video models, text encoders, VAEs, upscalers, and interpolation models) can need **150–400 GB** of disk, plus space for generated media.

- Measure free space on every drive during research.
- Recommend which drive should hold models and which should hold media.
- Show the total download size of the selected model set before any download starts.
- Never fill a drive below a configurable safety margin (default: 50 GB free).

## Mandatory constraints

- All AI inference must run locally on my PC.
- No paid AI generation APIs.
- No cloud inference.
- No mandatory subscriptions.
- No dependency on external AI generation services.
- Internet access may be used for downloading models, installing dependencies, researching documentation, and building the application.
- Optimize for maximum generation quality within my hardware constraints.
- The installed mobile application must work without Expo Go, Metro, or a development server.

# 2. Research before implementation

Before writing the production implementation:

1. Inspect my actual development environment.
2. Verify the GPU, available VRAM, RAM, NVIDIA driver, and storage.
3. Research the latest available open-weight image and video generation models.
4. Read official documentation, model cards, licenses, GitHub repositories, and relevant benchmarks.
5. Verify Blackwell compatibility. The RTX 5080 is compute capability `sm_120`. It needs a PyTorch build compiled for CUDA 12.8 or newer; older wheels fail with "no kernel image is available". Check every compiled extension (attention kernels such as SageAttention and FlashAttention, xFormers, bitsandbytes, GGUF loaders) for `sm_120` support before depending on it.
6. Verify compatible CUDA, PyTorch, attention libraries, and inference runtimes.
7. Investigate model quantization and CPU offloading.
8. Compare image and video generation quality, speed, memory requirements, and supported features.
9. Produce a documented model selection report.
10. Select the best practical models for my actual hardware.

Do not rely on outdated assumptions, unverified benchmarks, unofficial model names, or fabricated performance measurements.

Do not assume that a model can run simply because its compressed weights fit into VRAM.

Distinguish between:

- Model weight size
- Peak VRAM usage
- System RAM usage
- Activation memory
- Text encoder memory
- VAE memory
- Inference speed
- Native output resolution
- Upscaled output resolution

# 3. Technology stack

## Mobile application

Use:

- React Native
- Expo
- Expo Prebuild
- TypeScript with strict mode
- Expo Router
- React Native Reanimated
- React Native Gesture Handler
- React Native Skia where beneficial
- TanStack Query
- Zustand
- Expo Image
- Expo Video
- Expo Image Picker
- Expo Media Library
- Expo File System
- Expo SecureStore
- Expo Haptics
- Internationalization with English and Arabic support

Use the latest stable, mutually compatible versions.

Prefer native components and native performance. Avoid unnecessary WebViews.

## Backend

Use:

- Python
- FastAPI
- Pydantic
- Uvicorn
- SQLAlchemy
- SQLite with WAL mode
- Alembic database migrations
- PyTorch
- CUDA
- ComfyUI where appropriate
- Hugging Face Diffusers where appropriate
- FFmpeg
- WebSockets
- Persistent GPU job queue
- NVIDIA GPU telemetry

Use a modular inference provider architecture that allows switching between ComfyUI, Diffusers, and custom native inference pipelines.

Do not build all three providers up front. New open-weight image and video models usually gain working, memory-optimized support in ComfyUI first (FP8 and GGUF loaders, block swapping, tiled VAE). Build **ComfyUI as the first provider**, running headless on localhost and driven only through versioned server-side workflow templates. Add the Diffusers provider when a selected model is better served there. Add custom pipelines only when a measured benchmark justifies it. Keep the provider interface (section 7) stable from day one so the later providers drop in.

SQLite allows only one writer at a time. The gateway and the worker are separate processes, so use WAL mode, short transactions, a busy timeout, and a single code path for job-state transitions. This avoids `database is locked` errors under load.

## Shared TypeScript packages

The mobile and desktop clients must share code instead of duplicating it. Use a pnpm (or npm) workspace with shared packages:

- `packages/api-client`: typed REST client, WebSocket client with reconnection and event sequencing, and auth/token refresh logic
- `packages/types`: request and response types generated from the FastAPI OpenAPI schema (for example with `openapi-typescript`), so the clients cannot drift from the backend
- `packages/core`: job-state machine, capability-driven form logic, validation, presets, and formatting
- `packages/design-tokens`: colors, typography, spacing, radii, and motion values as plain data, consumed by both React Native and the desktop CSS

UI components stay platform-specific. Logic, types, and tokens are shared.

Verify that Expo, Metro, and the chosen package manager resolve workspace packages correctly. Pin versions in one root lockfile.

# 3A. Desktop application (Electron)

A Windows desktop client for the same backend. It runs on the PC that does the inference, and it can also connect to the backend from another computer on the network.

## Stack

- Electron (latest stable)
- React with TypeScript strict mode
- Vite (for example through `electron-vite`)
- TanStack Query and Zustand, sharing stores and logic with mobile through `packages/core`
- The shared `packages/api-client`, `packages/types`, and `packages/design-tokens`
- `electron-builder` for an NSIS Windows installer
- Auto-update from GitHub Releases (optional, P2)

## Desktop-specific features

The desktop app is more than a port of the mobile screens. Use what the larger screen and the local machine allow:

- **Backend control**: start, stop, and restart the FastAPI gateway and GPU worker; show their health; open the logs folder. This replaces `start.ps1` and `stop.ps1` for daily use, and the scripts remain for headless setups.
- **System tray**: queue status, current job progress, pause and resume the queue, quit.
- **Native notifications** when a job completes or fails.
- **Pairing host**: show the mobile pairing QR code inside the app, and list or revoke paired devices.
- **Multi-pane layout**: settings panel, canvas or preview, and queue/history visible at the same time.
- **Drag and drop**: drop images or videos from Explorer as inputs, and drag results out to Explorer.
- **Keyboard shortcuts**: generate (Ctrl+Enter), cancel, next or previous result, favorite, and so on.
- **Side-by-side comparison**: grid of seeds or presets, and an A/B slider for edits and upscales.
- **Precise mask editing** with mouse or pen, sharing mask encoding with mobile so masks map to the same pixel coordinates.
- **Live telemetry panel** (GPU utilization, VRAM, temperature, power) from `/ws/system`.
- **Model Manager** with download progress, disk usage per drive, and load/unload.
- Open the output folder, or reveal a file in Explorer.
- English and Arabic, including RTL.

## Local versus remote connection

- On the same PC, connect to `127.0.0.1`. Pair automatically using a local-only bootstrap token that the backend writes to a file only the current Windows user can read. It must still be a normal, revocable device token. Never skip authentication.
- From another computer, use the same pairing flow as mobile (code or QR), and the same HTTPS and VPN rules as section 23.

## GPU contention

The desktop app runs on the GPU machine, and Chromium's GPU process uses VRAM.

- Measure the desktop app's VRAM use while idle and while showing a video.
- Provide a setting to disable Electron hardware acceleration (`app.disableHardwareAcceleration()`), and recommend it when VRAM headroom is tight.
- Never let video previews in the desktop app cause an out-of-memory failure in an active generation job.

## Electron security

Follow Electron's security checklist:

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` in every renderer
- A minimal, typed `preload` bridge through `contextBridge`; validate every IPC message in the main process
- A strict Content Security Policy; no remote code loaded into the app
- Block navigation and `window.open` to unexpected origins
- Store tokens with Electron `safeStorage` (Windows DPAPI), never in `localStorage`
- Never expose shell execution, arbitrary file paths, or the internal ComfyUI port to the renderer
- Backend process control only for the bundled, known executables and scripts, with fixed arguments

## Desktop packaging

- Produce `LocalAIStudio-Setup-<version>.exe` (NSIS) and optionally a portable `.zip`.
- The installer contains only the desktop client. It does not contain the backend, model weights, or secrets. The desktop app locates an existing backend install or guides me to run `setup.ps1`.
- The build is unsigned by default, so document the Windows SmartScreen warning and how to proceed. Support optional code signing through GitHub Secrets.

# 4. AI image generation models

Research and evaluate the latest officially released compatible models, including:

- FLUX.2 (dev and smaller distilled variants, if released) and FLUX.1 (dev, schnell, Kontext for editing)
- Z-Image Turbo
- Qwen-Image and Qwen-Image-Edit
- HiDream-I1
- Stable Diffusion XL (as a low-VRAM, LoRA-rich fallback)
- Any newer high-quality open-weight models released since

Treat these as research candidates, not mandatory selections. My list may be out of date. Search for models released after it before deciding.

For every candidate, record: license (commercial or non-commercial, gated or not), parameter count, the available quantized variants (FP8, NF4, GGUF), measured peak VRAM on my GPU, measured seconds per image at 1024×1024, and ComfyUI or Diffusers support status.

Choose the best image generation model that can actually run on my RTX 5080.

Provide at least:

- A high-quality default model
- A fast generation model
- An image editing model
- An upscaling model

## Image generation capabilities

Implement:

- Text-to-image
- Image-to-image
- Image editing
- Reference image conditioning
- Inpainting
- Outpainting
- Background replacement
- Image upscaling
- Seed control
- Batch generation
- Negative prompts where supported
- LoRA adapters
- Custom resolutions
- Aspect ratio selection
- ControlNet or equivalent conditioning where supported

Only expose features genuinely supported by the selected model.

# 5. AI video generation models

Research and evaluate:

- Latest officially released LTX models (LTX-Video, LTX-2, and later versions if public), including native audio support
- Wan 2.2 I2V A14B, T2V A14B, and TI2V 5B, plus any newer Wan release
- HunyuanVideo 1.5 and HunyuanVideo-I2V
- Stable Video Diffusion (as a baseline only)
- Speed-distilled LoRAs or step-reduced variants of the above (for the fast alternative)
- Other newer open-weight video generation models

For video upscaling and restoration, also evaluate SeedVR2 alongside Real-ESRGAN.

16 GB of VRAM is the main constraint for video. The 14B-class video models normally need FP8 or GGUF weights, block swapping, and tiled VAE decoding to fit. Measure the real cost of each (speed and quality) instead of assuming.

Prioritize image-to-video generation quality, realistic movement, temporal consistency, identity preservation, and cinematic camera movement.

Evaluate quantized model variants, including FP8 and GGUF, where officially or reliably supported.

Select the highest-quality practical video model for my hardware.

Also provide a faster alternative for experimentation.

## Video generation capabilities

Implement:

- Image-to-video
- Text-to-video
- First-frame conditioning
- First-and-last-frame conditioning
- Video extension
- Reference image conditioning
- Camera motion presets
- Video upscaling
- Frame interpolation
- Audio generation where supported
- Audio-video synchronization where supported
- Video seed control
- Configurable duration
- Configurable resolution
- Configurable frame rate

Implement a capability system so unsupported settings are automatically hidden or disabled.

Never present prompt-based camera movement as guaranteed native motion control.

# 6. GPU and memory optimization

Build an intelligent GPU and model management system optimized for the RTX 5080.

Support where compatible:

- FP32
- FP16
- BF16
- FP8
- INT8
- INT4
- GGUF quantization
- CPU offloading
- Sequential CPU offloading
- Model component offloading
- Block swapping
- VAE tiling
- VAE slicing
- Attention slicing
- Compatible optimized attention implementations
- Model compilation
- Model caching
- Automatic model unloading
- CUDA memory cleanup

Do not enable experimental optimizations blindly. Benchmark them and document the results.

Implement:

- Real-time GPU utilization
- VRAM monitoring
- System RAM monitoring
- GPU temperature monitoring
- GPU power consumption
- Available disk space
- Model loading time
- Inference time
- Peak memory usage
- Configurable memory limits
- Out-of-memory detection
- Graceful out-of-memory recovery
- Automatic worker recovery
- Job cancellation
- Model switching

Default to one active GPU generation job at a time.

Queue additional requests rather than allowing multiple large inference jobs to exhaust GPU memory.

Keep the API responsive during inference.

# 7. System architecture

Implement the following architecture:

```text
React Native Mobile App      Electron Desktop App
   (iPhone / Android)        (Windows, same PC or LAN)
           \                     /       \
            \                   /     local process control
          HTTPS / REST         /      (start / stop / logs)
          WebSockets          /              |
                |  ----------                |
          FastAPI Gateway  <-----------------
                |
                |
      Authentication & Security
                |
        Persistent Job Queue
                |
         Inference Worker
                |
           Model Manager
                |
      Inference Provider Layer
       |         |          |
    ComfyUI   Diffusers   Custom
       |         |          |
       +---------+----------+
                 |
          NVIDIA RTX 5080
                 |
         Media Processing
                 |
          Local Storage
                 |
    Clients (mobile and desktop)
```

Separate the FastAPI server from the inference worker.

GPU inference must never block the FastAPI event loop.

Implement a provider interface supporting:

- Model loading
- Model unloading
- Capability discovery
- Parameter validation
- Image generation
- Video generation
- Image editing
- Upscaling
- Progress reporting
- Cancellation
- Health monitoring

The architecture must allow future models to be integrated without rewriting the entire backend or either client.

Clients must never contain model-specific logic. They render controls from the capability schema that the backend returns (`/models/{id}/capabilities`), so adding a model needs no client release.

# 8. Mobile application design

Application name: Local AI Studio

Create a premium, modern, professional mobile creative studio.

The application should feel like a combination of a high-end creative application and a professional AI workstation.

Do not create a generic AI-generated dashboard.

## Design direction

- Premium dark mode by default
- Optional light mode
- OLED-friendly black backgrounds
- Elegant typography
- Refined accent colors
- Smooth gradients used sparingly
- Large media previews
- Clean visual hierarchy
- Consistent spacing
- Modern iconography
- Native iOS-style interactions
- Subtle spring animations
- Gesture-driven interactions
- Animated bottom sheets
- Haptic feedback
- Smooth screen transitions
- Skeleton loading states
- Accessible touch targets
- Responsive layouts
- Proper safe-area handling
- Reduced-motion accessibility support

Avoid:

- Excessive glassmorphism
- Generic cards everywhere
- Excessive gradients
- Unnecessary animations
- Oversized text
- Cluttered interfaces
- Placeholder illustrations
- Fake buttons
- Unfinished screens

Support English and Arabic, including proper RTL layouts.

Create reusable design tokens, typography, colors, spacing, components, animation presets, and themes.

# 9. Mobile navigation

Use bottom tab navigation:

1. Home
2. Create
3. Gallery
4. Models
5. Settings

Use native stack navigation, modal screens, and bottom sheets for secondary interactions.

# 10. Home screen

Create a professional dashboard with:

- Generate Image
- Generate Video
- Animate Image
- Edit Image
- Upscale Media
- Recent creations
- Favorite creations
- Active generation jobs
- Pending queue
- Server connection status
- GPU usage
- VRAM usage
- Installed model status

Allow users to quickly resume previous generation settings.

Display appropriate disconnected, loading, empty, and error states.

# 11. Image Studio

Build a complete image generation workspace.

Include:

- Multiline prompt editor
- Negative prompt editor
- Model selector
- Reference image upload
- Camera import
- Photo library import
- Image-to-image mode
- Aspect ratio selector
- Custom dimensions
- Inference steps
- Guidance scale
- Seed
- Random seed toggle
- Batch size
- LoRA selection
- LoRA strength
- Image strength
- Quality presets
- Advanced model-specific settings
- Generation button

Provide aspect ratio presets:

- 1:1
- 4:3
- 3:4
- 16:9
- 9:16
- 3:2
- 2:3
- Custom

Show validation warnings when configurations exceed verified model or hardware limits.

# 12. Video Studio

Build a professional video generation workspace.

Include:

- Image-to-video mode
- Text-to-video mode
- First-frame and last-frame mode
- Reference image upload
- Camera import
- Photo library import
- Motion prompt editor
- Negative prompt where supported
- Model selector
- Duration selector
- Frame rate selector
- Resolution selector
- Aspect ratio selector
- Motion strength
- Camera movement presets
- Audio generation toggle
- Seed control
- Inference steps
- Guidance settings
- Quality presets
- Advanced model-specific settings

Camera movement presets:

- Static
- Zoom in
- Zoom out
- Pan left
- Pan right
- Tilt up
- Tilt down
- Orbit
- Dolly forward
- Dolly backward
- Cinematic handheld
- Slow motion
- Tracking shot

Support duration presets when compatible:

- 2 seconds
- 3 seconds
- 5 seconds
- 10 seconds
- Custom

Support resolution presets when compatible:

- 256p
- 360p
- 480p
- 720p
- 1080p
- Custom

Allow higher output resolutions through upscaling.

Clearly distinguish native generation resolution from post-processing resolution.

# 13. Image editing workspace

Implement a dedicated editing screen with:

- Image import
- Interactive mask drawing
- Adjustable brush size
- Eraser
- Undo
- Redo
- Pinch-to-zoom
- Pan gestures
- Inpainting
- Outpainting
- Background replacement
- Prompt-based editing
- Before-and-after comparison
- Image upscaling

Use React Native Skia where beneficial.

Ensure masks are transferred to the backend correctly, preserving image dimensions and coordinate mappings.

# 14. Generation screen

Show real-time generation information:

- Job status
- Queue position
- Current inference stage
- Current inference step
- Total inference steps where known
- Actual generation progress
- Elapsed time
- Estimated remaining time when measurable
- GPU utilization
- GPU temperature
- VRAM usage
- RAM usage
- Preview frames where supported
- Cancel button
- Retry button when appropriate

Possible job states:

```text
queued
preparing
loading_model
encoding
generating
decoding
post_processing
saving
completed
failed
cancelled
interrupted
```

Never fabricate progress percentages.

If exact progress is unavailable, display an indeterminate progress indicator with the actual current stage.

Generation must continue when:

- The application closes.
- The phone disconnects.
- The application enters the background.
- The WebSocket connection drops.

On reconnection, recover the actual server-side job state.

# 15. Media gallery

Create a premium media gallery with:

- Masonry image layout
- Video thumbnails
- Image and video filtering
- Full-screen image viewer
- Native video playback
- Pinch-to-zoom
- Swipe gestures
- Favorites
- Search
- Sorting
- Collections
- Generation history
- Generation metadata
- Prompt history
- Download
- Save to Photos
- Share
- Duplicate settings
- Regenerate
- Animate an existing image
- Edit an existing image
- Upscale existing media
- Delete
- Multi-selection
- Batch deletion

Store generation metadata, including:

- Prompt
- Negative prompt
- Model
- Model version
- Quantization
- Seed
- Resolution
- Frame count
- Frame rate
- Generation time
- Inference steps
- Guidance parameters
- Sampler and scheduler
- LoRAs and their strengths
- Provider (ComfyUI, Diffusers, or custom)
- Workflow template ID and version
- Model file hashes
- Creation date
- Source media references

Store enough to reproduce a result exactly: the same parameters on the same model files and template version must produce the same output where the model is deterministic.

# 16. Model Manager

Implement a complete model management interface.

Allow users to:

- Browse available models
- View model descriptions
- Inspect supported generation modes
- Inspect supported capabilities
- View model licenses
- Inspect hardware compatibility
- View download sizes
- View estimated storage requirements
- Select quantization variants
- Download models
- Pause downloads where supported
- Resume downloads where supported
- Cancel downloads
- View actual download progress
- Load models
- Unload models
- Remove downloaded models
- Set default models
- Inspect model benchmarks

Model downloads must:

- Require explicit confirmation.
- Use trusted and approved repositories.
- Display required disk space.
- Support integrity verification.
- Avoid executable or unsafe model formats where possible.
- Avoid duplicate model downloads.
- Preserve model version information.

Never allow arbitrary executable code from untrusted model repositories by default.

Prefer `.safetensors` and GGUF. Refuse pickle-based `.ckpt`, `.pt`, and `.bin` weights unless I explicitly allow a specific file. Never set `trust_remote_code=True` for a repository that is not in the registry.

Some models are gated on Hugging Face and need an access token plus license acceptance. Store the token only on the server (environment variable or Windows Credential Manager), never in a client, the repository, or logs. If a download fails because of gating, tell me which license page to accept instead of retrying.

Use an explicit model registry that defines:

- Model ID
- Model source
- Version
- License
- Provider
- Supported modes
- Supported settings
- Quantization
- Required dependencies
- Estimated hardware requirements
- Verified benchmark results

# 17. Quality presets

Create model-aware generation presets.

## Draft

Fast experimentation using reduced resolution and compatible accelerated settings.

## Balanced

Good quality with reasonable generation time.

## High

Prioritize visual quality.

## Ultra

Maximum practical quality within verified hardware limits.

## Custom

Allow manual configuration of supported settings.

Do not use the same inference settings for every model.

Derive presets from actual model capabilities and measured performance.

# 18. FastAPI REST API

Create a versioned REST API.

```text
GET    /api/v1/health
GET    /api/v1/system/info
GET    /api/v1/system/gpu
GET    /api/v1/system/memory
GET    /api/v1/system/storage
GET    /api/v1/system/version

POST   /api/v1/auth/pair
POST   /api/v1/auth/refresh
POST   /api/v1/auth/revoke
GET    /api/v1/auth/devices

GET    /api/v1/models
GET    /api/v1/models/{id}
GET    /api/v1/models/{id}/capabilities
GET    /api/v1/models/{id}/benchmarks
POST   /api/v1/models/{id}/download
POST   /api/v1/models/{id}/load
POST   /api/v1/models/{id}/unload
DELETE /api/v1/models/{id}

GET    /api/v1/downloads
GET    /api/v1/downloads/{id}
POST   /api/v1/downloads/{id}/cancel
POST   /api/v1/downloads/{id}/pause
POST   /api/v1/downloads/{id}/resume

POST   /api/v1/generate/image
POST   /api/v1/generate/video
POST   /api/v1/generate/edit
POST   /api/v1/generate/inpaint
POST   /api/v1/generate/outpaint
POST   /api/v1/generate/upscale
POST   /api/v1/generate/interpolate

GET    /api/v1/jobs
GET    /api/v1/jobs/{id}
POST   /api/v1/jobs/{id}/cancel
POST   /api/v1/jobs/{id}/retry

POST   /api/v1/media/upload
GET    /api/v1/media
GET    /api/v1/media/{id}
GET    /api/v1/media/{id}/thumbnail
GET    /api/v1/media/{id}/download
GET    /api/v1/media/{id}/stream
PATCH  /api/v1/media/{id}
DELETE /api/v1/media/{id}

GET    /api/v1/presets
POST   /api/v1/presets
PATCH  /api/v1/presets/{id}
DELETE /api/v1/presets/{id}

WS     /api/v1/ws/jobs
WS     /api/v1/ws/system
WS     /api/v1/ws/downloads
```

Use:

- Pydantic schemas
- Consistent response structures
- Structured error codes
- Correct HTTP status codes
- Pagination
- Filtering
- Input validation
- Authentication
- Request IDs
- Idempotency keys for generation submissions
- Automatically generated OpenAPI documentation

Consider replacing the per-task `/generate/*` endpoints with a single `POST /api/v1/jobs` whose body is a discriminated union on `task` (`text_to_image`, `image_to_image`, `inpaint`, `image_to_video`, `upscale`, and so on). Each task has its own Pydantic schema, validated against the selected model's capabilities. This keeps one queue, one validation path, and one client code path, and new tasks need no new routes. If you choose it, record the decision in `docs/DECISIONS.md` and keep the API list above consistent.

Every generation endpoint must return a job ID immediately.

Do not keep HTTP requests open until GPU inference finishes.

# 19. Real-time communication

Use authenticated WebSockets for:

- Job progress
- Queue updates
- Generation completion
- Generation failures
- Generation previews
- Model loading
- Model downloads
- GPU telemetry
- Server status

Implement:

- Heartbeats
- Automatic reconnection
- Exponential backoff
- Connection timeouts
- Event sequence tracking
- State synchronization
- Duplicate event prevention

Use REST polling as a fallback when WebSockets are unavailable.

## Completion notifications on iOS

iOS suspends the app soon after it goes to the background, and remote push (APNs) needs a paid Apple Developer account and a push entitlement, which free signing does not provide. So:

- Do not depend on remote push for the iOS build.
- When the app returns to the foreground, sync job state immediately and show what finished while it was away.
- Use local notifications only where they are allowed without extra entitlements.
- Optionally, support a self-hosted notification channel that I configure myself (for example a self-hosted ntfy server). It must stay off by default.

The desktop app can show native Windows notifications directly.

# 20. Persistent job queue

Build a persistent job queue backed by the database.

Support:

- Multiple pending jobs
- Job prioritization
- Job cancellation
- Job retries
- Persistent job state
- Restart recovery
- Worker health checks
- Failure reporting
- Idempotent requests
- Queue reordering where appropriate

Preserve queued jobs when the backend restarts.

For interrupted inference, resume only if the selected provider genuinely supports checkpointed resumption. Otherwise, mark the job interrupted and allow retrying.

# 21. Media processing

Use FFmpeg and suitable local AI models for:

- MP4 encoding
- H.264 encoding
- HEVC encoding
- WebM export
- GIF export
- Thumbnail generation
- Video compression
- Audio muxing
- Audio extraction
- Frame extraction
- Video trimming
- Frame interpolation
- Video upscaling
- Image upscaling
- Image format conversion

Evaluate suitable local tools such as:

- Real-ESRGAN
- RIFE
- Other newer compatible upscaling and interpolation models

Support hardware-accelerated NVIDIA encoding where available.

Ensure generated videos are compatible with:

- iOS Photos
- Native iOS video playback
- Android video playback
- Standard web browsers

Use MP4 with H.264, AAC when audio is present, and compatible pixel formats as a reliable default export configuration.

Implement HTTP range requests for efficient video streaming.

# 22. Server settings

Create a mobile server management screen containing:

- Backend URL
- QR code pairing
- Manual pairing
- Authentication status
- Connection testing
- Connection latency
- Server version
- GPU information
- CPU information
- RAM information
- VRAM information
- GPU temperature
- Storage information
- Installed models
- Active model
- Current queue
- Backend health
- Performance settings
- Server logs with sensitive information redacted

Allow saving multiple server profiles.

Store authentication credentials using secure native storage.

# 23. Network and security

Support connections through:

- Local Wi-Fi
- Local Ethernet
- Private VPN
- Tailscale
- WireGuard
- Properly secured HTTPS reverse proxies

Implement:

- Secure device pairing
- Short-lived pairing codes
- Expiring access tokens
- Refresh tokens
- Device access revocation
- Rate limiting
- Authentication middleware
- Secure credential storage
- Input validation
- File upload limits
- Content-type validation
- Image and video dimension validation
- Path traversal protection
- Safe file storage
- Configurable CORS
- HTTPS support
- Structured audit logs
- Secret redaction
- WebSocket authentication

## Recommended connection model

HTTPS to a LAN IP address is awkward on iOS: a self-signed certificate is rejected by default, and trusting it needs either a manually installed profile or native certificate pinning code. Pick one approach, document it, and implement it fully:

1. **Recommended: Tailscale with HTTPS.** Run Tailscale on the PC and on the phone. Use MagicDNS and Tailscale's HTTPS certificates (`tailscale serve` or `tailscale cert`) so the phone gets a valid certificate on a stable hostname, both at home and away. The same URL works everywhere, and there is no port forwarding.
2. **LAN-only alternative.** Plain HTTP on the local network using App Transport Security's local-networking exception, with token authentication. Label it clearly in the app as unencrypted on the local network. Never use it across the internet.
3. **Advanced.** A self-signed certificate whose fingerprint is carried in the pairing QR code and pinned by the app. Only if it can be implemented without disabling transport security globally.

Bind the gateway only to the interfaces that need it (localhost, the LAN interface, or the Tailscale interface), and say in the docs which one each option uses.

Do not expose an unauthenticated FastAPI or ComfyUI server to the public internet.

Bind ComfyUI and internal inference services to localhost by default.

Only the authenticated FastAPI gateway should be accessible to authorized client devices.

Never accept arbitrary shell commands, Python code, executable files, model repository URLs, or unrestricted ComfyUI workflows from mobile clients.

Use validated server-side workflow templates.

Apply reasonable protection against malicious uploads, resource exhaustion, unsafe deserialization, and server-side request forgery.

Do not hardcode tokens or credentials.

# 24. Database and storage

Use SQLite with WAL mode initially.

Design the database so migration to PostgreSQL is possible in the future.

Create appropriate schemas for:

- Devices
- Authentication sessions
- Models
- Model downloads
- Generation jobs
- Generated media
- Uploaded media
- Favorites
- Collections
- Presets
- Benchmarks
- Application settings
- Audit events

Use configurable filesystem locations for:

- Model weights
- Model cache
- Input media
- Generated images
- Generated videos
- Temporary files
- Thumbnails
- Logs
- Benchmarks
- Database files

Implement safe temporary file cleanup.

Do not delete user-generated media or models automatically without explicit configuration or authorization.

# 25. Repository structure

Create a Git monorepo named `local-ai-studio`.

Use a clean structure similar to:

```text
local-ai-studio/
├── apps/
│   ├── mobile/
│       ├── app/
│       ├── src/
│       │   ├── components/
│       │   ├── features/
│       │   ├── hooks/
│       │   ├── services/
│       │   ├── stores/
│       │   ├── theme/
│       │   ├── types/
│       │   └── localization/
│       ├── assets/
│       ├── tests/
│       ├── app.config.ts
│       └── package.json
│   └── desktop/
│       ├── src/
│       │   ├── main/          # Electron main process, backend control, tray, IPC
│       │   ├── preload/       # Typed contextBridge API
│       │   └── renderer/      # React UI
│       ├── resources/
│       ├── tests/
│       ├── electron-builder.yml
│       └── package.json
├── packages/
│   ├── api-client/
│   ├── types/
│   ├── core/
│   └── design-tokens/
├── backend/
│   ├── api/
│   ├── auth/
│   ├── core/
│   ├── database/
│   ├── inference/
│   │   ├── providers/
│   │   ├── image/
│   │   ├── video/
│   │   ├── audio/
│   │   ├── upscaling/
│   │   └── model_manager/
│   ├── workers/
│   ├── queue/
│   ├── media/
│   ├── monitoring/
│   ├── migrations/
│   └── tests/
├── workflows/
│   ├── image/
│   ├── video/
│   └── editing/
├── models/
├── storage/
├── scripts/
├── benchmarks/
├── docs/
├── .github/
│   └── workflows/
│       ├── build-ios.yml
│       ├── build-android.yml
│       ├── build-desktop.yml
│       ├── backend-tests.yml
│       ├── mobile-tests.yml
│       ├── desktop-tests.yml
│       └── release.yml
├── .env.example
├── .gitignore
├── .nvmrc
├── docker-compose.yml
├── README.md
├── SECURITY.md
└── LICENSE
```

Adjust this structure when justified by good engineering practices.

Keep the following out of Git:

- Model weights
- Generated media
- Authentication secrets
- Environment secrets
- Database files
- Temporary files
- Build caches
- Large binary dependencies

Use pinned dependencies and reproducible installation procedures.

# 26. Automated Windows installation

Create a complete automated PowerShell setup system.

The setup script must:

1. Detect Windows version.
2. Detect the NVIDIA GPU.
3. Verify the NVIDIA driver.
4. Check available VRAM.
5. Check system RAM.
6. Check available SSD space.
7. Verify compatible Python versions.
8. Create a Python virtual environment.
9. Install the correct CUDA-compatible PyTorch distribution.
10. Install backend dependencies.
11. Configure ComfyUI or other inference providers.
12. Install or locate FFmpeg.
13. Initialize the database.
14. Configure model and media storage.
15. Allow selecting models for download.
16. Verify CUDA inference.
17. Start the backend and GPU worker.
18. Display the server's connection address.
19. Generate a secure mobile pairing QR code.

Create scripts:

```powershell
.\scripts\setup.ps1
.\scripts\start.ps1
.\scripts\stop.ps1
.\scripts\restart.ps1
.\scripts\update.ps1
.\scripts\doctor.ps1
.\scripts\benchmark.ps1
```

Ensure scripts are:

- Idempotent
- Documented
- Safe to rerun
- Capable of detecting existing installations
- Capable of reporting clear errors
- Compatible with Windows paths containing spaces

## Windows operational concerns

Handle these explicitly, and ask me before changing any system setting:

- **Firewall**: create a narrowly scoped inbound rule for the gateway port only, on private or Tailscale networks only, never public profiles. Never open the ComfyUI port.
- **Sleep**: prevent system sleep while a job is running (for example with `SetThreadExecutionState`), and release it when the queue is idle. Do not change my global power plan.
- **Auto-start**: optionally run the backend at logon through Task Scheduler (or as a Windows service), configurable and off by default.
- **Long paths**: model and cache paths can exceed 260 characters. Detect whether long-path support is enabled and either use short base paths or tell me how to enable it.
- **Antivirus scanning**: real-time scanning of multi-gigabyte model files slows loading noticeably. Document an optional Defender exclusion for the models folder, and never add it without my approval.
- **Shared GPU use**: I also use this PC for other GPU work. Provide a "pause queue" control (on the desktop app, the mobile app, and the API) that finishes or cancels the current job and holds the rest.

Prefer native Windows GPU inference.

Docker and WSL2 may be offered as optional deployment methods, but only after verifying compatibility and documenting any limitations.

# 27. Mandatory GitHub Actions iOS build pipeline

This section is mandatory.

I do not have a physical Mac.

Use GitHub Actions macOS runners to build the React Native application into an unsigned IPA file targeting real iPhone devices.

Do not require EAS Build.

Do not require a paid Apple Developer account for compilation.

I will handle signing and sideloading using 3uTools or Sideloadly.

## Application configuration

- Application name: Local AI Studio
- Bundle identifier: `com.almorjy.localaistudio`
- Target architecture: ARM64
- Target platform: Physical iOS devices
- Build configuration: Release
- Support iPhone 14 Pro Max
- Choose a compatible minimum iOS deployment target.

Configure:

- Camera permission
- Photo library permission
- Photo library write permission
- Local network permission
- Appropriate App Transport Security settings
- HTTPS networking
- Local development networking where necessary
- Native video playback
- Media saving
- Secure credential storage

Do not globally disable transport security unnecessarily.

## iOS GitHub Actions workflow

Create:

```text
.github/workflows/build-ios.yml
```

The workflow must:

1. Use a compatible GitHub-hosted macOS runner.
2. Check out the repository.
3. Configure the correct Node.js version.
4. Install dependencies using the lockfile.
5. Verify Expo and React Native compatibility.
6. Generate the native iOS project using Expo Prebuild.
7. Install CocoaPods dependencies.
8. Discover the correct Xcode workspace and scheme.
9. Compile a production Release build targeting generic physical iOS devices.
10. Disable automatic code signing for unsigned compilation.
11. Bundle JavaScript and application assets.
12. Locate the actual compiled `.app` bundle.
13. Validate the compiled application's Info.plist.
14. Validate the executable architecture.
15. Create a `Payload` directory.
16. Copy the compiled `.app` into `Payload`.
17. Package the directory into a valid unsigned IPA.
18. Generate a SHA-256 checksum.
19. Validate the IPA archive.
20. Upload the IPA as a GitHub Actions artifact.
21. Attach the IPA to GitHub Releases when building a release tag.

Use appropriate Xcode settings for unsigned device compilation, including:

```text
CODE_SIGNING_ALLOWED=NO
CODE_SIGNING_REQUIRED=NO
```

Resolve any dependency-specific signing issues correctly.

Do not blindly copy outdated Xcode commands.

Verify the actual workspace, scheme, build configuration, and product paths.

## Expected IPA structure

```text
LocalAIStudio.ipa
└── Payload/
    └── LocalAIStudio.app/
        ├── Info.plist
        ├── LocalAIStudio
        ├── main.jsbundle
        ├── Frameworks/
        ├── Assets.car
        └── Other required application resources
```

The exact asset structure may vary depending on the React Native and Expo version.

Verify the presence of the executable and required bundled resources.

The IPA must not be:

- A simulator build
- A development-only build
- An empty application bundle
- A renamed arbitrary ZIP file
- A build requiring Metro
- A build requiring Expo Go
- A fabricated artifact

The installed application must connect directly to the FastAPI server.

## Signing and sideloading

Document how to:

1. Download the unsigned IPA from GitHub Releases.
2. Open 3uTools or Sideloadly.
3. Sign the application using a compatible Apple account and provisioning method.
4. Install the signed IPA on my iPhone.
5. Enable Developer Mode if required.
6. Trust the developer profile where required.
7. Open the application.
8. Pair it with the FastAPI server.
9. Re-sign the application when the provisioning profile expires.

Clearly document free Apple signing limitations. Verify the current rules, which have historically been:

- Apps signed with a free Apple ID expire after **7 days** and must be re-signed.
- Only a small number of sideloaded apps (typically 3) can be active per device at once.
- Capabilities such as Push Notifications, iCloud, and some App Groups are unavailable.

Design the app so it works fully within these limits. Use only entitlements a free account can sign.

The Info.plist must include `NSLocalNetworkUsageDescription` (and `NSBonjourServices` if the app discovers the server over Bonjour), or iOS will block LAN connections without a clear error.

Avoid features that require unavailable signing entitlements unless they are optional and properly handled.

An unsigned IPA is not directly installable. Do not claim otherwise.

# 28. Android build pipeline

Create:

```text
.github/workflows/build-android.yml
```

The workflow must:

- Use a compatible Linux runner.
- Install the correct Node.js version.
- Install Java and Android SDK dependencies.
- Generate the Android native project.
- Build a standalone Release APK.
- Bundle JavaScript and assets.
- Validate the APK.
- Generate a SHA-256 checksum.
- Upload the APK as a GitHub Actions artifact.
- Attach the APK to GitHub Releases for tagged releases.

Produce an installable APK using a documented signing configuration.

Store any private release signing credentials securely in GitHub Secrets.

Do not commit private signing keys.

An Android App Bundle may also be produced optionally.

# 28A. Desktop build pipeline

Create:

```text
.github/workflows/build-desktop.yml
```

The workflow must:

- Use a GitHub-hosted Windows runner.
- Install the correct Node.js version and dependencies from the lockfile.
- Build the shared packages, then the Electron app.
- Run type checking and the desktop tests.
- Package an NSIS installer with `electron-builder`.
- Verify that the installer and the unpacked app exist, and that the app starts in a smoke test (launch, check that the main window loads, quit).
- Generate a SHA-256 checksum.
- Upload the installer as a GitHub Actions artifact.
- Attach it to GitHub Releases for tagged releases.

Code signing is optional. When signing secrets are absent, produce an unsigned build and say so in the release notes.

# 29. GitHub Actions CI/CD and releases

Create workflows for:

- Backend tests
- Mobile tests
- Desktop tests
- Shared package tests
- TypeScript type checking
- Linting
- Security checks
- OpenAPI drift check (generated client types must match the backend schema)
- iOS builds
- Android builds
- Windows desktop builds
- Release publishing

Support triggers:

- Manual execution through `workflow_dispatch`
- Pull requests
- Changes merged into the main branch
- Version tags such as `v1.0.0`

Avoid unnecessarily running expensive mobile builds for unrelated documentation changes.

Use path filters where appropriate.

Use appropriate build caching without compromising reproducibility.

## GitHub Releases

Every successful tagged release must include:

```text
LocalAIStudio.ipa
LocalAIStudio.apk
LocalAIStudio-Setup-<version>.exe
SHA256SUMS.txt
Release notes
Backend installation instructions
```

Optionally include:

```text
LocalAIStudio-Backend.zip
```

The backend package must not include model weights, secrets, generated media, or private databases.

Use meaningful release notes describing:

- New features
- Bug fixes
- Model changes
- Performance improvements
- Known issues
- Installation instructions

Do not publish a release until required builds and tests succeed.

Ensure the release workflow does not accidentally overwrite unrelated releases.

# 30. Testing requirements

Implement comprehensive tests.

## Backend tests

- API endpoint tests
- Authentication tests
- Token expiration tests
- Device pairing tests
- Upload validation tests
- Path traversal prevention tests
- Model registry tests
- Model capability validation tests
- Job queue tests
- Queue persistence tests
- Job cancellation tests
- Job retry tests
- Worker recovery tests
- Database tests
- Media storage tests
- WebSocket tests
- HTTP range request tests
- Error handling tests

## Mobile tests

- Component tests
- Navigation tests
- API integration tests
- Authentication tests
- Server pairing tests
- State management tests
- Form validation tests
- Generation screen tests
- Gallery tests
- Connection recovery tests
- Accessibility checks
- RTL layout checks

## Desktop tests

- Shared logic tests (run once in `packages/`, used by both clients)
- Renderer component tests
- IPC validation tests (the main process rejects malformed or unexpected messages)
- Electron security configuration tests (context isolation, sandbox, CSP present)
- Backend process control tests (start, stop, crash detection, restart)
- End-to-end tests with Playwright's Electron support against a mocked backend in CI, and against the real backend locally

## Real inference tests

Run actual GPU inference on my PC.

At minimum:

1. Generate an image from a text prompt.
2. Generate an image from a reference image.
3. Generate a video from an uploaded image.
4. Verify the generated video can be decoded.
5. Verify output resolution and frame count.
6. Verify the media API can stream the generated video.
7. Test job cancellation.
8. Test worker recovery.
9. Test model switching.
10. Test memory cleanup.

GitHub-hosted runners do not need to perform large GPU inference tests.

Separate CPU-based CI tests from hardware-dependent GPU integration tests.

Mocks are permitted for isolated automated tests, but never as substitutes for real production AI inference.

# 31. Benchmarking

Create a benchmarking framework for installed AI models.

Measure:

- Model loading time
- Text encoding time
- Denoising time
- VAE decoding time
- Post-processing time
- Total generation time
- Peak VRAM
- Peak system RAM
- GPU utilization
- GPU temperature
- GPU power consumption where available
- Generation resolution
- Frame count
- Frame rate
- Video duration
- Inference steps
- Quantization
- Output file size

Benchmark appropriate configurations across:

- Draft
- Balanced
- High
- Ultra

Record the actual hardware and software environment.

Save reports as:

```text
benchmarks/results.json
benchmarks/results.md
```

Do not fabricate benchmarks.

Do not report theoretical estimates as measured results.

Do not claim a model works until actual inference succeeds.

Use benchmark results to recommend default generation settings.

# 32. Performance requirements

Optimize the application and backend for:

- Smooth mobile navigation
- Efficient image loading
- Efficient video playback
- Lazy loading
- Gallery virtualization
- Limited mobile memory usage
- Network efficiency
- Thumbnail caching
- Background downloads
- Resumable transfers where appropriate
- Responsive FastAPI endpoints
- Efficient database queries
- Safe GPU resource management

Avoid unnecessary recomputation, model reloading, and repeated network requests.

Do not sacrifice reliability for speculative performance optimizations.

# 33. Documentation

Create comprehensive documentation, including:

```text
README.md
docs/ARCHITECTURE.md
docs/MODEL_RESEARCH.md
docs/MODEL_COMPATIBILITY.md
docs/WINDOWS_SETUP.md
docs/MOBILE_SETUP.md
docs/IOS_BUILD.md
docs/IOS_SIDELOADING.md
docs/ANDROID_BUILD.md
docs/DESKTOP.md
docs/DECISIONS.md
docs/API.md
docs/SECURITY.md
docs/BENCHMARKS.md
docs/TROUBLESHOOTING.md
docs/ADDING_MODELS.md
docs/DEVELOPMENT.md
```

Documentation must explain:

- Installation
- Model downloading
- Server startup
- Mobile pairing
- Local network configuration
- Remote access through a private VPN
- GitHub Actions builds
- IPA signing
- Sideloading
- Android installation
- Desktop installation, SmartScreen warnings, and backend control
- Troubleshooting
- GPU compatibility
- Memory optimization
- Updating dependencies
- Adding new models
- Creating releases
- Known limitations

Use real commands corresponding to the implemented repository.

# 34. Non-negotiable engineering requirements

- No fake AI generation.
- No mock inference in production.
- No fabricated benchmarks.
- No fake generation progress.
- No fake model compatibility claims.
- No paid inference APIs.
- No mandatory cloud services.
- No exposed credentials.
- No arbitrary client-side code execution.
- No unsafe model loading by default.
- No unsupported controls presented as functional.
- No unfinished screens presented as complete.
- No placeholder implementation presented as production-ready.
- No unnecessary model duplication.
- No silent failures.
- No blocking the FastAPI event loop with GPU inference.
- No direct public exposure of internal inference services.
- No unnecessary dependencies.
- No committing large model files.
- No fabricated IPA or APK artifacts.
- No claiming builds succeeded without inspecting actual results.
- No requiring Expo Go or Metro for the installed application.
- No requiring a physical Mac.
- No requiring EAS Build.

Use:

- Clean architecture
- SOLID principles where appropriate
- Modular design
- Dependency injection
- Strong typing
- Explicit interfaces
- Structured logging
- Proper error handling
- Reproducible environments
- Comprehensive tests
- Clear documentation

Avoid unnecessary architectural complexity.

# 35. Implementation workflow

Do not attempt to implement everything as a single unverified code dump.

Follow this execution order:

## Phase 1 — Research and environment

- Inspect hardware.
- Inspect installed software.
- Research model candidates.
- Research compatible dependencies.
- Select practical inference providers.
- Document model selection.
- Create architecture and implementation plans.

## Phase 2 — Backend foundation

- Initialize the repository.
- Implement FastAPI.
- Implement the database.
- Implement authentication.
- Implement media storage.
- Implement persistent job queues.
- Implement inference provider interfaces.

## Phase 3 — Real AI inference

- Install GPU-compatible dependencies.
- Integrate an actual image generation model.
- Run real image inference.
- Integrate an actual image-to-video model.
- Run real video inference.
- Implement GPU monitoring.
- Implement model management.
- Benchmark the selected models.
- Resolve memory and compatibility issues.

## Phase 4 — Mobile application

- Build the design system.
- Implement navigation.
- Implement server pairing.
- Implement Home.
- Implement Image Studio.
- Implement Video Studio.
- Implement editing tools.
- Implement generation monitoring.
- Implement Gallery.
- Implement Model Manager.
- Implement Settings.
- Connect everything to the actual backend.

## Phase 4A — Desktop application (P1, after the MVP release)

- Extract shared logic into `packages/` if it is not there already.
- Scaffold the Electron app with the security settings from section 3A.
- Implement backend process control and the tray.
- Implement local auto-pairing.
- Implement the Create, Generation, Gallery, Model Manager, and Settings screens.
- Measure Electron's VRAM use during generation and document it.
- Build the Windows installer in GitHub Actions.

## Phase 5 — Security and reliability

- Review authentication.
- Review network security.
- Review file upload handling.
- Review model downloads.
- Review worker recovery.
- Review job cancellation.
- Review persistent storage.
- Run security tests.

## Phase 6 — Build automation

- Configure GitHub Actions.
- Build the Android APK.
- Build the unsigned iOS IPA.
- Validate both artifacts.
- Configure release publishing.
- Document signing and installation.

## Phase 7 — Final validation

- Run all tests.
- Fix discovered errors.
- Perform end-to-end testing.
- Benchmark actual inference.
- Review the repository.
- Update documentation.
- Create the first stable release when all required checks pass.

Use meaningful Git commits for each milestone.

Use feature branches and pull requests for major changes.

Review changes before merging into the main branch.

If a model fails on my hardware, investigate and attempt supported optimizations. If it still cannot run reliably, select the best verified alternative.

Never hide failures or unresolved limitations.

# 36. Definition of done

The project is complete only when the following workflow genuinely works:

1. I start the FastAPI backend on my Windows PC.
2. The backend detects my RTX 5080.
3. I download and configure the selected local AI models.
4. GitHub Actions successfully generates a valid unsigned `LocalAIStudio.ipa`.
5. The IPA is available through GitHub Releases.
6. I download and sign it using 3uTools or Sideloadly.
7. I install it on my iPhone 14 Pro Max.
8. I open the application without Expo Go or Metro.
9. I securely pair the application with my PC.
10. I enter an image generation prompt.
11. My RTX 5080 generates a real image.
12. The application displays the generated image.
13. I select the image and enter a motion prompt.
14. My RTX 5080 generates a real video.
15. I monitor actual generation progress from my phone.
16. I preview the generated video using the native video player.
17. I save the generated video to iOS Photos.
18. I can repeat generation using different models and settings.

Desktop (P1):

19. I install `LocalAIStudio-Setup-<version>.exe` from GitHub Releases.
20. The desktop app finds the backend, starts it if it is stopped, and connects to it over `127.0.0.1` with a real device token.
21. I generate an image and a video from the desktop app and watch real progress.
22. A job I start on the phone appears live in the desktop queue, and the reverse.
23. I can revoke the phone's access from the desktop app.

The MVP (`v0.1.0`) is done when steps 1–18 work. The desktop steps are required for the first P1 release.

If physical iPhone testing requires my participation, clearly identify that remaining verification step rather than claiming it was completed.

# 37. Final deliverables

Deliver:

- Complete React Native application
- Electron desktop application with backend control
- Shared TypeScript packages (API client, types, core logic, design tokens)
- Complete FastAPI backend
- Real local AI inference integration
- Image generation support
- Image editing support
- Image-to-video support
- Text-to-video support
- GPU monitoring
- Persistent generation queue
- Model management
- Secure authentication
- Automated Windows installation
- Comprehensive documentation
- Automated tests
- Real benchmark reports
- GitHub Actions workflows
- Valid unsigned iOS IPA
- Installable Android APK
- Windows desktop installer
- GitHub Releases
- Complete source code

Project name: **Local AI Studio**

Build this as a premium, extensible, private, self-hosted alternative to commercial AI image and video generation platforms.

The final application must provide the best practical AI generation quality for my RTX 5080 while delivering a polished, native mobile experience.

Begin by inspecting the environment and researching the best compatible models. Then proceed with implementation, testing, benchmarking, and deployment. Do not stop after producing a plan.

# 38. Future ideas (P2, after the core is stable)

These are not required for any release. Build one only when the earlier tiers are done and it is still useful. Each needs its own decision log entry.

- **Prompt assistant**: an optional small local LLM that expands a short idea into a detailed prompt, or a motion prompt for video. It shares the GPU, so it must load and unload around generation jobs and never run during one.
- **Seed and preset explorer**: submit one prompt with N seeds or several presets as one batch, and show the results as a comparison grid.
- **Overnight queue**: schedule large batches or long video jobs to run at set hours, with a summary in the morning.
- **Projects**: group prompts, references, generations, and edits into a named project, with its own history.
- **Image-to-video storyboard**: chain several image-to-video clips by using each clip's last frame as the next clip's first frame, then join them with FFmpeg.
- **Character and style consistency**: save a reference set (face, product, or style LoRA plus reference images) and reuse it across generations.
- **Prompt library**: saved prompts and negative prompts with tags, shared between mobile and desktop.
- **Export presets**: one-tap exports for common targets (for example 9:16 vertical MP4 at a fixed bitrate, or a looping GIF).
- **Usage statistics**: local-only charts of GPU hours, jobs per model, average generation time, and disk use over time.