# STUtility-inspired rigid ICP on a selected tissue mask or centroids.
analysis <- inputs$analysis
meta <- analysis[[]]
cols <- c(params[["field-column"]],params[["x-column"]],params[["y-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Check field and coordinate columns.")
if (any(c("registered_x","registered_y") %in% names(meta))) stop("Existing registered coordinates.")
field <- as.character(meta[[cols[1]]])
reference <- params[["reference"]]
moving <- params[["moving"]]
if (reference == moving || !setequal(field,c(reference,moving))) stop("Select exactly two sections.")
xy <- as.matrix(meta[cols[2:3]])
if (!is.numeric(xy) || any(!is.finite(xy)) || anyDuplicated(data.frame(field,xy)))
  stop("Use finite, unique centroids within each section.")
fixed <- xy[field==reference,,drop=FALSE]
source_xy <- xy[field==moving,,drop=FALSE]
axis_angle <- function(points) {
  if (nrow(points)<20 || nrow(points)>20000) stop("Select 20 to 20000 points per section.")
  v <- eigen(stats::cov(points),symmetric=TRUE)
  if (v$values[2]<1e-6*v$values[1]) stop("Points must span both axes.")
  atan2(v$vectors[2,1],v$vectors[1,1])
}
theta <- axis_angle(fixed)-axis_angle(source_xy)
nearest <- function(target,points) RANN::nn2(target,points,k=1)
centered <- scale(source_xy,center=TRUE,scale=FALSE)
fit <- function(angle) {
  rotation <- matrix(c(cos(angle),-sin(angle),sin(angle),cos(angle)),2)
  shift <- colMeans(fixed)-drop(colMeans(source_xy)%*%rotation)
  last <- NULL
  for (i in seq_len(50)) {
    aligned <- sweep(source_xy%*%rotation,2,shift,"+")
    index <- nearest(fixed,aligned)$nn.idx[,1]
    if (identical(index,last)) break
    last <- index
    match_xy <- fixed[index,,drop=FALSE]
    cross <- crossprod(centered,scale(match_xy,center=TRUE,scale=FALSE))
    if (qr(cross)$rank<2) return(NULL)
    s <- svd(cross)
    rotation <- s$u%*%diag(c(1,sign(det(s$u%*%t(s$v)))))%*%t(s$v)
    shift <- colMeans(match_xy)-drop(colMeans(source_xy)%*%rotation)
  }
  aligned <- sweep(source_xy%*%rotation,2,shift,"+")
  forward <- nearest(fixed,aligned)
  reverse <- nearest(aligned,fixed)
  score <- sqrt((mean(forward$nn.dists^2)+mean(reverse$nn.dists^2))/2)
  list(xy=aligned,rmse=score,steps=i,rotation=rotation,shift=shift,forward=forward,
       converged=identical(forward$nn.idx[,1],last))
}
starts <- unique(c(theta,theta+pi,(0:7)*pi/4))
fits <- Filter(Negate(is.null),lapply(starts,fit))
if (!length(fits)) stop("No usable rigid fit.")
scores <- vapply(fits,function(z) z$rmse,numeric(1))
best <- fits[[which.min(scores)]]
if (!best$converged) stop("Nearest neighbors did not stabilize. Inspect masks or use landmarks.")
aligned <- xy
aligned[field==moving,] <- best$xy
analysis$registered_x <- aligned[,1]
analysis$registered_y <- aligned[,2]
write_output("analysis",analysis)
write_output("transform",data.frame(r11=best$rotation[1,1],r12=best$rotation[1,2],
  r21=best$rotation[2,1],r22=best$rotation[2,2],dx=best$shift[1],dy=best$shift[2]))
write_output("matches",data.frame(moving=rownames(source_xy),
  nearest_reference=rownames(fixed)[best$forward$nn.idx[,1]],distance=best$forward$nn.dists[,1]))
write_output("summary",list(rmse=best$rmse,iterations=best$steps,
  coverage=length(unique(best$forward$nn.idx[,1]))/nrow(fixed)))
