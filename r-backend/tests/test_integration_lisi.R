suppressPackageStartupMessages(library(SeuratObject))
set.seed(75)
obj <- CreateSeuratObject(matrix(1,2,400,dimnames=list(c("A","B"),paste0("c",1:400))))
obj$type <- rep(c("A","B"),each=200)
obj$batch <- rep(c("a","b"),200)
pc <- cbind(PC_1 = 8*(obj$type=="A")+rnorm(400,sd=.15),PC_2=rnorm(400,sd=.15))
rownames(pc) <- colnames(obj)
run <- function(o,x,perplexity=20) {
  o[["pca"]] <- CreateDimReducObject(x,key="PC_",assay="RNA")
  inputs <- list(analysis=o)
  params <- list(reduction="pca",dims=2,"batch-column"="batch","label-column"="type",perplexity=perplexity)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/integration-lisi.R",envir=environment())
  out
}
m <- run(obj,pc)
print(m$summary)
pc[,2] <- pc[,2]+8*(obj$batch=="a")
s <- run(obj,pc)
stopifnot(m$summary$median_ilisi>1.8, abs(m$summary$median_clisi-1)<1e-5,
          abs(s$summary$median_ilisi-1)<1e-5,identical(m$scores$cell,colnames(obj)),
          grepl("perplexity",tryCatch(run(obj,pc,150),error=conditionMessage)))
obj$batch <- obj$type
stopifnot(grepl("spans",tryCatch(run(obj,pc),error=conditionMessage)))
