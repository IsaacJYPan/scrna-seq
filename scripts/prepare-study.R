# Explicitly attach one sample's selected design fields to a copy of its HDF5 capture.
prepare_study <- function(capture,design_csv,sample_id,output) {
  if (file.exists(output)) stop("Choose a new output path.")
  d <- utils::read.csv(design_csv,check.names=FALSE,colClasses="character",row.names=NULL,
                       na.strings=character(),nrows=10001L)
  numeric_fields <- c("time","age","exposure","adjustment")
  fields <- c(numeric_fields,"genotype","stratum")
  if (nrow(d)>10000 || anyDuplicated(names(d)) || !"sample_id" %in% names(d) ||
      !all(names(d) %in% c("sample_id",fields)) || ncol(d)<2 ||
      anyDuplicated(d$sample_id) || !sample_id %in% d$sample_id ||
      any(!grepl("^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$",d$sample_id)))
    stop("Provide unique sample IDs and supported complete design fields.")
  for (key in intersect(fields,names(d))) {
    values <- d[[key]]
    if (key %in% numeric_fields) {
      if (any(!is.finite(suppressWarnings(as.numeric(values))))) stop("Expected finite numeric fields.")
    } else if (any(!grepl("^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$",values))) stop("Invalid group labels.")
  }
  selected <- setNames(rep("",length(fields)),fields)
  keys <- intersect(fields,names(d))
  selected[keys] <- unlist(d[d$sample_id==sample_id,keys,drop=FALSE],use.names=FALSE)
  if (any(nchar(selected)>40)) stop("Limit each design value to 40 characters.")
  temp <- tempfile(tmpdir=dirname(output),fileext=".h5")
  if (!file.copy(capture,temp,copy.mode=FALSE)) stop("Could not copy capture.")
  on.exit(unlink(temp))
  h <- hdf5r::H5File$new(temp,mode="r+")
  tryCatch({
    if (!h$exists("matrix/barcodes") || h$exists("matrix/cairn_study_v1"))
      stop("Use a 10x capture without existing study fields.")
    h[["matrix/cairn_study_v1"]] <- unname(c(sample_id,selected))
  },finally=h$close_all())
  if (!file.copy(temp,output,overwrite=FALSE)) stop("Choose a new output path.")
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=4) stop("Usage: Rscript scripts/prepare-study.R capture.h5 design.csv sample_id output.h5")
  do.call(prepare_study,as.list(args))
}
