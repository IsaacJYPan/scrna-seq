suppressPackageStartupMessages(library(SeuratObject))
set.seed(41)
xy <- expand.grid(x=1:20,y=1:20)
depth <- runif(400,.3,3)
mu <- outer(rep(4,150),depth)
mu[1:10,xy$x<=10] <- mu[1:10,xy$x<=10]*6
x <- matrix(rnbinom(length(mu),mu=mu,size=10),150,dimnames=list(paste0("G",1:150),paste0("c",1:400)))
x[150,] <- 0
a <- CreateSeuratObject(x,assay="Spatial")
a$x <- xy$x
a$y <- xy$y
a$field <- "slice"
run <- function(o) {
  inputs <- list(analysis=o)
  seed <- 92
  params <- list(assay="Spatial",coordinates="metadata","field-column"="field","x-column"="x","y-column"="y")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-spanorm.R",envir=environment())
  out
}
z <- run(a)
v <- as.matrix(LayerData(z$analysis[["SpaNorm"]],layer="data"))
bias <- cor(colMeans(v[11:149,]),depth)
contrast <- mean(v[1:10,xy$x<=10])-mean(v[1:10,xy$x>10])
print(c(bias,contrast))
stopifnot(z$summary$n_filtered==1,all(as.matrix(LayerData(z$analysis[["Spatial"]],layer="counts"))==x),
          abs(bias)<.5,contrast>1)
a$field[1] <- "other"
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
