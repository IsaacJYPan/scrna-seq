suppressPackageStartupMessages(library(Seurat))
set.seed(33)
x <- matrix(rpois(4000,5),20,dimnames=list(paste0("g",1:20),paste0("c",1:200)))
a <- CreateSeuratObject(x)
a$type <- rep(c("A","B"),each=100)
coords <- data.frame(x=rnorm(200)+20*(a$type=="B"),y=rnorm(200),row.names=colnames(a))
a[["fov"]] <- CreateFOV(coords,type="centroids",assay="RNA")
run <- function(a,k=10,mode="image") {
  inputs <- list(analysis=a)
  seed <- 4
  params <- list(coordinates=mode,"cell-type-column"="type",fov="",niches=2,neighbors=k)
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
a$type <- rep(c("A","B"),each=100)
a$field <- rep(c("one","two"),each=100)
a$x <- rep(coords$x[1:100],2)
a$y <- rep(coords$y[1:100],2)
joint <- run(a,mode="metadata")
b <- joint$analysis
print(joint$composition)
stopifnot(joint$summary$smallest_niche==100,all(b$nCount_niche==10),
          all(as.matrix(LayerData(b[["niche"]],layer="counts"))["A",]==10*(a$type=="A")),
          identical(DefaultAssay(b),"RNA"),inherits(joint$figure,"ggplot"))
a$x[2] <- a$x[1]
a$y[2] <- a$y[1]
stopifnot(inherits(try(run(a,mode="metadata"),silent=TRUE),"try-error"))
# Repeat identical geometry in both fields, swapping the two spatial domains.
a$x <- rep(c(1:50,101:150),2)
a$y <- rep(seq_len(100)%%3,2)
a$type <- rep(c("A","B","B","A"),each=50)
j <- run(a,mode="metadata")$analysis
stopifnot(all(table(j$field,j$niches)==50),sum(table(j$type,j$niches)>0)==2)
