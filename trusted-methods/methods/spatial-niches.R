# Trusted method: cellular niches from spatial neighborhoods.
# Upstream: Seurat vignette "Analysis of Image-based Spatial Data in Seurat",
# Xenium section "Niche analysis":
#   xenium.obj <- BuildNicheAssay(object = xenium.obj, fov = "fov",
#                   group.by = "predicted.celltype", niches.k = 5, neighbors.k = 30)
#   ImageDimPlot(xenium.obj, group.by = "niches", size = 1.5, dark.background = F)
#   table(xenium.obj$predicted.celltype, xenium.obj$niches)
# Each cell's niche is a k-means cluster of the cell-type composition of its
# spatial neighbors. Requires cell types to be annotated first.
analysis <- inputs$analysis
group_column <- params[["cell-type-column"]]
if (!group_column %in% colnames(analysis[[]])) stop("The cell type column is not in the cell metadata.")
if ("niche" %in% Assays(analysis) || "niches" %in% names(analysis[[]])) stop("Use the original object before niche assignment.")
original <- DefaultAssay(analysis)
types <- as.character(analysis[[group_column,drop=TRUE]])
if (anyNA(types) || any(!nzchar(trimws(types))) || length(unique(types))<2) stop("Need complete labels and multiple cell types.")
set.seed(seed)
if (identical(params[["coordinates"]],"metadata")) {
  m <- analysis[[]]
  if (!all(c("field","x","y") %in% names(m))) stop("Supply section metadata x, y and field.")
  field <- as.character(m$field)
  xy <- as.matrix(m[c("x","y")])
  if (!is.numeric(xy) || any(!is.finite(xy)) || anyNA(field) || any(!nzchar(trimws(field))) ||
      anyDuplicated(data.frame(field,xy))) stop("Use unique finite coordinates within each field.")
  groups <- sort(unique(types))
  if (anyDuplicated(gsub("[_|]","-",groups))) stop("Cell type names collide in Seurat.")
  k <- params[["neighbors"]]
  if (min(table(field))<=k || length(unique(field))>100 || nrow(m)*length(groups)>1e7 ||
      nrow(m)>200000) stop("Check cells per field and neighborhood matrix size.")
  membership <- Matrix::sparseMatrix(i=seq_along(types),j=match(types,groups),x=1)
  profiles <- matrix(0,nrow(m),length(groups),dimnames=list(rownames(m),groups))
  for (idx in split(seq_along(field),field)) {
    nn <- Seurat::FindNeighbors(xy[idx,,drop=FALSE],k.param=k,compute.SNN=FALSE,
                                 nn.method="rann",verbose=FALSE)[["nn"]]
    profiles[idx,] <- as.matrix(nn %*% membership[idx,,drop=FALSE])
  }
  if (any(rowSums(profiles)!=k)) stop("Incomplete field neighborhoods.")
  analysis[["niche"]] <- SeuratObject::CreateAssayObject(counts=t(profiles))
  analysis <- Seurat::ScaleData(analysis,assay="niche",verbose=FALSE)
  scaled <- t(SeuratObject::LayerData(analysis[["niche"]],layer="scale.data"))
  if (nrow(unique(scaled))<params[["niches"]]) stop("Too few distinct neighborhood profiles.")
  analysis$niches <- as.character(stats::kmeans(scaled,centers=params[["niches"]],nstart=30)$cluster)
  fov <- "metadata"
  display <- data.frame(field=field,x=xy[,1],y=xy[,2],niche=analysis$niches)
  figure <- ggplot2::ggplot(display,ggplot2::aes(x=x,y=y,colour=niche)) +
    ggplot2::geom_point(size=.5) + ggplot2::facet_wrap(~field) +
    ggplot2::coord_equal() + ggplot2::theme_minimal()
} else {
  fov <- params[["fov"]]
  if (!nzchar(fov)) fov <- Images(analysis)[1]
  if (is.na(fov) || !fov %in% Images(analysis)) stop("The field of view is not present in this analysis.")

  cells <- Cells(analysis[[fov]])
  if (!setequal(cells,colnames(analysis))) stop("Subset to one complete field of view.")
  coords <- GetTissueCoordinates(analysis[[fov]],which="centroids")
  if (!identical(as.character(coords$cell),cells) || any(!is.finite(as.matrix(coords[,c("x","y")]))) ||
      anyDuplicated(coords[,c("x","y")])) stop("Need unique aligned cell centroids.")
  if (params[["neighbors"]]>=length(cells) || params[["niches"]]>=length(cells)) stop("Too few cells for the requested neighborhood.")
  analysis <- BuildNicheAssay(object = analysis, fov = fov, group.by = group_column,
                              niches.k = params[["niches"]], neighbors.k = params[["neighbors"]])
  DefaultAssay(analysis) <- original
  analysis$niches <- as.character(analysis$niches)
  figure <- ImageDimPlot(analysis, fov=fov, group.by="niches", size=1.5, dark.background=FALSE)
}
if (anyNA(analysis$niches)) stop("Incomplete niche assignments.")

composition <- as.data.frame.matrix(table(analysis[[group_column, drop = TRUE]], analysis$niches))
composition <- data.frame(cell_type = rownames(composition), composition, check.names = FALSE, row.names = NULL)
sizes <- table(analysis$niches)
write_output("analysis", analysis)
write_output("summary", list(
  n_niches = length(sizes),
  smallest_niche = as.integer(min(sizes)),
  largest_niche = as.integer(max(sizes)),
  n_cell_types = length(unique(analysis[[group_column, drop = TRUE]])),
  fov = fov
))
write_output("composition", composition)
write_output("figure",figure,width=9,height=8)
