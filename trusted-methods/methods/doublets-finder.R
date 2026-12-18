# DoubletFinder README, non-SCT workflow. Run each physical capture separately.
if (!requireNamespace("DoubletFinder", quietly = TRUE)) stop("DoubletFinder is required.")
analysis <- inputs$analysis
meta <- analysis[[]]
if (any(c("df_pANN", "df_class") %in% names(meta))) stop("Existing DoubletFinder output.")
capture <- as.character(meta[[params[["capture-column"]]]])
if (!length(capture) || anyNA(capture) || any(!nzchar(trimws(capture)))) stop("Missing capture IDs.")
groups <- split(rownames(meta), capture)
if (any(lengths(groups) < 100 | lengths(groups) > 15000)) stop("Use 100 to 15000 cells per capture for dense distances.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
if (any(Matrix::colSums(counts) == 0)) stop("Remove empty cells.")
scores <- data.frame(df_pANN = rep(NA_real_, nrow(meta)), df_class = NA_character_, row.names = rownames(meta))
pk <- params[["pk"]]
dims <- params[["dims"]]
set.seed(seed)
for (cells in groups) {
  expected <- round(length(cells) * params[["expected-rate"]])
  if (expected < 1 || round(round(length(cells)/.75)*pk) < 1) stop("Expected count and neighborhood must be positive.")
  mat <- counts[, cells, drop = FALSE]
  colnames(mat) <- paste0("real", seq_along(cells))
  tmp <- SeuratObject::CreateSeuratObject(mat)
  tmp <- Seurat::NormalizeData(tmp, verbose = FALSE)
  tmp <- Seurat::FindVariableFeatures(tmp, nfeatures = min(2000, nrow(tmp)), verbose = FALSE)
  if (length(SeuratObject::VariableFeatures(tmp)) <= dims) stop("Insufficient variable genes for PCA.")
  tmp <- Seurat::ScaleData(tmp, verbose = FALSE)
  tmp <- Seurat::RunPCA(tmp, npcs = dims, seed.use = seed, verbose = FALSE)
  result <- DoubletFinder::doubletFinder(tmp, PCs = seq_len(dims), pN = .25,
    pK = pk, nExp = expected, reuse.pANN = NULL, sct = FALSE)
  output <- result[[]][colnames(mat), , drop = FALSE]
  scores[cells, "df_pANN"] <- output[[grep("^pANN_", names(output), value = TRUE)]]
  scores[cells, "df_class"] <- as.character(output[[grep("^DF[.]classifications_", names(output), value = TRUE)]])
}
if (anyNA(scores)) stop("Incomplete DoubletFinder results.")
analysis <- SeuratObject::AddMetaData(analysis, scores)
called <- scores$df_class == "Doublet"
write_output("analysis", analysis)
write_output("captures", data.frame(capture = names(groups), cells = lengths(groups),
  called = as.integer(table(factor(capture[called], levels = names(groups)))), row.names = NULL))
write_output("summary", list(n_cells = nrow(meta), n_doublets = sum(called), n_captures = length(groups)))
