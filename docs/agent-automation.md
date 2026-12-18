# Delegated agents: implementation status

This page describes what is implemented from the [agent governance design](spec.md).
The design is the target; this page is the current contract. Anything the design
describes that is not listed here as implemented is not available.

For proposed changes to support end-to-end study work, see
[Autonomous scientific analysis in delegated studies](autonomous-scientific-analysis.md).

| Spec phase | Status |
| --- | --- |
| 0. Authority inventory and contracts | Implemented for the routes below |
| 1. Read-only agents and inert proposals | Implemented |
| 2. Approved local workflow execution | Implemented: Seurat QC/clustering (10x HDF5, Visium), cluster markers, and the [trusted method library](../trusted-methods/README.md) |
| 3. Qualified HPC target | Slurm target implemented (SSH login node), with a qualification run for sandbox use |
| 4. Isolated development | Implemented: agent R scripts in sandboxes, locally or on a qualified Slurm target |
| 5. Bounded protocol automation / MCP | MCP server, two-step composition, and reviewed agent reports implemented; standing acceptance not started |

## What exists

- **Agent principals.** Each agent is a distinct principal (`agt_…`) sponsored by
  one person. Its display name and optional client label are descriptive only.
- **Delegations.** A project-scoped grant (`dlg_…`) of a subset of capabilities,
  a disclosure profile, limits, and an expiry (15 minutes to 30 days). The
  sponsor must currently hold every role a capability requires.
- **Credentials.** Opaque bearer tokens `tro_agent_<43 chars>`, shown once and stored
  only as SHA-256 digests. At most three active credentials per delegation; each
  expires no later than its delegation.
- **Effective authority**, checked on every request:
  `sponsor's current project role ∩ delegation capabilities ∩ delegation project`.
  Removing or downgrading the sponsor narrows or removes the agent's authority
  immediately; revocation, expiry, and a disabled principal stop the credential.
- **Inert proposals.** Agents can submit code, method, or workflow proposals as
  text (≤ 256 KiB, default 64 KiB). Nothing parses, installs, or runs them.
  Content is immutable in the database. A person can record one review decision:
  `declined` or `noted`. Noting is not approval.
- **Audit.** `automation_audit_events` is append-only and names the actual actor
  kind. Agent rows carry the principal, sponsor, delegation (and version), and
  credential. Denied agent operations are recorded as well.
- **Kill switches.** Revoke one credential, one delegation, all of your own
  delegations in a project, or (owners/admins) every delegation in a project.
- **UI.** *Project → Agent access* shows each agent, its sponsor, capabilities,
  visibility, limits, credentials, proposals, and activity.

### Capabilities

| Capability | Status | Sponsor role required |
| --- | --- | --- |
| `metadata.read` | Delegable | any project role |
| `results.read` | Delegable | any project role |
| `proposal.create` | Delegable | owner, admin, analyst |
| `workflow.plan`, `workflow.executeApproved`, `run.cancelOwn` | Delegable | owner, admin, analyst |
| `development.executeCandidate` | Delegable | owner, admin, analyst |
| `report.write` | Delegable | owner, admin, analyst |
| `artifact.export` | Planned (phase 5) | — |
| `workflow.approve`, `study.expand`, `result.accept`, `result.publish`, `delegation.manage` | Human-only | — |
| `security.manage`, `target.manage`, `budget.increase` | Never delegated | — |

