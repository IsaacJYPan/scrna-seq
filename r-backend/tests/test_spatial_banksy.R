suppressPackageStartupMessages(library(Seurat))
set.seed(32)
xy <- expand.grid(x=1:20,y=1:15)
x <- matrix(rpois(300*300,6),300,dimnames=list(paste0("g",1:300),paste0("s",1:300)))
x[1:30,xy$x<=10] <- x[1:30,xy$x<=10]*4
x[31:60,xy$x>10] <- x[31:60,xy$x>10]*4
a <- CreateSeuratObject(x,assay="Spatial")
rownames(xy) <- colnames(a)
a[["slide"]] <- CreateFOV(xy,type="centroids",assay="Spatial")
run <- function(a,k=10) {
  inputs <- list(analysis=a)
  params <- list(lambda=.8,"k-geom"=k,dims=6,resolution=.15)
  out <- list()
  seed <- 41
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-banksy.R",envir=environment())
  out
}
out <- run(a)
b <- out$analysis
tab <- table(b$banksy_cluster,xy$x>10)
print(tab)
stopifnot(nrow(tab)>=2,sum(apply(tab,1,max))>=290,DefaultAssay(b)=="Spatial",
          nrow(Embeddings(b,"pca.banksy"))==300,all(as.matrix(LayerData(b,layer="counts"))==x))
stopifnot(inherits(try(run(b),silent=TRUE),"try-error"),inherits(try(run(a,300),silent=TRUE),"try-error"))
a[["slide"]] <- NULL
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
