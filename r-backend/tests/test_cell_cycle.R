suppressPackageStartupMessages(library(Seurat))
set.seed(411)
s <- cc.genes.updated.2019$s.genes
g <- cc.genes.updated.2019$g2m.genes
genes <- c(s,g,paste0("other",1:3000))
x <- matrix(rpois(length(genes)*150,rep(runif(length(genes),1,12),150)),length(genes),
            dimnames=list(genes,paste0("c",1:150)))
x[c(s,g),] <- rpois(length(c(s,g))*150,1)
x[s,1:50] <- x[s,1:50]+16
x[g,51:100] <- x[g,51:100]+16
obj <- NormalizeData(CreateSeuratObject(x),verbose=FALSE)
VariableFeatures(obj) <- genes[1:300]
run <- function(a,regression="none",species="human") {
  seed <- 19
  params <- list(species=species,regress=regression,dims=8,resolution=.5)
  inputs <- list(analysis=a)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/cell-cycle.R",envir=environment())
  out
}
score <- run(obj)
truth <- rep(c("S","G2M","G1"),each=50)
print(table(truth,score$analysis$Phase))
stopifnot(mean(score$analysis$Phase==truth)>.95,identical(Idents(obj),Idents(score$analysis)),
          inherits(try(run(obj,species="mouse"),silent=TRUE),"try-error"))
for (mode in c("difference","all-phases")) {
  a <- run(obj,mode)$analysis
  z <- LayerData(a,layer="scale.data")
  nuisance <- if (mode=="difference") a$CC.Difference else cbind(a$S.Score,a$G2M.Score)
  stopifnot(max(abs(cor(t(z),nuisance)))<1e-5,ncol(Embeddings(a,"pca"))==8,
            nrow(Embeddings(a,"umap"))==150,sum(table(a$seurat_clusters))==150)
}
