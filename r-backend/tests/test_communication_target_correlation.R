suppressPackageStartupMessages(library(SeuratObject))
d <- rep(1:12,each=60)
pop <- rep(rep(c("A","B"),each=30),12)
x <- matrix(20,100,length(d),dimnames=list(paste0("G",1:100),paste0("c",seq_along(d))))
x[1,pop=="A"] <- d[pop=="A"]
x[2:4,pop=="B"] <- rbind(d,d,13-d)[,pop=="B"]
x[5,] <- 100-colSums(x[1:4,])
obj <- CreateSeuratObject(x)
obj$sample <- paste0("s",d)
obj$donor <- paste0("d",d)
obj$type <- pop
obj$condition <- "baseline"
run <- function(o,genes="G3,G4") {
  seed <- 1
  params <- list("sample-column"="sample","donor-column"="donor","condition-column"="condition",
                 "cell-type-column"="type",sender="A",receiver="B","min-cells"=20,
                 permutations=999,ligand="G1",receptor="G2",genes=genes)
  inputs <- list(analysis=o)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-target-correlation.R",envir=environment())
  out
}
z <- run(obj)
print(z$results)
signal <- log2(1+(1:12)*1e6/2000)
stopifnot(max(abs(z$samples$product-signal^2))<1e-9,
          abs(z$results$pearson[1]-cor(signal^2,signal))<1e-10,
          all(abs(z$results$spearman-c(1,-1))<1e-10),
          z$summary$n_significant==4,all(z$results$spearman_p==.001),
          inherits(try(run(obj,"G1"),silent=TRUE),"try-error"),
          inherits(try(run(obj,"missing"),silent=TRUE),"try-error"))
obj$condition[d==1] <- "second"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
obj$condition <- "baseline"
obj$donor[d==1] <- "d2"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
