standard_study_figure <- function(obj, recipe, feature_names = NULL) {
  raster_points <- ncol(obj) > 20000L
  requested <- if (is.null(feature_names) || !nzchar(feature_names)) character() else
    unique(strsplit(as.character(feature_names)[1], ",", fixed = TRUE)[[1]])
  missing_features <- setdiff(requested, rownames(obj))
  if (length(requested)) {
    features <- intersect(requested, rownames(obj))
    if (!length(features) && recipe %in% c("figure_heatmap", "figure_dot", "figure_feature", "figure_spatial")) {
      stop("None of the requested genes are in this dataset")
    }
  } else if (recipe == "figure_spatial") {
    features <- character()
  } else {
    features <- head(
      VariableFeatures(obj),
      if (recipe == "figure_heatmap") 20L else if (recipe == "figure_feature") 4L else 8L
    )
  }
  p <- switch(recipe,
    figure_qc = VlnPlot(
      obj,
      features = standard_qc_columns(obj),
      pt.size = 0
    ),
    figure_pca = ElbowPlot(obj, ndims = min(50L, ncol(Embeddings(obj, "pca")))),
    figure_umap = DimPlot(
      obj,
      reduction = "umap", label = TRUE, repel = TRUE, pt.size = .3,
      raster = raster_points, raster.dpi = c(2048, 2048)
    ),
    figure_heatmap = DoHeatmap(obj, features = features),
    figure_dot = DotPlot(obj, features = features) + RotatedAxis(),
    figure_feature = FeaturePlot(
      obj,
      features = features, order = TRUE, raster = raster_points, raster.dpi = c(1024, 1024)
    ),
    figure_spatial = spatial_study_figure(obj, features),
    stop("Unapproved figure recipe")
  )
  if (recipe == "figure_spatial") {
    # Tissue panels keep Seurat's image theme (no axes over the slide).
  } else if (inherits(p, "patchwork")) p <- p & theme_classic(base_size = 11) else p <- p + theme_classic(base_size = 11)
  if (recipe == "figure_qc") p <- p & theme(legend.position = "none")
  encode_study_figure(
    p, recipe, obj, features,
    summary = list(
      pointRendering = if (raster_points && recipe %in% c("figure_umap", "figure_feature"))
        "all_cells_raster_points_vector_axes"
      else
        "recipe_native",
      renderedCells = ncol(obj),
      tissueSections = if (recipe == "figure_spatial") as.list(Images(obj)) else NULL,
      geneSource = if (length(requested)) "requested" else "top_variable",
      missingFeatures = as.list(missing_features)
    )
  )
}

encode_study_figure <- function(p, recipe, obj, features = character(), summary = NULL, tables = list()) {
  # ggplot's last-plot store can capture this call's full Seurat environment.
  # Exported media are sufficient; never retain private expression via graphics.
  on.exit(ggplot2::set_last_plot(NULL), add = TRUE)
  files <- setNames(
    vapply(c("png", "svg", "pdf"), function(format) tempfile(fileext = paste0(".", format)), character(1)),
    c("png", "svg", "pdf")
  )
  on.exit(unlink(files), add = TRUE)
  # An expression panel grows a row of facets for every three genes.
  height <- if (identical(recipe, "study_expression") && length(features) > 4L) {
    min(11, 1.5 + 2.4 * ceiling(length(features) / 3))
  } else 5.5
  for (format in names(files)) ggsave(
    files[[format]], p,
    width = 8, height = height, dpi = 300, bg = "white", device = format, limitsize = TRUE
  )
  if (any(file.info(files)$size > 4 * 1024^2)) stop("Figure exceeds the preview/export budget.")
  list(figureBundle = c(
    list(
      schema = "cairn.standard-figure.v1",
      recipe = recipe,
      nCells = ncol(obj),
      features = as.list(features),
      rVersion = as.character(getRversion()),
      seuratVersion = as.character(packageVersion("Seurat")),
      scientificSummary = summary,
      tables = tables
    ),
    lapply(files, function(file) base64enc::base64encode(file))
  ))
}

# Clusters (or up to four requested genes) drawn on every tissue section of a
# spatial result, one panel per section and gene.
spatial_study_figure <- function(obj, features = character()) {
  images <- Images(obj)
  if (!length(images)) stop("This analysis has no tissue images")
  if (length(features)) {
    shown <- head(features, max(1L, floor(8L / length(images))))
    return(SpatialFeaturePlot(obj, features = shown, images = images, ncol = length(images)))
  }
  group <- if ("seurat_clusters" %in% colnames(obj@meta.data)) "seurat_clusters" else NULL
  SpatialDimPlot(obj, group.by = group, images = images, label = TRUE, label.size = 3, repel = TRUE)
}

# Count and gene columns of the active assay (nCount_Spatial on a spatial
# result), falling back to the RNA columns, plus percent.mt.
standard_qc_columns <- function(obj) {
  cols <- colnames(obj@meta.data)
  qc <- c(paste0(c("nCount_", "nFeature_"), DefaultAssay(obj)), "percent.mt")
  if (!all(qc[1:2] %in% cols)) qc <- c("nCount_RNA", "nFeature_RNA", "percent.mt")
  intersect(qc, cols)
}
