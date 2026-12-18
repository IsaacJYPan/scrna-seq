suppressPackageStartupMessages(library(SeuratObject))
set.seed(9)
genes <- c("CXCL12","CXCR4","CXCL8","CXCR2","Other")
x <- matrix(0,5,120,dimnames=list(genes,paste0("c",1:120)))
x[1,1:40] <- rpois(40,30)
x[2:3,41:80] <- rpois(80,30)
x[4,81:120] <- rpois(40,30)
x[5,] <- 200
a <- CreateSeuratObject(x)
a$type <- rep(LETTERS[1:3],each=40)
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("cell-type-column"="type",species="human")
  seed <- 2
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-roles.R",envir=environment())
  out$roles
}
z <- run(a)
print(z)
stopifnot(nrow(z)==3,all(z$pathway=="CXCL"),all(z$betweenness==c(0,1,0)),
          z$outgoing[1]>0,z$incoming[1]==0,z$outgoing[3]==0,z$incoming[3]>0,
          abs(sum(z$pagerank)-1)<1e-8)
a$sample_id <- rep(1:2,60)
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
