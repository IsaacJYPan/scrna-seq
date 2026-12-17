source("scripts/fetch-nichenet.R")
source("scripts/prepare-nichenet.R")
keys <- c("lr_network_mouse_21122021.rds","ligand_target_matrix_nsga2r_final_mouse.rds",
          "weighted_networks_nsga2r_final_mouse.rds")
mock <- function(url,path) {
  if (basename(url)=="7074291") {
    files <- lapply(keys,function(key) list(key=key,size=3,checksum="md5:900150983cd24fb0d6963f7d28e17f72"))
    jsonlite::write_json(list(files=files),path,auto_unbox=TRUE)
  } else writeBin(charToRaw(if (corrupt && basename(url)==keys[3]) "abd" else "abc"),path)
}
dest <- tempfile()
corrupt <- TRUE
stopifnot(inherits(try(fetch_nichenet("mouse",dest,mock),silent=TRUE),"try-error"),!length(list.files(dest)))
corrupt <- FALSE
stopifnot(all(file.exists(fetch_nichenet("mouse",dest,mock))),
          inherits(try(fetch_nichenet("mouse",dest,mock),silent=TRUE),"try-error"))

# Exercise the expanded capacity with more than ten million scores.
genes <- paste0("G",seq_len(10001))
ligands <- genes[1:1000]
capture <- tempfile()
h <- hdf5r::H5File$new(capture,"w")
features <- h$create_group("matrix")$create_group("features")
features[["name"]] <- genes
features[["feature_type"]] <- rep("Gene Expression",length(genes))
h$close_all()
lt <- tempfile()
lr <- tempfile()
w <- tempfile()
output <- tempfile()
saveRDS(matrix(.01,length(genes),length(ligands),dimnames=list(genes,ligands)),lt,compress=FALSE)
network <- data.frame(from=ligands,to="G1001")
saveRDS(network,lr)
weighted <- transform(network,weight=seq_along(ligands))
saveRDS(list(lr_sig=weighted[-1,]),w)
stopifnot(inherits(try(prepare_nichenet(capture,lt,lr,output,"-",w),silent=TRUE),"try-error"),!file.exists(output))
saveRDS(list(lr_sig=weighted[1000:1,]),w)
prepare_nichenet(capture,lt,lr,output,"-",w)
h <- hdf5r::H5File$new(output,"r")
p <- h[["matrix/cairn_nichenet_v1"]]
stopifnot(all(p[["scores"]]$dims==c(10001,1000)),all(p[["lr_weights"]][]==seq_along(ligands)))
h$close_all()
