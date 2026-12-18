# Local only. Read RDS files only from a trusted source after verifying checksums.
prepare_nichenet <- function(capture, matrix_rds, network_rds, output, candidates=NULL, weighted_rds=NULL) {
  if (file.exists(output)) stop("Choose a new output path.")
  lt <- readRDS(matrix_rds)
  lr <- readRDS(network_rds)
  if (!is.matrix(lt) || nrow(lt)<=ncol(lt) || !is.numeric(lt) || is.null(rownames(lt)) || is.null(colnames(lt)) ||
      anyDuplicated(rownames(lt)) || anyDuplicated(colnames(lt)) ||
      !is.data.frame(lr) || !all(c("from","to") %in% names(lr)))
    stop("Expected named target by ligand matrix with more targets than ligands and a from/to network.")
  temp <- tempfile(tmpdir=dirname(output),fileext=".h5")
  if (!file.copy(capture,temp,copy.mode=FALSE)) stop("Could not copy capture.")
  on.exit(unlink(temp))
  h <- hdf5r::H5File$new(temp,mode="r+")
  tryCatch({
    m <- h[["matrix"]]
    types <- m[["features/feature_type"]][]
    genes <- m[["features/name"]][][types=="Gene Expression"]
    if (m$exists("cairn_nichenet_v1") || anyDuplicated(gsub("[_|]","-",genes)))
      stop("Use a fresh capture with unique gene symbols.")
    targets <- intersect(rownames(lt),genes)
    ligands <- intersect(colnames(lt),genes)
    if (!is.null(candidates) && candidates!="-") ligands <- intersect(ligands,trimws(readLines(candidates)))
    network <- unique(data.frame(from=as.character(lr$from),to=as.character(lr$to)))
    network <- network[network$from %in% ligands & network$to %in% genes,,drop=FALSE]
    ligands <- intersect(ligands,network$from)
    if (length(targets)<20 || length(ligands)<2 || length(targets)*length(ligands)>4e7 ||
        nrow(network)>1e5) stop("Check symbols, species and candidate list. Limit to forty million scores.")
    scores <- lt[targets,ligands,drop=FALSE]
    if (any(!is.finite(scores)) || any(scores<0)) stop("Invalid regulatory potentials.")
    dest <- m$create_group("cairn_nichenet_v1")
    if (!is.null(weighted_rds)) {
      w <- readRDS(weighted_rds)$lr_sig
      if (!is.data.frame(w) || !all(c("from","to","weight") %in% names(w)) || !is.numeric(w$weight))
        stop("Expected weighted_networks$lr_sig with from, to and numeric weight.")
      key <- function(d) paste(d$from,d$to,sep="\r")
      matched <- w[key(w) %in% key(network),c("from","to","weight")]
      matched <- unique(matched)
      if (anyDuplicated(key(matched))) stop("Conflicting ligand-receptor weights.")
      weights <- matched$weight[match(key(network),key(matched))]
      if (any(!is.finite(weights)) || any(weights<0)) stop("Use a matched weighted network covering all selected pairs.")
      dest[["lr_weights"]] <- weights
      dest[["weights_sha256"]] <- digest::digest(file=weighted_rds,algo="sha256")
    }
    dest[["scores"]] <- scores
    dest[["targets"]] <- match(targets,genes)
    dest[["ligands"]] <- match(ligands,genes)
    dest[["pairs"]] <- cbind(match(network$from,genes),match(network$to,genes))
    dest[["sha256"]] <- unname(vapply(c(matrix_rds,network_rds),function(path)
      digest::digest(file=path,algo="sha256"),character(1)))
  },finally=h$close_all())
  if (!file.copy(temp,output,overwrite=FALSE)) stop("Choose a new output path.")
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (!length(args) %in% 4:6) stop("Supply capture.h5 matrix.rds network.rds output.h5 [ligands.txt or -] [weighted_networks.rds]")
  do.call(prepare_nichenet,as.list(args))
}
