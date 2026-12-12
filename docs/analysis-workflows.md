# Analysis workflows

## From raw counts to a condition comparison

This is the standard path for a study with several samples in two or more
conditions. Each step runs Seurat on your private analysis; queued steps run on
the saved version.

1. **Create a project**, then choose **Add dataset → 10X H5 analysis workflow →
   Single-cell RNA, several samples**. Upload one Cell Ranger `filtered_feature_bc_matrix.h5`
   per biological sample. Enter each sample's condition, and its donor code and
   batch if known, or open **Paste a sample sheet** and paste one line per file
   (file name, condition, donor, batch) from a spreadsheet. The sheet is kept if
   you leave the page, and is restored from the last preparation otherwise. The
   files are checked when the run starts.
2. Set QC, normalization, PCA, clustering, and UMAP settings and choose
   **Run pipeline**. If cells separate by sample or
   condition rather than by cell type (colour the UMAP by `condition`), set
   **Sample integration → Seurat RPCA across samples** and run it again: RPCA
   aligns the same cell types across samples for clustering and UMAP only, and
   expression values and condition tests are unchanged. When it completes, choose
   **Open saved version**. Rename a result from its **⋮** menu on Projects.
3. Inspect **Quality control**, **PCA**, **Cluster**, and **UMAP**. Re-run a step
   with different settings if needed.
4. Open **Markers / DEG** and choose **Run marker analysis**.
5. In **Annotate clusters** on the same page, name every cluster from its top
   markers. Several clusters can share a label. Keep **Use these labels as the
   current identities** selected and choose **Apply**. This adds a metadata column
   (default `cell_type`) and leaves `seurat_clusters` unchanged. Then choose
   **Save analysis**; queued runs only see saved changes.
6. UMAP, dot plots, and analyses run with **Group by → Current identities**
   (markers, pathway enrichment, CellChat) now use the cell-type labels.
7. Open **Study design**. Under **Samples recorded when this analysis was
   prepared**, choose **Use recorded samples** to register the conditions and
   samples you entered at upload and map their cells by `sample_id`.
8. Add a comparison: numerator and denominator conditions, **Cell type column**
   `cell_type`, and the replication unit. Save it and choose **Run edgeR
   pseudobulk**. The newest result appears under the saved contrast. Download
   the complete table from **Runs & Results → Condition comparison results**.

Cluster labels are your interpretation of marker genes, not an automated or
reference-validated annotation. Cell types with too few cells or replicates per
sample are skipped and listed with the result.

Other views along the way:

- **Quality control** opens with the thresholds the pipeline actually applied
  and states them, so the page does not suggest a different filter.
- **UMAP → Cell groups → Colour by** colours cells by any categorical metadata
  column (for example `sample_id` or `condition`) to check mixing across
  samples.
- **Exploratory analysis → Group composition by sample** shows the share of
  each cluster or identity in each value of a metadata column (usually
  `sample_id` or `condition`). Samples are grouped by condition. This view is
  descriptive: one bar per sample, with no statistical test.
- **Pathway enrichment** previews the strongest pathways in both directions,
  higher and lower in the target group. The complete table is in the export.
- **CellChat** names each opaque group with its private label while the
  owner's analysis is open. Its pathway preview lists distinct pathways, each
  with its strongest sender and receiver pair.

### Worked example: COVID-19 BALF (GSE145926)

The path above was run end to end on GSE145926 (Liao et al., 2020): 12
bronchoalveolar lavage samples (3 healthy, 3 mild, 6 severe), QC 200–6000
genes and ≤ 10% mitochondrial RNA, 2000 variable genes, 30 PCs, resolution 0.8.
That gave 74,861 cells in 29 clusters, which were annotated into 14 cell types
from their markers. Composition by condition reproduced the paper's main
finding:

| Cell type | Healthy | Mild | Severe |
|---|---|---|---|
| Alveolar macrophages | 88% | 47% | 1.4% |
| SPP1+ macrophages | 0.2% | 8% | 34% |
| FCN1+ macrophages | <0.1% | 0.5% | 27% |
| Neutrophils | 0% | 0.3% | 7.8% |
| CD8 T cells | 1.3% | 21% | 2.3% |

