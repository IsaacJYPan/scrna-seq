suppressPackageStartupMessages(library(Seurat))
set.seed(5)
x <- matrix(rnbinom(4000, mu=4, size=3), 4, dimnames=list(paste0("tag",1:4),paste0("cell",1:1000)))
truth <- rep(1:4, each=200)
x[cbind(truth,1:800)] <- rpois(800,300)
x[1:2,801:900] <- rpois(200,300)
# Write a 10x v3 feature-barcode file. The final barcode fails RNA filtering.
source("r-backend/lib/seuratPipelineCore.R")
ids <- c(colnames(x),"drop")
rna <- matrix(5, 4, length(ids), dimnames = list(paste0("G",1:4),ids))
rna[,length(ids)] <- 0
all_counts <- Matrix::Matrix(rbind(rna,cbind(x,1),protein=1,protein2=2), sparse=TRUE)
path <- tempfile(fileext=".h5")
h5 <- hdf5r::H5File$new(path, mode="w")
m <- h5$create_group("matrix")
features <- m$create_group("features")
features[["name"]] <- features[["id"]] <- rownames(all_counts)
features[["feature_type"]] <- c(rep("Gene Expression",4),rep("Multiplexing Capture",4),rep("Antibody Capture",2))
features[["genome"]] <- rep("human",10)
m[["barcodes"]] <- ids
m[["data"]] <- all_counts@x
m[["indices"]] <- all_counts@i
m[["indptr"]] <- all_counts@p
m[["shape"]] <- dim(all_counts)
h5$close_all()
checkpoint <- tempfile(fileext=".rds")
p <- list(stopAfter="qc", minCells=1L, minFeatures=1L, applyQcFilter=FALSE)
invisible(run_seurat_pipeline_core(p, Read10X_h5, checkpoint, single_input=path))
obj <- readRDS(checkpoint)$global
stopifnot(identical(colnames(obj),colnames(x)),DefaultAssay(obj)=="RNA",
          all(obj$nCount_RNA==20), all(as.matrix(LayerData(obj[["HTO"]],layer="counts"))==x),
          all(obj$nCount_ADT==3))
run <- function(a) {
  inputs <- list(analysis=a)
  seed <- 123
  params <- list(assay="HTO",quantile=.99)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/demultiplex-hto.R",envir=environment())
  out
}
out <- run(obj)
print(out$summary)
a <- out$analysis
stopifnot(sum(a$hash_tag[1:800] == paste0("tag",truth),na.rm=TRUE)>720,
          sum(a$hash_class[801:900]=="Doublet")>90,
          sum(a$hash_class[901:1000]=="Negative")>80,
          sum(out$tags$singlets)==out$summary$n_singlets,
          identical(Idents(a),Idents(obj)), grepl("Existing",tryCatch(run(a),error=conditionMessage)))

# Seurat drops the feature ID for some one-row panels. Keep the RNA path usable.
reader <- function(key) list("Gene Expression"=rna,"Antibody Capture"=setNames(rep(1,length(ids)),ids))
invisible(run_seurat_pipeline_core(p, reader, checkpoint, single_input=path))
stopifnot(identical(Assays(readRDS(checkpoint)$global),"RNA"))
# Do not pool tag panels across captures with potentially reused barcodes.
invisible(run_seurat_pipeline_core(p, reader, checkpoint,
  dataset_inputs=list(list(storage_key="a"),list(storage_key="b")),
  sample_names=c("first","second"),condition_names=c("a","b")))
merged <- readRDS(checkpoint)$global
stopifnot(identical(Assays(merged),"RNA"),ncol(merged)==2000,all(table(merged$sample_id)==1000))
