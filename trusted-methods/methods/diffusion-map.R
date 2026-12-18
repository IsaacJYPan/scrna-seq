# destiny Diffusion-Maps vignette. Use precomputed components and a local kernel.
analysis <- inputs$analysis
reduction <- params[["reduction"]]
if (!reduction %in% SeuratObject::Reductions(analysis)) stop("Missing input reduction.")
embedding <- SeuratObject::Embeddings(analysis[[reduction]])
dims <- params[["dims"]]
k <- params[["neighbors"]]
if (!setequal(rownames(embedding), colnames(analysis)) || dims > ncol(embedding)) {
  stop("Check embedding dimensions and cell coverage.")
}
embedding <- embedding[colnames(analysis), seq_len(dims), drop = FALSE]
if (any(!is.finite(embedding)) || k >= nrow(embedding)) stop("Invalid embedding or neighbor count.")
set.seed(seed)
if (!requireNamespace("destiny", quietly = TRUE)) stop("destiny is required.")
if ("diffusion" %in% names(analysis)) stop("A diffusion reduction already exists.")
nc <- params[["components"]]
if (nc > nrow(embedding) - 2 || anyDuplicated(embedding, MARGIN = 1)) {
  stop("Use enough cells with distinct embeddings.")
}
map <- destiny::DiffusionMap(embedding, k = k, n_eigs = nc, sigma = "local", n_pcs = NA_integer_)
vectors <- destiny::eigenvectors(map)
values <- destiny::eigenvalues(map)
if (ncol(vectors) != nc || !identical(rownames(vectors), colnames(analysis)) ||
    any(!is.finite(vectors)) || any(!is.finite(values))) stop("Invalid diffusion components.")
colnames(vectors) <- paste0("DC_", seq_len(nc))
analysis[["diffusion"]] <- SeuratObject::CreateDimReducObject(embeddings = vectors, key = "DC_",
  assay = SeuratObject::DefaultAssay(analysis[[reduction]]))
write_output("analysis", analysis)
write_output("spectrum", data.frame(component = colnames(vectors), eigenvalue = as.numeric(values)))
write_output("summary", list(n_cells = nrow(vectors), n_components = nc, neighbors = k))
