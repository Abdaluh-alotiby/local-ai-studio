# Local AI Studio — Full-Stack AI Image & Video Generation Platform

Act as a senior software architect, full-stack engineer, AI inference engineer, React Native developer, UI/UX designer, cybersecurity engineer, and DevOps engineer.

Your mission is to research, design, implement, test, benchmark, and deploy a complete production-ready local AI image and video generation platform.

The platform must consist of a modern React Native mobile application connected to a FastAPI backend running on my Windows PC. All AI inference must execute locally on my NVIDIA GPU.

Do not simply provide code snippets, recommendations, or an implementation plan. Actually build the application, create the necessary files, install dependencies, run tests, perform real inference, fix errors, and configure automated builds.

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
5. Verify Blackwell compatibility.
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

# 4. AI image generation models

Research and evaluate the latest officially released compatible models, including:

- FLUX.1
- Newer FLUX variants
- Z-Image Turbo
- Stable Diffusion XL
- Qwen-Image
- Other newer high-quality open-weight models

Treat these as research candidates, not mandatory selections.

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

- Latest officially released LTX models, including LTX-2.5 if publicly available
- Wan 2.2 I2V A14B
- Wan 2.2 TI2V 5B
- HunyuanVideo
- Stable Video Diffusion
- Other newer open-weight video generation models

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
React Native Mobile Application
                |
          HTTPS / REST
          WebSockets
                |
          FastAPI Gateway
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
         Mobile Application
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

The architecture must allow future models to be integrated without rewriting the entire backend or mobile application.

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
- Creation date
- Source media references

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
│   └── mobile/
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
│       ├── backend-tests.yml
│       ├── mobile-tests.yml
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

Clearly document free Apple signing limitations.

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

# 29. GitHub Actions CI/CD and releases

Create workflows for:

- Backend tests
- Mobile tests
- TypeScript type checking
- Linting
- Security checks
- iOS builds
- Android builds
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

If physical iPhone testing requires my participation, clearly identify that remaining verification step rather than claiming it was completed.

# 37. Final deliverables

Deliver:

- Complete React Native application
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
- GitHub Releases
- Complete source code

Project name: **Local AI Studio**

Build this as a premium, extensible, private, self-hosted alternative to commercial AI image and video generation platforms.

The final application must provide the best practical AI generation quality for my RTX 5080 while delivering a polished, native mobile experience.

Begin by inspecting the environment and researching the best compatible models. Then proceed with implementation, testing, benchmarking, and deployment. Do not stop after producing a plan.