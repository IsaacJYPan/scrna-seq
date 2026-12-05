// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

const { writeZip, visiumHdPositionsParquet } = require('./_zipWriter');
const { validateClassicVisiumZip } = require('./datasetValidation');
const { prepareVisiumHdInputs, validateSpatialSeuratParams } = require('./spatialPipeline');
const storage = require('./storage');

const rows = Array.from({ length: 6 }, (_, i) => ({
  barcode: `s_016um_${String(i).padStart(5, '0')}-1`, inTissue: i === 5 ? 0 : 1, row: i, col: i * 2, y: 100.5 + i, x: 200 + i,
}));

async function hdBundle({ bins = ['016', '008', '002'], drop = null } = {}) {
  const files = { 'outs/web_summary.html': '<html></html>' };
  for (const bin of bins) {
    const dir = `outs/binned_outputs/square_${bin}um/`;
    files[`${dir}filtered_feature_bc_matrix.h5`] = 'h5';
    files[`${dir}spatial/tissue_positions.parquet`] = await visiumHdPositionsParquet(rows);
    files[`${dir}spatial/scalefactors_json.json`] = '{}';
    files[`${dir}spatial/tissue_lowres_image.png`] = 'png';
  }
  if (drop) delete files[drop];
  return writeZip(files);
}

async function validate(buffer) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hd-')), 'bundle.zip');
  fs.writeFileSync(file, buffer);
  const handle = await fs.promises.open(file);
  try { return await validateClassicVisiumZip(handle, buffer.length); } finally { await handle.close(); }
}

describe('Visium HD bundles', () => {
  it('accepts the 8 and 16 um bins of a Space Ranger HD output and ignores 2 um', async () => {
    expect(await validate(await hdBundle())).toEqual({ valid: true, errors: null, layout: 'visium_hd', binSizesUm: [8, 16] });
  });

  it('explains what is missing', async () => {
    const only2 = await validate(await hdBundle({ bins: ['002'] }));
    expect(only2.valid).toBe(false);
    expect(only2.errors[0]).toContain('8 um or larger');
    const noPositions = await validate(await hdBundle({ drop: 'outs/binned_outputs/square_008um/spatial/tissue_positions.parquet' }));
    expect(noPositions.errors[0]).toContain('tissue_positions.parquet');
  });

  it('takes an optional whole-micrometre bin size alongside the pipeline settings', () => {
    expect(validateSpatialSeuratParams({ binSizeUm: 8 }).binSizeUm).toBe(8);
    expect(validateSpatialSeuratParams({}).binSizeUm).toBeUndefined();
    expect(() => validateSpatialSeuratParams({ binSizeUm: 2 })).toThrow(/binSizeUm/);
    expect(() => validateSpatialSeuratParams({ binSizeUm: 8.5 })).toThrow(/binSizeUm/);
  });

  it('converts the chosen bin positions to the CSV Seurat reads, defaulting to the largest bin', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-store-'));
    const provider = storage.createLocalStorageProvider({ root });
    const buffer = await hdBundle();
    const key = 'projects/7/datasets/ds_1/bundle.zip';
    fs.mkdirSync(path.dirname(provider.resolveKey(key)), { recursive: true });
    fs.writeFileSync(provider.resolveKey(key), buffer);
    const dataset = { internalStorageKey: key, sha256: crypto.createHash('sha256').update(buffer).digest('hex'), fileSizeBytes: buffer.length };

    const chosen = await prepareVisiumHdInputs({ provider, dataset, projectId: 7, jobId: 'job_ab' });
    expect(chosen).toMatchObject({ binSizeUm: 16, binDir: 'outs/binned_outputs/square_016um' });
    const csv = fs.readFileSync(provider.resolveKey(chosen.positionsStorageKey), 'utf8').trim().split('\n');
    expect(csv[0]).toBe('barcode,in_tissue,array_row,array_col,pxl_row_in_fullres,pxl_col_in_fullres');
    expect(csv[1]).toBe('s_016um_00000-1,1,0,0,100.5,200');
    expect(csv).toHaveLength(7);

    // A retry rewrites it; an unavailable bin is refused with the choices.
    expect((await prepareVisiumHdInputs({ provider, dataset, binSizeUm: 8, projectId: 7, jobId: 'job_ab' })).binDir).toBe('outs/binned_outputs/square_008um');
    await expect(prepareVisiumHdInputs({ provider, dataset, binSizeUm: 24, projectId: 7, jobId: 'job_ab' }))
      .rejects.toThrow('bins of 8, 16 um');
  });

  it('reads a bundle kept on a computer through the runner in small ranges', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-store-'));
    const local = storage.createLocalStorageProvider({ root });
    const buffer = await hdBundle({ bins: ['016'] });
    const reads = [];
    const provider = {
      ...local,
      runnerId: 'run_1',
      openRunnerRead: (key, { sizeBytes }) => ({
        stat: { size: sizeBytes },
        handle: {
          async read(out, offset, length, position) {
            const n = Math.min(length, 4096, buffer.length - position);
            reads.push(n);
            buffer.copy(out, offset, position, position + n);
            return { bytesRead: Math.max(n, 0), buffer: out };
          },
          async close() {},
        },
      }),
    };
    const dataset = { internalStorageKey: 'projects/7/datasets/ds_2/bundle.zip', fileSizeBytes: buffer.length, storedOnRunnerId: 'run_1' };
    const chosen = await prepareVisiumHdInputs({ provider, dataset, projectId: 7, jobId: 'job_cd' });
    expect(chosen.binSizeUm).toBe(16);
    expect(fs.readFileSync(local.resolveKey(chosen.positionsStorageKey), 'utf8').trim().split('\n')).toHaveLength(7);
    expect(reads.every((n) => n <= 4096)).toBe(true);

    // Kept on another computer than the one running the job: refused.
    await expect(prepareVisiumHdInputs({ provider, dataset: { ...dataset, storedOnRunnerId: 'run_2' }, projectId: 7, jobId: 'job_cd' }))
      .rejects.toThrow(/kept on a computer/);
  });
});
