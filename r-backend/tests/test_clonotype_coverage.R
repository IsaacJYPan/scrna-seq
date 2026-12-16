suppressPackageStartupMessages(library(SeuratObject))
clones <- c(rep(1:25,each=2),rep(1:10,each=5),11:20,NA)
a <- CreateSeuratObject(matrix(1,3,111,dimnames=list(letters[1:3],paste0("c",1:111))))
a$sample_id <- rep(c("A","B"),c(50,61))
a$clone <- clones
run <- function(o,cov=.75) {
  inputs <- list(analysis=o)
  params <- list("sample-column"="","clone-column"="clone",coverage=cov)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/clonotype-coverage.R",envir=environment())
  out$results
}
z <- run(a)
print(z)
first <- subset(z,sample=="A")
rich <- function(m) 25*(1-choose(48,m)/choose(50,m))
stopifnot(abs(first$diversity[1]-(.25*rich(36)+.75*rich(37)))<.001,
          all(diff(first$diversity)<0),all(abs(z$coverage-.75)<.001),all(z$assigned<=60),
          nrow(run(a[,1:50]))==3,inherits(try(run(a,.99),silent=TRUE),"try-error"))
a$clone <- seq_len(ncol(a))
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
