import React, { useId } from 'react';

const STEPS = [
  { title: 'Input', description: 'Drop nearly empty genes and cells while loading', keys: ['minCells', 'minFeatures'] },
  { title: 'Quality control', description: 'Remove low-quality cells before normalization', keys: ['minFeaturesFilter', 'maxFeaturesFilter', 'maxPercentMt'] },
  { title: 'Normalization', description: 'Normalize RNA and pick variable genes', keys: ['scaleFactor', 'variableFeatures'] },
  { title: 'PCA', description: 'Calculate principal components', keys: ['pcaDims'] },
  { title: 'Clustering', description: 'Group cells by expression', keys: ['clusterDims', 'clusterResolution'] },
  { title: 'UMAP', description: 'Create the cell embedding', keys: ['umapDims', 'umapNeighbors', 'umapMinDist'] },
];

// Plain-language names for the Seurat pipeline parameters, shared with the
// agent study form so both describe a setting the same way.
export const SEURAT_PARAMETER_LABELS = {
  minCells: 'Min cells per gene', minFeatures: 'Min genes per cell on load',
  minFeaturesFilter: 'Min detected genes', maxFeaturesFilter: 'Max detected genes',
  maxPercentMt: 'Max mitochondrial RNA (%)', pcaDims: 'Principal components (PCs)',
  clusterDims: 'PCs for clustering', clusterResolution: 'Resolution',
  umapDims: 'PCs for UMAP', umapNeighbors: 'Neighbors', umapMinDist: 'Minimum distance',
  stopAfter: 'Stop after step', applyQcFilter: 'Apply QC filter', minCountsFilter: 'Min UMI counts',
  integrationMethod: 'Integration method', integrationBatch: 'Integrate by', normalizationMethod: 'Normalization', scaleFactor: 'Scale factor',
  variableFeatures: 'Variable genes', umapComponents: 'UMAP components', binSizeUm: 'Visium HD bin size (µm)',
};
const LABELS = SEURAT_PARAMETER_LABELS;
// One line on what each setting does, shown under its box.
const HINTS = {
  minCells: 'Genes seen in fewer cells are dropped when the file is read.',
  minFeatures: 'A rough first cut when the file is read. The QC step below sets the final limit.',
  scaleFactor: 'Counts per cell are scaled to this total before the log step. Rarely changed.',
  umapDims: 'Usually the same as PCs for clustering.',
  minFeaturesFilter: 'Fewer genes usually means an empty droplet.',
  maxFeaturesFilter: 'More genes often means two cells captured together.',
  maxPercentMt: 'Genes named MT- (human) or mt- (mouse). High values suggest dying cells.',
  variableFeatures: 'The most variable genes, used for PCA.',
  pcaDims: 'How many principal components to calculate.',
  clusterDims: 'Components used to group similar cells.',
  clusterResolution: 'Higher gives more, smaller clusters.',
  umapNeighbors: 'Higher keeps more of the overall layout.',
  umapMinDist: 'Lower packs similar cells closer together.',
};

// Spots hold several cells, so the single-cell reasons do not apply.
const SPATIAL_HINTS = {
  minFeaturesFilter: 'Fewer genes usually means a spot with little or damaged tissue.',
  maxFeaturesFilter: 'Very many genes can mean folded tissue or another artifact.',
};

