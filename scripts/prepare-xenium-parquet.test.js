// @vitest-environment node
import { expect, it, beforeEach, afterEach } from 'vitest'
import { parquetWriteBuffer } from 'hyparquet-writer'
import { gunzipSync } from 'node:zlib'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { convert } from './prepare-xenium-parquet.mjs'

let dir, input, output
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(),'pq-'))
  input = join(dir,'in.parquet')
  output = join(dir,'out.csv.gz')
})
afterEach(() => rmSync(dir,{recursive:true}))
function write(fields) {
  const columnData = Object.entries(fields).map(([name,data]) => ({name,data}))
  writeFileSync(input,Buffer.from(parquetWriteBuffer({columnData,rowGroupSize:1})))
}
const read = () => gunzipSync(readFileSync(output)).toString()
const tx = {cell_id:['001','UNASSIGNED'],qv:[20,19.5],feature_name:['G,"a','B'],overlaps_nucleus:[true,false],x_location:[1,2],y_location:[3,4]}
it('retains transcript order across groups, QV and unassigned IDs',async () => {
  write({...tx,other:[0,1]})
  await convert('transcripts',input,output)
  expect(read()).toBe('feature_name,cell_id,qv,overlaps_nucleus,x_location,y_location\n"G,""a","001",20,1,1,3\n"B","UNASSIGNED",19.5,0,2,4\n')
})
it('keeps ordered vertices and refuses overwrite',async () => {
  write({cell_id:['a','a'],vertex_x:[3,2],vertex_y:[2,1]})
  await convert('cell_boundaries',input,output)
  await expect(convert('cell_boundaries',input,output)).rejects.toThrow(/EEXIST/)
  expect(read()).toContain('"a",3,2\n"a",2,1\n')
})
it('exports cell geometry',async () => {
  write({cell_id:['01'],x_centroid:[1],y_centroid:[2],cell_area:[5],nucleus_area:[0]})
  await convert('cells',input,output)
  expect(read()).toContain('"01",1,2,5,0')
})
it('leaves no output on malformed data',async () => {
  write({...tx,overlaps_nucleus:[0,2]})
  await expect(convert('transcripts',input,output)).rejects.toThrow(/overlaps_nucleus/)
  await expect(convert('cells',input,output)).rejects.toThrow(/x_centroid/)
  expect(readdirSync(dir)).toEqual(['in.parquet'])
})
it('preserves explicit polygon part IDs without guessing from vertex order',async () => {
  write({cell_id:['a','a'],vertex_x:[3,2],vertex_y:[2,1],part_id:['01','02']})
  await convert('cell_boundaries',input,output)
  expect(read()).toBe('cell_id,vertex_x,vertex_y,part_id\n"a",3,2,"01"\n"a",2,1,"02"\n')
})
