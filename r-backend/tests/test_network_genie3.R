suppressPackageStartupMessages(library(SeuratObject))
set.seed(32)
x <- matrix(rpois(100*400,8),100,dimnames=list(paste0("g",1:100),paste0("c",1:400)))
x[1:2,] <- matrix(sample(1:80,800,replace=TRUE),2)
x[5,] <- x[1,]*2
x[6,] <- x[2,]*2
x[7,] <- 0
obj <- CreateSeuratObject(x)
obj$sample <- "A"
run <- function(a, targets="g5,g6,g1") {
  inputs <- list(analysis=a)
  params <- list("sample-column"="sample",regulators="g1,g2,g3,g4",targets=targets,
                 trees=200,"max-cells"=300)
  seed <- 17
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/network-genie3.R",envir=environment())
  out
}
z <- run(obj)
e <- z$edges
print(e)
stopifnot(z$summary$n_cells==300, nrow(e)==11, all(e$target!=e$regulator),
          e$rank[e$target=="g5" & e$regulator=="g1"]==1,
          e$rank[e$target=="g6" & e$regulator=="g2"]==1,
          identical(e,run(obj)$edges),grepl("detections",tryCatch(run(obj,"g7"),error=conditionMessage)))
obj$sample[1] <- "B"
stopifnot(grepl("one specimen",tryCatch(run(obj),error=conditionMessage)))
