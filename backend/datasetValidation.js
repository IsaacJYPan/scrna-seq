'use strict';

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const MAX_EOCD_SEARCH_BYTES = 65_557;
const MAX_CENTRAL_DIRECTORY_BYTES = 4 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 500;
const MAX_SELECTED_UNCOMPRESSED_BYTES = 1024 ** 3;

const VISIUM_REQUIRED_FILES = Object.freeze([
  'filtered_feature_bc_matrix.h5',
  'spatial/tissue_positions.csv (or spatial/tissue_positions_list.csv)',
  'spatial/scalefactors_json.json',
  'spatial/tissue_lowres_image.png',
]);

function validationError(message) {
  const error = new Error(message);
  error.code = 'DATASET_VALIDATION_FAILED';
  return error;
}

async function readExact(handle, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const result = await handle.read(buffer, offset, length - offset, position + offset);
    if (result.bytesRead === 0) throw validationError('The ZIP archive is truncated.');
    offset += result.bytesRead;
  }
  return buffer;
}

function safeZipEntryName(nameBytes, flags) {
  if (nameBytes.length === 0 || nameBytes.length > 240) {
    throw validationError('The ZIP archive contains an invalid entry name.');
  }
  // The required Space Ranger names are ASCII. Reject ambiguous legacy encodings
  // instead of letting different ZIP readers disagree about the selected path.
  if ((flags & 0x0800) === 0 && nameBytes.some((byte) => byte > 0x7f)) {
    throw validationError('The ZIP archive contains an unsupported entry name encoding.');
  }
  const name = nameBytes.toString('utf8');
  // Windows PowerShell's Compress-Archive writes folder names with "\". Other
  // readers treat those as part of the file name, so the ZIP is refused, but
  // with a way to make one that works.
  if (name.includes('\\') && !name.includes('..') && !/^[A-Za-z]:/.test(name) && !name.startsWith('\\')) {
    throw validationError('The ZIP uses "\\" between folder names, which Windows PowerShell\'s Compress-Archive does. Zip the outs folder again with File Explorer (right-click, Send to, Compressed (zipped) folder) or 7-Zip, and upload that.');
  }
  if (name.includes('\uFFFD') || name.includes('\0') || name.includes('\\')
      || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    throw validationError('The ZIP archive contains an unsafe entry path.');
  }
  const withoutTrailingSlash = name.endsWith('/') ? name.slice(0, -1) : name;
  const parts = withoutTrailingSlash.split('/');
  if (!withoutTrailingSlash || parts.some((part) => !part || part === '.' || part === '..')) {
    throw validationError('The ZIP archive contains an unsafe entry path.');
  }
  return name;
}

async function inspectZipInventory(handle, sizeBytes) {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 22) {
    throw validationError('The uploaded file is not a complete ZIP archive.');
  }
  const tailLength = Math.min(sizeBytes, MAX_EOCD_SEARCH_BYTES);
  const tailPosition = sizeBytes - tailLength;
  const tail = await readExact(handle, tailLength, tailPosition);
  let eocdOffset = -1;
  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) !== ZIP_EOCD_SIGNATURE) continue;
    const commentLength = tail.readUInt16LE(index + 20);
    if (tailPosition + index + 22 + commentLength === sizeBytes) {
      eocdOffset = index;
      break;
    }
  }
  if (eocdOffset < 0) throw validationError('The uploaded file is not a complete ZIP archive.');

  const diskNumber = tail.readUInt16LE(eocdOffset + 4);
  const centralDisk = tail.readUInt16LE(eocdOffset + 6);
  const diskEntries = tail.readUInt16LE(eocdOffset + 8);
  const totalEntries = tail.readUInt16LE(eocdOffset + 10);
  const centralSize = tail.readUInt32LE(eocdOffset + 12);
  const centralOffset = tail.readUInt32LE(eocdOffset + 16);
  if (diskNumber !== 0 || centralDisk !== 0 || diskEntries !== totalEntries
      || totalEntries < 1 || totalEntries > MAX_ARCHIVE_ENTRIES
      || totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw validationError('The ZIP archive layout is unsupported.');
  }
  if (centralSize < 46 || centralSize > MAX_CENTRAL_DIRECTORY_BYTES
      || centralOffset + centralSize > tailPosition + eocdOffset) {
    throw validationError('The ZIP archive inventory is invalid.');
  }

  const central = await readExact(handle, centralSize, centralOffset);
  const entries = [];
  const seen = new Set();
  let cursor = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== ZIP_CENTRAL_SIGNATURE) {
      throw validationError('The ZIP archive inventory is invalid.');
    }
    const flags = central.readUInt16LE(cursor + 8);
    const method = central.readUInt16LE(cursor + 10);
    const compressedSize = central.readUInt32LE(cursor + 20);
    const uncompressedSize = central.readUInt32LE(cursor + 24);
    const nameLength = central.readUInt16LE(cursor + 28);
    const extraLength = central.readUInt16LE(cursor + 30);
    const commentLength = central.readUInt16LE(cursor + 32);
    const externalAttributes = central.readUInt32LE(cursor + 38);
    const localHeaderOffset = central.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > central.length || (flags & 0x0001) !== 0 || ![0, 8].includes(method)
        || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff
        || localHeaderOffset === 0xffffffff || localHeaderOffset + 30 > centralOffset) {
      throw validationError('The ZIP archive contains an unsupported entry.');
    }
    const unixType = (externalAttributes >>> 16) & 0xf000;
    if (unixType === 0xa000) throw validationError('The ZIP archive contains an unsafe link.');
    const name = safeZipEntryName(central.subarray(cursor + 46, cursor + 46 + nameLength), flags);
    if (seen.has(name)) throw validationError('The ZIP archive contains duplicate entries.');
    seen.add(name);
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset, directory: name.endsWith('/') });
    cursor = next;
  }
  if (cursor !== central.length) throw validationError('The ZIP archive inventory is invalid.');

  for (const entry of entries.filter((item) => !item.directory)) {
    const local = await readExact(handle, 4, entry.localHeaderOffset);
    if (local.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) {
      throw validationError('The ZIP archive contains an invalid file entry.');
    }
  }
  return entries;
}

