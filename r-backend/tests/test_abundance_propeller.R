suppressPackageStartupMessages(library(SeuratObject))
set.seed(18)
m <- do.call(rbind,lapply(1:18,function(i) {
  group <- ceiling(i/6)
  a <- 10+group*25+sample(-5:5,1)
  b <- sample(10:25,1)
  c <- sample(15:27,1)
  data.frame(type=rep(LETTERS[1:4],c(a,b,c,160-a-b-c)),sample=paste0("s",i),group=group)
}))
run <- function(meta,transform="logit") {
  x <- matrix(1,2,nrow(meta),dimnames=list(c("x","y"),rownames(meta)))
  inputs <- list(analysis=CreateSeuratObject(x,meta.data=meta))
  params <- list("cluster-column"="type","sample-column"="sample","condition-column"="group",
                 "min-replicates"=3,fdr=.05,transform=transform)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/abundance-propeller.R",envir=environment())
  out
}
for (n in 2:3) {
  out <- run(m[m$group<=n,],if (n==2) "logit" else "asin")
  print(out$results)
  stopifnot(out$summary$n_samples==6*n,nrow(out$proportions)==24*n,
            out$results$FDR[out$results$cluster=="A"]<.001)
}
stopifnot(inherits(try(run(transform(m,sample="one")),silent=TRUE),"try-error"))
reject <- function(a) stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
reject(transform(m,type="A"))
reject(transform(m,group=replace(group,1,NA)))
reject(transform(m,sample=replace(sample,1," ")))
reject(m[!m$sample %in% paste0("s",1:5),])
