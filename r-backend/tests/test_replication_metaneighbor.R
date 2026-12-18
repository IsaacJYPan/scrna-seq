suppressPackageStartupMessages(library(SeuratObject))
set.seed(71)
group <- rep(1:3,each=80,times=2)
mu <- matrix(rexp(1200,1),1200,480)
for(i in 1:3) mu[(i-1)*60+1:60,group==i] <- 5
x <- matrix(rpois(length(mu),mu),1200,dimnames=list(paste0("G",1:1200),paste0("c",1:480)))
a <- CreateSeuratObject(x)
a$type <- rep(c("A","B","C","one","two","three"),each=80)
a$study <- rep(c("x","y"),each=240)
run <- function(o){
  inputs <- list(analysis=o)
  params <- list("study-column"="study","cell-type-column"="type")
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/replication-metaneighbor.R",envir=environment())
  out
}
z <- run(a)
print(z$summary)
print(z$results)
stopifnot(z$summary$n_matches==3,all(z$results$auroc[z$results$reciprocal]>.95),
          setequal(with(subset(z$results,reciprocal),paste(label_a,label_b)),c("A one","B two","C three")),
          inherits(try(run(a[,1:240]),silent=TRUE),"try-error"))
