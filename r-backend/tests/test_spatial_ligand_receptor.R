suppressPackageStartupMessages(library(SeuratObject))
xy <- expand.grid(x=1:10,y=1:10)
signal <- ifelse(xy$x<=5,20,1)
x <- rbind(CXCL12=signal,CXCR4=signal,reverse=21-signal,background=79-signal)
colnames(x) <- paste0("c",1:100)
a <- CreateSeuratObject(x,assay="Spatial")
a$field <- "one"
a$x <- xy$x
a$y <- xy$y
run <- function(o,partner="CXCR4",radius=1.01,mode="metadata") {
  inputs <- list(analysis=o)
  seed <- 95
  params <- list(assay="Spatial",coordinates=mode,"field-column"="field","x-column"="x","y-column"="y",
                 image="",ligand="CXCL12",receptor=partner,radius=radius,permutations=999)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-ligand-receptor.R",envir=environment())
  out$summary
}
z <- run(a)
print(z)
a[["fov"]] <- CreateFOV(a[[]][c("x","y")],type="centroids",assay="Spatial")
stopifnot(z$n_edges==180,abs(z$moran-160/180)<1e-8,z$p_value==.001,
          identical(run(a,mode="image"),z),abs(run(a,"reverse")$moran+z$moran)<1e-8,
          grepl("distinct",tryCatch(run(a,"CXCL12"),error=conditionMessage)),
          grepl("neighbors",tryCatch(run(a,radius=.5),error=conditionMessage)))
a$field[1] <- "two"
stopifnot(grepl("one field",tryCatch(run(a),error=conditionMessage)))
