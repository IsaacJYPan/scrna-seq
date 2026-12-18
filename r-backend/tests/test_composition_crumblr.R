suppressPackageStartupMessages(library(SeuratObject))
set.seed(27)
n <- 20
counts <- matrix(rpois(n*8,60),n)
counts[11:20,1] <- counts[11:20,1]*5
counts[1,8] <- 0
id <- rep(1:n,rowSums(counts))
types <- rep(rep(LETTERS[1:8],n),t(counts))
x <- matrix(1,2,length(id),dimnames=list(c("A","B"),paste0("c",seq_along(id))))
obj <- CreateSeuratObject(x)
obj$type <- types
obj$sample <- paste0("s",id)
obj$donor <- paste0("d",(id-1)%%10)
obj$arm <- ifelse(id<=10,"pre","post")
run <- function(a,design="paired") {
  inputs <- list(analysis=a)
  params <- list("cluster-column"="type","condition-column"="arm","donor-column"="donor",
                 "sample-column"="sample",reference="pre",test="post",design=design,fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/composition-crumblr.R",envir=environment())
  out
}
z <- run(obj)
print(z$results[1,])
v <- log(counts+.5)
stopifnot(max(abs(z$observations$clr-as.vector(t(v-rowMeans(v)))))<1e-10,
          z$results$clr_difference[1]>1,z$results$fdr[1]<1e-5,
          inherits(try(run(obj,"independent"),silent=TRUE),"try-error"),
          inherits(try(run(obj[,id!=2]),silent=TRUE),"try-error"))
obj$donor <- obj$sample
s <- run(obj,"independent")
print(s$results[1,])
stopifnot(s$results$clr_difference[1]>1,s$results$fdr[1]<1e-5)
