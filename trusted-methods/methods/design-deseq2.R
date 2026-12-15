# DESeq2 vignette, model matrix, continuous variables and interactions.
# One preselected population. Aggregate the raw RNA counts by biological sample.
if (!requireNamespace("DESeq2", quietly = TRUE)) stop("DESeq2 is required.")
analysis <- inputs$analysis
meta <- analysis[[]]
mode <- params[["design"]]
columns <- c(sample_id = params[["sample-column"]], exposure = params[["exposure-column"]])
if (mode == "interaction") columns["modifier"] <- params[["modifier-column"]]
if (mode == "paired") columns["donor"] <- params[["donor-column"]]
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
if (any(info$n_cells < params[["min-cells"]])) stop("A sample falls below the minimum number of cells.")
if (mode == "continuous") {
  trait <- suppressWarnings(as.numeric(info$exposure))
  if (any(!is.finite(trait)) || length(unique(trait)) < 3 || nrow(info) < 6) {
    stop("A continuous trend needs six independent samples and three distinct numeric values.")
  }
  info$trait <- trait - mean(trait)
  design <- ~ trait
} else {
  arms <- c(params[["reference"]], params[["test"]])
  if (anyDuplicated(arms) || !setequal(info$exposure, arms)) stop("Select both exposure levels explicitly.")
  info$group <- factor(info$exposure, levels = arms, labels = c("baseline", "exposed"))
  if (min(table(info$group)) < 3) stop("Each group needs at least three samples.")
  design <- ~ group
  if (mode == "paired") {
    info$block <- factor(match(info$donor, unique(info$donor)))
    if (any(table(info$block, info$group) != 1)) stop("Each donor must supply one sample per exposure.")
    design <- ~ block + group
  }
  if (mode == "interaction") {
    levels2 <- c(params[["modifier-reference"]], params[["modifier-test"]])
    if (anyDuplicated(levels2) || !setequal(info$modifier, levels2)) stop("Select both modifier levels explicitly.")
    info$stratum <- factor(info$modifier, levels = levels2, labels = c("first", "second"))
    if (min(table(info$group, info$stratum)) < 3) stop("Each factorial combination needs three independent samples.")
    design <- ~ stratum * group
  }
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
bulk <- bulk[rowSums(bulk) >= 10, , drop = FALSE]
if (nrow(bulk) < 2 || any(colSums(bulk) == 0)) stop("Insufficient pseudobulk coverage.")
dds <- DESeq2::DESeqDataSetFromMatrix(bulk, info, design)
dds <- DESeq2::DESeq(dds, sfType = "poscounts", quiet = TRUE)
# Last coefficient is group, centered slope or stratum-by-group interaction.
coefficient <- tail(DESeq2::resultsNames(dds), 1)
res <- as.data.frame(DESeq2::results(dds, name = coefficient, alpha = params[["fdr"]]))
if (!any(is.finite(res$pvalue))) stop("No estimable tests.")
info$size_factor <- DESeq2::sizeFactors(dds)
write_output("results", data.frame(gene = rownames(res), res, row.names = NULL)[order(res$padj), ])
write_output("samples", info)
write_output("summary", list(n_samples = nrow(info), min_cells = min(info$n_cells),
  coefficient = coefficient, n_significant = sum(res$padj < params[["fdr"]], na.rm = TRUE)))
