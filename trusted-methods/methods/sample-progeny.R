# PROGENy vignette. Use the bundled footprint model on sample log CPM.
if (!requireNamespace("progeny", quietly = TRUE)) stop("progeny is required.")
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
species <- params[["species"]]
top <- params[["top"]]
model <- progeny::getModel(organism = species, top = top)
overlap <- intersect(rownames(model), rownames(logcpm))
coverage <- data.frame(pathway = colnames(model), available = colSums(model != 0),
  detected = colSums(model[overlap, , drop = FALSE] != 0), row.names = NULL)
eligible <- coverage$detected >= params[["min-genes"]]
if (!any(eligible)) stop("Insufficient pathway coverage. Check species and gene symbols.")
# Standardize only pathways with variation and sufficient target coverage.
raw <- progeny::progeny(logcpm, scale = FALSE, organism = species, top = top, perm = 1)
coverage$used <- eligible & apply(raw[, coverage$pathway, drop = FALSE], 2, sd) > 0
if (!any(coverage$used)) stop("No variable pathway scores.")
scores <- scale(raw[, coverage$pathway[coverage$used], drop = FALSE])
result <- expand.grid(sample_id = rownames(scores), pathway = colnames(scores), stringsAsFactors = FALSE)
result$activity_z <- as.vector(scores)
result$n_cells <- as.integer(sizes[result$sample_id])
write_output("scores", result)
write_output("coverage", coverage)
write_output("summary", list(n_samples = length(sizes), n_pathways = ncol(scores), species = species))
