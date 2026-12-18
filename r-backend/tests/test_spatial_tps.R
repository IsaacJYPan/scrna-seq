suppressPackageStartupMessages(library(SeuratObject))
obj <- CreateSeuratObject(matrix(1,2,22,dimnames=list(c("X","Y"),paste0("p",1:22))))
xy <- rbind(as.matrix(expand.grid(x=0:2,y=0:2)),c(.5,.5),c(3,1))
obj$x <- c(2*xy[,1]+4,xy[,1])
obj$y <- c(3*xy[,2]-1,xy[,2])
obj$field <- rep(c("one","two"),each=11)
obj$point <- rep(c(LETTERS[1:9],"",""),2)
run <- function(a) {
  inputs <- list(analysis=a)
  params <- list("x-column"="x","y-column"="y","field-column"="field","landmark-column"="point",
                 reference="one",moving="two")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-tps.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
stopifnot(max(abs(z$distortion$area_ratio-6))<1e-9,z$summary$n_outside==1,
          z$summary$held_rmse<1e-9,z$distortion$extrapolated[11])
obj$x <- rep(xy[,1],2)
obj$y <- rep(xy[,2],2)
obj$x[5] <- 1.2
z <- run(obj)
print(z$analysis$registered_x[21:22],digits=14)
# Independent scipy.interpolate.RBFInterpolator kernel="thin_plate_spline" reference.
stopifnot(max(abs(z$analysis$registered_x[21:22]-c(.57572186,2.93243920)))<1e-8)
stopifnot(z$summary$rmse<1e-9,z$summary$held_rmse>.01)
obj$x[5] <- 4
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
obj$point[1] <- "B"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
