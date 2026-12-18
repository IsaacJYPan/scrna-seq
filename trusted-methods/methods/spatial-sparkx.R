# Zhu et al. SPARK-X, mixed spatial kernels on one field.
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
keep <- Matrix::rowSums(counts>0) >= params[["min-spots"]] &
        Matrix::rowMeans(counts^2) > Matrix::rowMeans(counts)^2
counts <- counts[keep,,drop=FALSE]
if (nrow(counts)<2 || any(Matrix::colSums(counts)==0)) stop("Insufficient gene or spot coverage after filtering.")
fit <- SPARK::sparkx(count_in=counts,locus_in=as.matrix(xy),numCores=1,option="mixture",verbose=FALSE)
r <- fit$res_mtest
if (!identical(rownames(r),rownames(counts)) || any(!is.finite(as.matrix(r))) ||
    any(as.matrix(r)<0 | as.matrix(r)>1)) stop("Invalid spatial tests.")
results <- data.frame(gene=rownames(r),p_value=r$combinedPval,by_fdr=r$adjustedPval)
write_output("results",results[order(results$p_value),])
write_output("summary",list(n_spots=ncol(counts),n_genes=nrow(counts),n_significant=sum(results$by_fdr<params[["fdr"]])))
