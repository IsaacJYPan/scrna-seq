import React, { useState } from 'react';
import { ShieldCheck, Database, Table, Info, CheckCircle, Clipboard as ClipboardList, RefreshCw, AlertTriangle } from 'lucide-react';
import { publicErrorMessage } from '../publicError';
import { readWhileBusy } from '../hooks/useObjectInfo';
import PageHeader from '../components/PageHeader';

// The server sends percentages as numbers or as text such as "1.5657%".
export function percent(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number.parseFloat(String(value));
  if (!Number.isFinite(number)) return String(value);
  return `${number.toFixed(number >= 10 ? 1 : 2)}%`;
}

export default function Validation({ callApi, datasetInfo, currentWs: _currentWs }) {
  const [loading, setLoading] = useState(false);
  const [metrics, setMetrics] = useState(null);
  const [error, setError] = useState(null);

  if (!datasetInfo) return (
     <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center opacity-40 max-w-sm">
           <ShieldCheck size={64} className="mx-auto text-slate-400 mb-6" />
           <p className="text-lg font-medium text-white mb-2">Validation Offline</p>
           <p className="text-xs text-textMuted font-semibold leading-loose">Load a dataset to validate pipeline state.</p>
        </div>
     </div>
  );

  const performSanityCheck = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await readWhileBusy(callApi, '/validate', undefined, {}, {
        operation: 'validation',
        useCache: false
      });

      if (data?.error || !data?.result) {
        setError(publicErrorMessage(data?.error, 'Validation could not be completed. Try again.'));
        return;
      }
      setMetrics(data.result);
    } catch (err) {
      setError(publicErrorMessage(err, 'Validation could not be completed. Try again.'));
    } finally {
      setLoading(false);
    }
  };

  const pipelineCheck = (has) => (
    <span className={`shrink-0 whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold tracking-widest border ${has ? 'bg-success/10 text-success border-success/30' : 'bg-slate-800 text-slate-400 border-slate-700'}`}>
      {has ? '✓ DONE' : 'PENDING'}
    </span>
  );

  return (
    <div className="page-scroll flex flex-col custom-scrollbar">
      <PageHeader title="Validation" description="A quick check that the selected dataset looks as expected: its size, typical cell quality and which steps are done." className="mb-6 border-b border-border pb-5" actions={<button
          onClick={performSanityCheck}
          disabled={loading}
          className="btn btn-primary shrink-0 whitespace-nowrap"
        >
          {loading ? <RefreshCw className="animate-spin" size={18} /> : <ClipboardList size={18} />}
          {loading ? 'Checking…' : (metrics ? 'Check again' : 'Check dataset')}
        </button>} />

      {error && (
        <div role="alert" className="shrink-0 rounded-xl border p-4 mb-6 bg-danger/10 border-danger text-danger flex items-start gap-3">
          <AlertTriangle size={18} className="shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0 flex-1 flex flex-col sm:flex-row sm:items-start gap-3">
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium break-words">{error}</p>
              {metrics && (
                <p className="mt-1">Showing the numbers from the last successful check.</p>
              )}
            </div>
            <button onClick={performSanityCheck} disabled={loading} className="btn btn-secondary shrink-0 self-start whitespace-nowrap">
              Try again
            </button>
          </div>
        </div>
      )}

      {loading && (
        <p role="status" className="shrink-0 text-sm text-textMuted mb-6">
          {metrics ? 'Checking again. The last numbers stay visible below.' : 'Checking the selected dataset…'}
        </p>
      )}

      {metrics ? (
        <div aria-busy={loading} className="shrink-0 space-y-10 animate-in fade-in slide-in-from-bottom-6 duration-500">
           {/* Top summary cards */}
           <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-6">
              {[
                { label: 'Cells', value: metrics.cell_count?.toLocaleString(), icon: Database },
                { label: 'Genes', value: metrics.feature_count?.toLocaleString(), icon: Table },
                { label: 'Median genes per cell', value: metrics.median_genes?.toLocaleString(), icon: Info },
                { label: 'Clusters', value: metrics.n_clusters, icon: CheckCircle }
              ].map((stat, i) => (
                <div key={i} className="card min-w-0 p-4 sm:p-6 border-l-4 border-l-primary bg-slate-800/30">
                   <stat.icon className="text-primary mb-3 opacity-60" size={24} />
                   <div className="min-w-0 break-words text-xl sm:text-2xl font-semibold text-white mb-1 tracking-tight">{stat.value ?? '—'}</div>
                   <div className="break-words text-xs font-semibold text-slate-400">{stat.label}</div>
                </div>
              ))}
           </div>

           {/* Detailed metrics table */}
           <div className="card">
              <div className="p-4 border-b border-border bg-slate-800/40">
                 <h3 className="text-xs font-semibold text-white">More measurements</h3>
              </div>
              <div className="overflow-x-auto">
                 <table className="w-full text-left text-xs">
                    <thead className="bg-background text-textMuted font-semibold border-b border-border">
                       <tr>
                          <th className="p-4">Measurement</th>
                          <th className="p-4">Value</th>
                       </tr>
                    </thead>
                    <tbody className="divide-y divide-border/20">
                       {[
                          { metric: 'Median RNA counts per cell', value: metrics.median_counts?.toLocaleString() },
                          { metric: 'Mitochondrial RNA, average per cell', value: percent(metrics.mito_mean) },
                          { metric: 'Gene–cell pairs with no reads (usually above 90%)', value: percent(metrics.sparsity) },
                          { metric: 'Variation captured by the first PCA component', value: percent(metrics.pca_top_variance) },
                       ].map((row, i) => (
                         <tr key={i} className="hover:bg-primary/5 transition-all">
                            <td className="p-4 font-bold text-slate-300">{row.metric}</td>
                            <td className="p-4 font-mono text-primary font-bold">{row.value ?? '—'}</td>
                         </tr>
                       ))}
                    </tbody>
                 </table>
              </div>
           </div>

           {/* Pipeline state */}
           <div className="card p-6">
               <h3 className="text-xs font-semibold text-white mb-4">Steps done</h3>
              <div className="flex flex-wrap gap-x-5 gap-y-3">
                {[
                  ['Normalize', metrics.has_normalized, 'normalize'],
                  ['PCA', metrics.has_pca, 'pca'],
                  ['Cluster', metrics.has_clusters, 'cluster'],
                  ['UMAP', metrics.has_umap, 'umap'],
                ].map(([name, done, key]) => (
                  <div key={key} className="flex items-center gap-2 text-sm text-slate-400">
                    {pipelineCheck(done, key)}
                    <span>{name}</span>
                  </div>
                ))}
              </div>
           </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center  select-none pointer-events-none">
           <ClipboardList size={48} className="mb-4 text-textMuted" />
            <p className="text-base font-medium text-textMuted text-center">Check the dataset to see its size, typical cell quality and which steps are done.</p>
        </div>
      )}
    </div>
  );
}
