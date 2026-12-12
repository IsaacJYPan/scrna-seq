# A saved version records what it changed. Run from the repository root.
runtime <- new.env(parent = globalenv())
sys.source(file.path("r-backend", "plumber.R"), envir = runtime)
suppressPackageStartupMessages(library(Seurat))
set.seed(5)
counts <- Matrix::rsparsematrix(300, 200, 0.4, rand.x = function(n) rpois(n, 3) + 1)
dimnames(counts) <- list(paste0("Gene", 1:300), paste0("Cell", 1:200))
obj <- CreateSeuratObject(counts)
obj <- NormalizeData(obj, verbose = FALSE)
obj <- FindVariableFeatures(obj, nfeatures = 60, verbose = FALSE)
obj <- ScaleData(obj, verbose = FALSE)
obj <- RunPCA(obj, npcs = 5, verbose = FALSE)
obj$seurat_clusters <- factor(rep(0:3, 50))
obj$sample_id <- rep(c("a", "b"), 100)
Idents(obj) <- "seurat_clusters"
parts <- runtime$version_parts
changed <- function(new, old = obj) runtime$version_changes(parts(old), parts(new))

stopifnot(is.null(runtime$version_changes(NULL, parts(obj))),
          is.list(changed(obj)), length(changed(obj)) == 0)
named <- obj
named$cell_type <- unname(c(`0` = "T", `1` = "B", `2` = "NK", `3` = "Mono")[as.character(obj$seurat_clusters)])
Idents(named) <- "cell_type"
stopifnot(identical(changed(named), list(labels_added = list("cell_type"))),
          identical(changed(obj, named), list(labels_removed = list("cell_type"))))
renamed <- named
renamed$cell_type[renamed$cell_type == "Mono"] <- "Monocyte"
stopifnot(identical(changed(renamed, named), list(labels_changed = list("cell_type"))))
finer <- obj
finer$seurat_clusters <- factor(rep(0:4, 40))
finer$RNA_snn_res.1 <- finer$seurat_clusters
stopifnot(identical(changed(finer), list(clusters = list(from = 4L, to = 5L))))
fewer <- changed(subset(obj, cells = colnames(obj)[1:150]))
stopifnot(isTRUE(all.equal(fewer, list(cells = list(from = 200, to = 150)))))
mapped <- obj
mapped[["umap3d"]] <- CreateDimReducObject(Embeddings(obj, "pca")[, 1:3], key = "UMAP3D_", assay = "RNA")
stopifnot(identical(changed(mapped), list(maps_added = list("umap3d"))))
stopifnot(isTRUE(changed(NormalizeData(obj, scale.factor = 5000, verbose = FALSE))$normalization),
          isTRUE(changed(FindVariableFeatures(obj, nfeatures = 80, verbose = FALSE))$variable_genes))

# The open session keeps the fingerprints of the version it was opened from.
runtime$live_revision <- 0; runtime$live_saved_revision <- 0
runtime$live_saved_parts <- parts(obj)
runtime$store_active_session("user-1:obj-ao_open", obj, obj)
runtime$restore_active_session()
stopifnot(is.null(runtime$live_saved_parts))
runtime$restore_active_session(runtime$load_active_session("user-1:obj-ao_open"))
stopifnot(identical(runtime$live_saved_parts, parts(obj)))
cat("version changes: ok\n")
