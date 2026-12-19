import { describe, expect, it } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';

const { sanitizePipelineSummary, sanitizeCellMetadata } = require('./rBridge/summaries');
const { renderMethodsText, REFERENCES } = require('./methodsText');
const { validateWorkflowOutput } = require('./workflowOutputs');
const { validateSeuratPipelineParams } = require('./seuratPipeline');
const { spatialResultDisplayName, seuratResultDisplayName } = require('./jobs/pipelineHandlers');
const storage = require('./storage');

describe('sample integration in the multi-sample pipeline', () => {
  it('keeps spatial QC distributions without reporting clusters', () => {
    const summary = sanitizePipelineSummary({ summary: {
      completed_stage: 'qc', n_sections: 1, n_cells: 110,
      diagnostics: { sample_qc: [{ sample: 'Section 1', cells: 110, genes: { median: 410 }, mitochondrial: null }] },
    } });
    expect(summary.diagnostics.sampleQc[0]).toMatchObject({ sample: 'Section 1', cells: 110, genes: { median: 410 } });
    expect(summary.nClusters).toBeUndefined();
    expect(spatialResultDisplayName({ originalFilename: 'left.zip' }, null, {}, summary)).toBe('left.zip · spatial QC preview');
  });

  it('keeps spatial sections and the spatially variable genes in a run summary', () => {
    const out = sanitizePipelineSummary({ summary: {
      n_sections: 2, images: ['s1_A', 's2_B'],
      spatially_variable_genes: [{ gene: 'GENE024', morans_i: 0.96 }, { gene: 'bad', morans_i: 'x' }],
      neighbouring_clusters: [{ cluster_a: '1', cluster_b: '2', z: 13.8 }, { cluster_a: '1' }],
    } });
    expect(out.neighbouringClusters).toEqual([{ clusterA: '1', clusterB: '2', z: 13.8 }]);
    expect(out.nSections).toBe(2);
    expect(out.images).toEqual(['s1_A', 's2_B']);
    expect(out.spatiallyVariableGenes).toEqual([{ gene: 'GENE024', moransI: 0.96 }]);
  });

  it('accepts CCA, RPCA and Harmony across samples, donors or batches', () => {
    for (const integrationMethod of ['none', 'cca', 'rpca', 'harmony']) {
      expect(validateSeuratPipelineParams({ integrationMethod }).params.integrationMethod).toBe(integrationMethod);
    }
    expect(validateSeuratPipelineParams({}).params.integrationBatch).toBe('sample');
    expect(validateSeuratPipelineParams({ integrationBatch: 'donor' }).params.integrationBatch).toBe('donor');
    expect(() => validateSeuratPipelineParams({ integrationMethod: 'scvi' })).toThrow();
    expect(() => validateSeuratPipelineParams({ integrationBatch: 'condition' })).toThrow();
  });

  it('names an integrated result by its method and grouping', () => {
    const samples = [{ conditionName: 'control' }, { conditionName: 'IFNb' }];
    expect(seuratResultDisplayName(null, { clusterResolution: 0.8, integrationMethod: 'harmony' }, samples))
      .toBe('2 samples, 2 conditions · clusters (resolution 0.8, Harmony-integrated)');
    expect(seuratResultDisplayName(null, { clusterResolution: 0.8, integrationMethod: 'cca', integrationBatch: 'donor' }, samples))
      .toBe('2 samples, 2 conditions · clusters (resolution 0.8, CCA-integrated by donor)');
  });

  it('describes the integration and cites Harmony in the methods text', () => {
    const text = renderMethodsText({
      schema: 'cairn.reproducibility-manifest', version: 1, generatedAt: '2026-12-03T10:00:00.000Z',
      exportedAnalysisObjectId: 'ao_result', artifacts: [], experimentalDesign: { sampleBindings: [], contrasts: [] },
      jobs: [{ id: 'job_1', jobType: 'seurat.multisample.v1', status: 'completed', parameters: {
        integrationMethod: 'harmony', integrationBatch: 'donor',
        samples: [{ datasetId: 'ds_1', sampleName: 'a', conditionName: 'control' }, { datasetId: 'ds_2', sampleName: 'b', conditionName: 'IFNb' }],
      } }],
    });
    expect(text).toContain('split by donor and integrated with Harmony (RunHarmony)');
    expect(text).toContain('of the integrated reduction');
    expect(text).toContain(REFERENCES.harmony);
  });

  it('keeps the integration, the cluster mixing and the cell metadata columns of a pipeline summary', () => {
    const out = sanitizePipelineSummary({ summary: {
      n_clusters: 15,
      integration: { method: 'cca', batch: 'sample', n_batches: 6, reduction: 'integrated.cca' },
      sample_mixing: { n_clusters: 15, clusters_one_condition: 0, clusters_one_sample: 0, threshold: 0.9 },
      cell_metadata: [
        { name: 'condition', kind: 'categorical', n_levels: 2, levels: ['IFNb', 'control'] },
        { name: 'nCount_RNA', kind: 'numeric' },
        { name: 'bad name;', kind: 'categorical', levels: ['x'] },
      ],
    } });
    expect(out.integration).toEqual({ method: 'cca', batch: 'sample', nBatches: 6 });
    expect(out.clustersOneCondition).toBe(0);
    expect(out.cellMetadata).toEqual([
      { name: 'condition', kind: 'categorical', nLevels: 2, levels: ['IFNb', 'control'] },
      { name: 'nCount_RNA', kind: 'numeric' },
    ]);
  });

  it('drops column values it would have to change rather than offer them altered', () => {
    expect(sanitizeCellMetadata([{ name: 'cell_type', kind: 'categorical', n_levels: 3, levels: ['B (naive)', 'CD14+ Mono', 'x<script>'] }]))
      .toEqual([{ name: 'cell_type', kind: 'categorical', nLevels: 3, levels: ['B (naive)', 'CD14+ Mono'] }]);
  });
});

