# scran vignette, variance modelling and getTopHVGs, including donor blocking.
if (!requireNamespace("scran", quietly = TRUE)) stop("scran is required.")
analysis <- inputs$analysis
if (!"scran" %in% SeuratObject::Assays(analysis)) stop("Run pooling normalization first.")
assay <- analysis[["scran"]]
logcounts <- SeuratObject::LayerData(assay, layer = "data")
meta <- analysis[[]]
if (!setequal(rownames(meta), colnames(logcounts))) stop("Incomplete normalized cell coverage.")
if (length(SeuratObject::VariableFeatures(assay))) stop("Existing variable features in scran assay.")
column <- params[["block-column"]]
if (nzchar(column)) {
  ids <- meta[colnames(logcounts), , drop = FALSE][[column]]
  if (is.null(ids) || anyNA(ids) || any(!nzchar(trimws(as.character(ids))))) stop("Missing block IDs.")
  block <- factor(ids)
  if (nlevels(block) < 2 || min(table(block)) < 10) stop("Use at least two blocks with ten cells each.")
  model <- scran::modelGeneVar(logcounts, block = block, density.weights = FALSE)
} else {
  model <- scran::modelGeneVar(logcounts)
}
selected <- scran::getTopHVGs(model, n = params[["top"]], var.threshold = 0)
if (!length(selected)) stop("No positive biological variance estimates.")
SeuratObject::VariableFeatures(assay) <- selected
analysis[["scran"]] <- assay
stats <- data.frame(gene = rownames(model), mean = model$mean, total = model$total,
                    technical = model$tech, biological = model$bio, FDR = model$FDR)
write_output("features", stats[match(selected, stats$gene), ])
write_output("analysis", analysis)
write_output("summary", list(n_selected = length(selected), n_features = nrow(stats),
  n_blocks = if (nzchar(column)) nlevels(block) else 1L))
