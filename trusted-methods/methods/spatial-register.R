# Rigid Procrustes transform using paired landmarks with uniform weights.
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
    !setequal(landmark[left],landmark[right]) || length(left)<4 || length(left)>200) {
  stop("Use 4 to 200 unique matched landmark pairs. Leave unmarked entries blank.")
}
right <- right[match(landmark[left],landmark[right])]
fit <- function(i) {
  x <- xy[left[i],,drop=FALSE]
  y <- xy[right[i],,drop=FALSE]
  a <- colMeans(x)
  b <- colMeans(y)
  cross <- crossprod(sweep(y,2,b),sweep(x,2,a))
  if (qr(cross)$rank<2) stop("Landmarks must span both axes after holding out each pair.")
  decomp <- svd(cross)
  rotation <- decomp$u %*% t(decomp$v)
  if (det(rotation)<0 && params[["reflection"]]=="forbid") {
    stop("Landmarks suggest reflection. Check orientation and matches.")
  }
  function(points) sweep(sweep(points,2,b) %*% rotation,2,a,"+")
}
pairs <- seq_along(left)
held <- vapply(pairs,function(i) {
  predicted <- fit(pairs[-i])(xy[right[i],,drop=FALSE])
  sqrt(sum((predicted-xy[left[i],])^2))
},numeric(1))
aligned <- xy
aligned[field==moving,] <- fit(pairs)(xy[field==moving,,drop=FALSE])
residual <- sqrt(rowSums((aligned[right,,drop=FALSE]-xy[left,,drop=FALSE])^2))
analysis$registered_x <- aligned[,1]
analysis$registered_y <- aligned[,2]
write_output("analysis",analysis)
write_output("landmarks",data.frame(landmark=landmark[left],fit_error=residual,held_out_error=held,row.names=NULL))
write_output("summary",list(n_pairs=length(left),rmse=sqrt(mean(residual^2)),held_rmse=sqrt(mean(held^2))))
