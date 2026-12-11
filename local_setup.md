# Setting up Cairn locally

## Setting up a local copy of the app (no hosted server)

When the user asks to run Cairn on their own computer, set up a local copy:
the app, its database and R all run on this machine, and the page is opened at
http://localhost:5173. Nothing is exposed to the network. A Slurm cluster (HPC)
can be added as the place heavy runs and agent R go; it is reached over SSH
from this computer.

The repository's work-in-progress lives on the `runner-protocol` branch until
it is merged; if `scripts/local-setup.js` is missing, run
`git fetch origin runner-protocol && git checkout runner-protocol`.

For someone who only wants to use Cairn on their own computer, the desktop
installer is simpler: install R, run the installer and choose **Use this
computer**. It bundles the server and PostgreSQL, so none of the steps below
are needed ([details](docs/deployment.md#windows-desktop-application)). The
steps below are for working on the code or adding a Slurm cluster.

### 1. Prerequisites

Run `npm run local:setup -- --check` first if `node_modules` exists, otherwise
`node scripts/local-setup.js --check`. It lists what is missing, one line each,
with the command that fixes it. What it needs:

| Need | Windows (PowerShell) | macOS | Linux |
| --- | --- | --- | --- |
| Node.js 22.15-24 | `winget install OpenJS.NodeJS.LTS` | `brew install node@24` | distribution package or nodejs.org |
| R 4.5 (4.3+ works) | `winget install RProject.R` | CRAN installer from cloud.r-project.org | `r-base` |
| PostgreSQL 16 | Docker Desktop (`winget install Docker.DockerDesktop`), started | Docker Desktop | Docker, or `postgresql-16` |

Installing software changes the user's machine: say what you are about to
install and ask before running an installer. Docker Desktop on Windows needs
WSL 2 and may need a restart; it must be running when setup starts the
database. With a PostgreSQL install instead of Docker, create a role and
database and pass `--database-url postgres://user:password@127.0.0.1:5432/db`.

### 2. Set up

```
npm run local:setup -- --install-r-packages
```

This installs the JavaScript packages, installs missing R packages into the
user's R library (Seurat, harmony, edgeR and others: 10-40 minutes the first
time), starts PostgreSQL in Docker (`docker compose up -d postgres`), creates
the schema, downloads the PBMC 3k demo data (optional) and writes the settings
to `local/cairn.env` (git-ignored; it holds a session secret, never print
or commit it). It is safe to rerun; it keeps the settings already written and
ends with either "Ready" or the items still to fix.

If a port is busy, add `PORT=<free port>` (the API, default 3000) to
`local/cairn.env`. Pages always use 5173.

### 3. Start

```
npm run local
```

Leave it running (in a background shell). When `[web] listening` and two
`[worker] … ready` lines appear, the user opens http://localhost:5173, picks
**Sign up** and creates their account. Ctrl+C stops the app; the database
keeps running in Docker (`docker compose stop postgres` stops it).

To check it yourself, look at the page the way a person would (screenshots),
or upload a small 10x `.h5` under **Pipelines → Upload 10x .h5** and run
**Run Seurat preprocessing**.

### 4. Connect the HPC (optional)

Ask the user for: the login node and their username (`user@login.cluster.edu`),
a folder on the cluster for run workspaces (scratch, absolute path), the Slurm
partition and account if their site requires them, and how R is run there (a
module such as `R/4.5`, or an Apptainer image).

SSH must work without a password prompt:

1. Create a key if they have none: `ssh-keygen -t ed25519` (Windows has
   OpenSSH built in).
2. Add the `.pub` file's line to `~/.ssh/authorized_keys` on the cluster (the
   user does this; many sites also accept `ssh-copy-id` on macOS/Linux).
3. Have the user log in once by hand (`ssh user@login...`) so the host key is
   checked and saved. Sites with two-factor login on every connection cannot be
   used unattended; ask the cluster admins about key-only access or SSH
   connection sharing.

Then:

```
npm run local:setup -- --slurm-target user@login.cluster.edu --slurm-root /scratch/user/cairn \
  --slurm-key ~/.ssh/id_ed25519 [--slurm-partition NAME] [--slurm-account NAME] [--slurm-modules "R/4.5"]
```

Setup logs in, runs `sinfo` and creates the folder (`--no-slurm` disconnects the cluster again). Seurat pipeline runs can
then be sent to the cluster (**Run on → Slurm cluster** in the workbench). The
cluster's R needs Seurat, hdf5r, jsonlite and digest.

**Agent R on the cluster** needs the app's R image as an Apptainer file, so
agent scripts run confined (only their run folder is visible):

```
docker build --build-arg INSTALL_TRUSTED_METHOD_PACKAGES=true -t cairn-r:hpc r-backend
docker save cairn-r:hpc -o cairn-r.tar
scp cairn-r.tar user@login.cluster.edu:/scratch/user/
ssh user@login.cluster.edu "cd /scratch/user && apptainer build cairn-r.sif docker-archive://cairn-r.tar && sha256sum cairn-r.sif"
npm run local:setup -- --slurm-apptainer-image /scratch/user/cairn-r.sif --slurm-image-digest sha256:<the sha256sum>
npm run local:qualify
```

The image build takes an hour or more and needs ~15 GB of disk. Some clusters
run `apptainer build` only on compute nodes or not at all; then ask the admins
or use `singularity` (`--slurm-apptainer singularity`). `local:qualify` runs a
few small jobs on the cluster and must pass before agents may use it; if a
check fails, report which one (docs/agent-automation.md, "Sandboxes on
Slurm", explains each).

### 5. Turn on the R console (optional)

The R console runs each script in a fresh container with no network, built
from `r-backend/Dockerfile`. With Docker running:

```
npm run local:setup -- --r-console
```

The first build takes 30-60 minutes and ~10 GB of disk. Setup records the
image by its sha256 id in `local/cairn.env`; `npm run local` then starts the
sandbox broker beside the app, and the R console page shows the editor. The
same image runs the interactive console, where variables persist between
commands (`PRIVATE_R_KERNEL_ENABLED=true`; set it to `false` to offer scripts
only). Docker must be running whenever the app is. Rerun with `--r-console` after pulling
changes to `r-backend/`, or with `--no-r-console` to turn it off.

### What does not work locally

- On Windows and macOS, agent-written R runs only on the cluster (the local
  sandbox needs Linux); approved methods and the normal analysis pages work.
- The settings make the copy a development install: every method is approved
  and agents set up their own studies (`CAIRN_OPEN_DEVELOPMENT=1`).

## Conventions

- Commit as the user's git identity; do not add co-author or session lines.
- Backend tests reset their database: use a separate test database
  (docs/testing.md).
