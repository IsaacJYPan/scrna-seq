suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
ids <- paste0("cell",1:10)
x <- matrix(1,10,10,dimnames=list(paste0("f",1:10),ids))
x[1:5,1] <- 0
x[1:2,2:10] <- 4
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
cells <- data.frame(cell_id=ids,x_centroid=20*seq_len(10)+1,y_centroid=11,cell_area=21:30,nucleus_area=5)
csv <- tempfile(fileext=".csv.gz")
con <- gzfile(csv,"wt")
write.csv(cells[10:1,],con,row.names=FALSE)
close(con)
bundle <- tempfile(fileext=".h5")
transcripts <- do.call(rbind,lapply(2:10,function(i)
  data.frame(feature_name=c(rep("f1",4),rep("f2",4),"f3","f4","f5","f2"),cell_id=ids[i],
             qv=c(rep(20,11),19),overlaps_nucleus=0,x_location=20*i+1+c(rep(0,4),1,0,-1,0,0,0,0,30),
             y_location=11+c(rep(0,4),0,1,0,-1,0,0,0,30))))
transcripts$cell_id[12] <- "UNASSIGNED"
tr <- tempfile(fileext=".csv")
write.csv(transcripts,tr,row.names=FALSE)
genes <- tempfile()
writeLines(c("f1","f2"),genes)
formals(summarize_xenium)$chunk <- 7L
prepare_xenium(path,csv,bundle,tr,genes)
source("scripts/prepare-boundaries.R")
boundary <- do.call(rbind,lapply(10:1,function(i) {
  x <- c(0,2,2,0,0)
  y <- c(0,0,2,2,0)
  if (i==2) { x <- c(0,0,1,1,2,2); y <- c(0,2,2,1,1,0) }
  data.frame(cell_id=ids[i],vertex_x=x+20*i,vertex_y=y+10)
}))
load_cells <- function(d) {
  file <- tempfile(fileext=".csv")
  write.csv(d,file,row.names=FALSE)
  prepared <- tempfile(fileext=".h5")
  prepare_boundaries(bundle,file,prepared)
  checkpoint <- tempfile(fileext=".rds")
  p <- list(stopAfter="qc",minCells=0L,minFeatures=1L,applyQcFilter=FALSE)
  invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=prepared))
  readRDS(checkpoint)$global
}
run <- function(a) {
  inputs <- list(analysis=a)
  params <- list(tolerance=.2)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/xenium-morphology.R",envir=environment())
  out
}
a <- load_cells(boundary)
z <- run(a)
print(z$cells[1:2,])
stopifnot(all(abs(z$cells$moment_um2[-1]-2/3)<1e-9),abs(z$cells$center_x[1]-40-5/6)<1e-9)
score <- function(o,k=3) {
  inputs <- list(analysis=o)
  params <- list("min-molecules"=k)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/xenium-dispersion.R",envir=environment())
  out
}
b <- score(z$analysis)
print(b$genes)
stopifnot(b$summary$n_molecules==72,b$summary$n_cells==9,b$summary$n_genes==2,
          all(abs(b$genes$median_dispersion-c(0,1.5))<1e-9),
          grepl("threshold",tryCatch(score(z$analysis,5),error=conditionMessage)),
          grepl("morphology",tryCatch(score(a),error=conditionMessage)))
