import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { validateClassicVisiumZip } = require('./datasetValidation');
const { makeStoredZip } = require('./_testZip');

async function inspect(names) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cairn-visium-validation-'));
  const file = path.join(root, 'bundle.zip');
  await fs.promises.writeFile(file, makeStoredZip(names));
  const handle = await fs.promises.open(file, 'r');
  try {
    const stat = await handle.stat();
    return await validateClassicVisiumZip(handle, stat.size);
  } finally {
    await handle.close();
    await fs.promises.rm(root, { recursive: true, force: true });
  }
}

const VALID_VISIUM_FILES = [
  'sample/outs/filtered_feature_bc_matrix.h5',
  'sample/outs/spatial/tissue_positions.csv',
  'sample/outs/spatial/scalefactors_json.json',
  'sample/outs/spatial/tissue_lowres_image.png',
];

describe('classic Visium dataset validation', () => {
  it('accepts one nested Space Ranger output inventory', async () => {
    await expect(inspect(VALID_VISIUM_FILES)).resolves.toEqual({ valid: true, errors: null, layout: 'visium' });
  });

  it('accepts the legacy tissue position filename', async () => {
    await expect(inspect(VALID_VISIUM_FILES.map((name) => (
      name.endsWith('tissue_positions.csv') ? name.replace('tissue_positions.csv', 'tissue_positions_list.csv') : name
    )))).resolves.toEqual({ valid: true, errors: null, layout: 'visium' });
  });

  it('returns a useful validation reason when a required image is absent', async () => {
    await expect(inspect(VALID_VISIUM_FILES.filter((name) => !name.endsWith('tissue_lowres_image.png'))))
      .resolves.toEqual({
        valid: false,
        errors: ['The Visium ZIP is missing one or more required Space Ranger files.'],
      });
  });

  it('rejects traversal and duplicate archive entries before analysis', async () => {
    await expect(inspect([...VALID_VISIUM_FILES, '../outside.txt']))
      .rejects.toThrow(/unsafe entry path/i);
    await expect(inspect([...VALID_VISIUM_FILES, '..\\outside.txt']))
      .rejects.toThrow(/unsafe entry path/i);
    await expect(inspect(VALID_VISIUM_FILES.map((name) => name.replace(/\//g, '\\'))))
      .rejects.toThrow(/Compress-Archive.*File Explorer/);
    await expect(inspect([...VALID_VISIUM_FILES, VALID_VISIUM_FILES[0]]))
      .rejects.toThrow(/duplicate entries/i);
  });
});
