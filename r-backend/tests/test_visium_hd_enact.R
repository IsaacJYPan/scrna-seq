suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
source("scripts/prepare-hd-region.R")
ids <- sprintf("s_002um_%05d_%05d-1",rep(1:3,each=4),rep(1:4,3))
x <- matrix(1:120,10,dimnames=list(paste0("g",1:10),ids))
x[1:5,3:5] <- 0
all_counts <- Matrix::Matrix(x,sparse=TRUE)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path, mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- rownames(all_counts)
features[["feature_type"]] <- rep("Gene Expression",10)
features[["genome"]] <- rep("human",10)
m[["barcodes"]] <- ids
m[["data"]] <- all_counts@x
m[["indices"]] <- all_counts@i
m[["indptr"]] <- all_counts@p
m[["shape"]] <- dim(all_counts)
h5$close_all()
mask <- data.frame(barcode=ids[c(12,2,6,3,9)],segment_id=c(2,1,1,2,0))
parts <- data.frame(barcode=ids[9],segment_id=c(2,1),fraction=c(.5,.25))
prepare <- function(m,overlap=parts) {
  shared <- tempfile(fileext=".csv")
  write.csv(overlap,shared,row.names=FALSE)
  csv <- tempfile(fileext=".csv")
  write.csv(m,csv,row.names=FALSE)
  bundle <- tempfile(fileext=".h5")
  prepare_hd_region(path,csv,bundle,shared)
  bundle
}
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=prepare(mask)))
obj <- readRDS(checkpoint)$global
run <- function(a) {
  inputs <- list(analysis=a)
  params <- list(genes="g1,g3")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/visium-hd-enact.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
expected <- cbind(x[,2]+x[,6]+.25*x[,9],x[,3]+x[,12]+.5*x[,9])
stopifnot(all(z$estimates$estimated_umi==as.numeric(expected[c(1,3),])),
          z$summary$unassigned_umi==sum(x[,9])*.25,all(z$segments$estimated_total==colSums(expected)),
          inherits(try(prepare(mask,transform(parts,fraction=.8)),silent=TRUE),"try-error"),
          inherits(try(prepare(mask,parts[1,]),silent=TRUE),"try-error"),
          inherits(try(prepare(mask,transform(parts,barcode=ids[2])),silent=TRUE),"try-error"))
