# Clustering at several resolutions side by side, without changing the live
# object. Used to see which populations stay together as the resolution rises,
# which split (and into what), and which merge, before choosing labels.

MAX_SWEEP_RESOLUTIONS <- 8L

parse_sweep_resolutions <- function(value, max_resolution = 5) {
  if (is.null(value) || !nzchar(paste(value, collapse = ""))) {
    return(c(0.2, 0.4, 0.6, 0.8, 1.2, 1.6))
  }
  parts <- trimws(unlist(strsplit(paste(value, collapse = ","), ",", fixed = TRUE)))
  parts <- parts[nzchar(parts)]
  numbers <- suppressWarnings(as.numeric(parts))
  if (!length(numbers) || anyNA(numbers) || any(!is.finite(numbers))) {
    stop("resolutions must be a comma-separated list of numbers.")
  }
  if (any(numbers < 0.01 | numbers > max_resolution)) {
    stop(sprintf("Each resolution must be between 0.01 and %s.", max_resolution))
  }
  numbers <- sort(unique(round(numbers, 3)))
  if (length(numbers) < 2L) stop("Give at least two resolutions to compare.")
  if (length(numbers) > MAX_SWEEP_RESOLUTIONS) {
    stop(sprintf("Compare at most %d resolutions at once.", MAX_SWEEP_RESOLUTIONS))
  }
  numbers
}

# How cells move between the clusters of two neighbouring resolutions. Small
# trickles (under 5 cells or 2% of the source cluster) are dropped so the view
# shows real splits, not boundary noise.
sweep_flows <- function(from, to) {
  tab <- table(from = as.character(from), to = as.character(to))
  sizes <- rowSums(tab)
  flows <- list()
  for (i in seq_len(nrow(tab))) {
    for (j in seq_len(ncol(tab))) {
      cells <- as.integer(tab[i, j])
      if (cells >= max(5L, ceiling(0.02 * sizes[[i]]))) {
        flows[[length(flows) + 1L]] <- list(
          from = rownames(tab)[[i]], to = colnames(tab)[[j]], cells = cells
        )
      }
    }
  }
  flows
}

cluster_order <- function(values) {
  levels <- unique(as.character(values))
  numeric <- suppressWarnings(as.numeric(levels))
  if (!anyNA(numeric)) levels[order(numeric)] else sort(levels)
}

cluster_resolution_sweep <- function(obj, resolutions, dims = 15L, k_param = 20L,
                                     algorithm = 1L, seed = 42L, n_start = 10L,
                                     reduction = NULL, assignments_out = FALSE) {
  if (is.null(reduction)) {
    reduction <- if ("harmony" %in% names(obj@reductions)) "harmony" else "pca"
  }
  if (!reduction %in% names(obj@reductions)) stop("Run PCA before comparing resolutions.")
  dims <- min(as.integer(dims), ncol(Seurat::Embeddings(obj, reduction)))
  k_param <- min(as.integer(k_param), ncol(obj) - 1L)
  if (dims < 1L || k_param < 2L) stop("Not enough cells or dimensions to cluster.")
  work <- obj
  set.seed(seed)
  work <- suppressMessages(Seurat::FindNeighbors(
    work, reduction = reduction, dims = seq_len(dims), k.param = k_param, verbose = FALSE
  ))
  assignments <- list()
  levels <- list()
  for (resolution in resolutions) {
    work <- suppressMessages(Seurat::FindClusters(
      work, algorithm = algorithm, resolution = resolution, n.start = n_start,
      random.seed = seed, verbose = FALSE
    ))
    ids <- as.character(Seurat::Idents(work))
    assignments[[length(assignments) + 1L]] <- ids
    counts <- table(ids)
    ordered <- cluster_order(names(counts))
    levels[[length(levels) + 1L]] <- list(
      resolution = resolution,
      n_clusters = length(counts),
      clusters = lapply(ordered, function(id) list(id = id, cells = as.integer(counts[[id]])))
    )
  }
  flows <- list()
  for (i in seq_len(length(assignments) - 1L)) {
    flows[[i]] <- list(
      from_resolution = resolutions[[i]], to_resolution = resolutions[[i + 1L]],
      links = sweep_flows(assignments[[i]], assignments[[i + 1L]])
    )
  }
  out <- list(
    resolutions = levels,
    flows = flows,
    settings = list(dims = dims, k_param = k_param, algorithm = algorithm,
                    seed = seed, n_start = n_start, reduction = reduction),
    cells = ncol(obj)
  )
  if (isTRUE(assignments_out)) out$assignments <- assignments
  out
}
