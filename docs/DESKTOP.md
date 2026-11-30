# Desktop app (Windows)

`apps/desktop` is an Electron app for the PC that runs the studio, or for another Windows PC on the
same network. It does everything the phone app does, plus the things only the PC can do: start and
stop the backend, show logs, free GPU memory, manage models and pair or sign out other devices.

The installer contains the desktop app only. The backend, Python and the models stay in the studio
folder you set up with `scripts\setup.ps1` ([WINDOWS_SETUP.md](WINDOWS_SETUP.md)).

## Install

Download one of these from GitHub Releases:

| File | Use |
|---|---|
| `LocalAIStudio-Setup-<version>.exe` | Installer. Per-user (`%LOCALAPPDATA%\Programs`), no admin prompt, Start menu and desktop shortcuts, uninstalls from Settings → Apps. |
| `LocalAIStudio-<version>-win-x64.zip` | Portable. Unzip anywhere and run `LocalAIStudio.exe`. |

Check the download against `SHA256SUMS.txt` first:

```powershell
Get-FileHash .\LocalAIStudio-Setup-0.1.0.exe -Algorithm SHA256
```

### SmartScreen

Release builds are **unsigned** unless the repository has a code-signing certificate configured
(see [Signing](#signing)). Windows SmartScreen therefore shows "Windows protected your PC" the first
time. If the checksum matches, choose **More info → Run anyway**. Windows remembers the choice for
that file. Nothing in the app needs administrator rights.

## First run

- **On the studio PC**: choose **Use this PC**. If the app isn't inside the studio folder, it asks
  for that folder (the one with `scripts\start.ps1`, `backend\` and `models\registry.yaml`). It
  starts the backend if needed and signs in with the local bootstrap secret (below). No code to type.
- **On another PC**: choose **Pair with a PC**, enter `http://<studio-pc>:8420` and the 8-character
  code from the studio PC (**Devices** in the desktop app there, or `.\scripts\pair.ps1`).

## What it does

| Screen | |
|---|---|
| Create | Three panes: parameters, canvas, session history. Text to image, image to image, text to video, image to video, with the same presets, aspect ratios, durations and validation as the phone. Drop, paste or pick an input image. Live sampler steps and previews over the WebSocket. Masked editing (inpainting) is shown as unavailable, because no inpainting model is installed. |
| Gallery | Filters, prompt search, multi-select (Ctrl/Shift+click), batch delete, viewer, compare 2–4 results side by side or with an A/B slider. Drag a result out to Explorer or another app; drag a file in to use it as input. "Use these settings" and "Regenerate" copy the exact parameters and seed. |
| Queue | Active and finished jobs, cancel, retry, pause or resume the queue. |
| Models | Installed and available models with size and license, download with confirmation, pause, resume, cancel, load, unload, set default, remove, disk usage. |
| Devices | Pairing code and QR (drawn locally, never fetched), expiry countdown, the PC's addresses, paired devices with **Sign out**. |
| Server | Start, stop, restart the backend; worker and engine state; free GPU memory; idle-unload timer; live logs from the gateway, worker and engine; open the logs folder. |
| Settings | Theme, English or Arabic (the whole layout switches to right-to-left without a restart), notifications, start the backend on launch, close to tray, hardware acceleration, connection, shortcuts. |

The sidebar always shows the GPU (VRAM, load, temperature, power), system RAM and the queue.
The app keeps running in the tray when the window is closed (unless **Close to tray** is off) and
shows a Windows notification when a job finishes or fails while the window is hidden.

### Shortcuts

| Keys | |
|---|---|
| Ctrl+1 … Ctrl+7 | Create, Gallery, Queue, Models, Devices, Server, Settings |
| Ctrl+, | Settings |
| Ctrl+Enter | Generate (Create) |
| Esc | Cancel the focused job (Create), close the viewer or a dialog |
| / | Focus the prompt (Create) or the search box (Gallery) |
| Ctrl+F | Focus the search box (Gallery) |
| ← / → | Previous / next in the viewer (mirrored in Arabic) |
| F | Favorite in the viewer |
| Delete | Delete in the viewer, or the selection in the gallery (asks first) |

## Security model

- The renderer is sandboxed: `contextIsolation`, `sandbox`, no Node integration, `webSecurity` on.
  It's served from a custom `app://bundle` scheme with a strict Content-Security-Policy (no remote
  scripts, no `eval`, connections only to the app's own schemes).
- The renderer never sees a token or opens a socket. The main process holds the API client and the
  WebSockets; the renderer calls an allowlisted set of API methods over IPC, and every IPC message
  is validated (sender, channel, shape) before it runs.
- Media goes through `las-media://`, which the main process proxies to the API with the device
  token (Range requests supported for video). Media ids are validated as 32-character hex; no
  paths or URLs from the renderer reach the network.
- Navigation away from the bundle, redirects, new windows, `<webview>` and every permission
  request are refused. Only a short allowlist of `https` links (documentation) opens, in the
  default browser.
- Device tokens are encrypted with Electron `safeStorage` (Windows DPAPI: only this Windows user on
  this PC can decrypt them) in `%APPDATA%\Local AI Studio\session.bin`. Signing the device out on
  the Devices screen, from any device, revokes them on the server immediately.
- **Local sign-in.** `POST /api/v1/auth/local` needs a loopback request *and* the header
  `X-Local-Bootstrap` with a secret the gateway writes on every start to
  `data\secrets\local-bootstrap.token`. That file's ACL allows only the Windows account that runs
  the studio, so other users and services on the PC can't mint tokens just by reaching 127.0.0.1.
  The result is an ordinary device token that shows up on the Devices screen and can be revoked.
- The app runs only the studio's own `scripts\start.ps1`, `stop.ps1` and `restart.ps1`, from a
  folder it has checked is a studio install. It never runs anything a client sends.

## GPU memory

Electron draws with the GPU, and on a 16 GB card every megabyte matters for the video models.
Measured on an RTX 5080 with models unloaded (`e2e/live.spec.ts`, `nvidia-smi` before and after
starting the app):

| | Hardware acceleration on | Off |
|---|---|---|
| App idle | about 45 MB | about 0 MB (within noise) |
| Playing a generated video | about 70 MB | about 0 MB (within noise) |

So the app costs well under 1% of VRAM. Still, when free VRAM drops below 1.2 GB (a 14B video
job is running) the gallery stops autoplaying video and shows a poster with a play button, and the
sidebar offers to turn hardware acceleration off. That setting takes effect after a relaunch.

The app never changes the NVIDIA driver's *CUDA Sysmem Fallback Policy*; see
[TROUBLESHOOTING.md](TROUBLESHOOTING.md) for what it does.

## Development

```powershell
pnpm install
node node_modules/electron/install.js     # pnpm doesn't run Electron's install script
pnpm --filter @las/desktop dev             # hot reload
pnpm --filter @las/desktop typecheck
pnpm --filter @las/desktop test            # vitest: IPC contract, security, protocols, renderer
pnpm --filter @las/desktop build
pnpm --filter @las/desktop e2e e2e/app.spec.ts   # Playwright drives the real Electron app against a mock studio
```

The live suite runs against the real studio and GPU on this PC. It generates an image, queues a job
as a second device and cancels it from the desktop, signs that device out and measures VRAM:

```powershell
pnpm --filter @las/desktop build
$env:LAS_E2E_LIVE='1'; pnpm --filter @las/desktop e2e e2e/live.spec.ts
```

Useful switches: `--smoke-test` (loads the renderer under the production CSP, prints `SMOKE_OK`
and exits), `LAS_USER_DATA` (use a separate profile folder), `LAS_HOME` (the studio folder).

### Packaging

```powershell
cd apps\desktop
pnpm package        # release\LocalAIStudio-Setup-<version>.exe and release\LocalAIStudio-<version>-win-x64.zip
```

If packaging fails with `EBUSY … app.asar`, another Electron program (an editor, a file preview)
has the old `release\win-unpacked\resources\app.asar` open. Close it, or package into a fresh
folder: `npx electron-builder --win --publish never --config.directories.output=release-next`.

### Signing

`build-desktop.yml` signs the installer when the repository secrets `WIN_CSC_LINK` (a base64
`.pfx`) and `WIN_CSC_KEY_PASSWORD` are set. Without them it builds unsigned and the release notes
say so. Never commit a certificate.

### CI

| Workflow | Runs |
|---|---|
| `desktop-tests.yml` | typecheck, build, vitest, smoke test, Playwright against the mock studio (windows-latest) |
| `build-desktop.yml` | the above plus the NSIS installer and zip, a smoke test of the packaged exe, checksums |
| `release.yml` | on a tag: attaches the installer and zip to the GitHub Release with their SHA-256 |
