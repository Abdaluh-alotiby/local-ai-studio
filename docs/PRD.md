# Local AI Studio — Product Requirements

Status: working baseline · December 7, 2026

## Purpose

Let people create and manage images and videos using models on their own Windows GPU. The desktop and React Native clients share one gateway and job queue. Mobile users can connect over a private network and return to running jobs after losing the connection.

## Users and outcomes

| User | Outcome |
| --- | --- |
| Studio operator | Set up the backend, install verified models, monitor the worker, and recover failed downloads or jobs. |
| Creator | Sign in or connect a device, choose a model, create or edit media, and save or export results. |
| Film or persona creator | Reuse characters and reference media across scenes, review results, and regenerate individual outputs. |

## Functional requirements

| ID | Area | Requirement and acceptance criteria |
| --- | --- | --- |
| PRD-01 | Connection and identity | The client can check a server URL, authenticate with the server's configured account or pairing flow, restore a valid session, and show distinct invalid URL, unreachable server, invalid credential, and expired session states. In account mode, OTP verification and cross-account isolation are enforced by the gateway. |
| PRD-02 | Dashboard | Show worker availability, queue state, and server resources where supported. Status becomes actionable when disconnected or when the worker is unavailable. |
| PRD-03 | Create | Offer text/image-to-image and text/image-to-video according to installed model capabilities. Selecting presets, dimensions, frame counts, clips, seeds, or prompts must produce a valid request or a visible validation error. Show the model and settings used by a submitted job. |
| PRD-04 | Video edit and extend | Video-to-video takes a source clip and edit prompt and keeps source audio where present. Extend adds frames to a source clip through a separate action. Eligibility and upload limits are explained before submission. |
| PRD-05 | Jobs | Show queued, running, completed, failed, and cancelled states. Restore history on reconnect. For eligible jobs, support cancellation, retry, preview, output navigation, and deletion with confirmation. Show actionable errors. |
| PRD-06 | Gallery | Browse images and videos, open a result, search and filter, favorite, manage collections, and delete or restore eligible media. Downloads, sharing, and Photos behavior are verified on platforms that expose those capabilities. |
| PRD-07 | Models | Show model availability, capabilities, license, size, and download state. Allow authorized installation and verification using pinned file sizes and SHA-256. LTX 2.3 appears as a separate video model with only its validated tasks and presets. |
| PRD-08 | Films | Create a film draft, add characters and scenes, generate previews and scene clips, and review or retry individual stages. Show which work is pending and prevent stale scene settings from being used. |
| PRD-09 | Personas and try-on | Create a persona with reference media, manage its details, run supported generation, and review results. Virtual try-on accepts the required inputs and shows clear validation and progress. |
| PRD-10 | Settings | Show connection settings and available diagnostics, logs, and device or account actions. Support English and Arabic with readable right-to-left layouts. Owner-only controls are enforced server-side. |

## System constraints

- Run inference locally. Model downloads may contact an upstream repository for pinned artifacts.
- Separate account jobs and media at the API and storage layers. Private media requests require authorization.
- Keep the existing models and task defaults available when adding a model.
- The audit covers all reachable app routes and controls on a disposable account. Playwright verifies the Expo web target. Native camera, Photos, notifications, native sharing, and installed builds require separate device evidence.

## Release evidence

- Record each audited workflow as passed, failed, blocked, or native-only, with the test target and any simulated services identified.
- Record reproducible UI issues with steps, expected and observed results, severity, and evidence. Review the findings before making UI fixes.
- For LTX 2.3, record downloader and integrity verification results separately from inference results.
- See [Unit test plan](UNIT_TEST_PLAN.md) for the case matrix.
