# Extract a bounded labeled 2 um region locally. No full-slide count matrix is loaded.
prepare_hd_region <- function(matrix_path,mask_path,output_path,shared_path=NULL) {
  if (file.exists(output_path)) stop("Choose a new output path.")
  mask <- utils::read.csv(mask_path,colClasses="character",check.names=FALSE,
                          stringsAsFactors=FALSE,row.names=NULL,nrows=100001L)
  # Optional aligned grayscale PNG instead of a shared-bin table.
  imaging <- !is.null(shared_path) && grepl("[.]png$",shared_path,ignore.case=TRUE)
  if (imaging) {
    if ("segment_id" %in% names(mask)) stop("Provide unlabeled barcodes for image segmentation.")
    mask$segment_id <- 0L
  }
  if (!all(c("barcode","segment_id") %in% names(mask)) || anyDuplicated(names(mask)) ||
      nrow(mask)<2 || nrow(mask)>100000 || anyDuplicated(mask$barcode) ||
      !all(grepl("^s_002um_[0-9]{5}_[0-9]{5}-[0-9]+$",mask$barcode)) ||
      !all(grepl("^(0|[1-9][0-9]{0,8})$",mask$segment_id)) ||
      (!imaging && length(setdiff(unique(mask$segment_id),"0"))<2))
    stop("Use 2 to 100000 unique 2 um barcodes with integer segment IDs, including at least two segments.")
  input <- hdf5r::H5File$new(matrix_path,mode="r")
  on.exit(input$close_all())
  m <- input[["matrix"]]
  ids <- m[["barcodes"]][]
  positions <- match(mask$barcode,ids)
  if (anyNA(positions) || anyDuplicated(ids)) stop("Check mask against filtered barcodes.")
  mask <- mask[order(positions),]
  if (imaging) {
    stain <- png::readPNG(shared_path)
    span <- function(start) diff(range(as.integer(substr(mask$barcode,start,start+4))))+1
    ratio <- dim(stain)/c(span(9),span(15))
    if (!is.matrix(stain) || length(stain)>4000000 || length(unique(ratio))!=1 ||
        !ratio[1] %in% 1:20 || length(unique(sub(".*-","",mask$barcode)))!=1)
      stop("Supply a registered grayscale PNG covering the exact array bounds at 1 to 20 pixels per bin.")
  } else if (!is.null(shared_path)) {
    parts <- utils::read.csv(shared_path,colClasses="character",check.names=FALSE,nrows=500001L)
    if (!all(c("barcode","segment_id","fraction") %in% names(parts)) || anyDuplicated(names(parts)) ||
        !nrow(parts) || nrow(parts)>500000 || anyDuplicated(parts[c("barcode","segment_id")]))
      stop("Supply up to 500000 unique barcode and segment pairs with overlap fractions.")
    bins <- match(parts$barcode,mask$barcode)
    fraction <- as.numeric(parts$fraction)
    if (anyNA(bins) || any(mask$segment_id[bins]!="0") || min(table(bins))<2 ||
        any(!parts$segment_id %in% setdiff(mask$segment_id,"0")) ||
        any(!is.finite(fraction)) || any(fraction<=0) || any(rowsum(fraction,bins)>1+1e-10))
      stop("Shared bins require two or more known segments with positive fractions summing to at most one.")
    shared <- cbind(bins,as.integer(parts$segment_id),fraction)
  }
  positions <- sort(positions)
  ptr <- as.numeric(m[["indptr"]][])
  if (length(ptr)!=length(ids)+1 || ptr[1]!=0 || any(diff(ptr)<0)) stop("Invalid column pointers.")
  sizes <- ptr[positions+1]-ptr[positions]
  if (sum(sizes)>1e7 || !sum(sizes)) stop("Use a smaller nonempty region with up to ten million stored values.")
  # Span adjacent columns together and skip large gaps between selected rows.
  blocks <- split(seq_along(positions),cumsum(c(TRUE,diff(positions)>1)))
  read_selected <- function(key) {
    ds <- m[[key]]
    unlist(lapply(blocks,function(ii) {
      start <- ptr[positions[min(ii)]]
      end <- ptr[positions[max(ii)]+1]
      if (end>start) ds[seq.int(start+1,end)] else integer()
    }),use.names=FALSE)
  }
  temp <- tempfile(tmpdir=dirname(output_path),fileext=".h5")
  on.exit(unlink(temp),add=TRUE)
  out <- hdf5r::H5File$new(temp,mode="w")
  tryCatch({
    dest <- out$create_group("matrix")
    features <- dest$create_group("features")
    for (key in c("name","id","feature_type","genome")) features[[key]] <- m[[paste0("features/",key)]][]
    dest[["barcodes"]] <- mask$barcode
    dest[["indptr"]] <- as.integer(c(0,cumsum(sizes)))
    dest[["shape"]] <- as.integer(c(m[["shape"]][1],nrow(mask)))
    dest[["indices"]] <- read_selected("indices")
    dest[["data"]] <- read_selected("data")
    if (imaging) dest[["cairn_hd_stain_v1"]] <- stain else if (!is.null(shared_path)) dest[["cairn_hd_shared_v1"]] <- shared
    dest[["cairn_hd_segments_v1"]] <- as.integer(mask$segment_id)
  },finally=out$close_all())
  if (!file.copy(temp,output_path,overwrite=FALSE)) stop("Cannot write output matrix.")
  invisible(output_path)
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (!length(args) %in% 3:4) stop("Usage: Rscript scripts/prepare-hd-region.R matrix.h5 labels.csv region.h5 [shared.csv or stain.png]")
  do.call(prepare_hd_region,as.list(args))
}
