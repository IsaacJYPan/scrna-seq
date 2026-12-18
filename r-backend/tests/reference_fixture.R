suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
source("scripts/prepare-reference.R")
capture <- function(a) {
  all_counts <- Matrix::Matrix(a,sparse=TRUE)
  path <- tempfile(fileext=".h5")
  h5 <- hdf5r::H5File$new(path, mode="w")
  m <- h5$create_group("matrix")
  features <- m$create_group("features")
  features[["name"]] <- features[["id"]] <- rownames(all_counts)
  features[["feature_type"]] <- rep("Gene Expression",nrow(a))
  features[["genome"]] <- rep("human",nrow(a))
  m[["barcodes"]] <- colnames(a)
  m[["data"]] <- all_counts@x
  m[["indices"]] <- all_counts@i
  m[["indptr"]] <- all_counts@p
  m[["shape"]] <- dim(all_counts)
  h5$close_all()
  path
}
csv <- function(x) {
  path <- tempfile(fileext=".csv")
  write.csv(x[nrow(x):1,,drop=FALSE],path,row.names=FALSE)
  path
}
load_bundle <- function(ref,q,labels,xy=NULL,gene=NULL) {
  bundle <- tempfile(fileext=".h5")
  checkpoint <- tempfile(fileext=".rds")
  prepare_reference(capture(ref),capture(q[nrow(q):1,]),csv(labels),bundle,
                    if(!is.null(xy)) csv(xy) else NULL,gene)
  p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
  invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=bundle))
  readRDS(checkpoint)$global
}
