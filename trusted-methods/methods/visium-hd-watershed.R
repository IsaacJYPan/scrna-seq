# EBImage watershed of a registered bright nuclear stain.
obj <- inputs$analysis
bundle <- obj@misc$hd_stain
if (is.null(bundle) || !setequal(bundle$barcodes,colnames(obj)))
  stop("Prepare a registered 2 um stain region and retain every bin through QC.")
meta <- obj[[]]
if (any(meta$segment_id!=0)) stop("Existing segment labels.")
image <- bundle$image
row <- meta$array_row-min(meta$array_row)
col <- meta$array_col-min(meta$array_col)
scale <- dim(image)/c(max(row)+1,max(col)+1)
if (length(unique(scale))!=1 || !scale[1] %in% 1:20) stop("Inconsistent array registration.")
s <- scale[1]
mask <- image>params[["threshold"]]
if (all(mask) || !any(mask)) stop("Threshold must separate foreground from background.")
labels <- EBImage::watershed(EBImage::distmap(mask),tolerance=params[["tolerance"]]*s/2)
labels <- as.matrix(labels)
labels <- matrix(as.integer(labels),nrow(image))
areas <- tabulate(labels)*(2/s)^2
# For even pixel scales take the lower-right central pixel.
id <- labels[cbind(row*s+floor(s/2)+1,col*s+floor(s/2)+1)]
keep <- which(areas>=params[["min-area"]] & areas<=params[["max-area"]])
id[!id %in% keep] <- 0L
used <- sort(unique(id[id>0]))
if (length(used)<2) stop("Fewer than two nuclei with sampled bin centers.")
obj$segment_id <- id
cells <- data.frame(segment_id=used,area_um2=areas[used],bins=tabulate(id)[used])
write_output("analysis",obj)
write_output("nuclei",cells)
write_output("assignments",data.frame(barcode=rownames(meta),segment_id=id))
write_output("summary",list(n_segments=length(used),n_assigned=sum(id>0),n_background=sum(id==0)))
