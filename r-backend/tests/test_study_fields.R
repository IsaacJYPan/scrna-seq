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
source("scripts/prepare-study.R")
d <- data.frame(sample_id=c("A","B","C"),time=c(-.5,0,1),age=30:32,genotype=c("WT","KO","WT"))
prepare <- function(id,design=d) {
  csv <- tempfile(fileext=".csv")
  write.csv(design,csv,row.names=FALSE)
  bundle <- tempfile(fileext=".h5")
  prepare_study(path,csv,id,bundle)
  list(storage_key=bundle,donor_code="D1")
}
inputs <- lapply(d$sample_id,prepare)
run <- function(items) {
  checkpoint <- tempfile(fileext=".rds")
  p <- list(stopAfter="qc",minCells=0L,minFeatures=1L,applyQcFilter=FALSE)
  invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,dataset_inputs=items,
    sample_names=d$sample_id,condition_names=c("x","y","z")))
  readRDS(checkpoint)$global
}
obj <- run(inputs)
stopifnot(ncol(obj)==27,all(obj$age==rep(30:32,each=9)),all(obj$time==rep(d$time,each=9)),
          all(obj$genotype==rep(d$genotype,each=9)),all(obj$donor_code=="D1"),
          !"stratum" %in% names(obj[[]]),
          grepl("match",tryCatch(run(rev(inputs)),error=conditionMessage)))
inputs[[1]] <- prepare("A",d[1:2])
stopifnot(grepl("same study fields",tryCatch(run(inputs),error=conditionMessage)))
reject <- function(data) stopifnot(inherits(try(prepare("A",data),silent=TRUE),"try-error"))
reject(rbind(d,d[1,]))
reject(transform(d,time=Inf))
reject(transform(d,extra=1))
reject(transform(d,genotype=""))
