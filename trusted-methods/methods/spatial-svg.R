# Trusted method: spatially variable features (Moran's I).
# Upstream: Seurat vignette "Analysis, visualization, and integration of
# Visium HD and Visium spatial data", section "Identification of Spatially
# Variable Features":
#   brain <- FindSpatiallyVariableFeatures(brain, assay = "SCT",
#              features = VariableFeatures(brain)[1:1000], selection.method = "moransi")
#   top.features <- head(SpatiallyVariableFeatures(brain, method = "moransi"), 6)
#   SpatialFeaturePlot(brain, features = top.features, ncol = 3, alpha = c(0.1, 1))
analysis <- inputs$analysis
if (!length(Images(analysis))) stop("This analysis has no spatial image or field of view.")
assay <- if ("SCT" %in% Assays(analysis)) "SCT" else intersect(c("Spatial", "Xenium", "RNA"), Assays(analysis))[1]
DefaultAssay(analysis) <- assay
if (!length(VariableFeatures(analysis))) analysis <- FindVariableFeatures(analysis, nfeatures = params[["features"]], verbose = FALSE)
features <- head(VariableFeatures(analysis), params[["features"]])
image <- Images(analysis)[[1]]

# Match Seurat RunMoransI weights. Use ape directly so failed tests cannot
# silently become an observed I of one (Seurat's error fallback).
coords <- GetTissueCoordinates(analysis[[image]])
if ("cell" %in% names(coords)) rownames(coords) <- coords$cell
if (!setequal(rownames(coords),colnames(analysis))) stop("Use one complete field.")
xy <- if (all(c("x","y") %in% names(coords))) c("x","y") else c("imagecol","imagerow")
coords <- as.matrix(coords[colnames(analysis),xy,drop=FALSE])
if (nrow(coords)<5 || nrow(coords)>5000 || any(!is.finite(coords)) || anyDuplicated(coords))
  stop("Require 5 to 5000 distinct finite locations.")
a <- analysis[[assay]]
layer <- if (assay=="SCT") "scale.data" else "data"
if (!layer %in% Layers(a)) stop("Use normalized expression or SCT residuals.")
expr <- LayerData(a,layer=layer)
features <- intersect(features,rownames(expr))
expr <- as.matrix(expr[features,rownames(coords),drop=FALSE])
if (!nrow(expr) || any(!is.finite(expr))) stop("Missing or invalid expression matrix.")
expr <- expr[apply(expr,1,stats::sd)>0,,drop=FALSE]
if (!nrow(expr)) stop("No variable genes.")
weights <- 1/as.matrix(stats::dist(coords))^2
diag(weights) <- 0
tests <- t(vapply(seq_len(nrow(expr)),function(i) {
  fit <- ape::Moran.I(expr[i,],weights)
  c(fit$observed,fit$p.value)
},numeric(2)))
if (any(!is.finite(tests))) stop("Moran statistics could not be estimated.")
results <- data.frame(gene=rownames(expr),morans_i=tests[,1],p_value=tests[,2])
results$fdr <- stats::p.adjust(results$p_value,method="BH")
feature_meta <- data.frame(MoransI_observed=tests[,1],MoransI_p.value=tests[,2],row.names=rownames(expr))
analysis[[assay]] <- SeuratObject::AddMetaData(a,metadata=feature_meta)
results <- results[order(-results$morans_i), ]
top <- head(results$gene, params[["top"]])

write_output("analysis", analysis)
write_output("summary", list(
  features_tested = nrow(results),
  n_fdr_below_0_05 = sum(results$fdr < 0.05, na.rm = TRUE),
  top_feature = results$gene[[1]],
  top_morans_i = results$morans_i[[1]],
  assay = assay,
  image = image
))
write_output("results", results)
plot <- if (inherits(analysis[[image]], "FOV") && !inherits(analysis[[image]], c("VisiumV1", "VisiumV2"))) {
  ImageFeaturePlot(analysis, features = head(top, 6), fov = image)
} else {
  SpatialFeaturePlot(analysis, features = head(top, 6), ncol = 3, alpha = c(0.1, 1), images = image)
}
write_output("figure", plot, width = 12, height = 8)
