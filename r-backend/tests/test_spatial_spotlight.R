source("r-backend/tests/reference_fixture.R")
set.seed(43)
genes <- paste0("Gene", 1:200)
mu <- matrix(1, 200, 3)
for (i in 1:3) mu[(i-1)*50 + 1:50, i] <- 20
labels <- rep(1:3, each = 50)
ref <- matrix(rpois(30000, mu[,labels]), 200, dimnames = list(genes, paste0("r", 1:150)))
mix <- cbind(diag(3)[, rep(1:3, each = 10)], matrix(c(.5,.5,0), 3, 10))
spot <- matrix(rpois(8000, mu %*% mix), 200, dimnames = list(genes, paste0("s",1:40)))
obj <- load_bundle(ref,spot,data.frame(barcode=colnames(ref),cell_type=LETTERS[labels]))
run <- function(o) {
  seed <- 15
  inputs <- list(analysis=o)
  params <- list("role-column"="role","label-column"="cell_type")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-spotlight.R",envir=environment())
  out
}
z <- run(obj)
stopifnot(identical(unique(z$weights$spot),paste0("query-",colnames(spot))))
w <- matrix(z$weights$proportion,3)
print(rowMeans(w[,31:40]))
print(z$summary)
stopifnot(all(max.col(t(w[,1:30]))==rep(1:3,each=10)),
          max(abs(rowMeans(w[,31:40])-c(.5,.5,0)))<.15,
          max(abs(colSums(w)-1))<1e-7)
obj$cell_type[1] <- "rare"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
obj$cell_type[1] <- NA
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
