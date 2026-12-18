suppressPackageStartupMessages(library(SeuratObject))
x <- rbind(A=rep(c(1,0),each=50),B=rep(c(0,1),each=50),C=1,D=0)
run <- function(query,ref=x) {
  mat <- cbind(ref,query)
  colnames(mat) <- paste0("c",seq_len(ncol(mat)))
  obj <- CreateSeuratObject(mat)
  obj$role <- rep(c("reference","query"),c(ncol(ref),ncol(query)))
  inputs <- list(analysis=obj)
  params <- list("min-positive"=10,top=10)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/xenium-marker-purity.R",envir=environment())
  out
}
clean <- run(x)
y <- x
y[2,1:10] <- 2
z <- run(y)
print(z$pairs)
print(z$summary)
stopifnot(clean$summary$purity==1,z$summary$n_genes==3,z$summary$n_pairs==2,
          abs(z$summary$purity-(1-mean(c(10/50,10/60))))<1e-10,
          z$pairs$conditioning[1]=="A",z$pairs$query[1]==.2,
          grepl("negative marker",tryCatch(run(x+1,x+1),error=conditionMessage)),
          grepl("50 cells",tryCatch(run(x[,1:20]),error=conditionMessage)))