The capability catalog lives in `backend/policy/agentCapabilities.js`.
Switches in the stored policy (`allowArbitraryCode`,
`allowCandidateCodeExecution`, `allowArtifactExport`, `allowGpu`,
`allowJobArrays`) are fixed to `false`; requests to change them are rejected.
Agent code runs only through `development.executeCandidate`, inside a sandbox a
person defined (see *Isolated development* below); no other route runs it.
Delegation limits: `maxOpenProposals`, `maxProposalBytes`,
`maxRequestsPerMinute`, `maxOutstandingRuns` (default 1), and
`maxReservedCpuSeconds` (default 14,400). Requests are limited per credential
(`maxRequestsPerMinute`, default 60). `GET /context` reports the limit, and every
response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`
(seconds); a 429 carries `Retry-After`, and the CLI waits and retries it.

### Disclosure profiles

| Profile | Agent sees |
| --- | --- |
| `identifiers` (default) | Ids, file types, sizes, digests, statuses, timestamps |
| `labels` | Also project name/description and original filenames |

No profile exposes storage locations, dataset metadata, job parameters, logs, or
errors. Data an agent is allowed to read can still reach its model provider;
choose the profile with that in mind.

## Open development mode

`CAIRN_OPEN_DEVELOPMENT=1` is for installations under development where
no one relies on the review gates yet. It is ignored when `APP_DEPLOYMENT_MODE`
is `public` or `demo`. While it is on:

- Every current workflow release and library method is approved for every
  project. The approval is recorded by a project owner with the note
  "Approved automatically in open development mode", so studies, plans,
  admission and carried-forward approvals all work as usual.
- Every agent delegation carries every capability the sponsor's role allows,
  at the highest policy limits. The installation run caps default to 10, and
  `AGENT_MAX_OUTSTANDING_RUNS*` still override them.
- Agents set up their own studies (`POST …/studies`, MCP `create_study`) and
  sandboxes (`POST …/sandboxes`, MCP `create_sandbox`). These belong to the
  sponsor, who owns the inputs and results. The audit log records the agent.
- `get_context` reports `openDevelopment: true`, and hints point to
  `create_study` instead of asking a person.

Turning the setting off restores the review gates. Approvals made
automatically stay recorded until someone revokes them.

### Reading full results

These apply in every mode:

- A sandbox run can take up to 10 stored outputs of earlier runs in the
  project as `inputArtifacts`. These are the `artifactId` values from
  `inspect_run`: full method tables (JSON), `.rds` results, or other
  checkpoints. They are copied read-only into `input/files`, and R reads one
  with `input_path("<artifactId>")`. The worker checks each file's checksum
  before staging it. Slurm targets copy them to the cluster, like the
  checkpoint.
- A sandbox run can also build on files written by earlier sandbox runs in
  the project: `inputFiles: [{ runId, file }]` names a `draft_ready` run and
  an output file listed by `get_sandbox_run`. The first use copies the file
  out of that run's output archive into a stored output of the run that
  wrote it (type `sandbox_output_file`); later uses reuse the copy. It is
  staged like `inputArtifacts` (checksum checked, read-only) and read with
  `input_path("<file name>")` or `read_input("<file name>")`. `inputFiles`
  and `inputArtifacts` together take at most 10 files.
- `query_analysis` (`POST …/analysis-objects/:id/query`, `results.inspect`
  and the labels disclosure) asks a saved analysis a read-only aggregate
  question and needs no study:
  - `overview`: cells, genes, QC distributions, and the metadata columns.
  - `metadata_distribution`: one column's values or histogram.
  - `group_composition`: the fraction of each `groupBy` group within each
    value of `metadataField`. For cell types per sample, use
    `metadataField=sample_id` and `groupBy=cell_type`.
  - `feature_by_group`: mean expression and percent detected, for up to 12
    genes per group. Add `splitBy` (for example the sample) to check a finding
    donor by donor.
  - `resolution_sweep`: clusters a copy of the analysis at 2-8
    `resolutions` (default 0.2 to 1.6) using `dims` principal components
    (default 15) and returns cluster sizes per resolution and the cells
    moving between clusters of neighbouring resolutions, so splits and
    reshuffles can be traced. With `groupBy` (for example a cell-type
    column) it also shows how each label spreads over the clusters at each
    resolution. Nothing is saved.
  - `spatial_neighbourhood` (spatial results): for each pair of `groupBy`
    groups, a z-score of how often their spots are among each other's six
    nearest neighbours compared with label shuffles within each section
    (positive: they border each other), plus up to 50 genes ranked by Moran's
    I. Pairs that never share a section are left out. Regions drawn on the
    Tissue map and saved are ordinary columns, so `groupBy=region` compares
    them. `splitBy: "section"` adds a table that repeats the test inside each
    tissue section on its own (100 shuffles each), so a border can be checked
    section by section; a section one group fills cannot be tested and is left
    out. It also scores the same genes within each section on its own, so a
    pattern found in one section can be checked in the others. Moran's I
    centres each gene within its own section, so a gene that is only higher
    in one section does not count as a spatial pattern.

  `groupBy` can be any categorical metadata column. Each query runs as an
  `explore.summarize.v1` job owned by the sponsor on the saved checkpoint, and
  nothing is written back. It is recorded in `agent_queries`, and the audit
  log records `analysis.queried`. An agent may have 3 queries running at
  once. The call waits up to 25 seconds; `get_query` fetches a later answer.
- `read_sandbox_file` reads text files up to 20 MiB in pages of 256 KiB of
  whole lines. To get the next page, pass the returned `nextOffset` as
  `offset`.

### Where sandbox R may write

Free-form R can write only inside its job's own scratch folder. Everything
else on the machine, the staged inputs included, is read-only for the whole
job.

- **The kernel enforces it.** On compute runners and Slurm nodes the script
  runs under `r-backend/confine.py`, which applies Linux Landlock (Linux 5.13
  or later, no root needed) before R starts. Landlock limits even what your own
  account could otherwise do.
  - Reading is limited too. R can read the system folders, its own
    installation, its package libraries (including your personal library,
    passed to R in `R_LIBS`) and the run folder. Your home folder, other
    projects and keys are unreadable. The `/proc` entries of processes outside
    the job are unreadable too.
  - Writes are allowed only beneath the scratch folder: `output`, `tmp`, and a
    private `home`.
  - Creating, changing, truncating, renaming or deleting a file anywhere else
    is refused.
  - The rule carries over to every child process, so it also covers
    `system()`, packages and compiled code, and it cannot be undone.
  - Where the kernel supports it, TCP connections and signals to processes
    outside the job are refused too.
- **Where the scratch folders live.** A runner creates them under
  `$CAIRN_RUNNER_HOME/scratch` (mode 700). On a Slurm target they are the
  job's work directory.
- **If confinement can't be applied, the job doesn't run.** A runner or
  cluster where it can't be applied refuses free-form R with
  `CONFINEMENT_UNAVAILABLE`.
  - Slurm qualification has a required `writes-confined` check. On a compute
    node it tries to write outside the work directory, into `/tmp`, through a
    shell command, and into a chmod-ed input, and expects every attempt to be
    refused.
- **Inputs are checked after the run.** The runner checks input checksums
  again after the run and fails with `INPUT_MODIFIED` if any input changed.
- **The server collects only regular files from `output`.** At most 50 files
  and 200 MB. The bundle is listed and extracted on the server before it is
  stored.
- **The static check is early feedback, not the security boundary.** Before
  a run is queued, the script is checked:
  - Write calls to a literal path outside the output folder (absolute, `~`,
    or `..`) and shell commands (`system`, `system2`, `shell`, `pipe`) are
    refused with `SCRIPT_CHECK_FAILED` and a line number.
  - Writes to computed paths come back as `warnings`.

  No static check can prove where R writes, since paths can be built at run
  time with `paste0`, `eval(parse())` or packages. So the kernel rule above is
  what actually holds.

Agent R needs Linux where it runs. If the sponsor's default runner is a
Windows or macOS computer, sandbox runs go to the server's isolated sandbox
instead. Other jobs still use that runner. Where the person works from does
not matter.

In open development mode with `EXPERT_R_ACCESS_POLICY` unset, the isolated R
access policy is `project-roles`. So an agent sponsored by a project writer can
run sandbox R without a separate approval. When the sponsor has an active
default runner, sandbox runs go to that runner, which provides its own R
environment, instead of the server's pinned container.

## Approved workflow execution (phase 2)

**Releases.** The only operations an agent can run are listed in
`backend/workflowTrust/catalog.js`; [workflow-releases.md](workflow-releases.md)
is generated from it and lists every release with its design parameters and
selectable metrics. A release digest covers its handler files, parameter schema,
resources, inputs, outputs and selectable metrics, plus the trust manifest: the
hash of every file the job worker loads (followed through `require()` from
`worker.js`, so a new helper is covered without being listed), every R file
under `r-backend/`, `shared/`, `trusted-methods/methods/`, `server.js`, the
lockfiles and Dockerfiles, and the pinned runtime image. When any of those
bytes change, every release gets a new id and the old ones are marked
superseded. Every run records the exact release digest. Code that cannot change
what a run computes, such as the HTTP routes, the agent CLI and the approval
screens, is outside the manifest.

**What a person approves.** Each release also has a *method digest*: its
settings, inputs, outputs, resource limits, result checks and metrics, the R it
runs (its own R files, plus the R service's `r-backend/` R for built-in
releases, or `r-backend/expert-runner.R` and the compiled R wrapper for library
methods), and the pinned R installation. Server JavaScript is not part of it.
When a server update supersedes a release but its method digest is unchanged,
each project's approval is carried to the new release automatically: the new
approval names the one it came from (`approval.carriedForward`) and the same
approver, and open studies keep running on the new release
(`currentReleaseId`). When the method changed, the release lists what changed
(`previousApproval.changes`, for example `R code: r-backend/lib/clusterMarkers.R`
or `Settings`) and must be approved again. Re-approving moves open studies to it
when its settings and inputs are unchanged; otherwise they must be recreated.
Revoking an approval revokes the whole chain it belongs to. Runs that were
queued on the superseded release are not started; plan them again. The first release,
`seurat-qc-cluster` v1, runs the existing `seurat.pipeline.v1` job on an
uploaded 10x HDF5 dataset.

The second release, `seurat-markers` v1, runs the existing
`deg.find_markers.v1` job (cluster marker genes). It does not take datasets:
it runs on a clustering a person accepted (see *Follow-on studies* below). Its
result is the marker summary artifact; the marker table itself stays internal.

The `spatial-seurat` release runs the existing `spatial.seurat.v1` job on a
validated Visium or Visium HD Space Ranger bundle with the same parameter
contract, plus an optional `binSizeUm` for Visium HD and an optional
`samples` list (2-8 `{datasetId, sampleName}` entries, the job dataset first)
to analyse several sections together. With `samples`, `integrationMethod:
"harmony"` (LogNormalize only) corrects section batch effects before clustering
and UMAP, and the summary's `integration` records it; other methods are
rejected for spatial runs. Its run summary adds `nSections`,
`images`, `spatiallyVariableGenes` (the top 20 by Moran's I, each
`{gene, moransI}`) and `neighbouringClusters` (the 10 cluster pairs that border
each other most on the tissue, each `{clusterA, clusterB, z}` against
within-section label shuffles). The saved `.rds` keeps the full tables in
`misc$spatial_variable_genes` and `misc$cluster_neighbourhood`.
`seurat-multisample` runs `seurat.multisample.v1` on several 10x HDF5 captures:
the study pins every dataset and fixes a sample sheet (`fixedParameters.samples`,
with sample, condition, optional donor and batch) that must list exactly those
datasets; plans name the sheet's first dataset, and admission refuses the run if
any sample's bytes changed. `pathway-gsea` (`enrichment.gsea.v1`) and
`cellchat-single-context` (`cellchat.infer.v1`) run on any accepted Seurat
analysis; their group, species, database and threshold choices are design
parameters a person fixes.

### Trusted method library

Each method in [`trusted-methods/catalog.json`](../trusted-methods/README.md) is
also a release, with job type `trusted.method.v1`. Its digest covers the
method's R file, its catalog entry (parameters, outputs, metrics, resources,
upstream provenance and declared deviations), and the shared executor files.
Approval shows the upstream tutorial, citation and deviations.

- **Inputs.** A method runs on the accepted result of a study whose release it
  lists in `accepts`, or on the person's own saved result of a built-in pipeline
  it accepts (see *Follow-on studies*) (for example `doublets-scdblfinder` → `subset-cells` →
  `recluster-integrate` → `label-clusters`). Every link is a person's
  acceptance. `seurat-markers` also accepts any method that produces an
  analysis.
- **Design parameters.** Parameters with role `design` (metadata columns, gene
  lists, label maps, which cells to keep) must be fixed when the study is
  created; varying one is `PROTECTED_PARAMETER`. Text parameters must match a
  fixed grammar and are always design parameters. Agents may vary `tuning`
  and `display` parameters.
- **Execution.** The job stores only `{ method, methodVersion,
  methodSourceSha256, values }`. The worker loads the method from its own
  library, refuses `TRUSTED_METHOD_CHANGED` if the bytes differ, revalidates
  values, compiles the script with the workflow-package wrapper, and runs it in
  the isolated no-network sandbox. Outputs are checked with the workflow output
  validator.
- **Results.** One transaction records a new analysis object, a lineage edge,
  every output (the `analysis` RDS becomes the new object's checkpoint, so it can
  be opened in the workspace or feed a follow-on), and a
  `trusted_method_summary` artifact. Only the metric keys the catalog declares
  reach the trial summary and selection rules.
- **Requirements.** The isolated R runtime must be configured. The
  `expert_r.execute` grant is not required, since no caller code runs. Packages
  outside the base image are installed with
  `--build-arg INSTALL_TRUSTED_METHOD_PACKAGES=true` on the R image.
  For registry builds with scripts/build-r-images.py, select `--profile private --trusted-methods`. The demo image excludes the optional layer. Changing the option or the velocity installer changes the scientific base cache key.

**Approval.** Project owners and admins approve one exact release digest per
project under *Agent access → Approved workflows*. Agents cannot approve.

**Studies.** A person with write access defines a study: the approved release,
the exact input datasets (pinned by SHA-256, with a study-owned input object),
the parameters the agent may vary and their allowed values, a trial limit, a
limit on active runs, and a CPU-second budget. Every other parameter is fixed.
Studies cannot be edited, only closed. An agent sees only open studies that its
sponsor created.

**Plans.** The agent asks for a plan with a study, dataset, and choices. The
server checks that each choice is a permitted value, applies the release's
cross-parameter checks, and stores an immutable plan whose SHA-256 digest
covers the actor, release, approval, inputs, full parameters, resources, and
outputs. Plans expire after an hour. A choice outside the study is
`STUDY_AMENDMENT_REQUIRED`; a forbidden combination is
`STUDY_CONSTRAINT_VIOLATION`.

**Admission.** Submitting `{ planId, planDigest, requestId }` runs one
transaction that rechecks the delegation, the sponsor's write role, the approval,
the current release, the open study, and the pinned input. It then checks every
budget, reserves the run's maximum CPU time, records the run, and queues the job.

| Budget | Source | Default |
| --- | --- | --- |
| Active agent runs, whole installation | `AGENT_MAX_OUTSTANDING_RUNS` | 4 |
| Active runs, all of one sponsor's agents | `AGENT_MAX_OUTSTANDING_RUNS_PER_SPONSOR` | 2 |
| Active runs and total reserved CPU seconds, one agent | delegation limits | 1 / 14,400 |
| Trials, active runs, and CPU seconds, one study | study | set by its creator |

Failing a budget returns `429 BUDGET_EXCEEDED` with `details.budget` naming the
level. Admissions are serialized with one database lock, so concurrent agents
cannot overrun a shared budget. Reservations are never refunded: failed and
canceled runs still count against trials and CPU budgets. The same `requestId`
returns the original run; a plan can be submitted only once.

**Dispatch recheck.** When the worker claims a queued agent job it checks again.
It cancels the job with `AGENT_AUTHORITY_REVOKED` before any R contact if the
delegation was revoked or expired, the approval was revoked, the release was
superseded, the study was closed, or the agent asked to cancel.

**Runs and results.** Run states are `queued`, `running`, `cancel_requested`,
`candidate_ready`, `quarantined`, `failed`, and `canceled`. `candidate_ready`
means the job completed and produced its declared result object; it is not
scientific acceptance. Output that completes after a cancellation request or
after the delegation was revoked is `quarantined`. Agents read a bounded result
summary (numbers, booleans, and short strings only).

**Coverage.** A run can finish cleanly while testing only part of its data,
for example a pseudobulk comparison that skips cell types without samples in
both conditions. When a result reports how many of its groups it tested (a
library method's `<unit>_tested` and `<unit>_skipped` summary values, recorded
as `coverage` when the run finishes, or the built-in condition comparison's
tested and skipped cell types), results, the run list and `inspect_run` show
`coverage` (for example `1 of 16 cell types tested`). When at most half were
tested, `technicalValidation` is `passed_with_warnings` with a warning, the run
list says so, and accepting it requires `acknowledgeCoverage: true` and a
`note` giving the reason (`COVERAGE_ACKNOWLEDGEMENT_REQUIRED` otherwise); the
note is recorded with the decision as `Accepted with low coverage (...)`.

**Sample integration.** The multi-sample Seurat release integrates samples
with Seurat v5 `IntegrateLayers`: `integrationMethod` is `none`, `cca`, `rpca`
or `harmony` (a tunable choice a study may let the agent vary), and
`integrationBatch` (`sample`, `donor` or `batch` from the sample sheet) is a
design setting a person fixes. Clustering and UMAP use the integrated
reduction; integration needs LogNormalize, and Harmony needs the `harmony`
package in the R runtime (the run fails with that message otherwise). Every
multi-sample clustering reports `clustersOneCondition` and
`clustersOneSample`: clusters at least 90% one condition or one sample. A
study may recommend the trial with the fewest one-condition clusters. Without
integration, cell types often split by condition (on the Kang IFN-beta PBMC
data, 14 of 18 clusters were one condition; with CCA, 0 of 15), and a
per-cell-type condition comparison then has almost nothing to test.

**Columns of a result.** Saved analyses record their cell metadata columns
(`cellMetadata`: names, numeric or categorical, and the values of columns with
at most 60), from the built-in pipelines and from library methods that save an
analysis. The study form offers them for column settings (cell type, sample,
condition, cluster columns), the values of the chosen condition or cluster
column for settings such as `reference` and `test`, and one box per cluster
for a `Name clusters` mapping. Results saved before this have no recorded
columns, and the form falls back to typed names.

**Earlier agents of the same sponsor.** Revoking an agent and delegating again
creates a new agent identity. So that the new agent can carry on, it can read
(not change) the runs and notebook notes every agent of the same sponsor made in
the project: run receipts, results, inspection, and citing those runs' figures
in reports, all within its own capabilities and disclosure profile. Each run
says `madeByThisDelegation`. Cancelling stays limited to the delegation that
submitted the run, and sandbox runs stay with the agent that ran them.

**Acceptance.** A person accepts one candidate per study with
`expectedAcceptedRunId` set to the study's current accepted run (or `null`). If
it changed in the meantime the request fails with `BASELINE_CHANGED`. Each
acceptance is recorded append-only. Accepting moves the study's accepted-result
pointer; it never copies or overwrites another analysis. *Agent access →
Approved workflows* shows each study's trials in one table (the varied
choices, the result's cells and clusters, and any summary field that differs
between trials) so the candidates can be compared before one is accepted.

**Selection rules.** A study may declare `selectionRule: { metric, goal }`
(goal `max` or `min`), for example `{ "metric": "nClusters", "goal": "max" }`.
The metric must be one the release declares in `selectableMetrics`, and its
kind must be `descriptive` or `quality`. Inferential metrics, such as counts of
significant genes or test statistics, are refused: ranking trials by them would
reward trying analyses until one reaches significance. The rule is fixed with
the study.
`GET …/studies/:studyId` then reports `selection`: the finished trial the rule
ranks first (earliest on ties), and the comparison table marks it *Best by
rule*. It is a recommendation: nothing is accepted automatically. Agents
without `results.read` see the rule but not trial summaries or the pick.
*Open in workspace* on a candidate's row opens its result object for normal
inspection.

**Follow-on studies.** A study of a release whose input is an analysis object
(today `seurat-markers`) is created with `sourceStudyId` or
`sourceAnalysisObjectId` instead of `datasetIds`. The source study must run the release the follow-on declares as
its input (`seurat-qc-cluster`), must have an accepted result, and must have
been created by the same person (runs execute as the study creator, who must
own the result). The study pins that exact result object, the run it came from,
and the acceptance version; accepting a different result in the source study
later does not change it. Agents plan follow-on trials as usual; `datasetId`
defaults to the study's only input (or the first sample of a sample sheet). A follow-on run is
`candidate_ready` once its job completed and recorded the declared summary
artifact, and acceptance records that artifact.

**Building on your own result.** With `sourceAnalysisObjectId` a study runs on
a result you saved from a built-in pipeline you ran yourself (Seurat, multi-
sample or spatial), with no agent study first. It must be yours, from a
completed run of a pipeline the release accepts, past clustering when the
release needs clusters, and its dataset must have a recorded checksum. The
study pins that object, the job that produced it and the dataset version.

In the UI, choose the release under *New study* and pick the source under
*Builds on*: your saved results and accepted study results are listed
separately. Follow-on studies of cluster markers, gene set enrichment and the
condition comparison can run on the Slurm target like any other study; the
rest run locally.

**What is and is not enforced.** Budgets are enforced at admission. The local
worker runs one job at a time, and physical CPU and memory limits come from the
R runtime container's configuration, not from a per-run sandbox. Runs execute
in the shared R service, so the isolation is the existing trusted-lab
deployment model (see [deployment](deployment.md)), not a hostile-tenant
boundary. HPC targets are phase 3.

## Slurm execution target (phase 3)

Seurat pipeline runs (`seurat.pipeline.v1`, `seurat.multisample.v1`) and
reviewed library methods (`trusted.method.v1`) can run on a Slurm cluster
instead of the installation's R service. People choose **Run on →
Slurm cluster** in the workbench; a study created with
`executionTarget: "slurm"` sends every agent run in it to the cluster.

**How a run executes.** The worker claims the job as usual, then over SSH to the
login node it:

1. creates `<SLURM_REMOTE_ROOT>/<jobId>/` with `input/`, `output/`, `lib/`;
2. copies `r-backend/hpc-runner.R`, `r-backend/lib/seuratPipelineCore.R` (the same
   analysis code the R service runs), `params.json`, `inputs.json`, and the dataset
   files;
3. writes `job.sh` with `--job-name=tro-<jobId>`, CPUs, memory, and wall time
   (an agent run's reservation, or 1 CPU / 8 GiB / 1 h), plus partition, account
   and QoS, and submits it with `sbatch --parsable`;
4. polls `sacct` (falling back to `squeue`) and renews its lease meanwhile;
5. on `COMPLETED`, copies back `result.json` and `checkpoint.rds`, verifies the
   checkpoint's SHA-256, and records the result exactly as for a local run.

The dispatch is recorded in `hpc_dispatches` before `sbatch`. A restarted worker
re-attaches to the stored Slurm job id, or finds it by its `tro-<jobId>` name,
instead of submitting again. Canceling the job in the app, or an agent canceling
its own run, sends `scancel`. Failed jobs record the Slurm state and the tail of
`slurm.out` in the job log.

**Configuration** (web and worker processes):

| Variable | Meaning |
| --- | --- |
| `SLURM_SSH_TARGET` | `user@login-node` for a dedicated service account (see "Which cluster login" below) |
| `SLURM_PERSONAL_LOGIN` | `1` accepts that the login is a person's own account; without it Cairn refuses to submit jobs through a login that looks personal |
| `SLURM_SSH_KEY`, `SLURM_SSH_KNOWN_HOSTS`, `SLURM_SSH_PORT` | Key file, pinned host keys (enables strict checking), port |
| `SLURM_REMOTE_ROOT` | Absolute cluster directory for run workspaces (for example scratch) |
| `SLURM_PARTITION`, `SLURM_ACCOUNT`, `SLURM_QOS` | Passed to `sbatch` |
| `SLURM_RSCRIPT` | Command that runs R on compute nodes, for example `apptainer exec /path/cairn-r.sif Rscript` |
| `SLURM_MODULES` | Optional `module load` list |
| `SLURM_POLL_SECONDS` | Poll interval (default 30) |
| `SLURM_MAX_RUNNING` | Cluster jobs waited on at once (default 4; `0` puts Slurm jobs in the local queue) |

**Which cluster login.** The server keeps an SSH key for this login, so whoever
controls the server can do anything the login can do on the cluster. With a
person's own login that is everything they can do: read all their files, spend
their allocations, and use their SSH keys and agent to reach other hosts. Use a
dedicated service account whenever the cluster offers one: an account no person
logs in to, whose only key is Cairn's, with access only to `SLURM_REMOTE_ROOT`
and the shared data it needs.

On many clusters a separate account is hard to get. Cairn therefore checks the
login once an hour (read-only: counts, never file contents) and treats it as
personal when any of these is true:

- `SLURM_SSH_KEY` is not set, so the server uses its default keys or SSH agent;
- the account has shell history (`.bash_history`, `.zsh_history`, ...);
- `~/.ssh` holds private keys (`id_ed25519`, `id_rsa`, ...);
- more than one key is listed in `~/.ssh/authorized_keys`.

A login that looks personal is refused: the compute-targets status shows the
cluster as unavailable with the reason, job submission fails with
`SLURM_PERSONAL_LOGIN`, and qualification fails its `dedicated-login` check.
Set `SLURM_PERSONAL_LOGIN=1` to accept it. Before you do, reduce what a stolen
server key could do:

- make a key only for Cairn (`ssh-keygen -t ed25519 -f ~/.ssh/cairn`) and set
  `SLURM_SSH_KEY` to it, never your everyday key;
- in `~/.ssh/authorized_keys` on the cluster, limit that key to the server's
  address and turn off forwarding:
  `from="<server IP>",no-agent-forwarding,no-port-forwarding,no-X11-forwarding,no-pty ssh-ed25519 AAAA... cairn`
  (qualification reports when the key has no `from=` limit);
- keep `SLURM_REMOTE_ROOT` in scratch or a project folder, not your home;
- use the Apptainer sandbox (`SLURM_APPTAINER_IMAGE`), which mounts only the
  run's folder, never your home;
- remove the key from `authorized_keys` when you stop using Cairn.

`npm run local:setup` sets `SLURM_PERSONAL_LOGIN=1`, because there the app runs
on your own computer, which already holds your cluster key. Remove it if the
same settings move to a shared server.

The compute nodes need R with Seurat, hdf5r, jsonlite and digest; the simplest
route is the project's R image converted to Apptainer. `GET
/api/projects/:projectId/compute-targets` (people) and `GET
/api/automation/v1/projects/:projectId/targets` (agents, `cairn targets
list`) report whether the cluster is reachable, using `sinfo`.

**Execution lanes.** Slurm jobs have their own worker loops
(`SLURM_MAX_RUNNING` of them) and their own claim limit, so a job waiting in the
cluster queue never holds the local slot, and local work never delays a Slurm
submission.

**Reviewed methods on Slurm.** A `trusted.method.v1` job with
`executionTarget: "slurm"` runs the method's pinned script in the cluster's
container sandbox (the same one agent runs use, so it needs
`SLURM_SANDBOX_EXEC` and a qualified target). The run gets the default size
`SLURM_METHOD_CPUS` (1), `SLURM_METHOD_MEMORY_MIB` (8192) and
`SLURM_METHOD_WALL_SECONDS` (3600). The cluster must return exactly the
method's declared output files; each is stored and checked against its
declared type, and the result records the cluster sandbox policy version.
Slurm jobs are never assigned to a compute runner.

Cluster markers, pathway enrichment and the replicate-aware condition
comparison on Slurm copy the analysis's saved checkpoint (checksum checked
first) to the cluster with their runner (`r-backend/hpc-markers.R`,
`hpc-enrichment.R` or `hpc-condition.R`) and analysis library
(`lib/clusterMarkers.R`, `lib/enrichmentGsea.R` or
`lib/conditionComparison.R`), the code the R service runs. The condition
comparison receives the design the server resolved from the study's samples
and contrast, never caller text; a saved version that lacks the contrast's
columns fails with the same "choose the saved version that contains…" message
as a local run. The result table comes back into project storage only if its
SHA-256 matches the one R recorded, and the summary is sanitized and stored as
for a local run. The Markers and Pathway enrichment pages, and the saved contrasts on
Study Design, offer "Run on: Slurm cluster" when the target is reachable; the
condition comparison needs edgeR and limma in the cluster's R, and enrichment on the cluster needs the
cluster's R to have clusterProfiler, fgsea and the organism annotation
packages, even when this installation's R does not. A `seurat-markers` study
can set `executionTarget: "slurm"`.

**Current limits.** Seurat pipelines, cluster markers (`deg.find_markers.v1`),
pathway enrichment (`enrichment.gsea.v1`), condition comparison
(`condition.pseudobulk_de.v1`) and reviewed methods run on Slurm, and
agent sandbox runs can also use it once the target is qualified (see
*Sandboxes on Slurm*). Multi-step workflow packages still run on the server
or a compute runner. Approved workflow runs on the cluster rely on the site's
Slurm and container configuration for isolation. Remote commands are built from
validated tokens and single-quoted; no caller text reaches the remote shell.

## Verified code first

Agents are steered to reviewed code before they write their own:

- `GET …/projects/:projectId/verified-code` (`metadata.read`, MCP
  `list_verified_code`) lists every built-in workflow release and trusted
  library method, whether this project approved it, its upstream source,
  declared deviations and parameter roles, and the reviewed multi-step chains in
  `trusted-methods/workflows.json`. It returns no handler files or paths.
- The MCP server's instructions tell agents to call `list_verified_code`
  first, run what fits through a study, ask a person or `create_proposal` when
  an entry fits but is not approved, and write their own R only as a last
  resort. `run_r_script` is described as the last resort.
- An agent's own script must carry a `reason` (20-1000 characters) naming
  the verified entries it checked and why none fits; without it the run is
  refused with `REASON_REQUIRED`. The reviewer sees the reason on the run.
- Everything an agent's own script produces is flagged as AI-written code.
  Sandbox runs report `authorship: "ai_written"`. The result analysis object
  carries `aiAuthorship` (agent, sandbox run, reason, script digest and the
  run's current review state) on every project object read, and the app shows
  an "AI-written code · Needs review" badge on the run, in the saved-version
  list, and in the status bar of every analysis page while that result is
  open. The badge stays after promotion, reading "Reviewed and kept".

## Isolated development (phase 4)

An agent with `development.executeCandidate` can write and run its own R
scripts, but only inside a **sandbox** a person defined. This is how an agent
does analysis that no approved workflow covers, without being able to change
existing work.

**Sandboxes.** A person with write access picks 1-10 of their own saved
analyses (each pinned by its checkpoint's SHA-256), a run limit, at most 5
active runs, and a CPU-second budget. Content is immutable; a sandbox can only
be closed. An agent sees only open sandboxes its sponsor created.

**Runs.** `POST …/sandboxes/:sandboxId/runs` with `{ requestId, title, script,
reason, tab, inputAnalysisObjectId? }` runs the script once as an ordinary Expert R job owned
by the sponsor. In the local target that is the ephemeral Expert R container:
no network, a read-only copy of the pinned checkpoint available as `obj`, no
project storage mount, 2 CPUs, 8 GiB, 15 minutes, and at most 50 output files
(200 MB). Outputs are written with `write_table`, `save_figure`, and
`save_workspace`. The exact R environment is pinned at submission. The admission
transaction rechecks the delegation, the sponsor's write role and Expert R
access, the open sandbox, and the pinned input, then checks the installation,
sponsor, agent, and sandbox budgets (shared with approved workflow runs) and
records the run. The worker's claim-time recheck cancels a queued run if the
delegation was revoked or expired, the sandbox was closed, or the agent asked to
cancel. The same `requestId` returns the original run.

**What the agent sees.** `GET …/sandbox-runs/:runId` returns the run state
(`queued`, `running`, `cancel_requested`, `draft_ready`, `quarantined`,
`failed`, `canceled`), the output file list, the last lines of the R console
(on success and failure), and the script as readable steps. With
`results.read`, `GET …/sandbox-runs/:runId/files/<name>` returns a text output
(up to 256 KiB) or a PNG/SVG figure (up to 2 MiB, base64). Files are read from
the stored bundle after its checksum is verified.

**Drafts and promotion.** Every output is a new draft result: a child of the
input, private to the sponsor, like any Expert R result. Nothing existing is
changed. Under *Agent access → Sandboxes* the sponsor (or a project owner or
admin) reads each run's steps, figures, tables, and console, and promotes or
discards it, once. Promoting publishes the result as a project branch named
after the run, which makes it visible to the rest of the project.

**Notebook view.** Each run is shown the way the app shows notebooks:
numbered, read-only Markdown and R cells. Each step of the script (split at
`# ---- Normalize ----` or `# Normalize ----` comments) becomes a Markdown cell
with the step's title and leading comments, followed by its R code, and each
output file appears under the step whose code names it. The default *Readable*
view hides defensive code: `stopifnot`, `stop`, `warning`, and `message` calls,
guard clauses whose only effect is to stop or return, and `tryCatch`, `try`, and
`suppressWarnings`-style wrappers, which are reduced to the expression they
protect. *Exact code* shows what ran. *Save as notebook* copies the run into a
notebook in one of the project's analyses (with the run id and script SHA-256 in
its first cell), where it can be read, edited, and versioned like any other
notebook. The same view is available for an approved release's analysis source
(*Read the analysis steps*), which for `seurat-qc-cluster` is
`r-backend/lib/seuratPipelineCore.R`. That file is now part of the release
digest, so approvals of the earlier `seurat-qc-cluster` release must be given
again.

