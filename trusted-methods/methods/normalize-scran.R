# scran vignette, pooling deconvolution followed by logNormCounts.
if (!requireNamespace("scran", quietly = TRUE) || !requireNamespace("scuttle", quietly = TRUE)) {
  stop("scran and scuttle are required.")
}
analysis <- inputs$analysis
if ("scran" %in% names(analysis) || "scran_factor" %in% names(analysis[[]])) stop("Existing scran output.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), colnames(analysis))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
counts <- counts[, colnames(analysis), drop = FALSE]
if (any(Matrix::colSums(counts) <= 0)) stop("Remove empty cells before pooling.")
if (ncol(counts) < 100) stop("Use at least 100 cells for pooling.")
set.seed(seed)
sce <- SingleCellExperiment::SingleCellExperiment(assays = list(counts = counts))
column <- params[["cluster-column"]]
if (nzchar(column)) {
  clusters <- as.character(analysis[[]][[column]])
  if (!length(clusters) || anyNA(clusters) || any(!nzchar(trimws(clusters)))) stop("Missing pooling groups.")
} else {
  clusters <- scran::quickCluster(sce)
}
if (min(table(clusters)) < 21) stop("Use broader pooling groups with at least 21 cells each.")
sce <- scran::computeSumFactors(sce, clusters = clusters, min.mean = params[["min-mean"]])
sce <- scuttle::logNormCounts(sce)
factors <- SingleCellExperiment::sizeFactors(sce)
if (any(!is.finite(factors)) || any(factors <= 0)) stop("Invalid estimated size factors.")
normalized <- SummarizedExperiment::assay(sce, "logcounts")
analysis[["scran"]] <- SeuratObject::CreateAssay5Object(data = normalized)
analysis$scran_factor <- factors
groups <- do.call(rbind, lapply(split(factors, clusters), function(f) {
  data.frame(cells = length(f), median_factor = median(f), min_factor = min(f), max_factor = max(f))
}))
write_output("groups", data.frame(pool = rownames(groups), groups, row.names = NULL))
write_output("analysis", analysis)
write_output("summary", list(n_cells = length(factors), n_groups = nrow(groups), median_factor = median(factors)))
