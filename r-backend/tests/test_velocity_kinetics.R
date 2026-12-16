suppressPackageStartupMessages(library(Seurat))
set.seed(33)
s <- matrix(sample(10:80,100*120,replace=TRUE),100,dimnames=list(paste0("g",1:100),paste0("c",1:120)))
u <- round(s/2)
u[1,1:20] <- u[1,1:20]+20
u[1,101:120] <- pmax(1,u[1,101:120]-15)
source("r-backend/lib/seuratPipelineCore.R")
ids <- colnames(s)
all_counts <- Matrix::Matrix(rbind(s+u,s,u[100:1,]),sparse=TRUE)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path, mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- rownames(all_counts)
features[["feature_type"]] <- rep(c("Gene Expression","spliced","unspliced"),each=100)
features[["genome"]] <- rep("human",300)
m[["barcodes"]] <- ids
m[["data"]] <- all_counts@x
m[["indices"]] <- all_counts@i
m[["indptr"]] <- all_counts@p
m[["shape"]] <- dim(all_counts)
h5$close_all()
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc", minCells=1L, minFeatures=1L, applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p, read_capture_h5, checkpoint, single_input=path))
obj <- readRDS(checkpoint)$global
run <- function(a,k=1) {
  inputs <- list(analysis=a)
  params <- list(neighbors=k)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/velocity-kinetics.R",envir=environment())
  out
}
out <- run(obj)
d <- LayerData(out$analysis[["Velocity"]],layer="data")
stopifnot(out$summary$n_fitted==100,mean(d[1,1:20])>2,mean(d[1,101:120])< -2,
          abs(median(out$kinetics$gamma)-1)<.02,DefaultAssay(out$analysis)=="RNA")
stopifnot(run(obj,5)$summary$n_fitted>80)
bad <- obj
bad[["unspliced"]] <- NULL
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
bad[["unspliced"]] <- CreateAssayObject(counts=u[-1,])
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
bad[["unspliced"]] <- CreateAssayObject(counts=u+.5)
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
