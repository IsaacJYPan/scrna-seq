suppressPackageStartupMessages(library(SeuratObject))
set.seed(2)
n <- 8
obj <- CreateSeuratObject(matrix(1,2,n,dimnames=list(c("X","Y"),paste0("c",1:n))))
run <- function(a) {
  inputs <- list(analysis=a)
  seed <- 99
  params <- list("batch-column"="batch","label-column"="type",reduction="pca",dims=5)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/integration-asw.R",envir=environment())
  out
}
obj$type <- rep(c("A","B"),each=4)
obj$batch <- rep(c("X","X","Y","Y"),2)
z <- matrix(0,n,5,dimnames=list(colnames(obj),paste0("PC_",1:5)))
z[,1] <- c(0:3,10:13)
obj[["pca"]] <- CreateDimReducObject(embeddings=z,assay="RNA",key="PC_")
s <- run(obj)$summary
expected <- 1-mean(c(2,4/3,4/3,2)/c(11.5,10.5,9.5,8.5))/2
print(s)
stopifnot(abs(s$label_asw-expected)<1e-12,abs(s$batch_asw-mean(1/c(2.5,1.5)))<1e-12)
obj$batch <- obj$type
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
obj$batch <- rep(c("X","Y"),4)
obj$type <- "A"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