### Sandboxes on Slurm

A sandbox can send its runs to the Slurm target, with a per-run reservation
(1-64 CPUs, 1-1024 GiB, 1-48 hours) set when it is created. This is allowed only
while the target is **qualified** for sandbox use.

The R process runs inside a container, with the same runner and helpers as the
local container. Usually the app builds the container command itself from an
Apptainer image:

| Variable | Meaning |
| --- | --- |
| `SLURM_APPTAINER_IMAGE` | Absolute path of the `.sif` image on the cluster. The app runs `apptainer exec --containall --cleanenv --no-home` and mounts only the run's folder: read-only at `/work`, with `output`, `tmp` and `home` writable over it. `/tmp` inside comes from the run's `ctmp` folder. Your home folder and other file systems are not mounted. |
| `SLURM_APPTAINER` | The command, if not `apptainer` (for example `singularity`) |
| `SLURM_APPTAINER_NO_NETWORK` | `1` adds `--net --network none`. Needed for `no-network` where the kernel is older than 6.7, if the site lets users create network namespaces |
| `SLURM_SANDBOX_EXEC` | Instead of the above: your own container command, used as given, for example `apptainer exec … --bind {work}:/work /path/image.sif`. `{work}` is the run's work directory |
| `SLURM_SANDBOX_IMAGE_DIGEST` | `sha256:…` of that image, recorded with every result |

