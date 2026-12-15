suppressPackageStartupMessages(library(Seurat))
set.seed(10)
p <- matrix(.005,1000,10)
for (k in 1:10) p[(k-1)*100+1:100,k] <- 100
soup <- rowSums(p)
x <- cbind(rmultinom(1500,30,soup),do.call(cbind,lapply(1:10,function(k) {
  rmultinom(40,900,p[,k])+rmultinom(40,100,soup)
})))
dimnames(x) <- list(paste0("g",1:1000),paste0("c",1:1900))
obj <- CreateSeuratObject(x)
obj$emptydrops_call <- rep(c("untested","nonempty"),c(1500,400))
run <- function(a,mode="automatic") {
  inputs <- list(analysis=a)
  seed <- 123
  params <- list(ceiling=100,mode=mode,fraction=.1,resolution=.5)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/ambient-soupx.R",envir=environment())
  print(out$summary)
  out
}
stopifnot(grepl("ambient",tryCatch(run(obj[,1501:1900]),error=conditionMessage)))
for (mode in c("manual","automatic")) {
  z <- run(obj,mode)
  raw <- LayerData(z$analysis[["RawRNA"]],layer="counts")
  adjusted <- LayerData(z$analysis[["RNA"]],layer="counts")
  stopifnot(all(raw==x[,1501:1900]),abs(sum(z$profile$proportion)-1)<1e-6,
            abs(z$summary$fraction-.1)<.06,abs(z$summary$removed-z$summary$fraction)<.01,
            sum(adjusted[101:1000,1:40]) < .65 * sum(raw[101:1000,1:40]),
            sum(adjusted[1:100,1:40]) > .85 * sum(raw[1:100,1:40]))
}
# A low-specificity mixture fails automatic estimation. Never force acceptance.
set.seed(10)
p <- matrix(1,400,4)
for (k in 1:4) p[(k-1)*50+1:50,k] <- 100
soup <- rowSums(p)
x <- cbind(rmultinom(1500,30,soup),do.call(cbind,lapply(1:4,function(k) {
  rmultinom(100,900,p[,k])+rmultinom(100,100,soup)
})))
dimnames(x) <- list(paste0("g",1:400),paste0("c",1:1900))
obj <- CreateSeuratObject(x)
obj$emptydrops_call <- rep(c("untested","nonempty"),c(1500,400))
stopifnot(grepl("No plausible marker",tryCatch(run(obj),error=conditionMessage)))
