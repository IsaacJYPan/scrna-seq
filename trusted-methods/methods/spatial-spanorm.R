# SpaNorm percentile-adjusted expression for one field.
analysis <- inputs$analysis
meta <- analysis[[]]
assay <- params[["assay"]]
if (!assay %in% SeuratObject::Assays(analysis)) stop("Select an assay with raw counts.")
rna <- analysis[[assay]]
if (inherits(rna,"Assay5") && length(SeuratObject::Layers(rna,search="^counts"))!=1) stop("Use one count layer.")
counts <- SeuratObject::LayerData(rna,layer="counts")
if (params[["coordinates"]] == "metadata") meta <- meta[colnames(counts),,drop=FALSE]
if (params[["coordinates"]] == "metadata") {
  columns <- c(params[["x-column"]], params[["y-column"]], params[["field-column"]])
  if (anyDuplicated(columns) || !all(columns %in% names(meta))) {
    stop("Choose distinct x, y, field columns.")
  }
  xy <- meta[columns[1:2]]
  field <- as.character(meta[[columns[3]]])
} else {
  image <- params[["image"]]
  images <- SeuratObject::Images(analysis)
  if (!nzchar(image) && length(images) == 1) image <- images[1]
  if (!image %in% images) stop("Select one existing image explicitly when multiple images are present.")
  coords <- SeuratObject::GetTissueCoordinates(analysis[[image]])
  ids <- if ("cell" %in% names(coords)) as.character(coords$cell) else rownames(coords)
  if (!all(c("x", "y") %in% names(coords)) || anyDuplicated(ids) || !all(ids %in% rownames(meta))) {
    stop("Expected one x/y centroid per cell. Supply metadata coordinates instead.")
  }
  xy <- coords[c("x", "y")]
  meta <- meta[ids, , drop = FALSE]
  field <- rep(image, nrow(meta))
}
if (anyNA(field) || length(unique(field)) != 1 || any(!nzchar(trimws(field)))) stop("Analyze one field at a time.")
if (nrow(xy)<50 || !all(vapply(xy,is.numeric,logical(1))) || any(!is.finite(as.matrix(xy))) ||
    anyDuplicated(xy) || qr(cbind(1,as.matrix(xy)))$rank < 3) stop("Need 50 unique noncollinear locations.")
if (!all(rownames(meta) %in% colnames(counts))) stop("Image and assay barcodes must match.")
counts <- counts[,rownames(meta),drop=FALSE]
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values<0) || any(values!=floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth<=0)) stop("Remove empty locations.")
if ("SpaNorm" %in% SeuratObject::Assays(analysis)) stop("Existing SpaNorm assay.")
if (ncol(counts)<200 || ncol(counts)>10000 || length(unique(depth))<10)
  stop("Select 200 to 10000 spots with varying library sizes.")
keep <- Matrix::rowMeans(counts>0)>=.1
if (sum(keep)<100 || sum(keep)*ncol(counts)>1e7) stop("Need 100 genes detected at 10 percent and at most ten million fitted entries.")
mat <- counts[keep,,drop=FALSE]
if (any(Matrix::colSums(mat)==0)) stop("Empty spot after filtering.")
set.seed(seed)
spe <- SpatialExperiment::SpatialExperiment(assays=list(counts=mat),spatialCoords=as.matrix(xy))
spe <- SpaNorm::SpaNorm(spe,adj.method="logpac",sample.p=min(1,3000/ncol(mat)),verbose=FALSE)
values <- SummarizedExperiment::assay(spe,"logcounts")
if (!identical(dimnames(values),dimnames(mat)) || any(!is.finite(values))) stop("Invalid fitted expression.")
analysis[["SpaNorm"]] <- SeuratObject::CreateAssayObject(data=values)
write_output("analysis",analysis)
write_output("summary",list(n_spots=ncol(mat),n_genes=nrow(mat),n_filtered=sum(!keep)))
