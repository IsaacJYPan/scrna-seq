# limma man/dupcor.Rd, incomplete blocks. RNA counts use voom precision weights.
if (!requireNamespace("limma", quietly = TRUE) || !requireNamespace("edgeR", quietly = TRUE) ||
    !requireNamespace("statmod", quietly = TRUE)) stop("Install limma, edgeR and statmod.")
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], donor = params[["donor-column"]],
             visit = params[["time-column"]])
if (nzchar(params[["batch-column"]])) columns["batch"] <- params[["batch-column"]]
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Use distinct existing design columns.")
info <- meta[unname(columns)]
names(info) <- names(columns)
info[] <- lapply(info, as.character)
if (any(vapply(info, function(v) anyNA(v) || any(!nzchar(trimws(v))), logical(1)))) stop("Missing design labels.")
sample_id <- info$sample_id
info <- unique(info)
if (anyDuplicated(info$sample_id)) stop("A sample has conflicting design labels.")
rownames(info) <- info$sample_id
info$n_cells <- as.integer(table(sample_id)[info$sample_id])
if (any(info$n_cells < params[["min-cells"]])) stop("A sample has too few cells.")
time <- suppressWarnings(as.numeric(info$visit))
if (any(!is.finite(time))) stop("Visits must be numeric times in a consistent unit.")
if (anyDuplicated(data.frame(donor = info$donor, time))) stop("Use one biological sample per donor and time.")
if (length(unique(info$donor)) < 3 || any(table(info$donor) < 2) || length(unique(time)) < 3) {
  stop("Require three donors, two visits per donor and at least three distinct times overall.")
}
info$elapsed <- time - ave(time, info$donor, FUN = mean)
design <- model.matrix(~ elapsed, info)
if ("batch" %in% names(info)) {
  if (length(unique(info$batch)) < 2) stop("Omit a constant batch column.")
  design <- model.matrix(~ elapsed + factor(batch), info)
}
if (qr(design)$rank < ncol(design) || nrow(info) - ncol(design) < 2) stop("Confounded or saturated design.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
indicator <- Matrix::sparseMatrix(i = seq_along(sample_id), j = match(sample_id, info$sample_id), x = 1)
bulk <- as.matrix(counts[, rownames(meta), drop = FALSE] %*% indicator)
colnames(bulk) <- info$sample_id
if (any(colSums(bulk) == 0)) stop("Empty sample library.")
y <- edgeR::DGEList(counts = bulk)
keep <- edgeR::filterByExpr(y, design = design)
if (sum(keep) < 10 || any(colSums(bulk[keep, , drop = FALSE]) == 0)) stop("Too few expressed genes.")
y <- edgeR::calcNormFactors(y[keep, , keep.lib.sizes = FALSE])
block <- factor(info$donor)
first <- limma::voom(y, design, plot = FALSE)
rho <- limma::duplicateCorrelation(first, design, block = block)$consensus.correlation
if (!is.finite(rho)) stop("Could not estimate within-donor correlation.")
weighted <- limma::voom(y, design, block = block, correlation = rho, plot = FALSE)
fit <- limma::lmFit(weighted, design, block = block, correlation = rho)
results <- limma::topTable(limma::eBayes(fit), coef = "elapsed", n = Inf, adjust.method = "BH")
if (!any(is.finite(results$P.Value))) stop("No estimable time effects.")
write_output("results", data.frame(gene = rownames(results), results, row.names = NULL))
write_output("samples", info)
write_output("summary", list(n_donors = nlevels(block), n_samples = nrow(info), correlation = rho,
  n_significant = sum(results$adj.P.Val < params[["fdr"]], na.rm = TRUE)))