// Visium HD: Space Ranger writes one folder per bin size under
// binned_outputs/square_<NNN>um/, each with its own matrix, scale factors,
// images and a Parquet table of bin positions. Bins smaller than 8 um are
// too large to analyse here.
const VISIUM_HD_BIN = /^(?:(.*)\/)?square_(\d{3})um\/filtered_feature_bc_matrix\.h5$/;
const VISIUM_HD_MIN_BIN_UM = 8;
const MAX_HD_POSITIONS_BYTES = 256 * 1024 ** 2;

function visiumHdBins(files) {
  const byName = new Map(files.map((entry) => [entry.name, entry]));
  const bins = [];
  for (const entry of files) {
    const match = VISIUM_HD_BIN.exec(entry.name);
    if (!match) continue;
    const dir = entry.name.slice(0, -'filtered_feature_bc_matrix.h5'.length);
    const positions = byName.get(`${dir}spatial/tissue_positions.parquet`);
    const scalefactors = byName.get(`${dir}spatial/scalefactors_json.json`);
    const image = byName.get(`${dir}spatial/tissue_lowres_image.png`);
    bins.push({ binSizeUm: Number(match[2]), dir, matrix: entry, positions, scalefactors, image,
      complete: Boolean(positions && scalefactors && image) });
  }
  return bins.sort((a, b) => a.binSizeUm - b.binSizeUm);
}

function validateVisiumHdBins(bins) {
  const usable = bins.filter((bin) => bin.binSizeUm >= VISIUM_HD_MIN_BIN_UM);
  if (usable.length === 0) {
    return { valid: false, errors: [`Include a binned output of ${VISIUM_HD_MIN_BIN_UM} um or larger (binned_outputs/square_008um or square_016um).`] };
  }
  if (usable.some((bin) => !bin.complete)) {
    return { valid: false, errors: ['Each Visium HD bin folder needs spatial/tissue_positions.parquet, scalefactors_json.json and tissue_lowres_image.png.'] };
  }
  for (const bin of usable) {
    const parts = [bin.matrix, bin.positions, bin.scalefactors, bin.image];
    if (parts.some((entry) => entry.uncompressedSize < 1)) return { valid: false, errors: ['One or more required Visium HD files are empty.'] };
    if (bin.positions.uncompressedSize > MAX_HD_POSITIONS_BYTES
        || parts.reduce((total, entry) => total + entry.uncompressedSize, 0) > MAX_SELECTED_UNCOMPRESSED_BYTES) {
      return { valid: false, errors: [`The ${bin.binSizeUm} um bin exceeds the supported size.`] };
    }
  }
  return { valid: true, errors: null, layout: 'visium_hd', binSizesUm: usable.map((bin) => bin.binSizeUm) };
}

// Reads one stored or deflated entry found by inspectZipInventory.
async function readZipEntry(handle, entry, maxBytes) {
  if (entry.uncompressedSize > maxBytes) throw validationError('The ZIP entry is too large.');
  const header = await readExact(handle, 30, entry.localHeaderOffset);
  if (header.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) throw validationError('The ZIP archive contains an invalid file entry.');
  const dataStart = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  const compressed = await readExact(handle, entry.compressedSize, dataStart);
  const data = entry.method === 0
    ? compressed
    : require('node:zlib').inflateRawSync(compressed, { maxOutputLength: entry.uncompressedSize });
  if (data.length !== entry.uncompressedSize) throw validationError('The ZIP entry is corrupt.');
  return data;
}

