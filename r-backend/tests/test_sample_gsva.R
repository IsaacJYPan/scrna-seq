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
run <- function(method, sets) {
  inputs <- list(analysis = obj)
  params <- list("sample-column" = "sample_id", "min-cells" = 10, "min-genes" = 3,
                 "gene-sets" = sets, algorithm = method)
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/sample-gsva.R", envir = environment())
  out
}
x[4:10, sample_id > 12] <- x[4:10, sample_id > 12] + 100
obj <- CreateSeuratObject(x)
obj$sample_id <- sample_id
for (algorithm in c("GSVA", "ssGSEA")) {
  out <- run(algorithm, "Signal:G4,G5,G6,G7,G8,G9,G10,X;Other:G11,G12,G13")
  s <- subset(out$scores, signature == "Signal")
  high <- as.integer(s$sample_id) > 12
  stopifnot(nrow(s) == 24, all(s$n_cells == 12), out$coverage$excluded[1] == "X",
            mean(s$score[high]) > mean(s$score[!high]))
}
stopifnot(grepl("sufficient", tryCatch(run("GSVA", "Bad:X,Y,Z"), error = conditionMessage)))
