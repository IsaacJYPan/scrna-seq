# Private R API for Seurat analyses.

library(Seurat)
library(dplyr)
library(Matrix)
library(ggplot2)

# Container builds verify these namespaces offline and record their versions in
# a root-owned manifest. Health probes need not load every optional analysis
# stack into every interactive R process. Local/source deployments retain the
# original loadability check; actual analysis handlers still load their packages.
runtime_package_available <- local({
  manifest <- NULL
  checked <- new.env(parent=emptyenv())
  function(pkg) {
    manifest_path <- Sys.getenv("CAIRN_R_PACKAGE_MANIFEST", unset="")
    # Without an image manifest, check installation only. Loading each optional
    # package (CellChat, clusterProfiler, GO.db...) just to answer a health
    # check costs ~260 MB and several seconds in every R process. A broken
    # install still fails, with its own error, when the feature runs.
    if (!nzchar(manifest_path)) {
      return(isNamespaceLoaded(pkg) || nzchar(system.file(package=pkg)))
    }
    if (exists(pkg, envir=checked, inherits=FALSE)) return(checked[[pkg]])
    if (is.null(manifest)) {
      manifest <<- jsonlite::fromJSON(manifest_path, simplifyVector=FALSE)
      if (!identical(manifest$schemaVersion, 1L) ||
          !identical(manifest$rVersion, as.character(getRversion()))) {
        stop("The image package manifest does not match this R runtime.")
      }
    }
    entry <- manifest$packages[[pkg]]
    available <- !is.null(entry) && isTRUE(entry$loadable)
    if (available) {
      installed_version <- tryCatch(as.character(utils::packageVersion(pkg)), error=function(e) NULL)
      if (!identical(installed_version, entry$version)) {
        stop("The image package manifest does not match its installed packages.")
      }
    }
    checked[[pkg]] <- available
    available
  }
})

# Load helpers beside this source file, including when sourced from another working directory.
local({
  runtime_env <- parent.env(environment())
  source_files <- lapply(rev(sys.frames()), function(frame) {
    if (is.character(frame$ofile)) frame$ofile else frame$file
  })
  source_files <- Filter(function(file) {
    is.character(file) && length(file) == 1L && basename(file) == "plumber.R"
  }, source_files)
  if (!length(source_files)) stop("Cannot locate the Plumber source directory.")
  runtime_dir <- dirname(normalizePath(source_files[[1L]], winslash = "/", mustWork = TRUE))
  runtime_env$workflow_runtime_root <- runtime_dir
  for (module in c("sessionState.R", "versionChanges.R", "storage.R", "publicParameters.R",
                   "enrichmentGsea.R", "cellChatInference.R", "conditionComparison.R", "conditionStudy.R",
                   "seuratPipelineCore.R", "workflowTrust.R", "standardFigures.R", "clusterMarkers.R", "clusterSweep.R")) {
    sys.source(file.path(runtime_dir, "lib", module), envir = runtime_env)
  }
})

# ── Validation Helpers ──────────────────────────────────────────────

#* @get /runtime/workflow-trust
function(res) {
  tryCatch(workflow_runtime_manifest(),error=function(e){res$status<-503;list(error="Workflow runtime identity unavailable; restart and reapprove.")})
}

# Figure-export format whitelist. `format` is used as the output filename
# extension in /export-figure, so it must be one of these exact values and must
# never be coerced from arbitrary input — otherwise a value like
# "png/../../tmp/evil" would inject a path component into the filename. This is
# the single source of truth shared by the endpoint and its regression test.
ALLOWED_EXPORT_FORMATS <- c("png", "pdf", "svg")

is_allowed_export_format <- function(format) {
  is.character(format) && length(format) == 1 && !is.na(format) && (format %in% ALLOWED_EXPORT_FORMATS)
}

unsupported_export_format_message <- function() {
  paste0("Unsupported export format. Allowed formats: ",
         paste(ALLOWED_EXPORT_FORMATS, collapse = ", "), ".")
}

classify_seurat_pipeline_error <- function(e) {
  msg <- conditionMessage(e)
  if (grepl("hdf5r", msg, ignore.case = TRUE)) return("missing_hdf5r")
  if (grepl("Dataset file not found", msg, fixed = TRUE)) return("dataset_not_found")
  if (grepl("Access denied", msg, fixed = TRUE)) return("storage_access_denied")
  if (grepl("QC filtering would leave fewer than 3 cells", msg, fixed = TRUE)) return("qc_filter_empty")
  if (grepl("none matched the MT- prefix", msg, fixed = TRUE)) return("mt_genes_missing")
  if (grepl("Insufficient cells/features for PCA", msg, fixed = TRUE)) return("insufficient_pca_input")
  if (grepl("Insufficient cells for UMAP", msg, fixed = TRUE)) return("insufficient_umap_input")
  if (grepl("integration needs the harmony R package", msg, fixed = TRUE)) return("integration_package_missing")
  if (grepl("^(Sample integration|Integrating by)", msg)) return("integration_design_invalid")
  "pipeline_failed"
}

#* @plumber
function(pr) {
  pr %>% pr_hook("postroute", function(req, res) {
    if (!isTRUE(req$cairn_authenticated) ||
        !isTRUE(req$cairn_session_loaded) ||
        !isTRUE(req$cairn_session_persist)) return(invisible(NULL))
    sid <- validate_internal_state_key(req$HTTP_X_OBJECT_ID)
    # Save only through the global/per-user count and byte budget.
    store_active_session(sid, global_obj, raw_obj)
    invisible(NULL)
  })
}

#* @filter session_loader
function(req, res) {
  req$cairn_session_loaded <- FALSE
  req$cairn_session_persist <- FALSE
  # Authenticate before even reading an attacker-selected session key. This is
  # deliberately duplicated with the auth filter so filter declaration order
  # cannot make OPTIONS or a rejected request allocate cache entries.
  if (!authenticate_internal_request(req, res)) {
    return(list(error = "Unauthorized: Invalid or missing API token"))
  }
  sid <- tryCatch(
    validate_internal_state_key(req$HTTP_X_OBJECT_ID, allow_missing = TRUE),
    error = identity
  )
  if (inherits(sid, "error")) {
    res$status <- 400
    return(list(error = "Invalid internal R state key"))
  }
  # Health/readiness calls omit X-Object-ID and never consume live-state cache.
  if (is.null(sid)) {
    restore_active_session()
    req$cairn_session_loaded <- TRUE
    return(plumber::forward())
  }

  sess <- load_active_session(sid)
  restore_active_session(sess)
  req$cairn_session_loaded <- TRUE
  req$cairn_session_persist <- TRUE
  plumber::forward()
}

# ── API Token Authentication Filter ─────────────────────────────────
#* @filter auth
function(req, res) {
  # The private R service is called only by Express/the worker, not browsers;
  # OPTIONS therefore requires the same service token as every other method.
  if (!authenticate_internal_request(req, res)) {
    return(list(error = "Unauthorized: Invalid or missing API token"))
  }
  plumber::forward()
}

# ── Plumber API ───────────────────────────────────────────────────

#* @filter cors
function(req, res) {
  # In a production app you might restrict this further, but the Auth token provides the real security
  res$setHeader("Access-Control-Allow-Origin", "http://localhost:5173")
  res$setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
  res$setHeader("Access-Control-Allow-Headers", "Content-Type, X-API-Token, X-Object-ID")
  if (req$REQUEST_METHOD == "OPTIONS") {
    res$status <- 200
    return(list())
  }
  plumber::forward()
}

pbmc3k_demo_path <- function() {
  file.path(
    Sys.getenv("ANALYSIS_ROOT", unset = getwd()),
    "data", "pbmc3k", "filtered_gene_bc_matrices", "hg19"
  )
}

#* Health check
#* @get /health
function(res) {
  package_available <- runtime_package_available
  list(
    status = "ok",
    timestamp = format(Sys.time(), "%Y-%m-%dT%H:%M:%S%z"),
    mode = "R/Seurat runtime connected",
    r_version = as.character(getRversion()),
    r_home = R.home(),
    # Built-in tutorial data the load dialog can offer.
    datasets = list(pbmc3k = dir.exists(pbmc3k_demo_path())),
    # Whether the load dialog can offer opening .rds files (off unless trusted).
    rds_load = identical(Sys.getenv("ALLOW_TRUSTED_RDS_LOAD"), "true"),
    # Whether .h5ad/.h5seurat files can be opened (needs the optional SeuratDisk package).
    h5ad_load = package_available("SeuratDisk"),
    packages = list(
      Seurat = package_available("Seurat"),
      dplyr = package_available("dplyr"),
      harmony = package_available("harmony"),
      CellChat = package_available("CellChat"),
      clusterProfiler = package_available("clusterProfiler"),
      fgsea = package_available("fgsea"),
      AnnotationDbi = package_available("AnnotationDbi"),
      org_Hs_eg_db = package_available("org.Hs.eg.db"),
      org_Mm_eg_db = package_available("org.Mm.eg.db"),
      GO_db = package_available("GO.db"),
      plumber = package_available("plumber"),
      jsonlite = package_available("jsonlite"),
      ggplot2 = package_available("ggplot2")
    )
  )
}

#* Standalone worker readiness check. This route is private/worker-only at the
#* Express boundary. A fresh random challenge filename proves this R process can
#* see the worker's current durable mount; stale copied marker files do not pass.
#* It returns no root path, probe content, or challenge value.
#* @get /internal/worker-readiness
function(req, res) {
  nonce <- if (!is.null(req$HTTP_X_STORAGE_PROBE_NONCE)) {
    tolower(as.character(req$HTTP_X_STORAGE_PROBE_NONCE)[1])
  } else {
    ""
  }
  expected <- "cairn-shared-storage-v1"
  shared <- FALSE
  if (grepl("^[0-9a-f]{32}$", nonce)) {
    probe_path <- file.path(storage_root_path(), paste0(".cairn-worker-storage-probe-", nonce))
    if (file.exists(probe_path) && !dir.exists(probe_path)) {
      link_target <- Sys.readlink(probe_path)
      if (length(link_target) == 1 && nchar(link_target) == 0) {
        content <- tryCatch(readLines(probe_path, warn = FALSE, n = 1), error = function(e) character())
        shared <- length(content) == 1 && identical(content[[1]], expected)
      }
    }
  }
  if (!shared) res$status <- 503
  enrichment_packages <- c(
    "clusterProfiler", "fgsea", "AnnotationDbi", "org.Hs.eg.db", "org.Mm.eg.db", "GO.db"
  )
  list(
    status = if (shared) "ok" else "not_ready",
    storage_shared = shared,
    runtime_session_id = if (shared) r_runtime_instance_id else NULL,
    capabilities = list(
      pathway_enrichment = all(vapply(enrichment_packages, runtime_package_available, logical(1))),
      cellchat = all(vapply(c("CellChat", "NMF"), runtime_package_available, logical(1)))
    )
  )
}

#* Return the R process session ID (changes on every restart)
#* @get /session-id
function(res) {
  list(sessionId = r_session_id)
}

#* Test-only diagnostic for R session key isolation
#* @get /__test/session-state
function(req, res) {
  diagnostics_enabled <- identical(Sys.getenv("ENABLE_R_TEST_DIAGNOSTICS"), "true") &&
    !identical(Sys.getenv("NODE_ENV"), "production")

  if (!diagnostics_enabled) {
    res$status <- 404
    return(list(error = "Not found"))
  }

  sid <- req$HTTP_X_OBJECT_ID
  if (is.null(sid) || nchar(sid) == 0) sid <- "DEFAULT"
  job_observation <- if (exists(sid, envir = test_job_session_observations, inherits = FALSE)) {
    test_job_session_observations[[sid]]
  } else NULL

  list(
    x_object_id = sid,
    has_global_obj = !is.null(global_obj),
    n_cells = if (!is.null(global_obj)) ncol(global_obj) else NULL,
    n_features = if (!is.null(global_obj)) nrow(global_obj) else NULL,
    reductions = if (!is.null(global_obj)) names(global_obj@reductions) else list(),
    active_session_keys = as.list(ls(envir = active_sessions, all.names = TRUE)),
    job_session_observation = job_observation
  )
}

#* Get real QC distribution data from the loaded Seurat object
#* @get /qc-distributions
function(res) {
  if (is.null(global_obj)) return(list(error = "No object loaded. Load data first."))
  admission <- tryCatch(
    public_compute_admission(global_obj, "QC distributions"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  
  tryCatch({
    # Compute percent.mt if not already present
    if (!"percent.mt" %in% colnames(global_obj@meta.data)) {
      mark_live_session_changed()
      global_obj[["percent.mt"]] <<- PercentageFeatureSet(global_obj, pattern = "^[Mm][Tt]-")
    }
    
    mt_vals <- as.numeric(global_obj$percent.mt)
    feature_vals <- as.numeric(global_obj$nFeature_RNA)
    count_vals <- as.numeric(global_obj$nCount_RNA)
    total_cells <- length(mt_vals)
    sample_idx <- bounded_sample_indices(total_cells)
    
    # A multi-sample object also reports each value's sample, so QC can be
    # split by sample (bounded to 48 samples, the study limit).
    samples <- if ("sample_id" %in% colnames(global_obj@meta.data)) as.character(global_obj$sample_id) else NULL
    split_ok <- !is.null(samples) && !anyNA(samples) && length(unique(samples)) >= 2L && length(unique(samples)) <= 48L
    c(
      list(
        # I() keeps these as JSON arrays even for a single cell.
        percent_mt = I(round(mt_vals[sample_idx], 3)),
        nFeature_RNA = I(feature_vals[sample_idx]),
        nCount_RNA = I(count_vals[sample_idx]),
        n_cells = total_cells,
        n_values = length(sample_idx),
        sampled = total_cells > length(sample_idx)
      ),
      if (split_ok) list(sample_id = I(samples[sample_idx])) else list()
    )
  }, error = function(e) { res$status <- 500; list(error = paste("Failed to compute QC distributions:", e$message))
  })
}

# ──────────────────────────────────────────────────────────────────
# PIPELINE STEP 0: Load Data
# ──────────────────────────────────────────────────────────────────

#* Load dataset into memory
#* @get /load-data
function(res, min_cells = 3, min_features = 200) {
  min_cells <- as.integer(min_cells)
  min_features <- as.integer(min_features)

  tryCatch({
    # This built-in tutorial dataset is part of the server deployment, not a
    # browser-supplied path. Resolve it from the configured analysis root so
    # Docker and a locally launched R process agree regardless of their cwd.
    data_path <- pbmc3k_demo_path()
    script <- paste0(
      "library(Seurat)\n",
      "# 1. Read 10X sparse matrix\n",
      "mat <- Read10X(data.dir = '<server built-in PBMC tutorial dataset>')\n",
      "# 2. Initialize Seurat object\n",
      "obj <- CreateSeuratObject(counts = mat, min.cells = ", min_cells, ", min.features = ", min_features, ")\n"
    )

    if (!dir.exists(data_path)) {
       stop("The built-in PBMC tutorial data is unavailable.")
    }
    
    mat <- Read10X(data.dir = data_path)
    # Build the full response before mutating the private session. The postroute
    # persistence hook runs for error responses too, so assigning `global_obj`
    # early would make a failed load look attached to the browser.
    loaded_obj <- CreateSeuratObject(counts = mat, min.cells = min_cells, min.features = min_features)

    # Calculate real density
    nnz <- length(mat@x)
    total_elements <- as.numeric(nrow(mat)) * as.numeric(ncol(mat))
    density_val <- (nnz / total_elements) * 100
    sparsity_val <- 100 - density_val

    result <- list(
      message = "Matrix successfully loaded into Seurat.",
      cells = ncol(loaded_obj),
      features = nrow(loaded_obj),
      genes = nrow(loaded_obj),
      sparsity = round(sparsity_val, 2),
      density = round(density_val, 2)
    )

    response <- make_provenance(
      result = result,
      script_text = script,
      operation = "load",
      parameters = list(file = "pbmc3k", engine = "Seurat")
    )

    # Commit the new object only after all response/provenance work above has
    # succeeded. Each request remains scoped to its server-derived private key.
    mark_live_session_changed()
    global_obj <<- loaded_obj
    mark_live_session_changed()
    raw_obj <<- loaded_obj
    response$live_state <- live_session_revision_state()
    response
  }, error = function(e) { res$status <- 500; list(error = paste("R Error:", e$message))
  })
}

#* Load a local 10X directory (barcodes / features / matrix)
#* @get /load-local-10x
function(res, path, min_cells = 3, min_features = 200) {
  min_cells <- as.integer(min_cells)
  min_features <- as.integer(min_features)
  tryCatch({
    path <- validate_path(path, "vault")
    if (!dir.exists(path)) stop(paste("Directory not found:", path))
    mat <- Read10X(data.dir = path)
    mark_live_session_changed()
    global_obj <<- CreateSeuratObject(counts = mat, min.cells = min_cells, min.features = min_features)
    mark_live_session_changed()
    raw_obj <<- global_obj
    mark_live_session_changed()
    global_obj[["percent.mt"]] <<- PercentageFeatureSet(global_obj, pattern = "^[Mm][Tt]-")
    nnz <- length(mat@x)
    total_el <- as.numeric(nrow(mat)) * as.numeric(ncol(mat))
    density_val <- (nnz / total_el) * 100
    make_provenance(
      result = list(
        message = "Local 10X matrix loaded.",
        cells = ncol(global_obj), features = nrow(global_obj), genes = nrow(global_obj),
        sparsity = round(100 - density_val, 2), density = round(density_val, 2),
        source = "local-10x"
      ),
      script_text = paste0(
        "mat <- Read10X(data.dir = '", path, "')\n",
        "obj <- CreateSeuratObject(counts = mat, min.cells = ", min_cells,
        ", min.features = ", min_features, ")"
      ),
      operation = "load",
      parameters = list(path = path, min_cells = min_cells, min_features = min_features)
    )
  }, error = function(e) { res$status <- 500; list(error = paste("10X load failed:", e$message)) })
}

#* Load and merge multiple 10X Cell Ranger directories into one Seurat object
#* @post /load-multi-10x
#* @parser json
function(res, req) {
  body        <- req$body
  paths       <- as.character(body$paths)
  sample_names <- as.character(body$sample_names)
  meta_col    <- if (!is.null(body$meta_col) && nchar(trimws(body$meta_col)) > 0) trimws(body$meta_col) else "orig.ident"
  min_cells   <- if (!is.null(body$min_cells))   as.integer(body$min_cells)   else 3L
  min_features <- if (!is.null(body$min_features)) as.integer(body$min_features) else 200L

  if (length(paths) == 0) return(list(error = "No paths provided."))
  if (length(sample_names) != length(paths)) {
    return(list(error = paste0("Length of sample_names (", length(sample_names),
                               ") must match length of paths (", length(paths), ").")))
  }

  tryCatch({
    paths <- vapply(paths, validate_path, character(1), safe_dir = "vault")
    # Validate all directories exist before starting
    missing_dirs <- paths[!dir.exists(paths)]
    if (length(missing_dirs) > 0) {
      stop(paste("Directories not found:", paste(missing_dirs, collapse = ", ")))
    }

    # ── Load each sample individually ──────────────────────────────
    obj_list <- vector("list", length(paths))
    per_sample_cells <- integer(length(paths))

    for (i in seq_along(paths)) {
      cat("[Multi-10X] Loading sample", i, "/", length(paths), ":", sample_names[i], "\n")
      mat_i <- Read10X(data.dir = paths[i])
      obj_i <- CreateSeuratObject(counts = mat_i, min.cells = min_cells, min.features = min_features,
                                  project = sample_names[i])
      # Assign the sample identity into the desired metadata column
      obj_i[[meta_col]] <- sample_names[i]
      
      # Assign extra metadata columns if provided
      if (!is.null(body$extra_meta)) {
        for (col_name in names(body$extra_meta)) {
          obj_i[[col_name]] <- as.character(body$extra_meta[[col_name]])[i]
        }
      }
      
      per_sample_cells[i] <- ncol(obj_i)
      obj_list[[i]] <- obj_i
    }

    # ── Merge all objects ──────────────────────────────────────────
    cat("[Multi-10X] Merging", length(obj_list), "objects...\n")
    if (length(obj_list) == 1) {
      merged <- obj_list[[1]]
    } else {
      merged <- merge(obj_list[[1]],
                      y = obj_list[-1],
                      add.cell.ids = sample_names,
                      merge.data = FALSE)
    }

    # ── Post-merge QC ─────────────────────────────────────────────
    merged[["percent.mt"]] <- PercentageFeatureSet(merged, pattern = "^[Mm][Tt]-")

    mark_live_session_changed()
    global_obj <<- merged
    mark_live_session_changed()
    raw_obj    <<- merged

    # Compute approximate density on the merged counts
    counts_mat <- tryCatch(GetAssayData(merged, layer = "counts"), error = function(e) NULL)
    density_val <- if (!is.null(counts_mat)) {
      nnz <- length(counts_mat@x)
      total <- as.numeric(nrow(counts_mat)) * as.numeric(ncol(counts_mat))
      (nnz / total) * 100
    } else NA_real_

    # ── Build a reproducible R script ─────────────────────────────
    load_lines <- paste0(
      "# Load sample: ", sample_names, "\n",
      "mat_", seq_along(paths), " <- Read10X(data.dir = '", paths, "')\n",
      "obj_", seq_along(paths), " <- CreateSeuratObject(counts = mat_", seq_along(paths),
      ", min.cells = ", min_cells, ", min.features = ", min_features,
      ", project = '", sample_names, "')\n",
      "obj_", seq_along(paths), "[['", meta_col, "']] <- '", sample_names, "'\n"
    )
    
    if (!is.null(body$extra_meta)) {
      for (col_name in names(body$extra_meta)) {
        meta_vals <- as.character(body$extra_meta[[col_name]])
        load_lines <- paste0(load_lines, "obj_", seq_along(paths), "[['", col_name, "']] <- '", meta_vals, "'\n")
      }
    }
    
    load_lines <- paste0(load_lines, collapse = "\n")
    merge_args <- paste0("obj_", seq_along(paths), collapse = ", ")
    merge_ids  <- paste0("c('", paste(sample_names, collapse = "', '"), "')")
    script_text <- paste0(
      load_lines, "\n",
      "# Merge all samples\n",
      "merged <- merge(obj_1, y = list(", paste0("obj_", seq_along(paths)[-1], collapse = ", "),
      "), add.cell.ids = ", merge_ids, ")\n",
      "merged[['percent.mt']] <- PercentageFeatureSet(merged, pattern = '^[Mm][Tt]-')\n"
    )

    per_sample_summary <- lapply(seq_along(paths), function(i) {
      list(name = sample_names[i], path = paths[i], cells = per_sample_cells[i])
    })

    make_provenance(
      result = list(
        message       = paste0("Merged ", length(paths), " 10X samples into one Seurat object."),
        cells         = ncol(global_obj),
        features      = nrow(global_obj),
        genes         = nrow(global_obj),
        density       = if (!is.na(density_val)) round(density_val, 2) else NULL,
        sparsity      = if (!is.na(density_val)) round(100 - density_val, 2) else NULL,
        source        = "multi-10x",
        meta_col      = meta_col,
        sample_names  = as.list(sample_names),
        per_sample    = per_sample_summary
      ),
      script_text   = script_text,
      operation     = "load",
      parameters    = list(paths = as.list(paths), sample_names = as.list(sample_names),
                           meta_col = meta_col, min_cells = min_cells, min_features = min_features)
    )
  }, error = function(e) { res$status <- 500; list(error = paste("Multi-10X load failed:", e$message)) })
}


rds_unreadable_message <- "This file could not be read as an R .rds file. Check that it was saved with saveRDS() and copied completely."
rds_not_seurat_message <- "This .rds file does not hold a Seurat object. Save the Seurat object itself with saveRDS() and try again."

#* Load a Seurat RDS object from a local file
#* @post /load-rds
#* @parser json
function(res, req) {
  tryCatch({
    if (!identical(Sys.getenv("ALLOW_TRUSTED_RDS_LOAD"), "true")) {
      res$status <- 403
      return(list(error = "RDS loading is disabled. Set ALLOW_TRUSTED_RDS_LOAD=true only for trusted local/dev inputs."))
    }
    path <- validate_path(req$body$path, "vault")
    if (!grepl("\\.rds$", path, ignore.case = TRUE)) {
      stop("Only RDS files in the vault can be loaded.")
    }
    # Note: RDS deserialization can execute arbitrary code in R.
    # Validate the class immediately to mitigate some risk.
    if (!file.exists(path)) stop(paste("File not found:", path))
    obj <- tryCatch(readRDS(path), error = function(e) stop(rds_unreadable_message, call. = FALSE))
    if (!inherits(obj, "Seurat")) stop(rds_not_seurat_message, call. = FALSE)
    mark_live_session_changed()
    global_obj <<- obj
    mark_live_session_changed()
    raw_obj <<- obj
    if (!"percent.mt" %in% colnames(global_obj@meta.data)) {
      mark_live_session_changed()
      global_obj[["percent.mt"]] <<- PercentageFeatureSet(global_obj, pattern = "^[Mm][Tt]-")
    }
    nnz <- tryCatch(length(GetAssayData(global_obj, layer = "counts")@x), error = function(e) NA)
    total <- as.numeric(nrow(global_obj)) * as.numeric(ncol(global_obj))
    density_val <- if (!is.na(nnz)) (nnz / total) * 100 else NA
    make_provenance(
      result = list(
        message = "Seurat RDS loaded.",
        cells = ncol(global_obj), features = nrow(global_obj), genes = nrow(global_obj),
        sparsity = if (!is.na(density_val)) round(100 - density_val, 2) else NULL,
        density = if (!is.na(density_val)) round(density_val, 2) else NULL,
        source = "rds",
        existing_reductions = names(global_obj@reductions)
      ),
      script_text = paste0("obj <- readRDS('", path, "')"),
      operation = "load",
      parameters = list(path = path)
    )
  }, error = function(e) {
    # Say plainly what is wrong with the file; other failures keep their detail.
    plain <- conditionMessage(e) %in% c(rds_unreadable_message, rds_not_seurat_message)
    res$status <- if (plain) 422 else 500
    list(error = if (plain) conditionMessage(e) else paste("RDS load failed:", conditionMessage(e)))
  })
}

#* Load an H5AD / H5Seurat file (requires SeuratDisk)
#* @get /load-h5ad
function(res, path) {
  tryCatch({
    path <- validate_path(path, "vault")
    if (!grepl("\\.(h5|h5ad|h5seurat)$", path, ignore.case = TRUE)) {
      stop("Only H5, H5AD, or H5Seurat files in the vault can be loaded.")
    }
    if (!file.exists(path)) stop(paste("File not found:", path))
    if (!requireNamespace("SeuratDisk", quietly = TRUE)) {
      stop("SeuratDisk is required for H5AD files. Install with: remotes::install_github('mojaveazure/seurat-disk')")
    }
    library(SeuratDisk)
    ext <- tolower(tools::file_ext(path))
    if (ext == "h5ad") {
      h5seurat_path <- sub("\\.h5ad$", ".h5seurat", path)
      Convert(path, dest = "h5seurat", overwrite = TRUE)
      mark_live_session_changed()
      global_obj <<- LoadH5Seurat(h5seurat_path)
    } else {
      mark_live_session_changed()
      global_obj <<- LoadH5Seurat(path)
    }
    if (!"percent.mt" %in% colnames(global_obj@meta.data)) {
      mark_live_session_changed()
      global_obj[["percent.mt"]] <<- PercentageFeatureSet(global_obj, pattern = "^[Mm][Tt]-")
    }
    make_provenance(
      result = list(
        message = "H5AD/H5Seurat loaded.",
        cells = ncol(global_obj), features = nrow(global_obj), genes = nrow(global_obj),
        source = "h5ad",
        existing_reductions = names(global_obj@reductions)
      ),
      script_text = paste0("obj <- LoadH5Seurat('", path, "')"),
      operation = "load",
      parameters = list(path = path)
    )
  }, error = function(e) { res$status <- 500; list(error = paste("H5AD load failed:", e$message)) })
}

#* Inspect the current Seurat object — metadata, reductions, assays
#* @get /object-info
function(res) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Object inspection"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  tryCatch({
    meta <- global_obj@meta.data
    all_meta_names <- colnames(meta)
    returned_meta_names <- head(all_meta_names, MAX_PUBLIC_METADATA_COLUMNS)
    meta_cols <- lapply(returned_meta_names, function(col) {
      vals <- meta[[col]]
      if (is.numeric(vals)) {
        finite_vals <- vals[is.finite(vals)]
        list(name = bounded_public_labels(col), type = "numeric", n_unique = length(unique(vals)),
             min = if (length(finite_vals)) round(min(finite_vals), 4) else NULL,
             max = if (length(finite_vals)) round(max(finite_vals), 4) else NULL,
             mean = if (length(finite_vals)) round(mean(finite_vals), 4) else NULL,
             preview = NULL)
      } else {
        u_vals <- unique(vals)
        n_uq <- length(u_vals)
        top <- if (n_uq < 50) {
          bounded_public_labels(head(names(sort(table(as.character(vals)), decreasing = TRUE)), 5))
        } else NULL
        list(name = bounded_public_labels(col), type = if (is.factor(vals)) "factor" else "character",
             n_unique = n_uq,
             min = NULL, max = NULL, mean = NULL, preview = top)
      }
    })
    list(
      n_cells = ncol(global_obj),
      n_features = nrow(global_obj),
      active_assay = DefaultAssay(global_obj),
      assays = as.list(head(bounded_public_labels(Assays(global_obj)), 64L)),
      reductions = as.list(head(bounded_public_labels(names(global_obj@reductions)), 64L)),
      n_meta_columns = length(all_meta_names),
      returned_meta_columns = length(returned_meta_names),
      meta_columns_truncated = length(all_meta_names) > length(returned_meta_names),
      meta_cols = meta_cols
    )
  }, error = function(e) { res$status <- 500; list(error = paste("object-info failed:", e$message)) })
}

