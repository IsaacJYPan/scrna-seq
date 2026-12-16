suppressPackageStartupMessages(library(Seurat))
set.seed(53)
x <- matrix(rpois(500*400, 2), 500, dimnames = list(paste0("G",1:500), paste0("cell",1:400)))
a <- seq_len(ncol(x)) %% 2 == 0
x[1:70,a] <- x[1:70,a] + 8
x[71:140,!a] <- x[71:140,!a] + 8
obj <- CreateSeuratObject(x)
obj$role <- rep(c("reference","query","query","reference"), 100)
truth <- ifelse(a, "Type A", "Type B")
obj$label <- ifelse(obj$role == "reference", truth, NA)
run <- function(object,threshold=.7) {
  inputs <- list(analysis = object)
  seed <- 1
  params <- list("role-column" = "role", "label-column" = "label", threshold=threshold)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/transfer-scmap.R", envir = environment())
  out
}
out <- run(obj)
q <- obj$role == "query"
print(out$summary)
print(table(out$predictions$prediction,truth[q]))
stopifnot(out$summary$n_assigned>180,mean(out$analysis$scmap_label[q]==truth[q],na.rm=TRUE)>.95,
          all(is.na(out$analysis$scmap_similarity[!q])),run(obj,1)$summary$n_assigned==0)
obj$label[1] <- NA
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
