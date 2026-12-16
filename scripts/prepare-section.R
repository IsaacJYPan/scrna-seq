# Attach per-barcode landmarks to one section before a multi-sample upload.
prepare_section <- function(capture,positions,output) {
  if (file.exists(output)) stop("Choose a new output path.")
  tab <- utils::read.csv(positions,colClasses="character",check.names=FALSE,
                         row.names=NULL,na.strings=character(),nrows=200001L)
  if (!all(c("barcode","x","y","landmark") %in% names(tab)) || anyDuplicated(names(tab)) ||
      nrow(tab)>200000 || anyDuplicated(tab$barcode)) stop("Expected unique section barcodes and x,y,landmark.")
  xy <- cbind(as.numeric(tab$x),as.numeric(tab$y))
  labels <- trimws(tab$landmark)
  if (any(!is.finite(xy)) || anyDuplicated(xy) || anyNA(labels) ||
      any(!grepl("^[A-Za-z0-9_.-]{0,64}$",labels)) || anyDuplicated(labels[nzchar(labels)]))
    stop("Use distinct finite coordinates and unique nonblank landmark IDs.")
  temp <- tempfile(tmpdir=dirname(output),fileext=".h5")
  on.exit(unlink(temp))
  if (!file.copy(capture,temp,copy.mode=FALSE)) stop("Cannot copy section.")
  h <- hdf5r::H5File$new(temp,mode="r+")
  tryCatch({
    m <- h[["matrix"]]
    if (any(vapply(c("cairn_section_v1","cairn_xenium_v1","cairn_reference_v1","cairn_hd_segments_v1"),
                   function(key) m$exists(key),logical(1)))) stop("Start from an original section.")
    ids <- m[["barcodes"]][]
    if (anyDuplicated(ids) || !setequal(ids,tab$barcode)) stop("Cover every section barcode exactly once.")
    order <- match(ids,tab$barcode)
    group <- m$create_group("cairn_section_v1")
    group[["xy"]] <- xy[order,,drop=FALSE]
    group[["landmark"]] <- labels[order]
    for (key in intersect(c("cell_type","niches"),names(tab))) {
      values <- trimws(tab[[key]])
      if (anyNA(values) || any(!grepl("^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$",values)))
        stop("Supply complete short labels for ",key," or omit the column.")
      group[[key]] <- values[order]
    }
  },finally=h$close_all())
  if (!file.copy(temp,output,overwrite=FALSE)) stop("Cannot write output.")
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=3) stop("Supply matrix.h5 positions.csv section.h5")
  do.call(prepare_section,as.list(args))
}
