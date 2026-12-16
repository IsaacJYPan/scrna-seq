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
load_bundle <- function(ref,q,labels,xy=NULL,gene="Marker") {
  bundle <- tempfile(fileext=".h5")
  checkpoint <- tempfile(fileext=".rds")
  prepare_reference(capture(ref),capture(q[nrow(q):1,]),csv(labels),bundle,
                    if(!is.null(xy)) csv(xy) else NULL,gene)
  p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
  invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,single_input=bundle))
  readRDS(checkpoint)$global
}
set.seed(53)
x <- matrix(rpois(500*400, 2), 500, dimnames = list(paste0("G",1:500), paste0("cell",1:400)))
a <- seq_len(ncol(x)) %% 2 == 0
x[1:70,a] <- x[1:70,a] + 8
x[71:140,!a] <- x[71:140,!a] + 8
ref <- x[,1:200]
q <- x[,201:400]
colnames(q) <- colnames(ref)
labels <- data.frame(barcode=colnames(ref),cell_type=ifelse(a[1:200],"A","B"))
ref <- rbind(ref,Marker=ifelse(a[1:200],50,0))
obj <- load_bundle(ref,q,labels)
stopifnot(!"Marker" %in% rownames(obj),all(is.na(obj$projection_counts[201:400])))
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("role-column"="role",dims=10)
  seed <- 23
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/transfer-expression.R",envir=environment())
  out
}
out <- run(obj)
v <- out$predictions$predicted_log_expression
print(cor(v,as.numeric(a[201:400])))
stopifnot(cor(v,as.numeric(a[201:400]))>.95,all(out$predictions$cell==colnames(obj)[201:400]))
obj$projection_counts[201] <- 1
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"),
          inherits(try(load_bundle(ref,q,labels,gene="missing"),silent=TRUE),"try-error"))
