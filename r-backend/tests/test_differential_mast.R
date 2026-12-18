suppressPackageStartupMessages(library(SeuratObject))
set.seed(94)
donor <- rep(1:16,each=80)
arm <- as.integer(donor>8)
x <- matrix(rpois(300*1280,1.5),300,dimnames=list(paste0("g",1:300),paste0("c",1:1280)))
u <- rep(rep(c(-.4,.1,.5,-.2),4),each=80)
p <- plogis(-1.4+2.8*arm+u)
x[1,] <- rbinom(1280,1,p)*(1+rpois(1280,10*exp(u)))
x[2,] <- rbinom(1280,1,plogis(u))*(1+rpois(1280,6*exp(u)*4^arm))
obj <- CreateSeuratObject(x)
obj$sample <- paste0("s",donor)
obj$donor <- donor
obj$arm <- arm
run <- function(a,genes="g1,g2",reverse=FALSE) {
  inputs <- list(analysis=a)
  params <- list("sample-column"="sample","condition-column"="arm","donor-column"="donor",
                 reference=if(reverse) "1" else "0",test=if(reverse) "0" else "1",genes=genes)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/differential-mast.R",envir=environment())
  out$results
}
stopifnot(run(obj,"g1")$log_odds_detection>2)
bad <- obj
bad$arm[1] <- 1
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
r <- run(obj)
print(r)
stopifnot(all(r$FDR<.01),r$log_odds_detection[r$gene=="g1"]>2,
          r$positive_log2_change[r$gene=="g2"]>1.3)
rev <- run(obj,reverse=TRUE)
stopifnot(max(abs(r$positive_log2_change+rev$positive_log2_change[match(r$gene,rev$gene)]))<.01)
stopifnot(inherits(try(run(obj[,donor>6]),silent=TRUE),"try-error"))
obj$donor <- 1
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
