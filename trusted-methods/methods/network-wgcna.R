# Signed donor-level co-expression modules. No TOM files are written or read.
suppressPackageStartupMessages(library(WGCNA))
analysis <- inputs$analysis
meta <- analysis[[]]
key <- params[["donor-column"]]
if (!key %in% names(meta)) stop("Supply the independent donor column.")
donor <- as.character(meta[[key]])
if (anyNA(donor) || any(!nzchar(trimws(donor))) || length(unique(donor))<20 ||
    min(table(donor))<params[["min-cells"]]) stop("Require 20 independent donors and enough cells per donor.")
ids <- unique(donor)
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna,"Assay5")) rna <- SeuratObject::JoinLayers(rna,layers="counts")
x <- SeuratObject::LayerData(rna,layer="counts")
if (!setequal(colnames(x),rownames(meta)) || nrow(x)*length(ids)>1e7) stop("Check coverage or reduce dimensions.")
values <- if (inherits(x,"sparseMatrix")) x@x else x
if (any(!is.finite(values)) || any(values<0 | values!=floor(values))) stop("Expected integer RNA counts.")
map <- Matrix::sparseMatrix(i=seq_along(donor),j=match(donor,ids),x=1)
bulk <- as.matrix(x[,rownames(meta),drop=FALSE]%*%map)
colnames(bulk) <- ids
if (any(colSums(bulk)==0)) stop("Empty pseudobulk.")
y <- edgeR::DGEList(bulk)
keep <- rowSums(edgeR::cpm(y)>=1)>=ceiling(length(ids)/2)
if (sum(keep)<100 || any(colSums(bulk[keep,,drop=FALSE])==0)) stop("Too few expressed genes.")
y <- edgeR::calcNormFactors(y[keep,,keep.lib.sizes=FALSE])
logcpm <- edgeR::cpm(y,log=TRUE,prior.count=2)
v <- apply(logcpm,1,stats::var)
selected <- head(order(-v,rownames(logcpm)),params[["max-genes"]])
dat <- t(logcpm[selected[v[selected]>0],,drop=FALSE])
if (ncol(dat)<max(100,2*params[["module-size"]])) stop("Insufficient variable genes for module size.")
set.seed(seed)
net <- WGCNA::blockwiseModules(dat,power=params[["power"]],networkType="signed",TOMType="signed",
  maxBlockSize=5000,minModuleSize=params[["module-size"]],mergeCutHeight=.25,
  randomSeed=seed,nThreads=1,loadTOM=FALSE,saveTOMs=FALSE,numericLabels=TRUE,verbose=0)
labels <- as.integer(net$colors)
if (!any(labels>0) || !all(net$goodGenes) || !all(net$goodSamples)) stop("Review module fit and variable features.")
modules <- sort(unique(labels[labels>0]))
me <- as.matrix(net$MEs[,paste0("ME",modules),drop=FALSE])
if (nrow(me)!=length(ids) || any(!is.finite(me))) stop("Invalid eigengenes.")
kme <- rep(NA_real_,length(labels))
for (i in seq_along(modules)) {
  ix <- which(labels==modules[i])
  kme[ix] <- stats::cor(dat[,ix,drop=FALSE],me[,i])[,1]
}
genes <- data.frame(gene=colnames(dat),module=labels,kME=kme)
write_output("genes",genes[order(genes$module,-genes$kME),])
write_output("eigengenes",data.frame(donor=ids,me,row.names=NULL))
write_output("summary",list(n_donors=length(ids),n_modules=length(modules),n_unassigned=sum(labels==0)))
