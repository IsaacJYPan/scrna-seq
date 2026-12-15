suppressPackageStartupMessages(library(SeuratObject))
set.seed(92)
xy <- expand.grid(x=1:20,y=1:20)
x <- matrix(rpois(50*400,4),50,dimnames=list(paste0("g",1:50),paste0("s",1:400)))
x[1,] <- x[1,]+xy$x
x[2,] <- x[2,]+20*((xy$x-10)^2+(xy$y-10)^2<25)
x[50,] <- 5
obj <- CreateSeuratObject(x,assay="Spatial")
obj$x <- xy$x
obj$y <- xy$y
obj$field <- "one"
run <- function(a,mode="metadata") {
  inputs <- list(analysis=a)
  params <- list(assay="Spatial",coordinates=mode,"x-column"="x","y-column"="y","field-column"="field",
                 image="","min-spots"=10,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-sparkx.R",envir=environment())
  out$results
}
r <- run(obj)
print(head(r))
stopifnot(nrow(r)==49,setequal(r$gene[1:2],c("g1","g2")),all(r$by_fdr[1:2]<.01),
          isTRUE(all.equal(r$by_fdr,p.adjust(r$p_value,"BY"))))
obj[["fov"]] <- CreateFOV(obj[[]][c("x","y")],type="centroids",assay="Spatial")
stopifnot(isTRUE(all.equal(r,run(obj,"image"))))
obj$field[1] <- "two"
stopifnot(grepl("one field",tryCatch(run(obj),error=conditionMessage)))
obj$field <- "one"
obj$y <- obj$x
stopifnot(grepl("noncollinear",tryCatch(run(obj),error=conditionMessage)))
