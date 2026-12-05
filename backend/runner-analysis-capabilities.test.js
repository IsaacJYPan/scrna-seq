import { describe, it, expect } from 'vitest';

const { capabilitiesFromHealth } = require('./runners/remoteCompute');
const { createRunnerDispatcher } = require('./runners/runnerDispatcher');
const rSetup = require('../desktop/rSetup.cjs');

const ENRICHMENT = { clusterProfiler: true, fgsea: true, AnnotationDbi: true, org_Hs_eg_db: true, org_Mm_eg_db: true, GO_db: true };

describe('analyses a runner can run', () => {
  it('reads pathway enrichment and CellChat from the runner R health report', () => {
    expect(capabilitiesFromHealth({ packages: { ...ENRICHMENT, CellChat: true } })).toEqual({ pathwayEnrichment: true, cellChat: true });
    expect(capabilitiesFromHealth({ packages: { ...ENRICHMENT, fgsea: false, CellChat: [true] } })).toEqual({ pathwayEnrichment: false, cellChat: true });
    expect(capabilitiesFromHealth({})).toEqual({ pathwayEnrichment: false, cellChat: false });
  });

  it('passes those capabilities to the job handlers when a runner claims work', async () => {
    let gate;
    const store = {
      getRunnerApiToken: async () => 'r-token',
      enqueueTask: async () => 'task-1',
      awaitTaskResult: async () => ({ ok: true, value: { status: 200, bodyText: JSON.stringify({ runtime_session_id: 'session-1234', packages: { ...ENRICHMENT, CellChat: false } }) } }),
      listActiveRunnerIds: async () => ['runner-1'],
      pruneTasks: async () => {},
    };
    const db = { query: async () => ({ rows: [{ '?column?': 1 }] }) };
    const dispatcher = createRunnerDispatcher({
      db, store, localProvider: { root: require('os').tmpdir(), resolveKey: () => { throw new Error('none'); } }, deriveRObjectStateKey: () => 'k', logger: { warn() {} },
      createWorker: (options) => { gate = options.claimGate; return { start() {}, stop: async () => {} }; },
    });
    await dispatcher.scan();
    const admission = await gate();
    expect(admission).toEqual(expect.objectContaining({ ready: true, capabilities: { pathwayEnrichment: true, cellChat: false } }));
  });
});

describe('R package installer for extra analyses', () => {
  it('installs CellChat and presto from pinned commits and Bioconductor packages with BiocManager', () => {
    const script = rSetup.installScript(['fgsea', 'CellChat', 'presto', 'NMF']);
    expect(script).toMatch(/BiocManager::install\(c\("fgsea"\)/);
    expect(script).toMatch(/install\.packages\(c\("NMF"\)/);
    const presto = script.indexOf('immunogenomics/presto@a24772a135c7895a8183b007376050556c60a05b');
    const cellchat = script.indexOf('jinworks/CellChat@a0d3b2d231d46c8787177fffeac908270c253747');
    expect(presto).toBeGreaterThan(0);
    expect(cellchat).toBeGreaterThan(presto);
  });

  it('names the analyses that missing packages disable', () => {
    expect(rSetup.unavailableAnalyses(['org.Mm.eg.db']).map((a) => a.key)).toEqual(['enrichment']);
    expect(rSetup.unavailableAnalyses(['CellChat', 'GO.db']).map((a) => a.key)).toEqual(['enrichment', 'cellchat']);
    expect(rSetup.unavailableAnalyses([])).toEqual([]);
    expect(rSetup.parseCheck('@@cairn-r {"version":"4.5.1","missing":[],"extraMissing":["CellChat"]}'))
      .toEqual({ version: '4.5.1', missing: [], extraMissing: ['CellChat'] });
  });
});