Inside the container, `confine.py` adds Landlock rules: writes only under
`output`, `tmp` and `home`, and reads only from system folders, R and its
libraries, and the run folder. In the app-built container, a node without
Landlock still runs the job, and the container's mounts are the boundary. With
your own `SLURM_SANDBOX_EXEC`, Landlock is required.
| `SLURM_QUALIFICATION_MAX_AGE_DAYS` | How long a qualification stays valid (default 30) |

The worker stages `work/expert-runner.R`, `work/input/checkpoint.rds`, and
`work/input/analysis.R`, makes the input read-only, and submits a job script
that runs the container and then archives `work/output`. It lists the archive on
the login node (no links or special files, at most 50 files and 200 MB),
copies it back, extracts it into a private directory, validates every file again
exactly as the local broker does, and stores a fresh bundle. Results record the
policy `slurm-sandbox-policy.v1` and the configured image digest. Cancellation
and re-attachment after a worker restart work as for Seurat runs.

**Qualification.** `npm run slurm:qualify` (same `SLURM_*` settings and
`DATABASE_URL` as the worker) runs three small jobs on the real cluster inside
the sandbox container and records the result in `hpc_qualifications`:

| Check | Passes when |
| --- | --- |
| `reachable` | `sinfo` answers |
| `dedicated-login` | the login looks like a service account, or `SLURM_PERSONAL_LOGIN=1` accepts a personal one (see "Which cluster login") |
| `sandbox-configured` | `SLURM_APPTAINER_IMAGE` (or `SLURM_SANDBOX_EXEC`) and `SLURM_SANDBOX_IMAGE_DIGEST` are set |
| `job-roundtrip` | the probe job completes and its output comes back |
| `no-network` | the sandboxed R process cannot open an outbound connection |
| `no-job-submission` | `sbatch` and `srun` are missing or fail inside the sandbox |
| `no-credentials` | no `~/.ssh`, SSH agent socket, or cloud credentials are visible |
| `input-read-only` | writing into the staged input directory fails |
| `writes-confined` | writes outside `output`, `tmp` and `home` fail, including after `chmod`, into `/tmp`, and from a child process |
| `reads-confined` | a file the check leaves next to the run folder, and your home folder, cannot be read |
| `cpu-limit` | the process is pinned to no more CPUs than requested |
| `memory-limit` | a job allocating ~3 GiB under `--mem=512M` does not complete |
| `cancel` | `scancel` stops a running job |

