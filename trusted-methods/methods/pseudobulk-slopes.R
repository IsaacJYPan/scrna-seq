analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], exposure = params[["exposure-column"]])
columns["trait"] <- params[["trait-column"]]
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
arms <- c(params[["reference"]],params[["test"]])
if (anyDuplicated(arms) || !setequal(info$exposure,arms) || min(table(info$exposure))<4)
  stop("Use two groups with four or more independent donors each.")
trait <- suppressWarnings(as.numeric(info$trait))
if (any(!is.finite(trait))) stop("Use a numeric trait.")
groups <- split(trait,info$exposure)
if (min(vapply(groups,function(x) length(unique(x)),integer(1)))<3 ||
    max(vapply(groups,min,numeric(1)))>=min(vapply(groups,max,numeric(1))))
  stop("Need three distinct values per arm and overlapping trait ranges.")
test <- as.numeric(info$exposure==arms[2])
x <- trait-mean(trait)
design <- cbind(design,test=test,trait=x,interaction=test*x)
if (qr(design)$rank < ncol(design) || nrow(info) - ncol(design) < 3) stop("Confounded or saturated design.")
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
if (sum(keep) < 10 || any(colSums(bulk[keep, , drop = FALSE]) == 0)) stop("Too few expressed genes.")
y <- edgeR::calcNormFactors(y[keep, , keep.lib.sizes = FALSE])
y <- edgeR::estimateDisp(y,design,robust=TRUE)
fit <- edgeR::glmQLFit(y,design,robust=TRUE)
tab <- edgeR::glmQLFTest(fit,coef="interaction")$table
if (any(!is.finite(tab$PValue))) stop("Nonestimable group-specific slopes.")
ref <- fit$coefficients[rownames(tab),"trait"]/log(2)
results <- data.frame(gene=rownames(tab),reference_slope=ref,test_slope=ref+tab$logFC,
                      difference=tab$logFC,F=tab$F,p=tab$PValue,FDR=stats::p.adjust(tab$PValue,"BH"))
write_output("results",results[order(results$p),])
write_output("samples",info)
write_output("summary",list(n_samples=nrow(info),n_significant=sum(results$FDR<params[["fdr"]])))