edgeR pseudobulk, severe versus healthy with donor as the unit, tested the six
cell types with enough cells in both groups. Interferon-stimulated genes
(for example `RSAD2`, `IFITM1`, `USP18`) were higher in severe disease. CellChat
on the labelled cells named CCL and CXCL signalling from FCN1+ macrophages and
SPP1 signalling from SPP1+ macrophages among its candidates. These are
descriptive reproductions. The author knew the paper's headline findings before
running the analysis.

## Recover an accepted analysis submission

Analysis jobs and recipe steps retain a small submission identifier on this
computer before work is submitted. The server commits a receipt with the accepted
run. Reusing that identifier returns the original run; different inputs or settings
under the same identifier are rejected. A new intentional run receives a new
identifier.

After reconnecting or reopening the app, saved identifiers are checked against the
authenticated installation, account and project using read-only requests. Open
**Project → Runs & Results → Runs to check** to choose **Check again** or
**Open run**. The monitor opens that specific run, including an older run
when more recent work exists. Recovery never repeats a scientific submission.
Closing the desktop client does not cancel accepted server work.

If a response was lost, the app blocks further submissions in that project until
the earlier request is checked. An unavailable or missing receipt does not prove
that no work is running. Inspect existing runs before choosing **Forget this
run**; forgetting permits a new submission and can therefore duplicate work.
The app does not resubmit the forgotten request automatically.

At most 24 saved identifiers and one monitoring selection are retained locally.
They contain IDs, hashes and timestamps, without scientific source, settings,
results, credentials or server paths. Switching accounts or installations prevents
old identifiers from being used in the new scope. Logout clears them. Recovery
requires writable browser storage, the Web Locks API in a secure browser context
and a server with submission-receipt support. Open windows coordinate their
saved identifiers before admitting work, so an unresolved submission in another
window also blocks a new submission in that project.
Earlier runs without receipts remain available in execution history. Private R
uses separate request receipts and its own ordered session journal, as described
below.

## Reopen a private R session

Opening **Advanced analysis → R console** inspects your workspace's
selected session, latest 30 journal entries, and selected recorded command output.
Reconnecting to the same selected server checks that session again using read-only
requests. **Refresh session status** performs the same inspection. New commands
and object saves require a fresh confirmation that the session is ready; a cached
ready label alone does not enable execution.

Before starting a session, running a cell, saving an output, or restarting, the
app saves that request's identifier and payload hash locally. These bounded
locators survive closing the whole app. Reopening checks the original UUID using
read-only requests and restores the matching kernel, command, publication version,
or linked restart generation. Closing the client does not cancel accepted server
work, and recovery does not replay R or repeat serialization.

When a step has no confirmed answer, a **Waiting for R** panel names it and
offers **Check now**. The panel is hidden the rest of the time. A ready session or a newer journal entry cannot
confirm an earlier request. Unconfirmed and unfinished requests block more
commands and saves, including in another window using the same account and
server. A missing receipt keeps its identifier because work may still arrive.
Inspect the receipt, journal, and saved outputs before explicitly stopping or
restarting a known session. Confirmed memory discard clears unfinished commands
and saves for that generation. A restart keeps its own identifier until the
replacement receipt is resolved. **Stop waiting** requires an explicit warning
acknowledgment because forgetting can permit duplicate work.

Checksums, kernel and generation identifiers, and lineage stay in the saved
records and the API; the console does not show them.

Private R retains at most 24 request locators in 32 KiB, plus one session/command
selection. Source, bindings, parameters, results, credentials, and server paths
are excluded. Logout clears these locators; account, installation, execution
target, and project access checks prevent using them in another scope. Recovery
requires writable browser storage, Web Locks, and private R receipt support on
the selected server. An unavailable receipt keeps further work blocked until
the request is checked or explicitly discarded.

If inspection fails, the console retains the last confirmed output and edited
cells while indicating that current memory availability is unknown. A confirmed
stopped or expired session reports that unsaved memory is lost. Selected saved
artifact versions and retained journal source remain available for explicit
recovery; commands are never replayed automatically.

Use **Show older commands** to inspect earlier journal pages, up to 120 entries
in the open console, and **Copy this code to a new cell** to create an
editable cell from the selected recorded command. Copying
does not execute R or overwrite other cells. Draft edits survive a connection
interruption within the open console; unexecuted drafts are not restored after
closing the app. Switching accounts, installations, projects, or workspaces
clears the previous private console contents. Losing project access clears them
as well.

## Monitor work on the selected server

