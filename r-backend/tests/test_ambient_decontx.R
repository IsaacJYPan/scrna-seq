suppressPackageStartupMessages(library(Seurat))
sim <- celda::simulateContamination(C=300,G=150,K=3,seed=31)
x <- sim$observedCounts
rownames(x) <- paste0("g",1:nrow(x))
a <- CreateSeuratObject(x)
a$type <- paste0("t",sim$z)
a$capture <- rep(c("A","B"),150)
run <- function(a,mode="new-assay",batch="") {
  inputs <- list(analysis=a)
  params <- list("cluster-column"="type","batch-column"=batch,apply=mode,"max-iterations"=100)
  seed <- 42
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/ambient-decontx.R",envir=environment())
  out$analysis
}
for (replace in c(FALSE,TRUE)) {
  b <- if (replace) run(a,"replace-counts","capture") else run(a)
  clean <- LayerData(b[[if (replace) "RNA" else "decontX"]],layer="counts")
  raw <- LayerData(b[[if (replace) "RNA_original" else "RNA"]],layer="counts")
  rho <- cor(b$decontX_contamination,sim$contamination)
  print(rho)
  stopifnot(rho>.8,all(as.matrix(raw)==x),sum(clean)<sum(x),
            sum(abs(as.matrix(clean)-sim$nativeCounts))<sum(abs(x-sim$nativeCounts)))
}
stopifnot(inherits(try(run(b),silent=TRUE),"try-error"))
a$type <- "one"
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
