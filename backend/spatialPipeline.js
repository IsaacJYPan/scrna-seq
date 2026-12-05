'use strict';

// Spatial workflow: one or more 10x Visium Space Ranger output bundles.
// The uploaded ZIP must contain filtered_feature_bc_matrix.h5 plus the spatial/
// image/coordinate files consumed by Seurat::Load10X_Spatial. A Visium HD
// bundle (binned_outputs/square_<NNN>um/) is analysed at one bin size.
// Image-based platforms remain a separate future contract.
const { validateSeuratPipelineParams } = require('./seuratPipeline');
const { isProjectStorageKey, projectStorageFileKey } = require('./storage');
const { codedError } = require('./codedError');

const SPATIAL_SEURAT_JOB_TYPE = 'spatial.seurat.v1';
const SPATIAL_SEURAT_DATASET_TYPE = 'visium_zip';

const MAX_SPATIAL_SLICES = 8;
const DATASET_ID_PATTERN = /^ds_[0-9a-f]+$/;
const SLICE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

// Several Visium sections in one analysis: each slice is an uploaded bundle
// with its own image and a sample name, and the first is the job's dataset.
function validateSpatialSlices(raw) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_SPATIAL_SLICES) {
    throw codedError('INVALID_PARAMETER', `samples must list 2-${MAX_SPATIAL_SLICES} Visium sections.`);
  }
  const datasets = new Set();
  const names = new Set();
  return raw.map((slice, index) => {
    if (!slice || typeof slice !== 'object' || Array.isArray(slice)) throw codedError('INVALID_PARAMETER', `samples[${index}] must be an object.`);
    for (const key of Object.keys(slice)) {
      if (!['datasetId', 'sampleName'].includes(key)) throw codedError('UNKNOWN_PARAMETER', `Unknown samples[${index}] field '${key}'.`);
    }
    if (typeof slice.datasetId !== 'string' || !DATASET_ID_PATTERN.test(slice.datasetId)) throw codedError('INVALID_PARAMETER', `samples[${index}].datasetId is malformed.`);
    const sampleName = typeof slice.sampleName === 'string' ? slice.sampleName.trim().replace(/\s+/g, ' ') : '';
    if (!SLICE_NAME_PATTERN.test(sampleName)) {
      throw codedError('INVALID_PARAMETER', `samples[${index}].sampleName must be 1-40 letters, numbers, spaces, periods, underscores or hyphens.`);
    }
    if (datasets.has(slice.datasetId)) throw codedError('INVALID_PARAMETER', 'Each Visium section may be used only once.');
    if (names.has(sampleName.toLowerCase())) throw codedError('INVALID_PARAMETER', 'Section names must be unique.');
    datasets.add(slice.datasetId); names.add(sampleName.toLowerCase());
    return { datasetId: slice.datasetId, sampleName };
  });
}

// binSizeUm picks the Visium HD bin (8 um or larger); classic Visium ignores it.
// samples (optional) lists two or more sections analysed together.
const SPATIAL_QC_DEFAULTS = Object.freeze({ maxFeaturesFilter: 50000, maxPercentMt: 25 });

function validateSpatialSeuratParams(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const { binSizeUm, samples, ...rest } = source;
  if (binSizeUm !== undefined && (!Number.isInteger(binSizeUm) || binSizeUm < 8 || binSizeUm > 100)) {
    throw codedError('INVALID_PARAMETER', "Parameter 'binSizeUm' must be a whole number of micrometres from 8 to 100.");
  }
  const slices = samples === undefined ? undefined : validateSpatialSlices(samples);
  // Spots hold several cells: no single-cell upper gene cap, and a more
  // lenient mitochondrial cutoff, unless the caller sets them.
  const validated = validateSeuratPipelineParams({ ...SPATIAL_QC_DEFAULTS, ...(input === undefined ? {} : rest) });
  // Sections are corrected against each other with Harmony only, by section.
  const { integrationMethod, integrationBatch, normalizationMethod } = validated.params;
  if (integrationMethod !== 'none') {
    if (integrationMethod !== 'harmony') throw codedError('INVALID_PARAMETER', "Spatial sections can be integrated with 'harmony' only.");
    if (!slices) throw codedError('INVALID_PARAMETER', 'Harmony integration needs two or more Visium sections in samples.');
    if (integrationBatch !== 'sample') throw codedError('INVALID_PARAMETER', "Spatial sections are integrated by 'sample' (the section).");
    if (normalizationMethod !== 'LogNormalize') throw codedError('INVALID_PARAMETER', 'Sample integration runs on LogNormalize data; choose LogNormalize.');
  }
  return { ...validated, ...(binSizeUm === undefined ? {} : { binSizeUm }), ...(slices ? { samples: slices } : {}) };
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
async function prepareVisiumHdInputs({ provider, dataset, binSizeUm, projectId, jobId, fileName = 'hd-tissue-positions.csv' }) {
  const { inspectZipInventory, visiumHdBins, readZipEntry, VISIUM_HD_MIN_BIN_UM, MAX_HD_POSITIONS_BYTES } = require('./datasetValidation');
  // A bundle kept on a computer is read there in ranges; the job runs on that
  // computer, so its storage provider is the runner's.
  let opened;
  if (dataset.storedOnRunnerId) {
    if (typeof provider.openRunnerRead !== 'function' || provider.runnerId !== dataset.storedOnRunnerId) {
      throw codedError('INVALID_DATASET', 'This Visium HD bundle is kept on a computer; run it there.');
    }
    opened = provider.openRunnerRead(dataset.internalStorageKey, { sizeBytes: dataset.fileSizeBytes });
  } else {
    opened = await provider.openVerifiedRead(dataset.internalStorageKey, {
      checksumSha256: dataset.sha256, sizeBytes: dataset.fileSizeBytes,
    });
  }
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
    const positionsStorageKey = projectStorageFileKey(String(projectId), 'checkpoints', jobId, fileName);
    // A retried attempt rewrites the table it made before.
    try { await provider.remove(positionsStorageKey); } catch { /* absent */ }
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