Open **Project → Runs & Results → Run monitoring** and select one of your analysis
jobs or private R commands. Runs & Results remains available while a custom recipe
is selected. The panel shows the retained server state, execution target,
queue and run elapsed time, available run notes, and resource observations.
Active selected records refresh every five seconds. **Refresh monitoring** checks
the list and the same selected record; these requests never start another run.

Progress and remaining time are explicitly unknown when the runtime does not
report them. Where the isolated R runtime can sample the selected container, CPU
and memory usage include their observation time and scope. Container CPU usage
can exceed 100% across multiple CPUs. Configured resource limits describe an
allowance, separately from measured usage. Guided R usage or unavailable samples
are labeled unreported; the app does not substitute whole-server measurements.
The worker lease, last heartbeat, and lease expiry describe the worker's last
confirmed liveness; they do not measure scientific progress.
Run notes are private to the run owner, bounded, and scrubbed of transport secrets
and private paths.

The connection status is separate from computation status. If the SSH tunnel or
service cannot be checked, the last confirmed run state and elapsed time remain
visible, with their observation time. Reconnect to the same server to inspect the
same durable run. Monitoring does not cancel, retry, or replay work. A terminal
record stops automatic polling, and changing accounts, projects, or servers
clears the previous private observations. Active observations older than ten
seconds are labeled last confirmed, including when a background tab returns to
the foreground. Stored container samples are distinguished from current usage.

## Inspect exact artifact versions

Open **Runs & Results → Artifact versions** to inspect saved analyses, private
input files, workflow outputs, or newly imported files. Select a version to see
its format, size, owner, source run, checksum, and available previews. **Copy
artifact reference** records its exact identity, project, version, and checksum.
Viewing a preview verifies the saved bytes and does not create an analysis run.

Private project owners, administrators, and analysts can import CSV/TSV sample
sheets, tables, JSON, text, PNG/JPEG images, and opaque files. Choose **New version
of selected artifact** to replace a managed file while retaining earlier
contents. Imports remain private to their owner; project membership alone does
not expose another researcher's private files. Public demos disable imports.

Table previews contain at most 100 rows and 100 columns per page, with a 256 KiB
response budget. Raster previews require at most 5 MiB and 12 million pixels.
Other supported files expose metadata only. Imports accept up to 25 MiB for
ordinary files and 200 MiB for RDS, with a per-owner project budget of 200 managed
versions and a configurable 5 GiB default. Existing large checkpoints remain in their current storage.
RDS inspection never deserializes an object in the shared guided-analysis service.

## Import data already on the selected server

In **Runs & Results**, open **Inspect or import artifact files**, then choose
**Browse server data**. Select an **Authorized data root**, browse its folders,
and select one file. Only folders granted to your account and project appear.
The same workflow works with a local analysis server or a server reached through
SSH; it uses the server currently open in the app.

Give the artifact a useful name and choose **Sample sheet (CSV/TSV)** when
appropriate. **Sample details (optional)** retains a sample ID, condition, tissue,
species, or replicate description beside the saved version. These annotations
describe the input; they do not change its contents or create a Study Design.
Choose **Import selected server file** to create an immutable private snapshot.
The server copies and verifies the complete file without downloading it to your
laptop or uploading it through the browser. Progress reports copied bytes and
the import deadline. The saved version retains its checksum, source server,
authorized folder label, relative filename, and sample description. Changes to
the original file do not change an existing snapshot.

Server imports support RDS objects, CSV/TSV tables, JSON, TXT, PNG, and JPEG files.
Archives and raw dataset directories require their separate import workflow. The default server
import ceiling is 512 MiB per file, with a shared 5 GiB managed artifact quota and
200 versions per researcher/project. Outstanding imports and R saves reserve
quota. Operators can adjust these limits; the picker shows the current policy.
Empty, changed, linked, hidden, or unauthorized source files are rejected. Large
directories require smaller subfolders when they exceed the bounded listing.

For free R, refresh **R console → Refresh status**, select the exact saved
input version, and start a new session. Use `read_input("VERSION_ID")` to reopen
RDS, CSV, TSV, JSON, or text inputs; use `input_path("VERSION_ID")` with an
appropriate R package for other selected files. Full RDS contents are read inside the isolated private
runtime; the laptop receives metadata and bounded previews. Importing an RDS file
does not load it into the shared guided-analysis service.

