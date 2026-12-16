# Construct a new common-gene capture from two local 10x HDF5 matrices.
prepare_reference <- function(reference_path,query_path,label_csv,output,positions_csv=NULL,projection_gene=NULL) {
  if (file.exists(output)) stop("Choose a new output path.")
  if (normalizePath(reference_path)==normalizePath(query_path)) stop("Use distinct reference and query inputs.")
  read_counts <- function(path) {
    file <- hdf5r::H5File$new(path,mode="r")
    on.exit(file$close_all())
    m <- file[["matrix"]]
    types <- m[["features/feature_type"]][]
    genes <- m[["features/name"]][][types=="Gene Expression"]
    genome <- unique(m[["features/genome"]][][types=="Gene Expression"])
    if (length(genome)!=1 || !nzchar(genome) || anyNA(genes) || any(!nzchar(genes)) ||
        anyDuplicated(gsub("[_|]","-",genes))) stop("Require one genome and unambiguous gene names.")
    file$close_all()
    on.exit(NULL)
    x <- Seurat::Read10X_h5(path)
    if (is.list(x)) x <- x[["Gene Expression"]]
    if (!inherits(x,"dgCMatrix") || !identical(rownames(x),genes) || anyDuplicated(colnames(x)) ||
        any(!is.finite(x@x)) || any(x@x<0 | x@x!=floor(x@x))) stop("Invalid 10x gene counts.")
    list(x=x,genome=genome)
  }
  read_meta <- function(path,fields,ids) {
    d <- utils::read.csv(path,colClasses="character",check.names=FALSE,row.names=NULL)
    if (!all(c("barcode",fields) %in% names(d)) || anyDuplicated(names(d)) ||
        anyDuplicated(d$barcode) || !setequal(d$barcode,ids)) stop("Check complete unique barcode annotations.")
    d[match(ids,d$barcode),fields,drop=FALSE]
  }
  ref <- read_counts(reference_path)
  query <- read_counts(query_path)
  if (!identical(ref$genome,query$genome)) stop("Reference and query genome names differ.")
  genes <- intersect(rownames(ref$x),rownames(query$x))
  if (!is.null(projection_gene)) {
    if (length(projection_gene)!=1 || !grepl("^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$",projection_gene) ||
        !projection_gene %in% rownames(ref$x)) stop("Choose one reference gene for projection.")
    genes <- setdiff(genes,projection_gene)
  }
  if (length(genes)<100) stop("Require at least 100 shared gene symbols.")
  labels <- read_meta(label_csv,"cell_type",colnames(ref$x))$cell_type
  if (length(unique(labels))<2 || anyNA(labels) || any(!grepl("^[A-Za-z0-9][A-Za-z0-9 ._+-]{0,63}$",labels)))
    stop("Use at least two complete cell type labels.")
  depth <- Matrix::colSums(ref$x)
  if (identical(positions_csv,"-")) positions_csv <- NULL
  if (!is.null(positions_csv)) {
    coords <- read_meta(positions_csv,c("x","y"),colnames(query$x))
    xy <- cbind(as.numeric(coords$x),as.numeric(coords$y))
    if (any(!is.finite(xy)) || anyDuplicated(xy)) stop("Require distinct numeric spot coordinates.")
  }
  counts <- cbind(ref$x[genes,,drop=FALSE],query$x[genes,,drop=FALSE])
  if (any(Matrix::colSums(counts)==0)) stop("Empty columns after matching genes.")
  message(length(genes)," shared genes from ",nrow(ref$x)," reference and ",nrow(query$x)," query genes.")
  temp <- tempfile(tmpdir=dirname(output),fileext=".h5")
  on.exit(unlink(temp))
  h <- hdf5r::H5File$new(temp,mode="w")
  tryCatch({
    m <- h$create_group("matrix")
    f <- m$create_group("features")
    f[["name"]] <- f[["id"]] <- genes
    f[["feature_type"]] <- rep("Gene Expression",length(genes))
    f[["genome"]] <- rep(ref$genome,length(genes))
    m[["barcodes"]] <- c(paste0("ref-",colnames(ref$x)),paste0("query-",colnames(query$x)))
    m[["data"]] <- counts@x
    m[["indices"]] <- counts@i
    m[["indptr"]] <- counts@p
    m[["shape"]] <- dim(counts)
    annot <- m$create_group("cairn_reference_v1")
    if (!is.null(projection_gene)) {
      annot[["projection_gene"]] <- projection_gene
      annot[["projection_counts"]] <- as.numeric(ref$x[projection_gene,])
    }
    annot[["labels"]] <- labels
    annot[["depth"]] <- unname(depth)
    if (!is.null(positions_csv)) annot[["xy"]] <- xy
  },finally=h$close_all())
  if (!file.copy(temp,output,overwrite=FALSE)) stop("Choose a new output path.")
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (!length(args) %in% 4:6) stop("Supply reference.h5 query.h5 labels.csv output.h5 [positions.csv|-] [projection_gene]")
  do.call(prepare_reference,as.list(args))
}
