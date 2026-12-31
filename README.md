# Local AI Studio

Generate images and videos on your own Windows PC's NVIDIA GPU, and drive it from your iPhone or
Android phone. Generation runs on your PC, and access uses device pairing or optional free email accounts.

```
iPhone / Android / Windows desktop app ──(LAN or Tailscale, paired token)──► FastAPI gateway :8420
                                                              │  SQLite job queue + events
                                                              ▼
                                                         GPU worker ──► ComfyUI (127.0.0.1 only) ──► RTX GPU
```

## What it does today (v0.9.2.1 pre-release)

| | Verified on an RTX 5080 16 GB |
|---|---|
| Text-to-image, image-to-image | **Z-Image Turbo** (Apache-2.0). 1024×1024 in about 6 s warm |
| Image-to-video (quality) | **Wan 2.2 I2V 14B FP8** with 4-step LoRAs (Apache-2.0). 832×480, 81 frames in 68 s |
| Image-to-video, text-to-video (fast) | **Wan 2.2 TI2V 5B** (Apache-2.0). 832×480, 49 frames in about 21 s warm |
| Phone app | Pair by QR, create with presets, live progress and previews, gallery with collections, search and favorites, save to Photos, share, model downloads, server settings, logs. English and Arabic (RTL) |
| Desktop app | Windows (Electron): the same studio on the PC plus backend start/stop, logs, model manager, pairing QR and device sign-out, multi-pane create, drag and drop, compare with an A/B slider, shortcuts, tray and notifications. Costs about 45 MB of VRAM ([docs/DESKTOP.md](docs/DESKTOP.md)) |
| Server | Persistent queue that survives restarts, idle auto-unload, CUDA OOM recovery, GPU-stall watchdog, SHA-256-verified resumable model downloads |

Every number comes from [docs/BENCHMARKS.md](docs/BENCHMARKS.md), produced by
`.\scripts\benchmark.ps1` on real hardware.

**The Dreamer / الحالم** adds local text and image chat with Qwen3-VL 8B Instruct Heretic 1.3.0
on desktop, iPhone, and Android. Enable it in Settings to browse or start conversations.
Press **Load** before sending a new message.
To generate media, enter a prompt and choose **Make image** or **Make video**, or use
`/image` or `/video` followed by your prompt. Studio runs these requests through its regular job queue.

## Quick start

1. **PC** (Windows 11, NVIDIA RTX with 12 GB+ VRAM, 32 GB+ RAM; 64 GB for the 14B video model):
   ```powershell
   .\scripts\setup.ps1      # asks before every large download
   .\scripts\start.ps1
   .\scripts\pair.ps1       # shows a QR code
   ```
   Details: [docs/WINDOWS_SETUP.md](docs/WINDOWS_SETUP.md).
2. **iPhone**: download `LocalAIStudio.ipa` from GitHub Releases, sign and install it with
   Sideloadly or 3uTools ([docs/IOS_SIDELOADING.md](docs/IOS_SIDELOADING.md)), then scan the QR code.
3. **Android**: install `LocalAIStudio.apk` from GitHub Releases, then scan the QR code.
4. **Windows desktop** (optional): run `LocalAIStudio-Setup-<version>.exe` from GitHub Releases on the
   studio PC and choose **Use this PC** ([docs/DESKTOP.md](docs/DESKTOP.md); it's unsigned, so
   SmartScreen asks once).

Away from home: install Tailscale on the PC and the phone and pair with the Tailscale address.
Never port-forward 8420.

## Repository

| Path | What |
|---|---|
| `backend/` | FastAPI gateway, GPU worker, model manager, benchmarks (Python 3.12, uv) |
| `apps/mobile/` | Expo / React Native app for iOS and Android |
| `apps/desktop/` | Electron app for Windows (installer and portable zip) |
| `packages/` | Shared TypeScript: `types` (generated from OpenAPI), `api-client`, `core`, `design-tokens` |
| `models/registry.yaml` | Pinned model files: exact Hugging Face revisions, sizes, SHA-256, licenses, presets |
| `workflows/` | Server-owned ComfyUI graph templates (clients can never send graphs) |
| `scripts/` | Windows setup, doctor, start/stop, pairing, benchmarks, update |
| `.github/workflows/` | CI, the unsigned IPA build, the APK build, the desktop installer and tagged releases |

## Documentation

- [Windows setup](docs/WINDOWS_SETUP.md), [Troubleshooting](docs/TROUBLESHOOTING.md)
- [iOS build](docs/IOS_BUILD.md) and [iOS sideloading](docs/IOS_SIDELOADING.md)
- [Desktop app](docs/DESKTOP.md)
- [API](docs/API.md), [Architecture](docs/ARCHITECTURE.md), [Decisions](docs/DECISIONS.md)
- [Model research](docs/MODEL_RESEARCH.md), [Adding models](docs/ADDING_MODELS.md), [Benchmarks](docs/BENCHMARKS.md)
- [Development](docs/DEVELOPMENT.md), [Security](SECURITY.md)

## License

MIT for this code ([LICENSE](LICENSE)). Each model keeps its own license, shown in the app before
download; all current defaults are Apache-2.0.
