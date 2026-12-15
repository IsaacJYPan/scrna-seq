suppressPackageStartupMessages(library(Seurat))
set.seed(5)
x <- matrix(rnbinom(4000, mu=4, size=3), 4, dimnames=list(paste0("tag",1:4),paste0("cell",1:1000)))
truth <- rep(1:4, each=200)
x[cbind(truth,1:800)] <- rpois(800,300)
x[1:2,801:900] <- rpois(200,300)
obj <- CreateSeuratObject(x+1)
obj[["HTO"]] <- CreateAssay5Object(counts=x)
run <- function(a) {
  inputs <- list(analysis=a)
  seed <- 123
  params <- list(assay="HTO",quantile=.99)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/demultiplex-hto.R",envir=environment())
  out
}
out <- run(obj)
print(out$summary)
a <- out$analysis
stopifnot(sum(a$hash_tag[1:800] == paste0("tag",truth),na.rm=TRUE)>720,
          sum(a$hash_class[801:900]=="Doublet")>90,
          sum(a$hash_class[901:1000]=="Negative")>80,
          sum(out$tags$singlets)==out$summary$n_singlets,
          identical(Idents(a),Idents(obj)), grepl("Existing",tryCatch(run(a),error=conditionMessage)))
