suppressPackageStartupMessages(library(SeuratObject))
counts <- matrix(10,3,120,dimnames=list(c("CXCL12","CXCR4","Other"),paste0("c",1:120)))
counts[2,1:20] <- counts[1,21:40] <- counts[1:2,41:60] <- 0
obj <- CreateSeuratObject(counts)
obj$sample <- rep(c("one","two"), each = 60)
obj$label <- rep(c("A","B","C"), each = 20, times = 2)
run <- function(object, sender = "A", sample = "sample", species = "human") {
  inputs <- list(analysis = object)
  params <- list("sample-column"=sample,"cell-type-column"="label", sender=sender, receiver="B",
                 "min-cells"=10, "min-fraction"=.1, species=species)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/communication-natmi.R", envir = environment())
  out$results
}
z <- run(obj)
stopifnot(nrow(z)==2, all(z$detected), all(abs(z$specificity - c(1,1/9)) < 1e-8),
          abs(z$product[1] - log1p(5000)^2) < 1e-8,
          !run(obj,"C")$detected[1], nrow(run(obj[,1:60], sample="")) == 1,
          grepl("common",tryCatch(run(obj[,1:100]),error=conditionMessage)))
rownames(counts) <- c("Cxcl12","Cxcr4","Other")
mouse <- CreateSeuratObject(counts, meta.data = obj[[]])
stopifnot(isTRUE(all.equal(run(mouse, species = "mouse")$specificity, z$specificity)))
