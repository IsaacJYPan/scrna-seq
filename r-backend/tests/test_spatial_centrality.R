suppressPackageStartupMessages(library(SeuratObject))
coords <- data.frame(x=c(0,0,.8,1.8,2.8),y=c(0,.6,.3,.3,.3))
a <- CreateSeuratObject(matrix(1,3,10,dimnames=list(letters[1:3],paste0("c",1:10))))
a$x <- rep(coords$x,2)
a$y <- rep(coords$y,2)
a$field <- rep(c("one","two"),each=5)
a$type <- rep(c("A","A","B","B","C"),2)
run <- function(a,radius=1.05,mode="metadata") {
  inputs <- list(analysis=a)
  params <- list("cell-type-column"="type",coordinates=mode,"x-column"="x","y-column"="y",
                 "field-column"="field",image="",radius=radius)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-centrality.R",envir=environment())
  out$centrality
}
r <- run(a)
print(r)
stopifnot(nrow(r)==6,all(r$edges==5),all(r$degree_centrality[r$cell_type=="A"]==1/3),
          all(r$closeness_centrality[r$cell_type=="A"]==.5),
          all(r$average_clustering[r$cell_type=="A"]==1),
          all(r$average_clustering[r$cell_type=="B"]==1/6),
          all(r$average_clustering[r$cell_type=="C"]==0))
b <- a[,1:5]
b[["slide"]] <- CreateFOV(b[[]][c("x","y")],type="centroids",assay="RNA")
stopifnot(all(run(b,mode="image")$degree_centrality==r$degree_centrality[1:3]),
          inherits(try(run(a,.7),silent=TRUE),"try-error"))
a$field <- "merged"
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
