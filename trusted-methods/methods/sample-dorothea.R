# decoupleR tf_bk.Rmd, run_ulm. Use offline DoRothEA regulons.
if (!requireNamespace("dorothea", quietly = TRUE) || !requireNamespace("decoupleR", quietly = TRUE)) {
  stop("dorothea and decoupleR are required.")
}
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
network <- if (params[["species"]] == "Human") dorothea::dorothea_hs else dorothea::dorothea_mm
tiers <- strsplit(params[["confidence"]], "", fixed = TRUE)[[1]]
network <- network[network$confidence %in% tiers, c("tf", "target", "mor")]
available <- table(network$tf)
network <- network[network$target %in% rownames(logcpm), ]
matched <- table(factor(network$tf, levels = names(available)))
minimum <- params[["min-genes"]]
if (!any(matched >= minimum)) stop("Too few matching regulon targets. Check gene symbols.")
# Internal sample names prevent metadata values becoming column identifiers.
ids <- paste0("s", seq_len(ncol(logcpm)))
colnames(logcpm) <- ids
acts <- decoupleR::run_ulm(mat = logcpm, net = network, .source = "tf", .target = "target",
                           .mor = "mor", minsize = minimum, center = TRUE)
result <- data.frame(sample_id = names(sizes)[match(acts$condition, ids)],
                     regulator = acts$source, activity = acts$score)
if (!nrow(result) || anyNA(result) || any(!is.finite(result$activity))) stop("Invalid regulator scores.")
coverage <- data.frame(regulator = names(available), available = as.integer(available),
                       matched = as.integer(matched), used = names(available) %in% result$regulator)
write_output("scores", result)
write_output("coverage", coverage)
write_output("summary", list(n_samples = length(sizes), n_regulators = sum(coverage$used),
  confidence = params[["confidence"]]))
