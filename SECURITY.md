# Security policy

Local AI Studio runs generation on your PC. It supports device pairing and optional free email accounts. The model downloader uses external model repositories, and email verification uses the SMTP service configured by the operator.

## Versions

Test on the [latest published release or prerelease](https://github.com/Abdaluh-alotiby/local-ai-studio/releases) when possible. Include the exact tag or commit in your report. The current prerelease line is **0.9.x**.

## Reporting vulnerabilities

If GitHub shows **Report a vulnerability**, use the private form on the [repository advisories page](https://github.com/Abdaluh-alotiby/local-ai-studio/security/advisories). If the form is unavailable, contact the maintainer privately. To request a private channel, [open a repository issue](https://github.com/Abdaluh-alotiby/local-ai-studio/issues/new) titled **Private security contact requested** and leave out the vulnerability details.

In the private report, include the affected component and version, the access mode in use, a short description of what happened, and the impact you observed. Use test accounts and sample media where possible. Remove credentials, verification codes, private prompts and media, and account data from any logs or attachments. Coordinate disclosure with the maintainer before sharing details publicly.

## Access and data boundaries

| Mode | Access and storage |
| --- | --- |
| Device pairing | A short-lived pairing code authorizes a device. Paired devices share the studio's queue, gallery, and settings. Revoke a lost or retired device in **Settings → Devices**. |
| Free email accounts (`LAS_ACCOUNT_MODE=true`) | Registration requires an email verification code. Authenticated sessions scope jobs and private media to the account's database and storage. Review of flagged content requires the reviewer role and is audited. |

Account isolation applies at the gateway and worker. The PC operator and anyone with equivalent filesystem access can access local storage and backups. See [Account architecture](docs/ACCOUNT_ARCHITECTURE.md).

## Running the studio safely

- Keep ComfyUI on loopback. For remote access, use a private network such as Tailscale. Avoid forwarding the gateway's port `8420` to the internet.
- Device pairing can use HTTP on a trusted LAN. Email account mode requires HTTPS for direct requests from outside loopback. If you terminate TLS in a reverse proxy, restrict access to the HTTP upstream.
- The standard model downloader verifies registry hashes for model files. Install custom ComfyUI nodes and external model runtime code only from sources you trust. They execute on the Studio PC.
- Keep `.env`, SMTP credentials, Hugging Face tokens, signing keys, and local databases and backups out of commits and issue attachments.
