suppressPackageStartupMessages(library(Seurat))
set.seed(29)
x <- matrix(rpois(50*100,5),50,dimnames=list(paste0("g",1:50),paste0("c",1:100)))
x[1,51:100] <- x[2,1:50] <- 0
x[1,1:50] <- x[2,51:100] <- 14
a <- NormalizeData(CreateSeuratObject(x),verbose=FALSE)
a$type <- rep(c("A","B"),each=50)
coords <- cbind(UMAP_1=rnorm(100)+5*(a$type=="B"),UMAP_2=rnorm(100))
rownames(coords) <- colnames(a)
a[["umap"]] <- CreateDimReducObject(coords,key="UMAP_",assay="RNA")
run <- function(a,genes="g1,g2,g1,missing") {
  inputs <- list(analysis=a)
  params <- list(genes=genes,"group-column"="type","max-panels"=2,"point-size"=.3)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/gene-figures.R",envir=environment())
  out
}
out <- run(a)
tab <- out[["dotplot-data"]]
print(tab)
stopifnot(out$summary$genes_listed==3,out$summary$genes_found==2,nrow(tab)==4,
          all(tab$pct_exp==100*((tab$gene=="g1")==(tab$group=="A"))))
path <- tempfile(fileext=".pdf")
pdf(path)
for (name in c("dotplot","violin","feature","groups")) print(out[[name]])
dev.off()
stopifnot(file.size(path)>5000,inherits(try(run(a,"missing"),silent=TRUE),"try-error"))
a[["umap"]] <- NULL
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
