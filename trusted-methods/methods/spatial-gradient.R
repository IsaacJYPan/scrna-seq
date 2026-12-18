# Squidpy tl.var_by_distance. Raw Euclidean distances to a labeled group.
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
anchor <- params[["anchor"]]
query <- params[["query"]]
value_col <- params[["value-column"]]
if (anchor == query) stop("Use distinct anchor and query populations.")
if (!value_col %in% names(meta) || !is.numeric(meta[[value_col]])) stop("Select a numeric metadata value.")
values <- meta[[value_col]]
if (any(!is.finite(values[labels == query]))) stop("Incomplete query values.")
fields <- split(seq_along(labels), field)
measure <- function(idx) {
  a <- idx[labels[idx] == anchor]
  q <- idx[labels[idx] == query]
  if (!length(a) || length(q) < 3) stop("Each field needs anchors and three or more query observations.")
  tree <- BiocNeighbors::buildIndex(as.matrix(xy[a,,drop=FALSE]), BNPARAM = BiocNeighbors::VptreeParam())
  d <- BiocNeighbors::queryKNN(tree, as.matrix(xy[q,,drop=FALSE]), k = 1)$distance[,1]
  if (!all(is.finite(d))) stop("Invalid distances.")
  data.frame(id = rownames(meta)[q], field = field[q], distance = d, value = values[q],
             row.names = NULL)
}
observations <- lapply(fields, measure)
describe <- function(z) {
  varying <- length(unique(z$distance)) > 1 && length(unique(z$value)) > 1
  rho <- if (varying) cor(z$distance,z$value,method="spearman") else NA_real_
  data.frame(field = z$field[1], n_query = nrow(z), median_distance = median(z$distance),
             spearman = rho, estimable = varying)
}
stats <- do.call(rbind, lapply(observations, describe))
points <- do.call(rbind, observations)
write_output("observations", points)
write_output("fields", stats)
write_output("summary", list(n_fields = length(fields), n_query = nrow(points), n_estimable = sum(stats$estimable)))
