suppressPackageStartupMessages(library(Seurat))
set.seed(32)
xy <- expand.grid(x=1:20,y=1:15)
x <- matrix(rpois(300*300,6),300,dimnames=list(paste0("g",1:300),paste0("s",1:300)))
x[1:30,xy$x<=10] <- x[1:30,xy$x<=10]*4
x[31:60,xy$x>10] <- x[31:60,xy$x>10]*4
a <- CreateSeuratObject(x,assay="Spatial")
rownames(xy) <- colnames(a)
a[["slide"]] <- CreateFOV(xy,type="centroids",assay="Spatial")
a <- RunPCA(ScaleData(FindVariableFeatures(NormalizeData(a,verbose=FALSE),verbose=FALSE),verbose=FALSE),npcs=8,verbose=FALSE)
run <- function(a,dims=5,k=2) {
  inputs <- list(analysis=a)
  params <- list(reduction="pca",dims=dims,domains=k)
  seed <- 53
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-mclust.R",envir=environment())
  out
}
z <- run(a)
tab <- table(z$analysis$mixture_domain,xy$x>10)
print(tab)
stopifnot(sum(apply(tab,1,max))>=295,sum(z$centers$n)==300,z$summary$mean_uncertainty<.1,
          all(z$assignments$location==colnames(a)),identical(run(a)$assignments,z$assignments),
          grepl("dimensions",tryCatch(run(a,9),error=conditionMessage)))
a[["slide"]] <- NULL
stopifnot(grepl("single section",tryCatch(run(a),error=conditionMessage)))
