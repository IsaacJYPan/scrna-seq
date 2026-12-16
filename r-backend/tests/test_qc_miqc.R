suppressPackageStartupMessages(library(SeuratObject))
set.seed(294)
n <- 1200
low <- rep(c(rep(FALSE,450),rep(TRUE,150)),2)
rates <- runif(n,.7,2.5)*ifelse(low,.6,1)
x <- matrix(rpois(500*n,rep(rates,each=500)),500)
fraction <- pmax(.01,rnorm(n,ifelse(low,.36,.06),ifelse(low,.038,.012)))
x <- rbind(round(colSums(x)*fraction/(1-fraction)),x)
dimnames(x) <- list(c("MT-ND1",paste0("g",1:500)),paste0("cell",1:n))
a <- CreateSeuratObject(x)
a$batch <- rep(c("b","a"),each=600)
run <- function(a) {
  inputs <- list(analysis=a)
  seed <- 88
  params <- list("capture-column"="batch",cutoff=.75)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/qc-miqc.R",envir=environment())
  out
}
z <- run(a)
print(z$captures)
print(table(low,z$cells$flag))
stopifnot(mean(z$cells$flag==low)>.95,all(z$captures$flagged>120),
          mean(z$cells$probability[low])>.9,mean(z$cells$probability[!low])<.1,
          identical(z$cells$cell,colnames(a)),ncol(z$analysis)==1200,
          grepl("mitochondrial",tryCatch(run(a[-1,]),error=conditionMessage)),
          grepl("200 cells",tryCatch(run(a[,1:650]),error=conditionMessage)))
