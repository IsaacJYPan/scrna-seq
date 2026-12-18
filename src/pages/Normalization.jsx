import LiveUnavailable from '../components/LiveUnavailable';
import { AlertTriangle, ChevronRight, FileText, SlidersHorizontal, Sparkles } from 'lucide-react';
import { useTabParams } from '../hooks/useTabParams';
import { usePipelineStep } from '../hooks/usePipelineStep';
import PageHeader from '../components/PageHeader';
import NextStepButton from '../components/NextStepButton';

export function savedNormalizationText(saved) {
  const method = saved?.method === 'SCTransform' ? 'SCTransform' : saved?.method === 'LogNormalize' ? 'log normalize' : null;
  if (!method) return 'This dataset is already normalized.';
  const genes = saved.nVariable ? `, keeping the ${saved.nVariable.toLocaleString()} genes that vary most` : '';
  return `This dataset is already normalized with ${method}${genes}.`;
}

export default function Normalization({ callApi, datasetInfo, currentProvId: _currentProvId, qcProvId, openProvenance, pipelineState, rSessionId, sessionReady, userEmail, objectId, liveUnavailable, liveReopening, uploadedOnly, setActiveTab }) {
  // Persisted parameters
  const [params, setParam] = useTabParams('normalize', userEmail, objectId, {
    method: 'LogNormalize',
    scaleFactor: 10000,
    nFeatures: 2000,
  });
  const { method, scaleFactor, nFeatures, varsToRegress } = params;
  const validationError = method === 'LogNormalize' && (!Number.isInteger(Number(scaleFactor)) || Number(scaleFactor) < 1)
    ? 'The scale factor must be a whole number greater than 0.'
    : !Number.isInteger(Number(nFeatures)) || Number(nFeatures) < 1 || Number(nFeatures) > 100000
      ? 'The number of variable genes must be a whole number from 1 to 100,000.'
      : null;
  const endpoint = `/normalize?method=${method}&scale_factor=${scaleFactor}&nfeatures=${nFeatures}${varsToRegress ? `&vars_to_regress=${encodeURIComponent(varsToRegress)}` : ''}`;

  const { running, result, error, setResult, runStep: runNormalization } = usePipelineStep({
    callApi,
    endpoint,
    ipcContext: {
      operation: 'normalize',
      step: 'normalize',
      parentIds: qcProvId ? [qcProvId] : [],
      useCache: true,
      cacheParams: { type: 'normalize', method, scale_factor: scaleFactor, nfeatures: nFeatures, varsToRegress }
    },
    readyToHydrate: !!(datasetInfo && (pipelineState?.qc || pipelineState?.isSubset)),
    sessionReady,
    rSessionId
  });

  if (!datasetInfo) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <Sparkles size={48} className="mx-auto text-slate-400 mb-4 opacity-50" />
          <h2 className="text-xl font-bold text-text mb-2">No dataset open</h2>
          <p className="text-textMuted">Open or load a dataset from Projects first.</p>
        </div>
      </div>
    );
  }

  if (!pipelineState?.qc && (liveUnavailable || liveReopening || uploadedOnly)) return <LiveUnavailable reopening={liveReopening} uploadedOnly={uploadedOnly} onOpenTab={setActiveTab} />;

  if (!pipelineState?.qc && !pipelineState?.isSubset) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <AlertTriangle size={48} className="mx-auto text-amber-500 mb-4" />
          <h2 className="text-xl font-bold text-text mb-2">Run quality control first</h2>
          <p className="text-textMuted">Normalization works on the cells that pass quality control.</p>
          {setActiveTab && <button type="button" className="btn btn-secondary mt-4" onClick={() => setActiveTab('qc')}>Go to quality control</button>}
        </div>
      </div>
    );
  }

  return (
    <div className="page-scroll custom-scrollbar">
      <PageHeader title="Normalization" description="Make cells comparable by adjusting for how many molecules were captured in each one, then pick the genes that vary most between cells." className="mb-6" actions={<>
          {result && (
            <button
              className="btn btn-secondary"
              onClick={() => openProvenance(result.provenance.id)}
            ><FileText size={15} /> View recorded analysis</button>
          )}
          {result ? (
            // Finished: offer the settings again rather than a faded "done" button.
            <button onClick={() => setResult(null)} disabled={running} className="btn btn-secondary flex items-center justify-center gap-2">
              <SlidersHorizontal size={16} /> Change settings and run again
            </button>
          ) : (
          <button
            onClick={() => runNormalization(false)}
            disabled={running || Boolean(validationError)}
            className={`btn ${pipelineState?.normalize ? 'btn-secondary' : 'btn-primary'} flex items-center justify-center gap-2`}
          >
            {running && <span className="animate-spin border-2 border-white border-t-transparent rounded-full w-4 h-4"></span>}
            {running ? 'Normalizing…' : pipelineState?.normalize ? 'Run again' : 'Run normalization'}
          </button>
          )}
          <NextStepButton step="normalize" done={Boolean(pipelineState?.normalize) && !running} setActiveTab={setActiveTab} />
        </>} />

      {error && (
        <div className="card p-4 mb-6 bg-danger/10 border-danger text-danger flex items-center gap-3">
          <AlertTriangle size={18} />
          <span className="text-sm font-medium">{error}</span>
        </div>
      )}
      {validationError && <div className="card p-4 mb-6 bg-danger/10 border-danger text-danger text-sm" role="alert">{validationError}</div>}

      {pipelineState?.isSubset && !pipelineState?.qc && (
        <p className="card p-4 mb-6 text-sm text-textMuted">
          This dataset is a subset of another one, and its quality control carries over. You can normalize now, or run quality control again to filter further.
        </p>
      )}

      {pipelineState?.normalize && !result && !running && (
        <p role="note" className="card p-4 mb-6 text-sm text-textMuted">
          {savedNormalizationText(pipelineState.normalization)} Running it again replaces that, and the steps after it (PCA, clustering, UMAP) will need to run again.
        </p>
      )}

      {/* Parameters */}
      {!result && (
        <div className="card p-6 mb-8 border-l-4 border-l-primary">
          <h3 className="font-bold flex items-center gap-2 text-text mb-5">
            Settings
          </h3>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            <div>
              <label htmlFor="norm-method" className="block text-xs text-textMuted mb-1.5 font-medium">Method</label>
              <select
                id="norm-method"
                value={method}
                onChange={e => setParam('method', e.target.value)}
                className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary"
              >
                <option value="LogNormalize">Log normalize (standard)</option>
                <option value="SCTransform">SCTransform</option>
              </select>
              {method === 'SCTransform' && <p className="text-xs text-textMuted mt-1">Slower, but useful when sequencing depth varies widely.</p>}
            </div>
            <div>
              <label htmlFor="norm-n-features" className="block text-xs text-textMuted mb-1.5 font-medium" title="Highly variable features (nfeatures)">Genes that vary most</label>
              <input
                id="norm-n-features"
                type="number" min="1" max="100000" step="1" value={nFeatures} aria-invalid={Boolean(validationError)}
                onChange={e => setParam('nFeatures', e.target.value === '' ? '' : parseInt(e.target.value) || 0)}
                className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary"
              />
            </div>
          </div>

          <details className="mt-6 border-t border-border/50 pt-4 group">
            <summary className="text-sm font-bold flex items-center gap-2 cursor-pointer text-textMuted hover:text-text transition-colors list-none">
              <ChevronRight size={14} className="text-primary group-open:rotate-90 transition-transform" aria-hidden="true" />
              <span>Advanced options</span>
            </summary>
            <div className="mt-4 p-4 bg-black/10 rounded-lg border border-border/50 grid grid-cols-1 gap-6 md:grid-cols-2">
              <div>
                <label htmlFor="norm-scale-factor" className="block text-xs text-textMuted mb-1.5 font-medium">Scale factor</label>
                <input
                  id="norm-scale-factor"
                  type="number" min="1" step="1" value={scaleFactor} aria-invalid={Boolean(validationError)}
                  onChange={e => setParam('scaleFactor', e.target.value === '' ? '' : parseInt(e.target.value) || 0)}
                  disabled={method === 'SCTransform'}
                  className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary disabled:opacity-40"
                />
                <p className="text-xs text-textMuted mt-1">{method === 'SCTransform' ? 'Not used with SCTransform.' : 'Each cell is scaled to this many counts before taking the log. 10,000 is standard.'}</p>
              </div>
              <div>
                <label htmlFor="norm-regress" className="block text-xs text-textMuted mb-1.5 font-medium" title="vars.to.regress">Remove the effect of</label>
                <input
                  id="norm-regress"
                  type="text" 
                  value={params.varsToRegress || ''}
                  onChange={e => setParam('varsToRegress', e.target.value)}
                  placeholder="for example percent.mt"
                  className="w-full bg-surface border border-border rounded p-2.5 text-sm text-text focus:outline-none focus:border-primary"
                />
                <p className="text-xs text-textMuted mt-1">Cell columns, separated by commas, whose influence should be removed. Usually left empty.</p>
              </div>
            </div>
          </details>
        </div>
      )}

      {running && (
        <div className="flex flex-col items-center justify-center h-64 space-y-4">
          <div className="flex gap-2">
            <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '0ms' }}></div>
            <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '150ms' }}></div>
            <div className="w-3 h-3 rounded-full bg-primary animate-bounce" style={{ animationDelay: '300ms' }}></div>
          </div>
          <p className="text-textMuted font-medium animate-pulse">Normalizing…</p>
        </div>
      )}

      {result && (
        <div className="card p-6 border-t-4 border-t-success">
          <div className="flex flex-col gap-3 border-b border-border/50 pb-3 mb-5 sm:flex-row sm:items-center">
            <div className="w-8 h-8 rounded-full bg-success/20 flex items-center justify-center text-success">
              <Sparkles size={16} />
            </div>
            <h3 className="font-semibold text-lg text-text">Normalization done</h3>
          </div>
          <div className="grid grid-cols-1 gap-4 font-mono text-sm sm:grid-cols-3">
            <div className="p-4 bg-black/5 dark:bg-black/20 border border-border/50 rounded text-center shadow-inner">
              <div className="text-xs text-textMuted mb-1">Method</div>
              <div className="text-primary font-bold">{result.result?.method || method}</div>
            </div>
            <div className="p-4 bg-black/5 dark:bg-black/20 border border-border/50 rounded text-center shadow-inner">
              <div className="text-xs text-textMuted mb-1">Scale factor</div>
              <div className="text-text font-bold">{result.result?.scale_factor?.toLocaleString() || scaleFactor}</div>
            </div>
            <div className="p-4 bg-black/5 dark:bg-black/20 border border-border/50 rounded text-center shadow-inner">
              <div className="text-xs text-textMuted mb-1">Genes that vary most</div>
              <div className="text-success font-bold">{result.result?.n_variable_features?.toLocaleString() || nFeatures}</div>
            </div>
          </div>
          <p className="text-xs text-textMuted mt-4 italic">{result.result?.message}</p>
        </div>
      )}
    </div>
  );
}
