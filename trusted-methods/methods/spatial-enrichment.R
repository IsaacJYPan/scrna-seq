# Squidpy gr._nhood, directed edge counts and label permutations within each field.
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
k <- params[["neighbors"]]
if (any(lengths(fields) <= k)) stop("Each field must have more cells than the neighbor count.")
edges <- lapply(fields, function(idx) {
  graph <- BiocNeighbors::findKNN(as.matrix(xy[idx, , drop = FALSE]), k = k,
    BNPARAM = BiocNeighbors::VptreeParam(), get.distance = FALSE)
  cbind(from = rep(idx, k), to = idx[as.vector(graph$index)])
})
edges <- do.call(rbind, edges)
tally <- function(x) tabulate(x[edges[, 1]] + n * (x[edges[, 2]] - 1L), nbins = n*n)
observed <- tally(codes)
total <- squared <- numeric(n*n)
perms <- params[["permutations"]]
for (i in seq_len(perms)) {
  shuffled <- codes
  for (idx in fields) shuffled[idx] <- codes[sample(idx)]
  delta <- tally(shuffled) - observed
  total <- total + delta
  squared <- squared + delta^2
}
spread <- sqrt(pmax(0, squared / perms - (total / perms)^2))
result <- expand.grid(origin = types, neighbor = types, stringsAsFactors = FALSE)
result$edges <- observed
result$expected <- observed + total / perms
result$z <- ifelse(spread > 0, -total / perms / spread, NA_real_)
if (all(is.na(result$z))) stop("No variable neighborhood counts under within-field permutations.")
write_output("results", result)
write_output("fields", data.frame(field = names(fields), observations = lengths(fields), row.names = NULL))
write_output("summary", list(n_fields = length(fields), n_edges = nrow(edges), n_types = n, permutations = perms))
