# Memory held by open analyses: equal matrix parts are kept once, and an idle
# analysis with nothing unsaved is released. Run from the repository root.
runtime <- new.env(parent = globalenv())
sys.source(file.path("r-backend", "plumber.R"), envir = runtime)
suppressPackageStartupMessages(library(Seurat))
set.seed(3)
counts <- Matrix::rsparsematrix(400, 900, 0.3, rand.x = function(n) rpois(n, 3) + 1)
dimnames(counts) <- list(paste0("Gene", 1:400), paste0("Cell", 1:900))
raw <- CreateSeuratObject(counts)
obj <- NormalizeData(raw, verbose = FALSE)
obj <- FindVariableFeatures(obj, nfeatures = 50, verbose = FALSE)
obj <- ScaleData(obj, features = VariableFeatures(obj), verbose = FALSE)
obj$group <- rep(c("a", "b"), 450)

copy <- unserialize(serialize(list(global = obj, raw = raw), NULL))
shared <- runtime$share_equal_matrix_parts(copy$global, copy$raw)
stopifnot(identical(LayerData(shared$global, layer = "counts"), LayerData(obj, layer = "counts")),
          identical(LayerData(shared$global, layer = "data"), LayerData(obj, layer = "data")),
          identical(LayerData(shared$raw, layer = "counts"), LayerData(raw, layer = "counts")))
address <- function(x) sub(" .*", "", sub("^@", "", capture.output(.Internal(inspect(x)))[1]))
parts <- shared$global@assays$RNA@layers
stopifnot(address(parts$counts@i) == address(parts$data@i),
          address(parts$counts@x) == address(shared$raw@assays$RNA@layers$counts@x))
# A filtered matrix differs from the unfiltered one and is left alone.
fewer <- runtime$share_equal_matrix_parts(subset(obj, cells = colnames(obj)[1:800]), raw)
stopifnot(ncol(fewer$global) == 800, ncol(fewer$raw) == 900)

hold <- function(key, saved) {
  runtime$live_revision <- 3
  runtime$live_saved_revision <- saved
  runtime$store_active_session(key, obj, raw)
}
hold("user-1:obj-ao_saved", 3)
hold("user-1:obj-ao_unsaved", 2)
hold("user-2:obj-ao_never_saved", NULL)
hold("user-2", 3)
held <- function() sort(ls(envir = runtime$active_sessions, all.names = TRUE))
later <- as.numeric(Sys.time()) + 31 * 60
stopifnot(length(runtime$release_idle_sessions(later - 120, 30)) == 0, length(held()) == 4,
          length(runtime$release_idle_sessions(later, 0)) == 0)
stopifnot(identical(runtime$release_idle_sessions(later, 30), "user-1:obj-ao_saved"),
          identical(held(), sort(c("user-1:obj-ao_unsaved", "user-2:obj-ao_never_saved", "user-2"))),
          is.null(runtime$global_obj))

# Saving and opening the new version drops the copy it was saved from.
save_from <- function(key) {
  runtime$live_revision <- 3
  runtime$remember_saved_working_copy("projects/p/checkpoints/job_new/checkpoint.rds", key)
}
new_file <- "projects/p/checkpoints/job_new/checkpoint.rds"
save_from("user-1:obj-ao_unsaved")
stopifnot(!runtime$drop_saved_working_copy(new_file, "user-2:obj-ao_new"), # someone else's
          runtime$drop_saved_working_copy(new_file, "user-1:obj-ao_new"),
          !"user-1:obj-ao_unsaved" %in% held(), length(held()) == 2)
# Changed again after the save: kept.
hold("user-1:obj-ao_edited", 2)
save_from("user-1:obj-ao_edited")
runtime$live_revision <- 4
runtime$store_active_session("user-1:obj-ao_edited", obj, raw)
stopifnot(!runtime$drop_saved_working_copy(new_file, "user-1:obj-ao_new"),
          "user-1:obj-ao_edited" %in% held())
cat("session memory: ok\n")
