# LIANA+ global bivariate Moran statistic with a binary radius graph.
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
genes <- c(params[["ligand"]],params[["receptor"]])
if (anyDuplicated(genes) || !all(genes %in% rownames(counts))) stop("Choose two distinct measured genes.")
depth <- Matrix::colSums(counts)
if (any(depth<=0)) stop("Remove empty locations.")
pair <- log1p(sweep(as.matrix(counts[genes,,drop=FALSE]),2,depth/10000,"/"))
centered <- pair-rowMeans(pair)
norm <- sqrt(rowSums(centered^2))
if (any(norm<1e-10)) stop("Both genes need variation after normalization.")
z <- centered/norm
points <- as.matrix(xy)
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
  if (total*B>2e8) stop("Reduce field size, radius or permutations.")
  edges[[length(edges)+1]] <- cbind(i[keep],j[keep])
}
if (!total) stop("No neighbors within radius.")
edges <- do.call(rbind,edges)
i <- edges[,1]
j <- edges[,2]
degree <- tabulate(c(i,j),n)
if (any(degree==0)) stop("Isolated locations. Review radius and coordinate units.")
stat <- function(ordering) {
  x <- z[1,ordering]
  y <- z[2,ordering]
  n*sum(x[i]*y[j]+x[j]*y[i])/(2*total)
}
observed <- stat(seq_len(n))
set.seed(seed)
null <- replicate(B,stat(sample.int(n)))
p <- (1+sum(abs(null)>=abs(observed)-1e-12))/(B+1)
write_output("results",data.frame(ligand=genes[1],receptor=genes[2],radius=radius,
  moran=observed,null_mean=mean(null),p_value=p))
write_output("summary",list(n_locations=n,n_edges=total,moran=observed,p_value=p))