Agent sandboxes can use the cluster only while the latest record for the current
settings passed and is recent; changing the container command, image,
partition, account, QoS, modules, or run directory requires a new run. The
compute targets list (`GET …/compute-targets`, `cairn targets list`) shows
`sandbox.ready` and the last checks. The checks are evidence about this
configuration, not a proof of isolation: kernel and scheduler vulnerabilities,
shared filesystems outside the run directory, and site policy still matter.

### Remote folders on the cluster

A person creating a cluster sandbox can pin up to five named folders on the
cluster, for example `raw = /scratch/lab/pbmc_runs`. The agent can then work
with the data that lives there without ever holding an SSH key or a shell:

- `GET …/sandboxes/:id/remote/:root?path=` lists a folder (names, types, sizes;
  at most 500 entries) and `GET …/sandboxes/:id/remote/:root/file?path=&offset=`
  reads a file: text in pages of 256 KiB, PNG/SVG images up to 2 MiB, binary
  files as metadata only.
- `run_r_script` takes `remoteInputs: [{ root, path }]` (at most five). The
  worker copies each file on the cluster into the run's read-only
  `work/input/files/`, records its size and SHA-256 in
  `agent_sandbox_remote_inputs`, and the script reads it with
  `input_path("raw/filtered/matrix.h5")` or `read_input(...)`.

Enforcement is on the server, below the MCP and CLI: paths are relative, use a
fixed character set and contain no `.`/`..` parts; every path is resolved with
`realpath -e` on the cluster and accepted only inside the folder's real path,
so symbolic links cannot lead out; only `realpath`, `stat`, `find`, `dd`, `cp`,
`chmod` and `sha256sum` are run, with every argument quoted; after a copy the
source must still resolve to the same file. Agents see folder names, not their
cluster paths. Each listing and read is an `automation_audit_events` row
(`sandbox.remote-listed`, `sandbox.remote-read`), and a refused escape is
recorded as `denied` with `REMOTE_PATH_OUTSIDE_ROOT`. The folders are fixed
when the sandbox is created; close it and make another to change them. The
MCP server also refuses absolute paths and `..` before sending anything.

The boundary is Cairn' SSH account on the login node: it must be able to
read the pinned folders, and anything that account can read inside them can be
shown to the agent. Someone with write access to a pinned folder could swap a
path component for a link between the check and the copy; the post-copy check
narrows but does not close that window, so pin folders only that people you
trust can write.

### Review flags for custom code

Every sandbox run shows its reviewer a list of lines to check before promoting
(`reviewFlags` on the run, from `shared/scriptReviewFlags.mjs`): shell, native
or dynamically built code; network or package-install attempts (which the
sandbox blocks anyway); file deletion; writes outside the output helpers; and
scientific changes that alter later results: removing cells or features,
overwriting metadata or identities, and random steps before any `set.seed()`.
Flags are guidance for the person, not a security control: isolation comes from
the sandbox, and nothing is accepted until a person promotes it.

## Agent notebook

Everything agents do in a project reads top to bottom like a notebook, filed
under the analysis tab each step serves. The tabs are fixed
(`shared/agentNotebookTabs.mjs`): `qc`, `normalize`, `pca`, `integrate`,
`cluster`, `umap`, `deg`, `enrichment`, `cellchat`, `explore`.

- **Verified cells** are runs of reviewed code through a study. They are
  placed automatically: built-in workflows by job type (markers and pseudobulk
  DE under `deg`, GSEA under `enrichment`, and so on), trusted library methods
  by catalog category (`qc`, `integration` → `integrate`, `annotation` →
  `cluster`, `differential` → `deg`, the rest → `explore`). A cell shows the
  release and version, the study's objective, the agent's parameter choices,
  the saved version read and produced, and the reviewed R on request
  (`GET …/workflow-releases/:releaseId/steps`). Library methods show their own
  R file. A run whose release was later superseded still shows its R while the
  file's bytes match what that release pinned; otherwise the endpoint answers
  `409 RELEASE_SOURCE_CHANGED`.
- **AI-written cells** are sandbox runs. `run_r_script` requires a `tab`
  (`400 TAB_REQUIRED` otherwise); runs from before tabs were required are filed
  under `explore`. A cell shows the agent's reason, the script as numbered
  readable steps with each output under the step that wrote it, and the review
  state. A person sees the runs of sandboxes they may review (their own, or
  all for owners and admins); others are only counted.
- **Ledger cells** are the agent's [analysis ledger](#analysis-ledger) entries
  (decisions, cluster labels, findings, issues, checklist answers) with the
  outputs they cite, visible to the sponsor, owners and admins.
- **Notes** are short Markdown cells an agent places between steps
  (`POST …/notebook/notes` with `{ requestId, tab, markdown }`, `report.write`,
  at most 8000 characters and 500 per delegation). They are idempotent by
  `requestId` and append-only in the database.

Cells are records: agents only append, and nothing edits or reorders a cell
once written. People read the notebook at `GET /api/projects/:projectId/agent-notebook`
(`?tab=` for one tab) on the **Agent notebook** page, and each analysis tab
shows its own cells in an **Agent work in this step** side panel. An agent
reads back its cells, and those of earlier agents of the same sponsor, with
`GET …/projects/:projectId/notebook` (`metadata.read`). `?detail=brief` (the
MCP default) returns one line per cell: kind, id, title, short text, state and
analysis object ids; ledger cells carry only their title, since `get_ledger`
reads the entries. `?limit=N` keeps the N most recent cells and reports how many
were omitted.

The open notebook and analysis side panel refresh when the server reports a
change to a note or run. The stream sends a refresh signal, and the notebook
fetches the current records with the viewer's permissions. Both views keep
their once-a-minute refresh when the browser tab is visible.

## Agent reports (phase 5)

An agent with `report.write` can draft a report (for example a paper) section by
section for people to review.

| Operation | Route | Capability |
| --- | --- | --- |
| Start a report | `POST …/reports` with `{ requestId, title }` | `report.write` |
| This agent's reports, with each section's status | `GET …/reports` | `report.write` |
| A report with sections, version history, and reviews | `GET …/reports/:reportId` | `report.write` |
| Write or revise a section | `POST …/reports/:reportId/sections` with `{ requestId, key, heading, body, position?, figures? }` | `report.write` |

