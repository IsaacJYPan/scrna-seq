# Spatial CellChat with a physical interaction range for secreted signals.
analysis <- inputs$analysis
meta <- analysis[[]]
assay <- params[["assay"]]
if (!assay %in% SeuratObject::Assays(analysis)) stop("Select an assay with raw counts.")
rna <- analysis[[assay]]
if (inherits(rna,"Assay5") && length(SeuratObject::Layers(rna,search="^counts"))!=1) stop("Use one count layer.")
counts <- SeuratObject::LayerData(rna,layer="counts")
if (params[["coordinates"]] == "metadata") meta <- meta[colnames(counts),,drop=FALSE]
if (params[["coordinates"]] == "metadata") {
  columns <- c(params[["x-column"]], params[["y-column"]], params[["field-column"]])
  if (anyDuplicated(columns) || !all(columns %in% names(meta))) {
    stop("Choose distinct x, y, field columns.")
  }
  xy <- meta[columns[1:2]]
  field <- as.character(meta[[columns[3]]])
} else {
  image <- params[["image"]]
  images <- SeuratObject::Images(analysis)
  if (!nzchar(image) && length(images) == 1) image <- images[1]
  if (!image %in% images) stop("Select one existing image explicitly when multiple images are present.")
  coords <- SeuratObject::GetTissueCoordinates(analysis[[image]])
  ids <- if ("cell" %in% names(coords)) as.character(coords$cell) else rownames(coords)
  if (!all(c("x", "y") %in% names(coords)) || anyDuplicated(ids) || !all(ids %in% rownames(meta))) {
    stop("Expected one x/y centroid per cell. Supply metadata coordinates instead.")
  }
  xy <- coords[c("x", "y")]
  meta <- meta[ids, , drop = FALSE]
  field <- rep(image, nrow(meta))
}
if (anyNA(field) || length(unique(field)) != 1 || any(!nzchar(trimws(field)))) stop("Analyze one field at a time.")
if (nrow(xy)<50 || !all(vapply(xy,is.numeric,logical(1))) || any(!is.finite(as.matrix(xy))) ||
    anyDuplicated(xy) || qr(cbind(1,as.matrix(xy)))$rank < 3) stop("Need 50 unique noncollinear locations.")
if (!all(rownames(meta) %in% colnames(counts))) stop("Image and assay barcodes must match.")
counts <- counts[,rownames(meta),drop=FALSE]
values <- if (inherits(counts,"sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values<0) || any(values!=floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth<=0)) stop("Remove empty locations.")
column <- params[["cell-type-column"]]
if (!column %in% names(meta)) stop("Select an annotated cell type column.")
types <- as.character(meta[[column]])
labels <- sort(unique(types))
if (anyNA(types) || any(!nzchar(trimws(types))) || length(labels)<2 || length(labels)>30 ||
    min(table(types))<20 || length(types)>10000) stop("Require 2 to 30 cell types with 20 cells each and at most 10000 cells.")
ids <- paste0("type",seq_along(labels))
set.seed(seed)
db <- if (params[["species"]] == "human") CellChat::CellChatDB.human else CellChat::CellChatDB.mouse
db <- CellChat::subsetDB(db, search = "Secreted Signaling")
data <- log1p(counts %*% Matrix::Diagonal(x=10000/depth))
colnames(data) <- rownames(meta)
info <- data.frame(label=factor(ids[match(types,labels)],levels=ids),
                   samples=factor(field),row.names=colnames(data))
positions <- as.matrix(xy)
rownames(positions) <- rownames(meta)
chat <- CellChat::createCellChat(object=data,meta=info,group.by="label",datatype="spatial",
                                 coordinates=positions,spatial.factors=data.frame(ratio=params[["ratio"]],tol=0))
chat@DB <- db
chat <- CellChat::subsetData(chat)
if (nrow(chat@data.signaling)<3) stop("Check panel coverage and species.")
chat <- CellChat::identifyOverExpressedGenes(chat)
chat <- CellChat::identifyOverExpressedInteractions(chat)
if (!nrow(chat@LR$LRsig)) stop("No eligible interactions.")
chat <- CellChat::computeCommunProb(chat,type="truncatedMean",trim=.1,distance.use=FALSE,
  interaction.range=params[["range"]],contact.dependent=FALSE,k.min=10,seed.use=seed,nboot=100)
prob <- chat@net$prob[ids,ids,,drop=FALSE]
p <- chat@net$pval[ids,ids,,drop=FALSE]
if (any(!is.finite(prob)) || any(!is.finite(p))) stop("Nonfinite CellChat weights.")
ij <- expand.grid(sender=labels,receiver=labels,stringsAsFactors=FALSE)
ij$weight <- as.vector(apply(prob*(p<.05),1:2,sum))
ij$n_signals <- as.vector(apply(p<.05,1:2,sum))
write_output("results",ij)
write_output("summary",list(n_types=length(labels),n_interactions=dim(prob)[3],n_edges=sum(ij$weight>0)))
