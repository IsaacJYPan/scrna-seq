suppressPackageStartupMessages(library(Seurat))
set.seed(92)
xy <- expand.grid(x=1:20,y=1:20)
x <- matrix(rpois(50*400,4),50,dimnames=list(paste0("g",1:50),paste0("s",1:400)))
x[1,] <- x[1,]+xy$x
x[2,] <- x[2,]+20*((xy$x-10)^2+(xy$y-10)^2<25)
x[50,] <- 5
obj <- CreateSeuratObject(x,assay="Spatial")
obj$x <- xy$x
obj$y <- xy$y
obj <- NormalizeData(obj,verbose=FALSE)
VariableFeatures(obj) <- rownames(obj)
obj <- ScaleData(obj,verbose=FALSE)
obj[["fov"]] <- CreateFOV(obj[[]][c("x","y")],type="centroids",assay="Spatial")
run <- function(a) {
  inputs <- list(analysis=a)
  params <- list(features=50,top=2)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-svg.R",envir=environment())
  out
}
out <- run(obj)
print(head(out$results))
stopifnot(setequal(out$results$gene[1:2],c("g1","g2")),all(out$results$fdr[1:2]<.01))
pos <- as.matrix(obj[[]][c("x","y")])
w <- 1/as.matrix(dist(pos))^2
diag(w) <- 0
w <- w/rowSums(w)
z <- as.numeric(LayerData(obj,layer="data")["g1",])
z <- z-mean(z)
stopifnot(abs(drop(crossprod(z,w%*%z))/sum(z^2)-out$results$morans_i[1])<1e-8,
          "MoransI_observed" %in% names(out$analysis[["Spatial"]][[]]))
obj[["fov"]] <- NULL
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
# VisiumV2 uses scaled image coordinates. Uniform rescaling preserves Moran's I.
fov <- CreateFOV(obj[[]][c("x","y")],type="centroids",radius=.3,assay="Spatial",key="slice1_")
obj[["slice1"]] <- new("VisiumV2",boundaries=fov@boundaries,molecules=fov@molecules,assay="Spatial",
                       key="slice1_",image=array(1,c(24L,24L,3L)),scale.factors=scalefactors(.3,.3,1,1))
slide <- run(obj)
stopifnot(isTRUE(all.equal(slide$results,out$results)))
path <- tempfile(fileext=".pdf")
pdf(path)
print(slide$figure)
dev.off()
stopifnot(file.size(path)>1000)
