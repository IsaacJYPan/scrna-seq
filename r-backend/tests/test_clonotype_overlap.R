suppressPackageStartupMessages(library(SeuratObject))
obj <- CreateSeuratObject(matrix(1,2,20,dimnames=list(c("X","Y"),paste0("c",1:20))))
obj$sample <- rep(LETTERS[1:4],each=5)
obj$clone <- c("x","x","x","y",NA,"x","z","z","z","","w","w","w","w","None","x","x","x","y","unassigned")
run <- function(a) {
  inputs <- list(analysis=a)
  params <- list("sample-column"="sample","clone-column"="clone","min-cells"=4)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/clonotype-overlap.R",envir=environment())
  out
}
z <- run(obj)
print(z$results)
r <- z$results
stopifnot(nrow(r)==6, all(z$groups$excluded==1), r$jaccard[1]==1/3, r$morisita_horn[1]==.3,
          r$jaccard[2]==0, r$morisita_horn[2]==0, r$morisita_horn[4]==1,
          identical(run(obj[,20:1])$results,r),
          grepl("assigned",tryCatch(run(obj[,2:20]),error=conditionMessage)),
          grepl("groups",tryCatch(run(obj[,1:5]),error=conditionMessage)))
