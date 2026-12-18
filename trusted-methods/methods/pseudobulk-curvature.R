# Orthogonalize a natural spline against a straight line to isolate curvature.
# One preselected population. Aggregate the raw RNA counts by biological sample.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], exposure = params[["exposure-column"]])
batch <- params[["batch-column"]]
if (nzchar(batch)) columns["batch"] <- batch
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Use distinct existing design columns.")
info <- meta[unname(columns)]
names(info) <- names(columns)
info[] <- lapply(info, as.character)
if (any(vapply(info, function(v) anyNA(v) || any(!nzchar(trimws(v))), logical(1)))) stop("Missing design labels.")
sample_id <- info$sample_id
info <- unique(info)
if (anyDuplicated(info$sample_id)) stop("A sample has conflicting design labels.")
rownames(info) <- info$sample_id
info$n_cells <- as.integer(table(sample_id)[info$sample_id])
if (any(info$n_cells < params[["min-cells"]])) stop("A sample falls below the minimum number of cells.")
x <- suppressWarnings(as.numeric(info$exposure))
if (any(!is.finite(x)) || length(unique(x))<6 || length(x)<12)
  stop("Use twelve independent samples and at least six numeric exposure values.")
linear <- cbind(intercept=1,exposure=as.numeric(scale(x)))
knots <- stats::quantile(unique(x),c(1/3,2/3),names=FALSE)
basis <- splines::ns(x,knots=knots)
residual <- qr.resid(qr(linear),basis)
q <- qr(residual)
if (q$rank!=2) stop("Unable to identify spline curvature.")
curve <- qr.Q(q)[,1:2]
colnames(curve) <- c("curve1","curve2")
design <- linear
if (nzchar(batch)) {
  if (length(unique(info$batch))<2 || min(table(info$batch))<2) stop("Use replicated batches.")
  design <- cbind(design,stats::model.matrix(~factor(batch),info)[,-1,drop=FALSE])
}
design <- cbind(design,curve)
if (qr(design)$rank<ncol(design) || nrow(info)-ncol(design)<5) stop("Confounded or saturated design.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
indicator <- Matrix::sparseMatrix(i = seq_along(sample_id), j = match(sample_id, info$sample_id), x = 1)
bulk <- as.matrix(counts[, rownames(meta), drop = FALSE] %*% indicator)
colnames(bulk) <- info$sample_id
if (any(colSums(bulk)==0)) stop("Empty sample.")
y <- edgeR::DGEList(bulk)
keep <- edgeR::filterByExpr(y,design=design)
if (sum(keep)<20) stop("Too few expressed genes.")
y <- edgeR::calcNormFactors(y[keep,,keep.lib.sizes=FALSE])
y <- edgeR::estimateDisp(y,design,robust=TRUE)
fit <- edgeR::glmQLFit(y,design,robust=TRUE)
test <- edgeR::glmQLFTest(fit,coef=c("curve1","curve2"))$table
if (!any(is.finite(test$PValue))) stop("No valid curvature tests.")
# Hold batch fixed. Include the linear component in fitted shifts from the minimum.
idx <- order(x)
idx <- idx[!duplicated(x[idx])]
if (length(idx)>200) idx <- idx[round(seq(1,length(idx),length.out=200))]
cols <- c("exposure","curve1","curve2")
if (length(idx)*nrow(test)>1e7) stop("Reduce the number of genes or samples.")
pred <- fit$coefficients[,cols] %*% t(design[idx,cols])/log(2)
pred <- pred-pred[,1]
res <- data.frame(gene=rownames(test),F=test$F,p_value=test$PValue,
                  FDR=stats::p.adjust(test$PValue,"BH"),peak=x[idx[max.col(pred,ties.method="first")]],
                  trough=x[idx[max.col(-pred,ties.method="first")]])
top <- head(order(res$p_value),50)
write_output("results",res[order(res$p_value),])
write_output("profiles",data.frame(gene=rep(res$gene[top],each=length(idx)),
  exposure=rep(x[idx],length(top)),log2_change=as.vector(t(pred[top,,drop=FALSE]))))
write_output("samples",data.frame(info,normalization=y$samples$norm.factors))
write_output("summary",list(n_samples=nrow(info),n_genes=nrow(test),
  n_significant=sum(res$FDR<params[["fdr"]],na.rm=TRUE)))
