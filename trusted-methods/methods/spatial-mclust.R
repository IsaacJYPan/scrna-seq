# Equal-volume, equal-shape, equal-orientation Gaussian mixture classification.
suppressPackageStartupMessages(library(mclust))
analysis <- inputs$analysis
key <- params[["reduction"]]
dims <- params[["dims"]]
k <- params[["domains"]]
if (length(SeuratObject::Images(analysis))!=1 ||
    !setequal(SeuratObject::Cells(analysis[[SeuratObject::Images(analysis)[1]]]),colnames(analysis)))
  stop("Select a single section with a complete image or field of view.")
if (any(c("mixture_domain","mixture_uncertainty") %in% names(analysis[[]]))) stop("Use input before mixture classification.")
if (!key %in% SeuratObject::Reductions(analysis)) stop("Select an existing embedding.")
z <- SeuratObject::Embeddings(analysis[[key]])
if (!setequal(rownames(z),colnames(analysis)) || ncol(z)<dims ||
    nrow(z)<max(10*k,3*dims) || nrow(z)>100000) stop("Check embedding size, coverage and dimensions.")
z <- z[colnames(analysis),seq_len(dims),drop=FALSE]
if (any(!is.finite(z)) || qr(scale(z,scale=FALSE))$rank<dims) stop("Need a finite full-rank embedding.")
set.seed(seed)
fit <- mclust::Mclust(z,G=k,modelNames="EEE",verbose=FALSE)
if (is.null(fit) || length(unique(fit$classification))!=k || any(!is.finite(fit$z)) ||
    any(abs(rowSums(fit$z)-1)>1e-6)) stop("Unstable mixture fit. Review dimension and domain counts.")
labels <- paste0("D",fit$classification)
analysis$mixture_domain <- labels
analysis$mixture_uncertainty <- unname(fit$uncertainty)
write_output("analysis",analysis)
write_output("assignments",data.frame(location=rownames(z),domain=labels,uncertainty=fit$uncertainty,
                                      row.names=NULL))
write_output("centers",data.frame(domain=paste0("D",seq_len(k)),n=as.integer(table(fit$classification)),
                                  t(fit$parameters$mean),row.names=NULL))
write_output("summary",list(n_locations=nrow(z),n_domains=k,mean_uncertainty=mean(fit$uncertainty)))