async function validateClassicVisiumZip(handle, sizeBytes) {
  const entries = await inspectZipInventory(handle, sizeBytes);
  const files = entries.filter((entry) => !entry.directory);
  const hdBins = visiumHdBins(files);
  if (hdBins.length > 0) return validateVisiumHdBins(hdBins);
  const matrixEntries = files.filter((entry) => entry.name.split('/').at(-1) === 'filtered_feature_bc_matrix.h5');
  if (matrixEntries.length !== 1) {
    return { valid: false, errors: ['Include exactly one filtered_feature_bc_matrix.h5 file.'] };
  }
  const matrix = matrixEntries[0];
  const slash = matrix.name.lastIndexOf('/');
  const prefix = slash < 0 ? '' : matrix.name.slice(0, slash + 1);
  const requiredAlternatives = [
    [`${prefix}spatial/tissue_positions.csv`, `${prefix}spatial/tissue_positions_list.csv`],
    [`${prefix}spatial/scalefactors_json.json`],
    [`${prefix}spatial/tissue_lowres_image.png`],
  ];
  const byName = new Map(files.map((entry) => [entry.name, entry]));
  const missing = requiredAlternatives.filter((choices) => !choices.some((choice) => byName.has(choice)));
  if (missing.length > 0) {
    return {
      valid: false,
      errors: ['The Visium ZIP is missing one or more required Space Ranger files.'],
    };
  }
  const selected = [matrix, ...requiredAlternatives.map((choices) => byName.get(choices.find((choice) => byName.has(choice))))];
  if (selected.some((entry) => entry.uncompressedSize < 1)) {
    return { valid: false, errors: ['One or more required Visium files are empty.'] };
  }
  const uncompressedBytes = selected.reduce((total, entry) => total + entry.uncompressedSize, 0);
  if (!Number.isSafeInteger(uncompressedBytes) || uncompressedBytes > MAX_SELECTED_UNCOMPRESSED_BYTES) {
    return { valid: false, errors: ['The required Visium files exceed the supported uncompressed size.'] };
  }
  return { valid: true, errors: null, layout: 'visium' };
}

const HDF5_SIGNATURE = Buffer.from([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]);
const H5_NOT_HDF5 = 'This file is not a 10x HDF5 (.h5) file. Use the filtered_feature_bc_matrix.h5 file from Cell Ranger.';
const H5_EMPTY = 'This file is empty (0 bytes). Copy or download the .h5 file again.';
const H5_TRUNCATED = 'This .h5 file is incomplete: it is shorter than the file says it should be. Copy or download it again.';

function readUnsigned(buffer, offset, size) {
  if (offset + size > buffer.length) return null;
  let value = 0;
  for (let i = size - 1; i >= 0; i -= 1) value = value * 256 + buffer[offset + i];
  return value;
}

// Checks the HDF5 superblock: the signature (at 0 or a power-of-two offset
// after a user block) and that the file is as long as the superblock says.
// A copy cut short, or any other kind of file, fails here instead of at the
// first analysis step.
async function validateTenxH5(handle, sizeBytes) {
  if (sizeBytes === 0) return { valid: false, errors: [H5_EMPTY] };
  for (let base = 0; base + 64 <= sizeBytes; base = base === 0 ? 512 : base * 2) {
    const head = await readExact(handle, 64, base);
    if (!head.subarray(0, 8).equals(HDF5_SIGNATURE)) continue;
    const version = head[8];
    let offsetSize;
    let eofAt;
    if (version === 0 || version === 1) {
      offsetSize = head[13];
      eofAt = (version === 0 ? 24 : 28) + 2 * offsetSize;
    } else if (version === 2 || version === 3) {
      offsetSize = head[9];
      eofAt = 12 + 2 * offsetSize;
    } else {
      return { valid: false, errors: [H5_NOT_HDF5] };
    }
    if (![2, 4, 8].includes(offsetSize)) return { valid: false, errors: [H5_NOT_HDF5] };
    const eof = readUnsigned(head, eofAt, offsetSize);
    if (eof === null) return { valid: false, errors: [H5_NOT_HDF5] };
    if (base + eof > sizeBytes) return { valid: false, errors: [H5_TRUNCATED] };
    return { valid: true, errors: null };
  }
  return { valid: false, errors: [H5_NOT_HDF5] };
}

async function validateStoredDataset(provider, dataset) {
  if (dataset?.fileType !== 'visium_zip' && dataset?.fileType !== 'tenx_h5') {
    return { validationStatus: 'pending', validationErrors: null };
  }
  const opened = await provider.openVerifiedRead(dataset.internalStorageKey, {
    checksumSha256: dataset.sha256,
    sizeBytes: dataset.fileSizeBytes,
  });
  try {
    const result = dataset.fileType === 'tenx_h5'
      ? await validateTenxH5(opened.handle, opened.stat.size)
      : await validateClassicVisiumZip(opened.handle, opened.stat.size);
    return {
      validationStatus: result.valid ? 'valid' : 'invalid',
      validationErrors: result.errors,
      spatial: result.layout === 'visium_hd' ? { layout: 'visium_hd', binSizesUm: result.binSizesUm } : null,
    };
  } catch (error) {
    if (error?.code !== 'DATASET_VALIDATION_FAILED') throw error;
    return { validationStatus: 'invalid', validationErrors: [error.message] };
  } finally {
    await opened.handle.close();
  }
}

module.exports = {
  VISIUM_REQUIRED_FILES,
  VISIUM_HD_MIN_BIN_UM,
  MAX_HD_POSITIONS_BYTES,
  visiumHdBins,
  readZipEntry,
  inspectZipInventory,
  validateClassicVisiumZip,
  validateTenxH5,
  validateStoredDataset,
};
