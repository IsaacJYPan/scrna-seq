suppressPackageStartupMessages(library(SeuratObject))
set.seed(361)
layout <- expand.grid(donor=1:10,batch=1:4)
index <- rep(1:40,each=20)
x <- matrix(rpois(800*60,5),60,dimnames=list(paste0("G",1:60),paste0("c",1:800)))
x[1,] <- rpois(800,2^((layout$donor[index]-1)%%5+1))
x[2,] <- rpois(800,3^layout$batch[index])
a <- CreateSeuratObject(x)
a$sample <- paste0("s",index)
a$donor <- paste0("d",layout$donor[index])
a$batch <- paste0("b",layout$batch[index])
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("sample-column"="sample","donor-column"="donor","batch-column"="batch","min-cells"=10)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/donor-variance.R",envir=environment())
  out
}
z <- run(a)
d <- z$results
print(head(d,2))
stopifnot(d$donor[d$gene=="G1"]>.9,d$batch[d$gene=="G2"]>.9,max(abs(rowSums(d[,-1])-1))<1e-7,nrow(d)==60)
a$batch <- a$donor
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
a$batch[1] <- "extra"
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
