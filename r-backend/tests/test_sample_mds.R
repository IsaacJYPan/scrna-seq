suppressPackageStartupMessages(library(SeuratObject))
set.seed(3)
ids <- rep(1:8,20)
x <- matrix(rpois(200*160,5),200,dimnames=list(paste0("g",1:200),paste0("c",1:160)))
x[1:25,ids>4] <- x[1:25,ids>4]+30
a <- CreateSeuratObject(x)
a$sample <- ids
a$group <- ifelse(ids>4,"case","control")
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("sample-column"="sample","min-cells"=10,"group-column"="group",top=25)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/sample-mds.R",envir=environment())
  out
}
z <- run(a)
d <- z$distances
bulk <- t(rowsum(t(x),ids))
e <- edgeR::cpm(edgeR::calcNormFactors(edgeR::DGEList(bulk)),log=TRUE,prior.count=2)
expected <- sqrt(mean(head(sort((e[,1]-e[,8])^2,decreasing=TRUE),25)))
print(expected)
stopifnot(nrow(d)==28, abs(d$leading_logFC[d$first=="1" & d$second=="8"]-expected)<1e-7,
          abs(cor(z$samples$axis1,as.numeric(z$samples$group=="case")))>.98,
          nrow(ggplot2::ggplot_build(z$figure)$data[[1]])==8)
a$group[1] <- "case"
stopifnot(grepl("one label",tryCatch(run(a),error=conditionMessage)))
