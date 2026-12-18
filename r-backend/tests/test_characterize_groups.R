suppressPackageStartupMessages(library(Seurat))
set.seed(49)
h <- msigdbr::msigdbr(species="Homo sapiens",category="H")
programs <- split(h$gene_symbol,h$gs_name)
p1 <- unique(programs$HALLMARK_E2F_TARGETS)
p2 <- setdiff(programs$HALLMARK_INTERFERON_ALPHA_RESPONSE,p1)
genes <- unique(c(p1,p2,sample(unique(h$gene_symbol),900)))
group <- rep(c("A","B"),each=100)
arm <- rep(c("ctrl","case"),each=50,times=2)
x <- matrix(rpois(length(genes)*200,6),length(genes),dimnames=list(genes,paste0("cell",1:200)))
x[p1,group=="A"] <- x[p1,group=="A"]*5
x[p2,arm=="case"] <- x[p2,arm=="case"]*5
obj <- NormalizeData(CreateSeuratObject(x),verbose=FALSE)
obj$group <- group
obj$arm <- arm
run <- function(a) {
  inputs <- list(analysis=a)
  seed <- 22
  params <- list("group-column"="group",species="human",collections="hallmark",
                 "condition-column"="arm",reference="ctrl","min-cells"=20,
                 "max-cells-per-group"=500,"min-set-size"=15,"top-signals"=10,"consistent-nes"=1.3)
  out <- list()
  write_output <- function(name,value,...) out[[name]] <<- value
  sys.source("trusted-methods/methods/characterize-groups.R",envir=environment())
  out
}
out <- run(obj)
print(out$summary)
e <- out$enrichment
d <- subset(e,contrast=="case_vs_ctrl" & pathway=="HALLMARK_INTERFERON_ALPHA_RESPONSE")
print(d[,c("group","NES","padj")])
stopifnot(out$summary$n_contrasts==1,setequal(unique(out$markers$contrast),c("group_vs_rest","case_vs_ctrl")),
          nrow(d)==2,all(d$NES>1.3),all(d$padj<.05),
          any(e$group=="A" & e$contrast=="group_vs_rest" & e$pathway=="HALLMARK_E2F_TARGETS" & e$NES>1.3),
          any(out$signals$group=="all groups" & out$signals$name=="HALLMARK_INTERFERON_ALPHA_RESPONSE"))
obj$group <- "A"
stopifnot(inherits(try(run(obj),silent=TRUE),"try-error"))