If the connection disappears, new imports are blocked. After reconnecting to the
same server, choose **Check server import status** to inspect the retained request.
An accepted snapshot can finish while the client is disconnected. The app never
automatically submits that import again. If the server process stops or the
deadline expires, inspect the failed request, refresh the source folder, and start
a new import explicitly. Public demos disable this feature; a private deployment
with no authorized data roots shows an empty picker until an operator grants one.

## Figure gallery and history export

**Save Figure** in any plot (UMAP, feature, dot, heatmap, violin) saves the
figure to the current project's gallery, linked to the analysis it was drawn
from, with its settings and a preview. This works even where server file
export is off. Without a project, figures go to your private gallery as before.

In **Figure Gallery** you can:

- search titles, tags and captions, filter by plot type or collection, and see
  figures grouped by collection (for example "Figure 2");
- open a figure to see the full preview and its saved settings, and edit its
  title, collection, tags and caption (owners and admins can edit any figure,
  analysts the ones they saved; viewers can look and export);
- choose **Edit figure** to reopen the figure editor with the saved settings on
  the analysis it came from, and save a new version; the gallery shows the
  latest version and lists earlier ones;
- select figures and **Move** them into a collection, or **Export with
  history**.

**Export with history** keeps only what the selected figures depend on. Each
recorded step reads and writes parts of the Seurat object (cells, counts,
normalized data, variable features, scaled data, PCA, clusters, UMAP, markers).
Working backwards from each figure, a step is kept only when it writes a part
that the figure, or another kept step, reads: a UMAP keeps load, QC,
normalization, PCA, clustering and UMAP, but not marker tables computed later
or a clustering that was overwritten. Checkpoints and forks are followed into
the parent analysis up to the moment they were taken; a server job that
produced an analysis keeps everything before it. Steps recorded after a figure
was saved are not used for it. Code whose effects are unknown (console or
custom R) is kept, and marked, because it might have changed anything.