#* Read-only inspection summary of the current live object (metadata only)
#*
#* Narrow, read-only companion to the worker-to-R object inspection bridge
#* (backend/rWorkerBridge.js, operation r.object.inspect). It returns ONLY a small,
#* sanitized structural summary of the object currently loaded for the caller's
#* server-derived X-Object-ID session: existence, class, dimensions, assay/reduction/
#* metadata-field NAMES (no values), field count, and runtime versions. It deliberately
#* returns NO expression matrices, cell-level rows, gene lists, embeddings, raw sample
#* values, or file paths. It mutates NOTHING: it never assigns to global_obj/raw_obj,
#* never writes/saves, takes no path/code input, and evaluates no client expression.
#* A missing/unloaded object is reported safely as { exists = FALSE } (not an error).
#* @get /object/inspect
function(req, res) {
  if (is.null(global_obj)) {
    return(list(exists = FALSE))
  }
  tryCatch({
    meta_names <- tryCatch(colnames(global_obj@meta.data), error = function(e) character(0))
    if (is.null(meta_names)) meta_names <- character(0)
    seurat_ver <- tryCatch(as.character(utils::packageVersion("Seurat")), error = function(e) NULL)
    list(
      exists = TRUE,
      class = class(global_obj)[1],
      n_cells = ncol(global_obj),
      n_features = nrow(global_obj),
      assays = tryCatch(Assays(global_obj), error = function(e) list()),
      reductions = tryCatch(names(global_obj@reductions), error = function(e) list()),
      n_meta_fields = length(meta_names),
      # NAMES only — never the per-cell values behind these columns.
      meta_fields = as.list(meta_names),
      seurat_version = seurat_ver,
      r_version = as.character(getRversion())
    )
  }, error = function(e) {
    # Never leak the raw R error/stack; the Node bridge also re-maps non-200s to a
    # generic, sanitized message.
    res$status <- 500
    list(error = "object inspection failed")
  })
}

# Internal worker-bridge checkpoint snapshot.
# Snapshot the current owner/object-keyed live state to a worker-selected durable
# project checkpoint. Express blocks this endpoint from the public R proxy; the
# worker supplies the canonical object key, exact storage key, and signed receipt
# binding. No code, package, function, or path is accepted from the browser.
#* @post /object/checkpoint-save
#* @parser json
function(req, res) {
  on.exit(try(gc(full = TRUE), silent = TRUE), add = TRUE)
  if (is.null(global_obj)) {
    res$status <- 400
    return(list(error = "No input object loaded."))
  }
  body <- req$body
  storage_key <- if (is.list(body)) body$storage_key else NULL
  if (!is_scalar_string(storage_key)) {
    res$status <- 400
    return(list(error = "Missing checkpoint storage key."))
  }

  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body, "checkpoint.save.v1", "r.checkpoint.save.v1", storage_key
    )
    safe_path <- resolve_internal_storage_key(storage_key, for_write = TRUE)
    raw_for_bundle <- if (exists("raw_obj") && !is.null(raw_obj)) raw_obj else global_obj
    atomic_save_rds(list(global = global_obj, raw = raw_for_bundle), safe_path)
    size_bytes <- as.numeric(file.info(safe_path)$size)
    checksum <- tryCatch({
      if (requireNamespace("digest", quietly = TRUE)) {
        digest::digest(file = safe_path, algo = "sha256")
      } else if (requireNamespace("openssl", quietly = TRUE)) {
        as.character(openssl::sha256(file(safe_path)))
      } else {
        NA_character_
      }
    }, error = function(e) NA_character_)
    saved <- isTRUE(file.exists(safe_path)) && !is.na(checksum)
    if (!saved) stop("Checkpoint integrity could not be computed.")

    reductions <- tryCatch(names(global_obj@reductions), error = function(e) character(0))
    assays <- tryCatch(Assays(global_obj), error = function(e) character(0))
    cluster_counts <- tryCatch({
      if ("seurat_clusters" %in% colnames(global_obj@meta.data)) {
        table(global_obj$seurat_clusters)
      } else integer(0)
    }, error = function(e) integer(0))
    # The resolution of the latest FindClusters run names the saved version.
    resolution <- tryCatch({
      runs <- grep("^FindClusters", names(global_obj@commands), value = TRUE)
      value <- if (length(runs)) global_obj@commands[[runs[length(runs)]]]@params$resolution else NULL
      if (is.numeric(value) && length(value) == 1L && is.finite(value)) value else NULL
    }, error = function(e) NULL)
    # How far the analysis has gone, so the saved version is named for it.
    stage <- tryCatch({
      if ("umap" %in% reductions && length(cluster_counts) > 0) "umap"
      else if ("pca" %in% reductions && length(cluster_counts) > 0) "cluster"
      else if ("pca" %in% reductions) "pca"
      else if (length(VariableFeatures(global_obj)) > 0) "normalize"
      else if (isTRUE(global_obj@misc$cairn_pipeline$qc)) "qc"
      else "raw"
    }, error = function(e) NULL)
    # What this version changed, for its entry in the version list.
    changes <- tryCatch(version_changes(live_saved_parts, version_parts(global_obj)), error = function(e) NULL)
    response_out <- list(
      ok = TRUE,
      summary = c(if (is.null(changes)) list() else list(changes = changes), list(
        n_cells = ncol(global_obj),
        n_features = nrow(global_obj),
        n_clusters = length(cluster_counts),
        resolution = resolution,
        stage = stage,
        cluster_sizes = as.list(head(as.integer(cluster_counts), 256L)),
        assays = as.list(head(as.character(assays), 64L)),
        reductions = as.list(head(as.character(reductions), 64L))
      )),
      checkpoint = list(
        saved = TRUE,
        checksum_sha256 = checksum,
        size_bytes = size_bytes
      ),
      versions = list(
        seurat_version = tryCatch(as.character(utils::packageVersion("Seurat")), error = function(e) NULL),
        r_version = as.character(getRversion())
      )
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    tryCatch(remember_saved_working_copy(storage_key, validate_internal_state_key(req$HTTP_X_OBJECT_ID)),
             error = function(e) NULL)
    response_out
  }, error = function(e) {
    res$status <- 500
    message(sprintf("[object/checkpoint-save] save error: %s", conditionMessage(e)))
    list(error = "checkpoint save failed")
  })
}

# Internal worker-bridge pipeline: PBMC/Seurat preprocessing on a copy.
# Internal-only: reached ONLY via the in-process Node worker bridge (the allowlisted
# `r.pbmc.pipeline.v1` operation calls this R backend directly). The public Express
# proxy BLOCKS this path (server.js isInternalOnlyRProxyPath → 404 before any R
# contact), so a direct `/api/r/object/pbmc-pipeline` user call can never run it — that
# enforcement lives in Node, not in this comment. The auth filter still requires the
# server API token, so nothing outside the server can call R at all.
# The input object is loaded by session_loader from the request's X-Object-ID (the
# parent's server-derived state key). We run the existing preprocessing path on a
# LOCAL COPY (`obj`) and NEVER reassign global_obj, so the postroute hook re-saves the
# PARENT unchanged — the parent stays a stable checkpoint. A durable checkpoint RDS is
# written ONLY to the SERVER-provided internal key, confined to the vault by
# validate_path(). No arbitrary code/path/function: params are typed Seurat arguments
# and the storage key is server-allocated. The response is a sanitized, bounded summary
# (no matrices/cells/genes/embeddings); the Node bridge sanitizes it again.
#* @post /object/pbmc-pipeline
#* @parser json
function(req, res) {
  # Release the heavy working set back to the OS on exit (see /object/seurat-pipeline).
  on.exit(try(gc(full = TRUE), silent = TRUE), add = TRUE)
  if (is.null(global_obj)) {
    res$status <- 400
    return(list(error = "No input object loaded."))
  }
  body <- req$body
  if (is.null(body) || is.null(body$params)) {
    res$status <- 400
    return(list(error = "Missing pipeline parameters."))
  }
  p <- body$params

  # Strict validation (Node validated first; R never trusts blindly). An invalid
  # value is refused, never replaced by a default or clamped to a bound.
  effective <- tryCatch(
    validate_seurat_pipeline_parameters(p, parameter_names = c(
      "normalizationMethod", "scaleFactor", "variableFeatures", "pcaDims", "clusterDims",
      "clusterResolution", "umapDims", "umapComponents", "umapNeighbors", "umapMinDist", "seed"
    )),
    error = function(e) e
  )
  if (inherits(effective, "error")) {
    res$status <- 400
    return(list(error = conditionMessage(effective)))
  }
  norm_method     <- effective$normalizationMethod
  scale_factor    <- effective$scaleFactor
  nfeatures       <- effective$variableFeatures
  pca_dims        <- effective$pcaDims
  cluster_dims    <- effective$clusterDims
  cluster_res     <- effective$clusterResolution
  umap_dims       <- effective$umapDims
  umap_components <- effective$umapComponents
  umap_neighbors  <- effective$umapNeighbors
  umap_min_dist   <- effective$umapMinDist
  used_seed       <- effective$seed

  storage_key <- body$storage_key
  if (is.null(storage_key) || !is.character(storage_key) || nchar(storage_key) == 0) {
    res$status <- 400
    return(list(error = "Missing checkpoint storage key."))
  }

  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body, "pbmc.pipeline.v1", "r.pbmc.pipeline.v1", storage_key
    )
    # COPY-on-modify: mutating `obj` never touches global_obj (the parent).
    obj <- global_obj
    set.seed(used_seed)

    if (norm_method == "SCTransform") {
      obj <- SCTransform(obj, verbose = FALSE)
    } else {
      obj <- NormalizeData(obj, normalization.method = norm_method, scale.factor = scale_factor, verbose = FALSE)
      obj <- FindVariableFeatures(obj, selection.method = "vst", nfeatures = nfeatures, verbose = FALSE)
      # PCA uses the variable genes only; scaling every gene takes many times the
      # memory. A heatmap scales any other gene it needs.
      obj <- ScaleData(obj, features = VariableFeatures(obj), verbose = FALSE)
    }

    npcs <- min(pca_dims, ncol(obj) - 1, nrow(obj) - 1, 100, na.rm = TRUE)
    if (is.na(npcs) || npcs < 2) stop("Insufficient cells/features for PCA.")
    obj <- RunPCA(obj, features = VariableFeatures(object = obj), npcs = npcs, seed.use = used_seed, verbose = FALSE)

    avail_dims <- ncol(Embeddings(obj, "pca"))
    cdims <- min(cluster_dims, avail_dims)
    obj <- FindNeighbors(obj, reduction = "pca", dims = 1:cdims, verbose = FALSE)
    obj <- FindClusters(obj, resolution = cluster_res, random.seed = used_seed, verbose = FALSE)

    udims <- min(umap_dims, avail_dims)
    un <- min(umap_neighbors, ncol(obj) - 1, na.rm = TRUE)
    if (is.na(un) || un < 2) stop("Insufficient cells for UMAP.")
    obj <- RunUMAP(obj, reduction = "pca", dims = 1:udims, n.components = umap_components,
                   n.neighbors = un, min.dist = umap_min_dist, seed.use = used_seed, verbose = FALSE)

    # Durable checkpoint: server-provided key confined to internal storage.
    safe_path <- resolve_internal_storage_key(storage_key, for_write = TRUE)
    raw_for_bundle <- if (exists("raw_obj") && !is.null(raw_obj)) raw_obj else obj
    atomic_save_rds(list(global = obj, raw = raw_for_bundle), safe_path)
    size_bytes <- as.numeric(file.info(safe_path)$size)
    checksum <- tryCatch({
      if (requireNamespace("digest", quietly = TRUE)) {
        digest::digest(file = safe_path, algo = "sha256")
      } else if (requireNamespace("openssl", quietly = TRUE)) {
        as.character(openssl::sha256(file(safe_path)))
      } else {
        NA_character_
      }
    }, error = function(e) NA_character_)
    saved <- isTRUE(file.exists(safe_path)) && !is.na(checksum)

    cluster_counts <- table(obj$seurat_clusters)

    # No mutation of global_obj. Publish the signed receipt only after the
    # checkpoint and bounded response are complete.
    response_out <- list(
      ok = TRUE,
      summary = list(
        n_cells = ncol(obj),
        n_features = nrow(obj),
        n_variable_features = length(VariableFeatures(obj)),
        n_pcs = npcs,
        n_clusters = length(cluster_counts),
        cluster_sizes = as.list(as.integer(cluster_counts)),
        reductions = as.list(names(obj@reductions)),
        normalization_method = norm_method,
        resolution = cluster_res,
        used_seed = used_seed
      ),
      effective_parameters = effective,
      checkpoint = list(
        saved = saved,
        checksum_sha256 = if (is.na(checksum)) NULL else checksum,
        size_bytes = size_bytes
      ),
      versions = list(
        seurat_version = as.character(utils::packageVersion("Seurat")),
        r_version = as.character(getRversion())
      )
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    response_out
  }, error = function(e) {
    res$status <- 500
    # Log the real cause to stderr (captured by the Node parent as an [R:err] line) so
    # operators can diagnose failures. The RESPONSE body stays generic: the Node bridge
    # re-maps non-200s to a sanitized message and never forwards this text to clients.
    message(sprintf("[object/pbmc-pipeline] pipeline error: %s", conditionMessage(e)))
    list(error = "pbmc pipeline failed")
  })
}

# Internal worker-bridge pipeline: uploaded dataset -> Seurat checkpoint.
# Reached only via the Node worker bridge (`r.seurat.pipeline.v1`). Express blocks
# `/api/r/object/seurat-pipeline` from the public proxy before R contact.
#* @post /object/seurat-pipeline
#* @parser json
function(req, res) {
  # Force a GC on exit so the ~300MB working set (scaled matrix, saved bundle) is
  # released back to the OS rather than accumulating in the long-running plumber
  # process, which otherwise starves a subsequent heavy request (e.g. checkpoint load).
  on.exit(try(gc(full = TRUE), silent = TRUE), add = TRUE)
  body <- req$body
  if (is.null(body) || is.null(body$params)) {
    res$status <- 400
    return(list(error = "Missing pipeline parameters."))
  }
  p <- body$params

  # Deterministic lease-renewal coverage for the real-R CI smoke. This delay is
  # carried through the narrow child environment only when diagnostics are
  # explicitly enabled outside production; ordinary requests cannot set it.
  diagnostics_enabled <- identical(Sys.getenv("ENABLE_R_TEST_DIAGNOSTICS"), "true") &&
    !identical(Sys.getenv("NODE_ENV"), "production")
  if (diagnostics_enabled) {
    test_delay_ms <- suppressWarnings(as.integer(Sys.getenv("R_TEST_SEURAT_DELAY_MS", unset = "0")))
    if (length(test_delay_ms) == 1 && !is.na(test_delay_ms)
        && test_delay_ms > 0 && test_delay_ms <= 600000) {
      Sys.sleep(test_delay_ms / 1000)
    }
  }

  # Refuse invalid parameters before any work; the core validates again.
  parameter_error <- tryCatch({
    validate_seurat_pipeline_parameters(p)
    NULL
  }, error = function(e) conditionMessage(e))
  if (!is.null(parameter_error)) {
    res$status <- 400
    return(list(error = parameter_error))
  }

  dataset_storage_key <- body$dataset_storage_key
  dataset_type <- body$dataset_file_type
  dataset_inputs <- body$dataset_inputs
  multi_sample <- !is.null(dataset_inputs)
  storage_key <- body$storage_key
  if (is.null(storage_key) || !is.character(storage_key) || length(storage_key) != 1 || nchar(storage_key) == 0) {
    res$status <- 400
    return(list(error = "Missing storage key."))
  }
  if (multi_sample) {
    # jsonlite may simplify an array of equally-shaped objects into a data.frame.
    # Normalize it back to a list of row objects before applying the strict input
    # contract so both ordinary dispatch and receipt recovery use the same shape.
    if (is.data.frame(dataset_inputs)) {
      input_frame <- dataset_inputs
      dataset_inputs <- lapply(seq_len(nrow(input_frame)), function(row_index) {
        lapply(input_frame, function(column) {
          value <- if (is.list(column)) column[[row_index]] else column[row_index]
          if (length(value) == 0 || is.null(value) || all(is.na(value))) NULL else value[[1]]
        })
      })
    }
    if (!is.list(dataset_inputs) || length(dataset_inputs) < 2 || length(dataset_inputs) > 48) {
      res$status <- 400
      return(list(error = "Invalid multi-sample inputs."))
    }
    valid_input <- vapply(dataset_inputs, function(input) {
      is.list(input) && is_scalar_string(input$storage_key) &&
        identical(as.character(input$file_type)[1], "tenx_h5") &&
        is_scalar_string(input$sample_name) && is_scalar_string(input$condition_name)
    }, logical(1))
    scalar_text_or_empty <- function(value) {
      if (!is_scalar_string(value)) return("")
      trimws(as.character(value)[1])
    }
    sample_names <- vapply(dataset_inputs, function(input) scalar_text_or_empty(input$sample_name), character(1))
    condition_names <- vapply(dataset_inputs, function(input) scalar_text_or_empty(input$condition_name), character(1))
    safe_label <- function(value) {
      nchar(value) >= 1 && nchar(value) <= 80 && grepl("^[A-Za-z0-9][A-Za-z0-9 ._-]*$", value)
    }
    # Several donors may share one condition. Contrasts are validated by the
    # comparison workflows, and integrating by condition checks its own levels.
    if (!all(valid_input) || anyDuplicated(tolower(sample_names)) ||
        !all(vapply(sample_names, safe_label, logical(1))) ||
        !all(vapply(condition_names, safe_label, logical(1)))) {
      res$status <- 400
      return(list(error = "Invalid multi-sample inputs."))
    }
  } else {
    if (is.null(dataset_storage_key) || !is.character(dataset_storage_key) ||
        length(dataset_storage_key) != 1 || nchar(dataset_storage_key) == 0) {
      res$status <- 400
      return(list(error = "Missing storage key."))
    }
    if (is.null(dataset_type) || !identical(as.character(dataset_type)[1], "tenx_h5")) {
      res$status <- 400
      return(list(error = "Unsupported dataset type."))
    }
  }


  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body,
      if (multi_sample) "seurat.multisample.v1" else "seurat.pipeline.v1",
      if (multi_sample) "r.seurat.multisample.v1" else "r.seurat.pipeline.v1",
      storage_key
    )
    # Read10X_h5 needs hdf5r (a Seurat *Suggests*, not a hard dependency). Fail with a
    # clear, actionable message if it is missing rather than a cryptic downstream error.
    if (!requireNamespace("hdf5r", quietly = TRUE)) {
      stop("R package 'hdf5r' is not installed; cannot read 10x HDF5 (tenx_h5). Install 'hdf5r' on the R backend.")
    }
    read_gene_expression <- function(input_key) {
      dataset_path <- resolve_internal_storage_key(input_key)
      if (!file.exists(dataset_path)) stop("Dataset file not found.")
      mat <- Read10X_h5(filename = dataset_path)
      if (is.list(mat)) {
        if ("Gene Expression" %in% names(mat)) mat <- mat[["Gene Expression"]] else mat <- mat[[1]]
      }
      mat
    }

    response_out <- run_seurat_pipeline_core(
      p, read_gene_expression,
      output_path = resolve_internal_storage_key(storage_key, for_write = TRUE),
      single_input = dataset_storage_key, dataset_inputs = if (multi_sample) dataset_inputs else NULL,
      sample_names = if (multi_sample) sample_names else NULL,
      condition_names = if (multi_sample) condition_names else NULL,
      save_rds = atomic_save_rds
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    response_out
  }, error = function(e) {
    res$status <- 500
    code <- classify_seurat_pipeline_error(e)
    # Log the real cause to stderr (captured by the Node parent as an [R:err] line) so
    # operators can diagnose failures. The RESPONSE body stays generic: the Node bridge
    # re-maps non-200s to a sanitized message and never forwards this text to clients.
    message(sprintf("[object/seurat-pipeline] pipeline error: %s", conditionMessage(e)))
    list(error = "seurat pipeline failed", code = code)
  })
}

# Extract only the classic Visium inputs used by Load10X_Spatial. Archive names
# are validated before extraction, uncompressed bytes are bounded, duplicate
# entries are rejected, and each extracted entry is checked for links before the
# next entry can use it as a parent.
# For Visium HD, bin_dir names the chosen binned_outputs/square_<NNN>um folder
# and positions_path the server's CSV conversion of its Parquet positions.
extract_classic_visium_bundle <- function(zip_path, bin_dir = NULL, positions_path = NULL) {
  listing <- utils::unzip(zip_path, list = TRUE)
  if (!is.data.frame(listing) || !all(c("Name", "Length") %in% names(listing)) ||
      nrow(listing) < 4 || nrow(listing) > 500) stop("Visium archive inventory is invalid.")
  names_in_zip <- as.character(listing$Name)
  sizes <- suppressWarnings(as.numeric(listing$Length))
  invalid_name <- is.na(names_in_zip) | nchar(names_in_zip, type = "bytes") < 1 |
    nchar(names_in_zip, type = "bytes") > 240 |
    grepl("\\\\", names_in_zip) | grepl("^/|^[A-Za-z]:", names_in_zip) |
    vapply(strsplit(sub("/$", "", names_in_zip), "/", fixed = TRUE), function(parts) {
      any(parts %in% c("", ".", ".."))
    }, logical(1))
  if (any(invalid_name) || any(is.na(sizes)) || any(sizes < 0) || anyDuplicated(names_in_zip)) {
    stop("Visium archive inventory is invalid.")
  }
  hd <- !is.null(bin_dir)
  matrix_entries <- if (hd) {
    names_in_zip[names_in_zip == paste0(bin_dir, "/filtered_feature_bc_matrix.h5")]
  } else {
    names_in_zip[basename(names_in_zip) == "filtered_feature_bc_matrix.h5"]
  }
  if (length(matrix_entries) != 1L) stop("Visium archive must contain one filtered feature matrix.")
  matrix_entry <- matrix_entries[[1]]
  data_prefix <- dirname(matrix_entry)
  if (identical(data_prefix, ".")) data_prefix <- ""
  spatial_prefix <- if (nzchar(data_prefix)) paste0(data_prefix, "/spatial/") else "spatial/"
  allowed_spatial <- if (hd) {
    c("scalefactors_json.json", "tissue_lowres_image.png", "tissue_hires_image.png")
  } else {
    c("tissue_positions.csv", "tissue_positions_list.csv", "scalefactors_json.json",
      "tissue_lowres_image.png", "tissue_hires_image.png")
  }
  spatial_entries <- names_in_zip[startsWith(names_in_zip, spatial_prefix) &
    basename(names_in_zip) %in% allowed_spatial]
  selected <- unique(c(matrix_entry, spatial_entries))
  selected_sizes <- sizes[match(selected, names_in_zip)]
  selected_basenames <- basename(selected)
  if ((!hd && !any(selected_basenames %in% c("tissue_positions.csv", "tissue_positions_list.csv"))) ||
      !"scalefactors_json.json" %in% selected_basenames ||
      !"tissue_lowres_image.png" %in% selected_basenames ||
      sum(selected_sizes) > 1024^3) {
    stop("Visium archive is missing required spatial files or exceeds limits.")
  }
  extraction_root <- tempfile("cairn-visium-")
  dir.create(extraction_root, mode = "0700")
  cleanup_failed_extraction <- TRUE
  on.exit({
    if (cleanup_failed_extraction) unlink(extraction_root, recursive = TRUE, force = TRUE)
  }, add = TRUE)
  for (entry in selected) {
    entry_parts <- strsplit(entry, "/", fixed = TRUE)[[1]]
    destination <- do.call(file.path, as.list(c(extraction_root, entry_parts)))
    parent <- dirname(destination)
    dir.create(parent, recursive = TRUE, showWarnings = FALSE, mode = "0700")
    cursor <- extraction_root
    parent_parts <- if (length(entry_parts) > 1L) head(entry_parts, -1L) else character()
    for (part in parent_parts) {
      cursor <- file.path(cursor, part)
      if (nzchar(Sys.readlink(cursor))) stop("Visium archive contains an unsafe link.")
    }
    utils::unzip(zip_path, files = entry, exdir = extraction_root, overwrite = FALSE)
    if (!file.exists(destination) || dir.exists(destination) || nzchar(Sys.readlink(destination))) {
      stop("Visium archive contains an unsafe entry.")
    }
  }
  data_dir <- if (nzchar(data_prefix)) file.path(extraction_root, data_prefix) else extraction_root
  if (hd) {
    if (is.null(positions_path) || !file.exists(positions_path)) stop("Visium HD positions are missing.")
    if (!file.copy(positions_path, file.path(data_dir, "spatial", "tissue_positions.csv"))) {
      stop("Visium HD positions could not be staged.")
    }
  }
  cleanup_failed_extraction <- FALSE
  list(root = extraction_root, data_dir = data_dir)
}

