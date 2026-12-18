suppressPackageStartupMessages(library(SeuratObject))
set.seed(9)
xy <- matrix(runif(240),120,2)
x <- matrix(rpois(12000,2),100,120,dimnames=list(c("MT-CO1",paste0("G",2:100)),paste0("cell",1:120)))
x[,1] <- 0
x[2,1] <- 1
x[1,2] <- 200
a <- CreateSeuratObject(x,assay="Spatial")
a$x <- xy[,1]
a$y <- xy[,2]
a$field <- rep(c("a","b"),each=60)
run <- function(o) {
  inputs <- list(analysis=o)
  seed <- 17
  params <- list(assay="Spatial",coordinates="metadata","x-column"="x","y-column"="y","field-column"="field",
                 neighbors=36,cutoff=3)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-spotsweeper.R",envir=environment())
  out
}
z <- run(a)
print(z$summary)
d <- as.matrix(dist(xy[1:60,]))
observed <- log1p(colSums(x))
expected <- sapply(1:60,function(i) {
  v <- observed[order(d[i,])[1:37]]
  .6745*(v[1]-median(v))/(1.4826*median(abs(v-median(v))))
})
stopifnot(all(z$spots$flag[1:2]),max(abs(z$spots$depth_z[1:60]-expected))<1e-10,
          z$spots$mito_z[2]>3,z$summary$n_fields==2)
z <- run(a[-1,])
stopifnot(z$summary$n_mito==0,!"mito_z" %in% names(z$spots))
a$x[2] <- a$x[1]
a$y[2] <- a$y[1]
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
b <- CreateSeuratObject(x*0+1,assay="Spatial")
b$x <- xy[,1]
b$y <- xy[,2]
b$field <- "flat"
flat <- run(b)
stopifnot(flat$summary$n_flat==120,flat$summary$n_flagged==0)
