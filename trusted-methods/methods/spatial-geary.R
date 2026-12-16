# Field-specific Geary C with row-standardized radius weights.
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
gene <- params[["gene"]]
if (!gene %in% rownames(counts)) stop("Select one measured gene.")
expression <- log1p(as.numeric(counts[gene,])/depth*10000)
set.seed(seed)
remaining <- 2e8
results <- list()
for (idx in split(seq_along(field),field)) {
  segment <- xy[idx,,drop=FALSE]
  if (nrow(segment)<50 || !all(vapply(segment,is.numeric,logical(1))) || any(!is.finite(as.matrix(segment))) ||
      anyDuplicated(segment) || qr(cbind(1,as.matrix(segment)))$rank < 3) stop("Need 50 unique noncollinear locations.")
  points <- as.matrix(segment)
  n <- nrow(points)
  radius <- params[["radius"]]
  B <- params[["permutations"]]
  index <- BiocNeighbors::buildIndex(points,BNPARAM=BiocNeighbors::VptreeParam())
  edges <- list()
  total <- 0
  for (start in seq(1,n,by=128)) {
    block <- start:min(n,start+127)
    hits <- BiocNeighbors::queryNeighbors(index,points[block,,drop=FALSE],threshold=radius)
    i <- rep(block,lengths(hits$index))
    j <- unlist(hits$index,use.names=FALSE)
    keep <- i<j
    total <- total+sum(keep)
    if (total*B>remaining) stop("Reduce field size, radius or permutations.")
    edges[[length(edges)+1]] <- cbind(i[keep],j[keep])
  }
  if (!total) stop("No neighbors within radius.")
  edges <- do.call(rbind,edges)
  i <- edges[,1]
  j <- edges[,2]
  degree <- tabulate(c(i,j),n)
  if (any(degree==0)) stop("Isolated locations. Review radius and coordinate units.")
  remaining <- remaining-total*B
  x <- expression[idx]
  denom <- sum((x-mean(x))^2)
  if (denom<1e-12) stop("Need variable expression in every field.")
  w <- (1/degree[i]+1/degree[j])*(n-1)/(2*n*denom)
  geary <- function(v) sum(w*(v[i]-v[j])^2)
  observed <- geary(x)
  null <- replicate(B,geary(sample(x)))
  if (stats::sd(null)<1e-12) stop("Uninformative graph. Check radius.")
  p <- (1+sum(abs(null-1)>=abs(observed-1)-1e-12))/(1+B)
  results[[length(results)+1]] <- data.frame(field=field[idx[1]],gene=gene,locations=n,
                                           edges=total,geary_c=observed,p_value=p)
}
scores <- do.call(rbind,results)
scores$fdr <- stats::p.adjust(scores$p_value,"BH")
write_output("fields",scores)
write_output("summary",list(n_fields=nrow(scores),n_significant=sum(scores$fdr<0.05)))
