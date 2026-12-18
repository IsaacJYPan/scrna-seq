suppressPackageStartupMessages(library(SeuratObject))
xy <- expand.grid(x=0:6,y=0:2)
x <- matrix(1:42,2,dimnames=list(c("a","b"),paste0("bin",1:21)))
a <- CreateSeuratObject(x,assay="Spatial.002um")
a$col <- xy$x
a$row <- xy$y
a$field <- "one"
a$id <- ifelse(xy$y==1 & xy$x==1,1,ifelse(xy$y==1 & xy$x==5,2,0))
run <- function(obj,r=2) {
  inputs <- list(analysis=obj)
  params <- list(assay="Spatial.002um",column="col",row="row",section="field",segment="id",radius=r)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/visium-hd-segments.R",envir=environment())
  out
}
z <- run(a)
print(z$summary)
stopifnot(all(z$segments$bins==9),all(z$segments$x==c(2,10)),all(z$segments$y==2),
          z$summary$n_ambiguous==1,z$summary$n_unassigned==3,
          z$summary$unassigned_umi==sum(x[,xy$x==3]),
          all(LayerData(z$analysis,layer="counts")[,1]==rowSums(x[,xy$x<3])),
          run(a,0)$summary$n_bins==2,run(a,1)$summary$n_bins==10)
a$field[1] <- "two"
stopifnot(grepl("One section",tryCatch(run(a),error=conditionMessage)))
a$field <- "one"
a$id[1] <- -1
stopifnot(grepl("segment IDs",tryCatch(run(a),error=conditionMessage)))

# The aggregated centroids are a valid input to single-field SPARK-X.
set.seed(53)
xy <- expand.grid(x=0:39,y=0:39)
x <- matrix(rpois(1600*20,3),20,dimnames=list(paste0("g",1:20),paste0("bin",1:1600)))
x[1,] <- x[1,]+xy$x
a <- CreateSeuratObject(x,assay="Spatial.002um")
a$col <- xy$x
a$row <- xy$y
a$field <- "one"
a$id <- (xy$x %/% 2)+20*(xy$y %/% 2)+1
inputs <- list(analysis=run(a,0)$analysis)
params <- list(assay="Spatial",coordinates="metadata","x-column"="x","y-column"="y",
               "field-column"="field","min-spots"=10,fdr=.05)
out <- list()
write_output <- function(name,value) out[[name]] <<- value
sys.source("trusted-methods/methods/spatial-sparkx.R",envir=environment())
stopifnot(out$summary$n_spots==400,out$results$gene[1]=="g1",out$results$by_fdr[1]<.01)
