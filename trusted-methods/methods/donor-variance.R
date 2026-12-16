# Crossed donor and batch variance in expression pseudobulks.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id=params[["sample-column"]],donor=params[["donor-column"]],batch=params[["batch-column"]])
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
info$donor <- factor(info$donor)
info$batch <- factor(info$batch)
if (nrow(info)>300 || nlevels(info$donor)<5 || nlevels(info$batch)<3)
  stop("Require five donors, three batches and at most 300 samples.")
layout <- table(info$donor,info$batch)
if (min(rowSums(layout>0))<2 || min(colSums(layout>0))<2)
  stop("Cross donors with batches. Every donor and batch must overlap at least two levels of the other.")
design <- stats::model.matrix(~donor+batch,info)
if (qr(design)$rank<ncol(design) || nrow(info)-ncol(design)<3)
  stop("Confounded donor and batch effects or insufficient replication.")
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
if (nrow(y)>10000) stop("Limit the fit to 10000 expressed genes.")
expression <- edgeR::cpm(y,log=TRUE,prior.count=2)
model <- ~ (1|donor)+(1|batch)
fractions <- variancePartition::fitExtractVarPartModel(expression,model,info,
  BPPARAM=BiocParallel::SerialParam(),showWarnings=FALSE)
result <- as.data.frame(fractions)[,c("donor","batch","Residuals"),drop=FALSE]
ok <- is.finite(rowSums(result)) & abs(rowSums(result)-1)<1e-6
result <- result[ok,,drop=FALSE]
if (!nrow(result) || any(as.matrix(result)<0)) stop("No valid variance fractions.")
write_output("results",data.frame(gene=rownames(result),result,row.names=NULL))
write_output("samples",info)
write_output("summary",list(n_genes=nrow(result),median_donor=stats::median(result$donor),
                            median_batch=stats::median(result$batch),n_failed=nrow(y)-nrow(result)))
