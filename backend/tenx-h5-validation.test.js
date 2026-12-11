import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { validateTenxH5 } = require('./datasetValidation');

const SIGNATURE = Buffer.from([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]);

// A version 2 superblock with 8-byte offsets: signature, version, offset size,
// length size, flags, then base, extension and end-of-file addresses.
function superblockV2(eof) {
  const head = Buffer.alloc(48);
  SIGNATURE.copy(head, 0);
  head[8] = 2;
  head[9] = 8;
  head[10] = 8;
  head.writeBigUInt64LE(0n, 12);
  head.writeBigUInt64LE(0xffffffffffffffffn, 20);
  head.writeBigUInt64LE(BigInt(eof), 28);
  return head;
}

// A version 0 superblock with 8-byte offsets.
function superblockV0(eof) {
  const head = Buffer.alloc(64);
  SIGNATURE.copy(head, 0);
  head[8] = 0;
  head[13] = 8;
  head[14] = 8;
  head.writeBigUInt64LE(BigInt(eof), 24 + 16);
  return head;
}

async function check(bytes) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cairn-h5-validation-'));
  const file = path.join(root, 'matrix.h5');
  await fs.promises.writeFile(file, bytes);
  const handle = await fs.promises.open(file, 'r');
  try {
    const stat = await handle.stat();
    return await validateTenxH5(handle, stat.size);
  } finally {
    await handle.close();
    await fs.promises.rm(root, { recursive: true, force: true });
  }
}

function padTo(head, size) {
  const bytes = Buffer.alloc(size);
  head.copy(bytes, 0);
  return bytes;
}

describe('10x .h5 upload validation', () => {
  it('accepts a complete HDF5 file', async () => {
    expect(await check(padTo(superblockV2(4096), 4096))).toEqual({ valid: true, errors: null });
    expect(await check(padTo(superblockV0(2048), 2048))).toEqual({ valid: true, errors: null });
  });

  it('accepts a file whose superblock follows a user block', async () => {
    const bytes = Buffer.alloc(512 + 1024);
    superblockV2(1024).copy(bytes, 512);
    expect((await check(bytes)).valid).toBe(true);
  });

  it('rejects a file that is not HDF5', async () => {
    const result = await check(Buffer.from('barcode,gene,count\n'.repeat(100)));
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/not a 10x HDF5/);
  });

  it('says when the file is empty', async () => {
    expect(await check(Buffer.alloc(0))).toEqual({ valid: false, errors: [expect.stringMatching(/empty \(0 bytes\)/)] });
  });

  it('rejects a tiny file', async () => {
    expect((await check(SIGNATURE)).valid).toBe(false);
  });

  it('rejects a copy cut short', async () => {
    const result = await check(padTo(superblockV2(8192), 4096));
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/incomplete/);
  });

  it('rejects an unknown superblock version', async () => {
    const head = superblockV2(4096);
    head[8] = 9;
    expect((await check(padTo(head, 4096))).errors[0]).toMatch(/not a 10x HDF5/);
  });
});
