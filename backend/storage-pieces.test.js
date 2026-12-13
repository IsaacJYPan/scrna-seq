import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { createLocalStorageProvider } = require('./storage');

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

describe('saved versions kept in shared pieces', () => {
  let root;
  let provider;
  const matrix = crypto.randomBytes(4 * 1024 * 1024);
  const version = (label) => Buffer.concat([Buffer.from(`labels:${label};`), matrix, Buffer.from(`end:${label}`)]);
  const key = (job, project = 'proj_a') => `projects/${project}/checkpoints/${job}/checkpoint.rds`;
  const save = (job, bytes, project) => {
    const target = provider.prepareWrite(key(job, project));
    fs.writeFileSync(target, bytes);
    return { target, record: { sizeBytes: bytes.length, checksumSha256: sha(bytes) } };
  };
  const pieceFiles = (project = 'proj_a') => fs.readdirSync(path.join(root, 'projects', project, 'checkpoints', 'pieces'));

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pieces-'));
    provider = createLocalStorageProvider({ root });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('gives back the exact file and stores an unchanged matrix once', async () => {
    const first = save('job_1', version('0,1,2'));
    const second = save('job_2', version('T cells, B cells, monocytes'));
    const firstPack = await provider.packCheckpoint(key('job_1'));
    const secondPack = await provider.packCheckpoint(key('job_2'));
    expect(fs.existsSync(first.target)).toBe(false);
    expect(firstPack.addedBytes).toBeGreaterThan(matrix.length * 0.9);
    expect(secondPack.addedBytes).toBeLessThan(matrix.length * 0.6);

    for (const [job, label, { record }] of [['job_1', '0,1,2', first], ['job_2', 'T cells, B cells, monocytes', second]]) {
      expect(await provider.inspect(key(job), record)).toMatchObject(record);
      expect(provider.sizeOf(key(job))).toBe(record.sizeBytes);
      const opened = await provider.openVerifiedRead(key(job), record);
      expect(fs.readFileSync(opened.path).equals(version(label))).toBe(true);
      await opened.handle.close();
      expect(fs.existsSync(opened.path)).toBe(false);
    }
    // Saving the same analysis again adds nothing but its list.
    save('job_3', version('0,1,2'));
    expect((await provider.packCheckpoint(key('job_3'))).addedBytes).toBe(0);
  });

  it('downloads as one gzip stream without unpacking', async () => {
    const bytes = version('x');
    save('job_1', bytes);
    await provider.packCheckpoint(key('job_1'));
    const download = provider.openPackedDownload(key('job_1'));
    const parts = [];
    for await (const part of download.chunks) parts.push(part);
    const packed = Buffer.concat(parts);
    expect(packed.length).toBe(download.sizeBytes);
    expect(zlib.gunzipSync(packed).equals(bytes)).toBe(true);
  });

  it('refuses a version with a changed or missing piece, or a different record', async () => {
    const { record } = save('job_1', version('x'));
    await provider.packCheckpoint(key('job_1'));
    await expect(provider.openVerifiedRead(key('job_1'), { ...record, checksumSha256: '0'.repeat(64) }))
      .rejects.toMatchObject({ code: 'STORAGE_CHECKSUM_MISMATCH' });
    const piece = path.join(root, 'projects/proj_a/checkpoints/pieces', pieceFiles()[0]);
    fs.writeFileSync(piece, zlib.gzipSync('something else'));
    await expect(provider.inspect(key('job_1'), record)).rejects.toMatchObject({ code: 'STORAGE_CHECKSUM_MISMATCH' });
    await expect(provider.openVerifiedRead(key('job_1'), record)).rejects.toMatchObject({ code: 'STORAGE_CHECKSUM_MISMATCH' });
    fs.unlinkSync(piece);
    await expect(provider.inspect(key('job_1'), record)).rejects.toMatchObject({ code: 'STORAGE_OBJECT_MISSING' });
    expect(fs.readdirSync(path.dirname(path.join(root, key('job_1'))))).toEqual(['checkpoint.rds.pieces.json']);
  });

  it('never shares pieces between projects, and leaves compressed, small and other files whole', async () => {
    save('job_1', version('x'));
    save('job_1', version('x'), 'proj_b');
    await provider.packCheckpoint(key('job_1'));
    expect((await provider.packCheckpoint(key('job_1', 'proj_b'))).addedBytes).toBeGreaterThan(matrix.length * 0.9);
    expect(pieceFiles('proj_b').sort()).toEqual(pieceFiles().sort());

    const compressed = save('job_gz', zlib.gzipSync(version('x')));
    const small = save('job_small', Buffer.from('tiny'));
    expect(await provider.packCheckpoint(key('job_gz'))).toBeNull();
    expect(await provider.packCheckpoint(key('job_small'))).toBeNull();
    expect(await provider.packCheckpoint('projects/proj_a/artifacts/job_1/markers.csv')).toBeNull();
    expect(fs.existsSync(compressed.target) && fs.existsSync(small.target)).toBe(true);
  });

  it('removes one version without touching the pieces another still uses', async () => {
    save('job_1', version('x'));
    const kept = save('job_2', version('y'));
    await provider.packCheckpoint(key('job_1'));
    await provider.packCheckpoint(key('job_2'));
    expect(provider.remove(key('job_1'))).toBe(true);
    await expect(provider.inspect(key('job_1'))).rejects.toMatchObject({ code: 'STORAGE_OBJECT_MISSING' });
    await expect(provider.inspect(key('job_2'), kept.record)).resolves.toMatchObject(kept.record);
  });

  it('lets an unchanging file be held by another project without a second copy', async () => {
    const { target, record } = save('job_1', version('demo'));
    const copied = await provider.copyVerified(key('job_1'), key('job_9', 'proj_b'), record, { share: true });
    expect(copied).toMatchObject(record);
    expect(fs.statSync(path.join(root, key('job_9', 'proj_b'))).ino).toBe(fs.statSync(target).ino);
  });
  it('clears pieces no version uses once they are old enough, and keeps shared ones', async () => {
    save('job_1', version('a'));
    save('job_2', version('b'));
    await provider.packCheckpoint(key('job_1'));
    await provider.packCheckpoint(key('job_2'));
    const before = pieceFiles().length;
    provider.remove(key('job_1'));
    // Just written: a version could still be on its way, so nothing goes yet.
    expect((await provider.sweepUnusedPieces()).removed).toBe(0);
    const later = { now: Date.now() + 2 * 60 * 60 * 1000 };
    const swept = await provider.sweepUnusedPieces(later);
    expect(swept.removed).toBeGreaterThan(0);
    expect(swept.removed).toBeLessThan(before);
    const read = await provider.openVerifiedRead(key('job_2'));
    await read.handle.close();
    provider.remove(key('job_2'));
    await provider.sweepUnusedPieces(later);
    expect(pieceFiles()).toHaveLength(0);
  });

  it('keeps every piece while a list cannot be read, and while a copy is arriving', async () => {
    save('job_1', version('a'));
    await provider.packCheckpoint(key('job_1'));
    const count = pieceFiles().length;
    const listPath = path.join(root, 'projects', 'proj_a', 'checkpoints', 'job_1', 'checkpoint.rds.pieces.json');
    const list = fs.readFileSync(listPath, 'utf8');
    fs.writeFileSync(listPath, '{broken');
    const later = { now: Date.now() + 2 * 60 * 60 * 1000 };
    expect((await provider.sweepUnusedPieces(later)).removed).toBe(0);
    fs.renameSync(listPath, listPath.replace('.pieces.json', '.incoming.json'));
    fs.writeFileSync(listPath.replace('.pieces.json', '.incoming.json'), list);
    expect((await provider.sweepUnusedPieces(later)).removed).toBe(0);
    expect(pieceFiles()).toHaveLength(count);
  });
  it('packs older versions saved whole, but leaves recent ones and temporary copies alone', async () => {
    const old = save('job_old', version('old'));
    const recent = save('job_new', version('new'));
    const temp = path.join(path.dirname(old.target), 'restored-abc123.rds');
    fs.writeFileSync(temp, version('temp'));
    const dayAgo = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(old.target, dayAgo, dayAgo);
    fs.utimesSync(temp, dayAgo, dayAgo);
    const result = await provider.packWholeVersions();
    expect(result).toMatchObject({ packed: 1, failed: 0 });
    expect(fs.existsSync(old.target)).toBe(false);
    expect(fs.existsSync(recent.target)).toBe(true);
    expect(fs.existsSync(temp)).toBe(true);
    const info = await provider.inspect(key('job_old'), old.record);
    expect(info.sizeBytes).toBe(old.record.sizeBytes);
  });
});
