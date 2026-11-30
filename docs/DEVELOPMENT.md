# Development

## Prerequisites

| Tool | Version | Used for |
|---|---|---|
| Node.js | 24 (`.nvmrc`; 22+ works) | Mobile app and shared packages |
| pnpm | 12.3.4 (`packageManager` in `package.json`; `corepack enable`) | JS workspace |
| uv | latest | Python 3.12–3.13 backend environment |
| Git, FFmpeg | any recent | Setup, video encoding and probing |
| Windows PC with an NVIDIA RTX GPU | see [WINDOWS_SETUP.md](WINDOWS_SETUP.md) | Anything that generates |

Most backend tests and all JS checks run without a GPU (CI runs them on Linux and Windows).

## Layout

```
backend/studio/
  api/            FastAPI gateway: routes, schemas, auth deps, error envelope, WebSockets
  inference/      ComfyUI provider (process control, progress, previews), template filling
  model_manager/  registry loader, pinned/verified/resumable downloader, CLI
  monitoring/     NVML GPU telemetry, Windows keep-awake
  worker.py       single GPU worker: claims jobs, OOM retry, stall watchdog, idle unload
  jobqueue.py     SQLite (WAL) job queue and event log
  supervisor.py   starts and restarts the gateway and the worker
  bench.py, e2e.py, api_sweep.py   real-hardware benchmark, end-to-end and API checks
apps/mobile/      Expo Router app (src/app = screens, src/components, src/lib, src/i18n)
packages/types    TypeScript types generated from the backend's OpenAPI schema
packages/api-client, core, design-tokens   shared client, helpers, theme
models/registry.yaml, workflows/           the only models and graphs the server will run
```

The architecture and the reasons behind it are in [ARCHITECTURE.md](ARCHITECTURE.md) and
[DECISIONS.md](DECISIONS.md).

## Backend

```powershell
cd backend
uv sync
uv run python -X utf8 -m pytest -q
uv run ruff check studio tests
```

Run the whole stack with `..\scripts\start.ps1`; it needs the ComfyUI runtime from `setup.ps1`.
Checks against the running server:

```powershell
uv run python -X utf8 -m studio.e2e --only t2i,cancel     # real jobs through the public API
uv run python -X utf8 -m studio.api_sweep                 # every endpoint and error code
```

Both pair through the loopback-only `/auth/local`, and both revoke their test device when they
finish.

## Mobile app

```powershell
pnpm install
pnpm --filter @las/mobile start          # Metro; open in a development build on the phone
pnpm typecheck
pnpm test
pnpm --filter @las/mobile lint
pnpm --filter @las/mobile doctor
```

The app uses native modules (camera, secure store, media library, video), so use a development
build (`npx expo run:ios` / `run:android`) rather than Expo Go if a module is missing.

## Desktop app

See [DESKTOP.md](DESKTOP.md#development) for commands, the live GPU suite and packaging.

### Web harness (for quick UI checks on the PC)

```powershell
$env:LAS_API_HOST='127.0.0.1'; $env:LAS_CORS_ORIGINS='["http://localhost:8081"]'; .\scripts\restart.ps1
pnpm --filter @las/mobile exec expo start --web --port 8081
```

Pair by entering `http://127.0.0.1:8420` and a code from `.\scripts\pair.ps1`. In the browser,
tokens live in `sessionStorage` (on phones they're in the iOS Keychain or Android Keystore via
SecureStore). Icons from `expo-symbols` don't render on the web. That's expected, and not a bug.
Revoke the browser's device afterwards (Settings → Paired devices).

## API types

The backend is the source of truth. After changing `backend/studio/api/schemas.py` or a route:

```powershell
pnpm gen:types       # exports packages/types/openapi.json and regenerates src/schema.ts
```

CI exports the schema again and fails if either file is out of date.

## Conventions

- **Errors.** Every error is an `ApiError(code, message, details)` with a stable `code`; see
  [API.md](API.md). The app maps codes to translated messages, so don't rename codes.
- **i18n.** Every user-facing string goes in `apps/mobile/src/i18n/en.ts` and `ar.ts`. A test
  checks that both have the same keys and plural forms. Arabic is right-to-left.
- **React.** The React Compiler is on. No `setState` in effects: derive state during render.
  Reanimated shared values use `.set()`.
- **No new trust boundaries.** Clients never send file paths, URLs, graphs or code. Every new
  parameter goes through the registry's capability schema.
- **Secrets.** None in the repo. `.env`, `data/` (models, media, database, keys) and logs are
  git-ignored. CI runs gitleaks.

## CI

| Workflow | Runs |
|---|---|
| `backend-tests.yml` | ruff and pytest on Windows and Ubuntu |
| `mobile-tests.yml` | typecheck, tests, lint, expo-doctor, iOS and Android JS export, OpenAPI drift, `pnpm audit`, `pip-audit`, gitleaks |
| `build-ios.yml` | unsigned IPA ([IOS_BUILD.md](IOS_BUILD.md)) |
| `build-android.yml` | release APK (signed with your key if the `ANDROID_KEYSTORE_*` secrets are set, otherwise the debug key) |
| `desktop-tests.yml` | desktop typecheck, build, vitest, smoke test and Playwright against a mock studio (Windows) |
| `build-desktop.yml` | desktop NSIS installer and portable zip (signed if `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` are set) |
| `release.yml` | on a `vX.Y.Z` tag: all of the above, then a GitHub Release with the IPA, the APK, the desktop installer and zip, the backend zip and `SHA256SUMS.txt` |
