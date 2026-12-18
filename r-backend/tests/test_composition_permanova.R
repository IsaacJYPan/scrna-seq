suppressPackageStartupMessages(library(SeuratObject))
set.seed(12)
obj <- CreateSeuratObject(matrix(1,3,1600,dimnames=list(letters[1:3],paste0("c",1:1600))))
obj$id <- rep(1:16,each=100)
obj$group <- rep(c("a","b"),each=800)
obj$donor <- rep(1:8,each=100,times=2)
obj$type <- unlist(lapply(1:16,function(i) rep(c("A","B","C"),c(10+i+35*(i>8),70-i-35*(i>8),20))))
run <- function(a,b="donor") {
  inputs <- list(analysis=a)
  params <- list("sample-column"="id","cluster-column"="type","condition-column"="group","donor-column"=b,"min-cells"=20)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/composition-permanova.R",envir=environment())
  out
}
obj$type[1] <- "C"
z <- run(obj)
w <- run(obj,"")
print(z$summary)
print(w$summary)
stopifnot(z$summary$permutations==255, z$summary$p_value==2/256,w$summary$p_value<=.01,
          z$summary$r_squared>.9,all(z$dispersion$mean_distance>0))
bad <- obj
bad$group[1] <- "b"
stopifnot(grepl("Conflicting",tryCatch(run(bad),error=conditionMessage)),
          grepl("pairs",tryCatch(run(obj[,101:1600]),error=conditionMessage)))
bad <- obj
bad$type <- rep(c("A","B"),800)
stopifnot(grepl("Identical",tryCatch(run(bad),error=conditionMessage)))
