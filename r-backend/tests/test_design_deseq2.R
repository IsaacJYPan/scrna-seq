suppressPackageStartupMessages(library(SeuratObject))
set.seed(101)
n <- 24
sample_id <- rep(seq_len(n), each = 12)
arm <- rep(c("control", "treated"), n/2)
genotype <- rep(c("WT", "KO"), each = n/2)
means <- matrix(runif(300, 1, 15), 300, n)
means[1, ] <- ifelse(arm == "treated" & genotype == "KO", 150, 3)
means[2, ] <- 2^(seq_len(n)/4)
means[3, ] <- ifelse(arm == "treated", 70, 4)
means <- means * matrix(rgamma(length(means), 25, 25), 300)
x <- matrix(rpois(300*length(sample_id), means[, sample_id]), 300,
            dimnames = list(paste0("G", 1:300), paste0("c", seq_along(sample_id))))
obj <- CreateSeuratObject(x)
obj$sample_id <- sample_id
obj$condition <- arm[sample_id]
obj$genotype <- genotype[sample_id]
obj$donor <- ceiling(sample_id/2)
obj$age <- sample_id
run <- function(mode, object = obj) {
  inputs <- list(analysis = object)
  params <- list(design = mode, "sample-column" = "sample_id", "modifier-column" = "genotype",
    "exposure-column" = if (mode == "continuous") "age" else "condition", "donor-column" = "donor",
    "modifier-reference" = "WT", "modifier-test" = "KO", reference = "control", test = "treated",
    "min-cells" = 10, fdr = .05)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/design-deseq2.R", envir = environment())
  stopifnot(out$summary$n_samples == n, all(out$samples$n_cells == 12))
  out$results
}
for (mode in c("interaction", "continuous", "paired", "independent")) {
  gene <- switch(mode, interaction = "G1", continuous = "G2", "G3")
  r <- run(mode)
  hit <- r[r$gene == gene, ]
  stopifnot(nrow(hit) == 1, hit$log2FoldChange > 0, hit$padj < .01)
}
bad <- obj
bad$donor <- sample_id
stopifnot(grepl("Each donor", tryCatch(run("paired", bad), error = conditionMessage)))
bad$condition[1] <- "treated"
stopifnot(grepl("conflicting", tryCatch(run("interaction", bad), error = conditionMessage)))
