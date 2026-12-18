# Precision-weighted centered log ratio contrasts for cell counts.
meta <- inputs$analysis[[]]
columns <- c(params[["cluster-column"]], params[["sample-column"]],
             params[["condition-column"]], params[["donor-column"]])
if (anyDuplicated(columns) || !all(columns %in% names(meta))) {
  stop("Select four distinct metadata columns for cluster, sample, condition and donor.")
}
values <- lapply(meta[columns], as.character)
if (any(vapply(values, function(x) anyNA(x) || any(!nzchar(trimws(x))), logical(1)))) {
  stop("Cluster, sample, condition and donor labels must be complete.")
}
names(values) <- c("cluster", "sample", "condition", "donor")
cells <- as.data.frame(values, stringsAsFactors = FALSE)
conditions <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(conditions) || !setequal(unique(cells$condition), conditions)) {
  stop("Supply exactly two distinct conditions matching the reference and test labels.")
}
info <- unique(cells[c("sample", "condition", "donor")])
if (anyDuplicated(info$sample)) stop("Each sample ID must identify one donor and condition.")
if (min(table(info$condition))<4) stop("Need four donors per arm.")
info$treated <- as.integer(info$condition==conditions[2])
if (params[["design"]]=="paired") {
  if (any(table(info$donor,info$condition)!=1)) stop("Require one specimen per donor and condition.")
  design <- model.matrix(~factor(donor)+treated,info)
} else {
  if (anyDuplicated(info$donor)) stop("Independent samples require unique donors.")
  design <- model.matrix(~treated,info)
}
if (length(unique(cells$cluster))<3 || length(unique(cells$cluster))>200)
  stop("Use three to 200 cell types.")
counts <- as.matrix(table(factor(cells$sample,levels=info$sample),cells$cluster))
dimnames(counts) <- list(info$sample,colnames(counts))
if (min(rowSums(counts))<50 || min(colSums(counts>0))<3)
  stop("Require 50 cells per specimen and detection in three specimens per type.")
obj <- crumblr::crumblr(as.data.frame.matrix(counts))
if (any(!is.finite(obj$weights)) || min(obj$weights)<=0 || any(apply(obj$E,1,stats::sd)<1e-10))
  stop("Check variable compositions and finite precision weights.")
fit <- limma::lmFit(obj,design)
if (any(fit$sigma<1e-10)) stop("No residual variation in one or more populations.")
fit <- limma::eBayes(fit)
tab <- limma::topTable(fit,coef=ncol(design),number=Inf,sort.by="none")
if (any(!is.finite(tab$P.Value))) stop("Nonfinite test results.")
results <- data.frame(population=colnames(counts),clr_difference=tab$logFC,
                      moderated_t=tab$t,p_value=tab$P.Value,fdr=tab$adj.P.Val)
audit <- data.frame(sample=rep(info$sample,each=ncol(counts)),population=rep(colnames(counts),nrow(counts)),
                    cells=as.vector(t(counts)),clr=as.vector(obj$E),weight=as.vector(obj$weights))
write_output("results",results)
write_output("observations",audit)
write_output("summary",list(n_samples=nrow(info),n_types=ncol(counts),
                            n_significant=sum(results$fdr<params[["fdr"]])))
