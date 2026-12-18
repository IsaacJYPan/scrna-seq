suppressPackageStartupMessages(library(SeuratObject))
set.seed(7)
p <- rep(1,100)
x <- cbind(rmultinom(1000,10,p),rmultinom(50,200,p),rmultinom(50,200,c(rep(100,5),rep(1,95))),rmultinom(5,1000,p))
dimnames(x) <- list(paste0("g",1:100),paste0("c",1:ncol(x)))
obj <- CreateSeuratObject(x)
run <- function(a,retain=800) {
  inputs <- list(analysis=a)
  params <- list(lower=20,retain=retain,iterations=2000,fdr=.01)
  seed <- 42
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/qc-emptydrops.R",envir=environment())
  out
}
z <- run(obj)
print(z$summary)
labels <- z$analysis$emptydrops_call
stopifnot(all(labels[1:1000]=="untested"),sum(labels[1001:1050]=="nonempty")<=3,
          all(labels[1051:1105]=="nonempty"),all(z$analysis$emptydrops_fdr[1101:1105]==0),
          grepl("ambient",tryCatch(run(obj[,1001:1105]),error=conditionMessage)),
          grepl("Retention",tryCatch(run(obj,10),error=conditionMessage)))
without <- run(obj,0)
stopifnot(any(without$analysis$emptydrops_call[1101:1105]=="unresolved"))

# The saved calls must be usable downstream without hand-editing the object.
suppressPackageStartupMessages(library(Seurat))
select_calls <- function(analysis) {
  inputs <- list(analysis=analysis)
  params <- list(column="emptydrops_call", values="nonempty", mode="keep", "min-cells"=10)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/subset-cells.R",envir=environment())
  out$analysis
}
stopifnot(identical(colnames(select_calls(z$analysis)),colnames(obj)[1051:1105]))