describe('library method summaries with recorded columns', () => {
  async function check(value) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wo-'));
    const provider = storage.createLocalStorageProvider({ root: dir });
    const bytes = Buffer.from(JSON.stringify(value));
    const key = 'projects/p/artifacts/job_1/summary.json';
    const source = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wo-src-')), 'summary.json');
    fs.writeFileSync(source, bytes);
    await provider.putFileFromPath(source, key);
    const sha = require('crypto').createHash('sha256').update(bytes).digest('hex');
    return validateWorkflowOutput(provider, key, { type: 'metrics', sha256: sha, sizeBytes: bytes.length });
  }
  it('accepts a summary with a bounded cell_metadata list and refuses other nested values', async () => {
    await expect(check({ n_labels: 3, cell_metadata: [{ name: 'cell_type', kind: 'categorical', n_levels: 1, levels: ['B'] }] })).resolves.toBeUndefined();
    await expect(check({ n_labels: 3, other: [1, 2] })).rejects.toThrow();
    await expect(check({ n_labels: 3, cell_metadata: [{ name: 'x', kind: 'matrix' }] })).rejects.toThrow();
  });
});

describe('agent run results', () => {
  it('report how samples were integrated as plain values', () => {
    const { boundedSummary } = require('./resourceAdmission/summaries');
    const out = boundedSummary({ summary: { nClusters: 13, integration: { method: 'cca', batch: 'donor', nBatches: 3 } } });
    expect(out).toEqual({ nClusters: 13, integrationMethod: 'cca', integrationBatch: 'donor' });
  });
});

describe('integration failures', () => {
  it('reach the person as a clear message, not a generic pipeline failure', () => {
    const { SEURAT_R_CODE_TO_DOMAIN_CODE } = require('./jobWorker');
    const { SAFE_HANDLER_DOMAIN_MESSAGES } = require('./jobs/jobErrors');
    for (const code of Object.values(SEURAT_R_CODE_TO_DOMAIN_CODE)) expect(SAFE_HANDLER_DOMAIN_MESSAGES[code]).toBeTruthy();
    expect(SAFE_HANDLER_DOMAIN_MESSAGES[SEURAT_R_CODE_TO_DOMAIN_CODE.integration_package_missing]).toMatch(/harmony/);
    const core = fs.readFileSync(path.join(__dirname, '..', 'r-backend', 'lib', 'seuratPipelineCore.R'), 'utf8');
    const plumber = fs.readFileSync(path.join(__dirname, '..', 'r-backend', 'plumber.R'), 'utf8');
    expect(core).toContain('integration needs the harmony R package');
    expect(plumber).toContain('integration needs the harmony R package');
  });
});
