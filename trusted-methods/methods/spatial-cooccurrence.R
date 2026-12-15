# Squidpy _ppatterns.py, cumulative ordered pairs and _occur_prob.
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
set.seed(seed)
radius <- params[["radius"]]
steps <- params[["steps"]]
radii <- radius * seq_len(steps) / steps
if (n*n*steps*length(fields) > 1000000) stop("Reduce labels, radii or fields to fit the results table.")
measure <- function(id) {
  idx <- fields[[id]]
  if (length(idx) < 2) stop("Each field needs at least two observations.")
  points <- as.matrix(xy[idx, , drop = FALSE])
  graph <- BiocNeighbors::buildIndex(points, BNPARAM = BiocNeighbors::VptreeParam())
  pair <- numeric(n*n*steps)
  for (start in seq(1, length(idx), by = 128)) {
    block <- start:min(length(idx), start + 127)
    hits <- BiocNeighbors::queryNeighbors(graph, points[block, , drop = FALSE], threshold = radius)
    from <- rep(block, lengths(hits$index))
    to <- unlist(hits$index, use.names = FALSE)
    keep <- from != to
    if (!any(keep)) next
    bin <- findInterval(unlist(hits$distance, use.names = FALSE)[keep], radii, left.open = TRUE)
    pair <- pair + tabulate(codes[idx[from[keep]]] + n*(codes[idx[to[keep]]] - 1) + n*n*bin, length(pair))
  }
  counts <- matrix(pair, nrow = n*n)
  cumulative <- matrix(0, n, n)
  rows <- vector("list", steps)
  for (j in seq_len(steps)) {
    cumulative <- cumulative + matrix(counts[, j], n)
    expected <- outer(rowSums(cumulative), colSums(cumulative)) / sum(cumulative)
    row <- expand.grid(origin = types, neighbor = types, stringsAsFactors = FALSE)
    row$field <- id
    row$radius <- radii[j]
    row$pairs <- as.vector(cumulative)
    row$ratio <- as.vector(ifelse(expected > 0, cumulative / expected, NA_real_))
    rows[[j]] <- row
  }
  do.call(rbind, rows)
}
results <- do.call(rbind, lapply(names(fields), measure))
pairs <- sum(results$pairs[results$radius == radius])
if (!pairs) stop("No pairs within radius. Check coordinate units.")
write_output("results", results)
write_output("summary", list(n_fields = length(fields), n_pairs = pairs, n_types = n))
