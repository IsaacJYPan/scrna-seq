# scuttle isOutlier, lower log library size and complexity, upper mitochondrial percentage.
analysis <- inputs$analysis
meta <- analysis[[]]
column <- params[["capture-column"]]
if (nzchar(column) && !column %in% names(meta)) stop("Missing capture column.")
capture <- if (nzchar(column)) as.character(meta[[column]]) else rep("capture",nrow(meta))
if (anyNA(capture) || any(!nzchar(trimws(capture))) || min(table(capture)) < 50) {
  stop("Use complete capture labels and at least 50 cells or nuclei per capture.")
}
if (any(c("mad_low_depth","mad_low_genes","mad_high_mito","mad_flag") %in% names(meta))) stop("Existing MAD annotations.")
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
batch <- factor(capture)
lower <- function(x) scuttle::isOutlier(x, batch = batch, type = "lower", log = TRUE,
                                       nmads = params[["nmads"]], min.diff = params[["min-log-gap"]])
low <- lower(depth)
few <- lower(genes)
cutoffs <- data.frame(capture = levels(batch), cells = as.integer(table(batch)),
  min_depth = as.numeric(attr(low,"thresholds")["lower",levels(batch)]),
  min_genes = as.numeric(attr(few,"thresholds")["lower",levels(batch)]))
flags <- data.frame(mad_low_depth = as.logical(low), mad_low_genes = as.logical(few), row.names = rownames(meta))
flags$mad_flag <- flags$mad_low_depth | flags$mad_low_genes
if (params[["mitochondrial"]] == "symbols") {
  mt <- startsWith(toupper(rownames(counts)), "MT-")
  if (!any(mt)) stop("Missing mitochondrial symbols. Disable the mitochondrial check explicitly.")
  percent <- 100 * Matrix::colSums(counts[mt,,drop=FALSE]) / depth
  high <- scuttle::isOutlier(percent, batch = batch, type = "higher",
                             nmads = params[["nmads"]], min.diff = params[["min-mito-gap"]])
  cutoffs$max_mito_percent <- as.numeric(attr(high,"thresholds")["higher",levels(batch)])
  flags$mad_high_mito <- as.logical(high)
  flags$mad_flag <- flags$mad_flag | flags$mad_high_mito
}
cutoffs$flagged <- as.integer(table(batch[flags$mad_flag]))
analysis <- SeuratObject::AddMetaData(analysis, flags)
write_output("analysis", analysis)
write_output("cutoffs", cutoffs)
write_output("summary", list(n_captures = nlevels(batch), n_flagged = sum(flags$mad_flag)))