# Classic 10x Visium Space Ranger bundle -> Seurat spatial checkpoint.
#* @post /object/spatial-seurat-pipeline
#* @parser json
function(req, res) {
  on.exit(try(gc(full = TRUE), silent = TRUE), add = TRUE)
  body <- req$body
  if (is.null(body) || is.null(body$params) ||
      !identical(as.character(body$dataset_file_type)[1], "visium_zip")) {
    res$status <- 400
    return(list(error = "Missing spatial pipeline parameters."))
  }
  p <- body$params
  dataset_storage_key <- body$dataset_storage_key
  storage_key <- body$storage_key
  if (!is_scalar_string(dataset_storage_key) || !is_scalar_string(storage_key)) {
    res$status <- 400
    return(list(error = "Missing storage key."))
  }
  # Strict validation: an invalid value is refused, never defaulted or clamped.
  effective <- tryCatch(validate_seurat_pipeline_parameters(p), error = function(e) e)
  if (inherits(effective, "error")) {
    res$status <- 400
    return(list(error = conditionMessage(effective)))
  }
  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body, "spatial.seurat.v1", "r.spatial.seurat.v1", storage_key
    )
    # One section, or several (body$slices): each bundle is loaded under its
    # own image name and labelled with its section name in obj$sample.
    # The JSON parser turns an array of objects into a data frame; read it
    # back as one list per section so nested visium_hd rows stay intact.
    slices <- body$slices
    if (is.data.frame(slices)) {
      slices <- lapply(seq_len(nrow(slices)), function(i) {
        row <- lapply(slices, function(column) {
          if (is.data.frame(column)) as.list(column[i, , drop = FALSE]) else column[[i]]
        })
        if (is.list(row$visium_hd) && all(vapply(row$visium_hd, function(v) length(v) == 1L && is.na(v), logical(1)))) {
          row$visium_hd <- NULL
        }
        row
      })
    }
    sections <- if (is.list(slices) && length(slices) >= 2L) slices else
      list(list(dataset_storage_key = dataset_storage_key, sample_name = NULL, visium_hd = body$visium_hd))
    if (length(sections) > 8L) stop("At most 8 Visium sections can be analysed together.")
    load_section <- function(section, index) {
      if (!is_scalar_string(section$dataset_storage_key)) stop("Missing storage key.")
      zip_path <- resolve_internal_storage_key(section$dataset_storage_key)
      if (!file.exists(zip_path)) stop("Spatial dataset file not found.")
      hd <- section$visium_hd
      extracted <- if (is.list(hd)) {
        bin_dir <- as.character(hd$bin_dir)[1]
        if (!is_scalar_string(bin_dir) || !grepl("^[A-Za-z0-9_./-]{1,200}$", bin_dir) ||
            any(strsplit(bin_dir, "/", fixed = TRUE)[[1]] %in% c("", ".", "..")) ||
            !is_scalar_string(hd$positions_storage_key)) {
          stop("Visium HD inputs are invalid.")
        }
        extract_classic_visium_bundle(zip_path, bin_dir,
          resolve_internal_storage_key(hd$positions_storage_key))
      } else {
        extract_classic_visium_bundle(zip_path)
      }
      on.exit(unlink(extracted$root, recursive = TRUE, force = TRUE), add = TRUE)
      name <- if (is.null(section$sample_name)) NULL else as.character(section$sample_name)[1]
      if (!is.null(name) && (is.na(name) || !grepl("^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$", name))) {
        stop("Visium section names are invalid.")
      }
      image <- if (is.null(name)) "slice1" else paste0("s", index, "_", gsub("[^A-Za-z0-9]", "_", name))
      section_obj <- Load10X_Spatial(
        data.dir = extracted$data_dir,
        filename = "filtered_feature_bc_matrix.h5",
        assay = "Spatial",
        slice = image,
        filter.matrix = TRUE
      )
      if (!inherits(section_obj, "Seurat") || ncol(section_obj) < 3 || length(Images(section_obj)) < 1) {
        stop("Visium bundle did not produce a spatial Seurat object.")
      }
      if (!is.null(name)) section_obj$sample <- name
      section_obj
    }
    loaded <- lapply(seq_along(sections), function(index) load_section(sections[[index]], index))
    obj <- if (length(loaded) == 1L) loaded[[1]] else {
      # Barcodes repeat across sections, so each gets its section's prefix.
      merged <- merge(loaded[[1]], y = loaded[-1],
                      add.cell.ids = paste0("s", seq_along(loaded)))
      JoinLayers(merged, assay = "Spatial")
    }
    rm(loaded)
    min_cells <- effective$minCells
    min_features <- effective$minFeatures
    spatial_counts <- LayerData(obj, assay = "Spatial", layer = "counts")
    keep_features <- Matrix::rowSums(spatial_counts > 0) >= min_cells
    keep_spots <- obj$nFeature_Spatial >= min_features
    if (sum(keep_features) < 2 || sum(keep_spots) < 3) {
      stop("Initial feature filtering would leave insufficient spatial data.")
    }
    obj <- subset(obj, features = rownames(obj)[keep_features], cells = colnames(obj)[keep_spots])
    raw_obj <- obj
    warnings <- c()
    pre_filter_cells <- ncol(obj)
    # Count mitochondrial features: with none, percent.mt is 0 everywhere and a
    # filter on it would silently pass every spot.
    mt_feature_count <- sum(grepl("^[Mm][Tt]-", rownames(obj)))
    mt_ok <- mt_feature_count > 0L
    if (mt_ok) {
      tryCatch({
        obj[["percent.mt"]] <- PercentageFeatureSet(obj, pattern = "^[Mm][Tt]-")
      }, error = function(e) {
        mt_ok <<- FALSE; warnings <<- c(warnings, "percent.mt could not be computed")
        obj[["percent.mt"]] <<- 0
      })
    } else {
      warnings <- c(warnings, "No mitochondrial genes (MT- or mt- prefix) were found; percent.mt is unavailable and is not a QC criterion.")
      obj[["percent.mt"]] <- 0
    }
    apply_qc <- effective$applyQcFilter
    if (apply_qc && !mt_ok && effective$maxPercentMt < 100) {
      stop("maxPercentMt filtering needs mitochondrial genes, but none matched the MT- prefix.")
    }
    if (apply_qc) {
      min_features_filter <- effective$minFeaturesFilter
      max_features_filter <- effective$maxFeaturesFilter
      max_percent_mt <- effective$maxPercentMt
      keep <- obj$nFeature_Spatial >= min_features_filter &
        obj$nFeature_Spatial <= max_features_filter & obj$percent.mt <= max_percent_mt
      if (sum(keep) < 3) stop("QC filtering would leave fewer than 3 spots.")
      obj <- subset(obj, cells = colnames(obj)[keep])
    }
    post_filter_cells <- ncol(obj)
    norm_method <- effective$normalizationMethod
    nfeatures <- effective$variableFeatures
    used_seed <- effective$seed
    set.seed(used_seed)
    if (identical(norm_method, "SCTransform")) {
      obj <- SCTransform(obj, assay = "Spatial", verbose = FALSE)
    } else {
      obj <- NormalizeData(obj, assay = "Spatial", normalization.method = "LogNormalize",
                           scale.factor = effective$scaleFactor, verbose = FALSE)
      obj <- FindVariableFeatures(obj, assay = "Spatial", selection.method = "vst",
                                  nfeatures = nfeatures, verbose = FALSE)
      obj <- ScaleData(obj, assay = "Spatial", features = VariableFeatures(obj), verbose = FALSE)
    }
    npcs <- min(effective$pcaDims, ncol(obj) - 1, nrow(obj) - 1, 100, na.rm = TRUE)
    if (is.na(npcs) || npcs < 2) stop("Insufficient spots/features for PCA.")
    obj <- RunPCA(obj, npcs = npcs, seed.use = used_seed, verbose = FALSE)
    avail_dims <- ncol(Embeddings(obj, "pca"))
    # Several sections can be corrected for section-to-section batch effects
    # with Harmony on the PCs; clustering and UMAP then use that reduction.
    integration <- if (is.null(effective$integrationMethod)) "none" else effective$integrationMethod
    graph_reduction <- "pca"
    if (!identical(integration, "none")) {
      if (!identical(integration, "harmony")) stop("Spatial sections can be integrated with Harmony only.", call. = FALSE)
      if (length(sections) < 2L) stop("Sample integration needs a multi-sample analysis.", call. = FALSE)
      if (!requireNamespace("harmony", quietly = TRUE)) {
        stop("Harmony integration needs the harmony R package, which is not installed in this R runtime.", call. = FALSE)
      }
      graph_reduction <- "integrated.harmony"
      set.seed(used_seed)
      obj <- harmony::RunHarmony(obj, group.by.vars = "sample", reduction.use = "pca",
                                 dims.use = seq_len(avail_dims), reduction.save = graph_reduction, verbose = FALSE)
      avail_dims <- ncol(Embeddings(obj, graph_reduction))
    }
    cdims <- min(effective$clusterDims, avail_dims)
    cluster_res <- effective$clusterResolution
    obj <- FindNeighbors(obj, reduction = graph_reduction, dims = seq_len(cdims), verbose = FALSE)
    obj <- FindClusters(obj, resolution = cluster_res, random.seed = used_seed, verbose = FALSE)
    udims <- min(effective$umapDims, avail_dims)
    neighbors <- min(effective$umapNeighbors, ncol(obj) - 1)
    obj <- RunUMAP(obj, reduction = graph_reduction, dims = seq_len(udims),
                   n.components = effective$umapComponents, n.neighbors = neighbors,
                   min.dist = effective$umapMinDist, seed.use = used_seed,
                   verbose = FALSE)
    # Both statistics use the same section-local six-neighbour graph.
    spatial_pairs <- tryCatch(spatial_neighbour_pairs(obj), error = function(e) {
      warnings <<- c(warnings, "Spatial neighbours could not be computed.")
      NULL
    })
    spatial_genes <- tryCatch(spatial_moran_genes(obj, VariableFeatures(obj), pairs = spatial_pairs), error = function(e) {
      warnings <<- c(warnings, "Spatially variable genes could not be scored.")
      NULL
    })
    if (!is.null(spatial_genes)) obj@misc$spatial_variable_genes <- spatial_genes
    neighbourhood <- tryCatch(spatial_neighbourhood_enrichment(obj, as.character(obj$seurat_clusters), seed = used_seed, pairs = spatial_pairs),
      error = function(e) {
        warnings <<- c(warnings, "Cluster neighbourhood enrichment could not be computed.")
        NULL
      })
    if (!is.null(neighbourhood)) obj@misc$cluster_neighbourhood <- c(neighbourhood, list(labels = unname(as.character(obj$seurat_clusters))))
    top_neighbours <- if (is.null(neighbourhood)) list() else {
      z <- neighbourhood$z
      upper <- which(upper.tri(z) & !is.na(z), arr.ind = TRUE)
      upper <- upper[order(z[upper], decreasing = TRUE), , drop = FALSE]
      lapply(seq_len(min(10L, nrow(upper))), function(i) list(
        cluster_a = rownames(z)[upper[i, 1]], cluster_b = colnames(z)[upper[i, 2]],
        z = round(z[upper[i, 1], upper[i, 2]], 2)))
    }
    top_spatial <- if (is.null(spatial_genes)) list() else
      lapply(seq_len(min(20L, nrow(spatial_genes))), function(i)
        list(gene = spatial_genes$gene[i], morans_i = round(spatial_genes$moran_i[i], 4)))
    safe_path <- resolve_internal_storage_key(storage_key, for_write = TRUE)
    atomic_save_rds(list(global = obj, raw = raw_obj), safe_path)
    size_bytes <- as.numeric(file.info(safe_path)$size)
    checksum <- digest::digest(file = safe_path, algo = "sha256")
    cluster_counts <- table(obj$seurat_clusters)
    response_out <- list(
      ok = TRUE,
      summary = list(
        n_cells = ncol(obj), n_features = nrow(obj),
        pre_filter_cells = pre_filter_cells, post_filter_cells = post_filter_cells,
        percent_mt_available = mt_ok, n_mt_features = as.integer(mt_feature_count), n_variable_features = length(VariableFeatures(obj)),
        n_pcs = npcs, n_clusters = length(cluster_counts),
        cluster_sizes = as.list(as.integer(cluster_counts)),
        reductions = as.list(names(obj@reductions)), normalization_method = norm_method,
        resolution = cluster_res, used_seed = used_seed,
        n_sections = length(sections), images = as.list(Images(obj)),
        spatially_variable_genes = top_spatial,
        neighbouring_clusters = top_neighbours,
        integration = if (length(sections) >= 2L) list(method = integration, batch = "sample",
                                                       n_batches = length(sections), reduction = graph_reduction) else NULL
      ),
      warnings = as.list(warnings),
      effective_parameters = effective,
      checkpoint = list(saved = TRUE, checksum_sha256 = checksum, size_bytes = size_bytes),
      versions = list(seurat_version = as.character(utils::packageVersion("Seurat")),
                      r_version = as.character(getRversion()))
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    response_out
  }, error = function(e) {
    res$status <- 500
    code <- classify_seurat_pipeline_error(e)
    message(sprintf("[object/spatial-seurat-pipeline] pipeline error: %s", conditionMessage(e)))
    list(error = "spatial seurat pipeline failed", code = code)
  })
}

#* Read-only completion flags for restoring the pipeline UI after a browser restart
#* @get /pipeline-state
function(req, res) {
  if (is.null(global_obj)) return(list(exists = FALSE))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Pipeline state inspection"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  tryCatch({
    has_normalized <- tryCatch({
      assay_layers <- SeuratObject::Layers(global_obj[[DefaultAssay(global_obj)]])
      any(assay_layers == "data" | startsWith(assay_layers, "data."))
    }, error = function(e) FALSE)
    has_pca <- "pca" %in% names(global_obj@reductions)
    has_clusters <- "seurat_clusters" %in% colnames(global_obj@meta.data)
    has_umap <- "umap" %in% names(global_obj@reductions)
    qc_marker <- tryCatch(isTRUE(global_obj@misc$cairn_pipeline$qc), error = function(e) FALSE)
    qc_thresholds <- tryCatch({
      recorded <- global_obj@misc$cairn_pipeline$qc_thresholds
      names_ok <- c("maxPercentMt", "minFeatures", "maxFeatures", "minCounts")
      if (is.list(recorded) && all(names_ok %in% names(recorded)) &&
          all(vapply(recorded[names_ok], function(v) is.numeric(v) && length(v) == 1L && is.finite(v), logical(1))))
        lapply(recorded[names_ok], as.numeric) else NULL
    }, error = function(e) NULL)
    pca_dims <- if (has_pca) tryCatch(ncol(Embeddings(global_obj, "pca")), error = function(e) 15) else 15
    # Number of available PCs is not the number used to construct the graph.
    # Recover the actual neighbor dimensions for restored tutorial checkpoints.
    neighbor_commands <- grep("^FindNeighbors\\.", names(global_obj@commands), value=TRUE)
    cluster_dims <- if (length(neighbor_commands)) tryCatch(
      length(global_obj@commands[[tail(neighbor_commands, 1L)]]@params$dims),
      error=function(e) 0L) else 0L
    list(
      exists = TRUE,
      live_revision = live_revision,
      saved_revision = live_saved_revision,
      has_unsaved_changes = live_session_revision_state()$has_unsaved_changes,
      has_qc = qc_marker || has_normalized || has_pca || has_clusters || has_umap,
      qc_thresholds = qc_thresholds,
      has_normalized = has_normalized,
      # What the saved normalization used, so the page can say it plainly.
      normalization_method = if (!has_normalized) NULL else if (identical(DefaultAssay(global_obj), "SCT")) "SCTransform" else "LogNormalize",
      n_variable_features = if (!has_normalized) NULL else tryCatch(length(VariableFeatures(global_obj)), error = function(e) NULL),
      has_integrated = "harmony" %in% names(global_obj@reductions),
      has_pca = has_pca,
      pca_dims = pca_dims,
      cluster_dims = if (cluster_dims > 0L) cluster_dims else pca_dims,
      has_clusters = has_clusters,
      n_clusters = if (has_clusters) length(unique(global_obj$seurat_clusters)) else 0,
      has_umap = has_umap
    )
  }, error = function(e) {
    res$status <- 500
    list(error = "pipeline state inspection failed")
  })
}

# ── Internal worker-bridge: load a durable checkpoint back into the live session ──────
# Internal-only: reached ONLY via the in-process Node worker bridge (the allowlisted
# `r.checkpoint.load.v1` operation calls this R backend directly). The public Express
# proxy BLOCKS this path (server.js isInternalOnlyRProxyPath → 404 before any R contact),
# so a direct `/api/r/object/checkpoint-load` user call can never run it. The auth filter
# still requires the server API token, so nothing outside the server can reach R at all.
# The SERVER selects the checkpoint storage_key (never the client); it is confined to the
# vault by validate_path() (no absolute paths / `..` / backslashes / vault escape). RDS
# deserialization can run arbitrary code, so we verify the file checksum (when supplied)
# BEFORE readRDS, then validate the bundle shape + Seurat class. We reattach the loaded
# object into global_obj/raw_obj for THIS request's X-Object-ID session ONLY — the
# postroute hook persists exactly that key, so no other user's/object's live state is
# touched. The response is a sanitized, bounded summary (no matrices/cells/genes/
# embeddings/paths/state-key); the Node bridge sanitizes it again.
#* @post /object/checkpoint-load
#* @parser json
function(req, res) {
  # Release the readRDS/checksum working set back to the OS on exit (the reattached
  # object stays in global_obj/raw_obj; only transient copies are collected).
  on.exit(try(gc(full = TRUE), silent = TRUE), add = TRUE)
  body <- req$body
  storage_key <- if (!is.null(body)) body$storage_key else NULL
  if (is.null(storage_key) || !is.character(storage_key) || length(storage_key) != 1 || nchar(storage_key) == 0) {
    res$status <- 400
    return(list(error = "Missing checkpoint storage key."))
  }
  expected_checksum <- if (!is.null(body$expected_checksum_sha256)) as.character(body$expected_checksum_sha256)[1] else NULL
  expected_size <- if (!is.null(body$expected_size_bytes)) suppressWarnings(as.numeric(body$expected_size_bytes)[1]) else NULL

  tryCatch({
    hydration_only <- identical(body$operation, "r.checkpoint.hydrate.v1")
    receipt_binding <- if (hydration_only) NULL else validate_completion_receipt_binding(
      body, c("checkpoint.load.v1", "checkpoint.fork.v1"),
      "r.checkpoint.load.v1", NULL
    )
    # Server-provided key confined to internal storage.
    safe_path <- resolve_internal_storage_key(storage_key)
    if (!grepl("\\.rds$", safe_path, ignore.case = TRUE)) {
      stop("Only RDS checkpoints can be loaded.")
    }
    if (!file.exists(safe_path)) {
      if (is.null(expected_checksum) || !nzchar(expected_checksum)) stop("Checkpoint checksum is required.")
      safe_path <- restore_saved_version(safe_path)
      on.exit(unlink(safe_path), add = TRUE)
    }

    # Optional size check (defense-in-depth; the server passes the recorded size).
    if (!is.null(expected_size) && !is.na(expected_size)) {
      actual_size <- as.numeric(file.info(safe_path)$size)
      if (!is.na(actual_size) && actual_size != expected_size) {
        stop("Checkpoint size mismatch.")
      }
    }

    # Verify the checksum BEFORE deserializing when the server supplied one. RDS load can
    # execute arbitrary R, so integrity-check the bytes first.
    checksum_verified <- FALSE
    if (!is.null(expected_checksum) && nchar(expected_checksum) > 0) {
      actual_checksum <- tryCatch({
        if (requireNamespace("digest", quietly = TRUE)) {
          digest::digest(file = safe_path, algo = "sha256")
        } else if (requireNamespace("openssl", quietly = TRUE)) {
          as.character(openssl::sha256(file(safe_path)))
        } else {
          NA_character_
        }
      }, error = function(e) NA_character_)
      if (is.na(actual_checksum)) stop("Unable to verify checkpoint checksum.")
      if (!identical(tolower(actual_checksum), tolower(expected_checksum))) {
        stop("Checkpoint checksum mismatch.")
      }
      checksum_verified <- TRUE
    }

    invisible(gc(full=TRUE))
    bundle <- readRDS(safe_path)

    # Validate bundle shape: the pbmc checkpoint saves list(global=<Seurat>, raw=...).
    # Accept that shape or a bare Seurat object (defensive); reject anything else.
    loaded_obj <- NULL
    raw_loaded <- NULL
    if (inherits(bundle, "Seurat")) {
      loaded_obj <- bundle
      raw_loaded <- bundle
    } else if (is.list(bundle) && "global" %in% names(bundle)) {
      loaded_obj <- bundle$global
      raw_loaded <- if ("raw" %in% names(bundle)) bundle$raw else bundle$global
    } else {
      stop("Checkpoint bundle format not recognized.")
    }
    if (!inherits(loaded_obj, "Seurat")) {
      stop("Checkpoint does not contain a Seurat object.")
    }

    # Build the sanitized summary from the LOCAL object first, so a summary error can never
    # leave live state mutated ahead of a reported failure.
    meta_names <- tryCatch(colnames(loaded_obj@meta.data), error = function(e) character(0))
    if (is.null(meta_names)) meta_names <- character(0)
    seurat_ver <- tryCatch(as.character(utils::packageVersion("Seurat")), error = function(e) NULL)
    summary_out <- list(
      loaded = TRUE,
      runtime_instance_id = r_runtime_instance_id,
      checksum_verified = checksum_verified,
      class = class(loaded_obj)[1],
      n_cells = ncol(loaded_obj),
      n_features = nrow(loaded_obj),
      assays = as.list(tryCatch(Assays(loaded_obj), error = function(e) character())),
      reductions = as.list(tryCatch(names(loaded_obj@reductions), error = function(e) character())),
      n_meta_fields = length(meta_names),
      # NAMES only — never the per-cell values behind these columns.
      meta_fields = as.list(meta_names),
      seurat_version = seurat_ver,
      r_version = as.character(getRversion())
    )

    rm(bundle)
    shared <- share_equal_matrix_parts(loaded_obj, raw_loaded)
    loaded_obj <- shared$global
    raw_loaded <- shared$raw
    rm(shared)

    # Reattach into the live session for THIS request's X-Object-ID (the LAST step). The
    # postroute hook persists global_obj/raw_obj for that key only — no other object key
    # is mutated.
    sid <- validate_internal_state_key(req$HTTP_X_OBJECT_ID)
    if(hydration_only&&!is.null(job_scoped_active_session_key(sid))) {
      loaded_obj<-prepare_job_hydration_object(loaded_obj,isTRUE(body$expression_only))
      raw_loaded<-NULL
    }
    prior_global <- global_obj
    prior_raw <- raw_obj
    prior_revision <- live_revision
    prior_saved_revision <- live_saved_revision
    prior_saved_parts <- live_saved_parts
    prior_cache_keys <- ls(envir = active_sessions, all.names = TRUE)
    prior_cache <- lapply(prior_cache_keys, function(key) active_sessions[[key]])
    names(prior_cache) <- prior_cache_keys
    global_obj <<- loaded_obj
    raw_obj <<- raw_loaded
    live_revision <<- 0
    live_saved_revision <<- 0
    live_saved_parts <<- if (hydration_only) NULL else tryCatch(version_parts(global_obj), error = function(e) NULL)

    # Persist this exact private target before publishing the receipt. If receipt
    # publication reports a definite failure, restore the exact prior session so a
    # 500 response cannot leave an unrecorded live-state mutation behind.
    tryCatch(
      {
        store_active_session(sid, global_obj, raw_obj)
        if (!hydration_only) {
          atomic_write_completion_receipt(receipt_binding, summary_out)
          drop_saved_working_copy(storage_key, sid)
        }
      },
      error = function(receipt_error) {
        global_obj <<- prior_global
        raw_obj <<- prior_raw
        live_revision <<- prior_revision
        live_saved_revision <<- prior_saved_revision
        live_saved_parts <<- prior_saved_parts
        current_cache_keys <- ls(envir = active_sessions, all.names = TRUE)
        if (length(current_cache_keys) > 0) {
          rm(list = current_cache_keys, envir = active_sessions)
        }
        for (key in prior_cache_keys) {
          active_sessions[[key]] <- prior_cache[[key]]
        }
        stop(receipt_error)
      }
    )
    summary_out
  }, error = function(e) {
    # A capacity rejection happens before the live session or receipt changes and
    # the prior state is restored, so it is a definite input rejection (400), not an
    # unknown outcome the worker must hold for recovery.
    capacity <- inherits(e, "live_session_capacity_error")
    res$status <- if (capacity) 400 else 500
    # Log the real cause to stderr (captured by the Node parent as an [R:err] line) so
    # operators can diagnose failures. The RESPONSE body stays generic: the Node bridge
    # re-maps non-200s to a sanitized message and never forwards this text to clients.
    message(sprintf("[object/checkpoint-load] load error: %s", conditionMessage(e)))
    if (capacity) list(error = "checkpoint load failed", code = "LIVE_SESSION_CAPACITY")
    else list(error = "checkpoint load failed")
  })
}

