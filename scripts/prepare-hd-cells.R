# Collapse an entire filtered Space Ranger 2 um matrix locally, before upload.
# Keep the barcode map and sparse segment totals in memory, stream the bin counts.
prepare_hd_cells <- function(matrix_path,mask_path,output_path,block_size=50000L) {
  if (file.exists(output_path)) stop("Choose a new output path.")
  input <- hdf5r::H5File$new(matrix_path,mode="r")
  on.exit(input$close_all())
  m <- input[["matrix"]]
  ids <- m[["barcodes"]][]
  n <- length(ids)
  if (anyDuplicated(ids) || !all(grepl("^s_002um_[0-9]{5}_[0-9]{5}-[0-9]+$",ids)) ||
      length(unique(sub(".*-","",ids)))!=1) stop("Use one filtered 2 um section.")
  mask <- utils::read.csv(mask_path,colClasses="character",row.names=NULL,
                          check.names=FALSE,nrows=n+1)
  if (anyDuplicated(names(mask)) || !all(c("barcode","segment_id") %in% names(mask)) ||
      nrow(mask)!=n || anyDuplicated(mask$barcode) ||
      any(!grepl("^(0|[1-9][0-9]{0,8})$",mask$segment_id)))
    stop("Assign each barcode exactly once with a numeric segment ID or 0 for background.")
  label <- as.integer(mask$segment_id[match(ids,mask$barcode)])
  cells <- sort(unique(label[label>0]))
  if (anyNA(label) || length(cells)<2 || length(cells)>200000)
    stop("Check barcode coverage and use 2 to 200000 segments.")
  j <- match(label,cells,nomatch=0L)
  take <- j>0
  coords <- 2*cbind(as.numeric(substr(ids[take],15,19)),as.numeric(substr(ids[take],9,13)))
  xy <- rowsum(coords,j[take])/tabulate(j,length(cells))
  if (any(!is.finite(xy)) || anyDuplicated(xy)) stop("Check segment centroids.")
  ptr <- as.numeric(m[["indptr"]][])
  shape <- as.numeric(m[["shape"]][])
  data <- m[["data"]]
  index <- m[["indices"]]
  if (length(shape)!=2 || shape[2]!=n || shape[1]!=length(m[["features/id"]][]) ||
      any(m[["features/feature_type"]][]!="Gene Expression") ||
      length(ptr)!=n+1 || ptr[1]!=0 || any(diff(ptr)<0) || any(ptr!=floor(ptr)) ||
      ptr[n+1]!=data$dims || ptr[n+1]!=index$dims) stop("Invalid gene expression matrix.")
  total <- Matrix::sparseMatrix(i=integer(),j=integer(),x=numeric(),dims=c(shape[1],length(cells)))
  background <- 0
  start <- 1
  while (start<=n) {
    end <- min(n,start+block_size-1)
    while (ptr[end+1]-ptr[start]>2e6 && end>start) end <- floor((end+start)/2)
    if (ptr[end+1]>ptr[start]) {
      block <- seq(ptr[start]+1,ptr[end+1])
      x <- as.numeric(data[block])
      i <- as.numeric(index[block])+1
      if (any(!is.finite(x)) || any(x<0 | x!=floor(x)) ||
          any(!is.finite(i)) || any(i<1 | i>shape[1] | i!=floor(i))) stop("Invalid stored UMI or index.")
      dest <- rep(j[start:end],diff(ptr[start:(end+1)]))
      use <- dest>0
      background <- background+sum(x[!use])
      chunk <- Matrix::sparseMatrix(i=i[use],j=dest[use],x=x[use],dims=dim(total))
      total <- total+chunk
    }
    start <- end+1
  }
  if (any(Matrix::colSums(total)==0) || any(total@x>.Machine$integer.max))
    stop("Remove empty segments and check integer count limits.")
  temp <- tempfile(tmpdir=dirname(output_path),fileext=".h5")
  on.exit(unlink(temp),add=TRUE)
  out <- hdf5r::H5File$new(temp,mode="w")
  tryCatch({
    dest <- out$create_group("matrix")
    features <- dest$create_group("features")
    for (key in c("name","id","feature_type","genome")) features[[key]] <- m[[paste0("features/",key)]][]
    dest[["barcodes"]] <- paste0("segment-",cells)
    dest[["indptr"]] <- total@p
    dest[["shape"]] <- dim(total)
    dest[["indices"]] <- total@i
    dest[["data"]] <- as.integer(total@x)
    section <- dest$create_group("cairn_section_v1")
    section[["xy"]] <- xy
    section[["landmark"]] <- rep("",length(cells))
  },finally=out$close_all())
  if (!file.copy(temp,output_path,overwrite=FALSE)) stop("Cannot write segment matrix.")
  c(bins=n,segments=length(cells),assigned_umi=sum(total@x),background_umi=background)
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=3) stop("Supply filtered.h5 labels.csv cells.h5")
  print(do.call(prepare_hd_cells,as.list(args)))
}
