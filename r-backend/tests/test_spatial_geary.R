suppressPackageStartupMessages(library(SeuratObject))
xy <- expand.grid(x=1:10,y=1:10)
signal <- ifelse(xy$x<=5,20,1)
x <- rbind(CXCL12=signal,CXCR4=signal,reverse=21-signal,background=79-signal)
colnames(x) <- paste0("c",1:100)
a <- CreateSeuratObject(x,assay="Spatial")
a$field <- "one"
a$x <- xy$x
a$y <- xy$y
run <- function(o,partner="CXCR4",radius=1.01,mode="metadata") {
  inputs <- list(analysis=o)
  seed <- 95
  params <- list(assay="Spatial",coordinates=mode,"field-column"="field","x-column"="x","y-column"="y",
                 image="",gene=partner,radius=radius,permutations=999)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-geary.R",envir=environment())
  out$fields
}
z <- run(a)
print(z)
# Ten cross-boundary edges. Two at the perimeter have degree 3, eight have degree 4.
expected <- (4/3+16/4)*99/(2*100*25)
a[["fov"]] <- CreateFOV(a[[]][c("x","y")],type="centroids",assay="Spatial")
stopifnot(z$edges==180,abs(z$geary_c-expected)<1e-12,z$p_value==.001,
          identical(run(a,mode="image")[-1],z[-1]),
          inherits(try(run(a,"absent"),silent=TRUE),"try-error"),
          inherits(try(run(a,radius=.5),silent=TRUE),"try-error"))
a$field <- ifelse(xy$y>5,"two","one")
stopifnot(all(run(a)$edges==85),nrow(run(a))==2)
a$x[2] <- a$x[1]
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
