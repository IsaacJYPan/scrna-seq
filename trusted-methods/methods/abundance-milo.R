# Dann et al. milo_demo.Rmd, graph construction through testNhoods.
if (!requireNamespace("miloR", quietly = TRUE)) stop("miloR is required.")
analysis <- inputs$analysis
meta <- analysis[[]]
cols <- c(params[["sample-column"]], params[["condition-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Choose distinct sample and condition columns.")
sample_id <- as.character(meta[[cols[1]]])
condition <- as.character(meta[[cols[2]]])
if (anyNA(c(sample_id, condition)) || any(!nzchar(trimws(c(sample_id, condition))))) stop("Incomplete sample or condition labels.")
groups <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(groups) || !setequal(condition, groups)) stop("Exactly two named conditions are required.")
design <- unique(data.frame(sample_id, group = factor(condition, levels = groups)))
if (anyDuplicated(design$sample_id)) stop("Each sample must have one condition.")
if (min(table(design$group)) < 3) stop("Use three or more independent samples per condition.")
rownames(design) <- design$sample_id
reduction <- params[["reduction"]]
if (!reduction %in% SeuratObject::Reductions(analysis)) stop("Missing reduction.")
pcs <- SeuratObject::Embeddings(analysis[[reduction]])
d <- params[["dims"]]
k <- params[["neighbors"]]
if (!setequal(rownames(pcs), rownames(meta)) || d > ncol(pcs) || nrow(pcs) <= k || any(!is.finite(pcs))) {
  stop("Check embedding coverage, dimensions and neighbor count.")
}
pcs <- pcs[rownames(meta), seq_len(d), drop = FALSE]
cell_info <- data.frame(sample_id, row.names = rownames(meta))
sce <- SingleCellExperiment::SingleCellExperiment(colData = cell_info, reducedDims = list(PCA = pcs))
set.seed(seed)
milo <- miloR::buildGraph(miloR::Milo(sce), k = k, d = d)
milo <- miloR::makeNhoods(milo, prop = params[["fraction"]], k = k, d = d, refined = TRUE)
milo <- miloR::countCells(milo, meta.data = cell_info, samples = "sample_id")
counts <- miloR::nhoodCounts(milo)
if (nrow(counts) < 2 || !setequal(colnames(counts), rownames(design)) || any(Matrix::colSums(counts) == 0)) {
  stop("Insufficient neighborhood coverage. Increase sampling fraction or check samples.")
}
design <- design[colnames(counts), , drop = FALSE]
milo <- miloR::calcNhoodDistance(milo, d = d)
result <- miloR::testNhoods(milo, design = ~ group, design.df = design)
if (!any(is.finite(result$SpatialFDR))) stop("No estimable neighborhood tests.")
centers <- unlist(miloR::nhoodIndex(milo))
result$index_cell <- rownames(pcs)[centers[result$Nhood]]
result$n_cells <- as.numeric(Matrix::rowSums(counts))[result$Nhood]
write_output("results", result[order(result$SpatialFDR), ])
write_output("samples", data.frame(design, cells = as.integer(table(sample_id)[design$sample_id])))
write_output("summary", list(n_samples = nrow(design), n_neighborhoods = nrow(result),
  n_significant = sum(result$SpatialFDR < params[["fdr"]], na.rm = TRUE), reference = groups[1], test = groups[2]))
