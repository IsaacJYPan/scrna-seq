import React from 'react';
import { ArrowRight } from 'lucide-react';

// The step to open once a core step has run. UMAP points at marker genes:
// the integration step is optional and the UMAP page explains when to use it.
export const NEXT_STEP = {
  qc: ['normalize', 'Normalize'],
  normalize: ['pca', 'PCA'],
  pca: ['cluster', 'Cluster'],
  cluster: ['umap', 'UMAP'],
  umap: ['deg', 'Marker genes'],
  integrate: ['cluster', 'Re-run Cluster'],
};

export default function NextStepButton({ step, done, setActiveTab, className = '' }) {
  const next = NEXT_STEP[step];
  if (!done || !next || !setActiveTab) return null;
  return (
    <button type="button" className={`btn btn-primary inline-flex items-center gap-2 ${className}`} onClick={() => setActiveTab(next[0])}>
      {next[0] === 'cluster' && step === 'integrate' ? next[1] : `Next: ${next[1]}`} <ArrowRight size={15} aria-hidden="true" />
    </button>
  );
}
