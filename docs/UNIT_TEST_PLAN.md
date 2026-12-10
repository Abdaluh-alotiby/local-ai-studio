# Local AI Studio — Unit Test Plan

This document specifies tests and expected results. Execution results are recorded separately. Requirements are defined in [PRD.md](PRD.md).

## Unit cases

| Case | Area | Input or condition | Expected |
| --- | --- | --- | --- |
| U01 | URL normalization | Empty input, malformed URL, URL with path and trailing slash, IPv4, and IPv6 | Invalid input gives actionable feedback. Valid URLs normalize consistently for health and auth requests. |
| U02 | Account state | Unverified, verified, wrong password, expired session, and logout | Only a verified authenticated session opens private routes. Logout clears session state. |
| U03 | Account isolation | Job or media identifiers from a second account | The caller cannot read, stream, retry, mutate, or delete the second account's data. |
| U04 | Capability selection | Installed, unavailable, and incompatible models for each task | Only compatible installed models can submit a job. Existing defaults stay stable. |
| U05 | Presets and parameter validation | Boundary sizes, frame rules, wrong task, absent prompts or inputs, and invalid numeric values | Form and gateway agree on valid payloads and explain rejected values. |
| U06 | Video input | Malformed file, oversized file, invalid duration, different aspect ratios, silent clip, clip with audio | Reject invalid clips. Prepare valid inputs for the selected model and preserve the source soundtrack when applicable. |
| U07 | Queue and job lifecycle | Repeated idempotency key, progress updates, cancellation, timeout, OOM, retry | Avoid duplicate jobs, support legal status transitions, and retain actionable job errors and source references. |
| U08 | Gallery queries and mutations | Search, pagination, collections, favorites, delete, restore | Filters and state updates reflect the active account and operation outcomes. |
| U09 | Media playback authorization | Signed-in versus signed-out or wrong account, full and range requests | Authorized playback works. Private media stays inaccessible to other sessions. |
| U10 | Downloader | Valid pinned artifacts, interrupted transfer, wrong size or hash, insufficient storage | Persist a resumable transfer and accept a file only after verification. Integrity and storage failures stop installation. |
| U11 | LTX 2.3 registry and graph | Pinned LTX 2.3 files, task bindings, preset bounds and workflow output | Every declared task produces an internally valid ComfyUI graph from accepted inputs. |
| U12 | Films | Draft edits, changed reference, repeated generation, failed stage | Preserve scene order and references. Retry the correct stage and invalidate outdated results. |
| U13 | Personas and try-on | Missing references, invalid job parameters, upload failures, successful result | Validate inputs, preserve intended references, and show resulting job and media. |
| U14 | Localization | English and Arabic, missing keys, plural variants, long labels | No raw translation keys. Arabic layout and controls reflect the selected direction. |
| U15 | Client cache and reconnect | Account switch, expired credentials, connection recovery | Clear private cached state on identity change and refresh jobs and media after reconnect. |

## Playwright audit matrix

Use disposable account data and synthetic media. Record desktop-width and phone-width browser coverage and browser console errors. Test enabled controls and negative paths before collecting confirmation-dependent outcomes.

| Group | Workflows |
| --- | --- |
| A01 — Connect | Server entry and validation, sign-in, registered account gating, refresh, logout, and pairing affordances. |
| A02 — Home | Health and resource display, tabs, queue affordances, navigation to recent data. |
| A03 — Create | Model and preset selection, prompt suggestions, text/image generation, video generation, video edit, validation, media picker, job submission and result navigation. |
| A04 — History and job | Status filters, detail, preview, cancel, retry, delete, load saved output. |
| A05 — Gallery and media | Search, filters, favorite, collections, edit and extend entry points, deletion and restore, playback, and download. |
| A06 — Models | Catalog, detail, license, install controls, progress, pause/resume, and verification states depending on permissions. |
| A07 — Films | List, draft form, characters and scenes, detail, processing states, result actions. |
| A08 — Personas and try-on | List, create, select or upload references, invalid inputs, submit, review result states. |
| A09 — Settings and diagnostics | Language and RTL, identity, device and account actions, logs, settings, owner permissions, and disconnection. |
| A10 — Native-only | Camera, native picker and Photos, sharing sheet, push notifications, and installed-build lifecycle. Track separately when no device run is available. |

## Running and reporting

- Backend: run `uv run --project backend pytest backend/tests` and the separate account suite under its required configuration. Use an isolated data directory.
- Shared and client units: run `pnpm test`, `pnpm typecheck`, and `pnpm lint`.
- Model: run the repository downloader and verifier, validate the real ComfyUI graph, then run draft inference if the runtime and weights are available.
- Each finding includes case ID, app target, reproduction steps, expected and observed outcome, and any limitation on coverage.
