analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], exposure = params[["exposure-column"]])
if (nzchar(params[["batch-column"]])) columns["batch"] <- params[["batch-column"]]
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
# DESeq2 Cook's distances without automatic count replacement.
bulk <- bulk[rowSums(bulk)>=10,,drop=FALSE]
if (nrow(bulk)<50 || any(colSums(bulk)==0) || length(bulk)>1e7) stop("Review pseudobulk coverage and dimensions.")
dds <- DESeq2::DESeqDataSetFromMatrix(bulk,info,design=design)
dds <- DESeq2::DESeq(dds,sfType="poscounts",minReplicatesForReplace=Inf,quiet=TRUE)
cooks <- SummarizedExperiment::assay(dds,"cooks")
if (any(!is.finite(cooks)) || !identical(colnames(cooks),info$sample_id))
  stop("Nonfinite distances or sample order mismatch.")
p <- ncol(design)
threshold <- stats::qf(.99,p,nrow(info)-p)
max_id <- max.col(cooks,ties.method="first")
idx <- cbind(seq_len(nrow(cooks)),max_id)
genes <- data.frame(gene=rownames(cooks),donor=info$sample_id[max_id],distance=cooks[idx],
                    raw_count=bulk[idx],n_above=rowSums(cooks>threshold))
info$max_distance <- apply(cooks,2,max)
info$median_distance <- apply(cooks,2,stats::median)
info$n_above <- colSums(cooks>threshold)
info$size_factor <- DESeq2::sizeFactors(dds)
info$leverage <- rowSums(qr.Q(qr(design))^2)
write_output("samples",info[order(-info$n_above,-info$max_distance),])
write_output("genes",genes[order(-genes$distance),])
write_output("summary",list(n_samples=nrow(info),n_genes=nrow(genes),reference_distance=threshold))
