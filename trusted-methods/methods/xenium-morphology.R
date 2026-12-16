# QuPath single-part polygon shape measurements, in calibrated micrometers.
obj <- inputs$analysis
vertices <- obj@misc$xenium_boundaries
ids <- obj@misc$xenium_boundary_ids
meta <- obj[[]]
if (is.null(vertices) || !all(rownames(meta) %in% ids) || !"cell_area" %in% names(meta))
  stop("Supply a prepared Xenium section with cell polygons.")
if (any(!is.finite(meta$cell_area)) || any(meta$cell_area<=0)) stop("Require positive reported areas.")
groups <- split(seq_len(nrow(vertices)),vertices[,1])
area <- function(x,y) {
  j <- c(2:length(x),1)
  abs(sum(x*y[j]-x[j]*y))/2
}
measure <- function(id) {
  xy <- vertices[groups[[as.character(id)]],2:3,drop=FALSE]
  if (all(xy[1,]==xy[nrow(xy),])) xy <- xy[-nrow(xy),,drop=FALSE]
  n <- nrow(xy)
  if (n<3 || n>128 || anyDuplicated(xy)) stop("Use single simple polygons with 3 to 128 distinct vertices.")
  x <- xy[,1]-xy[1,1]
  y <- xy[,2]-xy[1,2]
  next_id <- c(2:n,1)
  dx <- x[next_id]-x
  dy <- y[next_id]-y
  turn <- function(i,j) dx[i]*(y[j]-y[i])-dy[i]*(x[j]-x[i])
  if (any(turn(1:n,next_id[next_id])==0 & dx*dx[next_id]+dy*dy[next_id]<0))
    stop("Overlapping polygon edges.")
  # Nonadjacent edges must neither cross nor touch. Check bounding boxes for collinear edges.
  i <- rep(seq_len(n),each=n)
  j <- rep(seq_len(n),n)
  keep <- j>i+1 & !(i==1 & j==n)
  i <- i[keep]
  j <- j[keep]
  overlaps <- function(z) {
    lo <- pmin(z,z[next_id])
    hi <- pmax(z,z[next_id])
    lo[i]<=hi[j] & lo[j]<=hi[i]
  }
  if (any(overlaps(x) & overlaps(y) & turn(i,j)*turn(i,next_id[j])<=0 &
          turn(j,i)*turn(j,next_id[i])<=0)) stop("Self-intersecting polygon.")
  a <- area(x,y)
  if (!is.finite(a) || a<=0) stop("Degenerate polygon.")
  perimeter <- sum(sqrt(dx^2+dy^2))
  hull <- grDevices::chull(x,y)
  # Integrate squared radius over the polygon by signed triangle decomposition.
  cross <- x*y[next_id]-x[next_id]*y
  center <- function(u) sum((u+u[next_id])*cross)/(3*sum(cross))
  second <- function(u) sum((u^2+u*u[next_id]+u[next_id]^2)*cross)/(6*sum(cross))
  inertia <- second(x)+second(y)-center(x)^2-center(y)^2
  if (!is.finite(inertia) || inertia<=0) stop("Invalid polygon second moment.")
  c(center_x=center(x)+xy[1,1],center_y=center(y)+xy[1,2],moment_um2=inertia,
    area_um2=a,perimeter_um=perimeter,circularity=4*pi*a/perimeter^2,
    solidity=a/area(x[hull],y[hull]))
}
shape <- t(vapply(match(rownames(meta),ids),measure,numeric(7)))
if (any(!is.finite(shape))) stop("Check polygon scale.")
results <- data.frame(cell=rownames(meta),shape,reported_area=meta$cell_area)
results$relative_error <- abs(results$area_um2-results$reported_area)/results$reported_area
results$review <- results$relative_error>params[["tolerance"]]
obj@misc$xenium_shape_moments <- data.frame(shape[,1:3],row.names=rownames(meta))
write_output("analysis",obj)
write_output("cells",results)
write_output("summary",list(n_cells=nrow(results),n_review=sum(results$review),
  median_circularity=stats::median(results$circularity),median_solidity=stats::median(results$solidity)))
