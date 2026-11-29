import { describe, it, expect } from 'vitest';
const { followOnsForRun } = require('./automation/automationRoutes');

const actor = (capabilities) => ({ delegation: { projectId: 'proj_1', capabilities } });
const approvals = { listApprovedForProject: async () => [
  { id: 'rel_qc', key: 'seurat-qc-cluster', title: 'QC', inputs: [{ kind: 'dataset' }] },
  { id: 'rel_markers', key: 'seurat-markers', title: 'Markers', inputs: [{ kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'] }] },
  { id: 'rel_fig', key: 'standard-figures', title: 'Figures', parameterSchema: { recipe: { values: ['figure_umap', 'figure_qc'] } },
    inputs: [{ kind: 'analysis_object', fromReleases: ['seurat-qc-cluster'] }] },
] };
const studies = { listForAgent: async () => [{ id: 'study_fig', name: 'Figures of 0.8', releaseId: 'rel_fig', variations: { recipe: ['figure_umap'] } }] };

describe('run inspection follow-ons', () => {
  it('names the approved steps that read this result and the open studies to run them in', async () => {
    const run = { release: { key: 'seurat-qc-cluster' }, acceptance: 'accepted' };
    const followOns = await followOnsForRun({ approvals, studies }, actor(['results.inspect', 'workflow.plan']), run);
    expect(followOns.map((f) => f.key)).toEqual(['seurat-markers', 'standard-figures']);
    expect(followOns[1]).toMatchObject({ figureRecipes: ['figure_umap', 'figure_qc'], openStudies: [{ studyId: 'study_fig' }] });
    expect(followOns[0].openStudies).toEqual([]);
    expect(followOns[0].next).toMatch(/open a study/);
  });

  it('explains that follow-ons need an accepted result, and lists no studies without workflow.plan', async () => {
    const run = { release: { key: 'seurat-qc-cluster' }, acceptance: 'none' };
    const followOns = await followOnsForRun({ approvals, studies }, actor(['results.inspect']), run);
    expect(followOns.every((f) => f.openStudies.length === 0)).toBe(true);
    expect(followOns[0].next).toMatch(/person accepted/);
    expect(await followOnsForRun({ approvals, studies }, actor([]), { release: { key: 'standard-figures' } })).toEqual([]);
  });
});