# ── Internal worker-bridge: DEG / marker finding over an existing live object ──────
# Internal-only: reached ONLY via the in-process Node worker bridge (the allowlisted
# `r.deg.find_markers.v1` operation calls this R backend directly). The public Express
# proxy BLOCKS this path (server.js isInternalOnlyRProxyPath → 404 before any R contact),
# so a direct `/api/r/object/deg-find-markers` user call can never run it. The auth filter
# still requires the server API token, so nothing outside the server can reach R at all.
# The input object is loaded by session_loader from the request's X-Object-ID (the owner's
# server-derived canonical state key). DEG is an OUTPUT-producing analysis, NOT a mutation:
# we run FindAllMarkers on a LOCAL COPY (`obj`) and NEVER reassign global_obj, so the
# postroute hook re-saves the live object UNCHANGED (idents/metadata untouched at the
# session level). The full marker table is written ONLY to the SERVER-provided internal key,
# confined to the vault by validate_path(). No arbitrary code/path/function: params are
# typed Seurat arguments validated against a fixed allowlist and the storage key is server-
# allocated. The response is a sanitized, bounded summary (no matrices/cells/embeddings);
# the Node bridge sanitizes it again.
# Internal bounded exploratory-analysis recipes. This is not an eval/script
# endpoint: it returns aggregate-only summaries from three reviewed recipes.
#* @post /object/explore-summary
#* @parser json
function(req, res) {
  job_state_key <- job_scoped_active_session_key(req$HTTP_X_OBJECT_ID)
  if (!is.null(job_state_key)) {
    on.exit(release_job_scoped_active_session(req, job_state_key), add = TRUE)
  }
  body <- req$body
  params <- if (is.list(body)) body$params else NULL
  recipe <- if (is.list(params)) as.character(params$recipe)[1] else "overview"
  max_groups <- if (is.list(params)) suppressWarnings(as.integer(params$maxGroups)[1]) else 24L
  histogram_bins <- if (is.list(params)) suppressWarnings(as.integer(params$histogramBins)[1]) else 24L
  if (!(recipe %in% c("overview", "feature_by_group", "metadata_distribution", "group_composition", "spatial_neighbourhood", "resolution_sweep", "figure_qc", "figure_pca", "figure_umap", "figure_heatmap", "figure_dot", "figure_feature", "figure_spatial", "study_composition", "study_expression", "study_qc", "study_de", "study_pathways", "study_communication")) ||
      is.na(max_groups) || max_groups < 2L || max_groups > 32L ||
      is.na(histogram_bins) || histogram_bins < 8L || histogram_bins > 50L) {
    res$status <- 400
    return(list(error = "invalid exploratory-analysis parameters"))
  }
  rows_list <- function(frame) {
    if (!is.data.frame(frame) || nrow(frame) == 0) return(list())
    lapply(seq_len(nrow(frame)), function(index) as.list(frame[index, , drop = FALSE]))
  }
  histogram_panel <- function(values, title, field) {
    values <- as.numeric(values)
    values <- values[is.finite(values)]
    if (length(values) == 0) return(NULL)
    breaks <- unique(pretty(range(values), n = histogram_bins))
    if (length(breaks) < 2) breaks <- c(values[1] - 0.5, values[1] + 0.5)
    h <- hist(values, breaks = breaks, plot = FALSE, include.lowest = TRUE)
    list(type = "histogram", title = title, field = field,
         rows = rows_list(data.frame(start = head(h$breaks, -1),
           end = tail(h$breaks, -1), count = as.numeric(h$counts), check.names = FALSE)))
  }
  # Cell groups: clusters, the active identity, or any categorical metadata
  # column (cell type, sample, condition).
  group_by_label <- function(params) {
    value <- if (is.null(params$groupBy)) "seurat_clusters" else as.character(params$groupBy)[1]
    if (is.na(value)) "seurat_clusters" else value
  }
  explore_groups <- function(group_by) {
    meta <- global_obj@meta.data
    if (is.na(group_by) || identical(group_by, "seurat_clusters")) {
      if (!("seurat_clusters" %in% colnames(meta))) stop("cluster groups unavailable")
      return(as.character(meta$seurat_clusters))
    }
    if (identical(group_by, "ident")) return(as.character(Idents(global_obj)))
    if (!grepl("^[A-Za-z0-9_.:-]{1,128}$", group_by) || !(group_by %in% colnames(meta))) stop("group column unavailable")
    values <- meta[[group_by]]
    if (is.numeric(values) && !is.factor(values) && length(unique(values)) > 64L) stop("group column must be categorical")
    as.character(values)
  }
  tryCatch({
    if (!inherits(global_obj, "Seurat")) stop("Seurat object required")
    if(startsWith(recipe,"figure_"))return(standard_study_figure(global_obj,recipe,params$featureNames))
    if (startsWith(recipe, "study_")) {
      return(condition_study_analysis(global_obj, params, design = body$design, contrast_labels = body$contrast_labels))
    }
    meta <- global_obj@meta.data
    panels <- list()
    if (identical(recipe, "overview")) {
      for (field in intersect(c("nCount_RNA", "nFeature_RNA", "percent.mt"), colnames(meta))) {
        if (is.numeric(meta[[field]]) || is.integer(meta[[field]])) {
          panels[[length(panels) + 1L]] <- histogram_panel(meta[[field]], paste(field, "distribution"), field)
        }
      }
      groups <- if ("seurat_clusters" %in% colnames(meta)) as.character(meta$seurat_clusters) else as.character(Idents(global_obj))
      group_counts <- head(sort(table(groups), decreasing = TRUE), max_groups)
      if (length(group_counts) > 0) panels[[length(panels) + 1L]] <- list(
        type = "bar", title = "Cells by group", field = "seurat_clusters",
        rows = lapply(seq_along(group_counts), function(index) list(
          label = names(group_counts)[index], count = as.numeric(group_counts[index]))))
      # Multi-sample datasets also get cells per sample, in name order.
      sample_field <- intersect(c("sample_id", "sample", "orig.ident"), colnames(meta))
      for (field in sample_field) {
        samples <- as.character(meta[[field]])
        samples <- samples[!is.na(samples) & nzchar(samples)]
        sample_counts <- table(samples)
        if (length(sample_counts) >= 2L && length(sample_counts) <= max(32L, max_groups)) {
          sample_counts <- sample_counts[order(names(sample_counts))]
          panels[[length(panels) + 1L]] <- list(
            type = "bar", title = "Cells in each sample", field = field,
            rows = lapply(seq_along(sample_counts), function(index) list(
              label = names(sample_counts)[index], count = as.numeric(sample_counts[index]))))
          break
        }
      }
    } else if (identical(recipe, "group_composition")) {
      # Fraction of each cell group within each value of a categorical column
      # (usually the sample), so composition shifts can be compared per sample.
      field <- as.character(params$metadataField)[1]
      if (is.na(field) || !grepl("^[A-Za-z0-9_.:-]{1,128}$", field) || !(field %in% colnames(meta))) stop("metadata field unavailable")
      splits <- meta[[field]]
      if (is.numeric(splits) && !is.factor(splits)) stop("metadata field must be categorical")
      splits <- as.character(splits)
      groups <- explore_groups(as.character(params$groupBy)[1])
      keep <- !is.na(splits) & nzchar(splits) & !is.na(groups) & nzchar(groups)
      splits <- splits[keep]
      groups <- groups[keep]
      split_levels <- sort(unique(splits))
      if (length(split_levels) < 1L || length(split_levels) > 32L) stop("metadata field must have 1-32 values")
      group_sizes <- sort(table(groups), decreasing = TRUE)
      if (length(group_sizes) > max_groups) {
        shown <- names(group_sizes)[seq_len(max_groups - 1L)]
        groups[!(groups %in% shown)] <- "Other groups"
      }
      group_levels <- names(sort(table(groups), decreasing = TRUE))
      if (length(split_levels) * length(group_levels) > 512L) stop("composition table exceeds the summary budget")
      counts <- table(factor(splits, levels = split_levels), factor(groups, levels = group_levels))
      totals <- rowSums(counts)
      split_condition <- NULL
      if (!identical(field, "condition") && "condition" %in% colnames(meta)) {
        pairs <- unique(data.frame(split = splits, condition = as.character(meta$condition[keep]), stringsAsFactors = FALSE))
        if (!anyDuplicated(pairs$split) && !anyNA(pairs$condition)) split_condition <- setNames(pairs$condition, pairs$split)
      }
      output_rows <- list()
      for (split in split_levels) for (group in group_levels) {
        row <- list(label = split, group = group, count = as.numeric(counts[split, group]),
                    fraction = as.numeric(counts[split, group]) / as.numeric(totals[[split]]))
        if (!is.null(split_condition)) row$condition <- split_condition[[split]]
        output_rows[[length(output_rows) + 1L]] <- row
      }
      panels[[1]] <- list(type = "composition", title = paste("Group composition by", field), field = field, rows = output_rows)
    } else if (identical(recipe, "spatial_neighbourhood")) {
      # Which groups border each other on the tissue (z-scores against label
      # shuffles within each section), plus the genes the spatial run ranked
      # highest by Moran's I.
      if (length(Images(global_obj)) < 1L) stop("spatial coordinates unavailable")
      labels <- explore_groups(group_by_label(params))
      labels[is.na(labels) | !nzchar(labels)] <- "Unassigned"
      if (length(unique(labels)) > max_groups) stop("groupBy has more groups than maxGroups")
      nh <- current_cluster_neighbourhood(unname(labels))
      if (!is.list(nh) || !is.matrix(nh$z)) stop("spatial neighbourhood needs 2-64 groups with tissue coordinates")
      spots <- table(labels)
      # Groups that never share a section cannot neighbour; those pairs are left out.
      output_rows <- list()
      for (i in seq_along(nh$clusters)) for (j in seq(i, length(nh$clusters))) {
        a <- nh$clusters[i]; b <- nh$clusters[j]
        if (is.na(nh$z[i, j])) next
        output_rows[[length(output_rows) + 1L]] <- list(label = a, group = b,
          z = round(nh$z[i, j], 3), count = as.numeric(spots[[a]]))
      }
      panels[[1]] <- list(type = "neighbourhood", field = group_by_label(params), rows = output_rows,
        title = sprintf("Neighbourhood enrichment, %d nearest spots, %d shuffles", as.integer(nh$k), as.integer(nh$permutations)))
      if (identical(as.character(params$splitBy)[1], "section")) {
        per <- spatial_neighbourhood_by_section(global_obj, unname(labels))
        section_rows <- list()
        if (is.list(per)) for (section in names(per$sections)) {
          z <- per$sections[[section]]$z; spots_here <- per$sections[[section]]$spots
          for (i in seq_along(per$clusters)) for (j in seq(i, length(per$clusters))) {
            if (is.na(z[i, j])) next
            section_rows[[length(section_rows) + 1L]] <- list(split = section, label = per$clusters[i],
              group = per$clusters[j], z = round(z[i, j], 3), count = as.numeric(spots_here[[i]]))
          }
        }
        if (length(section_rows) > 512L) stop("too many section rows; lower maxGroups")
        panels[[length(panels) + 1L]] <- list(type = "neighbourhood", field = group_by_label(params), rows = section_rows,
          title = sprintf("Neighbourhood enrichment within each tissue section, %d nearest spots, %d shuffles",
                          as.integer(per$k), as.integer(per$permutations)))
      }
      scored <- global_obj@misc$spatial_variable_genes
      if (is.data.frame(scored) && nrow(scored)) {
        top <- head(scored[order(-scored$moran_i), , drop = FALSE], 50L)
        panels[[length(panels) + 1L]] <- list(type = "spatial_genes", title = "Genes with a spatial pattern, highest Moran I first",
          rows = lapply(seq_len(nrow(top)), function(i) list(feature = top$gene[i], morans_i = round(top$moran_i[i], 4))))
        if (identical(as.character(params$splitBy)[1], "section") && length(Images(global_obj)) > 1L) {
          per_genes <- head(top$gene, max(1L, min(50L, 512L %/% length(Images(global_obj)))))
          per <- spatial_moran_by_section(global_obj, per_genes)
          if (is.data.frame(per) && nrow(per)) {
            per <- per[is.finite(per$moran_i), , drop = FALSE]
            panels[[length(panels) + 1L]] <- list(type = "spatial_genes",
              title = "The same genes scored within each tissue section, Moran I centred on the section",
              rows = lapply(seq_len(nrow(per)), function(i) list(split = per$section[i], feature = per$gene[i],
                morans_i = round(per$moran_i[i], 4), count = as.numeric(per$spots[i]))))
          }
        }
      }
    } else if (identical(recipe, "resolution_sweep")) {
      # Several clusterings of a copy of the object, compared side by side.
      # Rows are flat: one per cluster, per link between neighbouring
      # resolutions, and (with groupBy) per label and cluster.
      resolutions <- parse_sweep_resolutions(paste(unlist(params$resolutions), collapse = ","), MAX_CLUSTER_RESOLUTION)
      dims <- suppressWarnings(as.integer(params$dims)[1])
      if (is.na(dims) || dims < 2L || dims > MAX_REDUCTION_DIMS) dims <- 15L
      sweep <- cluster_resolution_sweep(global_obj, resolutions, dims = dims, assignments_out = TRUE)
      size_rows <- list()
      for (level in sweep$resolutions) for (cluster in level$clusters) {
        size_rows[[length(size_rows) + 1L]] <- list(resolution = level$resolution, group = cluster$id, count = cluster$cells)
      }
      settings <- sweep$settings
      panels[[1]] <- list(type = "sweep_sizes", rows = size_rows,
        title = sprintf("Cluster sizes at each resolution using %s with %d PCs from %s and %d neighbours",
          if (settings$algorithm == 4L) "Leiden" else "Louvain", settings$dims, settings$reduction, settings$k_param))
      flow_rows <- list()
      for (flow in sweep$flows) for (link in flow$links) {
        flow_rows[[length(flow_rows) + 1L]] <- list(resolution = flow$from_resolution, to_resolution = flow$to_resolution,
          label = link$from, group = link$to, count = link$cells)
      }
      panels[[2]] <- list(type = "sweep_flows", rows = flow_rows,
        title = "Cells moving from cluster label at resolution to cluster group at toResolution with links under 5 cells or 2 percent of the cluster left out")
      group_by <- if (is.null(params$groupBy)) NA_character_ else as.character(params$groupBy)[1]
      if (!is.na(group_by)) {
        labels <- explore_groups(group_by)
        label_rows <- list()
        for (i in seq_along(resolutions)) {
          tab <- table(label = labels, cluster = sweep$assignments[[i]])
          totals <- rowSums(tab)
          for (label in rownames(tab)) for (id in colnames(tab)) {
            cells <- as.integer(tab[label, id])
            if (cells >= max(3L, ceiling(0.02 * totals[[label]]))) {
              label_rows[[length(label_rows) + 1L]] <- list(resolution = resolutions[[i]], label = label,
                group = id, count = cells, fraction = cells / totals[[label]])
            }
          }
        }
        if (length(label_rows) > 512L) stop("label table exceeds the summary budget; use fewer resolutions or a column with fewer values")
        panels[[3]] <- list(type = "sweep_labels", field = group_by, rows = label_rows,
          title = paste("Clusters that each value of", group_by, "falls into at each resolution as a fraction of the cells with that value"))
      }
    } else if (identical(recipe, "metadata_distribution")) {
      field <- as.character(params$metadataField)[1]
      if (is.na(field) || !grepl("^[A-Za-z0-9_.:-]{1,128}$", field) || !(field %in% colnames(meta))) stop("metadata field unavailable")
      values <- meta[[field]]
      if (is.numeric(values) || is.integer(values)) panels[[1]] <- histogram_panel(values, paste(field, "distribution"), field)
      else {
        counts <- head(sort(table(as.character(values), useNA = "no"), decreasing = TRUE), max_groups)
        panels[[1]] <- list(type = "bar", title = paste(field, "counts"), field = field,
          rows = lapply(seq_along(counts), function(index) list(
            label = names(counts)[index], count = as.numeric(counts[index]))))
      }
    } else {
      features <- unique(as.character(unlist(params$features, use.names = FALSE)))
      features <- intersect(features[grepl("^[A-Za-z0-9_.:-]{1,128}$", features)], rownames(global_obj))
      if (length(features) < 1L || length(features) > 12L) stop("features unavailable")
      groups <- explore_groups(as.character(params$groupBy)[1])
      keep_groups <- names(head(sort(table(groups[!is.na(groups) & nzchar(groups)]), decreasing = TRUE), max_groups))
      keep <- which(groups %in% keep_groups)
      split_by <- if (is.null(params$splitBy)) NA_character_ else as.character(params$splitBy)[1]
      splits <- NULL
      if (!is.na(split_by)) {
        if (!grepl("^[A-Za-z0-9_.:-]{1,128}$", split_by) || !(split_by %in% colnames(meta))) stop("split column unavailable")
        splits <- as.character(meta[[split_by]])
        keep <- keep[!is.na(splits[keep]) & nzchar(splits[keep])]
        split_levels <- sort(unique(splits[keep]))
        if (length(split_levels) < 1L || length(split_levels) > 64L) stop("split column must have 1-64 values")
        if (length(split_levels) * length(keep_groups) > 512L) stop("expression table exceeds the summary budget")
      }
      # Every cell of the kept groups (up to 200,000), so per-group and
      # per-sample averages are exact.
      if (length(keep) > 200000L) {
        keep <- keep[unique(as.integer(round(seq(1, length(keep), length.out = 200000L))))]
      }
      fetched <- FetchData(global_obj, vars = features, cells = colnames(global_obj)[keep])
      cell_group <- groups[keep]
      summarize_cells <- function(values) {
        values <- as.numeric(values)
        values <- values[is.finite(values)]
        if (length(values) == 0) return(NULL)
        list(average = mean(values), pct_detected = mean(values > 0) * 100, count = length(values))
      }
      if (is.null(splits)) {
        output_rows <- list()
        for (feature in features) for (group in keep_groups) {
          stats <- summarize_cells(fetched[cell_group == group, feature])
          if (!is.null(stats)) output_rows[[length(output_rows) + 1L]] <- c(list(feature = feature, group = group), stats)
        }
        panels[[1]] <- list(type = "feature_group", title = "Feature expression by group", field = group_by_label(params), rows = output_rows)
      } else {
        cell_split <- splits[keep]
        split_condition <- NULL
        if (!identical(split_by, "condition") && "condition" %in% colnames(meta)) {
          pairs <- unique(data.frame(split = cell_split, condition = as.character(meta$condition[keep]), stringsAsFactors = FALSE))
          if (!anyDuplicated(pairs$split) && !anyNA(pairs$condition)) split_condition <- setNames(pairs$condition, pairs$split)
        }
        for (feature in features) {
          output_rows <- list()
          for (group in keep_groups) for (split in split_levels) {
            stats <- summarize_cells(fetched[cell_group == group & cell_split == split, feature])
            if (is.null(stats)) next
            row <- c(list(feature = feature, group = group, split = split), stats)
            if (!is.null(split_condition)) row$condition <- split_condition[[split]]
            output_rows[[length(output_rows) + 1L]] <- row
          }
          panels[[length(panels) + 1L]] <- list(type = "feature_group", title = paste(feature, "by group and", split_by),
            field = split_by, rows = output_rows)
        }
      }
    }
    panels <- Filter(Negate(is.null), panels)
    if (length(panels) == 0) stop("no exploratory summary available")
    list(recipe = recipe, n_cells = ncol(global_obj), n_features = nrow(global_obj),
         metadata_fields = as.list(head(colnames(meta), 128L)), panels = panels)
  }, error = function(e) {
    res$status <- 400
    message(sprintf("[object/explore-summary] analysis error: %s", conditionMessage(e)))
    if (grepl("there is no package called", conditionMessage(e), fixed = TRUE)) {
      return(list(error = "exploratory analysis failed", code = "R_PACKAGE_UNAVAILABLE"))
    }
    if (grepl("None of the requested genes are in this dataset", conditionMessage(e), fixed = TRUE)) {
      return(list(error = "exploratory analysis failed", code = "FEATURES_NOT_FOUND"))
    }
    if (grepl("Expression table exceeds budget", conditionMessage(e), fixed = TRUE)) {
      return(list(error = "exploratory analysis failed", code = "EXPLORATION_TABLE_TOO_LARGE"))
    }
    input_codes <- c(
      "group column unavailable" = "GROUP_COLUMN_INVALID", "group column must be categorical" = "GROUP_COLUMN_INVALID",
      "cluster groups unavailable" = "GROUP_COLUMN_INVALID",
      "split column unavailable" = "SPLIT_COLUMN_INVALID", "split column must have 1-64 values" = "SPLIT_COLUMN_INVALID",
      "metadata field unavailable" = "METADATA_FIELD_INVALID", "metadata field must be categorical" = "METADATA_FIELD_INVALID",
      "metadata field must have 1-32 values" = "METADATA_FIELD_INVALID",
      "expression table exceeds the summary budget" = "EXPLORATION_SUMMARY_TOO_LARGE",
      "composition table exceeds the summary budget" = "EXPLORATION_SUMMARY_TOO_LARGE")
    if (conditionMessage(e) %in% names(input_codes)) {
      return(list(error = "exploratory analysis failed", code = unname(input_codes[[conditionMessage(e)]])))
    }
    list(error = "exploratory analysis failed")
  })
}

#* @post /object/deg-find-markers
#* @parser json
function(req, res) {
  job_state_key <- job_scoped_active_session_key(req$HTTP_X_OBJECT_ID)
  if (!is.null(job_state_key)) {
    on.exit(release_job_scoped_active_session(req, job_state_key), add = TRUE)
    record_test_job_session_observation(job_state_key)
  }
  if (is.null(global_obj)) {
    res$status <- 400
    return(list(error = "No input object loaded."))
  }
  if (!inherits(global_obj, "Seurat")) {
    res$status <- 400
    return(list(error = "Loaded object is not a Seurat object."))
  }
  body <- req$body
  if (is.null(body) || is.null(body$params)) {
    res$status <- 400
    return(list(error = "Missing DEG parameters."))
  }
  p <- body$params

  # Deterministic lease-renewal coverage for the real-R CI smoke (mirrors the
  # r.seurat.pipeline.v1 diagnostic hook above). This delay is carried through the narrow
  # child environment only when diagnostics are explicitly enabled outside production;
  # ordinary requests cannot set it.
  diagnostics_enabled <- identical(Sys.getenv("ENABLE_R_TEST_DIAGNOSTICS"), "true") &&
    !identical(Sys.getenv("NODE_ENV"), "production")
  if (diagnostics_enabled) {
    test_delay_ms <- suppressWarnings(as.integer(Sys.getenv("R_TEST_DEG_DELAY_MS", unset = "0")))
    if (length(test_delay_ms) == 1 && !is.na(test_delay_ms)
        && test_delay_ms > 0 && test_delay_ms <= 600000) {
      Sys.sleep(test_delay_ms / 1000)
    }
  }

  storage_key <- body$storage_key
  if (is.null(storage_key) || !is.character(storage_key) || length(storage_key) != 1 || nchar(storage_key) == 0) {
    res$status <- 400
    return(list(error = "Missing DEG result storage key."))
  }

  # The analysis steps themselves are in lib/clusterMarkers.R (the release's
  # readable source); this endpoint only loads, stores and reports.
  marker_params <- cluster_markers_params(p)

  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body, "deg.find_markers.v1", "r.deg.find_markers.v1", storage_key
    )
    found <- tryCatch(find_cluster_markers(global_obj, marker_params), cluster_markers_input_error = function(e) e)
    if (inherits(found, "cluster_markers_input_error")) {
      res$status <- 400
      return(list(error = conditionMessage(found)))
    }
    markers <- found$markers
    assay_use <- found$assay

    # Write the full marker table to a server-provided key in internal storage.
    safe_path <- resolve_internal_storage_key(storage_key, for_write = TRUE)
    atomic_write_csv(markers, safe_path)
    size_bytes <- as.numeric(file.info(safe_path)$size)
    checksum <- tryCatch({
      if (requireNamespace("digest", quietly = TRUE)) {
        digest::digest(file = safe_path, algo = "sha256")
      } else if (requireNamespace("openssl", quietly = TRUE)) {
        as.character(openssl::sha256(file(safe_path)))
      } else {
        NA_character_
      }
    }, error = function(e) NA_character_)
    saved <- isTRUE(file.exists(safe_path)) && !is.na(checksum)

    response_out <- list(
      ok = TRUE,
      summary = cluster_markers_summary(markers, marker_params, assay_use),
      result = list(
        saved = saved,
        checksum_sha256 = if (is.na(checksum)) NULL else checksum,
        size_bytes = size_bytes,
        n_rows = nrow(markers)
      ),
      versions = list(
        seurat_version = as.character(utils::packageVersion("Seurat")),
        r_version = as.character(getRversion())
      )
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    response_out
    # NB: global_obj is never reassigned here, so the postroute hook persists the live
    # object UNCHANGED — DEG does not mutate live state.
  }, error = function(e) {
    res$status <- 500
    # Log the real cause to stderr (captured by the Node parent as an [R:err] line) so
    # operators can diagnose failures. The RESPONSE body stays generic: the Node bridge
    # re-maps non-200s to a sanitized message and never forwards this text to clients.
    message(sprintf("[object/deg-find-markers] DEG error: %s", conditionMessage(e)))
    list(error = "deg find markers failed")
  })
}

# -- Internal worker-bridge: ranked GO Biological Process enrichment -----------------
# Internal-only: reached only by the fixed `r.enrichment.gsea.v1` worker bridge
# operation. Express blocks this path from the public R proxy. The request's canonical
# X-Object-ID selects the creator-owned live object; the server allocates the output and
# completion-receipt keys. This endpoint runs a fixed target-group-vs-rest Wilcoxon rank,
# maps symbols through a local organism database, and runs clusterProfiler/fgsea GSEA.
# It never evaluates user code, chooses an arbitrary metadata column, calls a remote gene
# set service, or assigns the local analysis object back to global_obj.
#* @post /object/enrichment-gsea
#* @parser json
function(req, res) {
  job_state_key <- job_scoped_active_session_key(req$HTTP_X_OBJECT_ID)
  if (!is.null(job_state_key)) {
    on.exit(release_job_scoped_active_session(req, job_state_key), add = TRUE)
  }
  if (is.null(global_obj)) {
    res$status <- 400
    return(list(error = "No input object loaded."))
  }
  if (!inherits(global_obj, "Seurat")) {
    res$status <- 400
    return(list(error = "Loaded object is not a Seurat object."))
  }
  body <- req$body
  if (is.null(body) || is.null(body$params)) {
    res$status <- 400
    return(list(error = "Missing ranked enrichment parameters."))
  }
  storage_key <- body$storage_key
  if (!is.character(storage_key) || length(storage_key) != 1L || is.na(storage_key) ||
      nchar(storage_key, type = "bytes") < 1L) {
    res$status <- 400
    return(list(error = "Missing ranked enrichment result storage key."))
  }
  p <- tryCatch(normalize_enrichment_gsea_params(body$params), error = identity)
  if (inherits(p, "error")) {
    res$status <- 400
    return(list(error = "Invalid ranked enrichment parameters."))
  }

  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body, "enrichment.gsea.v1", "r.enrichment.gsea.v1", storage_key
    )
    analysis <- run_enrichment_gsea_analysis(global_obj, p)

    safe_path <- resolve_internal_storage_key(storage_key, for_write = TRUE)
    atomic_write_csv(analysis$table, safe_path)
    size_bytes <- as.numeric(file.info(safe_path)$size)
    checksum <- tryCatch({
      if (requireNamespace("digest", quietly = TRUE)) {
        digest::digest(file = safe_path, algo = "sha256")
      } else if (requireNamespace("openssl", quietly = TRUE)) {
        as.character(openssl::sha256(file(safe_path)))
      } else {
        NA_character_
      }
    }, error = function(e) NA_character_)
    saved <- isTRUE(file.exists(safe_path)) && !is.na(checksum)
    if (!saved) stop("Unable to verify the ranked enrichment result.")

    response_out <- list(
      ok = TRUE,
      summary = analysis$summary,
      result = list(
        saved = TRUE,
        checksum_sha256 = checksum,
        size_bytes = size_bytes,
        n_rows = nrow(analysis$table)
      )
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    response_out
  }, error = function(e) {
    if (inherits(e, "enrichment_gsea_input_error")) {
      res$status <- 400
      return(list(error = "Invalid ranked enrichment input."))
    }
    res$status <- 500
    message(sprintf("[object/enrichment-gsea] ranked enrichment error: %s", conditionMessage(e)))
    list(error = "ranked enrichment failed")
  })
}

# -- Internal worker-bridge: CellChat v1 ----------------------------------------------
# Internal-only: reached only by the fixed `r.cellchat.infer.v1` worker bridge operation.
# Express blocks this endpoint from the public R proxy. The request's canonical X-Object-ID
# selects the creator-owned live object; the worker allocates both output and receipt keys.
# This single-context inference is descriptive candidate generation, not causal evidence,
# physical-contact proof, or a cross-condition comparison.
#* @post /object/cellchat-infer
#* @parser json
function(req, res) {
  job_state_key <- job_scoped_active_session_key(req$HTTP_X_OBJECT_ID)
  if (!is.null(job_state_key)) {
    on.exit(release_job_scoped_active_session(req, job_state_key), add = TRUE)
  }
  if (is.null(global_obj)) {
    res$status <- 400
    return(list(error = "No input object loaded."))
  }
  if (!inherits(global_obj, "Seurat")) {
    res$status <- 400
    return(list(error = "Loaded object is not a Seurat object."))
  }
  body <- req$body
  if (is.null(body) || is.null(body$params)) {
    res$status <- 400
    return(list(error = "Missing cell communication parameters."))
  }
  storage_key <- body$storage_key
  if (!is.character(storage_key) || length(storage_key) != 1L || is.na(storage_key) ||
      nchar(storage_key, type = "bytes") < 1L) {
    res$status <- 400
    return(list(error = "Missing cell communication result storage key."))
  }
  p <- tryCatch(normalize_cellchat_inference_params(body$params), error = identity)
  if (inherits(p, "error")) {
    res$status <- 400
    return(list(error = "Invalid cell communication parameters."))
  }

  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body, "cellchat.infer.v1", "r.cellchat.infer.v1", storage_key
    )
    analysis <- run_cellchat_inference_analysis(global_obj, p)
    safe_path <- resolve_internal_storage_key(storage_key, for_write = TRUE)
    atomic_write_csv(analysis$table, safe_path)
    size_bytes <- as.numeric(file.info(safe_path)$size)
    checksum <- tryCatch({
      if (requireNamespace("digest", quietly = TRUE)) {
        digest::digest(file = safe_path, algo = "sha256")
      } else if (requireNamespace("openssl", quietly = TRUE)) {
        as.character(openssl::sha256(file(safe_path)))
      } else {
        NA_character_
      }
    }, error = function(e) NA_character_)
    saved <- isTRUE(file.exists(safe_path)) && !is.na(checksum)
    if (!saved) stop("Unable to verify the CellChat result.")

    response_out <- list(
      ok = TRUE,
      summary = analysis$summary,
      result = list(
        saved = TRUE,
        checksum_sha256 = checksum,
        size_bytes = size_bytes,
        n_rows = nrow(analysis$table)
      )
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    response_out
  }, error = function(e) {
    if (inherits(e, "cellchat_inference_input_error")) {
      res$status <- 400
      return(list(
        error = "Invalid cell communication input.",
        code = cellchat_inference_safe_string(e$code, 64L)
      ))
    }
    res$status <- 500
    message(sprintf("[object/cellchat-infer] CellChat error: %s", conditionMessage(e)))
    list(error = "cell communication inference failed")
  })
}

# -- Internal worker-bridge: replicate-aware condition pseudobulk DE ----------------
#* @post /object/condition-pseudobulk-de
#* @parser json
function(req, res) {
  job_state_key <- job_scoped_active_session_key(req$HTTP_X_OBJECT_ID)
  if (!is.null(job_state_key)) {
    on.exit(release_job_scoped_active_session(req, job_state_key), add = TRUE)
  }
  if (is.null(global_obj) || !inherits(global_obj, "Seurat")) {
    res$status <- 400L
    return(list(error = "A loaded Seurat object is required."))
  }
  body <- req$body
  storage_key <- if (is.list(body)) body$storage_key else NULL
  design <- tryCatch(normalize_condition_pseudobulk_design(body$design), error = identity)
  if (inherits(design, "error") || !is_scalar_string(storage_key)) {
    message(sprintf("[object/condition-pseudobulk-de] rejected input: %s",
                    if (inherits(design, "error")) conditionMessage(design) else "storage key"))
    res$status <- 400L
    return(list(error = "Invalid condition-comparison input."))
  }
  tryCatch({
    receipt_binding <- validate_completion_receipt_binding(
      body, "condition.pseudobulk_de.v1", "r.condition.pseudobulk_de.v1", storage_key
    )
    analysis <- run_condition_pseudobulk_de(global_obj, design)
    safe_path <- resolve_internal_storage_key(storage_key, for_write = TRUE)
    atomic_write_csv(analysis$table, safe_path)
    size_bytes <- as.numeric(file.info(safe_path)$size)
    checksum <- digest::digest(file = safe_path, algo = "sha256")
    if (!file.exists(safe_path) || is.na(checksum)) stop("Unable to verify pseudobulk output.")
    response_out <- list(
      ok = TRUE, summary = analysis$summary,
      result = list(saved = TRUE, checksum_sha256 = checksum,
                    size_bytes = size_bytes, n_rows = nrow(analysis$table))
    )
    atomic_write_completion_receipt(receipt_binding, response_out)
    response_out
  }, error = function(error) {
    absent <- inherits(error, "condition_metadata_absent")
    res$status <- if (absent) 400L else 500L
    message(sprintf("[object/condition-pseudobulk-de] failed: %s", conditionMessage(error)))
    if (absent) list(error = "condition pseudobulk comparison failed", code = "CONDITION_METADATA_ABSENT")
    else list(error = "condition pseudobulk comparison failed")
  })
}

#* Get the owner-local key for opaque CellChat result groups
#* @get /cellchat-group-map
function(res, group_by = "", preflight = "false", min_cells_per_group = "10") {
  if (is.null(global_obj)) {
    res$status <- 400
    return(list(error = "No input object loaded."))
  }
  admission <- tryCatch(cellchat_inference_group_map_admission(global_obj), error = identity)
  if (inherits(admission, "error")) {
    res$status <- 413L
    return(list(error = "CellChat group mapping exceeds the supported metadata limit."))
  }
  mapping <- tryCatch(
    cellchat_inference_owner_group_key(global_obj, group_by),
    error = identity
  )
  if (inherits(mapping, "error")) {
    res$status <- 400
    return(list(error = "CellChat group mapping is unavailable."))
  }
  if (identical(tolower(as.character(preflight)), "true")) {
    missing_packages <- c("CellChat", "NMF")[
      !vapply(c("CellChat", "NMF"), requireNamespace, logical(1), quietly = TRUE)
    ]
    if (length(missing_packages) > 0L) {
      return(list(ready = FALSE, code = "CELLCHAT_PACKAGES_UNAVAILABLE"))
    }
    if (!("RNA" %in% Assays(global_obj))) {
      return(list(ready = FALSE, code = "CELLCHAT_ASSAY_UNAVAILABLE"))
    }
    minimum <- suppressWarnings(as.integer(min_cells_per_group))
    if (length(minimum) != 1L || is.na(minimum) || minimum < 5L || minimum > 200L) {
      return(list(ready = FALSE, code = "CELLCHAT_INPUT_INVALID"))
    }
    eligible <- vapply(mapping$groups, function(group) group$input_cells >= minimum, logical(1))
    if (sum(eligible) < 2L) {
      return(list(ready = FALSE, code = "CELLCHAT_MIN_GROUP_CELLS"))
    }
    normalized <- tryCatch(
      GetAssayData(global_obj, assay = "RNA", layer = "data"),
      error = function(e) NULL
    )
    if (is.null(normalized) || nrow(normalized) < 1L || ncol(normalized) != ncol(global_obj)) {
      return(list(ready = FALSE, code = "CELLCHAT_NORMALIZED_DATA_REQUIRED"))
    }
    return(list(ready = TRUE, group_count = length(mapping$groups)))
  }
  mapping
}

