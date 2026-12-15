# Seurat integration_mapping.Rmd, reference PCA and query classification.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(params[["role-column"]], params[["label-column"]])
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Choose distinct role and reference label columns.")
if (any(c("transfer_label", "transfer_score") %in% names(meta))) stop("Existing transfer predictions.")
roles <- as.character(meta[[columns[1]]])
if (!setequal(roles, c("reference", "query"))) stop("Assign every cell to reference or query.")
if (min(table(roles)) < 100) stop("Use at least 100 cells in each role.")
ref <- rownames(meta)[roles == "reference"]
query <- rownames(meta)[roles == "query"]
labels <- as.character(meta[[columns[2]]][roles == "reference"])
if (anyNA(labels) || any(!nzchar(trimws(labels))) || length(unique(labels)) < 2) stop("Need complete reference labels for at least two classes.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
if (any(Matrix::colSums(counts) == 0)) stop("Remove empty cells before mapping.")
set.seed(seed)
prepare <- function(ids) Seurat::NormalizeData(SeuratObject::CreateSeuratObject(counts[, ids, drop = FALSE]), verbose = FALSE)
reference <- prepare(ref)
target <- prepare(query)
dims <- seq_len(params[["dims"]])
reference <- Seurat::FindVariableFeatures(reference, nfeatures = min(2000, nrow(counts)), verbose = FALSE)
if (length(SeuratObject::VariableFeatures(reference)) <= length(dims)) stop("Too few reference features for PCA.")
reference <- Seurat::ScaleData(reference, verbose = FALSE)
reference <- Seurat::RunPCA(reference, npcs = length(dims), seed.use = seed, verbose = FALSE)
anchors <- Seurat::FindTransferAnchors(reference = reference, query = target, dims = dims,
  reference.reduction = "pca", verbose = FALSE)
# Encode class names to preserve arbitrary labels through Seurat's score columns.
classes <- sort(unique(labels))
keys <- paste0("class", seq_along(classes))
encoded <- setNames(keys[match(labels, classes)], ref)
pred <- Seurat::TransferData(anchorset = anchors, refdata = encoded, dims = dims, verbose = FALSE)
if (!setequal(rownames(pred), query)) stop("Incomplete query predictions.")
pred <- pred[query, , drop = FALSE]
score <- pred$prediction.score.max
mapped <- classes[match(pred$predicted.id, keys)]
if (anyNA(mapped) || any(!is.finite(score))) stop("Invalid transfer output.")
calls <- data.frame(transfer_label = rep(NA_character_, nrow(meta)), transfer_score = NA_real_, row.names = rownames(meta))
calls[ref, "transfer_label"] <- labels
calls[query, "transfer_score"] <- score
accepted <- score >= params[["min-score"]]
calls[query[accepted], "transfer_label"] <- mapped[accepted]
analysis <- SeuratObject::AddMetaData(analysis, calls)
write_output("analysis", analysis)
write_output("predictions", data.frame(cell = query, prediction = mapped, score = score, accepted = accepted))
write_output("summary", list(n_reference = length(ref), n_query = length(query),
  n_accepted = sum(accepted), median_score = median(score)))
