suppressPackageStartupMessages(library(Seurat))
set.seed(63)
x <- matrix(rpois(1000*100,4),1000,dimnames=list(paste0("g",1:1000),paste0("c",1:100)))
x[1:5,1:50] <- x[1:5,1:50]+30
x[6:10,51:100] <- x[6:10,51:100]+30
a <- NormalizeData(CreateSeuratObject(x),verbose=FALSE)
a$group <- rep(c("a","b"),each=50)
run <- function(o) {
  inputs <- list(analysis=o)
  params <- list("gene-sets"="Left:g1,g2,g3,g4,g5;Right:g6,g7,g8,g9,g10","min-genes"=5,
                 "control-genes"=20,bins=10,"group-column"="group")
  seed <- 22
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/module-score.R",envir=environment())
  out
}
z <- run(a)
print(z[["scores-by-group"]])
stopifnot(z$summary$top_group_Left=="a",z$summary$top_group_Right=="b",
          grepl("fewer",tryCatch(run(a[-1,]),error=conditionMessage)))
a$Left_score <- 5
stopifnot(grepl("Existing",tryCatch({run(a);""},error=conditionMessage)))
a$Left_score <- NULL
a$group[1] <- NA
stopifnot(grepl("Incomplete group",tryCatch(run(a),error=conditionMessage)))
