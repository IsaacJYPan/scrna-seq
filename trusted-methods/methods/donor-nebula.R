if (!"max" %in% names(formals(parallelly::availableCores)) ||
    is.null(utils::getS3method("with","FutureStrategyList",optional=TRUE,envir=asNamespace("future"))))
  stop("Update future and parallelly for NEBULA plan support.")
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], exposure = params[["exposure-column"]])
if (nzchar(params[["batch-column"]])) columns["batch"] <- params[["batch-column"]]
if (nzchar(params[["covariate-column"]])) columns["adjustment"] <- params[["covariate-column"]]
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Check design columns.")
info <- meta[unname(columns)]
names(info) <- names(columns)
info[] <- lapply(info, as.character)
if (any(vapply(info, function(v) anyNA(v) || any(!nzchar(trimws(v))), logical(1)))) stop("Missing design labels.")
sample_id <- info$sample_id
info <- unique(info)
if (anyDuplicated(info$sample_id)) stop("Conflicting labels within donor.")
rownames(info) <- info$sample_id
info$n_cells <- as.integer(table(sample_id)[info$sample_id])
if (any(info$n_cells < params[["min-cells"]])) stop("Too few cells per donor.")
design <- matrix(1,nrow(info),1,dimnames=list(info$sample_id,"Intercept"))
if ("batch" %in% names(info)) {
  if (length(unique(info$batch)) < 2 || min(table(info$batch)) < 2) stop("Need replicated batch levels.")
  design <- model.matrix(~ factor(batch), info)
  colnames(design) <- paste0("term",seq_len(ncol(design)))
}
if ("adjustment" %in% names(info)) {
  z <- suppressWarnings(as.numeric(info$adjustment))
  if (any(!is.finite(z)) || length(unique(z)) < 2) stop("Need a varying numeric covariate.")
  design <- cbind(design, adjustment = z - mean(z))
}
x <- suppressWarnings(as.numeric(info$exposure))
if (nrow(info)<=30 || any(!is.finite(x)) || length(unique(x))<4)
  stop("Use over 30 independent donors and at least four distinct numeric predictor values.")
design <- cbind(design,exposure=x-mean(x))
if (qr(design)$rank<ncol(design) || nrow(info)<10*ncol(design)) stop("Confounded design or fewer than ten donors per coefficient.")
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Raw RNA assay required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("Counts must cover all cells.")
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values<0) || any(values!=floor(values))) stop("Supply raw UMI counts.")
genes <- strsplit(params[["genes"]],",",fixed=TRUE)[[1]]
if (length(genes)<2 || length(genes)>100 || anyDuplicated(genes) || !all(genes %in% rownames(counts)))
  stop("Select 2 to 100 distinct measured genes.")
id <- match(sample_id,info$sample_id)
order <- order(id)
id <- id[order]
counts <- counts[,rownames(meta)[order],drop=FALSE]
depth <- Matrix::colSums(counts)
if (any(depth<=0) || length(id)>100000) stop("Use up to 100000 nonempty cells.")
panel <- counts[genes,,drop=FALSE]
detected <- rowsum(t(as.matrix(panel>0)*1),id)
if (any(colSums(detected>0)<.8*nrow(info))) stop("Each target needs detection in at least 80 percent of donors.")
fit <- nebula::nebula(panel,id,pred=design[id,,drop=FALSE],offset=depth,
                      model="NBGMM",method="HL",ncore=1,verbose=FALSE)
tab <- fit$summary
if (!setequal(tab$gene,genes) || any(!fit$convergence %in% c(1,-10)) ||
    any(!is.finite(tab$p_exposure)) || any(!is.finite(tab$se_exposure)) || any(tab$se_exposure<=0))
  stop("Incomplete fit. Check gene coverage and convergence.")
results <- data.frame(gene=tab$gene,log2_slope=tab$logFC_exposure/log(2),
                      se=tab$se_exposure/log(2),p=tab$p_exposure,
                      FDR=stats::p.adjust(tab$p_exposure,"BH"),convergence=fit$convergence)
write_output("results",results)
write_output("samples",info)
write_output("summary",list(n_samples=nrow(info),n_cells=length(id),
                            n_significant=sum(results$FDR<params[["fdr"]])))
