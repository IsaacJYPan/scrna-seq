suppressPackageStartupMessages(library(SeuratObject))
set.seed(9)
x <- matrix(rpois(20000,rep(c(1,10),each=10000)),100,
            dimnames=list(c("mt-Nd1",paste0("g",1:99)),paste0("c",1:200)))
x[,1] <- x[,101] <- 0
x[3,c(1,101)] <- 1
x[1,c(2,102)] <- 2000
obj <- CreateSeuratObject(x)
obj$batch <- rep(c("B","A"), each=100)
run <- function(a, column="batch", mt="symbols") {
  inputs <- list(analysis=a)
  params <- list("capture-column"=column, nmads=3, "min-log-gap"=.5, "min-mito-gap"=3, mitochondrial=mt)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/qc-scuttle.R",envir=environment())
  out
}
z <- run(obj)
print(z$cutoffs)
stopifnot(all(z$analysis$mad_low_genes[c(1,101)]),all(z$analysis$mad_high_mito[c(2,102)]),
          all(z$analysis$mad_low_depth[c(1,101)]),sum(z$analysis$mad_flag)<12,
          z$cutoffs$min_depth[1] > 5*z$cutoffs$min_depth[2],
          grepl("50 cells",tryCatch(run(obj[,1:120]),error=conditionMessage)),
          grepl("Missing mitochondrial",tryCatch(run(obj[-1,]),error=conditionMessage)))
s <- run(obj[-1,1:100],"","skip")
stopifnot(s$summary$n_captures==1,!"mad_high_mito" %in% names(s$analysis[[]]))
