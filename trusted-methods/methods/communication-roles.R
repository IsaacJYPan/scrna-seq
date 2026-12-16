# Directed pathway roles from the CellChat centrality workflow.
analysis <- inputs$analysis
meta <- analysis[[]]
column <- params[["cell-type-column"]]
if (!column %in% names(meta)) stop("Choose a cell type column.")
types <- as.character(meta[[column]])
labels <- sort(unique(types))
if (anyNA(types) || any(!nzchar(trimws(types))) || length(labels)<3 || length(labels)>30 ||
    min(table(types))<20 || length(types)>10000) stop("Use 3 to 30 populations with 20 cells each, up to 10000 cells.")
if ("sample_id" %in% names(meta) && length(unique(meta$sample_id))!=1) stop("Subset one specimen before inference.")
ids <- paste0("type",seq_along(labels))
set.seed(seed)
if (!"RNA" %in% SeuratObject::Assays(analysis)) stop("RNA counts required.")
rna <- analysis[["RNA"]]
if (inherits(rna, "Assay5")) rna <- SeuratObject::JoinLayers(rna, layers = "counts")
counts <- SeuratObject::LayerData(rna, layer = "counts")
if (!setequal(colnames(counts), rownames(meta))) stop("RNA counts must cover every cell.")
counts <- counts[, rownames(meta), drop = FALSE]
values <- if (inherits(counts, "sparseMatrix")) counts@x else counts
if (any(!is.finite(values)) || any(values < 0) || any(values != floor(values))) stop("Use raw integer counts.")
depth <- Matrix::colSums(counts)
if (any(depth == 0)) stop("Empty RNA library.")
db <- if (params[["species"]] == "human") CellChat::CellChatDB.human else CellChat::CellChatDB.mouse
db <- CellChat::subsetDB(db, search = "Secreted Signaling")
data <- log1p(counts %*% Matrix::Diagonal(x=10000/depth))
colnames(data) <- rownames(meta)
info <- data.frame(label=factor(ids[match(types,labels)],levels=ids),
                   samples=factor(rep("one",length(types))),row.names=colnames(data))
chat <- CellChat::createCellChat(object = data, meta = info, group.by = "label")
chat@DB <- db
chat <- CellChat::subsetData(chat)
if (nrow(chat@data.signaling) < 3) stop("Insufficient signaling genes. Check species and symbols.")
chat <- CellChat::identifyOverExpressedGenes(chat)
chat <- CellChat::identifyOverExpressedInteractions(chat)
if (!nrow(chat@LR$LRsig)) stop("No overexpressed ligand-receptor interactions.")
chat <- CellChat::computeCommunProb(chat, type = "triMean", seed.use = seed, nboot = 100)
prob <- chat@net$prob[ids,ids,,drop=FALSE]
prob[chat@net$pval[ids,ids,,drop=FALSE]>=.05] <- 0
path <- as.character(chat@LR$LRsig[dimnames(prob)[[3]],"pathway_name"])
if (anyNA(path) || any(!is.finite(prob))) stop("Invalid pathway assignments.")
networks <- lapply(split(seq_along(path),path),function(i) apply(prob[,,i,drop=FALSE],1:2,sum))
networks <- networks[vapply(networks,sum,numeric(1))>0]
if (!length(networks)) stop("No retained pathways at nominal p below 0.05.")
net <- array(unlist(networks,use.names=FALSE),c(length(ids),length(ids),length(networks)),
             dimnames=list(ids,ids,names(networks)))
scores <- CellChat::netAnalysis_computeCentrality(net=net,net.name=names(networks))
roles <- do.call(rbind,lapply(seq_along(scores),function(i) {
  x <- scores[[i]]
  data.frame(pathway=names(networks)[i],population=labels,outgoing=x$outdeg,incoming=x$indeg,
             betweenness=x$betweenness,pagerank=x$page_rank,row.names=NULL)
}))
if (any(!is.finite(as.matrix(roles[3:6])))) stop("Nonfinite centrality.")
write_output("roles",roles)
write_output("summary",list(n_types=length(labels),n_pathways=length(networks)))