#* Get all unique values (with counts) for a metadata column
#* `by` (optional): another metadata column; each value then carries the most
#* common non-missing `by` value among its cells, so labels already applied to
#* clusters can be shown again, and `label_count`, how many different `by`
#* values its cells carry. An unknown `by` column is ignored.
#* @get /meta-values
function(res, column, by = NULL) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Metadata values"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  parsed_column <- tryCatch(
    public_metadata_column(global_obj, column, "column"),
    error = identity
  )
  if (inherits(parsed_column, "error")) return(public_validation_response(res, parsed_column))
  column <- parsed_column
  vals <- as.character(global_obj@meta.data[[column]])
  counts_tbl <- sort(table(vals), decreasing = TRUE)
  returned_names <- head(names(counts_tbl), MAX_PUBLIC_METADATA_VALUES)
  by_labels <- NULL
  by_counts <- NULL
  if (!is.null(by) && length(by) == 1L && nzchar(by) && !identical(by, column)) {
    by_column <- tryCatch(public_metadata_column(global_obj, by, "by"), error = function(e) NULL)
    if (!is.null(by_column)) {
      by_vals <- as.character(global_obj@meta.data[[by_column]])
      labelled_by <- lapply(returned_names, function(name) {
        by_vals[!is.na(vals) & vals == name & !is.na(by_vals) & nzchar(by_vals)]
      })
      by_labels <- vapply(labelled_by, function(labelled) {
        if (!length(labelled)) return(NA_character_)
        names(sort(table(labelled), decreasing = TRUE))[[1]]
      }, character(1))
      # How many different `by` values a value's cells carry: a sample whose
      # cells span two conditions shows 2.
      by_counts <- vapply(labelled_by, function(labelled) length(unique(labelled)), integer(1))
    }
  }
  list(
    column = column,
    by = if (is.null(by_labels)) NULL else by,
    n_unique = length(counts_tbl),
    returned_count = length(returned_names),
    truncated = length(counts_tbl) > length(returned_names),
    values = lapply(seq_along(returned_names), function(index) {
      row <- list(
        value = bounded_public_labels(returned_names[[index]]),
        count = as.integer(counts_tbl[[returned_names[[index]]]])
      )
      if (!is.null(by_labels) && !is.na(by_labels[[index]])) row$label <- bounded_public_labels(by_labels[[index]])
      if (!is.null(by_counts)) row$label_count <- by_counts[[index]]
      row
    })
  )
}

#* Read column names from a local CSV (for the metadata import UI)
#* @get /csv-columns
function(res, path) {
  path <- validate_path(path, "vault")
  tryCatch({
    if (!file.exists(path)) stop(paste("File not found:", path))
    sep <- if (grepl("\\.tsv$", path, ignore.case = TRUE)) "\t" else ","
    df <- read.table(path, sep = sep, header = TRUE, nrows = 1, check.names = FALSE)
    list(columns = colnames(df))
  }, error = function(e) { res$status <- 500; list(error = paste("CSV read failed:", e$message)) })
}

#* Import metadata from a local CSV and join to the Seurat object by barcode
#* @get /add-metadata
function(res, csv_path, key_column = "barcode", value_columns = "") {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  csv_path <- validate_path(csv_path, "vault")
  tryCatch({
    if (!file.exists(csv_path)) stop(paste("CSV not found:", csv_path))
    sep <- if (grepl("\\.tsv$", csv_path, ignore.case = TRUE)) "\t" else ","
    meta_df <- read.table(csv_path, sep = sep, header = TRUE, stringsAsFactors = FALSE, check.names = FALSE)
    if (!key_column %in% colnames(meta_df)) {
      stop(paste0("Key column '", key_column, "' not in CSV. Columns: ", paste(colnames(meta_df), collapse = ", ")))
    }
    cols_to_add <- if (nchar(trimws(value_columns)) == 0) {
      setdiff(colnames(meta_df), key_column)
    } else {
      trimws(strsplit(value_columns, ",")[[1]])
    }
    missing_cols <- setdiff(cols_to_add, colnames(meta_df))
    if (length(missing_cols) > 0) stop(paste("Columns not found in CSV:", paste(missing_cols, collapse = ", ")))

    rownames(meta_df) <- trimws(as.character(meta_df[[key_column]]))
    cell_barcodes <- colnames(global_obj)
    n_matched <- sum(cell_barcodes %in% rownames(meta_df))

    for (col in cols_to_add) {
      vals <- meta_df[cell_barcodes, col]
      mark_live_session_changed()
      global_obj[[col]] <<- vals
    }
    list(
      message = paste0("Added ", length(cols_to_add), " column(s) to ", n_matched, "/", length(cell_barcodes), " cells."),
      added_columns = cols_to_add,
      n_cells_matched = n_matched,
      live_state = live_session_revision_state()
    )
  }, error = function(e) { res$status <- 500; list(error = paste("Add metadata failed:", e$message)) })
}

#* Add a new metadata column by mapping values from an existing column
#* @post /add-meta-mapping
#* @parser json
function(res, req) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Metadata mapping"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }

  parsed <- tryCatch({
    body <- req$body
    if (!is.list(body) || !is.list(body$mapping)) {
      stop("source_col, new_col, and a named mapping object are required.")
    }
    source_col <- public_metadata_column(global_obj, body$source_col, "source_col")
    new_col <- public_scalar_text(body$new_col, "new_col")
    mapping <- body$mapping
    mapping_names <- names(mapping)
    if (length(mapping) < 1L || length(mapping) > MAX_PUBLIC_MAPPING_ENTRIES
        || is.null(mapping_names) || length(mapping_names) != length(mapping)
        || anyDuplicated(mapping_names)) {
      stop(paste0("mapping must contain 1 to ", MAX_PUBLIC_MAPPING_ENTRIES,
                  " uniquely named entries."))
    }
    safe_names <- vapply(
      mapping_names, public_scalar_text, character(1), name = "mapping key"
    )
    safe_values <- vapply(
      mapping, public_scalar_text, character(1), name = "mapping value"
    )
    names(safe_values) <- safe_names
    # Optional: make the mapped labels the object's active identities so
    # identity-aware views and jobs (UMAP, markers "Current identities",
    # enrichment, CellChat) use them. Requires a complete mapping and a column
    # name that downstream design fields accept.
    set_identity <- isTRUE(body$set_identity)
    if (!is.null(body$set_identity) && !is.logical(body$set_identity)) {
      stop("set_identity must be true or false.")
    }
    if (new_col %in% PROTECTED_MAPPING_COLUMNS) {
      stop(paste0("Choose a new column name; '", new_col, "' holds computed values."))
    }
    if (set_identity && !grepl("^[A-Za-z][A-Za-z0-9_.-]{0,63}$", new_col)) {
      stop("Choose a column name that starts with a letter and uses only letters, numbers, '.', '_' or '-' (64 characters at most).")
    }
    list(source_col = source_col, new_col = new_col, mapping = safe_values, set_identity = set_identity)
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))

  source_col <- parsed$source_col
  new_col <- parsed$new_col
  mapping <- parsed$mapping

  if (parsed$set_identity) {
    source_vals <- as.character(global_obj@meta.data[[source_col]])
    unmapped <- setdiff(unique(source_vals[!is.na(source_vals)]), names(mapping))
    if (any(is.na(source_vals)) || length(unmapped) > 0) {
      return(public_validation_response(res, simpleError(paste0(
        "Add a label for every ", source_col, " value before making it the active identity. Missing: ",
        paste(head(bounded_public_labels(unmapped), 10L), collapse = ", ")
      ))))
    }
  }

  tryCatch({
    source_vals <- as.character(global_obj@meta.data[[source_col]])
    mapped_vals <- unname(mapping[match(source_vals, names(mapping))])
    mark_live_session_changed()
    global_obj[[new_col]] <<- mapped_vals
    identity_levels <- NULL
    if (parsed$set_identity) {
      # Keep the researcher's label order (first appearance in the mapping).
      identity_levels <- unique(unname(mapping[names(mapping) %in% source_vals]))
      identities <- factor(mapped_vals, levels = identity_levels)
      names(identities) <- colnames(global_obj)
      Idents(global_obj) <<- identities
    }

    list(
      message = paste0("Successfully added new metadata column: ", new_col),
      mapped_cells = sum(!is.na(mapped_vals)),
      active_identity = if (parsed$set_identity) new_col else NULL,
      identity_levels = if (is.null(identity_levels)) NULL else as.list(bounded_public_labels(identity_levels)),
      live_state = live_session_revision_state()
    )
  }, error = function(e) { res$status <- 500; list(error = paste("Add meta mapping failed:", e$message)) })
}


# Spots whose tissue position lies inside the polygon (ray casting; points on
# an edge may fall either side).
points_in_polygon <- function(px, py, x, y) {
  inside <- logical(length(px))
  n <- length(x)
  j <- n
  for (i in seq_len(n)) {
    crosses <- ((y[i] > py) != (y[j] > py)) &
      (px < (x[j] - x[i]) * (py - y[i]) / (y[j] - y[i]) + x[i])
    inside <- xor(inside, crosses)
    j <- i
  }
  inside
}

# The most recent region labelling, kept so the person can undo it while the
# column still holds exactly what that save wrote.
last_region_edit <- NULL

region_edit_undoable <- function(edit, cells, current) {
  !is.null(edit) && !is.null(current) && identical(edit$cells, cells) &&
    identical(as.character(current), edit$after)
}

#* Label the spots inside a region drawn on the tissue map
#* @post /add-region
#* @parser json
function(res, req) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(public_compute_admission(global_obj, "Tissue region"), error = identity)
  if (inherits(admission, "error")) return(public_compute_admission_response(res, admission))
  parsed <- tryCatch({
    body <- req$body
    if (!is.list(body)) stop("column, label, x and y are required.")
    column <- public_scalar_text(body$column, "column")
    if (!grepl("^[A-Za-z][A-Za-z0-9_.-]{0,63}$", column)) {
      stop("Choose a column name that starts with a letter and uses only letters, numbers, '.', '_' or '-' (64 characters at most).")
    }
    meta <- global_obj@meta.data
    if (column %in% c(PROTECTED_MAPPING_COLUMNS, "sample", "orig.ident", "ident") ||
        (column %in% colnames(meta) && is.numeric(meta[[column]]))) {
      stop(paste0("Choose a new column name; '", column, "' holds other values."))
    }
    label <- public_scalar_text(body$label, "label")
    x <- suppressWarnings(as.numeric(unlist(body$x)))
    y <- suppressWarnings(as.numeric(unlist(body$y)))
    if (length(x) < 3L || length(x) != length(y) || length(x) > 5000L || any(!is.finite(c(x, y)))) {
      stop("Draw a region with 3 to 5000 points.")
    }
    image <- if (is.character(body$image) && length(body$image) == 1L && nzchar(body$image)) body$image else NULL
    if (!is.null(image) && !image %in% Images(global_obj)) stop("Choose one of this analysis's sections.")
    list(column = column, label = label, x = x, y = y, image = image)
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))
  tissue <- tissue_embedding(global_obj, parsed$image)
  if (is.null(tissue)) return(public_validation_response(res, simpleError("This analysis has no tissue image.")))
  tryCatch({
    inside <- points_in_polygon(tissue[, 1L], tissue[, 2L], parsed$x, parsed$y)
    if (!any(inside)) stop("The region contains no spots. Draw around the spots to label.")
    existing <- global_obj@meta.data[[parsed$column]]
    values <- if (is.null(existing)) rep("Outside", ncol(global_obj)) else as.character(existing)
    values[is.na(values)] <- "Outside"
    names(values) <- colnames(global_obj)
    values[rownames(tissue)[inside]] <- parsed$label
    mark_live_session_changed()
    global_obj[[parsed$column]] <<- unname(values)
    last_region_edit <<- list(column = parsed$column, label = parsed$label, previous = existing,
                              after = unname(values), cells = colnames(global_obj))
    list(
      message = paste0("Labelled ", sum(inside), " spots as ", parsed$label, " in ", parsed$column, "."),
      column = parsed$column,
      region_spots = sum(inside),
      groups = as.list(bounded_public_labels(unique(unname(values)))),
      live_state = live_session_revision_state()
    )
  }, error = function(e) public_validation_response(res, e))
}


#* Undo the most recent tissue region label
#* @post /undo-region
#* @parser json
function(res, req) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(public_compute_admission(global_obj, "Tissue region"), error = identity)
  if (inherits(admission, "error")) return(public_compute_admission_response(res, admission))
  edit <- last_region_edit
  current <- if (is.null(edit)) NULL else global_obj@meta.data[[edit$column]]
  if (!region_edit_undoable(edit, colnames(global_obj), current)) {
    return(public_validation_response(res, simpleError("There is no region to undo.")))
  }
  tryCatch({
    mark_live_session_changed()
    global_obj[[edit$column]] <<- if (is.null(edit$previous)) NULL else edit$previous
    last_region_edit <<- NULL
    remaining <- global_obj@meta.data[[edit$column]]
    list(
      message = paste0("Removed region ", edit$label, " from ", edit$column, "."),
      column = edit$column,
      column_removed = is.null(remaining),
      groups = if (is.null(remaining)) list() else as.list(bounded_public_labels(unique(as.character(remaining)))),
      live_state = live_session_revision_state()
    )
  }, error = function(e) public_validation_response(res, e))
}


#* Subset the Seurat object by a metadata column and selected values
#* @post /subset
#* @parser json
function(res, req) {
  body <- req$body
  column <- body$column
  values <- body$values
  new_name <- if (!is.null(body$new_name)) body$new_name else "Subset"
  path <- body$path

  if (is.null(global_obj)) return(list(error = "No object loaded"))
  tryCatch({
    if (!column %in% colnames(global_obj@meta.data)) stop(paste("Column not found:", column))
    vals_vec <- trimws(strsplit(values, ",")[[1]])
    cell_meta_char <- as.character(global_obj@meta.data[[column]])
    cells_keep <- rownames(global_obj@meta.data)[cell_meta_char %in% vals_vec]
    if (length(cells_keep) == 0) stop("No cells match the specified criteria.")

    # Standard Seurat practice: retain raw counts + QC meta.data, reset processed slots
    sub_obj <- subset(global_obj, cells = cells_keep)
    
    # Bundle as list for persistence
    bundle <- list(global = sub_obj, raw = sub_obj)
    
    # Update active memory immediately to ensure R is in sync with the UI's new target
    mark_live_session_changed()
    global_obj <<- sub_obj
    mark_live_session_changed()
    raw_obj    <<- sub_obj

    if (!is.null(path) && path != "") {
      # Non-destructive mode: Save child to disk
      safe_path <- validate_path(path, "vault")
      saveRDS(bundle, safe_path)
    }

    make_provenance(
      result = list(
        message = paste0("Subset: ", length(cells_keep), " cells retained (", column,
                         " \u2208 {", paste(vals_vec, collapse = ", "), "})."),
        cells = ncol(global_obj),
        features = nrow(global_obj),
        genes = nrow(global_obj),
        # Density not recomputed to save time; marked as unknown
        source = "subset",
        subset_column = column,
        subset_values = vals_vec
      ),
      script_text = paste0(
        "cells.keep <- rownames(obj@meta.data)[obj@meta.data[['", column, "']] %in% c(",
        paste0("'", vals_vec, "'", collapse = ", "), ")]\n",
        "obj <- subset(obj, cells = cells.keep)"
      ),
      operation = "subset",
      parameters = list(column = column, values = vals_vec, new_name = new_name)
    )
  }, error = function(e) { res$status <- 500; list(error = paste("Subset failed:", e$message)) })
}

# ── Session Persistence ────────────────────────────────────────────────────────
# Save global_obj as an RDS file so the next app session can restore it without
# re-running the pipeline. A companion JSON stores the original session ID so
# the SQLite result cache (UMAP coords, PCA variance, etc.) remains valid.

#* Save current Seurat object to a local RDS file
#* @post /save-session
#* @parser json
function(res, req) {
  path <- req$body$path
  if (is.null(global_obj)) return(list(error = "No object to save"))
  tryCatch({
    safe_path <- validate_path(path, "vault")
    dir.create(dirname(safe_path), recursive = TRUE, showWarnings = FALSE)
    # Save as a list to preserve the raw checkpoint within a single file
    bundle <- list(global = global_obj, raw = raw_obj)
    saveRDS(bundle, file = safe_path)
    # Companion metadata: session ID + basic stats (used on restore)
    meta <- list(
      session_id = r_session_id,
      cells      = ncol(global_obj),
      features   = nrow(global_obj),
      reductions = names(global_obj@reductions),
      saved_at   = format(Sys.time(), "%Y-%m-%dT%H:%M:%S%z")
    )
    meta_path <- paste0(sub("\\.rds$", "", safe_path, ignore.case = TRUE), ".meta.json")
    writeLines(jsonlite::toJSON(meta, auto_unbox = TRUE), con = meta_path)
    list(success = TRUE, path = safe_path, cells = ncol(global_obj))
  }, error = function(e) { res$status <- 500; list(error = paste("Save-session failed:", e$message)) })
}

#* Check whether a session RDS file exists
#* @post /check-session
#* @parser json
function(res, req) {
  path <- req$body$path
  tryCatch({
    safe_path <- validate_path(path, "vault")
    list(exists = file.exists(safe_path), path = safe_path)
  }, error = function(e) { res$status <- 500; list(error = paste("Check-session failed:", e$message)) })
}

#* Restore global_obj from a saved session RDS
#* @post /restore-session
#* @parser json
function(res, req) {
  path <- req$body$path
  tryCatch({
    if (!identical(Sys.getenv("ALLOW_TRUSTED_RDS_LOAD"), "true")) {
      res$status <- 403
      return(list(error = "RDS loading is disabled. Set ALLOW_TRUSTED_RDS_LOAD=true only for trusted local/dev inputs."))
    }
    safe_path <- validate_path(path, "vault")
    if (!file.exists(safe_path)) stop(paste("Session file not found:", safe_path))
    bundle <- readRDS(safe_path)
    
    if (inherits(bundle, "Seurat")) {
      # Legacy support: if file is just a Seurat object, use it for both
      mark_live_session_changed()
      global_obj <<- bundle
      mark_live_session_changed()
      raw_obj <<- bundle
    } else if (is.list(bundle) && "global" %in% names(bundle)) {
      mark_live_session_changed()
      global_obj <<- bundle$global
      mark_live_session_changed()
      raw_obj <<- if ("raw" %in% names(bundle)) bundle$raw else bundle$global
    } else {
      stop("File format not recognized (expected Seurat object or Vault bundle)")
    }

    # Restore original session ID so the frontend's SQLite cache keys still match
    meta_path <- paste0(sub("\\.rds$", "", safe_path, ignore.case = TRUE), ".meta.json")
    restored_session_id <- r_session_id   # fallback to current
    if (file.exists(meta_path)) {
      tryCatch({
        meta <- jsonlite::fromJSON(paste(readLines(meta_path, warn = FALSE), collapse = ""))
        if (!is.null(meta$session_id) && nchar(meta$session_id) > 0) {
          r_session_id <<- meta$session_id
          restored_session_id <- meta$session_id
        }
      }, error = function(e) invisible(NULL))
    }

    list(
      success      = TRUE,
      session_id   = restored_session_id,
      cells        = ncol(global_obj),
      features     = nrow(global_obj),
      reductions   = names(global_obj@reductions),
      n_meta_cols  = ncol(global_obj@meta.data)
    )
  }, error = function(e) { res$status <- 500; list(error = paste("Restore-session failed:", e$message)) })
}

#* Delete a session RDS file and its metadata
#* @post /delete-session
#* @parser json
function(res, req) {
  path <- req$body$path
  tryCatch({
    safe_path <- validate_path(path, "vault")
    if (file.exists(safe_path)) file.remove(safe_path)
    meta_path <- paste0(sub("\\.rds$", "", safe_path, ignore.case = TRUE), ".meta.json")
    if (file.exists(meta_path)) file.remove(meta_path)
    list(success = TRUE, path = safe_path)
  }, error = function(e) { res$status <- 500; list(error = paste("Delete-session failed:", e$message)) })
}
# ──────────────────────────────────────────────────────────────────────────────

