# Squidpy centrality_scores on undirected radius graphs within each field.
analysis <- inputs$analysis
meta <- analysis[[]]
label_col <- params[["cell-type-column"]]
if (!label_col %in% names(meta)) stop("Select an annotation column.")
if (params[["coordinates"]] == "metadata") {
  columns <- c(params[["x-column"]], params[["y-column"]], params[["field-column"]])
  if (anyDuplicated(c(columns, label_col)) || !all(columns %in% names(meta))) {
    stop("Choose distinct x, y, field and annotation columns.")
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
labels <- as.character(meta[[label_col]])
if (anyNA(c(labels, field)) || any(!nzchar(trimws(c(labels, field))))) stop("Missing field or annotation.")
if (!all(vapply(xy, is.numeric, logical(1))) || any(!is.finite(as.matrix(xy)))) stop("Use finite numeric coordinates.")
if (anyDuplicated(data.frame(field, xy))) stop("Duplicate coordinates within a field. Check section IDs.")
types <- sort(unique(labels))
n <- length(types)
if (n < 2 || n > 100) stop("Choose an annotation with 2 to 100 distinct labels.")
codes <- match(labels, types)
fields <- split(seq_along(labels), field)
if (length(fields)>1000) stop("Use at most 1000 fields.")
radius <- params[["radius"]]
summarize_field <- function(idx) {
  points <- as.matrix(xy[idx,,drop=FALSE])
  groups <- labels[idx]
  count <- length(idx)
  if (length(unique(groups))<2) stop("Each field must contain at least two cell types.")
  index <- BiocNeighbors::buildIndex(points,BNPARAM=BiocNeighbors::VptreeParam())
  edges <- list()
  total <- 0
  for (start in seq(1,count,by=64)) {
    block <- start:min(count,start+63)
    hits <- BiocNeighbors::queryNeighbors(index,points[block,,drop=FALSE],threshold=radius)
    i <- rep(block,lengths(hits$index))
    j <- unlist(hits$index,use.names=FALSE)
    keep <- i<j
    total <- total+sum(keep)
    if (total>1e6) stop("Reduce field size or radius.")
    edges[[length(edges)+1]] <- cbind(i[keep],j[keep])
  }
  if (!total) stop("No edges. Check coordinate units and radius.")
  edge <- do.call(rbind,edges)
  g <- igraph::add_edges(igraph::make_empty_graph(n=count,directed=FALSE),as.vector(t(edge)))
  if (!igraph::is_connected(g)) stop("Disconnected field. Analyze distinct regions separately.")
  if (sum(igraph::degree(g)^2)>1e8) stop("Too many potential triangles. Reduce radius.")
  local <- igraph::transitivity(g,type="local",isolates="zero")
  do.call(rbind,lapply(sort(unique(groups)),function(label) {
    members <- which(groups==label)
    # One auxiliary source gives distance to the nearest member in one traversal.
    links <- as.vector(rbind(count+1,members))
    augmented <- igraph::add_edges(igraph::add_vertices(g,1),links)
    hops <- as.numeric(igraph::distances(augmented,v=count+1,to=which(groups!=label)))-1
    data.frame(field=field[idx[1]],cell_type=label,cells=length(members),locations=count,edges=total,
               degree_centrality=mean(hops==1),closeness_centrality=1/mean(hops),
               average_clustering=mean(local[members]))
  }))
}
result <- do.call(rbind,lapply(fields,summarize_field))
write_output("centrality",result)
write_output("summary",list(n_fields=length(fields),n_types=length(types),n_locations=nrow(meta)))
