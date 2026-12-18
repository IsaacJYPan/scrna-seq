suppressPackageStartupMessages(library(SeuratObject))
set.seed(22)
n <- 400
x <- matrix(rpois(n*32,12),32,dimnames=list(paste0("P",1:32),paste0("c",1:n)))
for(i in 1:n){
  j <- if(i<=200) 1:8 else 9:16
  x[j,i] <- x[j,i]+rpois(8,100)
  x[17:30,i] <- x[17:30,i]+rbinom(14,1,.3)*70
}
a <- CreateSeuratObject(x+1)
a[["ADT"]] <- CreateAssay5Object(counts=x)
run <- function(o,iso="P31,P32"){
  inputs <- list(analysis=o)
  params <- list(isotypes=iso)
  seed <- 31
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/normalize-adt.R",envir=environment())
  out
}
for(iso in c("P31,P32","")){
  z <- run(a,iso)
  y <- as.matrix(LayerData(z$analysis[["DSB"]],layer="data"))
  print(c(mean(y[1,1:200]),mean(y[1,201:400])))
  stopifnot(mean(y[1,1:200])-mean(y[1,201:400])>1.5,mean(y[9,201:400])-mean(y[9,1:200])>1.5,
            all(as.matrix(LayerData(z$analysis[["ADT"]],layer="counts"))==x))
}
stopifnot(inherits(try(run(a,"missing"),silent=TRUE),"try-error"))
