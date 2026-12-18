# DropletQC splicing-count alternative and cell-type-specific EEI damage rule.
suppressPackageStartupMessages(library(mclust))
analysis <- inputs$analysis
ids <- colnames(analysis)
meta <- analysis[[]]
whole <- params[["mode"]]=="whole-cell"
if (any(c("nuclear_fraction","dropletqc_flag") %in% names(meta))) stop("Existing nuclear QC fields.")
column <- params[["cell-type-column"]]
if (whole && !nzchar(column)) stop("Supply cell types before damage modeling.")
if (nzchar(column) && !column %in% names(meta)) stop("Missing population labels.")
group <- if (nzchar(column)) as.character(meta[[column]]) else rep("all",nrow(meta))
if (anyNA(group) || any(!nzchar(trimws(group))) || (whole && min(table(group))<100))
  stop("Use complete labels with at least 100 whole cells per type for modeling.")
read_counts <- function(name) {
  if (!name %in% SeuratObject::Assays(analysis)) stop("Require RNA, spliced and unspliced counts.")
  a <- analysis[[name]]
  if (!identical(grep("^counts", SeuratObject::Layers(a), value=TRUE), "counts")) stop("Use one raw counts layer per assay.")
  x <- SeuratObject::LayerData(a,layer="counts")
  if (!setequal(colnames(x),ids) || anyDuplicated(rownames(x))) stop("Incomplete or ambiguous count matrix.")
  v <- if (inherits(x,"sparseMatrix")) x@x else x
  if (any(!is.finite(v)) || any(v<0) || any(v!=floor(v))) stop("Use raw nonnegative integer counts.")
  x[,ids,drop=FALSE]
}
s <- read_counts("spliced")
u <- read_counts("unspliced")
if (!setequal(rownames(s),rownames(u))) stop("Splicing assays must have matching genes.")
total <- Matrix::colSums(s)+Matrix::colSums(u)
depth <- Matrix::colSums(read_counts("RNA"))
if (any(total<=0 | depth<=0)) stop("Remove empty libraries before nuclear QC.")
nf <- Matrix::colSums(u)/total
model_data <- data.frame(nf=as.numeric(nf),umi=log10(as.numeric(depth)))
set.seed(seed)
flag <- rep(NA,length(ids))
reports <- lapply(split(seq_along(group),group),function(i) {
  components <- NA_integer_
  if (whole) {
    d <- model_data[i,,drop=FALSE]
    if (any(vapply(d,stats::sd,numeric(1))<=0)) stop("Require variation in depth and nuclear fraction.")
    fit <- mclust::Mclust(d,G=1:2,modelNames="EEI",verbose=FALSE)
    if (is.null(fit) || length(fit$classification)!=length(i)) stop("Unstable mixture fit.")
    components <- fit$G
    damaged <- rep(FALSE,length(i))
    if (components==2) {
      means <- fit$parameters$mean
      high <- which.max(means["nf",])
      low <- 3-high
      if (means["nf",high]-means["nf",low]>params[["nf-gap"]] &&
          10^(means["umi",high]-means["umi",low]) < 1-params[["depth-drop"]]/100)
        damaged <- fit$classification==high
    }
    flag[i] <<- damaged
  }
  data.frame(population=group[i[1]],n=length(i),median_fraction=stats::median(nf[i]),
             components=components,flagged=if (whole) sum(flag[i]) else NA_integer_)
})
analysis$nuclear_fraction <- as.numeric(nf)
if (whole) analysis$dropletqc_flag <- flag
write_output("analysis",analysis)
write_output("cells",data.frame(cell=ids,population=group,umi=depth,nuclear_fraction=nf,flag=flag,row.names=NULL))
write_output("groups",do.call(rbind,reports))
write_output("summary",list(n_cells=length(ids),n_modeled=sum(!is.na(flag)),median_fraction=stats::median(nf)))
