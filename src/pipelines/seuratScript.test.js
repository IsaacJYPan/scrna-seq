import { expect, it } from 'vitest';
import { seuratScript } from './seuratScript';

function readPayload(script, name) {
  const line = script.split('\n').find(value => value.startsWith(name + ' <- jsonlite::fromJSON('));
  return JSON.parse(JSON.parse(line.slice(line.indexOf('(') + 1, line.lastIndexOf(', simplifyVector'))));
}

it('embeds the shared computation and effective user choices without internal paths', () => {
  const params = { seed: 42, clusterResolution: 0.65, applyQcFilter: false };
  const script = seuratScript(params, [{ originalFilename: 'folder/sample.h5', storageKey: 'private' }]);
  expect(readPayload(script, 'params')).toEqual(params);
  expect(readPayload(script, 'inputs')).toEqual([{ file: 'sample.h5' }]);
  expect(script).not.toContain('private');
  expect(script).toContain('run_seurat_pipeline_core <- function');
  expect(script).toContain('result <- run_seurat_pipeline_core(');
});

it('preserves sample order and encodes filenames as data even for repeated basenames', () => {
  const file = 'a"b.h5';
  const script = seuratScript({}, [{ originalFilename: file }, { originalFilename: file }], [
    { sampleName: ' A ', conditionName: 'control', donorCode: 'D1' },
    { sampleName: 'B', conditionName: 'treated', batch: '2' },
  ]);
  expect(readPayload(script, 'inputs')).toEqual([
    { file, sample_name: 'A', condition_name: 'control', donor_code: 'D1' },
    { file, sample_name: 'B', condition_name: 'treated', batch: '2' },
  ]);
});
