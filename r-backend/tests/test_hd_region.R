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
prepare <- function(m) {
  csv <- tempfile(fileext=".csv")
  write.csv(m,csv,row.names=FALSE)
  bundle <- tempfile(fileext=".h5")
  prepare_hd_region(path,csv,bundle)
  bundle
}
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=prepare(mask)))
obj <- readRDS(checkpoint)$global
stopifnot(identical(colnames(obj),ids[c(2,3,6,9,12)]),
          all(as.matrix(LayerData(obj,layer="counts"))==x[,colnames(obj)]))
params <- list(assay="RNA",column="array_col",row="array_row",section="section",segment="segment_id",radius=0)
inputs <- list(analysis=obj)
out <- list()
write_output <- function(name,value) out[[name]] <<- value
sys.source("trusted-methods/methods/visium-hd-segments.R",envir=environment())
stopifnot(all(out$segments$x==c(4,7)),all(out$segments$y==c(3,4)),
          all(as.matrix(LayerData(out$analysis,layer="counts"))==cbind(x[,2]+x[,6],x[,3]+x[,12])),
          out$summary$unassigned_umi==sum(x[,9]))
reject <- function(m) stopifnot(inherits(try(prepare(m),silent=TRUE),"try-error"))
reject(rbind(mask,mask[1,]))
reject(transform(mask,barcode=sub("002um","008um",barcode)))
reject(transform(mask,barcode=sub("-1$","-2",barcode)))
reject(transform(mask,segment_id=0))
