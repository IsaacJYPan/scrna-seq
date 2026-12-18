import core from '../../r-backend/lib/seuratPipelineCore.R?raw';

// Encode metadata as data, never as R expressions. Supply paths at runtime so
// files from different sample directories can have identical basenames.
export function seuratScript(params, datasets, samples = []) {
  const inputs = datasets.map(({ originalFilename }, index) => {
    const row = samples[index];
    return {
      file: originalFilename?.split(/[\\/]/).pop(),
      sample_name: row?.sampleName?.trim(),
      condition_name: row?.conditionName?.trim(),
      donor_code: row?.donorCode?.trim(),
      batch: row?.batch?.trim(),
    };
  });
  const encode = value => JSON.stringify(JSON.stringify(value));
  return `# Cairn | 10x gene expression, QC through UMAP
# Run in a new directory: Rscript analysis.R path/to/sample1.h5 [path/to/sample2.h5 ...]
# Supply one path per input in the order below. Requires Seurat v5, hdf5r,
# jsonlite and digest. Harmony integration also requires harmony.
library(Seurat)
inputs <- jsonlite::fromJSON(${encode(inputs)}, simplifyVector = FALSE)
params <- jsonlite::fromJSON(${encode(params)}, simplifyVector = FALSE)
paths <- commandArgs(trailingOnly = TRUE)
if (length(paths) != length(inputs)) stop("Supply one .h5 path per input, in order.")
if (any(file.exists(c("checkpoint.rds", "summary.json")))) stop("Choose a fresh output directory.")
for (i in seq_along(inputs)) inputs[[i]]$storage_key <- normalizePath(paths[[i]], mustWork = TRUE)

${core}

read_counts <- function(path) {
  counts <- Read10X_h5(path)
  if (!is.list(counts)) return(counts)
  if ("Gene Expression" %in% names(counts)) counts[["Gene Expression"]] else counts[[1]]
}
multi <- length(inputs) > 1L
result <- run_seurat_pipeline_core(
  params, read_counts, "checkpoint.rds",
  single_input = paths[[1]],
  dataset_inputs = if (multi) inputs else NULL,
  sample_names = if (multi) vapply(inputs, "[[", character(1), "sample_name") else NULL,
  condition_names = if (multi) vapply(inputs, "[[", character(1), "condition_name") else NULL
)
jsonlite::write_json(result, "summary.json", auto_unbox = TRUE, pretty = TRUE, digits = NA)
print(sessionInfo())
`;
}

export function downloadSeuratScript(...args) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([seuratScript(...args)], { type: 'text/plain;charset=utf-8' }));
  link.download = 'analysis.R';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
