'use strict';

// First spatial workflow: one classic 10x Visium Space Ranger output bundle.
// The uploaded ZIP must contain filtered_feature_bc_matrix.h5 plus the spatial/
// image/coordinate files consumed by Seurat::Load10X_Spatial. A Visium HD
// bundle (binned_outputs/square_<NNN>um/) is analysed at one bin size.
// Image-based platforms remain a separate future contract.
const { validateSeuratPipelineParams } = require('./seuratPipeline');
const { isProjectStorageKey, projectStorageFileKey } = require('./storage');
const { codedError } = require('./codedError');

const SPATIAL_SEURAT_JOB_TYPE = 'spatial.seurat.v1';
const SPATIAL_SEURAT_DATASET_TYPE = 'visium_zip';

// binSizeUm picks the Visium HD bin (8 um or larger); classic Visium ignores it.
function validateSpatialSeuratParams(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const { binSizeUm, ...rest } = source;
  if (binSizeUm !== undefined && (!Number.isInteger(binSizeUm) || binSizeUm < 8 || binSizeUm > 100)) {
    throw codedError('INVALID_PARAMETER', "Parameter 'binSizeUm' must be a whole number of micrometres from 8 to 100.");
  }
  const validated = validateSeuratPipelineParams(input === undefined ? input : rest);
  return binSizeUm === undefined ? validated : { ...validated, binSizeUm };
}

// Visium HD stores bin positions as Parquet, which this R cannot read. The
// worker converts the chosen bin's table to the tissue_positions.csv layout
// Seurat reads, and stores it beside the job's checkpoint.
const HD_POSITION_COLUMNS = ['barcode', 'in_tissue', 'array_row', 'array_col', 'pxl_row_in_fullres', 'pxl_col_in_fullres'];

async function visiumHdPositionsCsv(parquetBytes) {
  const { parquetReadObjects } = await import('hyparquet');
  const file = parquetBytes.buffer.slice(parquetBytes.byteOffset, parquetBytes.byteOffset + parquetBytes.byteLength);
  const rows = await parquetReadObjects({ file, columns: HD_POSITION_COLUMNS });
  if (!rows.length) throw codedError('INVALID_DATASET', 'The Visium HD positions table is empty.');
  const lines = [HD_POSITION_COLUMNS.join(',')];
  for (const row of rows) {
    const barcode = String(row.barcode ?? '');
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(barcode)) throw codedError('INVALID_DATASET', 'The Visium HD positions table has an invalid barcode.');
    const numbers = HD_POSITION_COLUMNS.slice(1).map((name) => Number(row[name]));
    if (numbers.some((value) => !Number.isFinite(value))) throw codedError('INVALID_DATASET', 'The Visium HD positions table has a missing coordinate.');
    lines.push(`${barcode},${numbers.join(',')}`);
  }
  return `${lines.join('\n')}\n`;
}

// Returns null for classic Visium; for Visium HD, the chosen bin folder and the
// stored positions CSV. Without a choice the largest usable bin (fewest
// spots) is used, which keeps memory modest.
async function prepareVisiumHdInputs({ provider, dataset, binSizeUm, projectId, jobId }) {
  const { inspectZipInventory, visiumHdBins, readZipEntry, VISIUM_HD_MIN_BIN_UM, MAX_HD_POSITIONS_BYTES } = require('./datasetValidation');
  const opened = await provider.openVerifiedRead(dataset.internalStorageKey, {
    checksumSha256: dataset.sha256, sizeBytes: dataset.fileSizeBytes,
  });
  try {
    const entries = await inspectZipInventory(opened.handle, opened.stat.size);
    const bins = visiumHdBins(entries.filter((entry) => !entry.directory))
      .filter((bin) => bin.complete && bin.binSizeUm >= VISIUM_HD_MIN_BIN_UM);
    if (bins.length === 0) {
      if (binSizeUm !== undefined) throw codedError('INVALID_PARAMETERS', 'This dataset is classic Visium; bin size applies only to Visium HD.');
      return null;
    }
    const bin = binSizeUm === undefined ? bins.at(-1) : bins.find((item) => item.binSizeUm === binSizeUm);
    if (!bin) {
      throw codedError('INVALID_PARAMETERS', `This dataset has bins of ${bins.map((item) => item.binSizeUm).join(', ')} um.`);
    }
    const csv = await visiumHdPositionsCsv(await readZipEntry(opened.handle, bin.positions, MAX_HD_POSITIONS_BYTES));
    const positionsStorageKey = projectStorageFileKey(String(projectId), 'checkpoints', jobId, 'hd-tissue-positions.csv');
    // A retried attempt rewrites the table it made before.
    try { provider.remove(positionsStorageKey); } catch { /* absent */ }
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-hd-'));
    try {
      fs.writeFileSync(path.join(dir, 'positions.csv'), csv, { mode: 0o600 });
      await provider.putFileFromPath(path.join(dir, 'positions.csv'), positionsStorageKey);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return { binSizeUm: bin.binSizeUm, binDir: bin.dir.replace(/\/$/, ''), positionsStorageKey };
  } finally {
    await opened.handle.close();
  }
}

function assertSupportedSpatialSeuratDataset(dataset) {
  if (!dataset || typeof dataset !== 'object') {
    throw codedError('DATASET_NOT_FOUND', 'Spatial dataset not found.');
  }
  if (dataset.fileType !== SPATIAL_SEURAT_DATASET_TYPE) {
    throw codedError('INVALID_PARAMETERS', 'spatial.seurat.v1 supports classic 10x Visium Space Ranger ZIP bundles only.');
  }
  if (dataset.uploadStatus !== 'uploaded' || dataset.validationStatus !== 'valid'
      || typeof dataset.internalStorageKey !== 'string'
      || !isProjectStorageKey(dataset.internalStorageKey, {
        projectId: dataset.projectId, kind: 'datasets',
      })) {
    throw codedError('INVALID_PARAMETERS', 'Spatial dataset validation must pass before analysis can start.');
  }
}

function allocateSpatialSeuratCheckpointStorageKey(projectId, jobId) {
  if (typeof jobId !== 'string' || !/^job_[0-9a-f]+$/.test(jobId)) {
    throw codedError('INVALID_JOB_ID', 'A server-generated job ID is required.');
  }
  return projectStorageFileKey(String(projectId), 'checkpoints', jobId, 'spatial-checkpoint.rds');
}

module.exports = {
  SPATIAL_SEURAT_JOB_TYPE,
  SPATIAL_SEURAT_DATASET_TYPE,
  validateSpatialSeuratParams,
  visiumHdPositionsCsv,
  prepareVisiumHdInputs,
  assertSupportedSpatialSeuratDataset,
  allocateSpatialSeuratCheckpointStorageKey,
};
