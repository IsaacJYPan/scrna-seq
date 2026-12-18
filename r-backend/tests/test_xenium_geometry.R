suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
ids <- paste0("cell",1:10)
x <- matrix(1,10,10,dimnames=list(paste0("f",1:10),ids))
x[1:5,1] <- 0
x[6,1] <- 10
x[8,10] <- 11
all_counts <- Matrix::Matrix(x,sparse=TRUE)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path, mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- rownames(all_counts)
features[["feature_type"]] <- rep(c("Gene Expression","Negative Control Probe","Negative Control Codeword"),c(5,2,3))
features[["genome"]] <- rep("human",10)
m[["barcodes"]] <- ids
m[["data"]] <- all_counts@x
m[["indices"]] <- all_counts@i
m[["indptr"]] <- all_counts@p
m[["shape"]] <- dim(all_counts)
h5$close_all()
source("scripts/prepare-xenium.R")
before <- tools::md5sum(path)
cells <- data.frame(cell_id=ids,x_centroid=seq_len(10),y_centroid=rep(c(1,2),5),cell_area=21:30,nucleus_area=5)
csv <- tempfile(fileext=".csv.gz")
con <- gzfile(csv,"wt")
write.csv(cells[10:1,],con,row.names=FALSE)
close(con)
bundle <- tempfile(fileext=".h5")
prepare_xenium(path,csv,bundle)
stopifnot(identical(before,tools::md5sum(path)),inherits(try(prepare_xenium(path,csv,bundle),silent=TRUE),"try-error"))
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=1L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=bundle))
obj <- readRDS(checkpoint)$global
xy <- GetTissueCoordinates(obj[["xenium"]])
print(xy)
stopifnot(identical(colnames(obj),ids[-1]),all(obj$x==2:10),all(obj$cell_area==22:30),
          all(xy$x==2:10),identical(as.character(xy$cell),ids[-1]),all(obj$nCount_RNA==5))
inputs <- list(analysis=obj)
params <- list("field-column"="field","area-column"="cell_area","nucleus-column"="nucleus_area","min-counts"=1,"min-genes"=1)
out <- list()
write_output <- function(name,value) out[[name]] <<- value
sys.source("trusted-methods/methods/xenium-qc.R",envir=environment())
print(out$summary)
bad <- function(data) {
  file <- tempfile(fileext=".csv")
  write.csv(data,file,row.names=FALSE)
  dest <- tempfile(fileext=".h5")
  stopifnot(inherits(try(prepare_xenium(path,file,dest),silent=TRUE),"try-error"),!file.exists(dest))
}
bad(cells[-1,])
bad(transform(cells,cell_id="same"))
bad(transform(cells,x_centroid=NA_real_))
stopifnot(out$summary$areas_checked,out$summary$n_cells==9,
          all(out$analysis$xqc_nuclear_fraction==5/(22:30)),
          all(out$analysis$xqc_transcript_density==5/(22:30)))
# A plain matrix still imports without creating a spatial image.
stopifnot(is.null(attr(read_capture_h5(path),"xenium_geometry")))
# Dimension errors must be caught in the worker even if the preparer was bypassed.
broken <- tempfile(fileext=".h5")
stopifnot(file.copy(path,broken))
file <- hdf5r::H5File$new(broken,mode="r+")
file[["matrix/cairn_xenium_v1"]] <- matrix(1,4,10)
file$close_all()
stopifnot(inherits(try(read_capture_h5(broken),silent=TRUE),"try-error"))
