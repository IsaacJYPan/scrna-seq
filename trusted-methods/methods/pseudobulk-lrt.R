# DESeq2 vignette likelihood ratio tests on donor-sample counts.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id=params[["sample-column"]],group=params[["group-column"]])
paired <- params[["design"]]=="matched"
if (paired || nzchar(params[["block-column"]])) columns["block"] <- params[["block-column"]]
if (anyDuplicated(columns) || !all(columns %in% names(meta))) stop("Check design columns.")
info <- meta[unname(columns)]
names(info) <- names(columns)
info[] <- lapply(info, as.character)
if (any(vapply(info, function(v) anyNA(v) || any(!nzchar(trimws(v))), logical(1)))) stop("Missing design labels.")
sample_id <- info$sample_id
info <- unique(info)
if (anyDuplicated(info$sample_id)) stop("Conflicting labels within sample.")
rownames(info) <- info$sample_id
info$n_cells <- as.integer(table(sample_id)[info$sample_id])
if (any(info$n_cells < params[["min-cells"]])) stop("Too few cells per sample.")
groups <- sort(unique(info$group))
if (length(groups)<3 || min(table(info$group))<3) stop("Use three or more groups with at least three biological samples each.")
info$arm <- factor(match(info$group,groups))
full <- ~arm
reduced <- ~1
if ("block" %in% names(info)) {
  info$stratum <- factor(match(info$block,unique(info$block)))
  if (paired && any(table(info$stratum,info$arm)!=1)) stop("Need one sample per group from every donor.")
  if (nlevels(info$stratum)<2 || min(table(info$stratum))<2) stop("Check block replication.")
  full <- ~stratum+arm
  reduced <- ~stratum
}
design <- model.matrix(full,info)
if (qr(design)$rank<ncol(design) || nrow(info)-ncol(design)<3) stop("Confounded or saturated design.")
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
bulk <- bulk[rowSums(bulk) >= 10, , drop = FALSE]
if (nrow(bulk) < 10 || any(colSums(bulk) == 0)) stop("Insufficient pseudobulk coverage.")
dds <- DESeq2::DESeqDataSetFromMatrix(bulk,info,full)
dds <- DESeq2::DESeq(dds,test="LRT",reduced=reduced,sfType="poscounts",quiet=TRUE)
result <- as.data.frame(DESeq2::results(dds,alpha=params[["fdr"]]))
if (!any(is.finite(result$pvalue))) stop("No estimable joint tests.")
# The last coefficient alone cannot represent a joint group effect.
tests <- data.frame(gene=rownames(result),result[c("baseMean","stat","pvalue","padj")],row.names=NULL)
tests$dispersion <- DESeq2::dispersions(dds)
tests$dispersion_at_bound <- tests$dispersion >= max(10,nrow(info))*(1-1e-6)
info$size_factor <- DESeq2::sizeFactors(dds)
write_output("results",tests[order(tests$pvalue),])
write_output("samples",info)
write_output("summary",list(n_samples=nrow(info),n_groups=length(groups),df=length(groups)-1,
                            n_significant=sum(tests$padj<params[["fdr"]],na.rm=TRUE)))
