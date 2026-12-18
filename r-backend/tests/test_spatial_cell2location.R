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
  params <- list("role-column"="role","label-column"="cell_type","reference-epochs"=60,"spatial-epochs"=600,"expected-cells"=1,"detection-alpha"=20)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-cell2location.R",envir=environment())
  out
}
z <- run(obj)
w <- matrix(z$weights$median,3)
print(round(w[,c(1,11,21,31)],3))
print(z$summary)
stopifnot(nrow(z$training)==660,all(max.col(t(w[,1:30]))==rep(1:3,each=10)),all(rowMeans(w[1:2,31:40])>mean(w[3,31:40])),
          identical(unique(z$weights$spot),paste0("query-",colnames(spot))))
obj$cell_type[1] <- "rare"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