A section is Markdown (at most 64 KiB) identified by a stable `key` such as
`methods`. Writing the same key again stores a new immutable version; earlier
versions and their reviews are kept. A figure is either the plot a finished
figure run of an approved release made (`{ agentRunId, caption }`, recording the
release and the figure bundle's SHA-256), or an output file of the agent's own
finished sandbox run (`{ sandboxRunId, file, caption }`, recording the file's
and the script's SHA-256). With the CLI, pass `--figure run_<id>=Caption` or
`--figure sbr_<id>/umap.png=Caption` to `reports write`, once per figure.
Reviewers see the figures inline in the section.

Under *Agent access → Reports* the sponsor, or a project owner or admin, reads
each section rendered (raw HTML is not rendered) with its figures, and approves
it, requests changes (with a comment), or comments. A new version needs its own
review. The agent reads the decisions and comments with `get_report` and
revises. A person finalizes the report once the latest version of every section
is approved; a finalized report cannot change. *Download Markdown* exports the
report with figure references and a provenance list. Section and review history
is append-only in the database.

## Analysis ledger

Blind replications of published studies (see [agent evaluation](agent-evaluation.md))
showed that agents get headline results roughly right but make the same three
mistakes. They stop after one global clustering. They write anomalies and cheap
checks into the caveats instead of resolving them. And they leave their key
judgements buried in scripts and console logs: which cluster is which cell type,
and which number supports which sentence. A reviewer then has to reconstruct
all of that. The ledger turns each judgement into a record with its evidence,
and the server computes an audit of what is missing.

An agent with `report.write` records entries as it works (`POST
…/projects/:projectId/ledger`, MCP `record_ledger_entry`). Every entry has a
`kind`, an analysis `tab`, a `title` and `evidence`. Evidence is a list of
`{ sandboxRunId | runId, file, locator, value }`: the run output that supports
the entry, where in it (a row, a column, a cluster), and the number read there.
Definitions and validation live in `shared/analysisLedger.mjs`.

| Kind | Records | Required |
| --- | --- | --- |
| `decision` | A choice that could change results (thresholds, integration, resolution, gene sets) | `choice`, `alternatives`, `rationale`, `impact`; `sensitivity.checked` needs evidence |
| `annotation` | The label of one group in one grouping (`seurat_clusters res0.6`, `myeloid_sub res0.5`) | `label`, at least two `markers`, `confidence`, evidence; `alternatives` unless confidence is high |
| `finding` | One claim the report will make | `statement`, `confidence`, `sampleSupport` (`all`, `most`, `one`, `not_checked`, `not_applicable`); evidence with a locator or value |
| `issue` | Something unexpected | `observation`; closed by a later issue entry with `refersTo`, `status` `resolved` (with evidence) or `accepted` (with a reason) |
| `check` | One item of the standard checklist | `item`, `status` (`done` with evidence, `not_applicable` or `blocked` with a note) |
| `interpretation` | What one or more runs showed, as biology, and what to do next | `observation`, `meaning`, at least one `alternatives` explanation, the `test` that would tell them apart, `nextStep`, `confidence`, evidence; `outcome` (`confirmed`, `refuted`, `partly`, `inconclusive`) with `refersTo` when it settles a prediction |
| `prediction` | What the agent expects a run to show, written before the run | `expectation`, `rationale` |

**Interpretation between steps.** The blind runs kept the biology for the end:
they clustered, labelled and compared, and only the report said what the
results meant. Signals that should have changed the next step went unread (a
coagulation factor marking the expanded monocyte subset, MHC-II genes on a glial
subcluster). An `interpretation` entry makes the agent say, after each run, what
it saw, what it means biologically, what else could explain it, what would tell
the explanations apart, and what it will do next. A `prediction` written before
a run and settled by a later interpretation's `outcome` makes expectations
explicit, so a refuted expectation is visible instead of being explained away.

The trusted method **`characterize-groups`** gives the interpretation an
unbiased starting point. It ranks every group's markers (and, with
`condition-column` and `reference`, every group's condition contrast) and runs
preranked GSEA (fgsea) against MSigDB collections (hallmark, GO BP, Reactome,
KEGG, immunologic; msigdbr 7.5.1). Its `signals` output lists the strongest
genes and pathways per group and contrast in a fixed shape (`source, group,
contrast, kind, name, score, padj`), plus pathways that move the same way in
every group (`group` = `all groups`), which catches contrast effects too weak
to reach significance in any single small group. An agent's own sandbox script
can write the same shape to a file ending in `signals.csv`.

The **standard checklist** (`ANALYSIS_CHECKLIST`) covers the steps the blind
runs skipped or did only superficially:

- per-sample QC thresholds, doublets, and ambient RNA
- integrated versus unintegrated structure
- more than one clustering resolution
- the sample make-up of every cluster
- a label with marker evidence for every cluster, with the top markers that do
  not fit explained
- canonical markers for every expected lineage, including absent ones
- re-clustering each major compartment
- an independent signal behind any state call that expression clusters alone
  cannot make (malignant versus normal, infected versus bystander,
  perturbation or donor assignment)
- replicate-aware comparisons
- every finding checked in each sample
- every anomaly investigated
- the limits of the interaction analysis

**Evidence is verified when the entry is written.** A sandbox run must belong
to the agent, have finished with outputs (`draft_ready`) and list the cited
file. The file's and the script's SHA-256 are recorded with the entry. A value
cited from a CSV or TSV output with a locator of the form `row <column>=<value>[,
<column>=<value>...], column <column>` is compared with that cell of the file
(at the precision cited, and as a percentage when it ends in `%`). A different
value is refused with `409 EVIDENCE_VALUE_MISMATCH` and the value found, and so
is a table locator that cannot be checked: one that starts with `row` but does
not parse, names a key column the table lacks, or matches more than one row (a
pathway cited without its group). Other locators are kept as text, and each reference records `valueCheck` (`matched`
or `unchecked`); the audit shows checked values with ✓. A
workflow run must belong to the agent and have produced its result. Missing
evidence is `EVIDENCE_NOT_FOUND` or `EVIDENCE_RUN_REQUIRED`, and a malformed
entry is `INVALID_LEDGER_ENTRY` with `details.field`. Entries are append-only
(`agent_ledger_entries`) and idempotent by `requestId`. A newer annotation for
the same group, or a newer check for the same item, supersedes the older one in
the audit.

**Recorded as the agent works.** Ledger entries appear in the
[agent notebook](#agent-notebook) as cells under their tab as soon as they are
written. The notebook re-reads every 15 seconds while it is open, so a person
watching sees the reasoning arrive. Ledger cells are shown to the sponsor and to
project owners and admins, the same people who can review the runs they cite.
To keep the ledger current, an agent that holds `report.write` cannot start a
sandbox run while more than one of its finished runs is not cited by an
interpretation entry. That submission is refused with `409 LEDGER_BEHIND`, and
`details.runs` lists the runs waiting for an interpretation. Other entry kinds
citing the run do not count: the point is that the agent says what each run
showed before deciding what to run next.

**The audit** (`GET …/ledger/audit[?reportId=]`, MCP `get_ledger_audit`) is
computed from the entries on every read.

- **Blocking:** open issues, checklist items not addressed, no findings, report
  citations of entries that do not exist, and a report that cites nothing.
- **Review first:** blocked checklist items, issues accepted without a fix,
  findings seen in one sample or not checked across samples, low-confidence
  findings and labels, high-impact decisions whose alternative was not tried,
  and finished sandbox runs that no entry cites (`RUN_NOT_IN_LEDGER`; listed in
  `uncitedRuns`). Uncited runs are work the reviewer has not been told about,
  for example variants that were tried and dropped.
  Also: runs no interpretation cites (`RUN_NOT_INTERPRETED`), predictions no
  interpretation settled (`PREDICTION_UNTESTED`) or that were refuted
  (`PREDICTION_REFUTED`), and strong signals no entry mentions
  (`SIGNAL_NOT_INTERPRETED`, one per group and contrast with at least one
  pathway or three genes). Signals are read from `characterize-groups` outputs
  and sandbox files ending in `signals.csv`; a gene matches as a whole word and
  a pathway by its name without the collection prefix, with underscores read
  as spaces. `signalCoverage` counts how many were interpreted.
- **Tables:** findings, labels, decisions, interpretations and issues, each
  with its evidence, and the checklist.

Agents get a summary by default: counts, gaps, the checklist (with when each
item was last recorded), citations and `entryCounts`. `?detail=full` (MCP
`full: true`) adds the tables. Entries are listed by `get_ledger`, which takes
`since` (an ISO time) to skip earlier sessions of the same grant.

With `reportId`, the report's sections are checked against the ledger. Reports
cite findings as `[F:<entry id>]`, labels as `[A:<entry id>]` and interpretations as `[N:<entry id>]`.
In the summary, review and info gaps that concern only entries recorded before
the report and not cited by it are counted in `earlierWork` instead of listed;
blockers are always listed.

Without `reportId`, `?since=<ISO time>` applies the same cut-off to earlier
sessions: gaps about entries and runs from before it are counted in
`earlierWork`, signals from earlier runs are not listed, and checklist items
answered before it carry `earlierSession: true`. A run stays current while an
entry recorded after the cut-off, or cited by the report, uses it as evidence.
The MCP tool sends the time its session started unless given `since`, a
`reportId`, or `allSessions: true`.

**People** see each agent's ledger and audit at `GET
/api/projects/:projectId/agent-ledgers`. Under *Agent access → Reports*, the
audit of the delegation that wrote the report is shown above its sections.
Citations in the text link to the audit row, and each evidence entry opens the
cited file. Finalizing a report whose audit still has blocking gaps returns
`409 LEDGER_GAPS_OPEN` with the gaps. The reviewer can ask the agent to close
them, or finalize with `{ "acknowledgeLedgerGaps": true }`, which is audited as
`report.finalized-with-ledger-gaps`. *Download Markdown* states the gap counts
under the title and appends the full audit as the report's last section. A
report whose agent kept no ledger is unchanged.

## Route inventory (phase 0 gate)

Agent credentials are refused before routing by `agentCredentialGuard`
(`backend/automation/automationRoutes.js`):

| Route family | Agent credential |
| --- | --- |
| `/api/automation/v1/*` | Accepted, with per-operation authorization |
| Every other path, including `/api/projects/*`, `/api/jobs`, `/api/workflows`, `/api/expert-r/*`, `/api/private-r-kernels/*`, `/api/r/*` (R proxy), `/api/server-data/*`, `/api/artifact-versions/*`, `/api/auth/*`, uploads, and agent governance routes | `403 AGENT_ROUTE_NOT_ADAPTED` |
| Any request carrying both a session cookie and an agent credential | `400 AMBIGUOUS_CREDENTIALS` |

The check is case-insensitive and applies to malformed agent-shaped tokens.
Legacy routes authenticate only the HttpOnly session cookie, so they never
resolve an agent token. The automation API does not accept session cookies.
Agent-governance routes (`/api/projects/:projectId/agent-delegations`,
`agent-proposals`, `automation-audit`) require a signed-in person.

## Automation API

All responses are JSON with a `schema` field and `Cache-Control: no-store`.
Errors use `{ error, code, retry, correlationId }`; `retry` is `never`,
`after-delay`, `after-review`, `after-operator-restart`, or `same-request-id`.
`same-request-id` means: repeat the same call; for a `POST`, reuse its `requestId`.
`WORKFLOW_SOURCE_CHANGED` (503) means the server was updated while running;
stop and ask your sponsor to have it restarted. A failed run has no result, so
it does not use up one of the study's trials; it is still charged the CPU it
used. A study allows at most as many failed runs as it has trials
(`BUDGET_EXCEEDED` with budget `study-failures`).

| Operation | Route | Capability |
| --- | --- | --- |
| Identity, sponsor, effective capabilities, limits | `GET /api/automation/v1/context` | — |
| Project summary | `GET /api/automation/v1/projects/:projectId` | `metadata.read` |
| Datasets | `GET /api/automation/v1/projects/:projectId/datasets?limit=` | `metadata.read` |
| Completed project runs (method or script title, input and result analysis, and `madeAs`, the agent's run id, when an agent made it); `?analysisObjectId=` for the runs that read or produced one analysis; `?scope=mine` for runs by this sponsor's agents | `GET /api/automation/v1/projects/:projectId/runs` | `results.read` |
| Submit a proposal | `POST /api/automation/v1/projects/:projectId/proposals` | `proposal.create` |
| This agent's proposals | `GET /api/automation/v1/projects/:projectId/proposals[/:proposalId]` | `proposal.create` |
| Verified code: every reviewed release and library method, approved here or not | `GET …/projects/:projectId/verified-code` | `metadata.read` |
| This agent's notebook cells, by analysis tab | `GET …/projects/:projectId/notebook` | `metadata.read` |
| Add a notebook note | `POST …/projects/:projectId/notebook/notes` | `report.write` |
| Analysis ledger entries, optionally `?kind=` and `?since=` | `GET …/projects/:projectId/ledger` | `metadata.read` |
| Record a ledger entry | `POST …/projects/:projectId/ledger` | `report.write` |
| Ledger audit, optionally against a report | `GET …/projects/:projectId/ledger/audit[?reportId=][&detail=full]` | `metadata.read` |
| Approved releases | `GET …/projects/:projectId/workflows` | `workflow.plan` |
| Sponsor's open studies, with full trial history | `GET …/projects/:projectId/studies[/:studyId]` | `workflow.plan` |
| Create or read a plan (package and source lists summarized; `?detail=full` for all) | `POST …/plans`, `GET …/plans/:planId` | `workflow.plan` |
| Submit a plan | `POST …/runs` with `{ planId, planDigest, requestId }` | `workflow.executeApproved` |
| Run receipt and result summary | `GET …/runs/:runId`, `GET …/runs/:runId/results` | `results.read` |
| Diagnostics of a finished run (cluster sizes, QC before/after, PCA variance), its inspectable artifacts, and follow-on steps | `GET …/runs/:runId/inspection` | `results.inspect`, `labels` profile |
| One table page (up to 2000 rows; the CLI's `--all` follows every page, optionally `sort=avg_log2FC` or `sort=p_val_adj:asc`) or figure (PNG/SVG/PDF) of a finished run | `GET …/runs/:runId/artifacts/:artifactId?offset=&limit=&table=&group=&sort=&format=` | `results.inspect`, `labels` profile |
| Cancel own run | `POST …/runs/:runId/cancel` | `run.cancelOwn` |
| Sponsor's open sandboxes, or one with this agent's runs | `GET …/sandboxes[/:sandboxId]` | `development.executeCandidate` |
| Run an R script in a sandbox | `POST …/sandboxes/:sandboxId/runs` | `development.executeCandidate` |
| Sandbox run state, files, console, steps; cancel | `GET …/sandbox-runs/:runId`, `POST …/sandbox-runs/:runId/cancel` | `development.executeCandidate` |
| One sandbox output file | `GET …/sandbox-runs/:runId/files/<name>` | `results.read` |
| Reports and sections | `…/reports`, `…/reports/:reportId`, `…/reports/:reportId/sections` | `report.write` |

A plan that repeats the study's accepted run (same workflow version, input
and resolved settings) carries `alreadyAccepted` with that run's id, so an
agent can read the existing result instead of spending budget.

Human routes (session only) under `/api/projects/:projectId`:
`workflow-releases`, `workflow-releases/:id/approve`,
`workflow-releases/:id/steps`, `workflow-approvals/:id/revoke`, `studies`,
`studies/:id`, `studies/:id/close`, `agent-runs`, `agent-runs/:runId/accept`,
`agent-sandboxes`, `agent-sandboxes/:id`, `agent-sandboxes/:id/close`,
`agent-sandbox-runs/:runId/review`, `agent-sandbox-runs/:runId/files/<name>`,
`agent-reports`, `agent-reports/:id`, `agent-reports/:id/reviews`,
`agent-reports/:id/finalize`, `agent-reports/:id/export`, `agent-notebook`, and `agent-ledgers`.

A proposal request is:

```json
{ "requestId": "req-qc-0001", "kind": "code", "title": "Add a QC metric",
  "summary": "Why and what it affects", "body": "diff --git …" }
```

`requestId` is the idempotency key for that delegation: the same id and content
returns the original proposal (`200`, `replayed: true`); the same id with
different content is `409 IDEMPOTENCY_CONFLICT`. Unknown fields are rejected.
Open proposals are capped per delegation (`429 PROPOSAL_LIMIT`). Requests are
rate-limited per credential (default 60 per minute).

## CLI

`cli/cairn.mjs` is a thin client for the automation API. It reads the
credential from `CAIRN_AGENT_TOKEN` or `--token-file`, never from argv,
and refuses plain HTTP to non-local servers.

```bash
export CAIRN_URL=https://cairn.example.org
```

```bash
node cli/cairn.mjs context
```

```bash
node cli/cairn.mjs datasets list --project proj_example
```

```bash
node cli/cairn.mjs proposals create --project proj_example --kind code \
  --title "Add a QC metric" --patch candidate.patch
```

```bash
node cli/cairn.mjs plans create --project proj_example --study study_example \
  --dataset ds_example --choice clusterResolution=0.8
```

```bash
node cli/cairn.mjs runs submit --project proj_example --plan plan_example --digest <plan digest>
```

```bash
node cli/cairn.mjs runs results --project proj_example run_example
```

```bash
node cli/cairn.mjs runs inspect --project proj_example run_example
node cli/cairn.mjs runs artifact --project proj_example run_example art_example --format png --out umap.png
node cli/cairn.mjs notebook add --project proj_example --tab cluster --file note.md
node cli/cairn.mjs reports write --project proj_example rep_example --key results --heading Results --file results.md
```

Other commands: `workflows list`, `studies list|show`, `plans show`,
`runs list [--mine]`, `runs status` (state, `failure` and the next step
first), `runs cancel`, `notebook show`,
`reports list|show|create`. `plans create|show --brief` prints only the plan
id, digest and choices with the `runs submit` command to run next.

### Seeing results

1. `runs results` gives each trial's summary (cells kept, clusters).
2. `runs inspect` (needs `results.inspect` and the `labels` profile) adds
   per-cluster sizes, QC distributions before and after filtering, PCA
   variance, the run's artifacts with `readable.tables` and `readable.figures`
   (the ids `runs artifact` accepts), and `followOns`: the approved releases
   that read this result. A follow-on run (markers, figures) has no clustering
   of its own; its `input` names the saved clustering it read, with that
   clustering's cluster sizes and, for a multi-sample result, samples per
   condition. Cells per sample in each population come from the
   `study_composition` recipe of the condition study release. Its composition
   and expression recipes group cells by the `cell_type` labels a person
   applied (unlabeled cells keep their cluster number), or by clusters when the
   study fixes a `groupMap`; the run summary's `populations` says which.
   A figure run's `summary` is its figure artifact's summary, including
   `missingFeatures` (requested genes absent from the data). Named tables in a
   figure bundle are listed in `readable.tables` with their `table` name and
   row count; read them with `runs artifact … --table <name>`, and add `--all`
   to fetch every page.
3. Marker tables and figures come from those follow-on releases
   (`seurat-markers`, `standard-figures` with recipes such as `figure_umap`,
   `figure_qc`, `figure_dot`, and `figure_spatial` for a tissue map of a spatial result). They run on a clustering a person accepted, in a
   study the sponsor opens; `followOns[].openStudies` lists any that exist.
   Then `runs artifact` reads a marker table page (`--group <cluster>`) or saves
   a figure (`--format png --out file.png`); the MCP tool `preview_artifact`
   returns the PNG as image content for multimodal agents.
   The dot plot, heatmap and feature figures draw up to 12 genes from
   `featureNames` (`"CD3E,MS4A1,CD14"`). The sponsor either fixes the list for
   the study or lets the agent choose it per trial (the study's variations show
   `featureNames: ["*"]`; pass it in the plan's `choices`). Without a list the
   figure shows the top variable genes. The figure's summary records
   `geneSource` and any `missingFeatures` the dataset lacks.
4. A study pins the release it was created on. After a server update that
   leaves the method unchanged, its approval and the study move to the new
   release on their own (`currentReleaseId`). When the method or runtime
   changed, `studies list` marks affected studies `runnable: false` with a
   reason until the sponsor re-approves; if the release's settings or inputs
   changed too, the sponsor uses *Recreate on current release* on the study to
   carry its inputs, choices and limits over to the newly approved release.
5. Each admitted run reserves its worst-case CPU time (CPUs x maximum wall
   time, for example 1 CPU-hour for a clustering run) against the delegation's
   budget while it is queued or running. When the run ends, whether it
   completed, failed or was canceled, only the CPU time it actually held is
   charged and the rest is given back. `context` reports
   `budget.remainingCpuSeconds`, and the sponsor sees the CPU-hours used on the
   agent's card, so a run that would not fit can be planned around before it
   is refused with `BUDGET_EXCEEDED`.

JSON goes to stdout and diagnostics to stderr. Exit codes: `0` ok, `2` usage,
`3` credential, `4` denied, `5` not found, `6` conflict or limit,
`7` unavailable or unreachable, `1` other. Without `--request-id`, the CLI
derives one from the content (or, for `runs submit`, from the plan), so
re-running a command after a lost reply returns the original proposal or run
instead of creating a duplicate.

## MCP server

`cli/cairn-mcp.mjs` serves the same automation API as MCP tools over
stdio, so an MCP client (an AI assistant or agent framework) can use Cairn
directly. Like the CLI it has no authority of its own and reads the credential
from `CAIRN_AGENT_TOKEN` or `CAIRN_AGENT_TOKEN_FILE`; tools never take
a credential argument.

Tools: `get_analysis_guide`, `get_context`, `get_project`, `list_datasets`, `list_runs`,
`list_verified_code`, `list_workflows`, `list_targets`, `list_studies`, `get_study`, `create_plan`,
`get_plan`, `submit_run`, `get_run`, `get_run_results`, `inspect_run`, `preview_artifact`, `cancel_run`,
`create_proposal`, `list_proposals`, `get_proposal`, `list_sandboxes`,
`get_sandbox`, `run_r_script`, `get_sandbox_run`, `read_sandbox_file`,
`cancel_sandbox_run`, `get_notebook`, `add_notebook_note`, `list_remote_files`, `read_remote_file`, `list_figures`,
`view_figure`, `get_figure_history`, `create_report`, `list_reports`,
`get_report`, `write_report_section`, `record_ledger_entry`, `get_ledger`, and
`get_ledger_audit`. `read_sandbox_file`,
`read_remote_file` and `view_figure` return PNG images as MCP image content, so
a multimodal agent can look at its own plots, at figures people saved in the
project gallery, and at plots in a pinned cluster folder. `get_figure_history`
returns the dependency-ordered steps behind selected figures (see
[analysis workflows](analysis-workflows.md#figure-gallery-and-history-export)).

`get_analysis_guide` returns the analysis playbook in
`cli/skills/cairn-analysis/SKILL.md` without calling the server. The same file
is a skill an assistant can load from disk. It asks for the manual work that
follows a pipeline run: comparing many resolutions, sub-clustering every
labeled population to test whether it is homogeneous, reviewing genes for
their biology, and turning odd observations into tested hypotheses. The ledger
checklist has matching items (`cluster.resolution`, `cluster.subcluster`,
`cluster.homogeneity`, `explore.gene-review`, `explore.hypotheses`), so the
audit shows when a step was skipped.

An agent can therefore work three ways, each enforced by the server: run
certified pipelines and trusted methods inside studies (`create_plan`,
`submit_run`); run its own R in a sandbox, where every run is flagged for and
held until a person's review; and read the evidence (figures, results, pinned
remote data) it needs to decide what to do next. A refusal from the
server (for example `BUDGET_EXCEEDED`) comes back as a tool error with the
server's JSON. Tools that create something derive their request id from the
content, so a repeated call after a lost reply returns the original.

Example client configuration (the token file is readable only by the agent's
OS account):

```json
{
  "mcpServers": {
    "cairn": {
      "command": "node",
      "args": ["/opt/cairn/cli/cairn-mcp.mjs"],
      "env": {
        "CAIRN_URL": "https://cairn.example.org",
        "CAIRN_AGENT_TOKEN_FILE": "/home/agent/.cairn-token"
      }
    }
  }
}
```

## Deployment prerequisites

The application can separate agent and human authority only if the agent
cannot obtain human credentials. Before issuing agent credentials:

- Run the agent under a separate OS account or isolated runtime. It must not be
  able to read the sponsor's browser profile, session cookies, password manager,
  SSH keys or agent socket, or this server's secrets.
- Mount only the agent token into that runtime, for example as a file read with
  `--token-file`. Do not put tokens in URLs, shell history, logs, or notebooks.
- If an agent is given a person's own login or SSH access, Cairn cannot
  distinguish it from that person or revoke that access.
- Revoke credentials you suspect have leaked; revocation is immediate.

## Not yet implemented

Slurm for approved job types other than the Seurat pipelines, cluster
markers, gene set enrichment and the condition comparison, per-run OS
isolation for approved workflow runs in the shared R service, composition
beyond one follow-on step, and standing acceptance rules.
Agent-specific limits do not change what people can do with their own
sessions.

## Tests

- `backend/agent-delegations.test.js`: real Express + PostgreSQL. Forged
  credentials, legacy-route refusal, mixed credentials, cross-project and
  capability scope, sponsor role loss, revocation and expiry, disclosure
  projections, idempotent and concurrent proposal submission, limits,
  immutability, audit attribution, and the CLI end to end.
- `backend/agent-capabilities.test.js`: delegations never exceed the sponsor's
  role; frozen actor contexts; fixed policy switches.
- `backend/agent-approved-runs.test.js`: the full plan → admit → lost reply →
  candidate → compare-and-swap acceptance journey; variations and joint
  constraints; changed inputs; approval separation; trial, delegation, compute,
  and racing sponsor budgets; claim-time cancellation after revocation, study
  close, or release supersession; cancellation and quarantine; the CLI.
- `backend/agent-sandboxes.test.js`: sandbox creation and input pinning, agent
  script admission and replay, budgets, claim-time cancellation, reading text
  and image outputs from a real bundle, privacy of drafts, promotion through a
  published branch, and the report write → review → revise → finalize → export
  journey, and the analysis ledger: verified evidence, replay, issue closure,
  append-only rows, the report audit and the finalization gate.
- `backend/analysis-ledger.test.js`: ledger validation, the audit's gaps and
  ordering, report citation checks, and the MCP checklist and instructions.
- `backend/slurm-sandbox.test.js`: qualification against a fake Slurm that runs
  job scripts for real (passing, failing checks, settings changes), and sandbox
  runs on the cluster including reservations, console capture, and rejected
  outputs.
- `backend/readable-r.test.js`: the readable step view and the notebook form of a run.
- `cli/cairn.test.mjs`, `cli/cairn-mcp.test.mjs`,
  `src/pages/AgentAccess.test.jsx`, `src/pages/AgentWorkflows.test.jsx`,
  `src/pages/AgentSandboxes.test.jsx`, `src/pages/AgentReports.test.jsx`.

## Running agents on your own computer

Agents run approved workflows with the R the app already uses, and they run
their own R only in a no-network container. Locally:

- **Approved workflows without a container.** Nothing to set. The identity is a
  digest of the R home, R version and every installed package with its library
  path, so after installing, removing or upgrading a package, restart and
  approve the workflows again. To hold them to one fixed setup instead, see
  `docs/workflow-trust-and-inspection.md`.
- **Agent sandboxes and Expert R.** With Docker running, build the R image and
  set `EXPERT_R_SANDBOX_IMAGE` to its `sha256:…` id. `npm run dev` then also
  starts the sandbox broker on `127.0.0.1:8090` and enables Expert R for the web
  service and worker with a generated token (`APP_DEPLOYMENT_MODE` defaults to
  `private` and `EXPERT_R_ACCESS_POLICY` to `project-roles`, so project writers
  need no separate operator approval). Each run is a fresh container with no network.

  ```powershell
  docker build --target runtime -t cairn-r:local r-backend
  ```
