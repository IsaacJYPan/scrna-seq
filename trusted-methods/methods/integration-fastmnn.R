# batchelor correction vignette, using one combined object and a batch vector.
analysis <- inputs$analysis
if ("mnn" %in% SeuratObject::Reductions(analysis)) stop("mnn reduction already present.")
meta <- analysis[[]]
read_group <- function(key) {
  column <- params[[key]]
  x <- as.character(meta[[column]])
  if (length(x)!=nrow(meta) || anyNA(x) || any(!nzchar(trimws(x)))) stop("Missing batch or biological labels.")
  factor(x,levels=unique(x))
}
batch <- read_group("batch-column")
k <- params[["neighbors"]]
dims <- params[["dims"]]
if (nlevels(batch)<2 || min(table(batch))<max(30,2*k) || dims*2>=nrow(meta)) stop("Use multiple batches with enough cells.")
if (nzchar(params[["condition-column"]])) {
  condition <- read_group("condition-column")
  if (nlevels(condition)+nlevels(batch)>500 || nrow(meta)*(nlevels(condition)+nlevels(batch))>1e7) stop("Too many design levels.")
  if (nlevels(condition)>1 && qr(stats::model.matrix(~batch+condition))$rank<nlevels(batch)+nlevels(condition)-1)
    stop("Condition and batch effects cannot be separated.")
}
rna <- analysis[["RNA"]]
if (inherits(rna,"Assay5")) rna <- SeuratObject::JoinLayers(rna,layers="counts")
x <- SeuratObject::LayerData(rna,layer="counts")
if (!setequal(colnames(x),rownames(meta))) stop("Incomplete RNA counts.")
x <- x[,rownames(meta),drop=FALSE]
v <- if (inherits(x,"sparseMatrix")) x@x else x
if (any(!is.finite(v)) || any(v<0) || any(v!=floor(v)) || any(Matrix::colSums(x)==0)) stop("Use nonempty raw RNA counts.")
sce <- SingleCellExperiment::SingleCellExperiment(assays=list(counts=x))
sce <- batchelor::multiBatchNorm(sce,batch=batch)
model <- scran::modelGeneVar(sce,block=batch,density.weights=FALSE)
hvg <- scran::getTopHVGs(model,n=params[["features"]],var.threshold=0)
if (length(hvg)<=2*dims) stop("Too few variable genes. Reduce dimensions.")
set.seed(seed)
fit <- batchelor::fastMNN(sce,batch=batch,subset.row=hvg,k=k,d=dims)
emb <- SingleCellExperiment::reducedDim(fit,"corrected")
if (!setequal(rownames(emb),rownames(meta)) || ncol(emb)!=dims || any(!is.finite(emb))) stop("Invalid corrected coordinates.")
emb <- emb[rownames(meta),,drop=FALSE]
colnames(emb) <- paste0("MNN_",seq_len(dims))
info <- S4Vectors::metadata(fit)$merge.info
pairs <- vapply(info$pairs,nrow,integer(1))
if (any(pairs==0)) stop("Merge without mutual neighbors.")
analysis[["mnn"]] <- SeuratObject::CreateDimReducObject(embeddings=emb,key="MNN_",assay="RNA")
write_output("analysis",analysis)
write_output("merges",data.frame(step=seq_along(pairs),pairs=pairs,skipped=info$skipped,
                                  max_variance_lost=apply(info$lost.var,1,max,na.rm=TRUE)))
write_output("summary",list(n_batches=nlevels(batch),n_features=length(hvg),n_pairs=sum(pairs)))
