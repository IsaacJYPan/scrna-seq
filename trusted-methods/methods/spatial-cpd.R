analysis <- inputs$analysis
meta <- analysis[[]]
cols <- c(params[["field-column"]],params[["x-column"]],params[["y-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Check field and coordinate columns.")
if (any(c("warped_x","warped_y") %in% names(meta))) stop("Existing registered coordinates.")
field <- as.character(meta[[cols[1]]])
reference <- params[["reference"]]
moving <- params[["moving"]]
if (reference == moving || !setequal(field,c(reference,moving))) stop("Select exactly two sections.")
xy <- as.matrix(meta[cols[2:3]])
if (!is.numeric(xy) || any(!is.finite(xy)) || anyDuplicated(data.frame(field,xy)))
  stop("Use finite, unique centroids within each section.")
fixed <- xy[field==reference,,drop=FALSE]
source_xy <- xy[field==moving,,drop=FALSE]
# Myronenko & Song, nonrigid CPD with no outlier component.
for (points in list(fixed,source_xy)) {
  if (nrow(points)<20 || nrow(points)>400) stop("Select 20 to 400 representative centroids per section.")
  ev <- eigen(stats::cov(points),symmetric=TRUE,only.values=TRUE)$values
  if (ev[2]<1e-6*ev[1]) stop("Points must span both axes.")
}
center <- colMeans(fixed)
unit <- sqrt(sum(apply(fixed,2,stats::var)))
x <- sweep(fixed,2,center)/unit
y <- sweep(source_xy,2,colMeans(source_xy))/unit
beta <- params[["width"]]
alpha <- params[["penalty"]]
d2 <- function(a,b) outer(rowSums(a*a),rowSums(b*b),"+")-2*tcrossprod(a,b)
kernel <- exp(-d2(y,y)/(2*beta^2))
v <- mean(d2(y,x))/2
z <- y
for (iter in seq_len(150)) {
  logp <- -d2(z,x)/(2*v)
  p <- exp(sweep(logp,2,apply(logp,2,max)))
  p <- sweep(p,2,colSums(p),"/")
  mass <- rowSums(p)
  weights <- solve(kernel*mass+diag(alpha*v,nrow(y)),p%*%x-y*mass)
  z <- y+kernel%*%weights
  next_v <- max(1e-9,sum(p*d2(z,x))/(2*nrow(x)))
  if (abs(next_v-v)<1e-8) break
  v <- next_v
}
if (iter==150) stop("Alignment did not converge. Review initial alignment.")
# Evaluate the local Jacobian at each sampled moving centroid.
jac <- vapply(seq_len(nrow(y)),function(i) {
  gradient <- sweep(y,2,y[i,])*kernel[i,]/beta^2
  det(diag(2)+crossprod(gradient,weights))
},numeric(1))
if (any(!is.finite(jac)) || any(jac<=0)) stop("Local folding detected. Increase regularization.")
aligned <- sweep(z*unit,2,center,"+")
forward <- RANN::nn2(fixed,aligned,k=1)
reverse <- RANN::nn2(aligned,fixed,k=1)
xy[field==moving,] <- aligned
analysis$warped_x <- xy[,1]
analysis$warped_y <- xy[,2]
write_output("analysis",analysis)
write_output("matches",data.frame(moving=rownames(source_xy),
  nearest_reference=rownames(fixed)[forward$nn.idx[,1]],distance=forward$nn.dists[,1],
  dx=aligned[,1]-source_xy[,1],dy=aligned[,2]-source_xy[,2],jacobian=jac))
write_output("summary",list(rmse=sqrt(mean(c(forward$nn.dists,reverse$nn.dists)^2)),
  iterations=iter,coverage=length(unique(forward$nn.idx[,1]))/nrow(fixed)))
