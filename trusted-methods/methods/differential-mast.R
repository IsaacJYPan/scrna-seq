# Finak et al. MAST hurdle model with one independent sample per subject.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(params[["sample-column"]],params[["donor-column"]],params[["condition-column"]])
if (!all(columns %in% names(meta)) || anyDuplicated(columns)) stop("Use distinct sample, donor and condition columns.")
design <- meta[columns]
names(design) <- c("sample","donor","arm")
design[] <- lapply(design,as.character)
if (anyNA(design) || any(!nzchar(trimws(unlist(design))))) stop("Incomplete metadata.")
samples <- unique(design)
if (anyDuplicated(samples$sample) || anyDuplicated(samples$donor)) stop("Use one independent sample per donor with consistent labels.")
arms <- c(params[["reference"]],params[["test"]])
if (anyDuplicated(arms) || !setequal(arms,samples$arm) || min(table(samples$arm))<4) stop("Use two groups with at least four donors each.")
if (min(table(design$sample))<20 || nrow(design)>20000) stop("Use at least 20 cells per sample and at most 20000 cells.")
genes <- trimws(strsplit(params[["genes"]],",",fixed=TRUE)[[1]])
if (!length(genes) || anyDuplicated(genes) || length(genes)>50) stop("Choose 1–50 distinct genes.")
a <- analysis[["RNA"]]
if (inherits(a,"Assay5")) a <- SeuratObject::JoinLayers(a,layers="counts")
x <- SeuratObject::LayerData(a,layer="counts")
if (!setequal(colnames(x),rownames(meta)) || !all(genes %in% rownames(x))) stop("Check gene names and RNA coverage.")
x <- x[,rownames(meta),drop=FALSE]
v <- if (inherits(x,"sparseMatrix")) x@x else x
depth <- Matrix::colSums(x)
if (any(!is.finite(v)) || any(v<0) || any(v!=floor(v)) || any(depth<=0)) stop("Raw nonempty libraries required.")
values <- log2(1+sweep(as.matrix(x[genes,,drop=FALSE]),2,depth/10000,"/"))
design$donor <- factor(design$donor)
design$treated <- as.integer(design$arm==arms[2])
design$cdr <- as.numeric(scale(Matrix::colSums(x[!rownames(x) %in% genes,,drop=FALSE]>0)))
if (any(!is.finite(design$cdr)) || qr(model.matrix(~cdr+treated,design))$rank!=3) stop("Check cellular detection rate variation.")
for (g in genes) {
  supported <- tapply(values[g,]>0,design$donor,function(y) sum(y)>=3 && sum(!y)>=3)
  if (!all(supported)) stop("Each target needs three detected and three undetected cells per donor.")
}
design$wellKey <- rownames(design)
sca <- MAST::FromMatrix(exprsArray=values,cData=design,fData=data.frame(primerid=genes,row.names=genes))
fit <- MAST::zlm(~cdr+treated+(1|donor),sca,method="glmer",ebayes=FALSE,parallel=FALSE,silent=TRUE)
lrt <- MAST::lrTest(fit,"treated",parallel=FALSE)
if (!all(fit@converged) || any(lrt[genes,"hurdle","df"]!=2)) stop("Both hurdle components must be estimable.")
p <- lrt[genes,"hurdle","Pr(>Chisq)"]
result <- data.frame(gene=genes,log_odds_detection=fit@coefD[genes,"treated"],
                     positive_log2_change=fit@coefC[genes,"treated"],
                     p_value=p,FDR=p.adjust(p,method="BH"))
if (any(!is.finite(as.matrix(result[-1])))) stop("Non-estimable hurdle model.")
write_output("results",result[order(result$FDR),])
write_output("summary",list(n_samples=nrow(samples),n_cells=nrow(design),n_significant=sum(result$FDR<.05)))
