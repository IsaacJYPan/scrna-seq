suppressPackageStartupMessages(library(SeuratObject))
xy <- expand.grid(x=1:10,y=1:10)
signal <- ifelse(xy$x<=5,90,10)
signal[23] <- 10
x <- rbind(marker=signal,other=100-signal)
colnames(x) <- paste0("s",1:100)
a <- CreateSeuratObject(x,assay="Spatial")
a$x <- xy$x
a$y <- xy$y
a$field <- "A"
run <- function(a,radius=1.1,mode="metadata") {
  inputs <- list(analysis=a)
  params <- list(assay="Spatial",coordinates=mode,"x-column"="x","y-column"="y",
                 "field-column"="field",image="",gene="marker",radius=radius)
  out <- list()
  write_output <- function(name,value) out[[name]] <<- value
  sys.source("trusted-methods/methods/spatial-local-moran.R",envir=environment())
  out$locations
}
r <- run(a)
z <- log1p(signal*100)
z <- z-mean(z)
sim <- z[1]*colMeans(combn(z[-1],2))/mean(z^2)
print(r[c(1,23),])
stopifnot(abs(mean(sim)-r$expected[1])<1e-8,abs(mean((sim-mean(sim))^2)-r$variance[1])<1e-8,
          abs(r$local_I[1]-z[1]*mean(z[c(2,11)])/mean(z^2))<1e-8,r$pattern[23]=="low-high",
          r$pattern[1]=="high-high",r$pattern[100]=="low-low",all(r$FDR==p.adjust(r$p_value,"BH")))
a[["fov"]] <- CreateFOV(a[[]][c("x","y")],type="centroids",assay="Spatial")
stopifnot(identical(run(a,mode="image")$local_I,r$local_I))
for(k in c(.2,100)) stopifnot(inherits(try(run(a,k),silent=TRUE),"try-error"))
a$field[1] <- "B"
stopifnot(inherits(try(run(a),silent=TRUE),"try-error"))
