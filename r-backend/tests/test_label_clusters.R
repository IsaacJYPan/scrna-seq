suppressPackageStartupMessages(library(SeuratObject))
x <- matrix(3,5,60,dimnames=list(paste0("g",1:5),paste0("c",1:60)))
a <- CreateSeuratObject(x)
a$cluster <- factor(rep(0:2,each=20))
run <- function(a,mapping="0=A;1=A",mode="unassigned") {
  inputs <- list(analysis=a)
  params <- list("cluster-column"="cluster","label-column"="cell_type",mapping=mapping,unmapped=mode)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/label-clusters.R",envir=environment())
  out
}
out <- run(a)
stopifnot(sum(out$analysis$cell_type=="A")==40,out$summary$cells_unmapped==20,
          sum(Idents(out$analysis)=="Unassigned")==20,sum(out$assignments$cells)==60,
          sum(run(a,mode="keep-cluster")$analysis$cell_type=="2")==20,
          inherits(try(run(out$analysis),silent=TRUE),"try-error"))
for(mapping in c("0=A;0=B","1= ","3=B")) stopifnot(inherits(try(run(a,mapping),silent=TRUE),"try-error"))
