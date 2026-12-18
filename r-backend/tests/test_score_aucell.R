suppressPackageStartupMessages(library(SeuratObject))
set.seed(109)
n <- 480
group <- rep(c("control", "treated"), each = n/2)
state <- runif(n) < ifelse(group == "control", .12, .85)
time <- seq(0, 1, length.out = n)
x <- matrix(rpois(100*n, 3), 100, dimnames = list(paste0("G", 1:100), paste0("c", 1:n)))
x[1:3, state] <- 50
x[4, ] <- rpois(n, 1+50*time)
obj <- CreateSeuratObject(x)
obj$sample_id <- rep(paste0("s", 1:8), each = 60)
obj$condition <- group
obj$slingPseudotime_1 <- time
obj$slingWeight_1 <- 1
pc <- matrix(rnorm(n*10), n, dimnames = list(colnames(x), paste0("PC_", 1:10)))
pc[,1] <- pc[,1] + 8*state
obj[["pca"]] <- CreateDimReducObject(pc, key = "PC_", assay = "RNA")
run <- function(key, params, object = obj) {
  inputs <- list(analysis = object)
  seed <- 1
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source(paste0("trusted-methods/methods/", key, ".R"), envir = environment())
  out
}

reject <- function(expr, reason) {
  problem <- tryCatch({force(expr); ""}, error = conditionMessage)
  if (!grepl(reason, problem, fixed = TRUE)) stop("Expected ", reason, ", got ", problem)
}
params <- list(assay = "RNA", "gene-sets" = "Marker:G1,G2,G3,X", "min-genes" = 3, "rank-fraction" = .05)
out <- run("score-aucell", params)
score <- out$analysis$Marker_AUCell
stopifnot(out$coverage$found == 3, out$coverage$missing == "X", all(score >= 0 & score <= 1),
          mean(score[state]) > mean(score[!state]), identical(names(score), colnames(obj)),
          identical(score, run("score-aucell", params)$analysis$Marker_AUCell))
reject(run("score-aucell", params, out$analysis), "unique signature")
reject(run("score-aucell", modifyList(params, list("min-genes" = 4))), "Too few")
