suppressPackageStartupMessages(library(SeuratObject))
set.seed(482)
n <- 120
obj <- CreateSeuratObject(matrix(1,2,2*n,dimnames=list(c("X","Y"),paste0("p",1:(2*n)))))
x <- rnorm(n,sd=4)
y <- rnorm(n)+.12*x^2
idx <- sample(n)
obj$x <- c(x,(x+.15*sin(y))[idx]+12)
obj$y <- c(y,(y+.3*sin(x/2))[idx]-80)
obj$field <- rep(c("one","two"),each=n)
run <- function(a) {
  inputs <- list(analysis=a)
  params <- list(width=.6,penalty=3,"x-column"="x","y-column"="y","field-column"="field",reference="one",moving="two")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-cpd.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
stopifnot(z$summary$rmse<.01,all(z$matches$jacobian>0),
          mean(z$matches$nearest_reference==paste0("p",idx))>.98,
          identical(obj$x,z$analysis$x),max(abs(z$analysis$warped_y-c(y,y[idx])))<.05)
obj$x <- obj$y
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
