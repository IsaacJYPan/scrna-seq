# GSVA vignette, parameter objects and scoring. One preselected population.
if (!requireNamespace("GSVA", quietly = TRUE)) stop("GSVA is required.")
analysis <- inputs$analysis
meta <- analysis[[]]
sample_id <- as.character(meta[[params[["sample-column"]]]])
if (!length(sample_id) || anyNA(sample_id) || any(!nzchar(trimws(sample_id)))) stop("Missing sample IDs.")
sizes <- table(sample_id)
if (length(sizes) < 3 || any(sizes < params[["min-cells"]])) stop("Use at least three adequately represented samples.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
indicator <- Matrix::sparseMatrix(i = seq_along(sample_id), j = match(sample_id, names(sizes)), x = 1)
bulk <- as.matrix(counts[, rownames(meta), drop = FALSE] %*% indicator)
colnames(bulk) <- names(sizes)
if (any(colSums(bulk) == 0)) stop("Empty RNA library.")
logcpm <- edgeR::cpm(edgeR::calcNormFactors(edgeR::DGEList(bulk)), log = TRUE, prior.count = 2)
logcpm <- logcpm[apply(logcpm, 1, sd) > 0 & rowSums(bulk) > 0, , drop = FALSE]
sets <- strsplit(strsplit(params[["gene-sets"]], ";", fixed = TRUE)[[1]], ":", fixed = TRUE)
if (!length(sets) || any(lengths(sets) != 2)) stop("Use Name:GENE1,GENE2 syntax.")
labels <- vapply(sets, `[[`, "", 1)
if (anyDuplicated(labels)) stop("Use unique signature names.")
genes <- lapply(sets, function(x) unique(strsplit(x[2], ",", fixed = TRUE)[[1]]))
found <- lapply(genes, intersect, rownames(logcpm))
names(found) <- labels
if (any(lengths(found) < params[["min-genes"]]) || any(lengths(found) >= nrow(logcpm))) {
  stop("Each set must have sufficient variable genes and leave background genes.")
}
method <- params[["algorithm"]]
config <- if (method == "GSVA") GSVA::gsvaParam(logcpm, found, kcdf = "Gaussian") else
  GSVA::ssgseaParam(logcpm, found, normalize = TRUE)
scores <- GSVA::gsva(config, verbose = FALSE, BPPARAM = BiocParallel::SerialParam())
if (!setequal(rownames(scores), labels) || !setequal(colnames(scores), names(sizes)) || any(!is.finite(scores))) {
  stop("Incomplete or invalid enrichment scores.")
}
result <- expand.grid(signature = labels, sample_id = names(sizes), stringsAsFactors = FALSE)
result$score <- as.vector(scores[labels, names(sizes), drop = FALSE])
result$n_cells <- as.integer(sizes[result$sample_id])
write_output("scores", result)
write_output("coverage", data.frame(signature = labels, requested = lengths(genes),
  included = lengths(found), excluded = vapply(seq_along(genes), function(i)
    paste(setdiff(genes[[i]], found[[i]]), collapse = ","), ""), row.names = NULL))
write_output("summary", list(n_samples = length(sizes), min_found = min(lengths(found)), algorithm = method))
