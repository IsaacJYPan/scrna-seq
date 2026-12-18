suppressPackageStartupMessages(library(SeuratObject))
set.seed(101)
id <- rep(1:16, each = 25)
group <- as.integer(id > 8)
age <- rep(c(1,4,2,3),each=25,times=4)
batch <- id %% 2
x <- matrix(rpois(400*200, 15),200,dimnames=list(paste0("g",1:200),paste0("c",1:400)))
x[1,] <- rpois(400,20*2^(2*group+.5*age+batch))
x[2,] <- rpois(400,20*2^(.3*group))
x[3,] <- rpois(400,20*2^(-1.5*age+batch))
obj <- CreateSeuratObject(x)
obj$id <- id
obj$arm <- group
obj$age <- age
obj$batch <- batch
run <- function(a, continuous=FALSE) {
  inputs <- list(analysis=a)
  params <- list("sample-column"="id","batch-column"="batch","min-cells"=10,threshold=.75,fdr=.05,
    design=if (continuous) "continuous" else "groups", reference="0", test="1",
    "exposure-column"=if (continuous) "age" else "arm","covariate-column"=if (continuous) "arm" else "age")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/pseudobulk-treat.R",envir=environment())
  out$results
}
r <- run(obj)
s <- run(obj,TRUE)
print(r[r$gene %in% c("g1","g2"),])
stopifnot(all(c("g1","g2") %in% r$gene), "g3" %in% s$gene)
stopifnot(abs(r$logFC[r$gene=="g1"]-2)<.1, r$adj.P.Val[r$gene=="g1"]<.01,
          r$adj.P.Val[r$gene=="g2"]>.5, abs(s$logFC[s$gene=="g3"]+1.5)<.2,
          s$adj.P.Val[s$gene=="g3"]<.01)
obj$batch <- group
stopifnot(grepl("Confounded",tryCatch(run(obj),error=conditionMessage)))
obj$age[1] <- 9
stopifnot(grepl("Conflicting",tryCatch(run(obj),error=conditionMessage)))