export default function SeuratPipelineSettings({ params, setParams, controls, multiSample = false, spatial = false, problems = {} }) {
  const id = useId();
  const set = (key, value) => setParams(previous => ({ ...previous, [key]: value }));
  // Spatial data is measured in spots, not single cells.
  const unit = text => (spatial ? text.replace(/\bcells\b/g, 'spots').replace(/\bcell\b/g, 'spot') : text);
  const field = key => {
    const control = controls.find(control => control.key === key);
    if (!control) return null;
    const problem = problems[key];
    const messageId = `${id}-${key}-problem`;
    const inputId = `${id}-${key}`;
    const decimal = Number(control.step) > 0 && Number(control.step) < 1;
    return <div key={key} className="pipeline-parameter">
      <label htmlFor={inputId}>{unit(LABELS[key] || control.label)}</label>
      <input id={inputId} {...(decimal ? { type: 'text', inputMode: 'decimal' } : { type: 'number', min: control.min, max: control.max, step: control.step })}
        data-parameter={key} className={`input tabular-nums${problem ? ' !border-danger' : ''}`}
        aria-invalid={problem ? true : undefined} aria-describedby={problem ? messageId : undefined}
        // Decimal fields are text boxes so a comma typed as the decimal mark
        // can become a point (0,5 means 0.5) instead of being dropped.
        value={params[key]} onChange={event => set(key, decimal ? event.target.value.replace(',', '.') : event.target.value)}
        onKeyDown={event => {
          // Keep the arrow-key stepping a number box would give.
          if (!decimal || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
          const current = Number(params[key]);
          if (!Number.isFinite(current)) return;
          event.preventDefault();
          const step = Number(control.step);
          const places = String(control.step).split('.')[1]?.length || 0;
          const next = Math.min(control.max, Math.max(control.min, current + (event.key === 'ArrowUp' ? step : -step)));
          set(key, String(Number(next.toFixed(places))));
        }} />
      {HINTS[key] && <span className="block text-xs font-normal text-textMuted">{spatial && SPATIAL_HINTS[key] ? SPATIAL_HINTS[key] : unit(HINTS[key])}</span>}
      {problem && <span id={messageId} className="block text-xs font-normal text-danger">{problem}</span>}
    </div>;
  };
  return <div className="pipeline-settings">
    <ol className="divide-y divide-border">
      {STEPS.map((step, index) => <li key={step.title}>
        <section role="group" aria-labelledby={`${id}-${index}`} className="pipeline-step-row">
          <div className="pipeline-step-heading">
            <span className="pipeline-step-number" aria-hidden="true">{index + 1}.</span>
            <div><h5 id={`${id}-${index}`} className="font-semibold text-text">{step.title}</h5>
              <p className="mt-1 text-xs leading-relaxed text-textMuted">{unit(step.description)}</p></div>
          </div>
          <div className="pipeline-step-fields">
            {step.title === 'Quality control' && <label className="pipeline-qc-toggle">
              <input type="checkbox" checked={params.applyQcFilter} onChange={event => set('applyQcFilter', event.target.checked)} />
              Apply QC filter
            </label>}
            {step.title === 'Quality control' && !params.applyQcFilter
              ? <p className="self-center text-sm text-textMuted">{spatial ? 'Spot' : 'Cell'} filtering will be skipped.</p>
              : <>
                {step.title === 'Input' && spatial && <label className="pipeline-parameter">
                  <span>Visium HD bin size</span>
                  <select className="input" value={params.binSizeUm ?? ''} onChange={event => set('binSizeUm', event.target.value === '' ? null : Number(event.target.value))}>
                    <option value="">Largest available</option><option value={8}>8 µm</option><option value={16}>16 µm</option>
                  </select>
                  <span className="mt-1 block text-xs font-normal text-textMuted">Visium HD only. Smaller bins give finer detail but many more spots.</span>
                </label>}
                {step.title === 'Normalization' && <label className="pipeline-parameter">
                  <span>Normalization</span>
                  <select className="input" value={params.normalizationMethod} onChange={event => set('normalizationMethod', event.target.value)}>
                    <option value="LogNormalize">LogNormalize</option><option value="SCTransform">SCTransform</option>
                  </select>
                </label>}
                {step.title === 'Clustering' && multiSample && <label className="pipeline-parameter">
                  <span>{spatial ? 'Section integration' : 'Sample integration'}</span>
                  <select
                    className="input"
                    value={params.normalizationMethod === 'LogNormalize' ? (params.integrationMethod || 'none') : 'none'}
                    disabled={params.normalizationMethod !== 'LogNormalize'}
                    onChange={event => set('integrationMethod', event.target.value)}
                  >
                    <option value="none">{spatial ? 'None (merge sections)' : 'None (merge samples)'}</option>
                    {!spatial && <option value="cca">Seurat CCA</option>}
                    {!spatial && <option value="rpca">Seurat RPCA</option>}
                    <option value="harmony">Harmony</option>
                  </select>
                  <span className="mt-1 block text-xs font-normal text-textMuted">
                    {params.normalizationMethod !== 'LogNormalize'
                      ? 'Available with LogNormalize.'
                      : spatial
                        ? 'Corrects differences between sections for clustering and UMAP only.'
                        : 'Aligns cell types across samples for clustering and UMAP only.'}
                  </span>
                </label>}
                {step.title === 'Clustering' && multiSample && !spatial && params.normalizationMethod === 'LogNormalize' && params.integrationMethod && params.integrationMethod !== 'none' && <label className="pipeline-parameter">
                  <span>Integrate by</span>
                  <select className="input" value={params.integrationBatch || 'sample'} onChange={event => set('integrationBatch', event.target.value)}>
                    <option value="sample">Sample</option>
                    <option value="donor">Donor</option>
                    <option value="batch">Batch</option>
                  </select>
                  <span className="mt-1 block text-xs font-normal text-textMuted">Donor and batch need a value for every sample in the sample sheet.</span>
                </label>}
                {step.title === 'UMAP' && <label className="pipeline-parameter">
                  <span>UMAP components</span>
                  <select className="input" value={params.umapComponents} onChange={event => set('umapComponents', Number(event.target.value))}>
                    <option value={2}>2D</option><option value={3}>3D</option>
                  </select>
                </label>}
                {step.keys.filter(key => key !== 'scaleFactor' || params.normalizationMethod === 'LogNormalize').map(field)}
              </>}
          </div>
        </section>
      </li>)}
    </ol>
    <details className="border-t border-border px-4 py-3 sm:px-5">
      <summary className="w-fit cursor-pointer rounded text-sm font-medium text-textMuted hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Reproducibility</summary>
      <label className="pipeline-parameter mt-4 max-w-56">
        <span>Seed (default 42)</span>
        <input type="text" inputMode="numeric" className={`input tabular-nums${problems.seed ? ' !border-danger' : ''}`} placeholder="42"
          aria-invalid={problems.seed ? true : undefined} aria-describedby={problems.seed ? `${id}-seed-problem` : undefined}
          value={params.seed ?? ''} onChange={event => set('seed', event.target.value === '' ? null : event.target.value)} />
        {problems.seed && <span id={`${id}-seed-problem`} className="block text-xs font-normal text-danger">{problems.seed}</span>}
      </label>
      <p className="mt-1 text-xs text-textMuted">Runs with the same seed give the same clusters and UMAP.</p>
    </details>
  </div>;
}
