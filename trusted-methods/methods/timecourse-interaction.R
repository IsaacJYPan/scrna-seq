# Omnibus difference in changes using donor fixed effects and categorical visits.
analysis <- inputs$analysis
meta <- analysis[[]]
columns <- c(sample_id = params[["sample-column"]], donor = params[["donor-column"]],
             visit = params[["time-column"]])
columns["arm"] <- params[["condition-column"]]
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
time <- suppressWarnings(as.numeric(info$visit))
if (any(!is.finite(time))) stop("Visits must be numeric times in a consistent unit.")
if (anyDuplicated(data.frame(donor = info$donor, time))) stop("Use one biological sample per donor and time.")

arms <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(arms) || !setequal(info$arm,arms)) stop("Require exactly two specified study arms.")
donors <- unique(info[c("donor","arm")])
if (anyDuplicated(donors$donor) || min(table(donors$arm))<3) stop("Use at least three independent donors per arm with fixed assignment.")
times <- sort(unique(time))
if (length(times)<3 || length(times)>12 || nrow(info)>1000 ||
    nrow(info)!=nrow(donors)*length(times)) stop("Use 3–12 complete shared visits and at most 1000 samples.")
# Arm main effect is absorbed by donor intercepts. The earliest time is baseline.
subject <- stats::model.matrix(~0+factor(donor),info)
visits <- outer(time,times[-1],FUN="==")*1
interaction_terms <- visits*(info$arm==arms[2])
colnames(visits) <- paste0("visit",seq_len(ncol(visits)))
colnames(interaction_terms) <- paste0("change",seq_len(ncol(visits)))
design <- cbind(subject,visits,interaction_terms)
if (qr(design)$rank<ncol(design)) stop("Confounded donor and visit design.")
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

weighted <- limma::voom(y,design,plot=FALSE)
fit <- limma::eBayes(limma::lmFit(weighted,design))
index <- match(colnames(interaction_terms),colnames(design))
results <- limma::topTable(fit,coef=index,n=Inf,adjust.method="BH",sort.by="F")
if (any(!is.finite(results$F)) || any(!is.finite(results$adj.P.Val))) stop("Invalid moderated F tests.")
write_output("results",data.frame(gene=rownames(results),results,row.names=NULL))
write_output("contrasts",data.frame(coefficient=colnames(interaction_terms),baseline=times[1],
                                    time=times[-1],test=arms[2],reference=arms[1]))
write_output("samples",info)
write_output("summary",list(n_donors=nrow(donors),n_visits=length(times),n_significant=sum(results$adj.P.Val<params[["fdr"]])))
