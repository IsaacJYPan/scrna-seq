# Conditional local Moran statistics following spdep and Voyager.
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
gene <- params[["gene"]]
if (!gene %in% rownames(counts)) stop("Choose one measured gene.")
depth <- Matrix::colSums(counts)
if (any(depth<=0)) stop("Empty libraries.")
signal <- log1p(as.numeric(counts[gene,])/depth*10000)
z <- signal-mean(signal)
m2 <- mean(z^2)
if (m2<1e-12) stop("Need variable expression.")
points <- as.matrix(xy)
n <- nrow(points)
radius <- params[["radius"]]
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
  if (total>2e6) stop("Reduce field size or radius.")
  edges[[length(edges)+1]] <- cbind(i[keep],j[keep])
}
if (!total) stop("No neighbors within radius.")
edges <- do.call(rbind,edges)
i <- edges[,1]
j <- edges[,2]
degree <- tabulate(c(i,j),n)
if (any(degree==0)) stop("Isolated locations. Review radius and coordinate units.")

if (any(degree>=n-1)) stop("Reduce radius to retain non-neighbor locations.")
adj <- Matrix::sparseMatrix(i=c(i,j),j=c(j,i),x=1,dims=c(n,n))
lag <- as.numeric(adj %*% z)/degree
observed <- z*lag/m2
# Row-standardization gives sum(w)=1, sum(w^2)=1/degree.
expected <- -z^2/((n-1)*m2)
variance <- (z/m2)^2*n/(n-2)*(1/degree-1/(n-1))*(m2-z^2/(n-1))
if (any(!is.finite(variance)) || any(variance< -1e-10)) stop("Invalid conditional moments.")
valid <- variance>1e-14
if (!any(valid)) stop("No estimable local tests.")
p <- rep(1,n)
p[valid] <- 2*stats::pnorm(-abs(observed[valid]-expected[valid])/sqrt(variance[valid]))
fdr <- stats::p.adjust(p,"BH")
pattern <- ifelse(z>0,ifelse(lag>0,"high-high","high-low"),ifelse(lag>0,"low-high","low-low"))
pattern[!valid | lag==0] <- "neutral"
write_output("locations",data.frame(location=rownames(meta),x=points[,1],y=points[,2],gene=gene,
                log_expression=signal,neighbors=degree,local_I=observed,expected=expected,variance=variance,
                pattern=pattern,p_value=p,FDR=fdr))
write_output("summary",list(n_locations=n,n_edges=total,n_significant=sum(fdr<.05)))
