# Local preparation only. Match the file names in the nichenetr Seurat vignette.
fetch_nichenet <- function(species, destination, fetch = function(url, path) {
  if (utils::download.file(url, path, mode="wb") != 0) stop("Download failed.")
}) {
  if (!species %in% c("human","mouse")) stop("Choose human or mouse.")
  suffix <- if (species == "mouse") "_mouse" else ""
  keys <- c(sprintf("lr_network_%s_21122021.rds",species),
            paste0(c("ligand_target_matrix","weighted_networks"),"_nsga2r_final",suffix,".rds"))
  if (!dir.exists(destination) && !dir.create(destination,recursive=TRUE)) stop("Cannot create directory.")
  outputs <- file.path(destination,keys)
  if (any(file.exists(outputs))) stop("Choose a fresh destination.")
  stage <- tempfile(tmpdir=destination)
  if (!dir.create(stage)) stop("Cannot prepare staging directory.")
  on.exit(unlink(stage,recursive=TRUE))
  manifest <- file.path(stage,"metadata.json")
  fetch("https://zenodo.org/api/records/7074291",manifest)
  files <- jsonlite::read_json(manifest)$files
  staged <- file.path(stage,keys)
  for (i in seq_along(keys)) {
    item <- Filter(function(f) identical(f$key,keys[i]), files)
    if (length(item)!=1L) stop("Missing or ambiguous Zenodo file.")
    fetch(paste0("https://zenodo.org/records/7074291/files/",keys[i]),staged[i])
    if (!isTRUE(file.size(staged[i])==item[[1]]$size) ||
        !identical(paste0("md5:",tools::md5sum(staged[i])),item[[1]]$checksum))
      stop("Zenodo size or checksum mismatch for ",keys[i])
  }
  if (!all(file.copy(staged,outputs,overwrite=FALSE))) stop("Unable to publish checked files.")
  invisible(outputs)
}
if (sys.nframe()==0L) {
  options(timeout=max(1800,getOption("timeout")))
  args <- commandArgs(trailingOnly=TRUE)
  if (length(args)!=2) stop("Supply human|mouse and a destination directory.")
  fetch_nichenet(args[1],args[2])
}
