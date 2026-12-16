# Append one ordered, simple cell polygon per barcode after geometry preparation.
prepare_boundaries <- function(capture,boundaries,output) {
  if (file.exists(output)) stop("Choose a new output path.")
  d <- utils::read.csv(boundaries,colClasses="character",check.names=FALSE,
                        row.names=NULL,nrows=1000001L)
  if (nrow(d)>1e6 || anyDuplicated(names(d)) ||
      !all(c("cell_id","vertex_x","vertex_y") %in% names(d)))
    stop("Supply at most one million ordered cell vertices with cell_id, vertex_x and vertex_y.")
  temp <- tempfile(tmpdir=dirname(output),fileext=".h5")
  if (!file.copy(capture,temp,copy.mode=FALSE)) stop("Could not copy matrix.")
  on.exit(unlink(temp))
  h <- hdf5r::H5File$new(temp,mode="r+")
  tryCatch({
    if (!h$exists("matrix/cairn_xenium_v1") || h$exists("matrix/cairn_boundaries_v1"))
      stop("Start with Xenium geometry and no previous polygons.")
    ids <- h[["matrix/barcodes"]][]
    if (anyDuplicated(ids) || !setequal(ids,d$cell_id)) stop("Expected all matrix barcodes exactly.")
    index <- match(d$cell_id,ids)
    n <- tabulate(index,length(ids))
    xy <- cbind(as.numeric(d$vertex_x),as.numeric(d$vertex_y))
    if (any(n<3 | n>129) || any(!is.finite(xy))) stop("Check polygon sizes and coordinates.")
    h[["matrix/cairn_boundaries_v1"]] <- cbind(index,xy)
  },finally=h$close_all())
  if (!file.copy(temp,output,overwrite=FALSE)) stop("Choose a new output path.")
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=3) stop("Supply geometry.h5 cell_boundaries.csv.gz output.h5")
  do.call(prepare_boundaries,as.list(args))
}
