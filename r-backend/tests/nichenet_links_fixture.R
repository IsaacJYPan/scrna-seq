# One distinct curated receptor per ligand so a held-out edge can be checked exactly.
source("scripts/prepare-cellchat-links.R")
curated_links <- function(prior) {
  pairs <- cellchat_links("human")
  selected <- data.frame(from=c("MIF","GRN","MDK","ADM","ANXA1","PTHLH"),
                         to=c("ACKR3","SORT1","SDC1","CALCR","FPR2","PTH1R"))
  stopifnot(all(selected$from %in% colnames(prior)),nrow(merge(pairs,selected))==nrow(selected),
            !anyDuplicated(pairs),!any(grepl("_",pairs$to)),
            inherits(try(cellchat_links("other"),silent=TRUE),"try-error"))
  selected
}
