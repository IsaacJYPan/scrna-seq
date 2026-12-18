suppressPackageStartupMessages(library(Seurat))
source("r-backend/lib/seuratPipelineCore.R")
source("scripts/prepare-vdj.R")
ids <- paste0("cell",1:24)
x <- matrix(1,10,24,dimnames=list(paste0("g",1:10),ids))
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
d <- data.frame(barcode=rep(ids,each=2),chain=rep(c("TRA","TRB"),24),
                high_confidence=TRUE,productive=TRUE,is_cell=TRUE,
                v_gene=rep(c(rep("v0",10),paste0("v",1:14)),each=2),j_gene="j",cdr3_nt="ACG")
d$productive[48] <- FALSE
d <- rbind(d,transform(d[45,],v_gene="extra"),d[1,])
prepare <- function(d,lineage="TCR") {
  csv <- tempfile(fileext=".csv")
  write.csv(d,csv,row.names=FALSE)
  bundle <- tempfile(fileext=".h5")
  prepare_vdj(path,csv,lineage,bundle)
  bundle
}
one <- prepare(d)
two <- prepare(d[nrow(d):1,])
b <- transform(d,chain=ifelse(chain=="TRA","IGH","IGK"))
stopifnot(startsWith(attr(read_capture_h5(prepare(b,"BCR")),"paired_clonotype")[1],"BCR-"))
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc",minCells=0L,minFeatures=0L,applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p,read_capture_h5,checkpoint,
    dataset_inputs=list(list(storage_key=one),list(storage_key=two)),sample_names=c("A","B"),condition_names=c("x","y")))
a <- readRDS(checkpoint)$global
stopifnot(identical(unname(a$paired_clonotype[1:24]),unname(a$paired_clonotype[25:48])))
run <- function(a,overlap=FALSE) {
  inputs <- list(analysis=a)
  params <- list("sample-column"="sample_id","clone-column"="paired_clonotype","min-cells"=10)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  if (overlap) sys.source("trusted-methods/methods/clonotype-overlap.R",envir=environment()) else sys.source("trusted-methods/methods/clonotype-expansion.R",envir=environment())
  out
}
out <- run(a)
print(out$samples)
s <- out$samples
stopifnot(out$summary$n_excluded==4,all(s$assigned==22),all(s$clonotypes==13),
          all(abs(s$ranks_1_10-19/22)<1e-9),all(abs(s$inverse_simpson-22^2/112)<1e-9),
          all(abs(s$ranks_11_100-3/22)<1e-9),run(a,TRUE)$results$jaccard==1)
a$paired_clonotype <- "unassigned"
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"),inherits(try(prepare(d[d$chain=="TRA",]),silent=TRUE),"try-error"))
