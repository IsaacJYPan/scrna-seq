# What a saved version changed compared with the version it continues from.
# Opening a version records a short fingerprint of each part a researcher would
# recognise; saving compares the current parts with those. No expression values
# are hashed, so this costs little even for a large study.

# Columns the app computes itself. Their changes are reported as cells or
# clusters, not as labels.
computed_version_column <- function(names) {
  grepl("^(seurat_clusters|orig\\.ident|percent\\.mt|nCount_.*|nFeature_.*|.*_snn_res\\..*|S\\.Score|G2M\\.Score|old\\.ident)$", names)
}

version_parts <- function(object) {
  mark <- function(value) digest::digest(value, algo = "xxhash64")
  meta <- object@meta.data
  labels <- names(meta)[!computed_version_column(names(meta))]
  clusters <- if ("seurat_clusters" %in% names(meta)) as.character(meta$seurat_clusters) else NULL
  commands <- object@commands
  command_settings <- function(pattern) {
    runs <- grep(pattern, names(commands), value = TRUE)
    mark(lapply(commands[runs], function(run) run@params[!vapply(run@params, is.function, logical(1))]))
  }
  list(
    cells = mark(colnames(object)), n_cells = ncol(object),
    genes = mark(rownames(object)), n_genes = nrow(object),
    clusters = mark(clusters), n_clusters = length(unique(clusters)),
    grouping = mark(as.character(Idents(object))),
    labels = vapply(labels, function(name) mark(as.character(meta[[name]])), character(1)),
    maps = vapply(names(object@reductions), function(name) {
      mark(unname(object@reductions[[name]]@cell.embeddings))
    }, character(1)),
    normalization = mark(list(DefaultAssay(object), command_settings("^(NormalizeData|SCTransform)"))),
    variable_genes = mark(tryCatch(sort(VariableFeatures(object)), error = function(e) NULL))
  )
}

version_changes <- function(before, after, limit = 20L) {
  if (is.null(before) || is.null(after)) return(NULL)
  named <- function(old, new) {
    shared <- intersect(names(old), names(new))
    list(added = setdiff(names(new), names(old)), removed = setdiff(names(old), names(new)),
         changed = shared[unname(old[shared]) != unname(new[shared])])
  }
  out <- list()
  count <- function(key) list(from = before[[key]], to = after[[key]])
  same_cells <- identical(before$cells, after$cells)
  if (!same_cells) out$cells <- count("n_cells")
  if (!identical(before$genes, after$genes)) out$genes <- count("n_genes")
  # Fewer cells always regroups them; say so only when the clusters themselves differ.
  if (!identical(before$clusters, after$clusters) &&
      (same_cells || before$n_clusters != after$n_clusters)) out$clusters <- count("n_clusters")
  if (!identical(before$normalization, after$normalization)) out$normalization <- TRUE
  if (!identical(before$variable_genes, after$variable_genes)) out$variable_genes <- TRUE
  labels <- named(before$labels, after$labels)
  maps <- named(before$maps, after$maps)
  # With other cells every column and map differs; naming them all adds nothing.
  if (!same_cells) labels$changed <- maps$changed <- character()
  for (kind in c("added", "changed", "removed")) {
    if (length(labels[[kind]])) out[[paste0("labels_", kind)]] <- as.list(utils::head(labels[[kind]], limit))
    if (length(maps[[kind]])) out[[paste0("maps_", kind)]] <- as.list(utils::head(maps[[kind]], limit))
  }
  # Which labels group the cells by default, when nothing above explains it.
  if (length(out) == 0 && !identical(before$grouping, after$grouping)) out$grouping <- TRUE
  out
}
