# Seurat Visium HD analysis: sketch clustering and full-bin label projection.
analysis <- inputs$analysis
assay <- params[["assay"]]
if (!assay %in% SeuratObject::Assays(analysis)) stop("Select one spatial bin assay.")
if (any(c("hd_cluster","hd_score","hd_sketch") %in% names(analysis[[]]))) stop("Existing HD sketch output.")
rna <- analysis[[assay]]
if (inherits(rna, "Assay5") && length(SeuratObject::Layers(rna, search = "^counts")) != 1) {
  stop("Use one section and count layer.")
}
counts <- SeuratObject::LayerData(rna, layer = "counts")
size <- params[["sketch-size"]]
dims <- params[["dims"]]
if (size >= ncol(counts) || nrow(counts) < 100) stop("Choose a sketch smaller than the input with at least 100 genes.")
if (any(Matrix::colSums(counts) <= 0)) stop("Remove empty bins before projection.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw bin counts.")
set.seed(seed)
tmp <- SeuratObject::CreateSeuratObject(counts = counts, assay = "Spatial")
tmp <- Seurat::NormalizeData(tmp, verbose = FALSE)
tmp <- Seurat::FindVariableFeatures(tmp, nfeatures = min(2000, nrow(tmp)), verbose = FALSE)
if (length(SeuratObject::VariableFeatures(tmp)) <= max(dims, 50)) stop("Too few variable features.")
tmp <- Seurat::SketchData(tmp, ncells = size, method = "LeverageScore",
                          sketched.assay = "sketch", seed = seed, verbose = FALSE)
SeuratObject::DefaultAssay(tmp) <- "sketch"
tmp <- Seurat::FindVariableFeatures(tmp, nfeatures = min(2000, nrow(tmp)), verbose = FALSE)
tmp <- Seurat::ScaleData(tmp, verbose = FALSE)
tmp <- Seurat::RunPCA(tmp, reduction.name = "pca.sketch", npcs = dims, seed.use = seed, verbose = FALSE)
tmp <- Seurat::FindNeighbors(tmp, reduction = "pca.sketch", dims = seq_len(dims), verbose = FALSE)
tmp <- Seurat::FindClusters(tmp, cluster.name = "sketch_label", resolution = params[["resolution"]],
                            random.seed = seed, verbose = FALSE)
tmp <- Seurat::ProjectData(tmp, assay = "Spatial", full.reduction = "full.pca.sketch",
                           sketched.assay = "sketch", sketched.reduction = "pca.sketch",
                           dims = seq_len(dims), refdata = list(projected = "sketch_label"), verbose = FALSE)
data <- tmp[[]][colnames(counts), , drop = FALSE]
labels <- as.character(data$projected)
scores <- data$projected.score
if (length(labels) != ncol(counts) || length(scores) != ncol(counts) ||
    anyNA(labels) || any(!is.finite(scores))) stop("Incomplete projection.")
selected <- colnames(counts) %in% colnames(tmp[["sketch"]])
meta <- data.frame(hd_cluster = labels, hd_score = scores, hd_sketch = selected, row.names = colnames(counts))
analysis <- SeuratObject::AddMetaData(analysis, meta)
clusters <- table(labels)
write_output("analysis", analysis)
write_output("clusters", data.frame(cluster = names(clusters), bins = as.integer(clusters),
  sampled = as.integer(table(factor(labels[selected], levels = names(clusters))))))
write_output("summary", list(n_bins = length(labels), n_sampled = sum(selected), n_clusters = length(clusters)))
