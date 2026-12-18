# Cluster marker genes: the analysis steps of the "seurat-markers" release.
#
# Each group (cluster) is compared with all other cells using Seurat's
# FindAllMarkers with a Wilcoxon rank-sum test. The input object is read and
# never changed: grouping is applied to a local copy. The endpoint in
# plumber.R handles the request, storage and completion receipt; everything
# that decides the scientific result is in this file.

cluster_markers_input_error <- function(message) {
  stop(structure(
    list(message = message, call = NULL),
    class = c("cluster_markers_input_error", "error", "condition")
  ))
}

# Settings arrive already validated by the server; they are clamped again here
# to fixed ranges and allowlists, never used to pick a function or column.
cluster_markers_params <- function(p) {
  as_num <- function(v, d, lo, hi) {
    x <- suppressWarnings(as.numeric(v))
    if (length(x) != 1 || is.na(x)) return(d)
    max(lo, min(hi, x))
  }
  as_int_or_null <- function(v, lo, hi) {
    if (is.null(v)) return(NULL)
    x <- suppressWarnings(as.integer(v))
    if (length(x) != 1 || is.na(x)) return(NULL)
    as.integer(max(lo, min(hi, x)))
  }
  as_bool <- function(v, d) {
    if (is.logical(v) && length(v) == 1 && !is.na(v)) return(v)
    d
  }
  group_by <- if (!is.null(p$groupBy)) as.character(p$groupBy)[1] else "seurat_clusters"
  if (is.na(group_by) || !grepl("^[A-Za-z][A-Za-z0-9_.-]{0,63}$", group_by)) group_by <- "seurat_clusters"
  assay <- if (!is.null(p$assay)) as.character(p$assay)[1] else "RNA"
  if (!assay %in% c("RNA", "SCT", "Spatial")) assay <- "RNA"
  list(
    group_by = group_by,
    assay = assay,
    test_use = "wilcox",
    only_pos = as_bool(p$onlyPositive, TRUE),
    min_pct = as_num(p$minPct, 0.1, 0, 1),
    logfc_threshold = as_num(p$logfcThreshold, 0.25, 0, 10),
    max_cells_per_ident = as_int_or_null(p$maxCellsPerIdent, 1, 100000),
    random_seed = as_int_or_null(p$randomSeed, 0, 2147483647),
    top_n = as.integer(as_num(p$topMarkersPerCluster, 10, 5, 50))
  )
}

# Returns the full marker table and the assay used.
find_cluster_markers <- function(input_obj, params) {
  if (!inherits(input_obj, "Seurat")) cluster_markers_input_error("Loaded object is not a Seurat object.")
  obj <- input_obj

  # ---- Choose the assay ----
  # The requested assay when the object has it, otherwise its default assay.
  assay_use <- if (params$assay %in% Assays(obj)) params$assay else DefaultAssay(obj)
  DefaultAssay(obj) <- assay_use

  # ---- Set the groups to compare ----
  # "seurat_clusters" uses the clustering column; "ident" uses the object's
  # current identities as they are. At least two groups are needed.
  if (params$group_by == "seurat_clusters") {
    if (!"seurat_clusters" %in% colnames(obj@meta.data)) {
      cluster_markers_input_error("Group field 'seurat_clusters' not found. Run clustering first.")
    }
    Idents(obj) <- obj$seurat_clusters
  } else if (params$group_by != "ident") {
    # Any categorical metadata column, such as cell type or a drawn tissue region.
    if (!params$group_by %in% colnames(obj@meta.data)) {
      cluster_markers_input_error(sprintf("Group field '%s' not found in the saved analysis.", params$group_by))
    }
    values <- obj@meta.data[[params$group_by]]
    if (is.numeric(values) && !is.factor(values)) {
      cluster_markers_input_error(sprintf("Group field '%s' is numeric; choose a categorical column.", params$group_by))
    }
    values <- as.character(values)
    if (anyNA(values) || any(!nzchar(values))) {
      keep <- !is.na(values) & nzchar(values)
      obj <- obj[, keep]
      values <- values[keep]
    }
    if (length(unique(values)) > 64L) {
      cluster_markers_input_error(sprintf("Group field '%s' has more than 64 groups.", params$group_by))
    }
    Idents(obj) <- factor(values)
  }
  if (length(levels(factor(Idents(obj)))) < 2) {
    cluster_markers_input_error("DEG needs at least two identity groups.")
  }

  # ---- Test each group against all other cells ----
  if (!is.null(params$random_seed)) set.seed(params$random_seed)
  markers <- FindAllMarkers(
    obj,
    assay = assay_use,
    only.pos = params$only_pos,
    min.pct = params$min_pct,
    logfc.threshold = params$logfc_threshold,
    test.use = params$test_use,
    max.cells.per.ident = if (is.null(params$max_cells_per_ident)) Inf else params$max_cells_per_ident,
    random.seed = if (is.null(params$random_seed)) 1 else params$random_seed,
    verbose = FALSE
  )
  if (is.null(markers) || nrow(markers) == 0) stop("No marker genes found.")
  markers <- as.data.frame(markers)
  # FindAllMarkers returns a `gene` column in modern Seurat; fall back to rownames.
  if (!"gene" %in% colnames(markers)) markers$gene <- rownames(markers)
  list(markers = markers, assay = assay_use)
}

