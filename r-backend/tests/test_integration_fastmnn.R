suppressPackageStartupMessages(library(SeuratObject))
set.seed(41)
batch <- rep(c("B","A"),120)
type <- rep(c("T","B"),each=120)
mu <- matrix(runif(500,1,8),500,240)
mu[1:60,type=="T"] <- 18
mu[61:120,type=="B"] <- 18
mu[121:180,batch=="B"] <- 15
x <- matrix(rpois(length(mu),mu),500,dimnames=list(paste0("g",1:500),paste0("c",1:240)))
obj <- CreateSeuratObject(x)
obj$batch <- batch
obj$type <- type
run <- function(a,condition="type") {
  inputs <- list(analysis=a)
  seed <- 33
  params <- list("batch-column"="batch","condition-column"=condition,neighbors=10,dims=8,features=200)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/integration-fastmnn.R",envir=environment())
  out
}
out <- run(obj)
e <- Embeddings(out$analysis[["mnn"]])
gap <- function(z,g) sqrt(sum((colMeans(z[g==g[1],])-colMeans(z[g!=g[1],]))^2))
ratio <- function(z) gap(z,batch)/gap(z,type)
print(c(ratio(t(log1p(x))),ratio(e)))
print(out$merges)
stopifnot(identical(rownames(e),colnames(x)),out$summary$n_pairs>0,
          ratio(e)<ratio(t(log1p(x)))/3,gap(e,type)>0.1,
          all(as.matrix(LayerData(out$analysis,layer="counts"))==x))
stopifnot(inherits(try(run(obj,"batch"),silent=TRUE),"try-error"))
obj$batch <- "A"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
