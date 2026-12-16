suppressPackageStartupMessages(library(SeuratObject))
set.seed(101)
id <- rep(1:16, each = 25)
group <- as.integer(id > 8)
age <- rep(c(1,4,2,3),each=25,times=4)
batch <- id %% 2
x <- matrix(rnbinom(400*200, size=4, mu=runif(200,1,50)),200,dimnames=list(paste0("g",1:200),paste0("c",1:400)))
x[1,] <- rpois(400,20*2^(2*group+.5*age+batch))
x[2,] <- rpois(400,20*2^(.3*group))
x[3,] <- rpois(400,20*2^(-1.5*age+batch))
obj <- CreateSeuratObject(x)
obj$id <- id
obj$arm <- group
obj$age <- age
obj$batch <- batch
obj$donor <- (id-1)%%8+1
obj$type <- ifelse(id==16,"rare","main")
run <- function(a,paired=TRUE) {
  inputs <- list(analysis=a)
  params <- list("cell-type-column"="type","sample-column"="id","condition-column"="arm",
                 "donor-column"=if(paired) "donor" else "",reference="0",test="1",
                 "min-cells"=10,"min-samples"=3,fdr=.05,"rows-per-type"=10)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/pseudobulk-de.R",envir=environment())
  out
}
for (paired in c(TRUE,FALSE)) {
  out <- run(obj,paired)
  print(out$overview)
  hit <- subset(out[["full-results"]],gene=="g1")
  print(hit)
  stopifnot(nrow(hit)==1,hit$logFC>1.5,hit$FDR<.01,out$summary$cell_types_skipped==1)
  if (paired) stopifnot(hit$donors_paired==7,hit$donors_up==7)
  expr <- out[["sample-expression"]]
  stopifnot(nrow(expr)==if(paired) 140 else 150,all(expr$cells==25),all((as.numeric(expr$sample)>8)==(expr$condition=="1")))
}
bad <- obj
bad$donor <- "one"
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
bad <- obj
bad$arm[1] <- NA
stopifnot(inherits(try(run(bad),silent=TRUE),"try-error"))
