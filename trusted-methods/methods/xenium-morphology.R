# QuPath polygon shape measurements, in calibrated micrometers.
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
ring <- function(xy) {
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
# With disjoint boundaries the first vertex determines containment for the whole ring.
containment <- function(a,b) {
  a <- rbind(a,a[1,])
  b <- rbind(b,b[1,])
  i <- rep(seq_len(nrow(a)-1),each=nrow(b)-1)
  j <- rep(seq_len(nrow(b)-1),nrow(a)-1)
  overlap <- function(axis) {
    x <- a[,axis]
    y <- b[,axis]
    pmax(x[i],x[i+1])>=pmin(y[j],y[j+1]) & pmax(y[j],y[j+1])>=pmin(x[i],x[i+1])
  }
  side <- function(p,q,u,v) {
    (p[u+1,1]-p[u,1])*(q[v,2]-p[u,2])-(p[u+1,2]-p[u,2])*(q[v,1]-p[u,1])
  }
  if (any(overlap(1) & overlap(2) & side(a,b,i,j)*side(a,b,i,j+1)<=0 &
          side(b,a,j,i)*side(b,a,j,i+1)<=0)) stop("Polygon parts touch or cross.")
  inside <- function(p,q) {
    ix <- seq_len(nrow(p)-1)
    ix <- ix[(p[ix,2]>q[1,2])!=(p[ix+1,2]>q[1,2])]
    x <- p[ix,1]+(q[1,2]-p[ix,2])*(p[ix+1,1]-p[ix,1])/(p[ix+1,2]-p[ix,2])
    sum(x>q[1,1])%%2==1
  }
  c(inside(b,a),inside(a,b))
}
measure <- function(id) {
  idx <- groups[[as.character(id)]]
  xy <- vertices[idx,2:3,drop=FALSE]
  if (ncol(vertices)==3 || length(unique(vertices[idx,4]))==1) return(ring(xy))
  pieces <- lapply(split(seq_along(idx),vertices[idx,4]),function(i) {
    p <- xy[i,,drop=FALSE]
    if (all(p[1,]==p[nrow(p),])) p <- p[-nrow(p),,drop=FALSE]
    p
  })
  if (length(pieces)>8 || any(lengths(pieces)<6)) stop("Use up to eight valid polygon parts.")
  stats <- t(vapply(pieces,ring,numeric(7)))
  depth <- integer(length(pieces))
  for (a in 2:length(pieces)) for (b in seq_len(a-1)) {
    pair <- c(a,b)
    depth[pair] <- depth[pair]+containment(pieces[[a]],pieces[[b]])
  }
  if (any(depth>0) && !identical(params[["fill"]],"even-odd"))
    stop("Nested rings require explicit even-odd fill.")
  # Signed areas subtract holes and restore islands. All boundaries contribute length.
  stats[,4] <- stats[,4]*(-1)^depth
  total <- sum(stats[,4])
  if (total<=0) stop("Invalid filled area.")
  weights <- stats[,4]/total
  center <- colSums(stats[,1:2]*weights)
  moment <- sum(weights*(stats[,3]+rowSums(sweep(stats[,1:2],2,center)^2)))
  if (moment<=0) stop("Invalid filled second moment.")
  perimeter <- sum(stats[,5])
  hull <- grDevices::chull(xy)
  out <- c(center,moment,total,perimeter,4*pi*total/perimeter^2,
           total/area(xy[hull,1]-center[1],xy[hull,2]-center[2]))
  names(out) <- colnames(stats)
  out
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
