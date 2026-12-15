# Van den Berge et al. tradeSeq.Rmd, fitGAM and associationTest.
# Test one preselected Slingshot lineage using a full-library offset.
if (!requireNamespace("tradeSeq", quietly = TRUE)) stop("tradeSeq is required.")
analysis <- inputs$analysis
meta <- analysis[[]]
lineage <- params[["lineage"]]
time <- meta[[paste0("slingPseudotime_", lineage)]]
weight <- meta[[paste0("slingWeight_", lineage)]]
if (!is.numeric(time) || !is.numeric(weight)) stop("Run Slingshot and select an existing lineage.")
if (any(!is.finite(weight)) || any(weight < 0 | weight > 1)) stop("Invalid lineage weights.")
keep <- weight >= params[["min-weight"]] & is.finite(time)
knots <- params[["knots"]]
if (sum(keep) < 30 || length(unique(time[keep])) < knots) stop("Too few cells or distinct pseudotimes.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA counts required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
cells <- rownames(meta)[keep]
if (!all(cells %in% colnames(counts))) stop("Missing RNA counts for selected cells.")
counts <- counts[, cells, drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Expected integer counts.")
sizes <- Matrix::colSums(counts)
if (any(sizes == 0)) stop("Zero library size in lineage.")
detected <- Matrix::rowSums(counts > 0)
genes <- head(order(detected, decreasing = TRUE), params[["max-genes"]])
genes <- genes[detected[genes] >= params[["min-cells"]]]
if (length(genes) < 2) stop("Too few genes pass the detection filter.")
# fitGAM materializes the whole matrix for TMM even with a gene subset.
if (prod(dim(counts)) > 2e8) stop("Subset the lineage before dense tradeSeq fitting (200 million entries maximum).")
set.seed(seed)
fit <- tradeSeq::fitGAM(counts = as.matrix(counts), genes = genes,
  pseudotime = matrix(time[keep], ncol = 1), cellWeights = matrix(1, sum(keep), 1),
  nknots = knots, verbose = FALSE, parallel = FALSE)
test <- tradeSeq::associationTest(fit)
converged <- SummarizedExperiment::rowData(fit)$tradeSeq$converged
if (!identical(rownames(test), rownames(fit))) stop("Unexpected gene order in association test.")
valid <- converged & is.finite(test$pvalue)
if (!any(valid)) stop("No usable association tests.")
test$pvalue[!valid] <- NA_real_
results <- data.frame(gene = rownames(test), converged, test,
  FDR = p.adjust(test$pvalue, "BH", n = nrow(test)), row.names = NULL)
write_output("results", results[order(results$FDR), ])
write_output("summary", list(n_cells = sum(keep), lineage = lineage, n_fitted = nrow(test),
  n_tested = sum(valid), n_significant = sum(results$FDR < params[["fdr"]], na.rm = TRUE)))
