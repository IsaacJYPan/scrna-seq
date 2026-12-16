# La Manno et al. Relative steady-state RNA velocity in one capture.
analysis <- inputs$analysis
if ("Velocity" %in% SeuratObject::Assays(analysis)) stop("Velocity assay already exists.")
ids <- colnames(analysis)
if (length(ids)<50 || length(ids)>3000) stop("Use 50 to 3000 cells from one capture.")
read_counts <- function(name) {
  if (!name %in% SeuratObject::Assays(analysis)) stop("Both spliced and unspliced assays are required.")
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
u <- u[rownames(s),,drop=FALSE]
keep <- Matrix::rowSums(s>0)>=10 & Matrix::rowSums(u>0)>=10
if (sum(keep)<20 || sum(keep)*length(ids)>8e6) stop("Need 20 supported genes and at most eight million gene-cell pairs.")
if (any(Matrix::colSums(s[keep,])==0 | Matrix::colSums(u[keep,])==0)) stop("Empty retained library.")
fit <- velocyto.R::gene.relative.velocity.estimates(s[keep,],u[keep,],kCells=params[["neighbors"]],n.cores=1)
d <- fit$deltaE
if (nrow(d)<2 || any(!is.finite(d)) || !identical(colnames(d),ids)) stop("Insufficient valid velocity estimates.")
genes <- rownames(d)
ko <- fit$ko[genes,]
analysis[["Velocity"]] <- SeuratObject::CreateAssayObject(data=d)
write_output("analysis",analysis)
write_output("kinetics",data.frame(gene=genes,gamma=ko$g,offset=ko$o,spearman=ko$r,
                                   mean_absolute_shift=Matrix::rowMeans(abs(d))))
write_output("summary",list(n_cells=length(ids),n_supported=sum(keep),n_fitted=length(genes)))
