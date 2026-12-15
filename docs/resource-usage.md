# Resource usage (efficiency pass, December 2026)

A pass over what the app costs to run: image sizes, idle load, network
payloads and database traffic. Each change below was measured in a development
container; numbers on a real server will differ.

## Changed

| Area | Before | After |
|---|---|---|
| Server images (web, worker, operations) | 295 MB of production Node packages: React, Plotly and the editor were installed as runtime dependencies | 8 MB. Frontend packages are build-time only. |
| Frontend download | 5.2 MB of JavaScript sent uncompressed (no proxy compresses it in the single-host setup); no long-term caching | Brotli/gzip copies are made at build time (1.5 MB brotli). Hashed assets are cached for a year. |
| 3D plot support | Loaded with every 2D plot (PlotlyRenderer chunk 680 KB gzipped) | Loaded only when a 3D view is opened (524 KB gzipped for 2D). |
| Plot payloads | Up to 20,000 per-cell values at 15–17 digits, uncompressed (about 865 KB for one gene plot) | 7 significant digits and gzip for JSON responses (about 210 KB). Statistics keep full precision. |
| Job queue | Every worker queried the jobs table every second while idle | Postgres `NOTIFY` wakes workers when a job is queued or a running job finishes. Idle workers back off to one check every 15 s. |
| Worker status rows | Each worker rewrote its status row every 5 s | Every 15 s, with changes published at once. A silent worker counts as gone after 45 s. |
| Browser polling | Status, job and runner panels kept polling in background tabs | Polling pauses while the tab is hidden and catches up when it is shown again. |
| R health checks | `requireNamespace` loaded about 260 MB of packages into each R process, about 6 s each time | A file-system check that takes about 1 ms. Package loading happens only when an analysis needs it. |
| Container health checks | Every 10–30 s for each of 9 services | Every 60 s once a service is healthy, every 5 s while it starts (needs Docker Engine 25+). |
| Finished background jobs in R | A finished job's analysis stayed in the compute container's memory until the next job arrived | It is released when the job ends and R frees the memory a second later. |
| Job indexes | 15 indexes on `jobs`, two repeating the leading columns of others (`idx_jobs_status`, `idx_jobs_project`). Every lease renewal updated all of them. | Migration 0017 drops the two; lookups use `idx_jobs_claimable` and `idx_jobs_project_status`. |
| R responses through the proxy | Every response was parsed, copied, re-encoded and sent | Responses with nothing to redact (no escapes, private keys, paths or URLs in the text) are sent as R wrote them. About 10 ms and one copy saved per 1.7 MB plot response. |
| Lineage, figure bundle and export visibility | Two queries per analysis object (role check, then the object) | One query for the whole set. |

The desktop app skips the compressed asset copies and the JSON compression,
because its built-in server is reached on the same machine.

## Looked at and left as they are

- **Session check on each request.** Each API request does one indexed lookup of
  the signed-in user, so logging out or deleting an account takes effect at
  once on every server process. Caching it would delay that.
- **R compute containers keep Seurat loaded while idle** (roughly 400 MB each).
  The open analysis lives in that R process's memory, so the packages have to
  stay loaded. Scaling these containers to zero would mean reloading the
  analysis on every first request, which is a larger design change.
  `R_COMPUTE_MEMORY_LIMIT` and the number of compute services can be lowered for
  small servers, or set `CAIRN_COMPUTE_MODE=runner` to run no R on the server.
- **R health check command.** It starts `Rscript` once a minute (about 0.2 s).
  It is not worth replacing.
- **Job lease renewal.** Running jobs renew a 120 s lease every 40 s.
- **Postgres settings and connection pools.** Defaults are reasonable for the
  data sizes involved.
- **Web image contents.** Tests, fixtures and R code are already left out.

- **Plotly bundle.** The 2D chart code registers bar, box, heatmap, histogram,
  scattergl and violin. Each is used (box draws the inside of violins), so
  there is little left to trim.
- **Large lazily loaded chunks.** The notebook editor (about 125 KB gzipped) and
  the lineage view (about 85 KB) load only on their own pages, so they do not
  slow the first visit.
- **List pages.** Runs, versions and projects are each one query.

## Second pass (December 2026)

- **Lineage graph.** The graph and the cycle check read one level of the graph
  per query, and the graph's nodes in one more query, instead of one query per
  object. A ten-step chain now takes about two queries per step.
- **List pages.** Runs, saved analyses, datasets, artifacts, figures, branches,
  analyses, agent runs and reports, reviews, provenance, samples, conditions,
  studies, audit events and the project list each make the same number of
  queries for 2 rows as for 10 (6 to 8 per request), so none read per row.
- **Chart code.** Box and histogram traces are no longer bundled (the app draws
  histograms as bars from server-side bins). gl-text's copy of the WebGL
  library now resolves to Plotly's own, so only one ships. The chart bundle
  went from 1.60 MB to 1.46 MB (about 520 KB to 496 KB compressed).

## Open

- **Measure a real server.** Everything here was measured in a development
  container. An hour of real use on a hosted server, recording each
  container's memory and CPU and the slowest requests, would show what to do
  next.
