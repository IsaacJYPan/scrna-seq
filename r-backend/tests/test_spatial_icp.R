suppressPackageStartupMessages(library(SeuratObject))
set.seed(482)
n <- 120
obj <- CreateSeuratObject(matrix(1,2,2*n,dimnames=list(c("X","Y"),paste0("p",1:(2*n)))))
x <- rnorm(n,sd=4)
y <- rnorm(n)+.12*x^2
idx <- sample(n)
obj$x <- c(x,(cos(.72)*x-sin(.72)*y)[idx]+12)
obj$y <- c(y,(sin(.72)*x+cos(.72)*y)[idx]-80)
obj$field <- rep(c("one","two"),each=n)
run <- function(a) {
  inputs <- list(analysis=a)
  params <- list("x-column"="x","y-column"="y","field-column"="field",reference="one",moving="two")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-icp.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
stopifnot(z$summary$rmse<1e-9,z$summary$coverage==1,all(z$matches$nearest_reference==paste0("p",idx)),
          max(abs(z$analysis$registered_x-c(x,x[idx])))<1e-8,identical(obj$y,z$analysis$y))
obj$x <- obj$x+rnorm(2*n,sd=.01)
z <- run(obj)
print(z$summary)
stopifnot(z$summary$rmse<.03,z$summary$rmse>.001,z$summary$coverage>.9)
bad <- obj
bad$y <- bad$x
stopifnot(grepl("both axes",tryCatch(run(bad),error=conditionMessage)),
          grepl("two sections",tryCatch(run(obj[,1:120]),error=conditionMessage)))
bad$x[1] <- bad$x[2]
bad$y[1] <- bad$y[2]
stopifnot(grepl("unique",tryCatch(run(bad),error=conditionMessage)))
