suppressPackageStartupMessages(library(SeuratObject))
set.seed(83)
x <- matrix(rpois(500*400, rep(seq(.1, 5, length.out = 500), 400)), 500,
            dimnames = list(paste0("G",1:500), paste0("C",1:400)))
for (i in c(0,200)) {
  x[1:40,i+1:90] <- x[1:40,i+1:90] + 20
  x[41:80,i+91:180] <- x[41:80,i+91:180] + 20
  x[1:80,i+181:200] <- x[1:80,i+181:200] + 10
}
for(i in c(0,200)) x[,i+181:200] <- x[,i+1:20]+x[,i+101:120]
order_ids <- as.vector(rbind(1:200,201:400))
obj <- CreateSeuratObject(x[,order_ids])
obj$capture <- rep(c("B","A"),200)
run <- function(a,method="random") {
  inputs <- list(analysis=a)
  seed <- 1
  params <- list("sample-column"="capture","expected-doublet-rate"=.1,"artificial-doublets"=method)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/doublets-scdblfinder.R",envir=environment())
  out
}
out <- run(obj)
b <- out$analysis
mixed <- colnames(b) %in% colnames(x)[rep(seq_len(200)>180,2)]
print(table(mixed,b$capture,b$scDblFinder.class))
print(table(mixed,b$scDblFinder.class))
print(out[["per-sample"]])
stopifnot(sum(b$scDblFinder.class[mixed]=="doublet")>=30,
          median(b$scDblFinder.score[mixed])>median(b$scDblFinder.score[!mixed]),
          all(with(out[["per-sample"]],singlet+doublet)==200),
          identical(colnames(obj),colnames(b)),inherits(try(run(b),silent=TRUE),"try-error"))
obj$capture[1] <- NA
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
