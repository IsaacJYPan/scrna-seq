suppressPackageStartupMessages(library(SeuratObject))
set.seed(22)
seed <- 1
genes <- c("CXCL12", "CCL5", "CXCL8", "CXCR4", "CCR5", "CXCR1", "CXCR2", "CCR1", "CCR3", "ACKR3")
counts <- matrix(0, 11, 160, dimnames = list(c(genes, "Other"), paste0("c", 1:160)))
sender <- rep(c(TRUE, FALSE), each = 40, times = 2)
counts[1:3, sender] <- rpois(240, 30)
counts[4:10, !sender] <- rpois(560, 20)
counts[11, ] <- 100
counts[1, 81:120] <- 0
obj <- CreateSeuratObject(counts)
obj$condition <- rep(c("control", "treated"), each = 80)
obj$cell_type <- ifelse(sender,"A","B")
obj <- obj[,1:80]
obj$field <- "one"
obj$x <- rep(seq(10,400,10),2)
obj$y <- rep(c(0,5),each=40)
run <- function(a,ratio=1) {
  inputs <- list(analysis=a)
  params <- list(assay="RNA",coordinates="metadata","field-column"="field","x-column"="x","y-column"="y",
                 "cell-type-column"="cell_type",species="human",ratio=ratio,range=20)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-spatial-cellchat.R",envir=environment())
  out$results
}
near <- run(obj)
print(near)
far <- run(obj,10)
print(far)
direct <- near$sender=="A" & near$receiver=="B"
stopifnot(near$weight[direct]>0,near$n_signals[direct]==7,all(far$weight==0),all(near$weight[!direct]==0))
obj$field[1] <- "other"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
