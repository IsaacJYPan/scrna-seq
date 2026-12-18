suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
ids <- paste0("cell",1:30)
x <- matrix(1,10,30,dimnames=list(paste0("f",1:10),ids))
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
source("scripts/prepare-section.R")
set.seed(159)
tab <- data.frame(barcode=ids,x=runif(30),y=runif(30),landmark=c(LETTERS[1:9],rep("",21)))
prepare <- function(d) {
  csv <- tempfile(fileext=".csv")
  write.csv(d[rev(seq_len(nrow(d))),],csv,row.names=FALSE)
  bundle <- tempfile(fileext=".h5")
  prepare_section(path,csv,bundle)
  list(storage_key=bundle,donor_code="D1")
}
items <- list(prepare(tab),prepare(transform(tab,x=x+20,y=y+5)))
load_sections <- function(items) {
  checkpoint <- tempfile(fileext=".rds")
  p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
  invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,dataset_inputs=items,
    sample_names=c("A","B"),condition_names=c("one","one")))
  readRDS(checkpoint)$global
}
obj <- load_sections(items)
stopifnot(max(abs(obj$x-c(tab$x,tab$x+20)))<1e-10,all(obj$landmark==rep(tab$landmark,2)))
run <- function(key) {
  inputs <- list(analysis=obj)
  params <- list("x-column"="x","y-column"="y","field-column"="field","landmark-column"="landmark",
                 reference="A",moving="B",reflection="forbid")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source(paste0("trusted-methods/methods/",key,".R"),envir=environment())
  stopifnot(max(abs(out$analysis$registered_x-rep(tab$x,2)))<1e-8,out$summary$rmse<1e-8)
}
run("spatial-register")
run("spatial-tps")
obj <- load_sections(list(prepare(transform(tab,landmark="")),prepare(transform(tab,x=x+20,y=y+5,landmark=""))))
run("spatial-icp")
stopifnot(inherits(try(prepare(tab[-1,]),silent=TRUE),"try-error"),
          inherits(try(prepare(transform(tab,landmark="X")),silent=TRUE),"try-error"),
          inherits(try(load_sections(list(items[[1]],list(storage_key=path))),silent=TRUE),"try-error"))
annotated <- transform(tab,cell_type=rep(c("CD4+ T","B"),15),niches=rep(c("rim","core"),each=15))
one <- prepare(annotated)
two <- prepare(transform(annotated,x=x+1))
o <- load_sections(list(one,two))
stopifnot(identical(unname(o$cell_type),rep(annotated$cell_type,2)),
          identical(unname(o$niches),rep(annotated$niches,2)),
          inherits(try(load_sections(list(one,items[[2]])),silent=TRUE),"try-error"),
          inherits(try(prepare(transform(annotated,niches="")),silent=TRUE),"try-error"))
