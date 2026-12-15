# NATMI edge specificity and magnitude as in LIANA R/nonperm_funs.R.
analysis <- inputs$analysis
meta <- analysis[[]]
sample_col <- params[["sample-column"]]
type_col <- params[["cell-type-column"]]
if (!type_col %in% names(meta) || (nzchar(sample_col) && !sample_col %in% names(meta)) ||
    type_col == sample_col) stop("Check sample and cell type columns.")
samples <- if (nzchar(sample_col)) as.character(meta[[sample_col]]) else rep("specimen", nrow(meta))
types <- as.character(meta[[type_col]])
if (anyNA(c(samples,types)) || any(!nzchar(trimws(c(samples,types))))) stop("Missing sample or type.")
sizes <- table(samples, types)
sender <- params[["sender"]]
receiver <- params[["receiver"]]
if (ncol(sizes) < 2 || !all(c(sender, receiver) %in% colnames(sizes)) ||
    any(sizes < params[["min-cells"]])) stop("Need common cell types with enough cells in every sample.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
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
pairs <- unique(db$interaction[db$interaction$annotation == "Secreted Signaling", c("ligand","receptor")])
genes <- setdiff(intersect(rownames(counts), db$geneInfo$Symbol), rownames(db$complex))
pairs <- pairs[pairs$ligand %in% genes & pairs$receptor %in% genes, , drop = FALSE]
if (!nrow(pairs)) stop("No measured single-gene secreted interactions. Check species and gene symbols.")
genes <- union(pairs$ligand, pairs$receptor)
score <- function(id) {
  idx <- which(samples == id)
  raw <- counts[genes, idx, drop = FALSE]
  expr <- log1p(raw %*% Matrix::Diagonal(x = 10000 / depth[idx]))
  mean_type <- vapply(colnames(sizes), function(label) {
    Matrix::rowMeans(expr[, types[idx] == label, drop = FALSE])
  }, numeric(length(genes)))
  mean_type <- matrix(mean_type, nrow = length(genes), dimnames = list(genes, colnames(sizes)))
  fraction <- function(label) Matrix::rowMeans(raw[, types[idx] == label, drop = FALSE] > 0)
  l <- pairs$ligand
  r <- pairs$receptor
  lf <- fraction(sender)[l]
  rf <- fraction(receiver)[r]
  weight <- mean_type[l,sender] * mean_type[r,receiver]
  denom <- rowSums(mean_type)[l] * rowSums(mean_type)[r]
  data.frame(sample = id, sender = sender, receiver = receiver, ligand = l, receptor = r,
             ligand_fraction = lf, receptor_fraction = rf, product = weight,
             specificity = ifelse(denom > 0, weight / denom, 0),
             detected = pmin(lf,rf) >= params[["min-fraction"]], row.names = NULL)
}
results <- do.call(rbind, lapply(rownames(sizes), score))
write_output("results", results)
write_output("summary", list(n_samples = nrow(sizes), n_pairs = nrow(pairs), n_detected = sum(results$detected)))
