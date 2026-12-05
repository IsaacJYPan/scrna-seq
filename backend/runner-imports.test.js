import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// The runner side of importing input files from folders its owner shared.
describe('runner imports from shared folders', () => {
  let home;
  let data;
  let runner;
  const before = {};

  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-imports-home-'));
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-imports-data-'));
    before.CAIRN_RUNNER_HOME = process.env.CAIRN_RUNNER_HOME;
    process.env.CAIRN_RUNNER_HOME = home;
    const modulePath = require.resolve('../runner/cairn-runner.cjs');
    delete require.cache[modulePath];
    runner = require(modulePath);
    fs.mkdirSync(path.join(data, 'run1'));
    fs.writeFileSync(path.join(data, 'run1', 'sample.h5'), 'h5-bytes');
    fs.writeFileSync(path.join(data, 'notes.txt'), 'not an input');
    fs.writeFileSync(path.join(data, '.hidden.h5'), 'hidden');
    fs.writeFileSync(path.join(os.tmpdir(), `outside-${process.pid}.h5`), 'outside');
    fs.symlinkSync(path.join(os.tmpdir(), `outside-${process.pid}.h5`), path.join(data, 'link.h5'));
    fs.writeFileSync(path.join(home, 'runner.json'), JSON.stringify({ server: 'http://localhost', runnerToken: 't', importFolders: [fs.realpathSync(data)] }));
  });
  afterAll(() => {
    if (before.CAIRN_RUNNER_HOME === undefined) delete process.env.CAIRN_RUNNER_HOME;
    else process.env.CAIRN_RUNNER_HOME = before.CAIRN_RUNNER_HOME;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), `outside-${process.pid}.h5`), { force: true });
  });

  it('lists only input files inside shared folders, skipping hidden files and links', () => {
    const listed = runner.listImportFiles({ extensions: ['.h5'] });
    expect(listed.folders).toEqual([{ id: 0, name: path.basename(data) }]);
    expect(listed.files.map((f) => f.relativePath)).toEqual(['run1/sample.h5']);
    expect(listed.files[0]).toMatchObject({ folderId: 0, name: 'sample.h5', sizeBytes: 8 });
  });

  it('copies a chosen file into runner storage and reports its checksum', async () => {
    const key = 'projects/proj_1/datasets/ds_1/sample.h5';
    const copied = await runner.importCopy({ folderId: 0, folderName: path.basename(data), relativePath: 'run1/sample.h5', key, maxBytes: 1024 });
    expect(copied).toEqual({ key, sizeBytes: 8, checksumSha256: crypto.createHash('sha256').update('h5-bytes').digest('hex'), name: 'sample.h5' });
    expect(fs.readFileSync(runner.resolveKey(key), 'utf8')).toBe('h5-bytes');
    await expect(runner.importCopy({ folderId: 0, folderName: path.basename(data), relativePath: 'run1/sample.h5', key, maxBytes: 1024 }))
      .rejects.toMatchObject({ code: 'STORAGE_OBJECT_EXISTS' });
  });

  it('reads bounded slices of a stored file for checks on the server', () => {
    const key = 'projects/proj_1/datasets/ds_1/sample.h5';
    expect(runner.readFileRange(key, 3, 100)).toEqual({ base64: Buffer.from('bytes').toString('base64'), size: 8 });
    expect(runner.readFileRange(key, 8, 4)).toEqual({ base64: '', size: 8 });
    expect(() => runner.readFileRange(key, 9, 4)).toThrow(expect.objectContaining({ code: 'READ_RANGE_INVALID' }));
    expect(() => runner.readFileRange(key, 0, 1024 * 1024 + 1)).toThrow(expect.objectContaining({ code: 'READ_RANGE_INVALID' }));
    expect(() => runner.readFileRange('../outside.h5', 0, 4)).toThrow();
  });

  it('refuses paths that leave the folder, links, other file types and oversize files', async () => {
    const base = { folderId: 0, folderName: path.basename(data), maxBytes: 1024 };
    const key = (n) => `projects/proj_1/datasets/ds_${n}/x.h5`;
    await expect(runner.importCopy({ ...base, relativePath: '../outside.h5', key: key(2) })).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' });
    await expect(runner.importCopy({ ...base, relativePath: 'link.h5', key: key(3) })).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' });
    await expect(runner.importCopy({ ...base, relativePath: 'notes.txt', key: key(4) })).rejects.toMatchObject({ code: 'IMPORT_NOT_FOUND' });
    await expect(runner.importCopy({ ...base, relativePath: 'run1/sample.h5', key: key(5), maxBytes: 4 })).rejects.toMatchObject({ code: 'IMPORT_TOO_LARGE' });
    await expect(runner.importCopy({ ...base, folderName: 'renamed', relativePath: 'run1/sample.h5', key: key(6) })).rejects.toMatchObject({ code: 'IMPORT_FOLDER_CHANGED' });
    await expect(runner.importCopy({ ...base, folderId: 3, relativePath: 'run1/sample.h5', key: key(7) })).rejects.toMatchObject({ code: 'IMPORT_FOLDER_CHANGED' });
  });
});
