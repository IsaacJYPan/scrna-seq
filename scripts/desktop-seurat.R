# Run under the same R and isolated library as the installed desktop app.
args <- commandArgs(trailingOnly = TRUE)
mode <- args[[1]]
profile <- args[[2]]
cat(R.version.string, R.version$platform, "\n")
if (mode == "before") {
  cat("Encoded spaces in --file:", any(grepl("~+~", grep("^--file=", commandArgs(), value = TRUE), fixed = TRUE)), "\n")
  print(.libPaths())
  stopifnot(getRversion() == "4.6.2")
  stopifnot(!requireNamespace("Seurat", quietly = TRUE),
            !requireNamespace("hdf5r", quietly = TRUE),
            !requireNamespace("edgeR", quietly = TRUE))
  quit(status = 0)
}
suppressPackageStartupMessages(library(Seurat))
for (pkg in c("Seurat", "hdf5r", "edgeR", "limma")) {
  stopifnot(identical(normalizePath(dirname(find.package(pkg))), normalizePath(Sys.getenv("R_LIBS_USER"))))
  cat(pkg, as.character(packageVersion(pkg)), "\n")
}
if (mode == "prepare") {
  data("pbmc_small", package = "SeuratObject")
  mat <- GetAssayData(pbmc_small, assay = "RNA", layer = "counts")
  stopifnot(ncol(mat) == 80L, nrow(mat) == 230L)
  out <- file.path(profile, "pbmc-small.h5")
  h5 <- hdf5r::H5File$new(out, mode = "w")
  tryCatch({
    g <- h5$create_group("matrix")
    g[["data"]] <- as.integer(mat@x)
    g[["indices"]] <- mat@i
    g[["indptr"]] <- mat@p
    g[["shape"]] <- dim(mat)
    g[["barcodes"]] <- colnames(mat)
    f <- g$create_group("features")
    f[["id"]] <- rownames(mat)
    f[["name"]] <- rownames(mat)
    f[["feature_type"]] <- rep("Gene Expression", nrow(mat))
    f[["genome"]] <- rep("human", nrow(mat))
    f[["_all_tag_keys"]] <- "genome"
  }, finally = h5$close_all())
  stopifnot(all(as.matrix(Read10X_h5(out)) == as.matrix(mat)))
  cat("Verified 10x HDF5 round-trip for pbmc_small\n")
} else {
  files <- list.files(file.path(profile, "built-in"), pattern = "^checkpoint[.]rds$", recursive = TRUE, full.names = TRUE)
  stopifnot(length(files) == 1L)
  obj <- readRDS(files[[1]])$global
  pca <- Embeddings(obj, "pca")
  map <- Embeddings(obj, "umap")
  clusters <- table(obj$seurat_clusters)
  stopifnot(inherits(obj, "Seurat"), ncol(obj) == 80, nrow(pca) == 80, ncol(pca) == 10,
            all(is.finite(pca)), identical(dim(map), c(80L, 2L)), all(is.finite(map)),
            sum(clusters) == 80, length(clusters) >= 2L)
  cat("Verified saved Seurat object:", ncol(obj), "cells,", ncol(pca), "PCs,",
      length(clusters), "clusters, 2D UMAP. Cluster sizes:", as.integer(clusters), "\n")
}
