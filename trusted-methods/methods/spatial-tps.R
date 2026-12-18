# Bookstein planar thin-plate spline with matched landmarks.
analysis <- inputs$analysis
meta <- analysis[[]]
cols <- c(params[["field-column"]],params[["landmark-column"]],params[["x-column"]],params[["y-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Check field, landmark and coordinate columns.")
if (any(c("registered_x","registered_y") %in% names(meta))) stop("Existing registered coordinates.")
field <- as.character(meta[[cols[1]]])
reference <- params[["reference"]]
moving <- params[["moving"]]
if (reference == moving || !setequal(field,c(reference,moving))) stop("Select exactly two sections.")
xy <- as.matrix(meta[cols[3:4]])
if (!is.numeric(xy) || any(!is.finite(xy)) || anyDuplicated(data.frame(field,xy))) {
  stop("Use finite, unique centroids within each section.")
}
landmark <- trimws(as.character(meta[[cols[2]]]))
marked <- !is.na(landmark) & nzchar(landmark)
left <- which(marked & field==reference)
right <- which(marked & field==moving)
if (anyDuplicated(landmark[left]) || anyDuplicated(landmark[right]) ||
    !setequal(landmark[left],landmark[right]) || length(left)<6 || length(left)>80) {
  stop("Use 6 to 80 unique matched landmark pairs. Leave unmarked entries blank.")
}
right <- right[match(landmark[left],landmark[right])]
if (nrow(meta)>200000) stop("Use at most 200000 points.")
origin <- colMeans(xy[right,,drop=FALSE])
unit <- max(abs(sweep(xy[right,,drop=FALSE],2,origin)))
source_xy <- sweep(xy,2,origin)/unit
kernel <- function(x,centers) {
  dx <- outer(x[,1],centers[,1],"-")
  dy <- outer(x[,2],centers[,2],"-")
  d2 <- dx^2+dy^2
  logd <- log(pmax(d2,.Machine$double.xmin))
  list(value=d2*logd,dx=2*dx*(1+logd),dy=2*dy*(1+logd))
}
fit <- function(i) {
  centers <- source_xy[right[i],,drop=FALSE]
  target <- xy[left[i],,drop=FALSE]
  p <- cbind(1,centers)
  system_matrix <- rbind(cbind(kernel(centers,centers)$value,p),cbind(t(p),matrix(0,3,3)))
  if (qr(cbind(1,target))$rank<3 || rcond(system_matrix)<1e-10)
    stop("Use well-spaced landmarks spanning both axes after each holdout.")
  coefficients <- solve(system_matrix,rbind(target,matrix(0,3,2)))
  function(points) {
    k <- kernel(points,centers)
    dx <- cbind(k$dx,0,1,0) %*% coefficients
    dy <- cbind(k$dy,0,0,1) %*% coefficients
    list(xy=cbind(k$value,1,points) %*% coefficients,
         determinant=(dx[,1]*dy[,2]-dy[,1]*dx[,2])/unit^2)
  }
}
pairs <- seq_along(left)
held <- vapply(pairs,function(i) {
  predicted <- fit(pairs[-i])(source_xy[right[i],,drop=FALSE])$xy
  sqrt(sum((predicted-xy[left[i],])^2))
},numeric(1))
warp <- fit(pairs)
moving_idx <- which(field==moving)
aligned <- xy
area_ratio <- numeric(length(moving_idx))
outside <- logical(length(moving_idx))
hull <- grDevices::chull(source_xy[right,,drop=FALSE])
polygon <- source_xy[right[c(hull,hull[1])],,drop=FALSE]
for (start in seq(1,length(moving_idx),by=2048)) {
  block <- start:min(start+2047,length(moving_idx))
  idx <- moving_idx[block]
  points <- source_xy[idx,,drop=FALSE]
  result <- warp(points)
  aligned[idx,] <- result$xy
  area_ratio[block] <- result$determinant
  for (j in seq_along(hull)) {
    delta <- polygon[j+1,]-polygon[j,]
    cross <- delta[1]*(points[,2]-polygon[j,2])-delta[2]*(points[,1]-polygon[j,1])
    outside[block] <- outside[block] | cross>1e-10
  }
}
if (any(!is.finite(aligned)) || any(!is.finite(area_ratio)) || any(area_ratio<=0))
  stop("Fold or reflection at observed points. Review orientations and landmark matches.")
write_output("distortion",data.frame(point=rownames(meta)[moving_idx],area_ratio=area_ratio,extrapolated=outside))
residual <- sqrt(rowSums((aligned[right,,drop=FALSE]-xy[left,,drop=FALSE])^2))
analysis$registered_x <- aligned[,1]
analysis$registered_y <- aligned[,2]
write_output("analysis",analysis)
write_output("landmarks",data.frame(landmark=landmark[left],fit_error=residual,held_out_error=held,row.names=NULL))
write_output("summary",list(n_outside=sum(outside),n_pairs=length(left),rmse=sqrt(mean(residual^2)),held_rmse=sqrt(mean(held^2))))