# ---- Summarize the strongest markers per group ----
# Counts per group and a preview of the top markers of each group. Fold change
# alone favours genes made by a handful of cells, so genes that at least a
# quarter of the group's cells make and that pass the adjusted p-value cut-off
# come first, each part by log2 fold change. The preview holds at most 256
# rows, shared across groups so the last groups are not dropped when there
# are many.
cluster_markers_summary <- function(markers, params, assay_use) {
  cluster_col <- markers$cluster
  group_labels <- as.character(sort(unique(cluster_col)))
  pct_1 <- suppressWarnings(as.numeric(markers$pct.1))
  p_adj <- suppressWarnings(as.numeric(markers$p_val_adj))
  # Counts are of significant markers (adjusted p < 0.05): FindAllMarkers
  # also returns every gene that only passed its min.pct and fold-change
  # screens. A test without adjusted p-values counts every returned gene.
  significant <- if (any(is.finite(p_adj))) is.finite(p_adj) & p_adj < 0.05 else rep(TRUE, nrow(markers))
  per_group <- lapply(group_labels, function(g) list(group = g, n = as.integer(sum(cluster_col == g & significant))))
  per_group_preview <- max(1L, min(params$top_n, floor(256 / max(1L, length(group_labels)))))
  common <- is.finite(pct_1) & pct_1 >= 0.25 & (!is.finite(p_adj) | p_adj < 0.05)
  ordered <- markers[order(as.character(markers$cluster), !common, -as.numeric(markers$avg_log2FC)), , drop = FALSE]
  top <- do.call(rbind, lapply(split(ordered, as.character(ordered$cluster)), function(rows) {
    rows <- head(rows, per_group_preview)
    rows$rank <- seq_len(nrow(rows))
    rows
  }))
  top <- top[order(match(as.character(top$cluster), group_labels), top$rank), , drop = FALSE]
  top_markers <- lapply(seq_len(nrow(top)), function(i) list(
    group = as.character(top$cluster[i]),
    gene = as.character(top$gene[i]),
    avg_log2FC = round(as.numeric(top$avg_log2FC[i]), 4),
    pct_1 = as.numeric(top$pct.1[i]),
    pct_2 = as.numeric(top$pct.2[i]),
    p_val_adj = as.numeric(top$p_val_adj[i]),
    rank = as.integer(top$rank[i])
  ))
  list(
    group_by = params$group_by,
    test_use = params$test_use,
    assay = assay_use,
    n_groups = length(group_labels),
    groups = as.list(group_labels),
    n_markers_total = as.integer(sum(significant)),
    markers_per_group = per_group,
    top_markers = top_markers
  )
}
