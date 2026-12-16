analysis <- inputs$analysis
read_counts <- function(name) {
  if (!name %in% SeuratObject::Assays(analysis)) stop("Need RNA and ADT assays.")
  assay <- analysis[[name]]
  if (inherits(assay,"Assay5") && length(SeuratObject::Layers(assay,search="^counts")) != 1) {
    stop("Use one raw counts layer per assay.")
  }
  x <- SeuratObject::LayerData(assay,layer="counts")
  if (!setequal(colnames(x),colnames(analysis))) stop("Both assays must cover every cell.")
  values <- if (inherits(x,"sparseMatrix")) x@x else x
  if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values)) ||
      any(Matrix::colSums(x) == 0)) stop("Use nonempty raw integer libraries.")
  x[,colnames(analysis),drop=FALSE]
}
if ("DSB" %in% SeuratObject::Assays(analysis)) stop("DSB assay already exists.")
if ("sample_id" %in% names(analysis[[]]) && (anyNA(analysis$sample_id) || length(unique(analysis$sample_id))>1)) stop("Use one capture.")
adt <- read_counts("ADT")
if (ncol(adt)<200 || ncol(adt)>10000 || nrow(adt)<20 || nrow(adt)>300) stop("Use 200 to 10000 cells and 20 to 300 proteins.")
adt <- as.matrix(adt)
if (any(apply(adt,1,sd)==0)) stop("Remove constant proteins.")
controls <- trimws(strsplit(params[["isotypes"]],",",fixed=TRUE)[[1]])
if (anyDuplicated(controls) || !all(controls %in% rownames(adt))) stop("Supply distinct measured isotype controls.")
set.seed(seed)
result <- withCallingHandlers(dsb::ModelNegativeADTnorm(adt,denoise.counts=TRUE,fast.km=TRUE,
  use.isotype.control=length(controls)>0,isotype.control.name.vec=if(length(controls)) controls else NULL),
  warning=function(w) {
    if (grepl("background cound not be fit|without background correction",conditionMessage(w)))
      stop("Background fit failed. Remove uninformative antibodies.")
  })
if (!identical(dimnames(result),dimnames(adt)) || any(!is.finite(result))) stop("Invalid denoised protein matrix.")
analysis[["DSB"]] <- SeuratObject::CreateAssay5Object(data=result)
write_output("analysis",analysis)
write_output("proteins",data.frame(protein=rownames(adt),isotype=rownames(adt) %in% controls,
  raw_mean=rowMeans(adt),normalized_mean=rowMeans(result),normalized_sd=apply(result,1,sd)))
write_output("summary",list(n_cells=ncol(adt),n_proteins=nrow(adt),n_controls=length(controls)))
