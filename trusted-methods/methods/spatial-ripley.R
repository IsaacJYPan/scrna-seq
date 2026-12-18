# spatstat.explore Kest example. Use the measured rectangular sampling window.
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
if (!requireNamespace("spatstat.explore", quietly = TRUE)) stop("spatstat.explore is required.")
if (length(unique(field)) != 1) stop("Select one rectangular field at a time.")
xr <- c(params[["xmin"]], params[["xmax"]])
yr <- c(params[["ymin"]], params[["ymax"]])
if (diff(xr) <= 0 || diff(yr) <= 0) stop("Provide the measured rectangular observation window.")
if (any(xy[[1]] < xr[1] | xy[[1]] > xr[2] | xy[[2]] < yr[1] | xy[[2]] > yr[2])) {
  stop("Coordinates fall outside the supplied window.")
}
radius <- params[["radius"]]
if (radius > min(diff(xr), diff(yr))/4) stop("Maximum radius exceeds one quarter of the shorter side.")
window <- spatstat.geom::owin(xrange = xr, yrange = yr)
sizes <- table(labels)
use <- sizes >= params[["min-cells"]]
if (!any(use)) stop("No population has enough points.")
curves <- lapply(names(sizes)[use], function(label) {
  i <- labels == label
  points <- spatstat.geom::ppp(xy[[1]][i], xy[[2]][i], window = window)
  k <- spatstat.explore::Kest(points, r = seq(0, radius, length.out = params[["steps"]] + 1),
                              correction = "translate")
  data.frame(population = label, radius = k$r, K = k$trans, poisson_K = k$theo,
             centered_L = sqrt(k$trans / pi) - k$r)
})
write_output("curves", do.call(rbind, curves))
write_output("coverage", data.frame(population = names(sizes), cells = as.integer(sizes), used = as.logical(use)))
write_output("summary", list(n_types = sum(use), n_cells = length(labels), field = field[1]))
