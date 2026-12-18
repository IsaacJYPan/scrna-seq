# TMM and voom quality weights for one population across independent donors.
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
if (params[["design"]] == "continuous") {
  x <- suppressWarnings(as.numeric(info$exposure))
  if (any(!is.finite(x)) || length(unique(x)) < 3 || length(x) < 6) stop("Need six donors and three numeric values.")
  x <- x - mean(x)
} else {
  arms <- c(params[["reference"]], params[["test"]])
  if (anyDuplicated(arms) || !setequal(info$exposure, arms) || min(table(info$exposure)) < 3) {
    stop("Use two explicit groups with three donors each or more.")
  }
  x <- as.numeric(info$exposure == arms[2])
}
design <- cbind(design, exposure = x)
if (qr(design)$rank < ncol(design) || nrow(info) - ncol(design) < 5) stop("Confounded or saturated design.")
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
if (any(colSums(bulk) == 0)) stop("Empty sample library.")
y <- edgeR::DGEList(counts = bulk)
keep <- edgeR::filterByExpr(y, design = design)
if (sum(keep) < 50 || any(colSums(bulk[keep, , drop = FALSE]) == 0)) stop("Too few expressed genes.")
y <- edgeR::calcNormFactors(y[keep, , keep.lib.sizes = FALSE])
weighted <- limma::voomWithQualityWeights(y,design,plot=FALSE,adaptive.span=FALSE,span=.5)
w <- weighted$targets$sample.weights
if (length(w)!=nrow(info) || any(!is.finite(w)) || any(w<=0)) stop("Cannot estimate donor weights.")
fit <- limma::eBayes(limma::lmFit(weighted,design),robust=TRUE)
results <- limma::topTable(fit,coef="exposure",number=Inf,adjust.method="BH",confint=TRUE,sort.by="P")
if (!any(is.finite(results$P.Value))) stop("No estimable effects.")
info$quality_weight <- w
info$tmm_factor <- y$samples$norm.factors
write_output("samples",info)
write_output("results",data.frame(gene=rownames(results),results,row.names=NULL,check.names=FALSE))
write_output("summary",list(n_samples=nrow(info),n_genes=nrow(results),
  n_significant=sum(results$adj.P.Val<params[["fdr"]],na.rm=TRUE)))
