suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
source("scripts/prepare-hd-cells.R")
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
mask <- data.frame(barcode=ids,segment_id=rep(c(1,0,2,3),3))
csv <- tempfile(fileext=".csv")
bundle <- tempfile(fileext=".h5")
prepare <- function(d) {
  write.csv(d,csv,row.names=FALSE)
  prepare_hd_cells(path,csv,bundle,block_size=2)
}
stopifnot(inherits(try(prepare(mask[-1,]),silent=TRUE),"try-error"),
          inherits(try(prepare(rbind(mask[-1,],mask[2,])),silent=TRUE),"try-error"))
report <- prepare(mask[12:1,])
print(report)
stopifnot(report[["background_umi"]]==sum(x[,c(2,6,10)]),
          sum(report[c("assigned_umi","background_umi")])==sum(x))
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=bundle))
obj <- readRDS(checkpoint)$global
print(obj[[]])
expected <- sapply(1:3,function(i) rowSums(x[,mask$segment_id==i]))
stopifnot(all(as.matrix(LayerData(obj,layer="counts"))==expected),
          identical(colnames(obj),paste0("segment-",1:3)),all(obj$x==c(2,6,8)),all(obj$y==4))
