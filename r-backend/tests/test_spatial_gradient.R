suppressPackageStartupMessages(library(SeuratObject))
obj <- CreateSeuratObject(matrix(1,2,10,dimnames=list(c("X","Y"),paste0("c",1:10))))
obj$x <- rep(c(0,1,2,8,11),2)
obj$y <- 0
obj$field <- rep(c("A","B"),each=5)
obj$label <- c("a","q","q","q","a","q","q","q","q","a")
obj$score <- c(NA,1,2,3,NA,0,1,2,3,NA)
run <- function(a, mode="metadata") {
  inputs <- list(analysis=a)
  params <- list(coordinates=mode,image="","cell-type-column"="label","x-column"="x","y-column"="y",
                 "field-column"="field",anchor="a",query="q","value-column"="score")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-gradient.R",envir=environment())
  out
}
z <- run(obj)
print(z$fields)
stopifnot(identical(z$observations$distance,c(1,2,3,11,10,9,3)),
          all(abs(z$fields$spearman-c(1,-1))<1e-8))
first <- obj[,1:5]
first[["fov"]] <- CreateFOV(first[[]][c("x","y")], type = "centroids", assay = "RNA")
stopifnot(identical(run(first,"image")$observations$distance,c(1,2,3)))
obj$score <- 1
stopifnot(run(obj)$summary$n_estimable==0,
          grepl("anchors",tryCatch(run(obj[,1:9]),error=conditionMessage)))
obj$x[2] <- 0
stopifnot(grepl("Duplicate",tryCatch(run(obj),error=conditionMessage)))
