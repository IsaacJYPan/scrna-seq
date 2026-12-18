// Project the ordered columns needed by prepare-xenium.R and prepare-boundaries.R.
import { createWriteStream } from 'node:fs'
import { link, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import * as zlib from 'node:zlib'
import { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects } from 'hyparquet'

const schemas = new Map([
  ['cells', ['cell_id','x_centroid','y_centroid','cell_area','nucleus_area']],
  ['transcripts', ['feature_name','cell_id','qv','overlaps_nucleus','x_location','y_location']],
  ['cell_boundaries', ['cell_id','vertex_x','vertex_y']],
])
const compressors = {
  GZIP: (data, size) => zlib.gunzipSync(data, { maxOutputLength: size }),
  ZSTD: (data, size) => zlib.zstdDecompressSync(data, { maxOutputLength: size }),
}
const decoder = new TextDecoder('utf-8', { fatal: true })
function field(key, value) {
  if (key === 'cell_id' || key === 'feature_name' || key === 'part_id') {
    if (value instanceof Uint8Array) value = decoder.decode(value)
    if (key !== 'feature_name' && (typeof value === 'bigint' || Number.isSafeInteger(value))) value = String(value)
    if (typeof value === 'string' && value.trim() && !/[\0\r\n]/.test(value))
      return '"' + value.replaceAll('"','""') + '"'
  } else if (key === 'overlaps_nucleus') {
    if ([true,false,0,1,0n,1n].includes(value)) return Number(value)
  } else if (Number.isFinite(value) || typeof value === 'bigint') return value
  throw new Error('Invalid Xenium field ' + key)
}

async function* csv(file, columns) {
  const metadata = await parquetMetadataAsync(file)
  if (columns.includes('vertex_x') && metadata.schema.some(s => s.name === 'part_id'))
    columns = [...columns, 'part_id']
  const count = Number(metadata.num_rows)
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('Invalid row count')
  for (const key of columns) {
    if (metadata.schema.slice(1).filter(s => s.name === key).length !== 1)
      throw new Error('Expected one column named ' + key)
  }
  yield columns.join(',') + '\n'
  for (let rowStart = 0; rowStart < count; rowStart += 65536) {
    const rowEnd = Math.min(count, rowStart + 65536)
    const rows = await parquetReadObjects({file, metadata, columns, rowStart, rowEnd, compressors})
    if (rows.length !== rowEnd - rowStart) throw new Error('Incomplete Parquet read')
    yield rows.map(row => columns.map(key => field(key, row[key])).join(',')).join('\n') + '\n'
  }
}

export async function convert(kind, input, output) {
  const columns = schemas.get(kind)
  if (!columns || !input || !output?.endsWith('.csv.gz'))
    throw new Error('Expected cells|transcripts|cell_boundaries input.parquet output.csv.gz')
  const file = await asyncBufferFromFile(input)
  const dir = await mkdtemp(join(dirname(output), '.xenium-'))
  const temp = join(dir, 'data.gz')
  try {
    await pipeline(csv(file, columns), zlib.createGzip(), createWriteStream(temp, {flags:'wx', mode:0o600}))
    await link(temp, output)
  } finally {
    await rm(dir, {recursive:true})
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await convert(...process.argv.slice(2))
