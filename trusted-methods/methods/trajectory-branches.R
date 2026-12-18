# tradeSeq patternTest. Compare whole expression curves between two branches.
analysis <- inputs$analysis
meta <- analysis[[]]
tc <- paste0("slingCurveTime_",1:2)
wc <- paste0("slingWeight_",1:2)
if (!all(c(tc,wc) %in% names(meta)) || sum(startsWith(names(meta),"slingWeight_"))!=2) {
  stop("Run updated Slingshot on a trajectory with exactly two branches.")
}
time <- as.matrix(meta[tc])
weight <- as.matrix(meta[wc])
if (!is.numeric(time) || !is.numeric(weight) || any(!is.finite(time)) ||
    any(!is.finite(weight)) || any(weight<0 | weight>1) || any(rowSums(weight)<=0)) {
  stop("Invalid curve times or lineage weights.")
}
knots <- params[["knots"]]
for (i in 1:2) {
  strong <- weight[,i]>=.5
  if (sum(strong)<30 || length(unique(time[strong,i]))<knots || sum(strong & weight[,3-i]<.5)<10) {
    stop("Need two supported branches with distinct cells and times.")
  }
}
keep <- rep(TRUE,nrow(meta))
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA counts required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
cells <- rownames(meta)[keep]
if (!all(cells %in% colnames(counts))) stop("Missing RNA counts for selected cells.")
counts <- counts[, cells, drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Expected integer counts.")
sizes <- Matrix::colSums(counts)
if (any(sizes == 0)) stop("Zero library size in lineage.")
detected <- Matrix::rowSums(counts > 0)
genes <- which(detected >= params[["min-cells"]])
if (length(genes)>params[["max-genes"]]) stop("Too many genes pass the detection filter. Review the minimum cells and gene cap.")
if (length(genes) < 2) stop("Too few genes pass the detection filter.")
# fitGAM materializes the whole matrix for TMM even with a gene subset.
if (prod(dim(counts)) > 2e8) stop("Subset the lineage before dense tradeSeq fitting (200 million entries maximum).")
set.seed(seed)
fit <- tradeSeq::fitGAM(counts = as.matrix(counts), genes = genes,
  pseudotime=time,cellWeights=weight,nknots=knots,verbose=FALSE,parallel=FALSE)
test <- tradeSeq::patternTest(fit,nPoints=2*knots)
converged <- SummarizedExperiment::rowData(fit)$tradeSeq$converged
if (!identical(rownames(test),rownames(fit))) stop("Unexpected gene order.")
valid <- !is.na(converged) & converged & is.finite(test$pvalue)
if (!any(valid)) stop("No usable branch tests.")
test$pvalue[!valid] <- NA_real_
results <- data.frame(gene=rownames(test),converged,test,FDR=p.adjust(test$pvalue,"BH",n=nrow(test)),row.names=NULL)
write_output("results",results[order(results$FDR),])
write_output("summary",list(n_cells=nrow(meta),n_tested=sum(valid),n_significant=sum(results$FDR<params[["fdr"]],na.rm=TRUE)))
