# Security

Local AI Studio runs on your own PC and serves your own devices. It has no cloud component, no
accounts and no telemetry. This page describes what it protects and how.

## Threat model

| Threat | Mitigation |
|---|---|
| Someone else on your Wi-Fi uses your GPU or reads your media | Every API call except `/health` needs a bearer token. Tokens are issued only by pairing with a single-use, 5-minute code shown on the PC's screen. Pairing attempts are rate-limited, and each code locks after 5 failures. |
| A stolen phone | Revoke the device in the app (Settings → Devices) or with `POST /auth/revoke`. Access tokens expire after 1 hour, and refresh tokens rotate on every use. |
| Token theft from the database | Tokens and pairing codes are stored only as SHA-256 hashes. |
| Remote code execution through workflows | Clients can't send ComfyUI graphs, node names, file paths, URLs or code. The server builds every graph from its own templates with typed parameter bindings. |
| Malicious model files | Models come only from the pinned registry (exact Hugging Face revision) and are verified by SHA-256. Only `.safetensors` files are accepted; pickle formats (`.ckpt`, `.pt`, `.pth`, `.bin`) are refused. |
| Malicious uploads | Uploads are checked by content type, size (40 MB) and pixel count. They're decoded with Pillow and re-encoded to PNG, so metadata and any embedded payload are dropped. |
| Path traversal | Every file served goes through `safe_path()`, which refuses anything outside the media root. |
| ComfyUI exposed to the network | ComfyUI binds to `127.0.0.1` only, and `doctor.ps1` verifies this. Only the gateway is reachable from the LAN. |
| Exposure to the internet | Don't port-forward 8420. Use Tailscale for access away from home. |
| Secrets in logs | Log output returned by the API is redacted: bearer tokens, and values after `token`, `authorization`, `password`, `secret` or `hf_` keys, plus Hugging Face tokens. |
| Secrets in git | `.gitignore` excludes `.env`, keys, keystores, provisioning profiles, the database, media and model weights. CI never receives Apple credentials: the iOS build is unsigned. |

## Not in scope

- TLS on the LAN. Traffic on your home network is plain HTTP. Tailscale encrypts traffic between
  devices (WireGuard). If you need TLS on the LAN, put a reverse proxy in front of the gateway.
- Multiple users with different permissions. Every paired device has full access.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository instead of a public issue.
