suppressPackageStartupMessages(library(SeuratObject))
set.seed(531)
p <- rep(c(.01,.5,.99),each=60)
x <- matrix(rpois(60*180,as.vector(50*rbind(rep(1,30)%o%p,rep(1,30)%o%(1-p)))),60,
            dimnames=list(paste0("G",1:60),paste0("c",1:180)))
a <- CreateSeuratObject(x)
a$sample_id <- "a"
run <- function(o){
  inputs <- list(analysis=o)
  params <- list("sample-column"="sample_id",rank=2L,genes=100L)
  seed <- 42L
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/programs-nmf.R",envir=environment())
  out
}
z <- run(a)
print(z$summary)
j <- which.max(cor(p,as.matrix(z$usage[-1])))+1
stopifnot(identical(z$usage$cell,colnames(x)),identical(sort(z$loadings$gene),sort(rownames(x))),
          cor(p,z$usage[[j]])>.99,abs(mean(z$usage[[j]][61:120])-.5)<.05,
          all(z$loadings$gene[order(-z$loadings[[j]])[1:20]] %in% rownames(x)[1:30]),
          max(abs(rowSums(z$usage[-1])-1))<1e-7,z$summary$relative_error<.2)
a$sample_id <- rep(1:2,90)
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
