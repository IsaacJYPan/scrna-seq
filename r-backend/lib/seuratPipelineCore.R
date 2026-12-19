# Shared Seurat QC -> normalization -> PCA -> clustering -> UMAP computation.
# Used by the Plumber worker bridge (r-backend/plumber.R) and by the standalone
# cluster runner (r-backend/hpc-runner.R) so both execute identical analysis code.
# `read_gene_expression(input)` returns a matrix or a named 10x feature-type list;
# `save_rds(value, path)` writes the checkpoint at `output_path`.
# Strict parameter contract, mirroring SEURAT_PIPELINE_PARAM_SPEC in
# backend/seuratPipeline.js. R is the one place the record must match the
# computation, so an invalid value stops the run instead of being replaced by a
# default or clamped to a bound. The seed has a fixed default: no job path draws
# a random one.
SEURAT_PIPELINE_PARAMETER_SPEC <- list(
  stopAfter = list(type = "enum", values = c("qc", "normalize", "pca", "cluster", "umap"), default = "umap"),
  minCells = list(type = "int", min = 0, max = 10000, default = 3L),
  minFeatures = list(type = "int", min = 0, max = 100000, default = 200L),
  applyQcFilter = list(type = "bool", default = TRUE),
  minFeaturesFilter = list(type = "int", min = 0, max = 100000, default = 200L),
  maxFeaturesFilter = list(type = "int", min = 1, max = 1000000, default = 6000L),
  maxPercentMt = list(type = "number", min = 0, max = 100, default = 20),
  minCountsFilter = list(type = "int", min = 0, max = 10000000, default = 0L),
  integrationMethod = list(type = "enum", values = c("none", "cca", "rpca", "harmony"), default = "none"),
  integrationBatch = list(type = "enum", values = c("sample", "donor", "batch"), default = "sample"),
  normalizationMethod = list(type = "enum", values = c("LogNormalize", "SCTransform"), default = "LogNormalize"),
  scaleFactor = list(type = "int", min = 1, max = 10000000, default = 10000L),
  variableFeatures = list(type = "int", min = 50, max = 10000, default = 2000L),
  pcaDims = list(type = "int", min = 2, max = 100, default = 50L),
  clusterDims = list(type = "int", min = 2, max = 100, default = 15L),
  clusterResolution = list(type = "number", min = 0.01, max = 10, default = 0.8),
  umapDims = list(type = "int", min = 2, max = 100, default = 15L),
  umapComponents = list(type = "enum", values = c(2L, 3L), default = 2L),
  umapNeighbors = list(type = "int", min = 2, max = 200, default = 30L),
  umapMinDist = list(type = "number", min = 0, max = 1, default = 0.3),
  seed = list(type = "int", min = 0, max = 2147483647, default = 42L)
)

# Returns the effective parameters (every name in `parameter_names`, defaults applied to
# absent values). Unknown names and invalid values stop with a clear error.
validate_seurat_pipeline_parameters <- function(p, parameter_names = names(SEURAT_PIPELINE_PARAMETER_SPEC)) {
  if (is.null(p)) p <- list()
  if (!is.list(p)) stop("Pipeline parameters must be an object.", call. = FALSE)
  unknown <- setdiff(names(p), parameter_names)
  if (length(unknown)) stop(sprintf("Unknown pipeline parameter '%s'.", unknown[[1]]), call. = FALSE)
  out <- list()
  for (name in parameter_names) {
    spec <- SEURAT_PIPELINE_PARAMETER_SPEC[[name]]
    value <- p[[name]]
    if (is.null(value)) {
      out[[name]] <- spec$default
      next
    }
    invalid <- function(why) stop(sprintf("Invalid pipeline parameter '%s': %s.", name, why), call. = FALSE)
    if (length(value) != 1L || (!is.character(value) && is.na(value))) invalid("expected one value")
    if (identical(spec$type, "enum")) {
      if (!(value %in% spec$values)) invalid(paste("must be one of", paste(spec$values, collapse = ", ")))
      out[[name]] <- if (is.numeric(spec$values)) as.integer(value) else as.character(value)
    } else if (identical(spec$type, "bool")) {
      if (!is.logical(value)) invalid("must be true or false")
      out[[name]] <- value
    } else {
      if (!is.numeric(value) || !is.finite(value)) invalid("must be a finite number")
      if (identical(spec$type, "int") && value != round(value)) invalid("must be an integer")
      if (value < spec$min || value > spec$max) invalid(sprintf("must be between %s and %s", spec$min, spec$max))
      out[[name]] <- if (identical(spec$type, "int")) as.integer(value) else as.numeric(value)
    }
  }
  out
}

# The cell metadata columns a follow-on study can name (cell type, sample,
# condition columns), with their values when there are few enough to list.
describe_cell_metadata <- function(meta, max_columns = 80L, max_levels = 60L) {
  columns <- head(names(meta), max_columns)
  lapply(columns, function(name) {
    values <- meta[[name]]
    if (is.numeric(values) && !is.factor(values)) return(list(name = name, kind = "numeric"))
    levels <- unique(as.character(values[!is.na(values)]))
    numeric_like <- suppressWarnings(!anyNA(as.numeric(levels)))
    levels <- if (numeric_like) levels[order(as.numeric(levels))] else sort(levels)
    list(name = name, kind = "categorical", n_levels = length(levels),
         levels = if (length(levels) <= max_levels) as.list(levels) else list())
  })
}

