# Free accounts: architecture and rollout status

## Existing components and risks

The original gateway uses device pairing, a shared `studio.db` for jobs, prompts,
films, personas, media references and events, and a shared media directory. The
worker claims jobs directly from that shared database. Several routes return all
users' records after authenticating a paired device. The WebSocket broadcasts
job events. Consequently, an account check added only to `/jobs` would not
isolate galleries, film records, the worker, previews, or real-time events.

## New data boundaries

`LAS_ACCOUNT_MODE=true` enables email accounts and scopes the gateway and GPU
worker to each account. The original device pairing endpoints are disabled.
The central `data/accounts/central.sqlite3` holds account IDs, email/password
hashes, verification, opaque hashed sessions, a `free` plan, model configurations,
per-user database/storage references, flags and access audit. It contains no
prompts, generation history or media records. Each user receives
`data/accounts/users/<random UUID>/history.sqlite3`, containing jobs (including
prompts, parameters, status and timestamps), media metadata and preferences.
Files live under that user's `media/{image,video,audio,other}/` directory;
generated image and video outputs have separate dated subdirectories.
No client-provided path or user ID selects the database. Authenticated session
lookup supplies the ID; media IDs are looked up in that account's own database.

## Workflow and trust

1. Registration is free. It normalizes the email, hashes the
   password with scrypt, creates the private database and media directories,
   and sends a six-digit OTP through configured SMTP. The OTP expires after ten
   minutes, is stored hashed, and allows five guesses; resend is limited.
2. Successful OTP verification permits login. Login returns a one-hour random
   access token and a rotating refresh token; only hashes are stored. Logout
   and deletion revoke the sessions. The
   account gateway requires HTTPS for non-loopback direct requests. Terminate TLS
   in a trusted reverse proxy on the same machine and never expose the HTTP
   backend directly to the internet.
3. Only the owner may upload and retrieve private media. A report creates a
   flag referencing an individual media ID. Only a reviewer can inspect an
   open flag, its specific media and the linked job; each review and file access
   is written to the central audit. Reviewer assignment requires the owner-only
   local bootstrap secret. Account deletion removes account, flags, private
   database and media; access audit IDs remain for accountability.

## Operational limits

Each API request selects the user database from the verified access token;
the worker iterates user queues and sets the same database/media scope before
processing a job. User events remain in their own databases. Account mode
does not expose the original broadcast WebSocket; clients poll instead.
Global model controls and server administration are blocked for ordinary
accounts; an operator installs models on the server. SMTP must be configured
before users can finish registration. Direct requests from remote clients
must use HTTPS; an owner-controlled reverse proxy can terminate TLS locally.

The gateway is intended to run as one process with one worker. Before a public
multi-process deployment, move IP and OTP rate limiting to a shared durable
store, add coordinated account deletion with worker leases and a retention
policy, and replace polling with account-filtered real-time events. Existing
pre-account records in `studio.db` are not migrated into private user databases.
