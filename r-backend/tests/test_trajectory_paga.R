suppressPackageStartupMessages(library(SeuratObject))
set.seed(24)
x <- matrix(1,2,60,dimnames=list(c("A","B"),paste0("c",1:60)))
a <- CreateSeuratObject(x)
a$type <- rep(LETTERS[1:3],each=20)
z <- matrix(rnorm(180),60,3,dimnames=list(colnames(a),paste0("PC_",1:3)))
z[21:40,1] <- z[21:40,1]+2
z[41:60,1] <- z[41:60,1]+50
a[["pca"]] <- CreateDimReducObject(embeddings=z,assay="RNA",key="PC_")
run <- function(a) {
  inputs <- list(analysis=a)
  seed <- 1
  params <- list("cluster-column"="type",reduction="pca",dims=3,neighbors=5)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/trajectory-paga.R",envir=environment())
  out
}
p <- run(a)
print(p$edges)
d <- as.matrix(dist(z))
count <- sum(sapply(1:60,function(i) sum(a$type[order(d[i,])[2:6]]!=a$type[i])))
stopifnot(count==p$edges$observed[1],abs(p$edges$connectivity[1]-min(1,count*59/4000))<1e-10,
          sum(p$edges$forest)==1,p$summary$n_components==2,
          sum(p$groups$internal_edges)+count==300)
a$type <- rep(c("A","B","C"),20)
p <- run(a)
stopifnot(p$summary$n_components==1,sum(p$edges$forest)==2,
          all(p$edges$connectivity<=1),any(p$edges$connectivity==1))
a$type <- "A"
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
a$type <- rep(LETTERS[1:3],20)
z[2,] <- z[1,]
a[["pca"]] <- CreateDimReducObject(embeddings=z,assay="RNA",key="PC_")
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
