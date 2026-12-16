suppressPackageStartupMessages(library(Seurat))
set.seed(33)
x <- matrix(rpois(4000,5),20,dimnames=list(paste0("g",1:20),paste0("c",1:200)))
a <- CreateSeuratObject(x)
a$type <- rep(c("A","B"),each=100)
coords <- data.frame(x=rnorm(200)+20*(a$type=="B"),y=rnorm(200),row.names=colnames(a))
a[["fov"]] <- CreateFOV(coords,type="centroids",assay="RNA")
run <- function(a,k=10) {
  inputs <- list(analysis=a)
  seed <- 4
  params <- list("cell-type-column"="type",fov="",niches=2,neighbors=k)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-niches.R",envir=environment())
  out
}
out <- run(a)
print(out$composition)
b <- out$analysis
stopifnot(DefaultAssay(b)=="RNA",all(b$nCount_niche==10),out$summary$smallest_niche==100,
          sum(table(b$niches,b$type)>0)==2, inherits(try(run(b),silent=TRUE),"try-error"),
          inherits(try(run(a,200),silent=TRUE),"try-error"))
a$type[1] <- NA
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
