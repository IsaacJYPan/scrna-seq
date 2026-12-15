# CellChat 2.1.2, CellChat-vignette and Comparison_analysis_of_multiple_datasets.
# Compare aligned aggregate networks. No between-condition significance test.
if (!requireNamespace("CellChat", quietly = TRUE) || !requireNamespace("presto", quietly = TRUE)) {
  stop("CellChat and presto are required.")
}
analysis <- inputs$analysis
meta <- analysis[[]]
cols <- c(params[["cell-type-column"]], params[["condition-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Select distinct cell type and condition columns.")
types <- as.character(meta[[cols[1]]])
groups <- as.character(meta[[cols[2]]])
arms <- c(params[["reference"]], params[["test"]])
if (anyNA(c(types, groups)) || any(!nzchar(trimws(c(types, groups))))) stop("Missing cell type or condition.")
if (anyDuplicated(arms) || !setequal(groups, arms)) stop("Select exactly two distinct conditions.")
sizes <- table(types, factor(groups, levels = arms))
if (nrow(sizes) < 2 || any(sizes < params[["min-cells"]])) {
  stop("Each condition needs the same two or more cell types with enough cells per type.")
}
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA counts required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth == 0)) stop("Empty RNA library.")
db <- if (params[["species"]] == "human") CellChat::CellChatDB.human else CellChat::CellChatDB.mouse
db <- CellChat::subsetDB(db, search = "Secreted Signaling")
labels <- rownames(sizes)
ids <- paste0("type", seq_along(labels))
infer <- function(arm) {
  selected <- groups == arm
  data <- log1p(counts[, selected, drop = FALSE] %*% Matrix::Diagonal(x = 10000 / depth[selected]))
  colnames(data) <- rownames(meta)[selected]
  info <- data.frame(label = factor(ids[match(types[selected], labels)], levels = ids),
                     samples = factor(rep(arm, sum(selected))), row.names = colnames(data))
  chat <- CellChat::createCellChat(object = data, meta = info, group.by = "label")
  chat@DB <- db
  chat <- CellChat::subsetData(chat)
  if (nrow(chat@data.signaling) < 3) stop("Insufficient signaling genes. Check species and symbols.")
  chat <- CellChat::identifyOverExpressedGenes(chat)
  chat <- CellChat::identifyOverExpressedInteractions(chat)
  if (!nrow(chat@LR$LRsig)) stop("No overexpressed ligand-receptor interactions.")
  chat <- CellChat::computeCommunProb(chat, type = "triMean", seed.use = seed, nboot = 100)
  chat <- CellChat::aggregateNet(chat, thresh = 0.05)
  list(count = as.vector(chat@net$count[ids, ids]), weight = as.vector(chat@net$weight[ids, ids]))
}
ref <- infer(arms[1])
test <- infer(arms[2])
pairs <- expand.grid(sender = labels, receiver = labels, stringsAsFactors = FALSE)
pairs$reference_count <- ref$count
pairs$test_count <- test$count
pairs$count_change <- test$count - ref$count
pairs$reference_weight <- ref$weight
pairs$test_weight <- test$weight
pairs$weight_change <- test$weight - ref$weight
write_output("results", pairs)
write_output("sizes", data.frame(cell_type = labels, reference_cells = sizes[, 1], test_cells = sizes[, 2]))
write_output("summary", list(n_types = length(labels), min_cells = min(sizes),
  reference = arms[1], test = arms[2], reference_links = sum(ref$count), test_links = sum(test$count)))
