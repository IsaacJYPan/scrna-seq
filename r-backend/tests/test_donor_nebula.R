suppressPackageStartupMessages(library(SeuratObject))
set.seed(71)
n <- 50
x <- seq(-1,1,length.out=n)
id <- sample(rep(1:n,each=40))
mu <- matrix(3,200,length(id))
mu[1:3,] <- exp(1+c(1,-1,0)%o%x[id]+matrix(rnorm(3*n,0,.16),3)[,id])
a <- CreateSeuratObject(matrix(rnbinom(length(mu),mu=mu,size=8),200,dimnames=list(paste0("G",1:200),paste0("c",seq_along(id)))))
a$donor <- paste0("D",id)
a$trait <- x[id]
a$batch <- id%%2
a$age <- rnorm(n)[id]
run <- function(o){
  inputs <- list(analysis=o)
  params <- list("sample-column"="donor","exposure-column"="trait","batch-column"="batch",
                 "covariate-column"="age","min-cells"=30,genes="G1,G2,G3",fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/donor-nebula.R",envir=environment())
  out$results
}
z <- run(a)
print(z)
counts <- LayerData(a,layer="counts")
totals <- rowsum(t(as.matrix(counts)),id)
ref <- lm(log2(totals[,"G3"]/rowSums(totals))~x+I((1:n)%%2)+a$age[match(1:n,id)])
print(coef(summary(ref))["x",])
stopifnot(all(z$convergence==1),max(abs(z$log2_slope[1:2]*log(2)-c(1,-1)))<.15,
          all(z$FDR[1:2]<.01),abs(z$log2_slope[3]-coef(ref)["x"])<.05,
          inherits(try(run(a[,id<=30]),silent=TRUE),"try-error"))
a$age <- a$trait
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
