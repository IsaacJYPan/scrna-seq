# Wu and Smyth, CAMERA competitive gene set tests on donor pseudobulks.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], condition = params[["condition-column"]])
paired <- params[["design"]] == "paired"
if (paired) columns["donor"] <- params[["donor-column"]]
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Check design columns.")
info <- meta[unname(columns)]
names(info) <- names(columns)
info[] <- lapply(info, as.character)
if (any(vapply(info, function(v) anyNA(v) || any(!nzchar(trimws(v))), logical(1)))) stop("Missing design labels.")
sample_id <- info$sample_id
info <- unique(info)
if (anyDuplicated(info$sample_id)) stop("Conflicting labels within sample.")
rownames(info) <- info$sample_id
info$n_cells <- as.integer(table(sample_id)[info$sample_id])
if (any(info$n_cells < params[["min-cells"]])) stop("Too few cells per sample.")
arms <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(arms) || !setequal(info$condition, arms) || min(table(info$condition)) < 3) {
  stop("Use two conditions with at least three samples each.")
}
info$group <- factor(info$condition, levels = arms)
if (paired) {
  if (any(table(info$donor, info$group) != 1)) stop("Need exactly one sample per condition per donor.")
  design <- model.matrix(~ factor(donor) + group, info)
} else {
  design <- model.matrix(~ group, info)
}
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
weighted <- limma::voom(y, design, plot = FALSE)
sets <- strsplit(strsplit(params[["gene-sets"]], ";", fixed = TRUE)[[1]], ":", fixed = TRUE)
if (!length(sets) || any(lengths(sets) != 2)) stop("Use Name:GENE1,GENE2 syntax.")
labels <- trimws(vapply(sets, `[[`, "", 1))
if (anyDuplicated(labels) || any(!nzchar(labels))) stop("Use unique signature names.")
genes <- lapply(sets, function(x) unique(trimws(strsplit(x[2], ",", fixed = TRUE)[[1]])))
indices <- setNames(lapply(genes, function(g) which(rownames(weighted) %in% g)), labels)
if (any(lengths(indices) < params[["min-genes"]]) || any(lengths(indices) >= nrow(weighted)-1)) {
  stop("Check measured genes and background size after expression filtering.")
}
result <- limma::camera(weighted, index = indices, design = design, contrast = ncol(design),
                        inter.gene.cor = 0.01, sort = FALSE)
if (!all(is.finite(result$PValue)) || !identical(rownames(result), labels)) stop("Invalid gene set tests.")
result$FDR <- p.adjust(result$PValue, method = "BH")
write_output("results", data.frame(signature = labels, supplied = lengths(genes), result, row.names = NULL))
write_output("samples", info)
write_output("summary", list(n_samples = nrow(info), n_background = nrow(weighted),
                             n_significant = sum(result$FDR < params[["fdr"]])))
