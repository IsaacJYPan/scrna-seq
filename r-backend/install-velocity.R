# Pinned upstream code with two build fixes for hardened Linux toolchains.
sha <- "83e6ed92c2d9c9640122dcebf8ebbb5788165a21"
archive <- tempfile(fileext=".tar.gz")
download.file(paste0("https://codeload.github.com/velocyto-team/velocyto.R/tar.gz/",sha),archive,mode="wb")
untar(archive,exdir=tempdir())
path <- file.path(tempdir(),paste0("velocyto.R-",sha))
patch_source <- function(name,old,new) {
  file <- file.path(path,"src",name)
  lines <- readLines(file)
  stopifnot(sum(grepl(old,lines,fixed=TRUE))==1L)
  writeLines(sub(old,new,lines,fixed=TRUE),file)
}
patch_source("routines.cpp","Rf_warning(es.str().c_str());",'Rf_warning("%s", es.str().c_str());')
# No source files call Boost.
patch_source("Makevars","-lboost_filesystem -lboost_system","")
remotes::install_local(path,upgrade="never",build=FALSE)
