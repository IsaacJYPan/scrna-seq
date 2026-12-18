# Keep only aggregate diagnostics. Match assigned Q20 gene totals to the matrix.
summarize_xenium <- function(path, matrix_group, ids, chunk=100000L, genes=NULL) {
  features <- matrix_group[["features/name"]][]
  types <- matrix_group[["features/feature_type"]][]
  if (anyDuplicated(features) || !any(types=="Gene Expression")) stop("Expected unique Xenium features.")
  con <- if (grepl("[.]gz$",path)) gzfile(path,"rt") else file(path,"rt")
  on.exit(close(con))
  header <- readLines(con,n=1L)
  headers <- names(read.csv(text=header,check.names=FALSE))
  fields <- c("feature_name","cell_id","qv","overlaps_nucleus")
  if (anyDuplicated(headers) || !all(fields %in% headers)) stop("Missing Xenium transcript fields.")
  retain <- !is.null(genes)
  if (retain) {
    if (!length(genes) || length(genes)>100 || anyDuplicated(genes) ||
        !all(genes %in% features[types=="Gene Expression"]) ||
        !all(c("x_location","y_location") %in% headers)) stop("Check selected genes and molecule coordinates.")
    fields <- c(fields,"x_location","y_location")
    points <- list()
    stored <- 0L
  }
  totals <- matrix(0,length(ids),3)
  unassigned <- c(0,0)
  repeat {
    lines <- readLines(con,n=chunk)
    if (!length(lines)) break
    d <- read.csv(text=c(header,lines),colClasses=ifelse(headers %in% fields,"character","NULL"),
                  check.names=FALSE,na.strings=character())
    gene <- match(d$feature_name,features)
    if (anyNA(gene)) stop("Unrecognized feature in transcripts.")
    d <- d[types[gene]=="Gene Expression",,drop=FALSE]
    cell <- match(d$cell_id,ids)
    q <- as.numeric(d$qv)
    if (any(!is.finite(q) | q<0) || any(!d$overlaps_nucleus %in% c("0","1")) ||
        any(is.na(cell) & d$cell_id!="UNASSIGNED")) stop("Check QV, nuclear overlap and cell IDs.")
    high <- q>=20
    if (retain) {
      selected <- !is.na(cell) & high & d$feature_name %in% genes
      stored <- stored+sum(selected)
      if (stored>1e6) stop("Select fewer genes to retain at most one million molecules.")
      if (any(selected)) {
        xy <- cbind(cell[selected],match(d$feature_name[selected],features),
                    as.numeric(d$x_location[selected]),as.numeric(d$y_location[selected]))
        if (any(!is.finite(xy))) stop("Invalid molecule coordinates.")
        points[[length(points)+1]] <- xy
      }
    }
    unassigned <- unassigned+c(sum(is.na(cell)),sum(is.na(cell) & high))
    totals <- totals+cbind(tabulate(cell,length(ids)),tabulate(cell[high],length(ids)),
                           tabulate(cell[high & d$overlaps_nucleus=="1"],length(ids)))
  }
  ptr <- as.numeric(matrix_group[["indptr"]][])
  indices <- matrix_group[["indices"]]
  data <- matrix_group[["data"]]
  for (start in seq.int(1,length(ids),by=5000L)) {
    rows <- start:min(start+4999L,length(ids))
    p <- ptr[c(rows,max(rows)+1)]
    if (p[1]==tail(p,1)) {
      expected <- rep(0,length(rows))
    } else {
      i <- (p[1]+1):tail(p,1)
      sums <- c(0,cumsum(data[i]*(types[indices[i]+1]=="Gene Expression")))
      expected <- diff(sums[p-p[1]+1])
    }
    if (any(expected!=totals[rows,2])) stop("Q20 gene totals differ from the cell matrix.")
  }
  if (retain) {
    if (stored<3) stop("Insufficient assigned Q20 molecules.")
    matrix_group[["cairn_molecules_v1"]] <- do.call(rbind,points)
  }
  matrix_group[["cairn_xenium_q20"]] <- totals
  matrix_group[["cairn_xenium_unassigned"]] <- unassigned
}

# Add Xenium cell geometry in barcode order to a copy of a 10x v3 feature H5.
# This preparation runs locally before upload, outside the analysis worker.
prepare_xenium <- function(matrix_path, cells_path, output_path, transcripts=NULL, gene_file=NULL) {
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
    if (!is.null(transcripts)) summarize_xenium(transcripts,h5[["matrix"]],ids,
      genes=if (!is.null(gene_file)) trimws(readLines(gene_file)) else NULL)
  },finally=h5$close_all())
  if (!file.copy(temp,output_path,overwrite=FALSE)) stop("Could not write new output file.")
  invisible(output_path)
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (!length(args) %in% 3:5) stop("Usage: Rscript scripts/prepare-xenium.R cell_feature_matrix.h5 cells.csv.gz output.h5 [transcripts.csv.gz [genes.txt]]")
  do.call(prepare_xenium,as.list(args))
}
