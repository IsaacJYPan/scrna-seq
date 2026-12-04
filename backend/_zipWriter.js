'use strict';

// Test helper: writes a small deflated ZIP with correct CRCs, readable by the
// server's validator and by R's unzip.
const zlib = require('node:zlib');

function writeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const encoded = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const deflated = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30 + encoded.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(encoded.length, 26);
    encoded.copy(local, 30);
    locals.push(local, deflated);

    const central = Buffer.alloc(46 + encoded.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(encoded.length, 28);
    central.writeUInt32LE(offset, 42);
    encoded.copy(central, 46);
    centrals.push(central);
    offset += local.length + deflated.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length, 8);
  end.writeUInt16LE(centrals.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

// A Visium HD positions table in Space Ranger's Parquet layout.
async function visiumHdPositionsParquet(rows) {
  const { parquetWriteBuffer } = await import('hyparquet-writer');
  const column = (name, type, pick) => ({ name, type, data: rows.map(pick) });
  return Buffer.from(parquetWriteBuffer({
    columnData: [
      { name: 'barcode', data: rows.map((r) => r.barcode) },
      column('in_tissue', 'INT32', (r) => r.inTissue),
      column('array_row', 'INT32', (r) => r.row),
      column('array_col', 'INT32', (r) => r.col),
      column('pxl_row_in_fullres', 'DOUBLE', (r) => r.y),
      column('pxl_col_in_fullres', 'DOUBLE', (r) => r.x),
    ],
  }));
}

module.exports = { writeZip, visiumHdPositionsParquet };
