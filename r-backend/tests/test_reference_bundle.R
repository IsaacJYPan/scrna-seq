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
load_bundle <- function(ref,q,labels,xy=NULL) {
  bundle <- tempfile(fileext=".h5")
  checkpoint <- tempfile(fileext=".rds")
  prepare_reference(capture(ref),capture(q[nrow(q):1,]),csv(labels),bundle,
                    if(!is.null(xy)) csv(xy) else NULL)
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
obj <- load_bundle(ref,q,labels)
stopifnot(identical(colnames(obj),c(paste0("ref-",colnames(ref)),paste0("query-",colnames(q)))),
          all(is.na(obj$cell_type[201:400])),all(obj$cell_type[1:200]==labels$cell_type),
          all(obj$reference_depth[1:200]==colSums(ref)))
inputs <- list(analysis=obj)
seed <- 1
params <- list("role-column"="role","label-column"="cell_type",dims=10,"min-score"=.5)
out <- list()
write_output <- function(name,value) out[[name]] <<- value
sys.source("trusted-methods/methods/transfer-labels.R",envir=new.env(parent=environment()))
correct <- sum(out$analysis$transfer_label[201:400]==labels$cell_type,na.rm=TRUE)
print(correct)
stopifnot(correct>190,inherits(try(load_bundle(ref,q,labels[-1,]),silent=TRUE),"try-error"))
set.seed(43)
genes <- paste0("Gene", 1:200)
mu <- matrix(1, 200, 3)
for (i in 1:3) mu[(i-1)*50 + 1:50, i] <- 20
labels <- rep(1:3, each = 50)
ref <- matrix(rpois(30000, mu[,labels]), 200, dimnames = list(genes, paste0("r", 1:150)))
mix <- cbind(diag(3)[, rep(1:3, each = 10)], matrix(c(.5,.5,0), 3, 10))
spot <- matrix(rpois(8000, mu %*% mix), 200, dimnames = list(genes, paste0("s",1:40)))
anno <- data.frame(barcode=colnames(ref),cell_type=LETTERS[labels])
coords <- data.frame(barcode=colnames(spot),x=1:40,y=1)
ref <- rbind(ref,extra=3)
obj <- load_bundle(ref,spot,anno,coords)
stopifnot(all(obj$reference_depth[1:150]==colSums(ref)),all(obj$x[151:190]==1:40),
          inherits(try(load_bundle(ref,spot,anno,transform(coords,x=1)),silent=TRUE),"try-error"))
inputs <- list(analysis=obj)
params <- list("reference-assay"="RNA","spatial-assay"="RNA","depth-column"="reference_depth",
               "x-column"="x","y-column"="y","label-column"="cell_type")
out <- list()
sys.source("trusted-methods/methods/spatial-rctd.R",envir=new.env(parent=environment()))
w <- as.matrix(out$weights[match(paste0("query-",colnames(spot)),out$weights$spot),-1])
print(out$summary)
stopifnot(all(max.col(w[1:30,])==rep(1:3,each=10)),abs(mean(w[31:40,1])-.5)<.15,
          all(abs(rowSums(w)-1)<1e-6))