#* Perform Quality Control (percent.mt, filtering)
#* @post /qc
#* @parser json
function(res, req) {
  body <- req$body
  if (is.null(global_obj)) return(list(error = "No object loaded"))

  # Use raw_obj as the base if available, otherwise fallback to global_obj
  target_base <- if (!is.null(raw_obj)) raw_obj else global_obj
  admission <- tryCatch(
    public_compute_admission(target_base, "Quality control"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  parsed <- tryCatch({
    if (!is.list(body)) stop("QC parameters are required.")
    mt_limit <- public_bounded_number(body$mt_threshold, "mt_threshold", 0, 100)
    feat_min <- public_bounded_integer(
      body$min_features, "min_features", 0, MAX_PUBLIC_SYNC_FEATURES
    )
    feat_max <- public_bounded_integer(
      body$max_features, "max_features", 0, MAX_PUBLIC_SYNC_FEATURES
    )
    count_min <- public_bounded_number(body$min_counts, "min_counts", 0, 1e12)
    if (feat_max > 0 && feat_max <= feat_min) {
      stop("max_features must be 0 (no limit) or greater than min_features.")
    }
    list(
      mt_limit = mt_limit,
      feat_min = feat_min,
      feat_max = if (feat_max == 0) 1e9 else feat_max,
      count_min = count_min
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))

  mt_limit <- parsed$mt_limit
  feat_min <- parsed$feat_min
  feat_max <- parsed$feat_max
  count_min <- parsed$count_min

  # Ensure percent.mt exists in baseline
  if (!"percent.mt" %in% colnames(target_base@meta.data)) {
    target_base[["percent.mt"]] <- PercentageFeatureSet(target_base, pattern = "^[Mm][Tt]-")
  }
  
  # Calculate removal reasons for the summary cards
  raw_mt       <- target_base$percent.mt
  raw_features <- target_base$nFeature_RNA
  raw_counts   <- target_base$nCount_RNA
  
  removed_mt_count      <- sum(raw_mt >= mt_limit, na.rm = TRUE)
  removed_feature_count <- sum(
    raw_features <= feat_min | (feat_max < 1e9 & raw_features >= feat_max),
    na.rm = TRUE
  )
  removed_count_count   <- sum(raw_counts <= count_min, na.rm = TRUE)
  
  keep_cells <- !is.na(raw_features) & !is.na(raw_mt) & !is.na(raw_counts) &
                raw_features > feat_min &
                raw_features < feat_max &
                raw_mt < mt_limit &
                raw_counts > count_min

  # Same floor as the pipeline: later steps cannot run on one or two cells.
  if (sum(keep_cells) < 3) {
    return(public_validation_response(res, simpleError(sprintf(
      "These limits keep %d of %d cells. Loosen them (for example a higher mitochondrial limit) and filter again.",
      sum(keep_cells), length(keep_cells)
    ))))
  }
  tryCatch({
    temp_obj <- target_base[, keep_cells, drop = FALSE]
    if (is.null(temp_obj@misc$cairn_pipeline)) temp_obj@misc$cairn_pipeline <- list()
    temp_obj@misc$cairn_pipeline$qc <- TRUE
    mark_live_session_changed()
    global_obj <<- temp_obj
  }, error = function(e) {
    stop("QC Filter Error: Likely no cells matched these thresholds. (", e$message, ")")
  })
  
  cells_after <- ncol(global_obj)
  
  make_provenance(
    result = list(
      message = "QC metrics calculated and cells filtered.",
      pre_filter_cells = ncol(target_base),
      post_filter_cells = cells_after,
      removed_mt = removed_mt_count,
      removed_features = removed_feature_count,
      removed_counts = removed_count_count,
      removed_doublets = 0,
      median_mt = round(median(global_obj$percent.mt), 2)
    ),
    # The filter reads percent.mt, so the recorded code must compute it the
    # same way this handler does when the loaded object lacks it.
    script_text = paste0(
      "if (!\"percent.mt\" %in% colnames(obj[[]])) obj[[\"percent.mt\"]] <- PercentageFeatureSet(obj, pattern = \"^[Mm][Tt]-\")\n",
      "obj <- subset(obj, subset = nFeature_RNA > ", feat_min, " & nFeature_RNA < ", feat_max, " & percent.mt < ", mt_limit, " & nCount_RNA > ", count_min, ")"
    ),
    operation = "quality-control",
    parameters = list(
      mt_threshold = mt_limit, 
      min_features = feat_min, 
      max_features = feat_max, 
      min_counts = count_min,
      summary = list(
        message = "QC metrics calculated and cells filtered.",
        pre_filter_cells = ncol(target_base),
        post_filter_cells = cells_after,
        removed_mt = removed_mt_count,
        removed_features = removed_feature_count,
        removed_counts = removed_count_count,
        removed_doublets = 0,
        median_mt = round(median(global_obj$percent.mt), 2)
      )
    )
  )
}

# ──────────────────────────────────────────────────────────────────
# PIPELINE STEP 2: Normalization
# ──────────────────────────────────────────────────────────────────

#* Normalize data and find variable features
#* @get /normalize
function(res, method = "LogNormalize", scale_factor = 10000, nfeatures = 2000,
         vars_to_regress = "") {
  if (is.null(global_obj)) return(list(error = "No object"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Normalization"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  parsed <- tryCatch({
    list(
      method = public_choice(method, "method", c("LogNormalize", "SCTransform")),
      scale_factor = public_bounded_integer(
        scale_factor, "scale_factor", 1, MAX_NORMALIZE_SCALE_FACTOR
      ),
      nfeatures = public_bounded_integer(nfeatures, "nfeatures", 1, MAX_VARIABLE_FEATURES),
      vars_to_regress = public_csv_parameter_list(
        vars_to_regress, "vars_to_regress", MAX_REGRESSION_VARIABLES
      )
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))
  method <- parsed$method
  scale_factor <- parsed$scale_factor
  nfeatures <- parsed$nfeatures
  vars_to_regress <- parsed$vars_to_regress
  dense_feature_count <- if (method == "SCTransform") {
    admission$n_features
  } else if (length(vars_to_regress) > 0) {
    min(nfeatures, admission$n_features)
  } else {
    NULL
  }
  if (!is.null(dense_feature_count)) {
    dense_admission <- tryCatch(
      public_dense_allocation_admission(
        admission, dense_feature_count, paste0(method, " normalization")
      ),
      error = identity
    )
    if (inherits(dense_admission, "error")) {
      return(public_compute_admission_response(res, dense_admission))
    }
  }
  missing_regressors <- setdiff(vars_to_regress, colnames(global_obj@meta.data))
  if (length(missing_regressors) > 0) {
    res$status <- 400
    return(list(error = paste0(
      "vars_to_regress contains unknown metadata columns: ",
      paste(missing_regressors, collapse = ", "), "."
    )))
  }
  regressors_literal <- paste(
    vapply(vars_to_regress, encodeString, character(1), quote = '"'),
    collapse = ", "
  )
  regressors_script <- if (length(vars_to_regress) > 0) {
    paste0("c(", regressors_literal, ")")
  } else {
    "NULL"
  }

  if (method == "SCTransform") {
    script <- paste0(
      "# SCTransform normalization\n",
      "obj <- SCTransform(obj, vars.to.regress = ", regressors_script, ", verbose = FALSE)\n"
    )
    mark_live_session_changed()
    global_obj <<- SCTransform(
      global_obj,
      vars.to.regress = if (length(vars_to_regress) > 0) vars_to_regress else NULL,
      verbose = FALSE
    )
  } else {
    script <- paste0(
      "# Log-normalize data\n",
      "obj <- NormalizeData(obj, normalization.method = '", method, "', scale.factor = ", scale_factor, ")\n",
      "# Identify highly variable features\n",
      "obj <- FindVariableFeatures(obj, selection.method = 'vst', nfeatures = ", nfeatures, ")\n",
      if (length(vars_to_regress) > 0) {
        paste0(
          "# Regress bounded metadata covariates on variable features\n",
          "obj <- ScaleData(obj, features = VariableFeatures(obj), vars.to.regress = ",
          regressors_script, ", verbose = FALSE)\n"
        )
      } else {
        ""
      }
    )
    mark_live_session_changed()
    global_obj <<- NormalizeData(global_obj, normalization.method = method, scale.factor = scale_factor)
    mark_live_session_changed()
    global_obj <<- FindVariableFeatures(global_obj, selection.method = "vst", nfeatures = nfeatures)
    if (length(vars_to_regress) > 0) {
      mark_live_session_changed()
      global_obj <<- ScaleData(
        global_obj,
        features = VariableFeatures(global_obj),
        vars.to.regress = vars_to_regress,
        verbose = FALSE
      )
    }
  }

  make_provenance(
    result = list(
      message = paste0("Normalization complete (", method, "). ", nfeatures, " variable features identified."),
      method = method,
      scale_factor = scale_factor,
      n_variable_features = length(VariableFeatures(global_obj))
    ),
    script_text = script,
    operation = "normalize",
    parameters = list(
      method = method,
      scale_factor = scale_factor,
      nfeatures = nfeatures,
      vars_to_regress = vars_to_regress
    )
  )
}

# ──────────────────────────────────────────────────────────────────
# PIPELINE STEP 2.5: Batch Integration (Optional)
# ──────────────────────────────────────────────────────────────────

#* Batch integration using Harmony or Seurat CCA
#* @get /integrate
function(res, method = "harmony", batch_col = "orig.ident", seed = "") {
  if (is.null(global_obj)) return(list(error = "No object loaded. Please run Normalization first."))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Batch integration"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  parsed <- tryCatch({
    parsed_method <- public_choice(
      tolower(public_scalar_text(method, "method")),
      "method",
      c("harmony", "cca")
    )
    parsed_batch_col <- public_metadata_column(global_obj, batch_col, "batch_col")
    raw_batch_values <- as.character(global_obj@meta.data[[parsed_batch_col]])
    if (any(is.na(raw_batch_values)) || any(!nzchar(trimws(raw_batch_values)))
        || any(nchar(raw_batch_values, type = "chars") > MAX_PUBLIC_LABEL_CHARS)
        || any(grepl("[[:cntrl:]]", raw_batch_values))) {
      stop("batch_col contains missing, empty, control-character, or overlong labels.")
    }
    observed_batches <- unique(raw_batch_values)
    if (length(observed_batches) < 2L || length(observed_batches) > MAX_PUBLIC_BATCHES) {
      stop(paste0("batch_col must contain 2 to ", MAX_PUBLIC_BATCHES,
                  " observed batches."))
    }
    parsed_seed <- public_optional_seed(seed)
    list(
      method = parsed_method,
      batch_col = parsed_batch_col,
      batch_vals = observed_batches,
      seed = if (is.null(parsed_seed)) sample.int(100000L, 1L) else parsed_seed
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))

  method <- parsed$method
  batch_col <- parsed$batch_col
  batch_vals <- parsed$batch_vals
  used_seed <- parsed$seed
  pca_features <- character()
  pca_components <- 50L
  if (method == "harmony" && !"pca" %in% names(global_obj@reductions)) {
    pca_features <- head(
      intersect(as.character(VariableFeatures(global_obj)), rownames(global_obj)),
      MAX_PUBLIC_PCA_FEATURES
    )
    pca_components <- min(50L, length(pca_features) - 1L, admission$n_cells - 1L)
    if (length(pca_features) < 2L || pca_components < 2L) {
      res$status <- 400
      return(list(error = "Harmony integration requires normalized variable features and at least 3 cells."))
    }
    dense_admission <- tryCatch(
      public_dense_allocation_admission(
        admission, length(pca_features), "Harmony PCA preparation"
      ),
      error = identity
    )
    if (inherits(dense_admission, "error")) {
      return(public_compute_admission_response(res, dense_admission))
    }
  } else if (method == "cca") {
    integration_feature_count <- min(2000L, admission$n_features)
    dense_admission <- tryCatch(
      public_dense_allocation_admission(
        admission, integration_feature_count, "CCA integration"
      ),
      error = identity
    )
    if (inherits(dense_admission, "error")) {
      return(public_compute_admission_response(res, dense_admission))
    }
  }

  tryCatch({
    if (method == "harmony") {
      # ── Harmony Integration ─────────────────────────────────────────
      if (!requireNamespace("harmony", quietly = TRUE)) {
        return(list(error = paste0(
          "The 'harmony' package is required for Harmony integration.\n",
          "Install with: install.packages('harmony')"
        )))
      }
      library(harmony)

      # Ensure PCA exists; compute it if missing
      if (!"pca" %in% names(global_obj@reductions)) {
        cat("[Integrate] PCA not found — running ScaleData + RunPCA before Harmony...\n")
        mark_live_session_changed()
        global_obj <<- ScaleData(global_obj, features = pca_features, verbose = FALSE)
        set.seed(used_seed)
        mark_live_session_changed()
        global_obj <<- RunPCA(global_obj, features = pca_features,
                               npcs = pca_components, seed.use = used_seed, verbose = FALSE)
      }

      cat("[Integrate] Running Harmony on batch column '", batch_col, "'...\n")
      set.seed(used_seed)
      mark_live_session_changed()
      global_obj <<- RunHarmony(global_obj, group.by.vars = batch_col, reduction = "pca",
                                 reduction.save = "harmony", verbose = FALSE)

      script_text <- paste0(
        "library(harmony)\n",
        "# Ensure PCA is computed\n",
        "obj <- ScaleData(obj, features = rownames(obj))\n",
        "obj <- RunPCA(obj, features = VariableFeatures(obj), npcs = 50, seed.use = ", used_seed, ")\n",
        "# Run Harmony integration\n",
        "set.seed(", used_seed, ")\n",
        "obj <- RunHarmony(obj, group.by.vars = '", batch_col, "', reduction = 'pca', reduction.save = 'harmony')\n"
      )

      make_provenance(
        result = list(
          message   = paste0("Harmony integration complete on batch column '", batch_col, "' (",
                              length(batch_vals), " batches: ", paste(batch_vals, collapse = ", "), ")."),
          method    = "harmony",
          batch_col = batch_col,
          batches   = as.list(batch_vals),
          reduction = "harmony",
          n_cells   = ncol(global_obj)
        ),
        script_text   = script_text,
        operation     = "integrate",
        packages_used = c("Seurat", "harmony"),
        parameters    = list(method = "harmony", batch_col = batch_col, seed = used_seed)
      )

    } else if (method == "cca") {
      # ── CCA Integration ─────────────────────────────────────────────
      cat("[Integrate] Running Seurat CCA integration on batch column '", batch_col, "'...\n")

      # Split object by batch
      obj_list <- SplitObject(global_obj, split.by = batch_col)
      cat("[Integrate] Split into", length(obj_list), "objects.\n")

      # Normalize and find variable features per batch
      obj_list <- lapply(obj_list, function(obj) {
        obj <- NormalizeData(obj, verbose = FALSE)
        obj <- FindVariableFeatures(obj, selection.method = "vst", nfeatures = 2000, verbose = FALSE)
        obj
      })

      # Select integration features and find anchors
      features <- SelectIntegrationFeatures(
        object.list = obj_list, nfeatures = integration_feature_count
      )
      anchors  <- FindIntegrationAnchors(object.list = obj_list, anchor.features = features, verbose = FALSE)

      # Integrate data
      mark_live_session_changed()
      global_obj <<- IntegrateData(anchorset = anchors, verbose = FALSE)

      # Switch to integrated assay and re-run scaling + PCA
      mark_live_session_changed()
      DefaultAssay(global_obj) <<- "integrated"
      integrated_pca_features <- head(rownames(global_obj), integration_feature_count)
      mark_live_session_changed()
      global_obj <<- ScaleData(
        global_obj, features = integrated_pca_features, verbose = FALSE
      )
      set.seed(used_seed)
      integrated_pcs <- min(
        50L, length(integrated_pca_features) - 1L, ncol(global_obj) - 1L
      )
      if (integrated_pcs < 2L) stop("Insufficient integrated cells/features for PCA.")
      mark_live_session_changed()
      global_obj <<- RunPCA(
        global_obj, features = integrated_pca_features, npcs = integrated_pcs,
        seed.use = used_seed, verbose = FALSE
      )

      script_text <- paste0(
        "# Seurat CCA Integration\n",
        "obj_list <- SplitObject(obj, split.by = '", batch_col, "')\n",
        "obj_list <- lapply(obj_list, function(x) {\n",
        "  x <- NormalizeData(x)\n",
        "  x <- FindVariableFeatures(x, selection.method = 'vst', nfeatures = 2000)\n",
        "})\n",
        "features <- SelectIntegrationFeatures(object.list = obj_list)\n",
        "anchors  <- FindIntegrationAnchors(object.list = obj_list, anchor.features = features)\n",
        "obj <- IntegrateData(anchorset = anchors)\n",
        "DefaultAssay(obj) <- 'integrated'\n",
        "obj <- ScaleData(obj)\n",
        "obj <- RunPCA(obj, npcs = 50, seed.use = ", used_seed, ")\n"
      )

      make_provenance(
        result = list(
          message   = paste0("CCA integration complete on batch column '", batch_col, "' (",
                              length(batch_vals), " batches: ", paste(batch_vals, collapse = ", "), ")."),
          method    = "cca",
          batch_col = batch_col,
          batches   = as.list(batch_vals),
          reduction = "pca",  # CCA uses pca on integrated assay
          n_cells   = ncol(global_obj)
        ),
        script_text   = script_text,
        operation     = "integrate",
        packages_used = c("Seurat"),
        parameters    = list(method = "cca", batch_col = batch_col, seed = used_seed)
      )

    } else {
      list(error = paste0("Unknown integration method: '", method, "'. Use 'harmony' or 'cca'."))
    }
  }, error = function(e) { res$status <- 500; list(error = paste("Integration failed:", e$message))
  })
}

# ──────────────────────────────────────────────────────────────────
# PIPELINE STEP 3: PCA
# ──────────────────────────────────────────────────────────────────

#* Run PCA on scaled data
#* @get /pca
function(res, npcs = 50, seed = "") {
  if (is.null(global_obj)) return(list(error="No object"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "PCA"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  parsed <- tryCatch({
    requested_npcs <- public_bounded_integer(npcs, "npcs", 2, MAX_REDUCTION_DIMS)
    parsed_seed <- public_optional_seed(seed)
    list(
      npcs = min(requested_npcs, admission$n_cells - 1L, admission$n_features - 1L),
      seed = if (is.null(parsed_seed)) sample.int(100000L, 1L) else parsed_seed
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))
  npcs <- parsed$npcs
  used_seed <- parsed$seed
  if (npcs < 2L) {
    res$status <- 400
    return(list(error = "PCA requires at least 3 cells and 3 features."))
  }
  pca_features <- head(
    intersect(as.character(VariableFeatures(global_obj)), rownames(global_obj)),
    MAX_PUBLIC_PCA_FEATURES
  )
  if (length(pca_features) < 2L) {
    res$status <- 400
    return(list(error = "PCA requires normalized variable features. Run normalization first."))
  }
  npcs <- min(npcs, length(pca_features) - 1L)
  if (npcs < 2L) {
    res$status <- 400
    return(list(error = "PCA requires at least 3 variable features."))
  }
  dense_admission <- tryCatch(
    public_dense_allocation_admission(admission, length(pca_features), "PCA scaling"),
    error = identity
  )
  if (inherits(dense_admission, "error")) {
    return(public_compute_admission_response(res, dense_admission))
  }

  script <- paste0(
    "# Set seed for reproducibility\n",
    "set.seed(", used_seed, ")\n",
    "# Scale only the bounded variable-feature set\n",
    "pca.features <- head(VariableFeatures(obj), ", length(pca_features), ")\n",
    "obj <- ScaleData(obj, features = pca.features)\n",
    "# Run PCA\n",
    "obj <- RunPCA(obj, features = pca.features, npcs = ", npcs,
    ", seed.use = ", used_seed, ")\n"
  )
  
  tryCatch({
    mark_live_session_changed()
    global_obj <<- ScaleData(global_obj, features = pca_features, verbose = FALSE)
    set.seed(used_seed)
    mark_live_session_changed()
    global_obj <<- RunPCA(
      global_obj, features = pca_features, npcs = npcs,
      seed.use = used_seed, verbose = FALSE
    )

    # Extract true standard deviations safely
    actual_pcs <- length(global_obj[["pca"]]@stdev)
    stdevs <- global_obj[["pca"]]@stdev[1:min(npcs, actual_pcs)]
    
    # Extract top 5 positive and top 5 negative gene loadings for top 5 PCs safely
    ld <- Loadings(global_obj, "pca")
    loadings <- list()
    for (i in 1:min(5, actual_pcs)) {
      pc_name <- paste0("PC_", i)
      srt_pos <- sort(ld[, pc_name], decreasing=TRUE)
      srt_neg <- sort(ld[, pc_name], decreasing=FALSE)
      top_genes <- c(head(names(srt_pos), 5L), head(names(srt_neg), 5L))
      loadings[[paste0("PC", i)]] <- bounded_public_labels(top_genes, MAX_PUBLIC_GENE_NAME_CHARS)
    }

    make_provenance(
      result = list(
        message = paste0("PCA completed with ", npcs, " components."),
        npcs = npcs,
        stdevs = stdevs,
        gene_loadings = loadings
      ),
      script_text = script,
      operation = "pca",
      parameters = list(npcs = npcs, seed = used_seed)
    )
  }, error = function(e) { res$status <- 500; list(error = paste("PCA failed:", e$message))
  })
}

# ──────────────────────────────────────────────────────────────────
# PIPELINE STEP 4: Clustering
# ──────────────────────────────────────────────────────────────────

# Return only scientific settings, never a command environment or host paths.
restored_reduction_settings <- function(object, reduction) {
  prefix <- if (identical(reduction, "pca")) "^RunPCA\\." else "^RunUMAP\\."
  commands <- grep(prefix, names(object@commands), value = TRUE)
  if (!identical(reduction, "pca")) {
    # 2D and 3D UMAP runs log under one command name; report settings only
    # from a run that wrote this reduction.
    commands <- Filter(function(name) {
      written <- tryCatch(object@commands[[name]]@params$reduction.name, error = function(e) NULL)
      identical(if (is.null(written)) "umap" else as.character(written), reduction)
    }, commands)
  }
  if (!length(commands)) return(list())
  params <- tryCatch(object@commands[[tail(commands, 1L)]]@params, error = function(e) list())
  scalar <- function(name) {
    value <- params[[name]]
    if (!is.numeric(value) || length(value) != 1L || !is.finite(value)) return(NULL)
    as.numeric(value)
  }
  if (identical(reduction, "pca")) {
    return(Filter(Negate(is.null), list(npcs = scalar("npcs"), seed = scalar("seed.use"))))
  }
  dims <- params$dims
  dims_used <- if (is.numeric(dims) && length(dims) && all(is.finite(dims))) length(dims) else NULL
  input_reduction <- if (is.character(params$reduction) && length(params$reduction) == 1L &&
                         params$reduction %in% c("pca", "harmony")) params$reduction else NULL
  Filter(Negate(is.null), list(
    dims = dims_used, input_reduction = input_reduction,
    n_components = scalar("n.components"), n_neighbors = scalar("n.neighbors"),
    min_dist = scalar("min.dist"), seed = scalar("seed.use")
  ))
}

# Spot positions on the first tissue image as a two-column embedding: image
# column across, image row down (the viewer reverses the y axis). VisiumV1
# reports imagerow/imagecol; VisiumV2 reports x (row) and y (column).
# Genes whose expression is spatially autocorrelated: Moran's I on a
# row-standardised k-nearest-neighbour graph built within each section (spots
# in different sections are never neighbours). Scored for the variable
# features in chunks so memory stays bounded on Visium HD. I near 0 means no
# spatial pattern; higher means neighbouring spots look alike.
# Each spot's k nearest spots on its own section's tissue image, as index
# pairs into colnames(obj). Spots in different sections are never neighbours.
spatial_neighbour_pairs <- function(obj, k = 6L) {
  cells <- colnames(obj)
  index_of <- setNames(seq_along(cells), cells)
  rows <- integer(0); cols <- integer(0)
  for (image in Images(obj)) {
    emb <- tissue_embedding(obj, image)
    if (is.null(emb) || nrow(emb) <= k) next
    nn <- RANN::nn2(emb, k = k + 1L)$nn.idx[, -1L, drop = FALSE]
    from <- index_of[rownames(emb)]
    rows <- c(rows, rep(from, times = k))
    cols <- c(cols, from[as.vector(nn)])
  }
  if (!length(rows)) return(NULL)
  list(from = unname(rows), to = unname(cols), n = length(cells))
}

# How often spots of each cluster neighbour spots of each other cluster,
# against cluster labels shuffled within each section: z > 0 means the two
# clusters touch more than chance (adjacent tissue regions), z < 0 less.
spatial_neighbourhood_enrichment <- function(obj, labels, k = 6L, permutations = 200L, seed = 42L,
                                             pairs = spatial_neighbour_pairs(obj, k)) {
  if (is.null(pairs)) return(NULL)
  groups <- factor(labels)
  levels_n <- nlevels(groups)
  if (levels_n < 2L || levels_n > 64L) return(NULL)
  codes <- as.integer(groups)
  count <- function(codes) {
    matrix(tabulate((codes[pairs$from] - 1L) * levels_n + codes[pairs$to], levels_n * levels_n),
           levels_n, levels_n, byrow = TRUE)
  }
  observed <- count(codes)
  section <- if (length(Images(obj)) > 1L && "sample" %in% colnames(obj@meta.data)) as.character(obj$sample) else rep("all", length(codes))
  by_section <- split(seq_along(codes), section)
  set.seed(seed)
  sums <- matrix(0, levels_n, levels_n); squares <- sums
  for (i in seq_len(permutations)) {
    shuffled <- codes
    for (idx in by_section) shuffled[idx] <- codes[idx][sample.int(length(idx))]
    null <- count(shuffled)
    sums <- sums + null; squares <- squares + null * null
  }
  mean_null <- sums / permutations
  sd_null <- sqrt(pmax(squares / permutations - mean_null^2, 0))
  z <- ifelse(sd_null > 0, (observed - mean_null) / sd_null, 0)
  # Neighbour relations are not symmetric under kNN; average both directions.
  z <- (z + t(z)) / 2
  dimnames(z) <- list(levels(groups), levels(groups))
  list(clusters = levels(groups), z = mask_unshared_pairs(z, labels, section), k = k, permutations = permutations)
}

# The same neighbourhood enrichment within each tissue section on its own:
# neighbours, label shuffles and z-scores use only that section's spots, so a
# finding can be checked section by section. Pairs where either group has no
# spots in the section, or that shuffles cannot test, are NA.
spatial_neighbourhood_by_section <- function(obj, labels, k = 6L, permutations = 100L, seed = 42L) {
  groups <- factor(labels)
  levels_n <- nlevels(groups)
  if (levels_n < 2L || levels_n > 64L) return(NULL)
  codes <- as.integer(groups)
  index_of <- setNames(seq_along(codes), colnames(obj))
  sections <- list()
  set.seed(seed)
  for (image in Images(obj)) {
    emb <- tissue_embedding(obj, image)
    if (is.null(emb) || nrow(emb) <= k) next
    local <- codes[index_of[rownames(emb)]]
    nn <- RANN::nn2(emb, k = k + 1L)$nn.idx[, -1L, drop = FALSE]
    from <- rep(seq_along(local), times = k); to <- as.vector(nn)
    count <- function(values) matrix(tabulate((values[from] - 1L) * levels_n + values[to], levels_n * levels_n),
                                     levels_n, levels_n, byrow = TRUE)
    observed <- count(local)
    sums <- matrix(0, levels_n, levels_n); squares <- sums
    for (i in seq_len(permutations)) {
      null <- count(local[sample.int(length(local))])
      sums <- sums + null; squares <- squares + null * null
    }
    mean_null <- sums / permutations
    sd_null <- sqrt(pmax(squares / permutations - mean_null^2, 0))
    # A pair whose shuffles never vary (one group fills the section) has no test.
    z <- ifelse(sd_null > 0, (observed - mean_null) / sd_null, NA_real_)
    z <- (z + t(z)) / 2
    spots <- tabulate(local, levels_n)
    z[spots == 0, ] <- NA_real_; z[, spots == 0] <- NA_real_
    dimnames(z) <- list(levels(groups), levels(groups))
    sections[[image]] <- list(z = z, spots = setNames(spots, levels(groups)))
  }
  if (!length(sections)) return(NULL)
  list(clusters = levels(groups), sections = sections, k = k, permutations = permutations)
}

# Two groups that never share a tissue section cannot neighbour, so their
# z-score (0 by construction) says nothing; it becomes NA.
mask_unshared_pairs <- function(z, labels, section) {
  present <- table(factor(labels, levels = rownames(z)), section) > 0
  shared <- (present + 0) %*% t(present + 0) > 0
  z[!shared] <- NA_real_
  z
}

neighbourhood_sections <- function(obj) {
  if (length(Images(obj)) > 1L && "sample" %in% colnames(obj@meta.data)) as.character(obj$sample) else rep("all", ncol(obj))
}

# Neighbourhood enrichment for the labels the tissue map is coloured by. The
# pipeline stores the result for its own clusters; re-clustering or choosing
# another grouping computes it again, and the last result is kept in memory
# against the exact labels it was computed from.
current_cluster_neighbourhood <- function(labels) {
  for (key in c("cluster_neighbourhood", "cluster_neighbourhood_view")) {
    nh <- global_obj@misc[[key]]
    if (is.list(nh) && identical(nh$labels, labels)) {
      nh$z <- mask_unshared_pairs(nh$z, labels, neighbourhood_sections(global_obj))
      return(nh)
    }
  }
  stored <- global_obj@misc$cluster_neighbourhood
  if (is.list(stored) && is.null(stored$labels) && "seurat_clusters" %in% colnames(global_obj@meta.data) &&
      identical(unname(as.character(global_obj$seurat_clusters)), labels)) {
    stored$z <- mask_unshared_pairs(stored$z, labels, neighbourhood_sections(global_obj))
    return(stored)
  }
  permutations <- if (length(labels) > 50000L) 100L else 200L
  nh <- spatial_neighbourhood_enrichment(global_obj, labels, permutations = permutations)
  if (is.null(nh)) return(NULL)
  nh$labels <- labels
  global_obj@misc$cluster_neighbourhood_view <<- nh
  nh
}

# Per-section neighbourhood for the labels the tissue map is coloured by, kept
# in memory against the exact labels like the pooled result.
current_section_neighbourhood <- function(labels) {
  cached <- global_obj@misc$cluster_neighbourhood_sections
  if (is.list(cached) && identical(cached$labels, labels)) return(cached)
  per <- spatial_neighbourhood_by_section(global_obj, labels, permutations = if (length(labels) > 50000L) 50L else 100L)
  if (is.null(per)) return(NULL)
  per$labels <- labels
  global_obj@misc$cluster_neighbourhood_sections <<- per
  per
}

spatial_moran_genes <- function(obj, features, k = 6L, chunk = 100L, pairs = spatial_neighbour_pairs(obj, k)) {
  if (!length(Images(obj)) || !length(features)) return(NULL)
  if (is.null(pairs)) return(NULL)
  cells <- colnames(obj)
  w <- Matrix::sparseMatrix(i = pairs$from, j = pairs$to, x = 1 / k, dims = c(pairs$n, pairs$n))
  used <- Matrix::rowSums(w) > 0
  w <- w[used, used, drop = FALSE]
  data <- LayerData(obj, assay = DefaultAssay(obj), layer = "data")
  features <- intersect(features, rownames(data))
  if (!length(features)) return(NULL)
  data <- data[features, used, drop = FALSE]
  # Centre each gene within its own section: centred across sections, a gene
  # that is only higher in one section would score as a spatial pattern.
  section <- rep(NA_character_, length(cells))
  names(section) <- cells
  for (image in Images(obj)) {
    emb <- tissue_embedding(obj, image)
    if (!is.null(emb)) section[rownames(emb)] <- image
  }
  section <- section[used]
  groups <- split(seq_along(section), ifelse(is.na(section), "", section))
  wt <- Matrix::t(w)
  scores <- numeric(length(features))
  for (start in seq(1L, length(features), by = chunk)) {
    rows <- start:min(start + chunk - 1L, length(features))
    block <- as.matrix(data[rows, , drop = FALSE])
    for (index in groups) block[, index] <- block[, index, drop = FALSE] - rowMeans(block[, index, drop = FALSE])
    lagged <- as.matrix(block %*% wt)
    denominator <- rowSums(block * block)
    scores[rows] <- ifelse(denominator > 0, rowSums(block * lagged) / denominator, NA_real_)
  }
  out <- data.frame(gene = features, moran_i = as.numeric(scores), stringsAsFactors = FALSE)
  out <- out[is.finite(out$moran_i), , drop = FALSE]
  out[order(out$moran_i, decreasing = TRUE), , drop = FALSE]
}

# Moran's I of each feature within each tissue section, centred on that
# section's own mean. The pooled score centres across sections, so a gene
# that is merely higher in one section can look spatially patterned there.
spatial_moran_by_section <- function(obj, features, k = 6L, only = NULL) {
  images <- Images(obj)
  if (length(images) < 2L || !length(features)) return(NULL)
  if (!is.null(only)) images <- intersect(images, only)
  data <- LayerData(obj, assay = DefaultAssay(obj), layer = "data")
  features <- intersect(features, rownames(data))
  if (!length(features)) return(NULL)
  out <- list()
  for (image in images) {
    emb <- tissue_embedding(obj, image)
    if (is.null(emb) || nrow(emb) <= k) next
    nn <- RANN::nn2(emb, k = k + 1L)$nn.idx[, -1L, drop = FALSE]
    n <- nrow(emb)
    w <- Matrix::sparseMatrix(i = rep(seq_len(n), times = k), j = as.vector(nn), x = 1 / k, dims = c(n, n))
    block <- as.matrix(data[features, rownames(emb), drop = FALSE])
    block <- block - rowMeans(block)
    lagged <- as.matrix(block %*% Matrix::t(w))
    denominator <- rowSums(block * block)
    score <- ifelse(denominator > 0, rowSums(block * lagged) / denominator, NA_real_)
    out[[image]] <- data.frame(section = image, gene = features, moran_i = as.numeric(score), spots = n,
                               stringsAsFactors = FALSE)
  }
  if (!length(out)) return(NULL)
  do.call(rbind, unname(out))
}

tissue_embedding <- function(obj, image = NULL) {
  images <- Images(obj)
  if (!length(images)) return(NULL)
  if (is.null(image) || !image %in% images) image <- images[[1]]
  coords <- GetTissueCoordinates(obj, image = image)
  if (all(c("imagerow", "imagecol") %in% colnames(coords))) {
    across <- coords$imagecol; down <- coords$imagerow
  } else if (all(c("x", "y") %in% colnames(coords))) {
    # Newer Seurat versions store x as the column across the slide; objects made
    # by earlier versions store x as the row down it.
    fov <- obj[[image]]
    across_is_x <- .hasSlot(fov, "coords_x_orientation") &&
      identical(as.character(fov@coords_x_orientation), "horizontal")
    across <- if (across_is_x) coords$x else coords$y
    down <- if (across_is_x) coords$y else coords$x
  } else {
    return(NULL)
  }
  cells <- if ("cell" %in% colnames(coords)) as.character(coords$cell) else rownames(coords)
  emb <- cbind(tissue_1 = as.numeric(across), tissue_2 = as.numeric(down))
  rownames(emb) <- cells
  emb <- emb[rownames(emb) %in% colnames(obj), , drop = FALSE]
  attr(emb, "image") <- image
  emb
}

# The low-resolution slide picture kept with a section, and the width and height
# it covers in the units tissue_embedding() returns.
tissue_picture <- function(obj, image = NULL, max_side = 1200L) {
  images <- Images(obj)
  if (!length(images)) return(NULL)
  if (is.null(image) || !image %in% images) image <- images[[1]]
  fov <- obj[[image]]
  if (!.hasSlot(fov, "image")) return(NULL)
  pixels <- fov@image
  if (!is.numeric(pixels) || !length(dim(pixels)) %in% c(2L, 3L) || any(dim(pixels)[1:2] < 1L)) return(NULL)
  if (length(dim(pixels)) == 3L && !dim(pixels)[3] %in% 1:4) return(NULL)
  height <- dim(pixels)[1]; width <- dim(pixels)[2]
  # VisiumV1 coordinates already come back in low-resolution pixels.
  factor <- if (inherits(fov, "VisiumV1")) 1 else suppressWarnings(as.numeric(fov@scale.factors$lowres))
  if (length(factor) != 1L || !is.finite(factor) || factor <= 0) return(NULL)
  step <- max(1L, as.integer(ceiling(max(height, width) / max_side)))
  if (step > 1L) {
    rows <- seq(1L, height, by = step); columns <- seq(1L, width, by = step)
    pixels <- if (length(dim(pixels)) == 3L) pixels[rows, columns, , drop = FALSE] else pixels[rows, columns, drop = FALSE]
  }
  pixels[!is.finite(pixels)] <- 1
  pixels[] <- pmin(1, pmax(0, pixels))
  list(image = image, png_base64 = base64enc::base64encode(png::writePNG(pixels)),
       width = width / factor, height = height / factor)
}

#* The slide picture behind a tissue section (read-only)
#* @get /tissue-image
function(res, image = "") {
  if (is.null(global_obj)) return(list(error = "No object loaded. Restore a saved version first."))
  chosen_image <- if (is.character(image) && length(image) == 1L && nzchar(image)) image else NULL
  picture <- tryCatch(tissue_picture(global_obj, chosen_image), error = function(e) NULL)
  list(result = if (is.null(picture)) list(exists = FALSE) else c(list(exists = TRUE), picture))
}

# Group the full embedding before display sampling. Return fixed QC fields
# and bounded study labels only, never per-cell identifiers.
umap_group_summaries <- function(meta, cells, labels, groups) {
  rows <- match(cells, rownames(meta))
  by_group <- split(rows, factor(as.character(labels), levels = as.character(groups)))
  lapply(by_group, function(indices) {
    indices <- indices[!is.na(indices)]
    mid <- function(key) {
      column <- meta[[key]]
      if (!is.numeric(column)) return(NULL)
      values <- column[indices]
      values <- values[is.finite(values)]
      if (length(values)) round(stats::median(values), 2L) else NULL
    }
    composition <- function(key) {
      column <- meta[[key]]
      if (!(is.factor(column) || is.character(column) || is.integer(column))) return(list())
      values <- as.character(column[indices])
      if (length(unique(values)) > 48L) return(list())
      counts <- head(sort(table(values), decreasing = TRUE), 6L)
      lapply(seq_along(counts), function(i) list(
        label = bounded_public_labels(names(counts)[i]), count = as.integer(counts[i])
      ))
    }
    list(cells = length(indices), counts = mid("nCount_RNA"), genes = mid("nFeature_RNA"),
         mitochondrial = mid("percent.mt"), samples = composition("sample_id"),
         conditions = composition("condition"))
  })
}

#* Inspect an existing reduction without running an analysis or recording provenance
#* @get /reduction-results
function(res, reduction = "umap", group_by = "", image = "") {
  if (!is.character(reduction) || length(reduction) != 1L ||
      !reduction %in% c("pca", "umap", "umap3d", "spatial")) {
    res$status <- 400L
    return(list(error = "Choose an existing PCA, UMAP or tissue layout."))
  }
  if (is.null(global_obj)) return(list(error = "No object loaded. Restore a saved version first."))
  # A multi-section analysis has one image per section; image picks which.
  chosen_image <- if (is.character(image) && length(image) == 1L && nzchar(image)) image else NULL
  tissue <- if (identical(reduction, "spatial")) tissue_embedding(global_obj, chosen_image) else NULL
  if (identical(reduction, "spatial") && (is.null(tissue) || nrow(tissue) < 1L)) {
    return(list(result = list(exists = FALSE, reduction = reduction,
                             message = "This analysis has no tissue image. Run the spatial pipeline on a Visium dataset."),
                live_state = live_session_revision_state()))
  }
  if (is.null(tissue) && !reduction %in% names(global_obj@reductions)) {
    return(list(result = list(exists = FALSE, reduction = reduction,
                             message = paste0(toupper(reduction), " is not present in this analysis.")),
                live_state = live_session_revision_state()))
  }
  tryCatch({
    emb <- if (is.null(tissue)) Embeddings(global_obj, reduction) else tissue
    if (nrow(emb) > MAX_PUBLIC_SYNC_CELLS || ncol(emb) < 2L) {
      res$status <- 413L
      return(list(error = "This reduction exceeds the supported live preview limits."))
    }
    dimensions <- min(ncol(emb), if (reduction %in% c("umap", "umap3d")) 3L else 2L)
    # Optional colouring by a categorical metadata column (sample, condition,
    # donor, a label column, ...) so batch structure can be inspected. The
    # current identities remain the default.
    meta <- global_obj@meta.data
    groupable <- Filter(function(column) {
      values <- meta[[column]]
      if (!(is.character(values) || is.factor(values) || is.logical(values) || is.integer(values))) return(FALSE)
      levels_n <- length(unique(values[!is.na(values)]))
      levels_n >= 2L && levels_n <= MAX_PUBLIC_CLUSTERS && grepl("^[A-Za-z][A-Za-z0-9_.]{0,63}$", column)
    }, colnames(meta))
    group_by <- if (is.character(group_by) && length(group_by) == 1L) group_by else ""
    if (nzchar(group_by) && !(group_by %in% groupable)) {
      res$status <- 400L
      return(list(error = "Choose a listed metadata column to colour by."))
    }
    identities_all <- if (nzchar(group_by)) meta[, group_by] else Idents(global_obj)
    labels_all <- as.character(identities_all)
    labels_all[is.na(labels_all)] <- "Unassigned"
    names(labels_all) <- rownames(meta)
    labels <- unname(labels_all[rownames(emb)])
    # Levels come from the whole object, not just the spots drawn, so one
    # tissue section of several keeps the colours the UMAP and other sections
    # use; groups absent here are returned as empty traces.
    all_groups <- public_identity_levels(factor(labels_all, levels = unique(labels_all)))
    groups <- head(all_groups, MAX_PUBLIC_CLUSTERS)
    finite <- rowSums(!is.finite(emb[, seq_len(dimensions), drop = FALSE])) == 0L
    eligible <- which(labels %in% groups & finite)
    selected <- eligible[bounded_group_sample_indices(labels[eligible], MAX_PUBLIC_CELL_VALUES)]
    summaries <- if (reduction %in% c("umap", "umap3d")) {
      umap_group_summaries(meta, rownames(emb), labels, groups)
    } else NULL
    traces <- lapply(groups, function(group) {
      index <- selected[labels[selected] == group]
      name <- if (grepl("^[0-9]+$", group) && (!nzchar(group_by) || identical(group_by, "seurat_clusters"))) paste("Cluster", group) else group
      trace <- list(name = bounded_public_labels(name),
                    x = plot_values(emb[index, 1L]), y = plot_values(emb[index, 2L]))
      if (!is.null(summaries)) trace$summary <- summaries[[match(group, groups)]]
      if (dimensions == 3L) trace$z <- plot_values(emb[index, 3L])
      trace
    })
    result <- list(exists = TRUE, restored = TRUE, reduction = reduction,
                   n_components = ncol(emb),
                   settings = if (is.null(tissue)) restored_reduction_settings(global_obj, reduction) else list(image = attr(tissue, "image")),
                   n_cells = nrow(emb), n_points = length(selected), sampled = length(selected) < nrow(emb),
                   nonfinite_points = sum(!finite), n_clusters = length(all_groups),
                   returned_clusters = length(groups), clusters_truncated = length(groups) < length(all_groups),
                   group_by = if (nzchar(group_by)) group_by else NULL,
                   group_by_options = as.list(head(groupable, 64L)),
                   trace_data = traces)
    if (!is.null(tissue)) {
      result$images <- as.list(head(Images(global_obj), 16L))
      scored <- global_obj@misc$spatial_variable_genes
      if (is.data.frame(scored) && nrow(scored)) {
        result$spatial_genes <- lapply(seq_len(min(12L, nrow(scored))), function(i)
          list(gene = bounded_public_labels(scored$gene[i], MAX_PUBLIC_GENE_NAME_CHARS), morans_i = round(scored$moran_i[i], 3)))
        # With several sections, the same genes scored inside the section on
        # screen: a pooled pattern can come only from sections differing.
        shown <- attr(tissue, "image")
        if (length(Images(global_obj)) > 1L && is_scalar_string(shown)) {
          genes <- head(scored$gene, length(result$spatial_genes))
          per <- tryCatch(spatial_moran_by_section(global_obj, genes, only = shown), error = function(e) NULL)
          if (is.data.frame(per) && nrow(per)) {
            for (i in seq_along(result$spatial_genes)) {
              value <- per$moran_i[match(genes[i], per$gene)]
              if (is.finite(value)) result$spatial_genes[[i]]$section_morans_i <- round(value, 3)
            }
            result$spatial_genes_section <- shown
          }
        }
      }
      nh <- tryCatch(current_cluster_neighbourhood(unname(labels_all)), error = function(e) NULL)
      if (is.list(nh) && is.matrix(nh$z) && length(nh$clusters) <= MAX_PUBLIC_CLUSTERS) {
        numbered <- !nzchar(group_by) || identical(group_by, "seurat_clusters")
        names_nh <- ifelse(numbered & grepl("^[0-9]+$", nh$clusters), paste("Cluster", nh$clusters), nh$clusters)
        result$neighbourhood <- list(
          clusters = as.list(bounded_public_labels(names_nh)),
          z = lapply(seq_len(nrow(nh$z)), function(i) round(as.numeric(nh$z[i, ]), 2)),
          k = nh$k, permutations = nh$permutations)
        if (nzchar(group_by)) result$neighbourhood$group_by <- group_by
        # With several sections, the same test inside the section on screen.
        shown <- attr(tissue, "image")
        if (length(Images(global_obj)) > 1L && is_scalar_string(shown)) {
          per <- tryCatch(current_section_neighbourhood(unname(labels_all)), error = function(e) NULL)
          section_z <- if (is.list(per) && identical(per$clusters, nh$clusters)) per$sections[[shown]]$z else NULL
          if (is.matrix(section_z)) {
            result$neighbourhood$section <- list(image = shown, permutations = per$permutations,
              z = lapply(seq_len(nrow(section_z)), function(i) round(as.numeric(section_z[i, ]), 2)))
          }
        }
      }
    }
    if (identical(reduction, "pca")) {
      result$npcs <- ncol(emb)
      result$stdevs <- as.numeric(head(global_obj[["pca"]]@stdev, MAX_REDUCTION_DIMS))
      loadings <- Loadings(global_obj, "pca")
      result$gene_loadings <- lapply(seq_len(min(5L, ncol(loadings))), function(index) {
        column <- loadings[, index]
        positive <- head(order(column, decreasing = TRUE), 5L)
        negative <- head(order(column, decreasing = FALSE), 5L)
        bounded_public_labels(rownames(loadings)[c(positive, negative)], MAX_PUBLIC_GENE_NAME_CHARS)
      })
      names(result$gene_loadings) <- paste0("PC", seq_along(result$gene_loadings))
    }
    list(result = result, live_state = live_session_revision_state())
  }, error = function(e) {
    res$status <- 500L
    list(error = "The existing reduction could not be inspected. Restore the saved version and try again.")
  })
}

#* Find neighbors and cluster cells
#* Cluster at several resolutions side by side. Read-only: the live object and
#* its saved clustering are not changed.
#* @get /cluster-sweep
function(res, resolutions = "", dims = 15, algorithm = 1, seed = 42,
         k_param = 20, n_start = 10) {
  if (is.null(global_obj)) return(list(error = "No object"))
  admission <- tryCatch(public_compute_admission(global_obj, "Clustering"), error = identity)
  if (inherits(admission, "error")) return(public_compute_admission_response(res, admission))
  parsed <- tryCatch({
    parsed_algorithm <- public_bounded_integer(algorithm, "algorithm", 1, 4)
    if (!(parsed_algorithm %in% c(1L, 4L))) stop("algorithm must be 1 (Louvain) or 4 (Leiden).")
    list(
      resolutions = parse_sweep_resolutions(resolutions, MAX_CLUSTER_RESOLUTION),
      dims = public_bounded_integer(dims, "dims", 1, MAX_REDUCTION_DIMS),
      algorithm = parsed_algorithm,
      seed = public_bounded_integer(seed, "seed", 1, 2147483647),
      k_param = public_bounded_integer(k_param, "k_param", 2, 100),
      n_start = public_bounded_integer(n_start, "n_start", 1, 100)
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))
  algorithm <- parsed$algorithm
  if (algorithm == 4L && (!requireNamespace("leiden", quietly = TRUE) || !requireNamespace("reticulate", quietly = TRUE))) {
    algorithm <- 1L
  }
  result <- tryCatch(
    cluster_resolution_sweep(global_obj, parsed$resolutions, dims = parsed$dims,
                             k_param = parsed$k_param, algorithm = algorithm,
                             seed = parsed$seed, n_start = parsed$n_start),
    error = identity
  )
  if (inherits(result, "error")) return(public_validation_response(res, result))
  result
}

#* @get /cluster
function(res, dims = 15, resolution = 0.8, algorithm = 1, seed = "",
         k_param = 20, n_start = 10) {
  if (is.null(global_obj)) return(list(error="No object"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Clustering"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  parsed <- tryCatch({
    parsed_algorithm <- public_bounded_integer(algorithm, "algorithm", 1, 4)
    if (!(parsed_algorithm %in% c(1L, 4L))) {
      stop("algorithm must be 1 (Louvain) or 4 (Leiden).")
    }
    list(
      dims = public_bounded_integer(dims, "dims", 1, MAX_REDUCTION_DIMS),
      resolution = public_bounded_number(
        resolution, "resolution", 0.01, MAX_CLUSTER_RESOLUTION
      ),
      algorithm = parsed_algorithm,
      seed = public_optional_seed(seed),
      k_param = public_bounded_integer(k_param, "k_param", 2, 100),
      n_start = public_bounded_integer(n_start, "n_start", 1, 100)
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))
  dims <- parsed$dims
  resolution <- parsed$resolution
  algorithm <- parsed$algorithm
  k_param <- parsed$k_param
  n_start <- parsed$n_start
  algo_name <- if (algorithm == 4) "Leiden" else "Louvain"

  if (is.null(parsed$seed)) {
    used_seed <- sample.int(100000, 1)
  } else {
    used_seed <- parsed$seed
  }

  # Fallback if Leiden is requested but packages are missing
  if (algorithm == 4 && (!requireNamespace("leiden", quietly = TRUE) || !requireNamespace("reticulate", quietly = TRUE))) {
    cat("[WARN] Leiden packages missing, falling back to Louvain.\n")
    algorithm <- 1
    algo_name <- "Louvain"
  }

  # Auto-detect best reduction: use harmony if available, otherwise pca
  use_reduction <- if ("harmony" %in% names(global_obj@reductions)) "harmony" else "pca"
  if (!use_reduction %in% names(global_obj@reductions)) stop(paste("Reduction", use_reduction, "not found. Run PCA first."))
  
  # Clamp dims
  available_dims <- ncol(Embeddings(global_obj, use_reduction))
  dims <- min(dims, available_dims)
  k_param <- min(k_param, ncol(global_obj) - 1L)
  if (dims < 1) return(list(error = "No reduction dimensions are available. Run PCA first."))
  if (k_param < 2) return(list(error = "Insufficient cells for clustering."))

  cat("[Cluster] Using reduction:", use_reduction, "with", dims, "dims\n")

  script <- paste0(
    "# Set seed for reproducibility\n",
    "set.seed(", used_seed, ")\n",
    "# Find neighbors (reduction: ", use_reduction, ")\n",
    "obj <- FindNeighbors(obj, reduction = '", use_reduction, "', dims = 1:", dims,
    ", k.param = ", k_param, ")\n",
    "# Cluster cells\n",
    "obj <- FindClusters(obj, algorithm = ", algorithm, ", resolution = ", resolution,
    ", n.start = ", n_start, ", random.seed = ", used_seed, ")\n"
  )

  set.seed(used_seed)
  mark_live_session_changed()
  global_obj <<- FindNeighbors(
    global_obj, reduction = use_reduction, dims = 1:dims, k.param = k_param
  )
  mark_live_session_changed()
  global_obj <<- FindClusters(
    global_obj, algorithm = algorithm, resolution = resolution,
    n.start = n_start, random.seed = used_seed
  )

  # Read actual cluster outcomes
  cluster_counts <- table(global_obj$seurat_clusters)
  cluster_summary <- head(cluster_counts, MAX_PUBLIC_CLUSTERS)
  
  make_provenance(
    result = list(
      message = paste0(algo_name, " clustering complete. ", length(cluster_counts), " clusters identified."),
      n_clusters = length(cluster_counts),
      cluster_names = as.list(bounded_public_labels(paste0("Cluster ", names(cluster_summary)))),
      cluster_sizes = as.list(as.integer(cluster_summary)),
      cluster_summary_count = length(cluster_summary),
      cluster_summary_truncated = length(cluster_counts) > length(cluster_summary),
      algorithm = algo_name,
      resolution = resolution,
      dims_used = dims,
      k_param = k_param,
      n_start = n_start
    ),
    script_text = script,
    operation = "cluster",
    parameters = list(
      dims = dims, 
      resolution = resolution, 
      algorithm = algorithm, 
      algorithm_name = algo_name, 
      seed = used_seed,
      k_param = k_param,
      n_start = n_start,
      n_clusters = length(cluster_counts)
    )
  )
}

# ──────────────────────────────────────────────────────────────────
# PIPELINE STEP 5: UMAP
# ──────────────────────────────────────────────────────────────────

#* Run UMAP dimensionality reduction
#* @get /umap
function(res, dims = 15, n_components = 2, n_neighbors = 30, min_dist = 0.3, seed = "") {
  # Null-check BEFORE accessing any slots on global_obj
  if (is.null(global_obj)) return(list(error = "No object loaded. Please reload and rerun the pipeline."))
  admission <- tryCatch(
    public_compute_admission(global_obj, "UMAP"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }

  parsed <- tryCatch({
    parsed_components <- public_bounded_integer(n_components, "n_components", 2, 3)
    if (!(parsed_components %in% c(2L, 3L))) stop("n_components must be 2 or 3.")
    list(
      dims = public_bounded_integer(dims, "dims", 1, MAX_REDUCTION_DIMS),
      n_components = parsed_components,
      n_neighbors = public_bounded_integer(n_neighbors, "n_neighbors", 2, 100),
      min_dist = public_bounded_number(min_dist, "min_dist", 0, 1),
      seed = public_optional_seed(seed)
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))
  dims <- parsed$dims
  n_components <- parsed$n_components
  n_neighbors <- parsed$n_neighbors
  min_dist <- parsed$min_dist

  n_neighbors <- min(n_neighbors, ncol(global_obj) - 1, na.rm = TRUE)
  if (n_neighbors < 2) stop("Insufficient cells for UMAP.")

  if (is.null(parsed$seed)) {
    used_seed <- sample.int(100000, 1)
  } else {
    used_seed <- parsed$seed
  }

  # Auto-detect best reduction: use harmony if available, otherwise pca
  use_reduction <- if ("harmony" %in% names(global_obj@reductions)) "harmony" else "pca"
  cat("[UMAP] Using reduction:", use_reduction, "| reductions on obj:", paste(names(global_obj@reductions), collapse=", "), "\n")

  tryCatch({
    # Verify the required reduction actually exists
    if (!use_reduction %in% names(global_obj@reductions)) {
      return(list(error = paste0("'", use_reduction, "' reduction not found. Please re-run the PCA step before computing UMAP.")))
    }

    # Clamp dims to the number of embeddings actually computed
    available_dims <- ncol(Embeddings(global_obj, use_reduction))
    if (dims > available_dims) {
      cat("[WARN] Requested", dims, "dims but only", available_dims, "available. Clamping.\n")
      dims <- available_dims
    }
    if (dims < 1) return(list(error = "No reduction dimensions are available. Please re-run PCA."))

    script <- paste0(
      "# Set seed for reproducibility\n",
      "set.seed(", used_seed, ")\n",
      "# Run UMAP\n",
      "obj <- RunUMAP(obj, reduction = '", use_reduction, "', dims = 1:", dims, ", n.components = ", n_components, "L",
      ", n.neighbors = ", n_neighbors, ", min.dist = ", min_dist, ", seed.use = ", used_seed,
      if (n_components >= 3) ", reduction.name = 'umap3d', reduction.key = 'UMAP3D_'" else "", ")\n"
    )

    set.seed(used_seed)
    mark_live_session_changed()
    # A 3D view is kept beside the 2D embedding instead of replacing it: the
    # feature, gene and figure views read "umap" and expect the 2D layout the
    # person has been looking at.
    umap_name <- if (n_components >= 3) "umap3d" else "umap"
    global_obj <<- RunUMAP(global_obj, reduction = use_reduction, dims = 1:dims,
                           n.components = n_components,
                           n.neighbors = n_neighbors, min.dist = min_dist, seed.use = used_seed,
                           reduction.name = umap_name, reduction.key = if (n_components >= 3) "UMAP3D_" else "UMAP_")

    emb <- Embeddings(global_obj, umap_name)
    clusts <- Idents(global_obj)[rownames(emb)]
    all_cluster_levels <- public_identity_levels(clusts)
    returned_cluster_levels <- head(all_cluster_levels, MAX_PUBLIC_CLUSTERS)
    eligible_idx <- which(as.character(clusts) %in% returned_cluster_levels)
    sample_relative <- bounded_group_sample_indices(
      as.character(clusts)[eligible_idx], MAX_PUBLIC_CELL_VALUES
    )
    sample_idx <- eligible_idx[sample_relative]
    sampled_clusters <- as.character(clusts)[sample_idx]

    summaries <- umap_group_summaries(global_obj@meta.data, rownames(emb), clusts, returned_cluster_levels)
    trace_data <- lapply(returned_cluster_levels, function(cl) {
      idx <- sample_idx[sampled_clusters == cl]
      name_val <- if (grepl("^[0-9]+$", as.character(cl))) paste("Cluster", cl) else as.character(cl)
      name_val <- bounded_public_labels(name_val)
      el <- list(
        name = name_val,
        summary = summaries[[match(cl, returned_cluster_levels)]],
        x = plot_values(emb[idx, 1]),
        y = plot_values(emb[idx, 2])
      )
      if (n_components >= 3) {
        el$z = plot_values(emb[idx, 3])
      }
      return(el)
    })

    make_provenance(
      result = list(
        message = paste0("UMAP computed (", n_components, "D)."),
        n_components = n_components,
        n_neighbors = n_neighbors,
        min_dist = min_dist,
        n_cells = nrow(emb),
        n_points = length(sample_idx),
        sampled = length(sample_idx) < nrow(emb),
        n_clusters = length(all_cluster_levels),
        returned_clusters = length(returned_cluster_levels),
        clusters_truncated = length(returned_cluster_levels) < length(all_cluster_levels),
        trace_data = trace_data
      ),
      script_text = script,
      operation = "umap",
      parameters = list(dims = dims, n_components = n_components, n_neighbors = n_neighbors, min_dist = min_dist, seed = used_seed)
    )
  }, error = function(e) { res$status <- 500; list(error = paste("UMAP failed:", e$message))
  })
}

# ──────────────────────────────────────────────────────────────────
# ANALYSIS: Gene list
# ──────────────────────────────────────────────────────────────────

#* Get full gene list from the Seurat object
#* @get /genes
function(res) {
  if (is.null(global_obj)) {
    genes <- c("CD3E","CD4","CD8A","MS4A1","LYZ") 
  } else {
    genes <- rownames(global_obj)
  }
  total_genes <- length(genes)
  returned_genes <- bounded_public_gene_names(genes)
  list(
    genes = returned_genes,
    count = total_genes,
    returned_count = length(returned_genes),
    truncated = total_genes > length(returned_genes)
  )
}

#* Get expression data for a specific gene
#* @get /gene-expression
function(res, gene) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  parsed_gene <- tryCatch(public_gene_identifier(gene), error = identity)
  if (inherits(parsed_gene, "error")) return(public_validation_response(res, parsed_gene))
  gene <- parsed_gene
  if (!(gene %in% rownames(global_obj))) return(list(error = "Gene not found in dataset"))
  
  total_cells <- ncol(global_obj)
  sample_idx <- bounded_sample_indices(total_cells, MAX_PUBLIC_CELL_VALUES)
  sample_cells <- colnames(global_obj)[sample_idx]
  expr_data <- FetchData(global_obj, vars = gene, cells = sample_cells)
  expr_data$ident <- Idents(global_obj)[rownames(expr_data)]
  umap_coords <- tryCatch(
    Embeddings(global_obj, "umap")[rownames(expr_data), , drop = FALSE],
    error = function(e) NULL
  )
  
  result <- list(
    gene = gene,
    expression = plot_values(expr_data[[gene]]),
    clusters = bounded_public_labels(expr_data$ident),
    n_cells = total_cells,
    n_values = nrow(expr_data),
    sampled = total_cells > nrow(expr_data)
  )
  # Multi-sample datasets carry each cell's condition, so the page can split
  # every cluster by condition. Only a handful of levels is worth splitting.
  if ("condition" %in% colnames(global_obj@meta.data)) {
    cell_conditions <- global_obj@meta.data[rownames(expr_data), "condition"]
    n_levels <- length(unique(stats::na.omit(cell_conditions)))
    if (n_levels >= 2L && n_levels <= 8L) result$conditions <- bounded_public_labels(cell_conditions)
  }
  
  if (!is.null(umap_coords)) {
    result$u1 <- plot_values(umap_coords[, 1])
    result$u2 <- plot_values(umap_coords[, 2])
  }
  
  result
}

#* Feature values for a gene overlaid on UMAP, or on one tissue section
#* (reduction=spatial, optional image) for spatial analyses.
#* @get /feature-values
function(res, gene, reduction = "umap", image = "") {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  parsed_gene <- tryCatch(public_gene_identifier(gene), error = identity)
  if (inherits(parsed_gene, "error")) return(public_validation_response(res, parsed_gene))
  gene <- parsed_gene
  if (!(gene %in% rownames(global_obj))) return(list(error = paste("Gene not found:", gene)))
  if (!(is.character(reduction) && length(reduction) == 1L && reduction %in% c("umap", "spatial"))) {
    res$status <- 400L
    return(list(error = "reduction must be umap or spatial."))
  }
  chosen_image <- if (is.character(image) && length(image) == 1L && nzchar(image)) image else NULL
  umap_coords <- if (identical(reduction, "spatial")) {
    tissue_embedding(global_obj, chosen_image)
  } else {
    tryCatch(Embeddings(global_obj, "umap"), error = function(e) NULL)
  }
  if (is.null(umap_coords) || nrow(umap_coords) < 1L) {
    return(list(error = if (identical(reduction, "spatial")) "This analysis has no tissue image." else
      "UMAP not computed yet. Run the UMAP step first."))
  }
  # On a tissue section only that section's spots are drawn.
  total_cells <- nrow(umap_coords)
  sample_idx <- bounded_sample_indices(total_cells, MAX_PUBLIC_CELL_VALUES)
  sample_cells <- rownames(umap_coords)[sample_idx]
  expr_data <- FetchData(global_obj, vars = gene, cells = sample_cells)
  umap_coords <- umap_coords[rownames(expr_data), , drop = FALSE]
  expr <- as.numeric(expr_data[[gene]])
  list(
    gene = gene,
    expression = plot_values(expr),
    u1 = plot_values(umap_coords[, 1]),
    u2 = plot_values(umap_coords[, 2]),
    n_cells = total_cells,
    n_values = nrow(expr_data),
    sampled = total_cells > nrow(expr_data),
    # The gene's highest value over every spot of every section, so a
    # section's colours can be read against the same scale as the others.
    scale_max = if (identical(reduction, "spatial")) all_sections_feature_max(global_obj, gene) else NULL
  )
}

all_sections_feature_max <- function(obj, gene) {
  values <- tryCatch(as.numeric(FetchData(obj, vars = gene)[[1L]]), error = function(e) numeric())
  values <- values[is.finite(values)]
  if (length(values)) max(values) else NULL
}

#* Top marker gene heatmap data (avg expression per cluster)
#* @get /heatmap
function(res, top_n = 5) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Heatmap"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  parsed_top_n <- tryCatch(
    public_bounded_integer(top_n, "top_n", 1, 20),
    error = identity
  )
  if (inherits(parsed_top_n, "error")) return(public_validation_response(res, parsed_top_n))
  top_n <- parsed_top_n
  identity_values <- Idents(global_obj)
  all_clusters <- public_identity_levels(identity_values)
  if (length(all_clusters) < 2) return(list(error = "Clustering required"))
  tryCatch({
    returned_clusters <- head(all_clusters, MAX_PUBLIC_CLUSTERS)
    identity_labels <- as.character(identity_values)
    eligible_idx <- which(!is.na(identity_labels) & identity_labels %in% returned_clusters)
    sample_relative <- bounded_group_sample_indices(
      identity_labels[eligible_idx], MAX_HEATMAP_CELLS
    )
    analysis_idx <- eligible_idx[sample_relative]
    analysis_cells <- colnames(global_obj)[analysis_idx]
    analysis_obj <- if (length(analysis_cells) < ncol(global_obj)) {
      subset(global_obj, cells = analysis_cells)
    } else {
      global_obj
    }

    markers <- FindAllMarkers(analysis_obj, only.pos = TRUE, min.pct = 0.1, logfc.threshold = 0.25, verbose = FALSE)
    if (is.null(markers) || nrow(markers) == 0) return(list(error = "No marker genes found."))
    top_genes <- bounded_marker_features(as.data.frame(markers), top_n)
    if (length(top_genes) == 0) return(list(error = "No finite marker genes found."))
    # Spatial objects keep counts in a "Spatial" assay, so use the active one.
    heatmap_assay <- DefaultAssay(analysis_obj)
    avg_mat <- AverageExpression(analysis_obj, features = top_genes, assays = heatmap_assay)[[heatmap_assay]]
    # Seurat prefixes numeric cluster names with "g"; show the names people know.
    ident_levels <- levels(droplevels(Idents(analysis_obj)))
    if (ncol(avg_mat) == length(ident_levels) && all(colnames(avg_mat) == paste0("g", ident_levels))) {
      colnames(avg_mat) <- ident_levels
    }
    returned_cluster_names <- head(colnames(avg_mat), MAX_PUBLIC_CLUSTERS)
    avg_mat <- avg_mat[, returned_cluster_names, drop = FALSE]
    z_list <- lapply(seq_len(nrow(avg_mat)), function(i) as.numeric(avg_mat[i, ]))
    list(
      genes    = rownames(avg_mat),
      clusters = bounded_public_labels(colnames(avg_mat)),
      z        = z_list,
      top_n = top_n,
      n_genes = nrow(avg_mat),
      feature_limit = MAX_HEATMAP_GENES,
      n_cells = ncol(global_obj),
      analysis_cells = length(analysis_cells),
      sampled = length(analysis_cells) < ncol(global_obj),
      n_clusters = length(all_clusters),
      returned_clusters = ncol(avg_mat),
      clusters_truncated = length(all_clusters) > ncol(avg_mat)
    )
  }, error = function(e) list(error = paste("Heatmap failed:", e$message)))
}

dot_plot_group_summaries <- function(expression_data, genes, idents, clusters) {
  # Group membership is shared by every gene. Preserve cell order and NA indices
  # from logical subsetting so each mean uses exactly the same values as before.
  cell_indices <- seq_along(idents)
  group_indices <- lapply(clusters, function(cluster) cell_indices[idents == cluster])
  avg_list <- vector("list", length(genes))
  pct_list <- vector("list", length(genes))
  for (gi in seq_along(genes)) {
    expr <- as.numeric(expression_data[[genes[gi]]])
    group_stats <- vapply(group_indices, function(indices) {
      group_expr <- expr[indices]
      c(mean(group_expr), mean(group_expr > 0))
    }, numeric(2))
    avg_list[[gi]] <- as.numeric(group_stats[1L, ])
    pct_list[[gi]] <- as.numeric(group_stats[2L, ])
  }
  list(avg_expr = avg_list, pct_expr = pct_list)
}

#* Dot plot data — pct expressing and avg expression per cluster per gene
#* @get /dot-plot
function(res, genes = "") {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Dot plot"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  gene_vec <- tryCatch(public_csv_gene_list(genes), error = identity)
  if (inherits(gene_vec, "error")) return(public_validation_response(res, gene_vec))
  missing <- gene_vec[!gene_vec %in% rownames(global_obj)]
  if (length(missing) > 0) return(list(error = paste("Genes not found:", paste(missing, collapse = ", "))))
  identity_values <- Idents(global_obj)
  all_clusters <- public_identity_levels(identity_values)
  if (length(all_clusters) < 2) return(list(error = "Clustering required"))
  tryCatch({
    clusters <- head(all_clusters, MAX_PUBLIC_CLUSTERS)
    identity_labels <- as.character(identity_values)
    eligible_idx <- which(!is.na(identity_labels) & identity_labels %in% clusters)
    sample_relative <- bounded_group_sample_indices(
      identity_labels[eligible_idx], MAX_PUBLIC_CELL_VALUES
    )
    analysis_idx <- eligible_idx[sample_relative]
    analysis_cells <- colnames(global_obj)[analysis_idx]
    expression_data <- FetchData(global_obj, vars = gene_vec, cells = analysis_cells)
    idents <- as.character(identity_values[rownames(expression_data)])
    summaries <- dot_plot_group_summaries(expression_data, gene_vec, idents, clusters)
    list(
      genes = gene_vec,
      clusters = bounded_public_labels(clusters),
      avg_expr = summaries$avg_expr,
      pct_expr = summaries$pct_expr,
      n_cells = ncol(global_obj),
      analysis_cells = nrow(expression_data),
      sampled = nrow(expression_data) < ncol(global_obj),
      n_clusters = length(all_clusters),
      returned_clusters = length(clusters),
      clusters_truncated = length(all_clusters) > length(clusters)
    )
  }, error = function(e) list(error = paste("Dot plot failed:", e$message)))
}


# ──────────────────────────────────────────────────────────────────
# PUBLICATION: Figure Export Helper
# ──────────────────────────────────────────────────────────────────

# Resolve a color palette by name, with ggsci optional + fallback to RColorBrewer
get_pub_palette <- function(name, n) {
  ggsci_map <- list(
    npg    = "ggsci::pal_npg",
    nejm   = "ggsci::pal_nejm",
    lancet = "ggsci::pal_lancet",
    jama   = "ggsci::pal_jama",
    aaas   = "ggsci::pal_aaas",
    d3     = "ggsci::pal_d3"
  )

  if (name %in% names(ggsci_map)) {
    if (requireNamespace("ggsci", quietly = TRUE)) {
      tryCatch({
        fn_name <- sub("ggsci::", "", ggsci_map[[name]])
        pal_fn  <- getExportedValue("ggsci", fn_name)
        return(pal_fn()(max(n, 1)))
      }, error = function(e) {
        cat("[PubPlot] ggsci palette failed, falling back to Set2\n")
        name <<- "Set2"
      })
    } else {
      cat("[PubPlot] ggsci not installed; falling back to Set2 palette\n")
      name <- "Set2"
    }
  }

  # RColorBrewer palettes
  tryCatch({
    max_colors <- RColorBrewer::brewer.pal.info[name, "maxcolors"]
    safe_n <- min(max(n, 3), max_colors)
    cols <- RColorBrewer::brewer.pal(safe_n, name)
    if (n > max_colors) cols <- colorRampPalette(cols)(n)
    return(cols)
  }, error = function(e) {
    # Last resort: ggplot2 default hue
    return(scales::hue_pal()(n))
  })
}

# Build a ggplot2 publication-ready DimPlot or other Seurat plot
build_pub_plot <- function(params) {
  plot_type      <- params$plot_type %||% "UMAP"
  group_by       <- params$group_by  %||% "seurat_clusters"
  features       <- bounded_plot_features(params$features)
  title_str      <- params$title     %||% ""
  subtitle_str   <- params$subtitle  %||% ""
  x_label        <- params$x_label   %||% NULL
  y_label        <- params$y_label   %||% NULL
  pt_size        <- as.numeric(params$pt_size   %||% 1.0)
  alpha_val      <- as.numeric(params$alpha     %||% 1.0)
  do_label       <- isTRUE(params$label)
  label_size     <- as.numeric(params$label_size %||% 4)
  do_repel       <- !isFALSE(params$repel)   # default TRUE
  legend_pos     <- params$legend_position  %||% "right"
  font_size      <- as.numeric(params$font_size %||% 12)
  palette_name   <- params$color_palette %||% "Set2"
  split_by       <- if (!is.null(params$split_by) && nchar(params$split_by) > 0) params$split_by else NULL
  ncol_val       <- if (!is.null(params$ncol)) {
    as.integer(bounded_plot_number(params$ncol, 1, 1, 6))
  } else NULL
  dot_scale_val  <- as.numeric(params$dot_scale %||% 6)
  log_scale_val  <- isTRUE(params$log_scale)
  top_n_val      <- as.integer(bounded_plot_number(params$top_n %||% 5, 5, 1, 10))

  n_groups <- tryCatch(length(levels(Idents(global_obj))), error = function(e) 8)
  palette_colors <- get_pub_palette(palette_name, max(n_groups, 8))

  p <- NULL

  if (plot_type == "UMAP") {
    dim_args <- list(
      object         = global_obj,
      reduction      = "umap",
      group.by       = group_by,
      pt.size        = pt_size,
      alpha          = alpha_val,
      label          = do_label,
      label.size     = label_size,
      repel          = do_repel,
      cols           = palette_colors
    )
    if (!is.null(split_by)) dim_args$split.by <- split_by
    if (!is.null(ncol_val)) dim_args$ncol <- ncol_val
    p <- do.call(DimPlot, dim_args)

  } else if (plot_type == "FeaturePlot") {
    if (is.null(features) || length(features) == 0) stop("Features required for FeaturePlot")
    valid_features <- intersect(features, rownames(global_obj))
    if (length(valid_features) == 0) stop("None of the requested features found in dataset")
    fp_args <- list(
      object   = global_obj,
      features = valid_features,
      pt.size  = pt_size,
      alpha    = alpha_val
    )
    if (log_scale_val) fp_args$log1p <- FALSE  # FeaturePlot takes log scale data already
    if (!is.null(split_by)) fp_args$split.by <- split_by
    if (!is.null(ncol_val)) fp_args$ncol <- ncol_val
    p <- do.call(FeaturePlot, fp_args)

  } else if (plot_type == "DotPlot") {
    if (is.null(features) || length(features) == 0) stop("Features required for DotPlot")
    valid_features <- intersect(features, rownames(global_obj))
    if (length(valid_features) == 0) stop("None of the requested features found in dataset")
    # Expression is a continuous scale, so it gets its own grey-to-blue ramp
    # rather than a colour from the categorical palette.
    p <- DotPlot(global_obj, features = valid_features, group.by = group_by,
                 dot.scale = dot_scale_val, cols = c("grey90", "#1f4e9a"))

  } else if (plot_type == "Heatmap") {
    if (is.null(features) || length(features) == 0) {
      stop("Explicit features are required for Heatmap preview/export; marker discovery runs as a durable DEG job.")
    }
    valid_features <- intersect(features, rownames(global_obj))
    if (length(valid_features) == 0) stop("None of the requested features found in dataset")
    # Saved scaled values cover the variable genes. DoHeatmap drops any other
    # gene, so scale just the requested ones for this plot.
    heatmap_obj <- global_obj
    scaled_genes <- tryCatch(rownames(LayerData(global_obj, layer = "scale.data")), error = function(e) character())
    if (length(setdiff(valid_features, scaled_genes)) > 0) {
      heatmap_obj <- DietSeurat(global_obj, features = valid_features, layers = c("counts", "data"),
                                assays = DefaultAssay(global_obj))
      heatmap_obj <- ScaleData(heatmap_obj, features = valid_features, verbose = FALSE)
    }
    # Group names sit flat and centred over their columns.
    p <- DoHeatmap(heatmap_obj, features = valid_features, group.by = group_by,
                   angle = 0, hjust = 0.5, vjust = 1.5, size = font_size / ggplot2::.pt)

  } else if (plot_type == "Violin") {
    if (is.null(features) || length(features) == 0) stop("Features required for Violin")
    valid_features <- intersect(features, rownames(global_obj))
    if (length(valid_features) == 0) stop("None of the requested features found in dataset")
    vln_args <- list(
      object   = global_obj,
      features = valid_features,
      group.by = group_by,
      pt.size  = 0,
      cols     = palette_colors
    )
    if (!is.null(split_by)) vln_args$split.by <- split_by
    if (!is.null(ncol_val)) vln_args$ncol <- ncol_val
    p <- do.call(VlnPlot, vln_args)

  } else {
    stop(paste("Unsupported plot type:", plot_type))
  }

  # Apply publication theme + labels. Several genes come back as a patchwork,
  # where `+` would style only the last panel; `&` styles every panel.
  multi_panel <- inherits(p, "patchwork")
  pub_theme <- theme_classic(base_size = font_size) +
    theme(
      legend.position  = legend_pos,
      plot.title       = element_text(face = "bold", hjust = 0.5),
      plot.subtitle    = element_text(hjust = 0.5, color = "grey40"),
      axis.title       = element_text(face = "bold"),
      panel.background = element_rect(fill = "white", color = NA),
      plot.background  = element_rect(fill = "white", color = NA),
      legend.background = element_rect(fill = "white", color = NA)
    )
  p <- if (multi_panel) p & pub_theme else p + pub_theme
  # A violin's groups are already named along x, so its legend only repeats
  # them; keep it when the violins are split by a second variable.
  if (plot_type == "Violin" && is.null(split_by)) {
    p <- if (multi_panel) p & theme(legend.position = "none") else p + theme(legend.position = "none")
  }
  # A heatmap's x axis is one column per cell: the classic theme would print
  # every cell name there. Scaled expression gets a diverging blue-white-red
  # scale centred on the gene's mean instead of Seurat's magenta and yellow.
  if (plot_type == "Heatmap") {
    p <- suppressMessages(p +
      theme(axis.text.x = element_blank(), axis.ticks.x = element_blank(),
            axis.line = element_blank(), axis.title.x = element_blank()) +
      scale_fill_gradient2(low = "#2166ac", mid = "white", high = "#b2182b", midpoint = 0,
                           na.value = "white", name = "Scaled") +
      # The groups are named above their columns; that legend only repeats them.
      guides(colour = "none"))
  }
  # Gene names along x are slanted so they never overlap; set after the theme
  # above, which would otherwise put them back flat.
  if (plot_type == "DotPlot") {
    # Two stacked legends (dot size and colour) are taller than a short
    # figure; tighter keys keep both inside it.
    p <- p + theme(axis.text.x = element_text(angle = 45, hjust = 1, vjust = 1),
                   legend.key.height = grid::unit(0.8, "lines"),
                   legend.key.width = grid::unit(0.8, "lines"),
                   legend.spacing.y = grid::unit(0.2, "lines"),
                   legend.title = element_text(size = rel(0.85)),
                   legend.text = element_text(size = rel(0.8)))
  }

  title_final <- if (nchar(title_str) > 0) title_str else NULL
  sub_final   <- if (nchar(subtitle_str) > 0) subtitle_str else NULL
  x_final     <- x_label
  y_final     <- y_label
  # Seurat labels a violin's axes "Identity" and "Expression Level"; say what they show.
  if (plot_type == "Violin") {
    if (is.null(x_final)) x_final <- if (identical(group_by, "seurat_clusters")) "Cluster" else group_by
    if (is.null(y_final)) y_final <- "Expression"
    if (!is.null(split_by) && !multi_panel) {
      p <- p + labs(fill = paste0(toupper(substr(split_by, 1, 1)), substring(split_by, 2)))
    }
  }

  # Seurat titles each violin or feature panel with its gene; an empty title
  # field keeps those rather than blanking them.
  if (multi_panel) {
    if (!is.null(title_final) || !is.null(sub_final)) {
      p <- p + patchwork::plot_annotation(title = title_final, subtitle = sub_final,
        theme = theme(plot.title = element_text(face = "bold", hjust = 0.5, size = font_size * 1.2),
                      plot.subtitle = element_text(hjust = 0.5, color = "grey40")))
    }
    if (!is.null(x_final)) p <- p & xlab(x_final)
    if (!is.null(y_final)) p <- p & ylab(y_final)
  } else if (plot_type %in% c("Violin", "FeaturePlot")) {
    if (!is.null(title_final)) p <- p + labs(title = title_final)
    if (!is.null(sub_final)) p <- p + labs(subtitle = sub_final)
    if (!is.null(x_final)) p <- p + xlab(x_final)
    if (!is.null(y_final)) p <- p + ylab(y_final)
  } else {
    p <- p + labs(title = title_final, subtitle = sub_final)
    if (!is.null(x_final)) p <- p + xlab(x_final)
    if (!is.null(y_final)) p <- p + ylab(y_final)
  }

  return(p)
}


# NULL-coalescing operator
`%||%` <- function(a, b) if (!is.null(a) && length(a) > 0 && a != "") a else b

#* Export a publication-ready figure to disk
#* @post /export-figure
#* @parser json
function(res, req) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))

  body <- req$body

  tryCatch({
    # Parse params
    format   <- body$format  %||% "png"
    # SECURITY: `format` becomes the output filename extension below, so it must
    # never be allowed to introduce a path component (`/`, `\`, `..`, NUL) or any
    # other arbitrary value. Whitelist the known-safe formats and REJECT anything
    # else with a clear error rather than silently coercing it — a coerced value
    # would hide a malformed/hostile request instead of surfacing it. The check
    # lives in is_allowed_export_format() (top of file) so the regression test
    # exercises the SAME predicate the endpoint uses.
    if (!is_allowed_export_format(format)) {
      res$status <- 400
      return(list(error = unsupported_export_format_message()))
    }
    width    <- bounded_plot_number(body$width %||% 8, 8, 1, 12)
    height   <- bounded_plot_number(body$height %||% 6, 6, 1, 12)
    dpi_val  <- as.integer(bounded_plot_number(body$dpi %||% 300, 300, 72, 600))
    if (!plot_pixel_budget_ok(width, height, dpi_val)) {
      res$status <- 400
      return(list(error = "Requested figure dimensions exceed the render budget."))
    }

    # Coerce features from JSON array to character vector
    features_raw <- body$features
    if (!is.null(features_raw) && length(features_raw) > 0) {
      body$features <- bounded_plot_features(features_raw)
    }

    # ── Collision-resistant, user/object-scoped export destination ──────────
    # SECURITY: the export directory segment is derived ONLY from the
    # server-injected X-Object-ID header. Express sets that header to a
    # server-derived state key (`user-<id>[:obj-<id>]`) on every proxied
    # request and OVERRIDES any client-supplied value, so it is trusted here.
    # R must NOT trust any client-supplied user/path/export header for this:
    # do not read an export dir, user id, or filename from the request body.
    # The segment is still sanitized as defense-in-depth.
    object_seg <- req$HTTP_X_OBJECT_ID
    if (is.null(object_seg) || nchar(object_seg) == 0) object_seg <- "DEFAULT"
    object_seg <- gsub("[^A-Za-z0-9._-]", "_", object_seg)

    export_dir <- file.path(getwd(), "..", "exports", object_seg)
    if (!dir.exists(export_dir)) dir.create(export_dir, recursive = TRUE)

    # plot_type is client-supplied — sanitize it to a safe filename segment.
    plot_type <- body$plot_type %||% "Plot"
    plot_type_safe <- gsub("[^A-Za-z0-9._-]", "_", plot_type)

    # A timestamp alone collides when two users (or one user firing twice)
    # export the same plot type within the same second. Append a random suffix
    # so concurrent same-second exports cannot overwrite each other.
    timestamp <- format(Sys.time(), "%Y%m%d_%H%M%S")
    rand_suffix <- paste0(sample(c(letters, 0:9), 16, replace = TRUE), collapse = "")
    file_name <- paste0(plot_type_safe, "_", timestamp, "_", rand_suffix, ".", format)
    file_path <- file.path(export_dir, file_name)
    file_path <- normalizePath(file_path, mustWork = FALSE)

    # Build the plot
    p <- build_pub_plot(body)

    # Open output device
    if (format == "pdf") {
      pdf(file_path, width = width, height = height)
    } else if (format == "svg") {
      svg(file_path, width = width, height = height)
    } else {
      png(file_path, width = width, height = height, units = "in", res = dpi_val)
    }
    print(p)
    dev.off()

    # Generate a 150dpi JPEG thumbnail for the gallery
    thumbnail_b64 <- tryCatch({
      if (!requireNamespace("base64enc", quietly = TRUE)) stop("base64enc missing")
      tmp_thumb <- tempfile(fileext = ".jpg")
      jpeg(tmp_thumb, width = 6, height = 4.5, units = "in", res = 150, quality = 85)
      print(p)
      dev.off()
      raw_bytes <- readBin(tmp_thumb, "raw", file.info(tmp_thumb)$size)
      b64 <- base64enc::base64encode(raw_bytes)
      unlink(tmp_thumb)
      paste0("data:image/jpeg;base64,", b64)
    }, error = function(e) {
      if (dev.cur() > 1) dev.off()
      ""
    })

    make_provenance(
      result = list(
        message      = paste("Successfully exported", plot_type, "to", file_name),
        file_name    = file_name,
        thumbnail_b64 = thumbnail_b64
      ),
      script_text = paste0(
        "# Export: ", plot_type, "\n",
        "p <- build_publication_plot(params)\n",
        if (format == "pdf") paste0("pdf('server-managed-export', width=", width, ", height=", height, ")\n")
        else paste0("png('server-managed-export', width=", width, ", height=", height, ", res=", dpi_val, ", units='in')\n"),
        "print(p)\ndev.off()\n"
      ),
      operation  = "export",
      parameters = as.list(body)
    )
  }, error = function(e) {
    if (dev.cur() > 1) dev.off()
    list(error = paste("Figure export failed:", e$message))
  })
}

#* Fast preview render — returns 150dpi JPEG base64 only (no file saved, no provenance)
#* @post /export-preview
#* @parser json
function(res, req) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Plot preview"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }

  body <- req$body
  if (!is.list(body)) {
    res$status <- 400
    return(list(error = "Plot preview parameters are required."))
  }

  # Coerce features
  features_raw <- body$features
  if (!is.null(features_raw) && length(features_raw) > 0) {
    body$features <- bounded_plot_features(features_raw)
  }

  tmp_file <- NULL
  plot_device <- NULL
  tryCatch({
    if (!requireNamespace("base64enc", quietly = TRUE)) {
      stop("Package 'base64enc' must be installed for preview rendering.")
    }

    p <- build_pub_plot(body)

    # Drawn at the export size so text (in points) looks as it will in
    # print; only the resolution is lowered to keep previews quick.
    preview_width  <- bounded_plot_number(body$width %||% 6, 6, 1, 12)
    preview_height <- bounded_plot_number(body$height %||% 4.5, 4.5, 1, 12)
    preview_res    <- as.integer(bounded_plot_number(body$res %||% 150, 150, 48, 150))
    tmp_file <- tempfile(fileext = ".jpg")
    jpeg(tmp_file, width = preview_width, height = preview_height, units = "in", res = preview_res, quality = 85)
    plot_device <- dev.cur()
    print(p)
    dev.off(which = plot_device)
    plot_device <- NULL

    raw_bytes <- readBin(tmp_file, "raw", file.info(tmp_file)$size)
    b64 <- base64enc::base64encode(raw_bytes)
    list(result = list(base64 = paste0("data:image/jpeg;base64,", b64)))

  }, error = function(e) {
    list(error = paste("Preview failed:", e$message))
  }, finally = {
    if (!is.null(plot_device) && plot_device %in% dev.list()) {
      try(dev.off(which = plot_device), silent = TRUE)
    }
    if (!is.null(tmp_file) && file.exists(tmp_file)) unlink(tmp_file)
  })
}

#* @post /render-plot-base64
#* @parser json
function(res, req) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Base64 plot render"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }

  body <- req$body
  parsed <- tryCatch({
    if (!is.list(body)) stop("Plot render parameters are required.")
    list(
      plot_type = public_choice(
        public_scalar_text(body$plot_type, "plot_type"),
        "plot_type",
        c("UMAP", "FeaturePlot", "Violin")
      ),
      features = bounded_plot_features(body$features),
      group_by = if (is.null(body$group_by) || identical(body$group_by, "")) {
        NULL
      } else {
        public_metadata_column(global_obj, body$group_by, "group_by")
      },
      width = bounded_plot_number(body$width, 6, 1, 12),
      height = bounded_plot_number(body$height, 5, 1, 12),
      resolution = bounded_plot_number(body$res, 150, 72, 300)
    )
  }, error = identity)
  if (inherits(parsed, "error")) return(public_validation_response(res, parsed))
  plot_type <- parsed$plot_type
  features <- parsed$features
  group_by <- parsed$group_by
  width <- parsed$width
  height <- parsed$height
  resolution <- parsed$resolution

  if (!plot_pixel_budget_ok(width, height, resolution)) {
    res$status <- 400
    return(list(error = "Requested plot dimensions exceed the render budget."))
  }

  tmp_file <- NULL
  plot_device <- NULL
  tryCatch({
    if (!requireNamespace("base64enc", quietly = TRUE)) {
      stop("Package 'base64enc' must be installed to use base64 rendering.")
    }

    tmp_file <- tempfile(fileext = ".png")
    png(tmp_file, width = width, height = height, units = "in", res = resolution)
    plot_device <- dev.cur()

    p <- NULL
    if (plot_type == "UMAP") {
      p <- DimPlot(global_obj, reduction = "umap", group.by = group_by,
                   label = TRUE, repel = TRUE)
    } else if (plot_type == "FeaturePlot") {
      valid_features <- intersect(as.character(unlist(features)), rownames(global_obj))
      if (length(valid_features) > 0) {
        p <- FeaturePlot(global_obj, features = valid_features[1])
      } else {
        stop("Feature not found.")
      }
    } else if (plot_type == "Violin") {
      valid_features <- intersect(as.character(unlist(features)), rownames(global_obj))
      if (length(valid_features) > 0) {
        p <- VlnPlot(global_obj, features = valid_features[1], group.by = group_by, pt.size = 0)
      } else {
        stop("Feature not found.")
      }
    } else {
      stop(paste("Unsupported plot type for base64:", plot_type))
    }

    print(p)
    dev.off(which = plot_device)
    plot_device <- NULL

    raw_bytes <- readBin(tmp_file, "raw", file.info(tmp_file)$size)
    b64 <- base64enc::base64encode(raw_bytes)
    list(result = list(base64 = paste0("data:image/png;base64,", b64)))

  }, error = function(e) {
    list(error = paste("Base64 Render failed:", e$message))
  }, finally = {
    if (!is.null(plot_device) && plot_device %in% dev.list()) {
      try(dev.off(which = plot_device), silent = TRUE)
    }
    if (!is.null(tmp_file) && file.exists(tmp_file)) unlink(tmp_file)
  })
}

#* Bit-Accurate Validation & Sanity Checks
#* @get /validate
function(res) {
  if (is.null(global_obj)) return(list(error = "No object loaded"))
  admission <- tryCatch(
    public_compute_admission(global_obj, "Validation"),
    error = identity
  )
  if (inherits(admission, "error")) {
    return(public_compute_admission_response(res, admission))
  }
  
  tryCatch({
    # Compute percent.mt if not already present
    if (!"percent.mt" %in% colnames(global_obj@meta.data)) {
      mark_live_session_changed()
      global_obj[["percent.mt"]] <<- PercentageFeatureSet(global_obj, pattern = "^[Mm][Tt]-")
    }
    
    cell_count <- ncol(global_obj)
    feature_count <- nrow(global_obj)
    median_genes <- round(median(global_obj$nFeature_RNA), 2)
    median_counts <- round(median(global_obj$nCount_RNA), 2)
    mean_mt <- round(mean(global_obj$percent.mt), 4)
    
    # Sparsity
    counts_mat <- GetAssayData(global_obj, layer = "counts")
    nnz <- length(counts_mat@x)
    total <- as.numeric(nrow(counts_mat)) * as.numeric(ncol(counts_mat))
    sparsity <- round((1 - nnz / total) * 100, 2)
    
    # Check for normalized data
    has_normalized <- tryCatch({
      d <- GetAssayData(global_obj, layer = "data")
      !identical(d, counts_mat)
    }, error = function(e) FALSE)
    
    # Check for PCA
    has_pca <- "pca" %in% names(global_obj@reductions)
    pca_stdevs <- if (has_pca) {
      tryCatch(
        if (existsFunction("Stdev")) Stdev(global_obj, reduction = "pca")
        else if (existsFunction("Stdevs")) Stdevs(global_obj, reduction = "pca")
        else global_obj[["pca"]]@stdev,
        error = function(e) global_obj[["pca"]]@stdev
      )
    } else {
      NA
    }
    pca_variance <- if (has_pca && !any(is.na(pca_stdevs))) round(pca_stdevs[1]^2 / sum(pca_stdevs^2) * 100, 3) else NA

    
    # Check for clusters
    has_clusters <- "seurat_clusters" %in% colnames(global_obj@meta.data)
    n_clusters <- if (has_clusters) length(unique(global_obj$seurat_clusters)) else NA
    
    # Check for UMAP
    has_umap <- "umap" %in% names(global_obj@reductions)
    
    make_provenance(
      result = list(
        cell_count = cell_count,
        feature_count = feature_count,
        median_genes = median_genes,
        median_counts = median_counts,
        mito_mean = paste0(mean_mt, "%"),
        sparsity = paste0(sparsity, "%"),
        has_normalized = has_normalized,
        has_pca = has_pca,
        pca_top_variance = if (!is.na(pca_variance)) paste0(pca_variance, "%") else "N/A",
        has_clusters = has_clusters,
        n_clusters = if (!is.na(n_clusters)) n_clusters else "N/A",
        has_umap = has_umap,
        pipeline_steps = paste(
          c("load",
            if (has_normalized) "normalize",
            if (has_pca) "pca",
            if (has_clusters) "cluster",
            if (has_umap) "umap"),
          collapse = " → "
        )
      ),
      script_text = "# Validation: extract bit-accurate metrics from current Seurat object",
      operation = "validation"
    )
  }, error = function(e) { res$status <- 500; list(error = paste("Validation failed:", e$message))
  })
}


