suppressPackageStartupMessages(library(SeuratObject))
set.seed(96)
group <- rep(c("B","A"),300)
high <- rep(c(FALSE,TRUE,FALSE,FALSE),each=150)
expected <- high & group=="A"
x <- matrix(rpois(100*600,rep(ifelse(expected,3,14),each=100)),100,
            dimnames=list(paste0("g",1:100),paste0("c",1:600)))
q <- rnorm(600,ifelse(high,.67,.24),.025)
u <- matrix(rbinom(length(x),x,rep(q,each=100)),100,dimnames=dimnames(x))
a <- CreateSeuratObject(x)
a$type <- group
a[["spliced"]] <- CreateAssay5Object(counts=x-u)
a[["unspliced"]] <- CreateAssay5Object(counts=u[100:1,])
run <- function(o,mode="whole-cell") {
  inputs <- list(analysis=o)
  params <- list(mode=mode,"cell-type-column"="type","nf-gap"=.15,"depth-drop"=50)
  seed <- 2
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/qc-dropletqc.R",envir=environment())
  out
}
z <- run(a)
print(z$groups)
stopifnot(all(z$cells$flag==expected),all(z$cells$nuclear_fraction==colSums(u)/colSums(x)),
          all(is.na(run(a,"fraction")$cells$flag)),
          grepl("100 whole",tryCatch(run(a[,1:120]),error=conditionMessage)))
a[["unspliced"]] <- NULL
stopifnot(grepl("unspliced",tryCatch(run(a),error=conditionMessage)))