# How well samples and conditions mix within clusters. A cluster made almost
# entirely of one condition cannot be compared across conditions, which is the
# usual sign that samples need integrating before per-cell-type comparisons.
cluster_sample_mixing <- function(clusters, samples, conditions, dominated = 0.9) {
  clusters <- as.character(clusters)
  share_of_top <- function(values) {
    per <- tapply(as.character(values), clusters, function(v) max(table(v)) / length(v))
    as.numeric(per)
  }
  by_condition <- share_of_top(conditions)
  by_sample <- share_of_top(samples)
  list(
    n_clusters = length(by_condition),
    clusters_one_condition = sum(by_condition >= dominated),
    clusters_one_sample = sum(by_sample >= dominated),
    threshold = dominated
  )
}

run_seurat_pipeline_core <- function(p, read_gene_expression, output_path,
                                     single_input = NULL, dataset_inputs = NULL,
                                     sample_names = NULL, condition_names = NULL,
                                     save_rds = saveRDS) {
  # ---- Read parameters ----
  multi_sample <- !is.null(dataset_inputs)
  effective <- validate_seurat_pipeline_parameters(p)
  stages <- c("qc", "normalize", "pca", "cluster", "umap")
  completed_stage <- effective$stopAfter
  stage <- match(completed_stage, stages)
  scalar_string <- function(value) is.character(value) && length(value) == 1L && !is.na(value) && nzchar(value)
  min_cells <- effective$minCells
  min_features <- effective$minFeatures
  apply_qc <- effective$applyQcFilter
  min_features_filter <- effective$minFeaturesFilter
  max_features_filter <- effective$maxFeaturesFilter
  max_percent_mt <- effective$maxPercentMt
  norm_method <- effective$normalizationMethod
  scale_factor <- effective$scaleFactor
  nfeatures <- effective$variableFeatures
  pca_dims <- effective$pcaDims
  cluster_dims <- effective$clusterDims
  cluster_res <- effective$clusterResolution
  umap_dims <- effective$umapDims
  umap_components <- effective$umapComponents
  umap_neighbors <- effective$umapNeighbors
  umap_min_dist <- effective$umapMinDist
  used_seed <- effective$seed
  # Prefer RNA for analysis. Preserve auxiliary tags only for a single
  # capture, since tags and antibody panels can be reused across captures.
  read_capture <- function(key, project) {
    layers <- read_gene_expression(key)
    rna <- if (!is.list(layers)) layers else if ("Gene Expression" %in% names(layers)) {
      layers[["Gene Expression"]]
    } else layers[[1]]
    obj <- CreateSeuratObject(counts = rna, project = project,
                              min.cells = min_cells, min.features = min_features)
    if (!multi_sample && is.list(layers) && "Gene Expression" %in% names(layers)) {
      tags <- c("Multiplexing Capture" = "HTO", "Antibody Capture" = "ADT",
                "spliced" = "spliced", "unspliced" = "unspliced",
                "Negative Control Codeword" = "ControlCodeword",
                "Negative Control Probe" = "ControlProbe")
      for (kind in intersect(names(tags), names(layers))) {
        counts <- layers[[kind]]
        # Read10X_h5 can drop dimensions and the feature ID for a singleton.
        if (is.null(dim(counts))) {
          warning("Skipping a single auxiliary feature without a feature ID.")
          next
        }
        if (anyDuplicated(colnames(counts)) || !setequal(colnames(counts), colnames(rna))) {
          stop("Feature barcode IDs do not match RNA.")
        }
        obj[[tags[[kind]]]] <- CreateAssay5Object(counts = counts[, colnames(obj), drop = FALSE])
      }
    }
    section <- attr(layers,"section_fields",exact=TRUE)
    if (!is.null(section)) {
      obj <- SeuratObject::AddMetaData(obj,section[colnames(obj),,drop=FALSE])
      obj$field <- project
    }
    ref <- attr(layers,"reference_fields",exact=TRUE)
    if (!is.null(ref)) {
      if (multi_sample) stop("Use reference bundles as single captures.")
      obj <- SeuratObject::AddMetaData(obj,ref[colnames(obj),,drop=FALSE])
    }
    fields <- attr(layers,"study_fields",exact=TRUE)
    if (!is.null(fields)) {
      if (!multi_sample || !identical(fields$sample_id,project))
        stop("Prepared study sample ID must match its multi-sample name.")
      for (key in setdiff(names(fields),"sample_id")) obj[[key]] <- rep(fields[[key]],ncol(obj))
    }
    cis <- attr(layers,"cis_prior",exact=TRUE)
    if (!is.null(cis)) {
      if (multi_sample) stop("Use one capture with an attached target module.")
      obj@misc$cis_prior <- cis
    }
    nn <- attr(layers,"nichenet",exact=TRUE)
    if (!is.null(nn)) {
      if (multi_sample && min_cells!=0) stop("Set minCells to zero to compare NicheNet feature sets.")
      obj@misc$nichenet <- nn
    }
    hd <- attr(layers,"hd_segments",exact=TRUE)
    if (!is.null(hd)) {
      if (multi_sample) stop("Analyze one 2 um region per capture.")
      obj <- SeuratObject::AddMetaData(obj,hd[colnames(obj),,drop=FALSE])
      obj@misc$hd_stain <- attr(layers,"hd_stain",exact=TRUE)
      obj@misc$hd_shared <- attr(layers,"hd_shared",exact=TRUE)
    }
    paired_clone <- attr(layers,"paired_clonotype",exact=TRUE)
    if (!is.null(paired_clone)) obj$paired_clonotype <- unname(paired_clone[colnames(obj)])
    geometry <- attr(layers,"xenium_geometry",exact=TRUE)
    if (!is.null(geometry)) {
      if (multi_sample) stop("Use one Xenium section at a time.")
      geometry <- geometry[colnames(obj),,drop=FALSE]
      obj <- SeuratObject::AddMetaData(obj,geometry)
      if (!is.null(attr(layers,"unassigned",exact=TRUE)))
        obj@misc$xenium_unassigned <- attr(layers,"unassigned",exact=TRUE)
      molecules <- attr(layers,"molecules",exact=TRUE)
      if (!is.null(molecules)) {
        obj@misc$xenium_molecules <- molecules
        obj@misc$xenium_molecule_ids <- colnames(rna)
      }
      boundaries <- attr(layers,"boundaries",exact=TRUE)
      if (!is.null(boundaries)) {
        boundaries[,1] <- match(colnames(rna)[boundaries[,1]],colnames(obj))
        obj@misc$xenium_boundaries <- boundaries[!is.na(boundaries[,1]),,drop=FALSE]
        obj@misc$xenium_boundary_ids <- colnames(obj)
      }
      obj$field <- "xenium"
      obj[["xenium"]] <- SeuratObject::CreateFOV(geometry[c("x","y")],type="centroids",assay="RNA")
    }
    obj
  }
  # ---- Load counts ----
  if (multi_sample) {
    sample_objects <- lapply(seq_along(dataset_inputs), function(index) {
      input <- dataset_inputs[[index]]
      sample_name <- sample_names[[index]]
      sample_obj <- read_capture(input$storage_key, sample_name)
      sample_obj$sample_id <- sample_name
      sample_obj$condition <- condition_names[[index]]
      sample_obj$donor_code <- if (scalar_string(input$donor_code)) as.character(input$donor_code)[1] else NA_character_
      sample_obj$batch <- if (scalar_string(input$batch)) as.character(input$batch)[1] else NA_character_
      sample_obj
    })
    sections <- vapply(sample_objects,function(z) "landmark" %in% names(z[[]]),logical(1))
    if (any(sections) && !all(sections)) stop("Prepare positions for all sections.")
    if (all(sections)) {
      annotations <- lapply(sample_objects,function(z) intersect(c("cell_type","niches"),names(z[[]])))
      if (!all(vapply(annotations,identical,logical(1),annotations[[1]])))
        stop("Use the same annotation columns for every section.")
    }
    study_fields <- lapply(sample_objects,function(z)
      intersect(c("time","age","exposure","adjustment","genotype","stratum"),names(z[[]])))
    if (!all(vapply(study_fields,identical,logical(1),study_fields[[1]])))
      stop("Supply the same study fields on all captures.")
    prepared <- which(vapply(sample_objects,function(z) !is.null(z@misc$nichenet),logical(1)))
    if (length(prepared)>1) stop("Prepare exactly one capture with the common NicheNet prior.")
    if (length(prepared) && !all(vapply(sample_objects,function(z)
        setequal(rownames(z),rownames(sample_objects[[1]])),logical(1))))
      stop("Use the same measured gene universe in every NicheNet capture.")
    obj <- merge(
      x = sample_objects[[1]],
      y = sample_objects[-1],
      add.cell.ids = sprintf("sample%02d", seq_along(sample_objects)),
      merge.data = FALSE
    )
    if (length(prepared)) {
      obj@misc$nichenet <- sample_objects[[prepared]]@misc$nichenet
      obj@misc$nichenet$multi_sample <- TRUE
    }
    rm(sample_objects);invisible(gc())
    # Join before retaining the raw snapshot so raw/global can share immutable
    # count storage rather than keeping both split and joined count copies.
    obj<-JoinLayers(obj);invisible(gc())
  } else {
    obj <- read_capture(single_input, "SeuratProject")
  }
  raw_obj <- obj
  warnings <- c()
  pre_filter_cells <- ncol(obj)

  # ---- Quality control ----
  # PercentageFeatureSet returns 0 for every cell when no feature matches
  # (Ensembl IDs, other naming schemes), which would make a percent.mt filter
  # silently pass everything. Count the matches and say so instead.
  mt_feature_count <- sum(grepl("^[Mm][Tt]-", rownames(obj)))
  mt_ok <- mt_feature_count > 0L
  if (mt_ok) {
    tryCatch({
      obj[["percent.mt"]] <- PercentageFeatureSet(obj, pattern = "^[Mm][Tt]-")
    }, error = function(e) {
      mt_ok <<- FALSE
      warnings <<- c(warnings, "percent.mt could not be computed")
      obj[["percent.mt"]] <<- 0
    })
  } else {
    warnings <- c(
      warnings,
      "No mitochondrial genes (MT- or mt- prefix) were found; percent.mt is unavailable and is not a QC criterion."
    )
    obj[["percent.mt"]] <- 0
  }

  qc_before <- lapply(obj@meta.data[, c("nCount_RNA", "nFeature_RNA", "percent.mt"), drop = FALSE], qc_distribution)
  sample_qc <- if (multi_sample) lapply(split(obj[[]], obj$sample_id), function(m) list(
    sample = as.character(m$sample_id[1]),
    condition = as.character(m$condition[1]),
    cells = nrow(m),
    counts = qc_distribution(m$nCount_RNA),
    genes = qc_distribution(m$nFeature_RNA),
    mitochondrial = qc_distribution(m$percent.mt)
  )) else list()
  if (apply_qc && !mt_ok && max_percent_mt < 100) {
    stop(
      "maxPercentMt filtering needs mitochondrial genes, but none matched the MT- prefix. ",
      "Set maxPercentMt to 100 or turn off QC filtering.",
      call. = FALSE
    )
  }
  if (apply_qc) {
    keep <- obj$nFeature_RNA >= min_features_filter &
      obj$nFeature_RNA <= max_features_filter &
      obj$percent.mt <= max_percent_mt & obj$nCount_RNA >= effective$minCountsFilter
    if (sum(keep) < 3) stop("QC filtering would leave fewer than 3 cells.")
    obj <- subset(obj, cells = colnames(obj)[keep])
    # Recorded so the QC page shows the thresholds this analysis actually used.
    if (is.null(obj@misc$cairn_pipeline)) obj@misc$cairn_pipeline <- list()
    obj@misc$cairn_pipeline$qc <- TRUE
    obj@misc$cairn_pipeline$qc_thresholds <- list(
      maxPercentMt = max_percent_mt, minFeatures = min_features_filter,
      maxFeatures = max_features_filter, minCounts = effective$minCountsFilter
    )
  }
  post_filter_cells <- ncol(obj)
  invisible(gc())

  # ---- Normalize ----
  set.seed(used_seed)
  npcs <- 0L
  if(stage >= 2L) {
  if(multi_sample){obj<-JoinLayers(obj);invisible(gc())}
  if (norm_method == "SCTransform") {
    obj <- SCTransform(obj, verbose = FALSE)
  } else {
    obj <- NormalizeData(obj, normalization.method = norm_method, scale.factor = scale_factor, verbose = FALSE)
    invisible(gc())
    obj <- FindVariableFeatures(obj, selection.method = "vst", nfeatures = nfeatures, verbose = FALSE)
    invisible(gc())
    obj <- ScaleData(obj, features = VariableFeatures(obj), block.size = 256L, verbose = FALSE)
    invisible(gc())
  }
  }

  # ---- PCA ----
  if(stage >= 3L) {
  npcs <- min(pca_dims, ncol(obj) - 1, nrow(obj) - 1, 100, na.rm = TRUE)
  if (is.na(npcs) || npcs < 2) stop("Insufficient cells/features for PCA.")
  obj <- RunPCA(obj, features = VariableFeatures(object = obj), npcs = npcs, seed.use = used_seed, verbose = FALSE)
  }

  # ---- Integrate samples ----
  # CCA and RPCA follow Seurat v5 integration
  # (satijalab.org/seurat/articles/seurat5_integration): split the counts by
  # batch, then IntegrateLayers on the shared PCA. Harmony uses its own Seurat
  # interface (RunHarmony, github.com/immunogenomics/harmony), which corrects
  # the PCA embedding by batch. Clustering and UMAP then use the integrated
  # reduction.
  graph_reduction <- "pca"
  integration <- effective$integrationMethod
  batch_column <- c(sample = "sample_id", donor = "donor_code", batch = "batch")[[effective$integrationBatch]]
  n_batches <- NA_integer_
  if (stage >= 4L && integration != "none") {
    if (!multi_sample) stop("Sample integration needs a multi-sample analysis.", call. = FALSE)
    if (norm_method != "LogNormalize") stop("Sample integration runs on LogNormalize data; choose LogNormalize.", call. = FALSE)
    batches <- as.character(obj[[batch_column, drop = TRUE]])
    if (anyNA(batches) || any(!nzchar(batches))) {
      stop(sprintf("Integrating by %s needs a %s for every sample in the sample sheet.", effective$integrationBatch, effective$integrationBatch), call. = FALSE)
    }
    n_batches <- length(unique(batches))
    if (n_batches < 2L) stop(sprintf("Integrating by %s needs at least two different values.", effective$integrationBatch), call. = FALSE)
    if (integration == "harmony" && !requireNamespace("harmony", quietly = TRUE)) {
      stop("Harmony integration needs the harmony R package, which is not installed in this R runtime.", call. = FALSE)
    }
    graph_reduction <- paste0("integrated.", integration)
    if (integration == "harmony") {
      set.seed(used_seed)
      obj <- harmony::RunHarmony(obj, group.by.vars = batch_column, reduction.use = "pca",
                                 dims.use = seq_len(npcs), reduction.save = graph_reduction, verbose = FALSE)
    } else {
      integration_features <- VariableFeatures(obj)
      obj[["RNA"]] <- split(obj[["RNA"]], f = batches)
      obj <- IntegrateLayers(
        object = obj,
        method = switch(integration, cca = CCAIntegration, rpca = RPCAIntegration),
        orig.reduction = "pca", new.reduction = graph_reduction,
        features = integration_features, dims = seq_len(npcs), verbose = FALSE
      )
      obj <- JoinLayers(obj)
    }
    invisible(gc())
  }

  # ---- Cluster ----
  if(stage >= 4L) {
  avail_dims <- ncol(Embeddings(obj, graph_reduction))
  cdims <- min(cluster_dims, avail_dims)
  obj <- FindNeighbors(obj, reduction = graph_reduction, dims = 1:cdims, verbose = FALSE)
  obj <- FindClusters(obj, resolution = cluster_res, random.seed = used_seed, verbose = FALSE)
  }

  # ---- UMAP ----
  if(stage >= 5L) {
  avail_dims <- ncol(Embeddings(obj, graph_reduction))
  udims <- min(umap_dims, avail_dims)
  un <- min(umap_neighbors, ncol(obj) - 1, na.rm = TRUE)
  if (is.na(un) || un < 2) stop("Insufficient cells for UMAP.")
  obj <- RunUMAP(obj, reduction = graph_reduction, dims = 1:udims, n.components = umap_components,
                 n.neighbors = un, min.dist = umap_min_dist, seed.use = used_seed, verbose = FALSE)
  }

  # ---- Save checkpoint ----
  safe_path <- output_path
  save_rds(list(global = obj, raw = raw_obj), safe_path)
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
  cluster_counts <- if("seurat_clusters" %in% colnames(obj@meta.data)) table(obj$seurat_clusters) else integer()
  count_checks <- lapply(Layers(raw_obj[[DefaultAssay(raw_obj)]],search="^counts"),function(layer) {
    counts <- LayerData(raw_obj,layer=layer)
    values <- if(inherits(counts,"sparseMatrix"))counts@x else as.numeric(counts)
    c(nonfinite=any(!is.finite(values)),negative=any(values<0),integer=all(is.finite(values)&values==round(values)))
  })

  # ---- Summarize ----
  summary_out <- list(
    completed_stage = completed_stage,
    diagnostics = list(
      sample_qc = unname(sample_qc),
      qc_before = qc_before,
      qc_after = lapply(obj@meta.data[, c("nCount_RNA", "nFeature_RNA", "percent.mt"), drop = FALSE], qc_distribution),
      pca_variance = if (stage >= 3L) as.list(as.numeric(Stdev(obj, "pca")^2 / sum(Stdev(obj, "pca")^2))) else list(),
      pca_variance_basis = "fraction_among_stored_PCs",
      cluster_sizes = as.list(cluster_counts),
      checks = list(
        contains_nonfinite_counts = any(vapply(count_checks, function(x) x[["nonfinite"]], logical(1))),
        negative_counts = any(vapply(count_checks, function(x) x[["negative"]], logical(1))),
        integer_counts = all(vapply(count_checks, function(x) x[["integer"]], logical(1))),
        doublets_assessed = FALSE,
        ambient_rna_assessed = FALSE,
        batch_effects_assessed = multi_sample && stage >= 4L
      )
    ),
    n_cells = ncol(obj),
    n_features = nrow(obj),
    pre_filter_cells = pre_filter_cells,
    post_filter_cells = post_filter_cells,
    percent_mt_available = mt_ok,
    n_mt_features = as.integer(mt_feature_count),
    n_variable_features = length(VariableFeatures(obj)),
    n_pcs = npcs,
    n_clusters = length(cluster_counts),
    cluster_sizes = as.list(as.integer(cluster_counts)),
    reductions = as.list(names(obj@reductions)),
    cell_metadata = describe_cell_metadata(obj[[]]),
    normalization_method = norm_method,
    resolution = cluster_res,
    used_seed = used_seed
  )
  if (multi_sample) {
    summary_out$integration <- list(method = integration, batch = effective$integrationBatch,
                                    n_batches = if (is.na(n_batches)) NULL else n_batches, reduction = graph_reduction)
    if (stage >= 4L) summary_out$sample_mixing <- cluster_sample_mixing(obj$seurat_clusters, obj$sample_id, obj$condition)
    condition_counts <- table(condition_names)
    summary_out$n_samples <- length(dataset_inputs)
    summary_out$conditions <- as.list(names(condition_counts))
    summary_out$samples_per_condition <- lapply(seq_along(condition_counts), function(index) {
      list(condition = names(condition_counts)[[index]], n = as.integer(condition_counts[[index]]))
    })
  }

  response_out <- list(
    ok = TRUE,
    summary = summary_out,
    # The parameters this run actually used. The worker refuses to record a run
    # whose effective parameters differ from the ones it requested.
    effective_parameters = effective,
    warnings = as.list(warnings),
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
  response_out
}

# Read10X_h5 makes names unique across all feature types. Recover the
# original gene names for paired velocity matrices before matching by name.
read_capture_h5 <- function(filename) {
  layers <- Seurat::Read10X_h5(filename)
  paired <- c("spliced","unspliced")
  file <- hdf5r::H5File$new(filename,mode="r")
  on.exit(file$close_all())
  if (file$exists("matrix") && file$exists("matrix/cairn_section_v1")) {
    group <- file[["matrix/cairn_section_v1"]]
    ids <- if (is.list(layers)) colnames(layers[["Gene Expression"]]) else colnames(layers)
    n <- length(ids)
    xy <- group[["xy"]]
    marks <- group[["landmark"]]
    if (n<2 || n>200000 || anyDuplicated(ids) || !identical(as.integer(xy$dims),c(n,2L)) ||
        !identical(as.integer(marks$dims),n)) stop("Invalid section dimensions.")
    xy <- xy[,]
    marks <- marks[]
    if (!is.numeric(xy) || any(!is.finite(xy)) || anyDuplicated(xy) || !is.character(marks) ||
        anyNA(marks) || any(!grepl("^[A-Za-z0-9_.-]{0,64}$",marks)) || anyDuplicated(marks[nzchar(marks)]))
      stop("Invalid section landmarks or coordinates.")
    section <- data.frame(x=xy[,1],y=xy[,2],landmark=marks,row.names=ids)
    for (key in c("cell_type","niches")) {
      if (!group$exists(key)) next
      values <- group[[key]]
      if (!identical(as.integer(values$dims),n)) stop("Invalid section annotation dimensions.")
      values <- values[]
      if (!is.character(values) || anyNA(values) ||
          any(!grepl("^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$",values))) stop("Invalid section labels.")
      section[[key]] <- values
    }
    attr(layers,"section_fields") <- section
  }
  if (file$exists("matrix") && file$exists("matrix/cairn_reference_v1")) {
    if (is.list(layers)) stop("Use a reference bundle with gene expression only.")
    annot <- file[["matrix/cairn_reference_v1"]]
    labels <- annot[["labels"]]
    depth <- annot[["depth"]]
    nr <- as.integer(labels$dims)
    if (length(nr)!=1 || nr<2 || nr>=ncol(layers) || !identical(as.integer(depth$dims),nr))
      stop("Invalid reference dimensions.")
    nq <- ncol(layers)-nr
    labels <- labels[]
    depth <- depth[]
    ids <- colnames(layers)
    if (!is.character(labels) || anyNA(labels) || length(unique(labels))<2 ||
        !all(grepl("^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$",labels)) ||
        !is.numeric(depth) || any(!is.finite(depth)) || any(depth!=floor(depth)) ||
        any(depth<Matrix::colSums(layers)[seq_len(nr)]) ||
        !all(startsWith(ids,c(rep("ref-",nr),rep("query-",nq)))))
      stop("Invalid reference labels, library sizes or roles.")
    fields <- data.frame(role=rep(c("reference","query"),c(nr,nq)),
                         cell_type=c(labels,rep(NA_character_,nq)),
                         reference_depth=c(depth,rep(NA_real_,nq)),row.names=ids)
    if (annot$exists("projection_gene") || annot$exists("projection_counts")) {
      symbol <- annot[["projection_gene"]]
      observed <- annot[["projection_counts"]]
      if (prod(as.numeric(symbol$dims))!=1 || !identical(as.integer(observed$dims),nr))
        stop("Invalid projection dimensions.")
      symbol <- symbol[]
      observed <- observed[]
      if (!is.character(symbol) || is.na(symbol) || !grepl("^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$",symbol) ||
          symbol %in% rownames(layers) || !is.numeric(observed) || any(!is.finite(observed)) ||
          any(observed<0 | observed!=floor(observed) | observed+Matrix::colSums(layers)[seq_len(nr)]>depth))
        stop("Invalid held-out reference data.")
      fields$projection_gene <- symbol
      fields$projection_counts <- c(observed,rep(NA_real_,nq))
    }
    if (annot$exists("xy")) {
      xy <- annot[["xy"]]
      if (!identical(as.integer(xy$dims),c(nq,2L))) stop("Invalid query coordinate dimensions.")
      xy <- xy[,]
      if (!is.numeric(xy) || any(!is.finite(xy)) || anyDuplicated(xy)) stop("Invalid query coordinates.")
      fields$x <- c(rep(NA_real_,nr),xy[,1])
      fields$y <- c(rep(NA_real_,nr),xy[,2])
    }
    attr(layers,"reference_fields") <- fields
  }
  if (file$exists("matrix") && file$exists("matrix/cairn_study_v1")) {
    dataset <- file[["matrix/cairn_study_v1"]]
    if (!identical(as.integer(dataset$dims),7L)) stop("Invalid study metadata dimensions.")
    values <- dataset[]
    if (!is.character(values) || anyNA(values) || any(nchar(values)>40) ||
        !grepl("^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$",values[1]) || !any(nzchar(values[-1])))
      stop("Invalid study metadata.")
    fields <- list(sample_id=values[1])
    keys <- c("sample_id","time","age","exposure","adjustment","genotype","stratum")
    for (i in which(nzchar(values) & seq_along(values)>1)) {
      if (i<=5) {
        value <- suppressWarnings(as.numeric(values[i]))
        if (!is.finite(value)) stop("Invalid numeric study value.")
      } else {
        value <- values[i]
        if (!grepl("^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$",value)) stop("Invalid study group.")
      }
      fields[[keys[i]]] <- value
    }
    attr(layers,"study_fields") <- fields
  }
  if (file$exists("matrix") && file$exists("matrix/cairn_cistarget_v1")) {
    g <- file[["matrix/cairn_cistarget_v1"]]
    dims <- g[["ranks"]]$dims
    if (length(dims)!=2 || dims[1]<100 || dims[1]>20000 || dims[2]<10 || dims[2]>500)
      stop("Invalid motif ranking dimensions.")
    read_vector <- function(key,n) {
      ds <- g[[key]]
      if (!identical(as.integer(ds$dims),as.integer(n))) stop("Invalid motif metadata dimensions.")
      ds[]
    }
    genes <- read_vector("genes",dims[2])
    motifs <- read_vector("motifs",dims[1])
    direct <- read_vector("direct",dims[1])
    universe <- read_vector("universe",1)
    hash <- read_vector("sha256",1)
    ranks <- g[["ranks"]][,]
    for (ids in list(genes,motifs)) {
      if (!is.character(ids) || anyNA(ids) || anyDuplicated(ids) ||
          any(!grepl("^[A-Za-z0-9][A-Za-z0-9_.:+()-]{0,199}$",ids))) stop("Invalid gene or motif IDs.")
    }
    if (!is.numeric(direct) || !all(direct %in% 0:1) || sum(direct)<1 ||
        !is.numeric(universe) || !universe %in% 1000:100000 || !grepl("^[a-f0-9]{64}$",hash) ||
        !is.numeric(ranks) || any(!is.finite(ranks)) || any(ranks!=floor(ranks) | ranks<0 | ranks>=universe) ||
        any(apply(ranks,1,anyDuplicated)>0)) stop("Invalid motif ranks or annotations.")
    dimnames(ranks) <- list(motifs,gsub("[_|]","-",genes))
    if (anyDuplicated(colnames(ranks))) stop("Ambiguous gene symbols.")
    attr(layers,"cis_prior") <- list(ranks=ranks,direct=as.logical(direct),universe=universe,hash=hash)
  }
  if (file$exists("matrix") && file$exists("matrix/cairn_nichenet_v1")) {
    prior <- file[["matrix/cairn_nichenet_v1"]]
    typ <- file[["matrix/features/feature_type"]][]
    genes <- file[["matrix/features/name"]][][typ=="Gene Expression"]
    if (anyNA(genes) || anyDuplicated(gsub("[_|]","-",genes))) stop("Ambiguous NicheNet genes.")
    dims <- prior[["scores"]]$dims
    edges <- prior[["pairs"]]$dims
    if (length(dims)!=2 || dims[1]<20 || dims[2]<2 || prod(dims)>4e7 ||
        length(edges)!=2 || edges[2]!=2 || edges[1]<2 || edges[1]>1e5 ||
        !identical(as.integer(prior[["targets"]]$dims),as.integer(dims[1])) ||
        !identical(as.integer(prior[["ligands"]]$dims),as.integer(dims[2])) ||
        !identical(as.integer(prior[["sha256"]]$dims),2L)) stop("Invalid NicheNet dimensions.")
    ids <- function(x) {
      if (!is.numeric(x) || any(!is.finite(x)) || any(x<1 | x>length(genes) | x!=floor(x)))
        stop("Invalid gene indices.")
      gsub("[_|]","-",genes[x])
    }
    targets <- ids(prior[["targets"]][])
    ligands <- ids(prior[["ligands"]][])
    pairs <- prior[["pairs"]][,]
    scores <- prior[["scores"]][,]
    hashes <- prior[["sha256"]][]
    network <- data.frame(ligand=ids(pairs[,1]),receptor=ids(pairs[,2]))
    if (anyDuplicated(targets) || anyDuplicated(ligands) || !setequal(network$ligand,ligands) ||
        !all(grepl("^[0-9a-f]{64}$",hashes)) || !is.numeric(scores) ||
        any(!is.finite(scores)) || any(scores<0)) stop("Invalid NicheNet resource.")
    dimnames(scores) <- list(targets,ligands)
    bundle <- list(scores=scores,network=unique(network),sha256=hashes)
    if (prior$exists("lr_weights") || prior$exists("weights_sha256")) {
      if (!identical(as.integer(prior[["lr_weights"]]$dims),as.integer(edges[1])) ||
          !identical(as.integer(prior[["weights_sha256"]]$dims),1L) || anyDuplicated(network))
        stop("Invalid weighted NicheNet dimensions.")
      w <- prior[["lr_weights"]][]
      hash <- prior[["weights_sha256"]][]
      if (!is.numeric(w) || any(!is.finite(w)) || any(w<0) ||
          !is.character(hash) || !grepl("^[a-f0-9]{64}$",hash)) stop("Invalid NicheNet weights.")
      bundle$weights <- w
      bundle$weights_sha256 <- hash
    }
    attr(layers,"nichenet") <- bundle
  }
  if (file$exists("matrix") && file$exists("matrix/cairn_hd_segments_v1")) {
    cells <- if (is.list(layers)) colnames(layers[["Gene Expression"]]) else colnames(layers)
    ds <- file[["matrix/cairn_hd_segments_v1"]]
    if (length(cells)>100000 || !identical(as.integer(ds$dims),length(cells)) ||
        !all(grepl("^s_002um_[0-9]{5}_[0-9]{5}-[0-9]+$",cells))) stop("Invalid 2 um region.")
    ids <- ds[]
    if (!is.numeric(ids) || any(!is.finite(ids)) || any(ids<0 | ids>999999999 | ids!=floor(ids)))
      stop("Invalid 2 um segment labels.")
    grid <- data.frame(array_row=as.integer(substr(cells,9,13)),array_col=as.integer(substr(cells,15,19)))
    if (anyDuplicated(grid)) stop("Duplicate HD bin coordinates.")
    if (file$exists("matrix/cairn_hd_stain_v1")) {
      ds <- file[["matrix/cairn_hd_stain_v1"]]
      if (length(ds$dims)!=2 || prod(ds$dims)>4000000 || any(ids!=0) ||
          file$exists("matrix/cairn_hd_shared_v1")) stop("Invalid HD stain dimensions or conflicting labels.")
      pixels <- ds[,]
      if (!is.numeric(pixels) || any(!is.finite(pixels)) || any(pixels<0 | pixels>1))
        stop("Use normalized grayscale intensities.")
      attr(layers,"hd_stain") <- list(image=pixels,barcodes=cells)
    }
    if (file$exists("matrix/cairn_hd_shared_v1")) {
      parts <- file[["matrix/cairn_hd_shared_v1"]]
      shape <- parts$dims
      if (length(shape)!=2 || shape[2]!=3 || shape[1]<2 || shape[1]>500000) stop("Invalid HD overlap dimensions.")
      v <- parts[,]
      if (!is.numeric(v) || any(!is.finite(v)) || any(v<=0) || any(v[,1:2]!=floor(v[,1:2])) ||
          any(v[,1]>length(ids)) || any(ids[v[,1]]!=0) || any(!v[,2] %in% ids) ||
          anyDuplicated(v[,1:2]) || min(table(v[,1]))<2 || any(rowsum(v[,3],v[,1])>1+1e-10))
        stop("Invalid HD overlap assignments.")
      attr(layers,"hd_shared") <- data.frame(barcode=cells[v[,1]],segment=v[,2],fraction=v[,3])
    }
    attr(layers,"hd_segments") <- data.frame(grid,segment_id=as.integer(ids),section="hd",row.names=cells)
  }
  if (file$exists("matrix") && file$exists("matrix/cairn_vdj_v1")) {
    cells <- if (is.list(layers)) colnames(layers[["Gene Expression"]]) else colnames(layers)
    ds <- file[["matrix/cairn_vdj_v1"]]
    if (!length(cells) || !identical(as.integer(ds$dims),length(cells))) stop("Invalid paired clonotype dimensions.")
    clones <- ds[]
    if (!is.character(clones) || anyNA(clones) || !all(grepl("^(unassigned|[TB]CR-[a-f0-9]{64})$",clones)))
      stop("Invalid paired clonotype identifiers.")
    attr(layers,"paired_clonotype") <- setNames(clones,cells)
  }
  if (file$exists("matrix") && file$exists("matrix/cairn_xenium_v1")) {
    if (!is.list(layers) || !all(c("Gene Expression","Negative Control Probe","Negative Control Codeword") %in% names(layers)))
      stop("Expected Xenium gene and control feature types.")
    cells <- colnames(layers[["Gene Expression"]])
    dataset <- file[["matrix/cairn_xenium_v1"]]
    if (!identical(as.integer(dataset$dims),c(length(cells),4L))) stop("Invalid Xenium geometry dimensions.")
    values <- dataset[,]
    if (!is.numeric(values) || any(!is.finite(values)) || anyDuplicated(values[,1:2,drop=FALSE]))
      stop("Invalid Xenium geometry.")
    dimnames(values) <- list(cells,c("x","y","cell_area","nucleus_area"))
    if (file$exists("matrix/cairn_xenium_q20")) {
      q <- file[["matrix/cairn_xenium_q20"]]
      u <- file[["matrix/cairn_xenium_unassigned"]]
      if (!identical(as.integer(q$dims),c(length(cells),3L)) || !identical(as.integer(u$dims),2L))
        stop("Invalid Xenium transcript dimensions.")
      q <- q[,]
      u <- u[]
      if (!is.numeric(q) || !is.numeric(u) || any(!is.finite(c(q,u))) ||
          any(c(q,u)<0 | c(q,u)!=floor(c(q,u))) || u[2]>u[1] ||
          any(q[,3]>q[,2] | q[,2]>q[,1]) || any(q[,2]!=Matrix::colSums(layers[["Gene Expression"]])))
        stop("Invalid Xenium transcript summaries.")
      colnames(q) <- c("gene_calls","gene_q20","nuclear_q20")
      values <- cbind(values,q)
      attr(layers,"unassigned") <- c(u,length(cells))
    }
    if (file$exists("matrix/cairn_molecules_v1")) {
      dataset <- file[["matrix/cairn_molecules_v1"]]
      dims <- dataset$dims
      if (length(dims)!=2 || dims[2]!=4 || dims[1]>1e6 || dims[1]<3)
        stop("Invalid Xenium molecule dimensions.")
      pts <- dataset[,]
      features <- file[["matrix/features/name"]][]
      types <- file[["matrix/features/feature_type"]][]
      if (!is.numeric(pts) || any(!is.finite(pts)) || any(pts[,1:2]!=floor(pts[,1:2])) ||
          any(pts[,1:2]<1) || any(pts[,1]>length(cells)) || any(pts[,2]>length(features)) ||
          length(unique(pts[,2]))>100 || !all(types[pts[,2]]=="Gene Expression"))
        stop("Check assigned Xenium molecules.")
      genes <- unique(pts[,2])
      names <- gsub("[_|]","-",features[genes])
      if (anyDuplicated(names) || !all(names %in% rownames(layers[["Gene Expression"]])))
        stop("Ambiguous molecule symbols.")
      for (i in seq_along(genes)) {
        counts <- tabulate(pts[pts[,2]==genes[i],1],length(cells))
        if (any(counts!=layers[["Gene Expression"]][names[i],])) stop("Molecule counts disagree with gene totals.")
      }
      attr(layers,"molecules") <- data.frame(index=pts[,1],gene=factor(pts[,2],levels=genes,labels=names),
                                             x=pts[,3],y=pts[,4])
    }
    multipart <- file$exists("matrix/cairn_boundaries_v2")
    if (multipart && file$exists("matrix/cairn_boundaries_v1")) stop("Conflicting polygon versions.")
    if (multipart || file$exists("matrix/cairn_boundaries_v1")) {
      vertices <- file[[if (multipart) "matrix/cairn_boundaries_v2" else "matrix/cairn_boundaries_v1"]]
      dims <- vertices$dims
      if (length(dims)!=2 || dims[2]!=(3+as.integer(multipart)) || dims[1]>1e6 || dims[1]<3*length(cells))
        stop("Invalid Xenium polygon dimensions.")
      v <- vertices[,]
      if (!is.numeric(v) || any(!is.finite(v)) || any(v[,1]!=floor(v[,1]) | v[,1]<1 | v[,1]>length(cells)))
        stop("Invalid Xenium vertices.")
      if (multipart && any(v[,4]<1 | v[,4]>1e6 | v[,4]!=floor(v[,4]))) stop("Invalid polygon parts.")
      n <- tabulate(v[,1],length(cells))
      if (any(n<3 | n>129)) stop("Check Xenium vertex counts.")
      attr(layers,"boundaries") <- v
    }
    attr(layers,"xenium_geometry") <- as.data.frame(values)
  }
  if (!is.list(layers) || !all(c("Gene Expression",paired) %in% names(layers))) return(layers)
  kinds <- file[["matrix/features/feature_type"]][]
  genes <- file[["matrix/features/name"]][]
  for (kind in paired) {
    ids <- genes[kinds==kind]
    if (length(ids)<2 || anyNA(ids) || any(!nzchar(ids)) || anyDuplicated(gsub("[_|]","-",ids)))
      stop("Velocity assays require unique, nonempty feature names.")
    rownames(layers[[kind]]) <- ids
  }
  layers
}

qc_distribution <- function(values) {
  values <- as.numeric(values)
  values <- values[is.finite(values)]
  if (!length(values)) return(NULL)
  as.list(setNames(
    as.numeric(quantile(values, c(0, .25, .5, .75, 1), names = FALSE)),
    c("min", "q25", "median", "q75", "max")
  ))
}

# Reuse the bounded per-sample diagnostic format for tissue sections.
spatial_qc_sections <- function(metadata, mt_available) {
  section <- if ("sample" %in% names(metadata)) as.character(metadata$sample) else rep("Section 1", nrow(metadata))
  unname(lapply(unique(section), function(name) {
    idx <- which(section == name)
    list(sample = name, cells = length(idx),
         counts = qc_distribution(metadata$nCount_Spatial[idx]),
         genes = qc_distribution(metadata$nFeature_Spatial[idx]),
         mitochondrial = if (mt_available) qc_distribution(metadata$percent.mt[idx]) else NULL)
  }))
}
