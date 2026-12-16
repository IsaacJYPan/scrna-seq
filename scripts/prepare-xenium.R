# Add Xenium cell geometry in barcode order to a copy of a 10x v3 feature H5.
# This preparation runs locally before upload, outside the analysis worker.
prepare_xenium <- function(matrix_path, cells_path, output_path) {
  if (file.exists(output_path)) stop("Choose a new output path.")
  cells <- utils::read.csv(cells_path, colClasses="character", check.names=FALSE,
                          stringsAsFactors=FALSE, row.names=NULL)
  fields <- c("x_centroid","y_centroid","cell_area","nucleus_area")
  if (!all(c("cell_id",fields) %in% names(cells)) || anyDuplicated(names(cells)))
    stop("Expected unique Xenium cell IDs, centroid and area columns.")
  if (anyNA(cells$cell_id) || anyDuplicated(cells$cell_id) || any(!nzchar(cells$cell_id)))
    stop("Missing or duplicate cell IDs.")
  temp <- tempfile(pattern="xenium-",tmpdir=dirname(output_path),fileext=".h5")
  if (!file.copy(matrix_path,temp,copy.mode=FALSE)) stop("Could not copy HDF5 input.")
  on.exit(unlink(temp))
  h5 <- hdf5r::H5File$new(temp,mode="r+")
  tryCatch({
    if (h5$exists("matrix/cairn_xenium_v1")) stop("Input already contains Xenium geometry.")
    ids <- h5[["matrix/barcodes"]][]
    if (anyDuplicated(ids) || !setequal(ids,cells$cell_id)) stop("Matrix and cell IDs must match exactly.")
    values <- cells[match(ids,cells$cell_id),fields,drop=FALSE]
    geo <- as.matrix(data.frame(lapply(values,as.numeric)))
    if (any(!is.finite(geo)) || anyDuplicated(geo[,1:2,drop=FALSE]))
      stop("Use finite areas and distinct finite centroids.")
    h5[["matrix/cairn_xenium_v1"]] <- geo
  },finally=h5$close_all())
  if (!file.copy(temp,output_path,overwrite=FALSE)) stop("Could not write new output file.")
  invisible(output_path)
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=3) stop("Usage: Rscript scripts/prepare-xenium.R cell_feature_matrix.h5 cells.csv.gz output.h5")
  prepare_xenium(args[1],args[2],args[3])
}
