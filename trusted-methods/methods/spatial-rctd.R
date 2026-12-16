# Cable et al. spacexr vignettes/visium_full_regions.Rmd, RCTD full mode.
# The saved Seurat object contains distinct reference-cell and spatial assays.
if (!requireNamespace("spacexr", quietly = TRUE) ||
    !all(c("Reference", "SpatialRNA", "create.RCTD", "run.RCTD") %in% getNamespaceExports("spacexr"))) {
  stop("Use the dmcable/spacexr build with bundled RCTD matrices.")
}
analysis <- inputs$analysis
meta <- analysis[[]]
read_counts <- function(name) {
  if (!name %in% SeuratObject::Assays(analysis)) stop("Missing assay: ", name)
  assay <- analysis[[name]]
  if (inherits(assay, "Assay5")) assay <- SeuratObject::JoinLayers(assay, layers = "counts")
  counts <- SeuratObject::LayerData(assay, layer = "counts")
  values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
  if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Raw integer counts required.")
  counts
}
reference <- read_counts(params[["reference-assay"]])
if (identical(params[["reference-assay"]],params[["spatial-assay"]])) {
  roles <- meta[colnames(reference),"role"]
  if (!setequal(roles,c("reference","query")) || !"reference_depth" %in% names(meta) ||
      !identical(params[["depth-column"]],"reference_depth"))
    stop("Use the prepared reference bundle and select reference_depth for matched assays.")
  spatial <- reference[,roles=="query",drop=FALSE]
  reference <- reference[,roles=="reference",drop=FALSE]
} else {
  spatial <- read_counts(params[["spatial-assay"]])
}
if (length(intersect(colnames(reference), colnames(spatial)))) stop("Reference and spatial IDs must be disjoint.")
if (length(intersect(rownames(reference), rownames(spatial))) < 10) stop("Insufficient shared genes.")
cols <- c(params[["x-column"]], params[["y-column"]], params[["label-column"]])
if (!all(cols %in% names(meta)) || anyDuplicated(cols)) stop("Specify distinct coordinate and label columns.")
xy <- meta[colnames(spatial), cols[1:2]]
if (!all(vapply(xy, is.numeric, logical(1))) || any(!is.finite(as.matrix(xy))) || anyDuplicated(xy)) {
  stop("Use unique numeric spot coordinates for one section.")
}
labels <- as.character(meta[colnames(reference), cols[3]])
if (anyNA(labels) || any(!nzchar(trimws(labels)))) stop("Incomplete reference labels.")
depth <- Matrix::colSums(reference)
depth_col <- params[["depth-column"]]
if (nzchar(depth_col)) {
  if (!depth_col %in% names(meta)) stop("Missing reference depth column.")
  supplied <- meta[colnames(reference), depth_col]
  if (!is.numeric(supplied) || any(!is.finite(supplied)) || any(supplied < depth) || any(supplied != floor(supplied))) {
    stop("Reference depth must cover measured counts.")
  }
  depth <- setNames(supplied, colnames(reference))
}
classes <- sort(unique(labels))
if (length(classes) < 2 || min(table(factor(labels[depth >= 100], levels = classes))) < 25) {
  stop("Use at least two classes with 25 reference cells each at 100 UMIs or more.")
}
keys <- paste0("type", seq_along(classes))
cell_types <- setNames(factor(keys[match(labels, classes)], levels = keys), colnames(reference))
set.seed(seed)
ref <- spacexr::Reference(reference, cell_types, nUMI = depth)
puck <- spacexr::SpatialRNA(xy, spatial)
fit <- spacexr::create.RCTD(puck, ref, max_cores = 1, test_mode = FALSE)
fit <- spacexr::run.RCTD(fit, doublet_mode = "full")
w <- as.matrix(fit@results$weights)
if (!nrow(w) || !setequal(colnames(w), keys) || !all(rownames(w) %in% colnames(spatial)) ||
    any(!is.finite(w)) || any(w < 0) || any(rowSums(w) <= 0)) stop("Invalid RCTD weights.")
w <- w[, keys, drop = FALSE] / rowSums(w)
weights <- data.frame(spot = rownames(w), w, check.names = FALSE, row.names = NULL)
write_output("weights", weights)
write_output("types", data.frame(column = keys, cell_type = classes, mean_weight = colMeans(w), row.names = NULL))
write_output("summary", list(n_types = length(classes), n_spots = nrow(w), n_filtered = ncol(spatial)-nrow(w)))
