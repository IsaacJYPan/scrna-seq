suppressPackageStartupMessages(library(Seurat))
set.seed(31)
t <- rep(seq(0,1,length.out=80),3)
branch <- rep(c(0,1,-1),each=80)
pc <- cbind(PC_1=t-as.numeric(branch==0),PC_2=branch*t)+matrix(rnorm(480,sd=.01),240)
x <- matrix(rpois(40*240,10),40,dimnames=list(paste0("g",1:40),paste0("c",1:240)))
x[1,] <- rpois(240,3+80*t*(branch==1))
x[2,] <- rpois(240,3+80*t*(branch== -1))
a <- CreateSeuratObject(x)
a$group <- rep(c("root","left","right"),each=80)
rownames(pc) <- colnames(a)
a[["pca"]] <- CreateDimReducObject(pc,key="PC_",assay="RNA")
run <- function(o,sling=FALSE) {
  inputs <- list(analysis=o)
  params <- list("cluster-column"="group",reduction="pca",dims=2,"start-cluster"="root",
                 "end-clusters"="left,right",knots=5,"min-cells"=10,"max-genes"=40,fdr=.05)
  seed <- 70
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  if (sling) sys.source("trusted-methods/methods/trajectory-slingshot.R",envir=environment()) else sys.source("trusted-methods/methods/trajectory-branches.R",envir=environment())
  out
}
s <- run(a,TRUE)
print(s$lineages)
stopifnot(s$summary$n_lineages==2,all(is.finite(s$analysis$slingCurveTime_1)),
          grepl("Existing",tryCatch(run(s$analysis,TRUE),error=conditionMessage)))
z <- run(s$analysis)
print(head(z$results))
idx <- match(c("g1","g2"),z$results$gene)
stopifnot(!anyNA(idx),all(z$results$FDR[idx]<.01))
b <- s$analysis
b$slingWeight_2 <- 0
stopifnot(inherits(try(run(b),silent=TRUE),"try-error"),
          grepl("Slingshot",tryCatch(run(a),error=conditionMessage)))
