analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], donor = params[["donor-column"]],
             condition = params[["condition-column"]])
if (nzchar(params[["region-column"]])) columns["region"] <- params[["region-column"]]
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Use distinct existing design columns.")
info <- meta[unname(columns)]
names(info) <- names(columns)
info[] <- lapply(info, as.character)
if (any(vapply(info, function(v) anyNA(v) || any(!nzchar(trimws(v))), logical(1)))) stop("Missing design labels.")
sample_id <- info$sample_id
info <- unique(info)
if (anyDuplicated(info$sample_id)) stop("A sample has conflicting design labels.")
rownames(info) <- info$sample_id
info$n_cells <- as.integer(table(sample_id)[info$sample_id])
if (any(info$n_cells < params[["min-cells"]])) stop("A sample has too few cells.")
# Compare independent donor groups, retaining multiple regions per donor.
arms <- c(params[["reference"]],params[["test"]])
if (anyDuplicated(arms) || !setequal(info$condition,arms)) stop("Choose two explicit conditions.")
unit <- unique(info[c("donor","condition")])
if (anyDuplicated(unit$donor) || min(table(unit$condition))<4)
  stop("Use four or more independent donors per group with one condition per donor.")
if (min(table(info$donor))<2) stop("Supply at least two samples per donor.")
info$donor <- factor(info$donor)
info$treated <- as.integer(info$condition==arms[2])
if ("region" %in% names(info)) {
  info$region <- factor(info$region)
  if (nlevels(info$region)<2 || anyDuplicated(info[c("donor","region")]) ||
      min(table(info$region,info$condition))<2) stop("Require distinct regions per donor shared by both groups.")
  form <- ~ region + treated + (1|donor)
  design <- stats::model.matrix(~region+treated,info)
} else {
  form <- ~ treated + (1|donor)
  design <- stats::model.matrix(~treated,info)
}
if (nrow(info)>300 || qr(design)$rank<ncol(design)) stop("Check sample count and confounding.")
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
if (nrow(y)>20000) stop("Limit to 20000 expressed genes.")
serial <- BiocParallel::SerialParam(progressbar=FALSE)
weighted <- variancePartition::voomWithDreamWeights(y,form,info,BPPARAM=serial)
fit <- variancePartition::dream(weighted,form,info,ddf="Satterthwaite",BPPARAM=serial)
fit <- variancePartition::eBayes(fit)
res <- variancePartition::topTable(fit,coef="treated",number=Inf,sort.by="P",adjust.method="BH")
if (!nrow(res) || !any(is.finite(res$P.Value))) stop("No estimable donor-group contrasts.")
write_output("results",data.frame(gene=rownames(res),res,row.names=NULL))
write_output("samples",info)
write_output("summary",list(n_donors=nrow(unit),n_samples=nrow(info),
  n_unestimated=nrow(y)-sum(is.finite(res$P.Value)),
  n_significant=sum(res$adj.P.Val<params[["fdr"]],na.rm=TRUE)))
