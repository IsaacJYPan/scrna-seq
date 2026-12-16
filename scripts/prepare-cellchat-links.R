# Local alternative ligand-receptor prior for prepare-nichenet.R.
cellchat_links <- function(species) {
  if (length(species)!=1 || !species %in% c("human","mouse")) stop("Choose human or mouse.")
  db <- if (species=="human") CellChat::CellChatDB.human else CellChat::CellChatDB.mouse
  lr <- db$interaction
  symbols <- setdiff(as.character(db$geneInfo$Symbol),rownames(db$complex))
  keep <- lr$annotation=="Secreted Signaling" & lr$ligand %in% symbols & lr$receptor %in% symbols
  pairs <- unique(data.frame(from=as.character(lr$ligand[keep]),to=as.character(lr$receptor[keep])))
  if (!nrow(pairs) || anyNA(pairs) || any(!nzchar(pairs$from) | !nzchar(pairs$to)))
    stop("Check installed CellChat database.")
  pairs <- pairs[order(pairs$from,pairs$to,method="radix"),]
  rownames(pairs) <- NULL
  attr(pairs,"source") <- paste("CellChat",utils::packageVersion("CellChat"),species,"secreted single-gene pairs")
  pairs
}
if (sys.nframe()==0L) {
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=2 || file.exists(args[2])) stop("Supply species and a new RDS path.")
  pairs <- cellchat_links(args[1])
  temp <- tempfile(tmpdir=dirname(args[2]))
  tryCatch({
    saveRDS(pairs,temp)
    if (!file.copy(temp,args[2],overwrite=FALSE)) stop("Cannot write network.")
    message(attr(pairs,"source")," (",nrow(pairs)," pairs), SHA-256 ",digest::digest(file=args[2],algo="sha256"))
  },finally=unlink(temp))
}
