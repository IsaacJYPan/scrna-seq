import React from 'react';
import { Loader2, X } from 'lucide-react';
import { formatDate, parseServerTime } from './analysisRunDisplay';
import { friendlyColumnName } from '../columnLabels';

const columnOptionLabel = (name) => friendlyColumnName(name) || name;

// Plain words for a saved comparison's check result.
function groupingName(column) {
  if (!column || column === 'seurat_clusters') return 'cluster';
  return column.replace(/_/g, ' ');
}

function contrastDescription(item) {
  const comparison = item.testKind === 'overall'
    ? `Overall test across ${item.conditionIds?.length || 3} conditions, reference ${item.denominatorConditionName}`
    : `${item.numeratorConditionName} vs ${item.denominatorConditionName}`;
  const parts = item.name === comparison ? [] : [comparison];
  parts.push(`${item.unitOfReplication === 'donor' ? 'donors' : 'samples'} as replicates`);
  parts.push(`by ${groupingName(item.cellTypeColumn)}`);
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const CONTRAST_STATUS_LABELS = { valid: 'Ready', ready: 'Ready', warning: 'Ready', invalid: 'Cannot run' };

export function ConditionsForm({ conditions, conditionName, setConditionName, busy, onSubmit, onDelete = null }) {
  const typed = conditionName.trim().toLocaleLowerCase('en-US');
  const duplicate = typed
    ? conditions.find((item) => String(item.name || '').trim().toLocaleLowerCase('en-US') === typed)
    : null;
  return (
    <form className="card min-w-0 p-4 space-y-3" onSubmit={onSubmit}>
      <h3 className="font-semibold">Conditions</h3>
      <div className="flex flex-wrap gap-2">
        {conditions.map((item) => (
          <span
            className="inline-flex max-w-full items-center gap-1 break-words rounded border border-border bg-surface px-2.5 py-1 text-sm font-medium"
            key={item.id}
          >
            {item.name}
            {onDelete && (
              <button
                type="button"
                className="-mr-1 rounded p-0.5 text-textMuted hover:bg-black/5 hover:text-danger dark:hover:bg-white/5"
                aria-label={`Remove condition ${item.name}`}
                title="Remove condition"
                disabled={!!busy}
                onClick={() => onDelete(item)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </span>
        ))}
      </div>
      <div className="flex max-w-md flex-col sm:flex-row sm:items-end gap-3">
        <label className="block min-w-0 flex-1 space-y-1 text-sm">
          <span>Condition name</span>
          <input
            className="input w-full"
            placeholder="e.g. knockout"
            value={conditionName}
            onChange={(event) => setConditionName(event.target.value)}
          />
        </label>
        <button
          className="btn btn-primary w-full sm:w-fit shrink-0"
          disabled={!!busy || !conditionName.trim() || !!duplicate}
        >
          {busy === 'condition' && <Loader2 size={14} className="animate-spin" />}Add condition
        </button>
      </div>
      {!conditionName.trim() && !busy && <p className="text-xs text-textMuted">Type a condition name to add it.</p>}
      {duplicate && (
        <p className="text-sm text-danger" role="status">
          {duplicate.name === conditionName.trim()
            ? `${duplicate.name} is already a condition. Use a different name.`
            : `${conditionName.trim()} matches the existing condition ${duplicate.name} (names are not case-sensitive). Use a different name.`}
        </p>
      )}
    </form>
  );
}

export function BiologicalSamples({
  formId,
  samples,
  conditions,
  sample,
  setSample,
  selectIds,
  busy,
  onSubmit,
  onDelete = null,
}) {
  // Keep the form open after adding a sample, so several can be added in a row.
  const [formOpen, setFormOpen] = React.useState(samples.length === 0);
  // After a sample is added, put the cursor back in Sample name for the next one.
  const nameInput = React.useRef(null);
  const previousCount = React.useRef(samples.length);
  React.useEffect(() => {
    if (samples.length > previousCount.current && formOpen) nameInput.current?.focus();
    previousCount.current = samples.length;
  }, [samples.length, formOpen]);
  const perCondition = conditions
    .map((condition) => ({ name: condition.name, count: samples.filter((item) => item.conditionId === condition.id).length }))
    .filter((item) => item.count > 0);
  const missing = !sample.name.trim() && !sample.conditionId
    ? 'Enter a sample name and choose its condition.'
    : !sample.name.trim()
      ? 'Enter a sample name.'
      : !sample.conditionId
        ? (conditions.length ? 'Choose its condition.' : 'Add a condition above first.')
        : '';
  return (
    <section className="card min-w-0 p-4 space-y-3" aria-labelledby={formId + '-samples-heading'}>
      <h3 id={formId + '-samples-heading'} className="font-semibold">
        Biological samples
      </h3>
      <p className="text-sm text-textMuted">
        {samples.length} registered sample{samples.length === 1 ? '' : 's'}
        {perCondition.length > 0 && <>: {perCondition.map((item) => `${item.count} ${item.name}`).join(', ')}</>}. Add one row per
        sample that was prepared separately; comparisons count samples (or donors), not cells.
      </p>
      {samples.length > 0 && (
        <div
          className="overflow-x-auto rounded border border-border"
          tabIndex={0}
          aria-label="Registered biological samples"
        >
          <table className="w-full min-w-[540px] text-left text-sm">
            <thead className="bg-background text-textMuted">
              <tr>
                <th className="p-3 font-medium">Sample</th>
                <th className="p-3 font-medium">Condition</th>
                <th className="p-3 font-medium">Donor or animal</th>
                <th className="p-3 font-medium">Batch</th>
                <th className="p-3 font-medium">Modality</th>
                {onDelete && <th className="p-3"><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {samples.map((item) => (
                <tr key={item.id}>
                  <th scope="row" className="p-3 font-medium break-words">
                    {item.name}
                  </th>
                  <td className="p-3 break-words">
                    {item.conditionName ||
                      conditions.find((condition) => condition.id === item.conditionId)?.name ||
                      'Not assigned'}
                  </td>
                  <td className="p-3 break-words">{item.donorCode || 'Not specified'}</td>
                  <td className="p-3 break-words">{item.batch || 'Not specified'}</td>
                  <td className="p-3">
                    {item.modality === 'spatial'
                      ? 'Spatial (metadata only)'
                      : item.modality === 'scrna'
                        ? 'Single-cell RNA'
                        : 'Not specified'}
                  </td>
                  {onDelete && (
                    <td className="p-3 text-right">
                      <button
                        type="button"
                        className="text-xs text-textMuted underline hover:text-danger"
                        aria-label={`Remove sample ${item.name}`}
                        disabled={!!busy}
                        onClick={() => onDelete(item)}
                      >
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details open={formOpen} onToggle={(event) => setFormOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-medium">Add a biological sample</summary>
        <div className="mt-3">
          {' '}
          <form className="grid min-w-0 grid-cols-1 sm:grid-cols-2 gap-3" onSubmit={onSubmit}>
            <label className="block space-y-1 text-sm">
              <span>Sample name</span>
              <input
                ref={nameInput}
                className="input w-full"
                placeholder="e.g. mouse1_control"
                value={sample.name}
                onChange={(event) => setSample({ ...sample, name: event.target.value })}
              />
            </label>
            <div className="block space-y-1 text-sm">
              <label htmlFor={selectIds.sampleCondition}>Condition</label>
              <select
                id={selectIds.sampleCondition}
                className="input w-full"
                value={sample.conditionId}
                onChange={(event) => setSample({ ...sample, conditionId: event.target.value })}
              >
                <option value="">Select a condition</option>
                {conditions.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid min-w-0 grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="block min-w-0 space-y-1 text-sm">
                <span>Donor or animal ID <span className="text-textMuted">(optional)</span></span>
                <input
                  className="input w-full"
                  value={sample.donorCode}
                  onChange={(event) => setSample({ ...sample, donorCode: event.target.value })}
                />
              </label>
              <label className="block min-w-0 space-y-1 text-sm">
                <span>Batch <span className="text-textMuted">(optional)</span></span>
                <input
                  className="input w-full"
                  value={sample.batch}
                  onChange={(event) => setSample({ ...sample, batch: event.target.value })}
                />
              </label>
            </div>
            <div className="block space-y-1 text-sm">
              <label htmlFor={selectIds.modality}>Modality</label>
              <select
                id={selectIds.modality}
                className="input w-full"
                value={sample.modality}
                onChange={(event) => setSample({ ...sample, modality: event.target.value })}
              >
                <option value="scrna">Single-cell RNA</option>
                <option value="spatial">Spatial (metadata only)</option>
              </select>
            </div>
            <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:items-center">
              <button
                className="btn btn-primary text-sm w-full sm:w-fit sm:self-start"
                disabled={!!busy || !!missing}
              >
                Add sample
              </button>
              {missing && <span className="text-xs text-textMuted">{missing}</span>}
            </div>
          </form>
        </div>
      </details>
    </section>
  );
}

export function SampleMappings({
  binding,
  setBinding,
  samples,
  selectIds,
  busy,
  objectId,
  mappingsReady,
  bindings,
  onSubmit,
}) {
  return (
    <form className="card min-w-0 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3" onSubmit={onSubmit}>
      <h3 className="sm:col-span-2 font-semibold flex items-center gap-2">
        Map cells to samples
      </h3>
      <div className="block space-y-1 text-sm">
        <label htmlFor={selectIds.boundSample}>Biological sample</label>
        <select
          id={selectIds.boundSample}
          className="input w-full max-w-md"
          value={binding.sampleId}
          onChange={(event) => setBinding({ ...binding, sampleId: event.target.value })}
        >
          <option value="">Select a sample</option>
          {samples.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.conditionName})
            </option>
          ))}
        </select>
      </div>
      <div className="grid min-w-0 grid-cols-1 sm:grid-cols-2 gap-2 sm:col-span-2">
        <label className="block min-w-0 space-y-1 text-sm">
          <span>Cell metadata column</span>
          <input
            className="input w-full"
            value={binding.cellMetadataColumn}
            onChange={(event) => setBinding({ ...binding, cellMetadataColumn: event.target.value })}
          />
        </label>
        <label className="block min-w-0 space-y-1 text-sm">
          <span>Cell metadata value</span>
          <input
            className="input w-full"
            placeholder="Exact value"
            value={binding.cellMetadataValue}
            onChange={(event) => setBinding({ ...binding, cellMetadataValue: event.target.value })}
          />
        </label>
      </div>
      <button
        className="btn btn-primary text-sm w-full sm:w-fit sm:justify-self-start"
        disabled={
          !!busy ||
          !objectId ||
          !binding.sampleId ||
          !binding.cellMetadataColumn.trim() ||
          !binding.cellMetadataValue.trim()
        }
      >
        Bind sample
      </button>
      <div className="sm:col-span-2 space-y-2" aria-label="Current sample mappings">
        <h4 className="text-sm font-medium">Current mappings for this saved version</h4>
        {!mappingsReady ? (
          <p className="text-sm text-textMuted">
            {busy === 'refresh'
              ? 'Loading mappings…'
              : 'Mappings unavailable for this saved version. Refresh to try again.'}
          </p>
        ) : bindings.length === 0 ? (
          <p className="text-sm text-textMuted">No samples mapped yet.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {bindings.map((item) => (
              <li
                key={item.id}
                className="rounded border border-border bg-background px-3 py-2 text-sm break-words"
              >
                <span className="font-medium">{item.sampleName}</span>
                <span className="block text-textMuted">
                  <code>{item.cellMetadataColumn}</code> = {item.cellMetadataValue}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </form>
  );
}

// "Compare A against B" with the cell-type column; the name, the unit of
// replication and donor pairing are under Advanced with sensible defaults.
// The conditions an overall test compares with the reference: the ones ticked,
// or every other condition when none were chosen yet.
export function overallConditionIds(contrast, conditions) {
  const others = conditions.map((item) => item.id).filter((id) => id !== contrast.denominatorConditionId);
  return Array.isArray(contrast.conditionIds) ? contrast.conditionIds.filter((id) => others.includes(id)) : others;
}

export function comparisonName(contrast, conditions) {
  const name = (id) => conditions.find((item) => item.id === id)?.name || '';
  const denominator = name(contrast.denominatorConditionId);
  if (contrast.name.trim()) return contrast.name.trim();
  if (contrast.testKind === 'overall') {
    const others = overallConditionIds(contrast, conditions).map(name);
    return denominator && others.length >= 2 ? `${others.join(', ')} vs ${denominator} (overall)` : '';
  }
  const numerator = name(contrast.numeratorConditionId);
  return numerator && denominator ? `${numerator} vs ${denominator}` : '';
}

export function ComparisonForm({
  contrast,
  setContrast,
  conditions,
  selectIds,
  busy,
  objectId,
  onSubmit,
  cellTypeColumns = [],
  batchesKnown = false,
  savedNotice = '',
  samples = null,
  onOpenProjects = null,
  onOpenSetup = null,
}) {
  const adjustBatch = Array.isArray(contrast.covariates) && contrast.covariates.includes('batch');
  const overall = contrast.testKind === 'overall';
  const canTestOverall = conditions.length >= 3;
  const included = overallConditionIds(contrast, conditions);
  const toggleIncluded = (id, on) => {
    const next = on ? [...included, id] : included.filter((value) => value !== id);
    setContrast({ ...contrast, conditionIds: conditions.map((item) => item.id).filter((value) => next.includes(value)) });
  };
  const formula = `~ ${[contrast.paired && 'donor', adjustBatch && 'batch', 'condition'].filter(Boolean).join(' + ')}`;
  const conditionSelect = (id, label, field, help) => (
    <div className="block min-w-0 space-y-1 text-sm">
      <label htmlFor={id} className="font-medium">{label}</label>
      <select
        id={id}
        className="input w-full"
        value={contrast[field]}
        onChange={(event) => setContrast({ ...contrast, [field]: event.target.value })}
      >
        <option value="">Select condition</option>
        {conditions.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      <span className="block text-xs text-textMuted">{help}</span>
    </div>
  );
  const sameCondition = contrast.numeratorConditionId && contrast.numeratorConditionId === contrast.denominatorConditionId;
  // Samples are the replicates, so each compared condition needs two or more.
  const comparedIds = overall ? included : [contrast.numeratorConditionId, contrast.denominatorConditionId].filter(Boolean);
  const shortConditions = Array.isArray(samples) && !sameCondition ? comparedIds
    .filter((id) => id && conditions.some((item) => item.id === id))
    .map((id) => ({ name: conditions.find((item) => item.id === id).name, count: samples.filter((item) => item.conditionId === id).length }))
    .filter((item) => item.count < 2) : [];
  return (
    <form className="card min-w-0 p-4 grid grid-cols-1 sm:grid-cols-2 gap-3" onSubmit={onSubmit}>
      <div className="sm:col-span-2">
        <h2 className="font-semibold">Compare conditions</h2>
        <p className="mt-1 text-sm text-textMuted">
          {overall
            ? 'Genes that differ anywhere across the conditions, tested within each cell type with samples as replicates.'
            : 'Genes that change between two conditions, tested within each cell type with samples as replicates.'}
        </p>
      </div>
      {overall ? (
        <fieldset className="block min-w-0 space-y-1 text-sm">
          <legend className="font-medium">Conditions tested</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {conditions.filter((item) => item.id !== contrast.denominatorConditionId).map((item) => (
              <label key={item.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={included.includes(item.id)}
                  onChange={(event) => toggleIncluded(item.id, event.target.checked)}
                />
                {item.name}
              </label>
            ))}
          </div>
          <span className="block text-xs text-textMuted">Each is compared with the reference in one test.</span>
        </fieldset>
      ) : conditionSelect(selectIds.numeratorCondition, 'Compare', 'numeratorConditionId', 'Genes higher in this condition get a positive fold change (the ratio between the two).')}
      {conditionSelect(selectIds.denominatorCondition, 'Against (reference)', 'denominatorConditionId', 'Usually the control.')}
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Compare within each cell group</span>
        {cellTypeColumns.length ? (
          <select
            className="input w-full"
            value={contrast.cellTypeColumn}
            onChange={(event) => setContrast({ ...contrast, cellTypeColumn: event.target.value })}
          >
            {!cellTypeColumns.includes(contrast.cellTypeColumn) && <option value={contrast.cellTypeColumn}>{columnOptionLabel(contrast.cellTypeColumn)}</option>}
            {cellTypeColumns.map((name) => <option key={name} value={name}>{columnOptionLabel(name)}</option>)}
          </select>
        ) : (
          <input
            className="input w-full"
            value={contrast.cellTypeColumn}
            onChange={(event) => setContrast({ ...contrast, cellTypeColumn: event.target.value })}
          />
        )}
        <span className="block text-xs text-textMuted">{cellTypeColumns.length ? 'Clusters, or cell-type labels if you added them.' : 'Clusters (seurat_clusters), or the name of a cell-type label column. Choose a dataset to pick from its own groupings.'}</span>
      </label>
      <details className="sm:col-span-2 text-sm">
        <summary className="cursor-pointer text-textMuted">Advanced</summary>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="block space-y-1 sm:col-span-2">
            <label htmlFor={selectIds.testKind}>Test</label>
            <select
              id={selectIds.testKind}
              className="input w-full sm:w-fit"
              value={overall ? 'overall' : 'pairwise'}
              disabled={!canTestOverall && !overall}
              onChange={(event) => setContrast({ ...contrast, testKind: event.target.value, conditionIds: undefined })}
            >
              <option value="pairwise">Two conditions</option>
              <option value="overall">All conditions at once (overall test)</option>
            </select>
            <span className="block text-xs text-textMuted">
              {canTestOverall || overall
                ? 'Most studies compare two conditions. An overall test asks whether a gene differs anywhere across three or more conditions (like an ANOVA); follow up with two-condition comparisons to see where.'
                : 'An overall test needs three or more conditions.'}
            </span>
          </div>
          <label className="block space-y-1">
            <span>Comparison name</span>
            <input
              className="input w-full"
              placeholder={comparisonName({ ...contrast, name: '' }, conditions) || 'e.g. treated vs control'}
              value={contrast.name}
              onChange={(event) => setContrast({ ...contrast, name: event.target.value })}
            />
          </label>
          <div className="block space-y-1">
            <label htmlFor={selectIds.replicationUnit}>Replicates are</label>
            <select
              id={selectIds.replicationUnit}
              className="input w-full"
              value={contrast.unitOfReplication}
              onChange={(event) =>
                setContrast({
                  ...contrast,
                  unitOfReplication: event.target.value,
                  paired: event.target.value === 'donor' ? contrast.paired : false,
                })
              }
            >
              <option value="sample">Independent samples</option>
              <option value="donor">Independent donors</option>
            </select>
          </div>
          <div>
            <label className={`flex items-center gap-2 ${contrast.unitOfReplication !== 'donor' ? 'text-textMuted' : ''}`}>
              <input
                type="checkbox"
                checked={contrast.paired}
                disabled={contrast.unitOfReplication !== 'donor'}
                aria-describedby="study-paired-help"
                onChange={(event) => setContrast({ ...contrast, paired: event.target.checked })}
              />
              Paired by donor
            </label>
            <p id="study-paired-help" className="mt-1 text-xs text-textMuted">
              {contrast.unitOfReplication === 'donor'
                ? 'Tick when each donor gave a sample in every condition; the model then compares conditions within each donor.'
                : 'For when each donor or animal gave a sample in every condition. To use it, choose Independent donors under Replicates are.'}
            </p>
          </div>
          <div>
            <label className={`flex items-center gap-2 ${!batchesKnown ? 'text-textMuted' : ''}`}>
              <input
                type="checkbox"
                checked={adjustBatch}
                disabled={!batchesKnown && !adjustBatch}
                aria-describedby="study-batch-help"
                onChange={(event) => setContrast({ ...contrast, covariates: event.target.checked ? ['batch'] : [] })}
              />
              Adjust for batch
            </label>
            <p id="study-batch-help" className="mt-1 text-xs text-textMuted">
              {batchesKnown
                ? 'Removes differences between batches before comparing conditions. Each batch needs samples from both conditions.'
                : 'Give the samples a batch (Samples and conditions, Advanced) to adjust for it.'}
            </p>
          </div>
          <p className="sm:col-span-2 rounded border border-border bg-background p-2 text-xs text-textMuted">
            How it is tested: counts are summed per sample within each cell type, then compared with edgeR using the model <code>{formula}</code>
            {overall ? '. All conditions are tested together; the fold change shown is the largest change from the reference.' : '.'}
          </p>
        </div>
      </details>
      {!overall && sameCondition && <p className="sm:col-span-2 text-sm text-amber-700 dark:text-amber-300">Choose two different conditions.</p>}
      {shortConditions.length > 0 && <p className="sm:col-span-2 text-sm text-amber-700 dark:text-amber-300">
        Each compared condition needs at least two samples, because samples are the replicates. Right now: {shortConditions.map((item) => `${item.name}, ${item.count} sample${item.count === 1 ? '' : 's'}`).join('; ')}.{onOpenSetup
          ? <>{' '}<button type="button" className="font-medium underline" onClick={onOpenSetup}>Add samples</button></>
          : ' Add samples under Set up conditions and samples by hand.'}
      </p>}
      {overall && contrast.denominatorConditionId && included.length < 2 && (
        <p className="sm:col-span-2 text-sm text-amber-700 dark:text-amber-300">Tick at least two conditions besides the reference.</p>
      )}
      {!busy && (!objectId
        ? <p className="sm:col-span-2 text-sm text-textMuted">To save a comparison, add a dataset or select one on {onOpenProjects
          ? <button type="button" className="text-primary underline" onClick={onOpenProjects}>Projects</button>
          : 'Projects'}, so its cells can be matched to these samples.</p>
        : !contrast.denominatorConditionId || (!overall && !contrast.numeratorConditionId)
          ? <p className="sm:col-span-2 text-sm text-textMuted">Choose the conditions to compare.</p>
          : null)}
      <button
        className="btn btn-primary text-sm w-full sm:w-fit sm:col-span-2 sm:justify-self-start"
        disabled={
          !!busy ||
          !objectId ||
          !contrast.denominatorConditionId ||
          (overall ? included.length < 2 : !contrast.numeratorConditionId || sameCondition)
        }
      >
        Save comparison
      </button>
      {savedNotice && (
        <p role="status" className="self-center text-xs text-emerald-700 dark:text-emerald-300 sm:col-span-2">{savedNotice}</p>
      )}
    </form>
  );
}

function formatStat(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'NA';
  if (value !== 0 && Math.abs(value) < 0.001) return value.toExponential(2);
  return Number.isInteger(value) ? String(value) : value.toFixed(3);
}

const SKIP_REASON_TEXT = {
  unit_spans_batches: 'a donor has samples in more than one batch, so batch cannot be adjusted for',
  confounded: 'condition cannot be told apart from donor or batch in the samples left',
  few_expressed_genes: 'too few genes are expressed well enough to test',
};

const byNumber = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

// Why groups were not tested, in terms a person can act on: the cutoff, the
// samples (or donors) that fell short and how often, and what to change.
function SkippedCellTypes({ skipped, details = [], minCells, noneTested = false, byDonor = false }) {
  const unitWord = byDonor ? 'donor' : 'sample';
  const cutoff = Number.isFinite(minCells) ? minCells : 20;
  const fewCells = details.filter((item) => item.reason === 'few_cells');
  const other = details.filter((item) => item.reason !== 'few_cells');
  const shortCount = new Map();
  for (const item of fewCells) {
    for (const unit of item.shortUnits || []) shortCount.set(unit.unit, (shortCount.get(unit.unit) || 0) + 1);
  }
  const shortUnits = [...shortCount.entries()].sort((a, b) => b[1] - a[1] || byNumber(a[0], b[0]));
  if (!details.length) {
    return (
      <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
        Not tested, too few cells in some samples: {skipped.join(', ')}
      </p>
    );
  }
  return (
    <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200" data-testid="skipped-cell-types">
      {noneTested ? (
        <p className="font-semibold">
          No group could be tested, so this result says nothing about whether genes change between conditions.
        </p>
      ) : (
        <p className="font-semibold">{skipped.length} {skipped.length === 1 ? 'group was' : 'groups were'} not tested.</p>
      )}
      {fewCells.length > 0 && (
        <>
          <p className="mt-1">
            A group is tested only when each condition has at least 2 {unitWord}s with {cutoff} or more cells in it.
            {' '}{fewCells.length === skipped.length ? 'Every group left out' : `${fewCells.length} of them`} fell short of that.
          </p>
          {shortUnits.length > 0 && (
            <p className="mt-1">
              {unitWord === 'donor' ? 'Donors' : 'Samples'} under {cutoff} cells:{' '}
              {shortUnits.map(([unit, count]) => `${unit} (in ${count} of ${fewCells.length})`).join(', ')}.
            </p>
          )}
          <p className="mt-1">
            To test more groups, group cells more broadly (a lower clustering resolution, or cell-type labels instead of
            clusters), or review quality-control thresholds if they removed many cells.
          </p>
          <details className="mt-1">
            <summary className="cursor-pointer">Cells per {unitWord} in each group left out</summary>
            <ul className="mt-1 space-y-0.5">
              {[...fewCells].sort((a, b) => byNumber(a.cellType, b.cellType)).map((item) => (
                <li key={item.cellType}>
                  <span className="font-semibold">{item.cellType}:</span>{' '}
                  {(item.shortUnits || []).map((unit) => `${unit.unit} ${unit.cells}`).join(', ') || 'no counts recorded'}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      {other.map((item) => (
        <p key={item.cellType} className="mt-1">
          {item.cellType}: not tested because {SKIP_REASON_TEXT[item.reason] || 'it could not be modelled'}.
        </p>
      ))}
    </div>
  );
}

export function ContrastResult({ result }) {
  if (result?.failure) {
    return (
      <p role="alert" className="mt-3 rounded border border-red-500/30 bg-red-500/10 p-2 text-xs text-red-700 dark:text-red-300">
        Last run failed{result.completedAt ? ` (${formatDate(result.completedAt)})` : ''}: {result.failure}
      </p>
    );
  }
  const summary = result?.summary;
  if (!summary) return null;
  const rows = Array.isArray(summary.topResults) ? summary.topResults.slice(0, 15) : [];
  const skipped = Array.isArray(summary.skippedCellTypes)
    ? [...summary.skippedCellTypes].map(String).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];
  return (
    <div className="mt-3 rounded border border-border bg-background/60 p-3" data-testid="contrast-result">
      <p className="text-xs font-semibold text-text">
        Latest result{result.completedAt ? ` · ${formatDate(result.completedAt)}` : ''}
      </p>
      <p className="mt-1 text-xs text-textMuted" title={summary.method || undefined}>
        {summary.significantResultCount ?? 0} significant gene changes across {summary.testedCellTypeCount ?? 0} cell
        {summary.testedCellTypeCount === 1 ? ' type' : ' types'}, using {summary.sampleCount ?? 'NA'} samples.
      </p>
      {skipped.length > 0 && (
        <SkippedCellTypes
          skipped={skipped}
          details={Array.isArray(summary.skippedDetails) ? summary.skippedDetails : []}
          minCells={summary.minCellsPerUnit}
          noneTested={!summary.testedCellTypeCount}
          byDonor={summary.unitOfReplication === 'donor'}
        />
      )}
      {rows.length > 0 && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[480px] text-left text-xs">
            <thead className="text-textMuted">
              <tr>
                <th className="py-1 pr-3">Cell group</th>
                <th className="py-1 pr-3">Gene</th>
                <th className="py-1 pr-3" title="Positive means higher in the first condition.">log2 fold change</th>
                <th className="py-1 pr-3" title="Average expression, as log2 counts per million. Below 1 is a very low level.">Expression (log CPM)</th>
                <th className="py-1 pr-3" title="Raw p-value">p-value</th>
                <th className="py-1 pr-3" title="False discovery rate: the p-value adjusted for testing many genes. Below 0.05 counts as significant.">Adjusted p</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.cellType}-${row.gene}-${index}`} className="border-t border-border/40">
                  <td className="py-1 pr-3">{row.cellType}</td>
                  <td className="py-1 pr-3 font-semibold">{row.gene}</td>
                  <td className="py-1 pr-3 font-mono">{formatStat(row.logFc)}</td>
                  <td className="py-1 pr-3 font-mono">{row.logCpm == null ? '—' : formatStat(row.logCpm)}</td>
                  <td className="py-1 pr-3 font-mono">{formatStat(row.pValue)}</td>
                  <td className="py-1 pr-3 font-mono">{formatStat(row.fdr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-textMuted">
        Top 15 shown; genes expressed at a very low level (below 1 log CPM) come after the rest, because a tiny gene can show a huge fold change. The full table is in Runs &amp; results.
      </p>
    </div>
  );
}

// A run started from this page is pending until a result completed after it.
function runIsPending(queuedAt, result) {
  if (!queuedAt) return false;
  const finished = parseServerTime(result?.completedAt);
  return !(finished && finished.getTime() >= new Date(queuedAt).getTime() - 1000);
}

// True when `objectId` is an earlier saved version that `currentObjectId`
// continues from, so changes made since (such as new labels) are only in the
// current one.
export function isEarlierVersion(objectId, currentObjectId, parentById = {}) {
  if (!objectId || !currentObjectId || objectId === currentObjectId) return false;
  const seen = new Set();
  let id = parentById[currentObjectId];
  while (id && !seen.has(id)) {
    if (id === objectId) return true;
    seen.add(id);
    id = parentById[id];
  }
  return false;
}

export function SavedContrasts({ formShown = false, contrasts, canWriteStudyDesign, busy, runContrast, results = {}, pendingRuns = {}, versionNames = {}, runTargetControl = null, currentObjectId = '', moveToCurrent = null, parentById = {}, currentColumns = null }) {
  // The open version's columns are known only while it is loaded; a
  // comparison on it whose grouping column is missing cannot run.
  const missingGrouping = (item) =>
    Array.isArray(currentColumns) &&
    item.analysisObjectId === currentObjectId &&
    !!item.cellTypeColumn &&
    !currentColumns.includes(item.cellTypeColumn);
  return (
    <div className="card p-4">
      <h3 className="font-semibold mb-3">Saved comparisons</h3>
      {contrasts.length > 0 && runTargetControl && <div className="mb-3 max-w-xs">{runTargetControl}</div>}
      {contrasts.length === 0 ? (
        <p className="text-sm text-textMuted">{formShown ? 'No saved comparisons yet. Save one with Compare conditions, then run it here.' : 'No saved comparisons yet. First add at least two conditions and their samples in “Set up conditions and samples by hand”. A form to compare conditions then appears here. Each compared condition needs at least two samples, because samples are the replicates.'}</p>
      ) : (
        <div className="space-y-2">
          {contrasts.map((item) => (
            <div key={item.id} className="rounded border border-border p-3 text-sm">
              <div className="flex justify-between gap-3">
                <strong>{item.name}</strong>
                <span
                  className={`badge ${item.status === 'invalid' ? 'text-red-700 dark:text-red-300' : item.status === 'warning' ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'}`}
                >
                  {CONTRAST_STATUS_LABELS[item.status] || item.status}
                </span>
              </div>
              <p
                className="text-slate-400"
                title={`Method: edgeR pseudobulk per cell type. Model: ${item.modelFormula || (item.paired ? '~ donor + condition' : '~ condition')}`}
              >
                {contrastDescription(item)}
              </p>
              {isEarlierVersion(item.analysisObjectId, currentObjectId, parentById) ? (
                <div role="status" className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-300">
                  This comparison runs on an earlier saved version
                  {versionNames[item.analysisObjectId] ? ` (${versionNames[item.analysisObjectId]})` : ''}. Changes made since, such as
                  new cell-type labels, are only in the open version.
                  {moveToCurrent && (
                    <button
                      type="button"
                      className="btn btn-secondary ml-2 text-xs"
                      disabled={!canWriteStudyDesign || !!busy}
                      onClick={() => moveToCurrent(item)}
                    >
                      Run on the open version instead
                    </button>
                  )}
                </div>
              ) : versionNames[item.analysisObjectId] && (
                <p className="mt-1 text-xs text-textMuted">
                  Runs on: {versionNames[item.analysisObjectId]}
                  {moveToCurrent && currentObjectId && item.analysisObjectId !== currentObjectId && (
                    <button
                      type="button"
                      className="ml-2 underline disabled:opacity-60"
                      disabled={!canWriteStudyDesign || !!busy}
                      onClick={() => moveToCurrent(item)}
                    >
                      Use the current dataset{versionNames[currentObjectId] ? ` (${versionNames[currentObjectId]})` : ''}
                    </button>
                  )}
                </p>
              )}
              {item.validation?.issues?.map((issue) => (
                <p className="text-red-700 dark:text-red-300 text-xs mt-1" key={issue}>
                  {issue}
                </p>
              ))}
              {item.validation?.warnings?.map((warning) => (
                <p className="text-amber-700 dark:text-amber-300 text-xs mt-1" key={warning}>
                  {warning}
                </p>
              ))}
              <button
                type="button"
                className="btn btn-secondary text-xs mt-2"
                disabled={!canWriteStudyDesign || item.status === 'invalid' || !!busy || runIsPending(pendingRuns[item.id], results[item.id]) || missingGrouping(item)}
                onClick={() => runContrast(item)}
              >
                Run comparison
              </button>
              {missingGrouping(item) && (
                <p className="mt-1 text-xs text-red-700 dark:text-red-300">
                  This version has no {groupingName(item.cellTypeColumn)} column. Add the labels first, or save the comparison again with another grouping.
                </p>
              )}
              {runIsPending(pendingRuns[item.id], results[item.id]) && (
                <p role="status" className="mt-2 text-xs text-textMuted">
                  Run started at {new Date(pendingRuns[item.id]).toLocaleTimeString()}. The result appears here when it finishes; progress is in Runs &amp; Results.
                </p>
              )}
              <ContrastResult result={results[item.id]} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
