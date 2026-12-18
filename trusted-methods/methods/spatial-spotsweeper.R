# SpotSweeper local modified z scores from raw spatial counts.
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
if (!all(rownames(meta) %in% colnames(counts))) stop("Image and assay barcodes must match.")
counts <- counts[,rownames(meta),drop=FALSE]
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values<0) || any(values!=floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth<=0)) stop("Remove empty locations.")
if (anyNA(field) || any(!nzchar(trimws(field))) || length(field)>100000) stop("Check field IDs and size.")
k <- params[["neighbors"]]
cutoff <- params[["cutoff"]]
detected <- Matrix::colSums(counts>0)
mito <- grepl("^MT-",rownames(counts),ignore.case=TRUE)
metrics <- cbind(depth=log1p(depth),detected=log1p(detected))
if (any(mito)) metrics <- cbind(metrics,mito=100*Matrix::colSums(counts[mito,,drop=FALSE])/depth)
scores <- matrix(0,nrow(metrics),ncol(metrics),dimnames=dimnames(metrics))
flat <- scores
set.seed(seed)
for (idx in split(seq_along(field),field)) {
  segment <- xy[idx,,drop=FALSE]
  if (nrow(segment)<50 || !all(vapply(segment,is.numeric,logical(1))) || any(!is.finite(as.matrix(segment))) ||
      anyDuplicated(segment) || qr(cbind(1,as.matrix(segment)))$rank < 3) stop("Need 50 unique noncollinear locations.")
  points <- as.matrix(segment)
  if (length(idx)<=k) stop("Each field must contain more spots than neighbors.")
  neighbors <- BiocNeighbors::findKNN(points,k=k,BNPARAM=BiocNeighbors::VptreeParam())$index
  for (j in seq_len(ncol(metrics))) {
    values <- metrics[idx,j]
    for (i in seq_along(idx)) {
      local <- values[c(i,neighbors[i,])]
      center <- stats::median(local)
      spread <- stats::mad(local,center=center)
      if (spread==0) {
        flat[idx[i],j] <- 1
      } else {
        scores[idx[i],j] <- .6745*(values[i]-center)/spread
      }
    }
  }
}
flag <- scores[,"depth"] < -cutoff | scores[,"detected"] < -cutoff
if (any(mito)) flag <- flag | scores[,"mito"] > cutoff
colnames(scores) <- paste0(colnames(scores),"_z")
write_output("spots",data.frame(spot=rownames(meta),field=field,umis=depth,genes=detected,
                                scores,zero_mad=rowSums(flat),flag=flag))
write_output("summary",list(n_fields=length(unique(field)),n_flagged=sum(flag),
                            n_flat=sum(rowSums(flat)>0),n_mito=sum(mito)))
