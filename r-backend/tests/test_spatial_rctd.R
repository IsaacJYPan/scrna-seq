suppressPackageStartupMessages(library(SeuratObject))
set.seed(43)
genes <- paste0("Gene", 1:200)
mu <- matrix(1, 200, 3)
for (i in 1:3) mu[(i-1)*50 + 1:50, i] <- 20
labels <- rep(1:3, each = 50)
ref <- matrix(rpois(30000, mu[,labels]), 200, dimnames = list(genes, paste0("r", 1:150)))
mix <- cbind(diag(3)[, rep(1:3, each = 10)], matrix(c(.5,.5,0), 3, 10))
spot <- matrix(rpois(8000, mu %*% mix), 200, dimnames = list(genes, paste0("s",1:40)))
ids <- c(colnames(ref), colnames(spot))
obj <- CreateSeuratObject(matrix(1,2,190,dimnames=list(c("A","B"),ids)), assay="all")
obj[["RNA"]] <- CreateAssay5Object(counts = ref)
obj[["Spatial"]] <- CreateAssay5Object(counts = spot)
obj$x <- c(rep(NA_real_, 150), 1:40)
obj$y <- c(rep(NA_real_, 150), rep(1,40))
obj$label <- c(LETTERS[labels], rep(NA_character_,40))
run <- function(object, depth = "") {
  inputs <- list(analysis = object)
  seed <- 1
  params <- list("depth-column" = depth, "reference-assay" = "RNA", "spatial-assay" = "Spatial", "label-column" = "label",
                 "x-column" = "x", "y-column" = "y")
  out <- list()
  write_output <- function(name, value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-rctd.R", envir = environment())
  out
}
bad <- obj
bad$label[1] <- NA
stopifnot(grepl("Incomplete", tryCatch(run(bad), error = conditionMessage)))
out <- run(obj)
w <- as.matrix(out$weights[match(colnames(spot), out$weights$spot), -1])
stopifnot(nrow(w) == 40, all(abs(rowSums(w)-1) < 1e-6),
          all(max.col(w[1:30, ]) == rep(1:3, each = 10)),
          abs(mean(w[31:40,1]) - .5) < .15)

# Exercise the paper repository's Visium vignette data with its supplied
# full reference library sizes. The distributed count matrix is marker-only.
refdir <- system.file("extdata", "Reference", "Visium_Ref", package = "spacexr", mustWork = TRUE)
spotdir <- system.file("extdata", "SpatialRNA", "VisiumVignette", package = "spacexr", mustWork = TRUE)
load_table <- function(dir, name) read.csv(file.path(dir, name), row.names = 1, check.names = FALSE)
ref <- as.matrix(load_table(refdir, "counts.csv"))
spot <- as.matrix(load_table(spotdir, "counts.csv"))
xy <- load_table(spotdir, "coords.csv")
ids <- c(colnames(ref), colnames(spot))
obj <- CreateSeuratObject(matrix(1, 2, length(ids), dimnames = list(c("A","B"), ids)), assay = "all")
obj[["RNA"]] <- CreateAssay5Object(counts = ref)
obj[["Spatial"]] <- CreateAssay5Object(counts = spot)
obj$x <- xy[ids, "x"]
obj$y <- xy[ids, "y"]
obj$label <- load_table(refdir, "cell_types.csv")[ids, 1]
obj$depth <- load_table(refdir, "nUMI.csv")[ids, 1]
v <- run(obj, "depth")
stopifnot(v$summary$n_types == 17, v$summary$n_spots > 0,
          v$summary$n_spots + v$summary$n_filtered == ncol(spot),
          all(abs(rowSums(v$weights[, -1])-1) < 1e-6))
print(v$summary)
