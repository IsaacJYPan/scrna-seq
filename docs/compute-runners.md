# Compute runners

A compute runner is a small agent that runs R analyses on a computer the user
controls (their workstation, a lab server or a cloud VM). The hosted app keeps
accounts, projects, sharing, run history and small results; the R work and the
large analysis objects stay on the runner. Because the app server no longer has
to run R, it can be hosted on a small or free machine.

## How it fits together

```
Browser ──HTTPS──> App server (auth, projects, metadata, job queue)
                        ▲
                        │ HTTPS long-poll (outbound only)
                        │
                 Runner agent ──> local R (Plumber, 127.0.0.1)
                        │
                 ~/.cairn-runner/storage  (datasets, checkpoints)
```

- The runner only makes outbound requests. It needs no open port, VPN or
  public address, so it works behind home and campus firewalls.
- Each job is assigned to the user's default runner when it is created. The app
  server runs a light job loop per online runner that forwards R calls to it and
  records the results exactly as it does for its own R.
- Live analysis requests (`/api/r`) for that user are relayed to the runner, and
  the server still applies its normal response limits and sanitization.
- Files uploaded through the app (for example a 10x `.h5`) are copied to the
  runner the first time an analysis needs them. Checkpoints written by R stay on
  the runner.

## Connecting a computer

1. On the computer that will run analyses, with R and the Seurat packages
   installed:

   ```sh
   node runner/cairn-runner.cjs pair --server https://your-app.example
   ```

   It prints an 8-character code and a link.
2. Sign in to the app, open **Compute** (the chip icon in the sidebar), enter
   the code and click **Connect**. Opening the printed link fills the code in.
3. Start the runner and leave it running:

   ```sh
   node runner/cairn-runner.cjs start
   ```

   It starts R on a free local port and shows **Online** on the Compute page
   within a few seconds.

Other commands: `status` (check the connection) and `unpair` (forget the
credentials on this computer). **Disconnect** on the Compute page revokes the
runner on the server.

Options and environment:

| Setting | Meaning |
| --- | --- |
| `--r-backend PATH` / `CAIRN_R_BACKEND` | The `r-backend` folder to run (defaults to `./r-backend` or `../r-backend`). |
| `CAIRN_RUNNER_HOME` | Where credentials and data are kept (default `~/.cairn-runner`). |
| `CAIRN_RUNNER_VERBOSE=1` | Print R's output. |

## Server configuration

`CAIRN_COMPUTE_MODE` chooses where analyses run:

| Mode | Behaviour |
| --- | --- |
| `hybrid` (default) | Users with a runner use it; others use the server's R. |
| `runner` | The server does not start R. Users must connect a runner; until they do, analysis requests return `409 RUNNER_REQUIRED`. Use this for free or very small hosting. |
| `server` | The original deployment: all R runs on the app server and runners are disabled. |

## Security model

- Pairing uses a device code: the runner never sees the user's password, and the
  user approves the runner while signed in. Codes expire after 10 minutes and
  can be used once.
- The runner receives a runner token (stored hashed on the server) and a
  per-runner R API token shared with its local Plumber process. Both are
  written to `runner.json` with owner-only permissions.
- A runner can only download files that belong to projects its owner is a
  member of, and only the R endpoints on the server's allowlist are relayed.
- Runner tasks expire if they are not answered in time; a revoked runner's
  pending tasks fail immediately.

## Low-cost hosting

With `CAIRN_COMPUTE_MODE=runner` the app server only serves the web app,
the API and PostgreSQL, so it fits free tiers:

- **One VM:** an Oracle Cloud Always Free ARM VM running the app and PostgreSQL
  (see "Free-tier ARM64 deployment candidate" in `deployment.md`).
- **Managed services:** a free web service (e.g. Render or Fly.io) for the app
  plus a free PostgreSQL (e.g. Neon or Supabase). Uploaded inputs need durable
  storage; an S3-compatible bucket such as Cloudflare R2 (free egress) is the
  intended target.

## Current limitations

- Expert R sessions and Slurm submission are not offered on runners yet; they
  still require server-side R.
- Downloading R-written checkpoints from the app while they live on a runner is
  not supported yet.
- Large uploads still pass through the app server's storage before they reach
  the runner. Direct runner-side import is planned.
- Legacy server-folder ("vault") inputs are not copied to runners.
- The runner is a Node.js script; a packaged desktop app with its own R, signed
  installers and auto-update are planned.
