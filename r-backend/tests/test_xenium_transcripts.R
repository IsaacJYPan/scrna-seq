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
formals(summarize_xenium)$chunk <- 4L
d <- data.frame(feature_name=rep(paste0("f",1:5),9),cell_id=rep(ids[2:10],each=5),qv=20,
                overlaps_nucleus=rep(c(1,1,0,0,0),9))
d <- rbind(d,data.frame(feature_name=c("f1","f2","f1","f7"),cell_id=c("UNASSIGNED","UNASSIGNED","cell2","cell1"),
                         qv=c(19,30,19.9,21),overlaps_nucleus=0))
prep <- function(d) {
  tr <- tempfile(fileext=".csv.gz")
  con <- gzfile(tr,"wt")
  write.csv(d,con,row.names=FALSE)
  close(con)
  dest <- tempfile(fileext=".h5")
  prepare_xenium(path,csv,dest,tr)
  dest
}
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=prep(d)))
obj <- readRDS(checkpoint)$global
run <- function(obj) {
  inputs <- list(analysis=obj)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/xenium-transcripts.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
stopifnot(z$summary$n_calls==48,z$summary$q20_fraction==46/48,z$summary$assignment_fraction==45/46,
          z$summary$nuclear_fraction==.4,is.na(z$cells$nuclear_fraction[1]),z$cells$q20_fraction[2]==5/6,
          inherits(try(run(obj[,2:10]),silent=TRUE),"try-error"))
reject <- function(x) stopifnot(inherits(try(prep(x),silent=TRUE),"try-error"))
reject(d[-1,])
reject(transform(d,qv=-1))
reject(transform(d,cell_id="unknown"))
reject(transform(d,overlaps_nucleus=3))
