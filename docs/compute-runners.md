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
  the runner, except in shared projects (next point) or when their owner copies
  them to the server.
- In a project with more than one member, saved versions made on a connected
  computer are copied to the server by themselves while its runner is online,
  usually within half a minute, so the other members can open them. This also
  covers versions saved before the project was shared. The runner keeps versions
  in the same compressed pieces as the server (`backend/storagePieces.js`) and
  sends only the pieces the project does not have yet, in requests of a few
  megabytes; a copy that is cut off continues with the missing ones. The server
  checks every piece and then the whole version against its recorded size and
  checksum. Copying stops when the copy would leave less than 2 GB free on the
  server's disk. Versions saved whole by an older runner are packed into pieces
  before they are sent, and the runner also packs them by itself once they are
  a day old (checked five minutes after it starts and every six hours), along
  with removing pieces that no version on that computer uses any more.
- A saved version (checkpoint) kept on one of your computers can be copied to
  the server: choose **Copy to server** where the app says the version is
  stored on another computer, or call
  `POST /api/projects/:projectId/analysis-objects/:objectId/placement/copy-to-server`
  (progress at `GET …/placement`). Only the owner of the computer holding it can
  start the copy, and only while that computer's runner is online. The server
  checks the copy against the recorded size and checksum and discards it if
  they differ. Once the server holds it, any computer (or the server's own R)
  can open the saved version; a runner fetches it the first time it needs it.
  Copies up to 64 GB are accepted by default (`CAIRN_CHECKPOINT_TRANSFER_MAX_BYTES`).
- It can also be copied to the computer your new analyses run on (your default
  computer on the Compute page): choose **Copy to <computer name>** in the same
  place, or call `POST …/placement/copy-to-computer`. Computers only connect
  out to the server, so the version passes through it: the computer holding it
  sends the pieces the server lacks, the default computer downloads it and
  checks its size and checksum, and the server drops its copy again in a
  project with no other members (shared projects keep it for the others).
  Analyses on the default computer then open its own copy. Both computers must
  be online and yours. `GET …/placement` lists the computers holding copies
  (`copies`) and the copy's progress (`computerTransfer`).
- Result files of runner jobs (tables, summaries, plots up to 64 MB) are copied
  back to the server when the job records them, so previews, downloads and
  agents can read them while the runner is offline. If a copy fails, the server
  retries while the runner is online. Reading a result that has not been copied
  yet while its runner is offline returns `503 RESULT_FILE_UNAVAILABLE`.

## Connecting a computer

### With the desktop app

The [Windows and Mac apps](desktop.md) include the runner. It needs R 4.3 or later.

1. Install the app, enter your server's address and sign in.
2. Choose **This computer…** from the app menu. The window checks R and lists
   any missing R packages; **Install packages** installs them (5 to 20
   minutes). If R is missing, **Download R** opens the R download page.
3. Click **Connect this computer**. The app opens **Compute** in its main
   window and connects the computer there, without a code to type; sign in
   first if it asks. The computer becomes the default for new analyses and
   shows **Online** a few seconds later.

While the runner is online, closing the main window keeps the app in the
notification area so queued analyses keep running; quit from the tray icon.
**Start when I sign in to this computer** starts the app hidden at sign-in.
**Pause** stops the runner until **Resume**. The runner's log is kept in the
app's data folder (**Show log**). Opening the app a second time brings back
the running window; it never starts a second runner.

### With the command-line runner

1. On the computer that will run analyses, with Node.js 20+, R and the Seurat
   packages installed, download the runner from the **Compute** page
   (`/api/runners/download`, a `cairn-runner.tar.gz` holding the runner
   script and its `r-backend`), unpack it and, in the `cairn-runner`
   folder, run:

   ```sh
   node cairn-runner.cjs pair --server https://your-app.example
   ```

   It prints an 8-character code and a link.
2. Sign in to the app, open **Compute** (the chip icon in the sidebar), enter
   the code and click **Connect**. Opening the printed link fills the code in.
3. Start the runner and leave it running:

   ```sh
   node cairn-runner.cjs start
   ```

   It starts R on a free local port and shows **Online** on the Compute page
   within a few seconds.

Other commands: `status` (check the connection) and `unpair` (forget the
credentials on this computer). **Disconnect** on the Compute page revokes the
runner on the server and ends the runs that were running or waiting on it.

Connecting a computer again, from the same account, restores its earlier entry
and name, so the saved versions and input files kept on it can be opened again.
The runner proves it is the same computer with a random key in its folder
(`~/.cairn-runner/computer-key`), which stays there after `unpair` or
**Disconnect**. Deleting that folder deletes the stored files as well, and the
computer then connects as a new one. Do not copy the folder to a second
computer: connecting the copy takes over from the first. A computer that was
disconnected before this key existed also connects as a new one.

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

In `runner` mode the server needs no R at all: `R_API_TOKEN` and the R
runtime settings can be left unset, and the configuration summary printed at
startup reports `"computeMode":"runner","rRuntimeMode":"none"`.

The header of the app shows where the signed-in user's analyses run (the
connected computer's name, or **No computer connected**) and links to the
Compute page.

## Agent runs on a runner

Approved workflows normally run against the server's own R, or the one the
operator names with `CAIRN_WORKFLOW_RUNTIME_FILE`. A runner is the user's own computer, so its
runtime is pinned per plan instead:

1. When an agent creates a plan, the server asks the sponsor's default runner
   for its R identity (`/runtime/workflow-trust`; the runner starts R with
   `CAIRN_RUNTIME_LOCAL_INSTALL=1`, so the identity is a digest of its R
   installation and packages) and checks that its analysis R code matches the
   approved release. A runner running edited or outdated analysis code is
   refused (`WORKFLOW_SOURCE_CHANGED`).
2. The plan records that runtime and the runner's id. The job is created on that
   runner, even if the sponsor later picks another default.
3. Before the job runs, the worker checks that it is on the planned runner and
   that the runner still reports the same runtime and code
   (`WORKFLOW_RUNTIME_MISMATCH` otherwise; make a new plan after installing or
   upgrading packages).

With no runner connected in `runner` mode, planning returns `RUNNER_REQUIRED`;
an offline runner returns `RUNNER_OFFLINE`. Agents see the runner as the `local`
target in `list_targets`.

### Approved methods on a runner

Approved methods and workflow steps (for example differential expression) run
in a fresh `Rscript` process on the runner (`sandbox.run`), not in its
long-running R service. The runner gives the process a private copy of the
input checkpoint and a private temporary folder, and no API token. Only the
declared outputs are accepted; the server checks their names and total size
(200 MB), copies each back and verifies it. The run is recorded with resource
policy `runner-sandbox-policy.v1` and the runner's attested runtime digest.
This is process isolation on the user's own computer, not the container
sandbox the server uses. On Linux these processes, and the long-running R
service itself, are also confined with Landlock (see Security model).

### CellChat and pathway enrichment on a runner

Cell communication (CellChat) and pathway enrichment (clusterProfiler, fgsea
and the human and mouse gene annotations) need extra R packages that the
runner does not require to start. Install them on the runner's computer with:

```bash
node runner/cairn-runner.cjs install-r-packages
```

The desktop app offers the same as an **Install** button while it is online,
and `npm run local:setup -- --install-r-packages` installs them for a local
copy. CellChat 2.1.2 and its `presto` dependency are built from GitHub at the
same commits as the server's R image, so they need build tools: Rtools on
Windows, the Xcode command-line tools on macOS, and a C++ compiler on Linux.
Installing takes 10 to 30 minutes, and R picks up the new packages without a
restart.

The runner reports which of these analyses its R can run. Their pages show that
for the person whose analyses run on the runner, with these install steps when
packages are missing, and the job worker checks the runner's own packages, not
the server's, before it runs pathway enrichment there.

## Adding large files from your computer

Instead of uploading a large file through the browser, share a folder with
Cairn and add files from it directly:

```bash
node runner/cairn-runner.cjs allow-folder ~/sequencing-data
node runner/cairn-runner.cjs folders          # list shared folders
node runner/cairn-runner.cjs forget-folder sequencing-data
```

While the runner is running, the dataset area of the Pipelines page shows
**From your computer**, which lists `.h5`, `.h5ad`, `.h5seurat`, `.rds` and
`.zip` files in shared folders (up to four levels deep, 1,000 files; hidden
files and symbolic links are skipped). Choosing one copies it inside the
runner's own storage, never through the app server, and records which computer
holds it. Your home folder, a drive root and the runner's own folder cannot be
shared, and a file that changes while it is copied is refused.

## Security model

- Pairing uses a device code: the runner never sees the user's password, and the
  user approves the runner while signed in. Codes expire after 10 minutes and
  can be used once. The desktop app approves its own runner's code in its
  signed-in main window without a click; a code that arrives any other way,
  including a pairing link opened in the app, waits for the user to click
  **Connect**.
- The runner receives a runner token (stored hashed on the server) and a
  per-runner R API token shared with its local Plumber process. Both are
  written to `runner.json` with owner-only permissions.
- `computer-key` is a random value made by the runner. Each server is sent its
  own value derived from it and stores only a hash. It grants nothing by itself:
  a signed-in user still has to approve the code, and it restores only a
  computer that same user connected before. Connecting again issues new tokens
  and the earlier ones stop working.
- Saved versions are copied without asking only to projects the computer's owner
  still belongs to. A runner can send pieces only for a copy the server asked
  for, and only pieces named in a list that matches that version's record.
- A runner can only download files that belong to projects its owner is a
  member of, and only the R endpoints on the server's allowlist are relayed.
- Runner tasks expire if they are not answered in time; a revoked runner's
  pending tasks fail immediately.
- On Linux the runner's long-running analysis R service runs confined with
  Landlock (kernel 5.13 or later; network limits need 6.7 or later). It can
  write only the runner's `storage` folder and its own `r-service` folder,
  read only system and R library folders, the app's `r-backend` and that
  storage, listen only on its own local port and open no outbound
  connections. It cannot read `runner.json`, SSH keys or other files in the
  account that runs the runner, which matters on shared HPC logins where a
  separate account is hard to get. `CAIRN_RUNNER_CONFINE_R` controls this:
  `auto` (default) confines when the kernel supports it and otherwise logs that
  R runs with the account's full access, `require` refuses to start R without
  confinement, and `0` turns it off. Older kernels such as RHEL 8 (4.18) have no
  Landlock; use `require` to make that visible rather than silent.

## Low-cost hosting

With `CAIRN_COMPUTE_MODE=runner` the app server only serves the web app,
the API and PostgreSQL, so it fits free tiers:

- **One small VM (recommended):** a Google Cloud `e2-micro` in an Always Free
  region (us-west1, us-central1 or us-east1) with a 30 GB standard disk, running
  the app and PostgreSQL. Publish it with a Cloudflare Tunnel (`cloudflared`),
  which gives HTTPS on your domain without opening a port or paying for a
  static IP. Add 1–2 GB of swap; the app and PostgreSQL fit in the 1 GB of RAM
  when R runs on runners.
- **One ARM VM:** an Oracle Cloud Always Free ARM VM, when capacity is
  available (see "Free-tier ARM64 deployment candidate" in `deployment.md`).
- **Managed services:** a free web service (e.g. Render or Fly.io) for the app
  plus a free PostgreSQL (e.g. Neon or Supabase). Uploaded inputs need durable
  storage; an S3-compatible bucket such as Cloudflare R2 (free egress) is the
  intended target.

On shutdown (`SIGTERM`) the server ends runner long-polls and idle keep-alive
connections at once and lets in-flight requests finish, so a restart takes a few
seconds rather than waiting out open connections.

## Current limitations

- Slurm submission is not offered on runners yet. Custom R (the R console,
  agent R, reviewed methods and workflow steps, with private input files and
  earlier steps' outputs) runs on a runner without any server sandbox when
  `EXPERT_R_ENABLED=true`: free-form R only on a Linux runner, where its
  writes are confined; reviewed code on any runner. On Windows or macOS the
  owner can let R they write themselves in the R console run without that
  confinement, with their account's access: turn on "Run my own R console
  code here" in the desktop app's This computer window, or run
  `cairn-runner allow-unconfined-r` (undo with `cairn-runner confine-r`).
  Agent-written R is never run unconfined. The interactive console
  (a persistent R session) still needs the server's container sandbox, and
  pinned container environments do not apply on runners.
- Downloading R-written checkpoints from the app while they live on a runner is
  not supported yet.
- Datasets added "From your computer" stay on that computer. Jobs that read
  them must run there: they are refused when another computer is the default,
  when the job targets server R or Slurm, or when the computer was disconnected.
  A Visium ZIP added this way is checked where it is kept: the server reads its
  file list from the computer in slices of at most 1 MiB (`storage.readRange`)
  and copies nothing. For a Visium HD bundle, the job reads the chosen bin's
  positions table the same way, converts it on the server to the CSV Seurat
  reads, and sends only that small file to the computer.
  A file whose check failed can be checked again from the input list ("Check
  again", `POST /api/projects/:id/datasets/:datasetId/check-again`).
- Removing an uploaded file (`DELETE /api/projects/:id/datasets/:datasetId`)
  deletes its record and stored copy when no run, saved version, sample or study
  refers to it. Otherwise it only leaves the input lists (`datasets.removed_at`),
  so earlier results can still be traced and rerun. A copy kept on a computer is
  deleted only when its owner removes it while that computer is connected and is
  their default; the original in the shared folder is never touched.
- Legacy server-folder ("vault") inputs are not copied to runners.
- Saved versions (checkpoints) in a project with one member stay on the computer
  that wrote them unless they are copied to the server. A job that reads one is refused, with a message
  naming that computer, when another computer is the default; copy it to the
  server or choose that computer on the Compute page to continue. A waiting
  run that reads one can move to the server ("Run on the server instead")
  once the saved version has been copied there. Copy progress
  is kept in the server's memory, so a copy running during a server restart
  has to be started again.
- The desktop app uses the R installed on the computer; it does not ship its
  own R. Auto-update is not configured.
