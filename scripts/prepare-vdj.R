# Attach one exact paired clonotype identifier per expression barcode.
# Run on the matching Cell Ranger filtered contig annotations before upload.
prepare_vdj <- function(matrix_path,contigs_path,lineage,output_path) {
  if (!lineage %in% c("TCR","BCR")) stop("Select TCR or BCR.")
  if (file.exists(output_path)) stop("Choose a new output path.")
  d <- utils::read.csv(contigs_path,colClasses="character",check.names=FALSE,
                       stringsAsFactors=FALSE,row.names=NULL)
  columns <- c("barcode","is_cell","high_confidence","productive","chain","v_gene","j_gene","cdr3_nt")
  if (!all(columns %in% names(d)) || anyDuplicated(names(d))) stop("Expected Cell Ranger filtered contig columns.")
  chains <- if (lineage=="TCR") c("TRA","TRB") else c("IGH","IGK","IGL")
  keep <- d$chain %in% chains
  for (field in c("is_cell","high_confidence","productive")) keep <- keep & tolower(d[[field]]) %in% c("true","1")
  d <- unique(d[keep,c("barcode","chain","v_gene","j_gene","cdr3_nt")])
  if (!nrow(d) || anyNA(d) || any(!nzchar(trimws(unlist(d)))) ||
      any(!grepl("^[ACGT]+$",d$cdr3_nt)) || any(grepl("[|]",unlist(d)))) stop("Need complete productive contig annotations.")
  temp <- tempfile(tmpdir=dirname(output_path),fileext=".h5")
  if (!file.copy(matrix_path,temp,copy.mode=FALSE)) stop("Cannot copy input matrix.")
  on.exit(unlink(temp))
  h5 <- hdf5r::H5File$new(temp,mode="r+")
  tryCatch({
    if (h5$exists("matrix/cairn_vdj_v1")) stop("Clonotypes already attached.")
    ids <- h5[["matrix/barcodes"]][]
    if (anyNA(ids) || anyDuplicated(ids) || !any(ids %in% d$barcode)) stop("Check expression and contig barcode IDs.")
    groups <- split(seq_len(nrow(d)),d$barcode)
    labels <- rep("unassigned",length(ids))
    for (i in which(ids %in% names(groups))) {
      rows <- d[groups[[ids[i]]],,drop=FALSE]
      first <- rows$chain==chains[1]
      if (nrow(rows)!=2 || sum(first)!=1) next
      key <- unlist(t(as.matrix(rows[order(!first),-1,drop=FALSE])),use.names=FALSE)
      labels[i] <- paste0(lineage,"-",digest::digest(paste(key,collapse="|"),algo="sha256",serialize=FALSE))
    }
    if (all(labels=="unassigned")) stop("No complete unambiguous pairs match expression barcodes.")
    h5[["matrix/cairn_vdj_v1"]] <- labels
  },finally=h5$close_all())
  if (!file.copy(temp,output_path,overwrite=FALSE)) stop("Cannot write output matrix.")
  invisible(output_path)
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=4) stop("Usage: Rscript scripts/prepare-vdj.R matrix.h5 filtered_contig_annotations.csv TCR|BCR output.h5")
  prepare_vdj(args[1],args[2],args[3],args[4])
}
