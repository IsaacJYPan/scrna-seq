suppressPackageStartupMessages(library(SeuratObject))
set.seed(83)
x <- matrix(rpois(500*400, rep(seq(.1, 5, length.out = 500), 400)), 500,
            dimnames = list(paste0("G",1:500), paste0("C",1:400)))
for (i in c(0,200)) {
  x[1:40,i+1:90] <- x[1:40,i+1:90] + 20
  x[41:80,i+91:180] <- x[41:80,i+91:180] + 20
  x[1:80,i+181:200] <- x[1:80,i+181:200] + 10
}
obj <- CreateSeuratObject(x)
obj$capture <- rep(c("B","A"), each = 200)
run <- function(object) {
  inputs <- list(analysis = object)
  seed <- 1
  params <- list("capture-column" = "capture", dims = 5, pk = .09, "expected-rate" = .1)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/doublets-finder.R", envir = environment())
  out
}
out <- run(obj)
scores <- out$analysis$df_pANN
mixed <- rep(seq_len(200) > 180, 2)
stopifnot(all(out$captures$called == 20), out$summary$n_captures == 2,
          all(scores >= 0 & scores <= 1), mean(scores[mixed]) > mean(scores[!mixed]),
          grepl("Existing", tryCatch(run(out$analysis), error = conditionMessage)))
