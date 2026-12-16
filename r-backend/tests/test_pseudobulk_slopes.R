suppressPackageStartupMessages(library(SeuratObject))
set.seed(43)
i <- rep(1:24,each=20)
x <- rep(seq(-2,2,length.out=12),2)
test <- 1:24>12
mu <- matrix(4,300,24)
mu[1,] <- 8*2^((test-.5)*x)
mu[2,] <- 8*2^(-x*test)
mu[3,] <- 8*2^(.7*x)
a <- CreateSeuratObject(matrix(rpois(300*length(i),mu[,i]),300,
  dimnames=list(paste0("G",1:300),paste0("c",seq_along(i)))))
a$donor <- paste0("D",i)
a$trait <- x[i]
a$arm <- ifelse(test[i],"B","A")
a$batch <- i%%2
a$age <- rnorm(24)[i]
run <- function(o){
  inputs <- list(analysis=o)
  params <- list("sample-column"="donor","exposure-column"="arm","trait-column"="trait",
    "batch-column"="batch","covariate-column"="age",reference="A",test="B","min-cells"=10,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/pseudobulk-slopes.R",envir=environment())
  out$results
}
z <- run(a)
t <- z[match(paste0("G",1:3),z$gene),]
print(t)
stopifnot(max(abs(t$difference-c(1,-1,0)))<.2,all(t$FDR[1:2]<.01),t$FDR[3]>.05,
          abs(t$reference_slope[1]+.5)<.15)
bad <- a
bad$batch <- a$arm
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
bad <- a
bad$trait <- a$trait+10*test[i]
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
