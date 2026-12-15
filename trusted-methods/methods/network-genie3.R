# GENIE3 vignette. Candidate regulators and targets are chosen before fitting.
analysis <- inputs$analysis
meta <- analysis[[]]
sample_col <- params[["sample-column"]]
if (nzchar(sample_col) && (!sample_col %in% names(meta) || anyNA(meta[[sample_col]]) ||
    length(unique(meta[[sample_col]])) != 1)) stop("Select one specimen before fitting.")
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
parse_panel <- function(panel) {
  genes <- trimws(strsplit(panel,",",fixed=TRUE)[[1]])
  if (anyDuplicated(genes) || !all(genes %in% rownames(counts))) stop("Supply unique measured gene symbols.")
  genes
}
regulators <- parse_panel(params[["regulators"]])
targets <- parse_panel(params[["targets"]])
if (length(regulators) < 3 || !length(targets)) stop("Need three or more candidate regulators and at least one target.")
if (ncol(counts) < 100) stop("Need 100 or more cells.")
set.seed(seed)
ids <- seq_len(ncol(counts))
if (length(ids) > params[["max-cells"]]) ids <- sort(sample(ids,params[["max-cells"]]))
panel <- union(regulators,targets)
x <- as.matrix(counts[panel,ids,drop=FALSE])
if (any(rowSums(x>0)<10)) stop("Each gene needs at least ten detections in the selected cells.")
x <- log1p(sweep(x,2,depth[ids]/10000,"/"))
if (any(apply(x,1,sd)==0)) stop("Constant normalized gene.")
weights <- GENIE3::GENIE3(x,regulators=regulators,targets=targets,nTrees=params[["trees"]],nCores=1)
if (any(!is.finite(weights)) || any(weights<0)) stop("Invalid importance scores.")
edges <- do.call(rbind,lapply(targets,function(target) {
  w <- weights[setdiff(regulators,target),target]
  if (sum(w)<=0) stop("No predictive variation for a target.")
  data.frame(target=target,regulator=names(w),weight=as.numeric(w),rank=rank(-w,ties.method="min"))
}))
edges <- edges[order(edges$target,edges$rank),]
write_output("edges",edges)
write_output("summary",list(n_cells=length(ids),n_regulators=length(regulators),n_targets=length(targets)))
