# Lun et al. EmptyDrops, one unfiltered capture. Keep all original barcodes.
analysis <- inputs$analysis
meta <- analysis[[]]
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("Missing RNA assay.")
if (any(c("emptydrops_call","emptydrops_fdr","emptydrops_limited") %in% names(meta))) stop("Existing EmptyDrops annotations.")
if ("orig.ident" %in% names(meta) && length(unique(meta$orig.ident)) != 1) stop("Use one capture.")
rna <- analysis[["RNA"]]
if (inherits(rna,"Assay5") && length(SeuratObject::Layers(rna,search="^counts")) != 1) {
  stop("One unfiltered counts layer required.")
}
counts <- SeuratObject::LayerData(rna,layer="counts")
if (!setequal(colnames(counts),rownames(meta))) stop("Need counts for every barcode.")
counts <- counts[,rownames(meta),drop=FALSE]
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
totals <- Matrix::colSums(counts)
lower <- params[["lower"]]
retain <- params[["retain"]]
if (retain > 0 && retain <= lower) stop("Retention threshold must exceed the ambient limit.")
ambient <- totals > 0 & totals <= lower
if (sum(ambient) < 100 || sum(totals > lower) < 10 || sum(totals[ambient]) < 1000) {
  stop("Insufficient ambient or candidate droplets. Use an unfiltered raw matrix.")
}
set.seed(seed)
test <- DropletUtils::emptyDrops(counts, lower=lower, retain=if (retain == 0) Inf else retain,
                                 niters=params[["iterations"]], round=FALSE)
if (!identical(rownames(test),rownames(meta)) || any(!is.finite(test$FDR[totals > lower]))) {
  stop("Incomplete barcode tests.")
}
called <- !is.na(test$FDR) & test$FDR <= params[["fdr"]]
status <- ifelse(totals <= lower, "untested", ifelse(called, "nonempty", "unresolved"))
flags <- data.frame(emptydrops_call=status, emptydrops_fdr=test$FDR, emptydrops_limited=test$Limited,
                    row.names=rownames(meta))
analysis <- SeuratObject::AddMetaData(analysis,flags)
write_output("analysis",analysis)
write_output("summary",list(n_ambient=sum(ambient),n_tested=sum(totals>lower),n_nonempty=sum(called),
                            n_limited=sum(test$Limited & !called, na.rm=TRUE)))
