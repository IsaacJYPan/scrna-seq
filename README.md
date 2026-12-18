# Cairn

Cairn is a web app for single-cell and spatial transcriptomic analysis with
Seurat. Projects keep datasets, saved analyses, plots, and run history together.
You can share a saved analysis or fork one to try different settings.

The guided PBMC3k demo starts with counts from 2,700 cells. Work through QC,
normalization, PCA, clustering, and UMAP using your own settings. Each stage runs
Seurat. Guest sessions expire, and uploads and custom R are disabled. See
[demo setup](docs/demo.md) to host it.

## Install on Windows or Mac

[Download and set up Cairn](docs/desktop.md) for Windows x64, Apple silicon or
Intel Mac. Choose a local workspace or connect to a shared lab server. The
desktop app bundles PostgreSQL and checks for R before local analysis.

## Run locally from source

You need Node.js 22.15–24, R 4.5 (4.3 or newer works), and PostgreSQL, most
easily through Docker Desktop with Linux containers running. Then:

```
npm ci
npm run local:setup -- --install-r-packages
npm run local
```

Setup checks each requirement and says how to fix what is missing, installs
the R packages into your user library, starts PostgreSQL in Docker, creates the
schema and writes the settings to `local/cairn.env` (keep it private). It
is safe to rerun. `npm run local` starts the frontend, API, local R service
and job worker; open [localhost:5173](http://localhost:5173) and sign up. Stop
it with `Ctrl+C`, and the database with `docker compose stop postgres`.

A Slurm cluster can run the heavy steps over SSH:
`npm run local:setup -- --slurm-target user@login.cluster.edu --slurm-root /scratch/user/cairn`.
[local_setup.md](local_setup.md) has the full walkthrough, including the cluster's R
image for agent scripts; a Claude Code session on your computer can follow it.

## Import and review 10x data

In **Projects → Add dataset → Upload 10x .h5 files**, select your files and
enter sample labels if needed. Importing files does not launch an analysis.
Choose **Continue step by step → Preview QC first** to inspect the counts
without applying cell or gene cutoffs. Open the result and review the QC
plots before choosing filters and continuing with normalization.

To repeat the built-in workflow from the original files, open **Run whole
pipeline**. **Export pipeline (.R)** saves the current 10x settings and
sample labels with the Seurat code from QC through UMAP. It excludes
subsequent interactive changes and spatial workflows. In a fresh directory
with Seurat v5, hdf5r, jsonlite, digest and any selected integration package
installed, supply the original paths in the order listed in the script.

```
Rscript analysis.R path/to/sample1.h5 path/to/sample2.h5
```

For a single sample, pass just one path. Compare the resulting
`summary.json` and `checkpoint.rds` with the app run.

## Analysis tools

- Seurat preprocessing for single-sample and multi-sample 10x data, plus Space
  Ranger Visium and Visium HD (8 or 16 um bins) data.
- QC, PCA, UMAP, gene expression, heatmaps, and marker finding.
  QC previews count the displayed population (which can be sampled). Interactive
  filtering excludes values on the cutoffs and uses the original cells when available.
- Select a UMAP point or group to inspect its size, median QC measures and
  available sample and condition counts. The 3D view downloads as a PNG with
  an optional key. In Gene expression, compare group means on the plotted
  expression scale. Ratios are undefined for missing or zero denominators.
- Inspect shows per-cell minima, means and maxima for available RNA counts,
  detected genes and mitochondrial percentages.
- In Figure gallery, select two to eight figures in panel order. Arrange panels
  makes a draft PNG from gallery previews. For print, choose the matching
  original PNGs locally to create a 7-inch SVG with editable labels. The SVG
  embeds each original file, including any metadata. Check the displayed
  pixels per inch before printing. The originals are not uploaded.
- Manual cluster annotation: name clusters from their markers and use the labels
  as cell types in UMAP, markers, pseudobulk, and CellChat.
- Ranked pathway enrichment, replicate-aware pseudobulk comparisons on raw
  counts, and single-context CellChat candidate analysis.
- A library of trusted methods, including reference-based cell annotation
  (`annotate-singler`) and cluster labeling (`label-clusters`), doublet and
  ambient-RNA assessment, integration, trajectories, and spatial domains. They
  run as approved workflows in the isolated sandbox; see the
  [release list](docs/workflow-releases.md).
- Agent-drafted reports: sections are drafted, reviewed by a person, finalized
  and exported as Markdown ([agent automation](docs/agent-automation.md)).
- A [Methods draft](docs/analysis-workflows.md#methods-draft) generated from the
  recorded parameters, software versions and method citations, and figure
  exports that include the R script and manifest needed to redraw them.
- [Shared pipelines](docs/pipelines.md), [custom workflow steps](docs/workflow-pipelines.md),
  and a private R console on installations with the isolated R runtime configured.

Limitations: manual cluster annotation is a guided step on the marker page,
but reference-based annotation (SingleR) runs only as a trusted method in the
isolated sandbox; cross-condition CellChat is not supported. See
[analysis workflows](docs/analysis-workflows.md) for supported methods and
the [end-to-end walkthrough](docs/analysis-workflows.md#from-raw-counts-to-a-condition-comparison).

## AI agents

Researchers can delegate narrow, revocable authority to an AI agent from
**Agent access** in a project. The agent gets its own credential and uses the
[automation API, CLI, and MCP server](docs/agent-automation.md); it cannot use your session.
Agents can read bounded metadata, submit inert code/method proposals, and run
approved workflows inside studies you define; a person accepts results. Seurat
runs can also go to a Slurm cluster ([setup](docs/agent-automation.md#slurm-execution-target-phase-3)).

## Development

The React app is in `src/`, the Express API and workers in `backend/`, and the
Plumber service and analysis functions in `r-backend/`. `deploy/` holds the
Compose profiles; `desktop/` is the Electron app, which either
runs Cairn and its database on the user's computer or connects to a server.

Start with the JavaScript checks:

```powershell
npm run lint
npm run test:frontend
npm run test:tools
npm run build
```

`npm run test:unit` runs the R checks. Backend tests reset their database: use a
separate test database before running `npm run test:backend`. The [testing guide](docs/testing.md)
covers database setup, browser checks, recordings, and which suites use simulated
services.

## Deployment

The [deployment guide](docs/deployment.md) covers Docker Compose, HTTPS, storage,
backups, and the [desktop app](docs/desktop.md).
R and PostgreSQL run alongside the web server. Keep both on the private network;
Express handles accounts and project access. Shared results are saved checkpoints,
not another user's live R session.

The default demo fixture uses synthetic data. Set `DEMO_DATASET=pbmc3k` for the
guided experience described above; the [demo guide](docs/demo.md) covers hosting
and the browser check to run before sharing a deployment.
