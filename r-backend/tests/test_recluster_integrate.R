suppressPackageStartupMessages(library(Seurat))
set.seed(11)
batch <- rep(c("A","B"),each=300)
type <- rep(c(1,2,3),200)
mu <- matrix(runif(800,1,6),800,600)
for(i in 1:3) mu[1:50+(i-1)*50,type==i] <- 20
mu[151:170,batch=="B"] <- 9
x <- matrix(rnbinom(length(mu),mu=mu,size=6),800,dimnames=list(paste0("g",1:800),paste0("c",1:600)))
a <- CreateSeuratObject(x)
a$batch <- batch
run <- function(a,method) {
  inputs <- list(analysis=a)
  params <- list(integration=method,"batch-column"="batch","variable-features"=500,dims=10,resolution=.3)
  seed <- 11
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/recluster-integrate.R",envir=environment())
  out
}
for (mode in c("none","Harmony","CCA","RPCA")) {
  print(mode)
  out <- run(a,mode)
  b <- out$analysis
  tab <- table(b$seurat_clusters,type)
  print(tab)
  stopifnot(nrow(tab)>=3,sum(apply(tab,1,max))>570,
            all(is.finite(Embeddings(b,out$summary$reduction))),nrow(Embeddings(b,"umap"))==600,
            all(as.matrix(LayerData(b,layer="counts"))==x))
}
a$batch <- "one"
stopifnot(inherits(try(run(a,"CCA"),silent=TRUE),"try-error"))
a$batch[1] <- NA
stopifnot(inherits(try(run(a,"Harmony"),silent=TRUE),"try-error"))
