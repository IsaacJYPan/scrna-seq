suppressPackageStartupMessages(library(SeuratObject))
set.seed(713)
n <- 20
id <- rep(1:n,each=25)
mu <- matrix(rep(runif(600,2,20),n),600)
mu[1:15,11:20] <- mu[1:15,11:20]*4
mu[,4] <- mu[,4]*exp(rnorm(600,0,1))
counts <- matrix(rnbinom(600*length(id),mu=mu[,id],size=4),600,
                 dimnames=list(paste0("g",1:600),paste0("c",seq_along(id))))
obj <- CreateSeuratObject(counts)
obj$donor <- id
obj$group <- ifelse(id>10,"late","early")
obj$age <- sample(31:50)[id]
obj$batch <- rep(c("A","B"),10)[id]
run <- function(o,rev=FALSE,mode="groups") {
  inputs <- list(analysis=o)
  arms <- if (rev) c("late","early") else c("early","late")
  params <- list("sample-column"="donor","exposure-column"=if(mode=="groups") "group" else "age",
    "batch-column"="batch","covariate-column"=if(mode=="groups") "age" else "",
    "min-cells"=10,design=mode,reference=arms[1],test=arms[2],fdr=.05)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/pseudobulk-quality-weights.R",envir=environment())
  out
}
z <- run(obj)
print(z$samples$quality_weight)
r <- z$results
i <- match(paste0("g",1:15),r$gene)
print(range(r$logFC[i]))
stopifnot(which.min(z$samples$quality_weight)==4,z$samples$quality_weight[4]<.1,
          all(r$adj.P.Val[i]<.001),all(r$CI.L[i]>1),abs(median(r$logFC[i])-2)<.2,
          run(obj,mode="continuous")$summary$n_samples==20)
s <- run(obj,TRUE)$results
stopifnot(max(abs(s$logFC[match(r$gene,s$gene)]+r$logFC))<1e-6)
bad <- obj
bad$batch <- obj$group
stopifnot(grepl("Confounded",tryCatch(run(bad),error=conditionMessage)))
bad$batch[1] <- "b"
stopifnot(grepl("Conflicting",tryCatch(run(bad),error=conditionMessage)))
