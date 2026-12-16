suppressPackageStartupMessages(library(Seurat))
set.seed(29)
simulate <- function(n) {
  truth <- rep(c("A","B","C"),each=n)
  x <- matrix(rpois(600*3*n,4),600,dimnames=list(paste0("g",1:600),paste0("c",1:(3*n))))
  for (i in 1:3) x[(1:100)+(i-1)*100,truth==LETTERS[i]] <- x[(1:100)+(i-1)*100,truth==LETTERS[i]]+15
  list(x=x,truth=truth)
}
r <- simulate(10)
ref <- SummarizedExperiment::SummarizedExperiment(assays=list(logcounts=log1p(r$x)))
ref$label.main <- r$truth
ref$label.fine <- paste0(r$truth,"fine")
folder <- tempfile()
dir.create(folder)
saveRDS(ref,file.path(folder,"HumanPrimaryCellAtlasData.rds"))
q <- simulate(25)
obj <- CreateSeuratObject(q$x)
obj$group <- q$truth
run <- function(a,mode="cell",level="main") {
  # Redirect only the fixed reference directory to the synthetic test resource.
  file.path <- function(path,...) base::file.path(if(identical(path,"/opt/cairn/references")) folder else path,...)
  inputs <- list(analysis=a)
  params <- list(reference="hpca","label-level"=level,mode=mode,"cluster-column"="group","label-column"="prediction")
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/annotate-singler.R",envir=environment())
  out$analysis
}
b <- run(obj)
print(table(b$prediction,q$truth))
stopifnot(mean(b$prediction==q$truth)>.90,all(run(obj,"cluster","fine")$prediction==paste0(q$truth,"fine")),
          inherits(try(run(b),silent=TRUE),"try-error"),inherits(try(run(obj[1:450,]),silent=TRUE),"try-error"))
