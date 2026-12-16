suppressPackageStartupMessages(library(SeuratObject))
x <- matrix(0,5,120,dimnames=list(c("TGFB1","TGFB2","TGFBR1","TGFBR2","other"),paste0("c",1:120)))
x[1,1:60] <- 20
x[3,61:120] <- 16
x[4,61:120] <- 7
x[5,] <- 100-colSums(x)
a <- CreateSeuratObject(x)
a$type <- rep(c("A","B"),each=60)
a$sample <- "one"
run <- function(a,sample_col="sample") {
  inputs <- list(analysis=a)
  params <- list("sample-column"=sample_col,"cell-type-column"="type",sender="A",receiver="B",species="human",
                 "min-cells"=10,"min-fraction"=.1,permutations=199)
  seed <- 11
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-permutation.R",envir=environment())
  out$results
}
r <- run(a)
print(r)
stopifnot(nrow(r)==2,r$ligand[1]=="TGFB1",abs(r$mean_expression[1]-(log1p(2000)+log1p(700))/2)<1e-8,
          r$p_value[1]==1/200,r$FDR[1]==.01,!r$eligible[2],r$p_value[2]==1)
reject <- function(a) stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
reject(a[-4,])
a$sample[1] <- "two"
reject(a)
a$sample_id <- a$sample
stopifnot(inherits(try(run(a,""),silent=TRUE),"try-error"))
