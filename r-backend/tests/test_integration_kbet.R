suppressPackageStartupMessages(library(SeuratObject))
set.seed(2)
n <- 800
obj <- CreateSeuratObject(matrix(1,2,n,dimnames=list(c("X","Y"),paste0("c",1:n))))
obj$type <- rep(c("A","B"),each=n/2)
obj$batch <- rep(c("1","2"),n/2)
z <- matrix(rnorm(5*n),n,dimnames=list(colnames(obj),paste0("PC_",1:5)))
z[obj$type=="B" & obj$batch=="2",1] <- z[obj$type=="B" & obj$batch=="2",1]+20
obj[["pca"]] <- CreateDimReducObject(embeddings=z,assay="RNA",key="PC_")
run <- function(a) {
  inputs <- list(analysis=a)
  seed <- 99
  params <- list("batch-column"="batch","label-column"="type",reduction="pca",dims=5,neighbors=40,repeats=20)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/integration-kbet.R",envir=environment())
  out
}
z <- run(obj)
print(z$groups)
stopifnot(z$groups$rejection[1]<.15,z$groups$rejection[2]>.95,
          all(z$groups$shuffled<.15),identical(run(obj)$groups,z$groups))
obj$batch[obj$type=="B"] <- "1"
stopifnot(grepl("expected counts",tryCatch(run(obj),error=conditionMessage)))
