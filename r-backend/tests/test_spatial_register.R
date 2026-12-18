suppressPackageStartupMessages(library(SeuratObject))
obj <- CreateSeuratObject(matrix(1,2,12,dimnames=list(c("X","Y"),paste0("p",1:12))))
x <- c(0,3,3,0,1,2)
y <- c(0,0,4,4,1,3)
obj$x <- c(x,rev(y)+12)
obj$y <- c(y,8-rev(x))
obj$field <- rep(c("one","two"),each=6)
tags <- c(LETTERS[1:4],NA,"")
obj$point <- c(tags,rev(tags))
run <- function(a,reflection="forbid") {
  inputs <- list(analysis=a)
  params <- list("x-column"="x","y-column"="y","field-column"="field","landmark-column"="point",
                 reference="one",moving="two",reflection=reflection)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-register.R",envir=environment())
  out
}
z <- run(obj)
stopifnot(z$summary$held_rmse<1e-8,all(abs(z$analysis$registered_x-c(x,rev(x)))<1e-8),
          all(abs(z$analysis$registered_y-c(y,rev(y)))<1e-8),identical(z$analysis$x,obj$x))
obj$y[7:12] <- -obj$y[7:12]
stopifnot(grepl("reflection",tryCatch(run(obj),error=conditionMessage)),run(obj,"allow")$summary$rmse<1e-8)
obj$x[12] <- obj$x[12]+.5
stopifnot(run(obj,"allow")$summary$held_rmse>.1)
obj$point[1] <- "B"
stopifnot(grepl("matched",tryCatch(run(obj),error=conditionMessage)))
