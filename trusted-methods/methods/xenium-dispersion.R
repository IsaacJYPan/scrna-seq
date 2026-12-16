# Bento ShapeDispersionNorm with exact polygon moments in place of raster moments.
obj <- inputs$analysis
shape <- obj@misc$xenium_shape_moments
pts <- obj@misc$xenium_molecules
if (is.null(shape) || is.null(pts)) stop("Prepare selected transcript coordinates and run Xenium morphology.")
ids <- obj@misc$xenium_molecule_ids[pts$index]
keep <- ids %in% rownames(shape) & ids %in% colnames(obj)
pts <- pts[keep,,drop=FALSE]
ids <- ids[keep]
if (!length(ids)) stop("No retained molecules.")
geom <- shape[ids,,drop=FALSE]
d2 <- (pts$x-geom$center_x)^2+(pts$y-geom$center_y)^2
group <- paste(pts$index,as.integer(pts$gene),sep="_")
totals <- rowsum(cbind(n=rep(1,length(group)),distance=d2),group,reorder=FALSE)
i <- which(!duplicated(group))
cells <- data.frame(cell=ids[i],gene=as.character(pts$gene[i]),n=totals[,1],
                    dispersion=totals[,2]/totals[,1]/geom$moment_um2[i],row.names=NULL)
cells <- cells[cells$n>=params[["min-molecules"]],,drop=FALSE]
if (!nrow(cells) || any(!is.finite(cells$dispersion))) stop("No valid cell-gene profiles at this threshold.")
genes <- do.call(rbind,lapply(split(cells,cells$gene),function(d)
  data.frame(gene=d$gene[1],n_cells=nrow(d),molecules=sum(d$n),median_dispersion=stats::median(d$dispersion))))
write_output("cells",cells)
write_output("genes",genes)
write_output("summary",list(n_cells=length(unique(cells$cell)),n_genes=nrow(genes),n_molecules=sum(cells$n)))
