# speckle continuous-variable workflow. One row per independent specimen.
meta <- inputs$analysis[[]]
keys <- c("cluster-column","sample-column","predictor-column","adjust-column","donor-column")
columns <- vapply(keys,function(key) params[[key]],character(1))
active <- columns[nzchar(columns)]
if (anyDuplicated(active) || !all(active %in% names(meta))) stop("Select distinct existing metadata columns.")
field <- function(i) {
  if (!nzchar(columns[i])) return(rep("all",nrow(meta)))
  x <- as.character(meta[[columns[i]]])
  if (anyNA(x) || any(!nzchar(trimws(x)))) stop("Incomplete labels.")
  x
}
type <- field(1)
sample <- field(2)
info <- unique(data.frame(sample=sample,predictor=suppressWarnings(as.numeric(field(3))),adjust=field(4),donor=field(5)))
if (anyDuplicated(info$sample) || any(!is.finite(info$predictor))) stop("Supply one numeric predictor and consistent metadata per specimen.")
if (nzchar(columns[5]) && anyDuplicated(info$donor)) stop("Repeated donors need a blocked model.")
if (nrow(info)<6 || length(unique(info$predictor))<3) stop("Use at least six independent samples and three predictor values.")
if (length(unique(type))<3 || length(unique(type))*nrow(info)>1e6) stop("Use at least three cell types and at most one million type-sample pairs.")
counts <- table(sample,type)
info <- info[match(rownames(counts),info$sample),]
if (nzchar(columns[4]) && (length(unique(info$adjust))<2 || min(table(info$adjust))<2 || length(unique(info$adjust))>100))
  stop("Use 2–100 replicated adjustment groups.")
info$centered <- info$predictor-mean(info$predictor)
design <- if (nzchar(columns[4])) stats::model.matrix(~centered+adjust,info) else stats::model.matrix(~centered,info)
if (qr(design)$rank<ncol(design) || nrow(design)-ncol(design)<3) stop("Confounded predictor or insufficient residual degrees of freedom.")
props <- t(counts/rowSums(counts))
transformed <- asin(sqrt(props))
fit <- limma::lmFit(transformed,design)
ok <- is.finite(fit$sigma) & fit$sigma>sqrt(.Machine$double.eps)
if (sum(ok)<3) stop("Need at least three types with residual variation.")
fit <- limma::eBayes(fit[ok,],robust=TRUE)
p <- fit$p.value[,2]
if (any(!is.finite(p))) stop("Invalid moderated tests.")
raw <- limma::lmFit(props[ok,,drop=FALSE],design)
results <- data.frame(type=rownames(props)[ok],slope_asin=fit$coefficients[,2],
                      percentage_points_per_unit=100*raw$coefficients[,2],
                      p_value=p,FDR=stats::p.adjust(p,method="BH"))
write_output("results",results[order(results$FDR),])
write_output("proportions",data.frame(sample=rep(info$sample,each=nrow(props)),type=rep(rownames(props),ncol(props)),
             predictor=rep(info$predictor,each=nrow(props)),proportion=as.numeric(props)))
write_output("summary",list(n_samples=nrow(info),n_tested=sum(ok),n_excluded=sum(!ok),n_significant=sum(results$FDR<0.05)))
