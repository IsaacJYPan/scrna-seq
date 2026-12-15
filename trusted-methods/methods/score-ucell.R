# Andreatta & Carmona, 2021. UCell_vignette_basic.Rmd, matrix scoring.
if (!requireNamespace("UCell", quietly = TRUE)) stop("UCell is required.")
analysis <- inputs$analysis
assay <- params[["assay"]]
if (!assay %in% SeuratObject::Assays(analysis)) stop("Select an available expression assay.")
rna <- analysis[[assay]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!nrow(counts) || !setequal(colnames(counts), colnames(analysis))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(Matrix::colSums(counts) == 0)) stop("Invalid or empty count profiles.")
sets <- strsplit(strsplit(params[["gene-sets"]], ";", fixed = TRUE)[[1]], ":", fixed = TRUE)
if (!length(sets) || any(lengths(sets) != 2)) stop("Use Name:GENE1,GENE2 syntax.")
labels <- vapply(sets, `[[`, "", 1)
if (anyDuplicated(labels) || any(paste0(labels, "_UCell") %in% names(analysis[[]]))) {
  stop("Use unique signature names without existing UCell scores.")
}
genes <- lapply(sets, function(x) unique(strsplit(x[2], ",", fixed = TRUE)[[1]]))
if (any(grepl("[+-]$", unlist(genes)))) stop("Only unsigned gene symbols are supported.")
present <- lapply(genes, intersect, rownames(counts))
names(present) <- labels
limit <- min(nrow(counts), params[["max-rank"]])
if (any(lengths(present) < params[["min-genes"]])) stop("Too few signature genes present.")
if (any(lengths(present) >= limit)) stop("Each signature must be smaller than the rank cutoff.")
scores <- UCell::ScoreSignatures_UCell(counts, features = present, maxRank = limit,
                                       BPPARAM = BiocParallel::SerialParam())
if (!setequal(rownames(scores), colnames(analysis)) || any(!is.finite(scores))) stop("Invalid UCell scores.")
scores <- scores[colnames(analysis), paste0(labels, "_UCell"), drop = FALSE]
analysis <- SeuratObject::AddMetaData(analysis, as.data.frame(scores))
coverage <- data.frame(signature = labels, requested = lengths(genes), found = lengths(present),
  missing = vapply(seq_along(genes), function(i) paste(setdiff(genes[[i]], present[[i]]), collapse = ","), ""),
  mean_score = colMeans(scores), row.names = NULL)
write_output("analysis", analysis)
write_output("coverage", coverage)
write_output("summary", list(n_signatures = length(labels), min_found = min(lengths(present)), max_rank = limit))