The kept objects, jobs and steps are ordered so that each comes after
everything it reads, and the export contains one R script (each recorded
step's code in that order, then the plotting code for each figure) plus a JSON
manifest listing what was kept, what was left out, and any state that has no
recorded step. The same export is `POST /api/projects/:id/figures/bundles`
(`format=r` for the script alone) and is recorded in the project audit log.

## Methods draft

In **Analysis branches**, **Download Methods draft** writes a Markdown Methods
section for a branch's current analysis. It is built from the same record as
**Download review record** (`GET /api/projects/:id/methods-text`, with
`branchId` or `analysisObjectId`), and each download is recorded in the project
audit log.

The draft covers every completed step in the analysis's lineage: QC thresholds,
normalization, PCA, clustering and UMAP settings, marker, enrichment, CellChat
and pseudobulk settings with their statistical tests, and each trusted method's
pinned version, parameters, citation and documented deviations. A Software
paragraph lists the R and package versions the runtime reported, and only the
methods that actually ran are cited.

It states what ran, not why. Custom R and console code is identified by a
script hash, not described. Treat it as a starting point: check it against
your analysis, add your reasoning, and attach any custom scripts.

## Ranked Pathway Enrichment

The Pathway Enrichment tab now launches `enrichment.gsea.v1` for one selected
cluster or identity group versus the remaining cells. It ranks every gene that
can be tested by the fixed Wilcoxon comparison, maps gene symbols through an
explicit human or mouse annotation database, and runs local Gene Ontology
Biological Process GSEA. The user cannot supply R code, package names, endpoints,
or file paths.

The job is project-scoped, queued, owner-verified before R contact, protected by
the same lease and signed completion-receipt recovery used by other durable R
jobs, and publishes exactly two artifacts: a private internal CSV table and a
small metadata-only preview for the UI. Its complete CSV is available only through
the authenticated, audited result-download route. The
signed result records the R, Seurat, pathway-analysis, annotation, and organism-
database versions used, so later software changes do not erase its provenance.
UI describes the result as an association, not proof that a pathway is active;
condition-level claims still require biological-sample metadata and a
sample-aware comparison. Species is required rather than guessed. Large
comparisons use a visible, repeatable per-group cell limit (10,000 by default)
so one request cannot silently expand to every cell in a very large object.

The production R image makes `clusterProfiler`, `fgsea`, `AnnotationDbi`, edgeR,
limma, both human and mouse organism databases, and `GO.db` mandatory. The R 4.5.3 image
and real-R enrichment smoke pass on this worktree. Disposable deployment checks
cover the real database, workers, browser, and native shell; any announced public
demo must additionally pass the browser workflow through its final HTTPS host.

Custom R requires the isolated private runtime and remains disabled in the
public demo. New private-runtime setup uses project-role access for owners,
administrators, and analysts. Existing approved-account installations can retain
their operator-granted `expert_r.execute` policy. Explicit operator revocation
overrides either policy. `expert.r.v1` runs a submitted script against one
caller-owned checkpoint in a fresh digest-pinned container with
no network, no project-storage mount, a read-only root, non-root identity, dropped
capabilities, and CPU/memory/PID/time bounds. The output mount is a 200 MiB tmpfs,
so a script cannot consume the shared host disk before post-run validation. The
broker also reserves expected work/archive capacity in process and rejects a run
unless both work and durable-storage filesystems retain an operator-configured
free-space reserve. Up to 50 bounded output files (200 MiB total) are retained as
one private archive; a derived `.rds` may be retained only in this untrusted
Expert R artifact tier, and an
exact byte-for-byte copy of the input is rejected even if it uses another allowed
extension. Those controls provide workload containment and tenant isolation, not
data-loss prevention against an authorized data owner: R can transform or encode
input-derived data. Results and output bundles stay creator-private until an
explicit audited branch publish. Terminal job transport records remove source;
new submissions retain an immutable, creator-private source version in execution
history, including failed and canceled runs. Older jobs whose source was already
removed remain explicitly hash-only. Approved users can
privately import up to five selected CSV, TSV, text, JSON, or RDS files through the
server-controlled picker; those files are owner/project scoped, mounted read-only,
and addressed in R only by server-generated IDs. Owner-visible script failures use
a short fixed, path-free explanation. Sandbox RDS inputs and outputs can be reused
only by downloading/re-importing them through another isolated Expert R run; they
are never promoted into the trusted guided-analysis runtime because RDS
deserialization is an executable-code boundary. Runtime package install is
unavailable; operators manage access with
`npm run expert-r-access -- <grant|revoke|status> <email>`.

**Advanced analysis → R console** accepts free R cells or selected
source with an optional saved analysis and up to five exact private input
versions. Variables persist between commands in that private session. Use
`display_table()` for bounded table previews and ordinary R plotting for PNG
figures; `input_manifest`, `read_input()`, and `input_path()` address the selected
files. A selected saved Seurat analysis is available as `obj`. An empty session
supports general R inspection without requiring a preconfigured pipeline.

Reloading reconnects to an existing session without executing earlier cells.
Stopping, expiry, or process loss discards unsaved memory. The console retains
ordered source and bounded output privately, and shows uncertain completion
without retrying a command. Previews are inspection evidence until explicitly
saved; retaining them does not make an unsaved workspace fully reproducible.

Use **Save an output** to keep a variable as an RDS object or a data frame as a
complete CSV. Enter its exact name, such as `obj` or `markers`, rather than an R expression. Object and table saves
add an ordered serialization command to the private source journal. The initial
per-file limit is 512 MiB with the current streamed-publication runtime; older
images retain their 20 MiB ceiling. CSV output includes every row even when the console or
browser preview shows fewer. CSV saves data columns without R row names or other
attributes; add important row identifiers as a column, or save the data frame as
an RDS object to preserve its R attributes. Tables that exceed browser column or cell budgets
remain available for inspection in private R with a metadata-only browser preview.

Use **Save figure** below a completed console PNG to retain those exact image
bytes. A retained completed figure can be saved after stopping its session. To
keep revisions together, select **Save as a new version of**; earlier versions keep
their own bytes, checksums, and lineage. Saves remain creator-private and survive
session termination. Their evidence records the exact source command, earlier
source references, selected inputs, runtime generation, and pinned environment.
It also reports that untracked intermediate state and external influences can
prevent exact replay.

Inspect saved outputs in the console or **Runs & Results → Artifact versions**.
To reopen an object or table, select its exact saved input version before
starting a new session, then use `read_input("VERSION_ID")`. RDS deserialization
occurs only inside the isolated private runtime. A lost save response requires
an explicit status refresh; refreshing inspects the existing receipt and never
reruns serialization. The existing one-shot R form remains available for durable
table, figure, and file-producing runs.

**Runs & Results → Execution history** brings guided jobs, recipe steps, private
R submissions, live guided R operations, and imported provenance into one bounded
view. It shows recorded source, resolved parameters, input/output versions,
timestamps, status, and environment evidence. Source, parameters, inputs, and
environment manifests remain creator-private even when a result is shared.
Tables and figures use the verified artifact inspector; arbitrary RDS files remain
metadata-only. Missing input versions, legacy source, and incomplete environment
records are listed as replay gaps rather than treated as reproducible runs.

Live guided operations obtain their execution generation and order from the
authenticated R service. The server stores that evidence before acknowledging
history persistence. Loading a checkpoint does not reset process order; restarting
the R service creates a new generation. These records describe the interactive
service process, not a persistent private R kernel. A history-write failure keeps
the completed scientific result and displays an explicit warning.

Private R and executable recipe runs now pin a checksum-addressed environment
manifest containing the exact R/Bioconductor versions, installed R package versions
and available source metadata, OS packages, architecture, and immutable runtime
image. Successful runs retain the manifest as a private artifact; recipe snapshots
retain the same environment reference. A changed worker environment refuses the
run before execution. The snapshot covers container userspace, not the host kernel,
hardware, or downloadable source archives. Restore the original image and verify
its inventory with `npm run expert-r:restore-environment -- --manifest environment.json`;
see the deployment guide for exact-image transfer and registry options.

The spatial workflow takes classic 10x Visium Space Ranger ZIPs, each
containing `filtered_feature_bc_matrix.h5` plus its `spatial/` directory. The
server inspects a bounded archive inventory first and enables the run only after
the matrix, positions, scalefactors, and low-resolution image pass validation.
The allowlisted `spatial.seurat.v1` worker independently validates and extracts
only those required entries, loads counts/image/coordinates with Seurat, performs bounded QC,
normalization, PCA, clustering, and UMAP, and saves a reusable checkpoint with
lineage and provenance.

**Visium HD.** Zip Space Ranger's `outs` folder (or just `binned_outputs`) so it
includes `binned_outputs/square_008um/` or `square_016um/`, each with its
`filtered_feature_bc_matrix.h5` and `spatial/` files. The server records which
bin sizes the upload holds (`metadata.spatial`); 2 um bins are ignored as too
large. The optional `binSizeUm` parameter picks one (default: the largest, which
has the fewest spots). Space Ranger stores HD bin positions as Parquet; the
worker converts the chosen bin's table to `tissue_positions.csv` beside the
job's checkpoint and the R worker reads it with the bin's scale factors and
low-resolution image. Lower the detection and QC thresholds for small bins,
which hold far fewer genes than a cell.

**Several sections.** Tick two to eight Visium uploads in spatial mode and give
each a short section name. The job's dataset is the first section; the others
go in the `samples` parameter as `[{datasetId, sampleName}]`, and admission checks
that every one is an uploaded, validated Visium bundle in the same project. The R
worker loads each section with its own tissue image, prefixes barcodes by section,
merges the counts into one object with a `sample` column, and then runs QC,
normalization, PCA, clustering, and UMAP once on all spots. Clusters are therefore
shared across sections. By default the sections are only merged, so use
sections from comparable runs. To correct section-to-section batch effects,
choose Section integration → Harmony under Clustering (LogNormalize only;
`integrationMethod: "harmony"`). Harmony runs on the PCs with the section as
the batch, and clustering and UMAP use the `integrated.harmony` reduction;
normalized expression, Moran's I and the tissue map are unchanged. The run
summary records `integration: {method, batch: "sample", nBatches}`.

**Tissue map.** After a spatial run, open the result and choose Explore → Tissue
map. Each spot is drawn at its position on the tissue image, coloured by
cluster or any listed metadata column, with the same colours as the UMAP. The
section's low-resolution slide image, kept in the saved version, is drawn behind
the spots and can be turned off; it comes from the read-only
`/tissue-image?image=<name>` route. A
result with several sections shows a Section picker and draws one image at a time
(`&image=<name>`). Type a gene under "Show a gene" to colour the spots by its normalized
expression instead; the values come from `/feature-values?gene=<g>&reduction=spatial`. The
page reads coordinates through the read-only `/reduction-results?reduction=spatial`
route; viewing records nothing. Analyses without a tissue image say so.
Below the gene box, "Genes with a spatial pattern" lists the genes the spatial
run ranked highest by Moran's I (normalized expression of the variable genes on
a six-nearest-neighbour graph of spots within each section; 0 means no pattern,
values near 1 mean neighbouring spots look alike). Each gene is centred within
its own section, so a gene that is only higher in one section is not ranked as
a pattern. With several sections, each gene is also scored inside the section
on screen; a dashed gene has no pattern there (Moran's I below 0.1), and its
tooltip gives both scores. Click one to show it. The
run summary records the top 20 as `spatially_variable_genes` for agents, and
the saved object keeps the full ranking in `misc$spatial_variable_genes`.

"Neighbouring clusters" below the map is a heatmap of which clusters sit next
to each other on the tissue. For every pair it counts neighbouring spots (six
nearest, within each section) and compares the count with 200 shuffles of the
cluster labels within each section; the colour is the z-score, averaged over
both directions. Red pairs border each other more than chance (adjacent tissue
regions), blue pairs less. The run saves it as `misc$cluster_neighbourhood` for
the clusters the run found. The heatmap follows the grouping the map is coloured
by: after reclustering, or when colouring by another metadata column such as
cell type, it is computed again for those labels (100 shuffles above 50,000
spots) and kept in memory for the session.

"Draw a region" switches the map to a lasso: drag around spots, name the region
and choose a metadata column (default `region`). `POST /add-region` with
`{column, label, x, y, image}` labels the spots inside the polygon (tissue
coordinates of the shown section) and keeps earlier labels in that column;
spots outside every region read `Outside`. The map then colours by the column,
so the neighbourhood heatmap compares the regions, and the column can be used
as a Group by choice for markers (save the analysis first: marker runs read the saved version). It is a live
change until you save the analysis. "Undo" next to the confirmation
(`POST /undo-region`) restores the column as it was before the last region,
and removes the column if that region created it; it is refused once the
column has changed since.

Xenium and arbitrary spatial layouts are not yet supported, and spatial
sections can be integrated with Harmony only (not Seurat CCA or RPCA).

The approved multi-condition preparation workflow accepts 2-48 separately
uploaded, validated 10x HDF5 datasets from one project. Each dataset is bound to
one unique sample name and an explicit condition, with optional donor and batch
labels. The allowlisted `seurat.multisample.v1` worker resolves every dataset from
the claimed project job, merges the count matrices with unique cell identifiers,
adds `sample_id`, `condition`, `donor_code`, and `batch` metadata, runs the bounded
Seurat preprocessing recipe, and saves one reusable checkpoint-backed result. It
does not perform batch correction unless Seurat RPCA integration is chosen, and it
never makes a biological condition claim.
The UI reports when fewer than two samples are present in a condition because the
downstream pseudobulk gate will reject that comparison.

Study Design may register more than two conditions, but each saved
`condition.pseudobulk_de.v1` run is one explicit numerator-versus-denominator
contrast. It requires at least two independent samples or donors in each selected
condition, supports donor-paired designs only when donor identities match, and
runs edgeR quasi-likelihood pseudobulk separately per cell type. Unpaired runs
use exactly `~ condition`; paired runs use exactly `~ donor + condition`.
Blocking-factor or covariate requests fail before queueing and again at the worker
boundary, so no accepted design term is silently discarded. Multi-arm omnibus
models, general covariate formulas, and automatic batch correction are not
implemented. The approved multi-condition workflow ingests and merges separate raw
10x HDF5 samples into one saved analysis with explicit sample/condition metadata,
and can optionally integrate them across `sample_id` with Seurat RPCA as part of
the same background run. The interactive Batch Integration tab can
apply Harmony or Seurat CCA to 2-100 technical-batch labels already present in one
loaded Seurat object; it is not a multi-file importer or a substitute for a
biological condition contrast.

The public website demo uses `deploy/compose.demo.yml` as an overlay on a wholly
separate Compose project. It provisions temporary guest projects from one
operator-reviewed canonical checkpoint plus a remapped sample/condition/contrast
design, disables uploads and Expert R, permits one active heavy job per guest and
two globally, and requires the scheduled `demo:cleanup` operation to remove
expired guest projects and files. `deploy/compose.demo-free-tier.yml` adds a
resource-capped ARM64/Caddy candidate for a small public synthetic-data demo; see
the deployment guide before using it. The disposable demo acceptance creates the
real synthetic checkpoint and drives Chromium through UMAP and exploratory
analysis; the ARM64 public host remains a separate required acceptance target. Demo
credentials, Postgres, storage volumes, R tokens, and session secrets must never
be shared with a private deployment.
