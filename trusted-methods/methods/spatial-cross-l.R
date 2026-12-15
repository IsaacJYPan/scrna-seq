# Single-radius translation-corrected cross-L with donor-level randomization.
meta <- inputs$analysis[[]]
cols <- c(params[["field-column"]],params[["donor-column"]],params[["condition-column"]],
          params[["cell-type-column"]],params[["x-column"]],params[["y-column"]])
if (anyDuplicated(cols) || !all(cols %in% names(meta))) stop("Select six distinct metadata columns.")
m <- meta[cols]
names(m) <- c("field","donor","condition","label","x","y")
m[1:4] <- lapply(m[1:4],as.character)
if (anyNA(m) || any(vapply(m[1:4],function(x) any(!nzchar(trimws(x))),logical(1)))) stop("Incomplete metadata.")
arms <- c(params[["reference"]],params[["test"]])
types <- c(params[["first"]],params[["second"]])
if (anyDuplicated(arms) || !setequal(m$condition,arms) || anyDuplicated(types)) stop("Check conditions and types.")
if (!is.numeric(m$x) || !is.numeric(m$y) || any(!is.finite(c(m$x,m$y))) ||
    anyDuplicated(m[c("field","x","y")])) stop("Need unique finite centroids per field.")
xr <- c(params[["xmin"]],params[["xmax"]])
yr <- c(params[["ymin"]],params[["ymax"]])
radius <- params[["radius"]]
if (radius > min(diff(xr),diff(yr))/4 || any(m$x<xr[1] | m$x>xr[2] | m$y<yr[1] | m$y>yr[2])) {
  stop("Check common field bounds and radius.")
}
window <- spatstat.geom::owin(xrange=xr,yrange=yr)
fields <- unique(m[1:3])
if (anyDuplicated(fields$field)) stop("Each field must identify one donor and condition.")
paired <- params[["design"]]=="paired"
design <- table(fields$donor,factor(fields$condition,levels=arms)) > 0
if (any(colSums(design)<3) || any(rowSums(design)!=if (paired) 2 else 1)) {
  stop("Need three donors per arm and either complete pairs or independent donors.")
}
measure <- function(i) {
  z <- m[i,]
  z <- z[z$label %in% types,]
  labels <- factor(z$label,levels=types)
  if (min(table(labels))<params[["min-cells"]]) stop("Insufficient cells of each type per field.")
  points <- spatstat.geom::ppp(z$x,z$y,window=window,marks=labels)
  k <- spatstat.explore::Kcross(points,i=types[1],j=types[2],r=seq(0,radius,length.out=51),correction="translate")
  sqrt(tail(k$trans,1)/pi)-radius
}
scores <- vapply(split(seq_len(nrow(m)),m$field),measure,numeric(1))
fields$centered_L <- unname(scores[fields$field])
if (any(!is.finite(fields$centered_L))) stop("Invalid field estimates.")
donors <- aggregate(centered_L~donor+condition,data=fields,FUN=mean)
ref <- donors[donors$condition==arms[1],]
test <- donors[donors$condition==arms[2],]
set.seed(seed)
B <- params[["permutations"]]
if (paired) {
  delta <- test$centered_L-ref$centered_L[match(test$donor,ref$donor)]
  effect <- mean(delta)
  null <- replicate(B,mean(delta*sample(c(-1,1),length(delta),replace=TRUE)))
} else {
  x <- donors$centered_L
  effect <- mean(test$centered_L)-mean(ref$centered_L)
  null <- replicate(B,{
    idx <- sample.int(length(x),nrow(test))
    mean(x[idx])-mean(x[-idx])
  })
}
p <- (1+sum(abs(null)>=abs(effect)-1e-12))/(1+B)
write_output("fields",fields)
write_output("donors",donors)
write_output("results",data.frame(first=types[1],second=types[2],radius=radius,effect=effect,p_value=p))
write_output("summary",list(n_donors=nrow(design),n_fields=nrow(fields),p_value=p))
