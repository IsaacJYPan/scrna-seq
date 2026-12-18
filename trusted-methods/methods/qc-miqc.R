analysis <- inputs$analysis
meta <- analysis[[]]
column <- params[["capture-column"]]
if (nzchar(column) && !column %in% names(meta)) stop("Missing capture column.")
capture <- if (nzchar(column)) as.character(meta[[column]]) else rep("capture",nrow(meta))
if (anyNA(capture) || any(!nzchar(trimws(capture))) || min(table(capture)) < 200) {
  stop("Use complete capture labels and at least 200 cells per capture.")
}
if (any(c("miqc_probability","miqc_flag") %in% names(meta))) stop("Existing miQC annotations.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth == 0)) stop("Empty RNA library.")
genes <- Matrix::colSums(counts > 0)
mt <- grepl("^[Mm][Tt]-",rownames(counts))
if (!any(mt) || all(mt)) stop("Require mitochondrial and nuclear gene symbols.")
percent <- 100*Matrix::colSums(counts[mt,,drop=FALSE])/depth
prob <- rep(NA_real_,length(depth))
flag <- rep(FALSE,length(depth))
set.seed(seed)
reports <- lapply(split(seq_along(capture),capture),function(i) {
  if (length(unique(genes[i]))<10 || length(unique(percent[i]))<10)
    stop("Insufficient variation in detected genes or mitochondrial percentage.")
  sce <- SingleCellExperiment::SingleCellExperiment(list(counts=counts[,i,drop=FALSE]))
  sce$detected <- as.numeric(genes[i])
  sce$subsets_mito_percent <- as.numeric(percent[i])
  fit <- miQC::mixtureModel(sce,model_type="linear")
  posterior <- flexmix::posterior(fit)
  if (ncol(posterior)!=2 || !isTRUE(fit@converged) || any(!is.finite(posterior)) ||
      min(colSums(posterior))<5) stop("Unstable two-component fit. Inspect metrics or use MAD-based QC.")
  intercept <- vapply(1:2,function(j) flexmix::parameters(fit,component=j)[1],numeric(1))
  compromised <- which.max(intercept)
  if (length(unique(intercept))<2 || !all(is.finite(intercept))) stop("Unidentifiable regression intercepts.")
  kept <- miQC::filterCells(sce,model=fit,posterior_cutoff=params[["cutoff"]],verbose=FALSE)
  prob[i] <<- posterior[,compromised]
  flag[i] <<- !colnames(sce) %in% colnames(kept)
  data.frame(capture=capture[i[1]],cells=length(i),flagged=sum(flag[i]),
             intact_intercept=min(intercept),compromised_intercept=max(intercept))
})
analysis$miqc_probability <- prob
analysis$miqc_flag <- flag
write_output("analysis",analysis)
write_output("captures",do.call(rbind,reports))
write_output("cells",data.frame(cell=rownames(meta),capture=capture,detected=genes,mito_percent=percent,
                                 probability=prob,flag=flag,row.names=NULL))
write_output("summary",list(n_cells=nrow(meta),n_flagged=sum(flag),n_captures=length(reports)))
