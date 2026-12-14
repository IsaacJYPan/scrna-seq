import { visibleInterval } from '../hooks/visibleInterval';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { publicErrorMessage } from '../publicError';
import PageHeader from '../components/PageHeader';
import RefreshButton from '../components/RefreshButton';
import RunTargetSelect from '../components/RunTargetSelect';
import { useSlurmTarget } from '../hooks/useSlurmTarget';
import {
  ConditionsForm,
  BiologicalSamples,
  SampleMappings,
  ComparisonForm,
  SavedContrasts,
  comparisonName,
  overallConditionIds,
} from '../components/StudyDesignForms';
import StudyColumnsSetup from '../components/StudyColumnsSetup';
import { categoricalColumns, useObjectInfo } from '../hooks/useObjectInfo';
import { findRecordedSampleDesign, planIsEmpty, planRecordedSampleImport } from '../studyDesignImport';
import { latestVersions } from './latestVersions';

// Name clashes are the common study-design mistake; say which name to change.
const DESIGN_CONFLICT_MESSAGES = {
  'A condition with this name already exists.': 'A condition with this name already exists. Use a different name.',
  'A sample with this name already exists.': 'A sample with this name already exists. Use a different name.',
  'A contrast with this name already exists.': 'A comparison with this name already exists. Use a different name.',
};

function publicErrorDetail(error) {
  const raw = String(error?.message || '').trim();
  try {
    return String(JSON.parse(raw)?.error || raw).trim();
  } catch {
    return raw;
  }
}

function errorMessage(error, fallback = 'This change was not saved. Check the names and choices, then try again.') {
  if (error?.code === 'UNSUPPORTED_CONDITION_MODEL') {
    return 'Adjusted condition models are not available yet. This release supports only ~ condition, or ~ donor + condition for paired donors.';
  }
  if (error?.code === 'METADATA_VALUE_ALREADY_BOUND') {
    return 'This metadata group is already mapped to a biological sample. One metadata value cannot represent multiple independent samples. Load a multi-sample analysis or use a metadata column that distinguishes samples.';
  }
  if (error?.code === 'SAMPLE_ALREADY_BOUND') {
    return 'This biological sample is already mapped to this analysis. Choose a different sample or review the existing mapping.';
  }
  const plain = DESIGN_CONFLICT_MESSAGES[publicErrorDetail(error)];
  if (plain) return plain;
  return publicErrorMessage(error, fallback);
}

const CONTROL_NAME = /^(control|ctrl|ctl|untreated|healthy|normal|wt|wild[ _-]?type|vehicle|baseline|mock|naive|unstim(ulated)?)$/i;

// Saves from these forms report their errors beside the form instead of at the top.
const INLINE_ERROR_SOURCES = new Set(['condition', 'sample', 'binding']);

export default function StudyDesign({ isActive = true, currentWs, datasetInfo, userId, callApi, uploadedOnly = false, onOpenProjects }) {
  const formId = useId();
  const selectIds = {
    savedVersion: `${formId}-saved-version`,
    sampleCondition: `${formId}-sample-condition`,
    modality: `${formId}-modality`,
    boundSample: `${formId}-bound-sample`,
    numeratorCondition: `${formId}-numerator-condition`,
    testKind: `${formId}-test-kind`,
    denominatorCondition: `${formId}-denominator-condition`,
    replicationUnit: `${formId}-replication-unit`,
  };
  const projectId =
    datasetInfo?.projectId || currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  const activeProject = (currentWs?.projects || []).find((project) => project.id === projectId);
  const canWriteStudyDesign = ['owner', 'admin', 'analyst'].includes(activeProject?.role);
  const objects = useMemo(
    () => (currentWs?.objects || []).filter((object) => object.projectId === projectId),
    [currentWs?.objects, projectId]
  );
  const [conditions, setConditions] = useState([]);
  const [samples, setSamples] = useState([]);
  const [contrasts, setContrasts] = useState([]);
  const [bindings, setBindings] = useState([]);
  const [bindingsContext, setBindingsContext] = useState(null);
  const designRequestRef = useRef(0);
  const [objectId, setObjectId] = useState(datasetInfo?.id || '');
  const mappingsReady =
    bindingsContext?.projectId === projectId && bindingsContext?.objectId === objectId;
  const [conditionName, setConditionName] = useState('');
  // Opens once conditions exist but samples are still missing, and then stays
  // as the person left it (adding the first sample must not fold it away).
  const [setupOpen, setSetupOpen] = useState(false);
  const setupRef = useRef(null);
  // Where the comparison form sits is fixed when the project's design first
  // loads: above the setup when the design is already complete, below it
  // otherwise, so finishing the setup does not push the panel being edited.
  const [compareFirst, setCompareFirst] = useState({ projectId: null, value: false });
  const [sample, setSample] = useState({
    name: '',
    conditionId: '',
    donorCode: '',
    batch: '',
    modality: 'scrna',
  });
  const [binding, setBinding] = useState({
    sampleId: '',
    cellMetadataColumn: 'orig.ident',
    cellMetadataValue: '',
  });
  const emptyContrast = {
    name: '',
    numeratorConditionId: '',
    denominatorConditionId: '',
    unitOfReplication: 'sample',
    paired: false,
    cellTypeColumn: 'seurat_clusters',
    covariates: [],
    testKind: 'pairwise',
  };
  const [contrast, setContrast] = useState(emptyContrast);
  const [busy, setBusy] = useState('');
  const [savedContrastName, setSavedContrastName] = useState('');
  const [error, setError] = useState('');
  // Which form a failed save came from, so its message shows beside that form.
  const [errorSource, setErrorSource] = useState('');
  const [singleSampleWarning, setSingleSampleWarning] = useState(null);
  const [contrastResults, setContrastResults] = useState({});
  const [pendingJobs, setPendingJobs] = useState({});
  const activeJobs = useMemo(() => Object.entries(pendingJobs)
    .filter(([, job]) => job.projectId === projectId), [pendingJobs, projectId]);
  const pendingRuns = Object.fromEntries(activeJobs.map(([id, job]) => [id, job.startedAt]));
  const summaries = useRef(new Map());
  const resultRequest = useRef(0);
  useEffect(() => {
    summaries.current = new Map();
    setContrastResults({});
    return () => { resultRequest.current += 1; };
  }, [projectId]);

  // Newest completed pseudobulk summary per contrast, from the job's own
  // summary artifact (the complete table stays an audited download).
  const loadContrastResults = useCallback(async () => {
    const request = ++resultRequest.current;
    const cache = summaries.current;
    const api = window.electronAPI;
    if (!projectId || !api?.listProjectJobs || !api?.listProjectJobArtifacts) return;
    try {
      const [completedJobs, failedJobs] = await Promise.all([
        api.listProjectJobs(projectId, { jobType: 'condition.pseudobulk_de.v1', status: 'completed' }),
        api.listProjectJobs(projectId, { jobType: 'condition.pseudobulk_de.v1', status: 'failed' }).catch(() => []),
      ]);
      const jobs = [...(Array.isArray(completedJobs) ? completedJobs : []), ...(Array.isArray(failedJobs) ? failedJobs : [])];
      const newest = new Map();
      for (const job of jobs) {
        const contrastId = job?.parameters?.contrastId;
        if (!contrastId) continue;
        const previous = newest.get(contrastId);
        if (!previous || String(job.completedAt || job.createdAt) > String(previous.completedAt || previous.createdAt)) {
          newest.set(contrastId, job);
        }
      }
      const entries = await Promise.all([...newest.entries()].map(async ([contrastId, job]) => {
        // A newer failed run is reported beside its contrast, with the reason.
        if (job.status === 'failed') {
          return [contrastId, { jobId: job.id, completedAt: job.completedAt || job.updatedAt || job.createdAt,
            failure: publicErrorMessage(job.error, 'The comparison stopped with an error. Runs & results has the details.') }];
        }
        if (!cache.has(job.id)) {
          const pending = api.listProjectJobArtifacts(projectId, job.id)
            .then(artifacts => artifacts?.find(item => item.artifactType === 'condition_de_summary')?.metadata?.summary)
            .catch(() => null);
          cache.set(job.id, pending);
        }
        const pending = cache.get(job.id);
        const summary = await pending;
        if (!summary && cache.get(job.id) === pending) cache.delete(job.id);
        return summary ? [contrastId, { jobId: job.id, completedAt: job.completedAt, summary }] : null;
      }));
      if (request === resultRequest.current) setContrastResults(Object.fromEntries(entries.filter(Boolean)));
    } catch {
      // Results are a convenience view; the design itself stays usable.
    }
  }, [projectId]);

  useEffect(() => { void loadContrastResults(); }, [loadContrastResults, contrasts]);
  useEffect(() => {
    if (!isActive || !activeJobs.length || !window.electronAPI?.getProjectJob) return undefined;
    let live = true;
    let polling = false;
    const poll = async () => {
      if (polling || document.hidden) return;
      polling = true;
      const finished = await Promise.all(activeJobs.map(async ([id, { jobId }]) => {
        try {
          const job = await window.electronAPI.getProjectJob(projectId, jobId);
          return ['completed', 'failed', 'canceled'].includes(job.status) ? id : null;
        } catch {
          return null; // Retry transient failures on the next tick.
        }
      }));
      polling = false;
      if (!live || !finished.some(Boolean)) return;
      const removeFinished = previous => {
        const next = { ...previous };
        for (const id of finished) if (id) delete next[id];
        return next;
      };
      setPendingJobs(removeFinished);
      void loadContrastResults();
    };
    void poll();
    const stop = visibleInterval(poll, 5000);
    return () => { live = false; stop(); };
  }, [isActive, activeJobs, projectId, loadContrastResults]);

  const refresh = useCallback(async () => {
    if (!projectId || !window.electronAPI?.listStudyConditions) return;
    const request = ++designRequestRef.current;
    setBindingsContext(null);
    setSingleSampleWarning(null);
    setBusy('refresh');
    setError('');
    setErrorSource('');
    try {
      const [nextConditions, nextSamples, nextContrasts, nextBindings] = await Promise.all([
        window.electronAPI.listStudyConditions(projectId),
        window.electronAPI.listBiologicalSamples(projectId),
        window.electronAPI.listConditionContrasts(projectId),
        objectId ? window.electronAPI.listAnalysisObjectSampleBindings(projectId, objectId) : [],
      ]);
      if (request !== designRequestRef.current) return;
      setConditions(nextConditions || []);
      setSamples(nextSamples || []);
      setCompareFirst((current) => current.projectId === projectId ? current
        : { projectId, value: (nextConditions || []).length >= 2 && (nextSamples || []).length > 0 });
      setContrasts(nextContrasts || []);
      setBindings(nextBindings || []);
      setBindingsContext({ projectId, objectId });
    } catch (loadError) {
      if (request === designRequestRef.current) setError(errorMessage(loadError, 'The study design could not be loaded. Refresh to try again.'));
    } finally {
      if (request === designRequestRef.current) setBusy('');
    }
  }, [objectId, projectId]);

  useEffect(() => {
    void refresh();
    return () => {
      designRequestRef.current += 1;
    };
  }, [refresh]);
  useEffect(() => {
    if (datasetInfo?.id) setObjectId(datasetInfo.id);
  }, [datasetInfo?.id]);
  // The open analysis's columns can be read only when the chosen version is
  // the one loaded in this person's live session.
  const canInspectPrivateObject = useMemo(() => {
    const workspaceSelected = objects.find((object) => object.id === objectId);
    const selected =
      datasetInfo?.id === objectId
        ? { ...(workspaceSelected || {}), ...datasetInfo }
        : workspaceSelected;
    return Boolean(
      objectId &&
      datasetInfo?.id === objectId &&
      selected?.liveState === 'attached' &&
      Number(selected?.ownerUserId) === Number(userId) &&
      typeof callApi === 'function'
    );
  }, [callApi, datasetInfo, objectId, objects, userId]);
  const objectInfo = useObjectInfo({ callApi, enabled: canInspectPrivateObject, objectKey: objectId });
  const columns = useMemo(() => categoricalColumns(objectInfo), [objectInfo]);
  // A sample column may hold a single value (orig.ident of a one-sample
  // object); it is still offered so the single-sample case is explained.
  const sampleColumns = useMemo(() => categoricalColumns(objectInfo, { minLevels: 1, maxLevels: 200 }), [objectInfo]);
  const levelsByColumn = useMemo(
    () => Object.fromEntries((objectInfo?.meta_cols || []).map((col) => [col.name, col.n_unique])),
    [objectInfo]
  );
  const savedConditionBySample = useMemo(() => {
    const nameById = new Map(conditions.map((item) => [item.id, item.name]));
    return Object.fromEntries(samples.map((item) => [item.name, nameById.get(item.conditionId) || '']));
  }, [conditions, samples]);

  useEffect(() => {
    let cancelled = false;
    setSingleSampleWarning(null);
    if (!canInspectPrivateObject || !mappingsReady || bindings.length === 0)
      return () => {
        cancelled = true;
      };

    const mappedColumns = [
      ...new Set(bindings.map((item) => item.cellMetadataColumn).filter(Boolean)),
    ];
    // Mixed-column mappings are validated by the saved contrast rather than this single-column hint.
    if (mappedColumns.length > 1)
      return () => {
        cancelled = true;
      };
    const column = mappedColumns[0];
    void callApi('/meta-values?column=' + encodeURIComponent(column))
      .then((result) => {
        if (!cancelled) setSingleSampleWarning(Number(result?.n_unique) === 1 ? column : null);
      })
      .catch(() => {
        if (!cancelled) setSingleSampleWarning(null);
      });
    return () => {
      cancelled = true;
    };
  }, [bindings, callApi, canInspectPrivateObject, mappingsReady]);

  const mutate = async (key, action) => {
    if (!canWriteStudyDesign || busy) return;
    setBusy(key);
    setError('');
    setErrorSource('');
    try {
      await action();
      await refresh();
      return true;
    } catch (mutationError) {
      setError(errorMessage(mutationError));
      setErrorSource(key);
      return false;
    } finally {
      setBusy('');
    }
  };

  const recordedDesign = useMemo(() => findRecordedSampleDesign(objects, objectId), [objects, objectId]);
  const recordedPlan = useMemo(
    () => (mappingsReady ? planRecordedSampleImport({ recorded: recordedDesign, conditions, samples, bindings }) : null),
    [mappingsReady, recordedDesign, conditions, samples, bindings]
  );

  // Registers the conditions and samples a design names and maps the open
  // analysis's cells to them; existing entries are kept unchanged.
  const applySampleDesign = (design) => {
    const plan = planRecordedSampleImport({ recorded: design, conditions, samples, bindings });
    if (plan.conflicts.length) {
      setError(plan.conflicts.join(' '));
      setErrorSource('');
      return;
    }
    if (planIsEmpty(plan)) return;
    void mutate('import-samples', async () => {
      const api = window.electronAPI;
      for (const name of plan.conditionsToCreate) {
        await api.createStudyCondition(projectId, { name });
      }
      const currentConditions = await api.listStudyConditions(projectId);
      const conditionIdByName = new Map(
        (currentConditions || []).map((item) => [item.name.trim().toLocaleLowerCase('en-US'), item.id])
      );
      for (const row of plan.samplesToCreate) {
        await api.createBiologicalSample(projectId, {
          name: row.name,
          conditionId: conditionIdByName.get(row.conditionName.toLocaleLowerCase('en-US')),
          donorCode: row.donorCode,
          batch: row.batch,
          modality: 'scrna',
        });
      }
      const currentSamples = await api.listBiologicalSamples(projectId);
      const sampleIdByName = new Map(
        (currentSamples || []).map((item) => [item.name.trim().toLocaleLowerCase('en-US'), item.id])
      );
      for (const row of plan.bindingsToCreate) {
        await api.bindSampleToAnalysisObject(projectId, objectId, {
          sampleId: sampleIdByName.get(row.sampleName.toLocaleLowerCase('en-US')),
          cellMetadataColumn: row.cellMetadataColumn,
          cellMetadataValue: row.cellMetadataValue,
        });
      }
    });
  };

  // Pre-fill the comparison: the control-like condition as the reference.
  useEffect(() => {
    if (conditions.length < 2) return;
    setContrast((current) => {
      // A removed condition leaves a stale choice that the list would show as its first entry.
      const known = (id) => conditions.some((item) => item.id === id);
      if (known(current.numeratorConditionId) && known(current.denominatorConditionId)
        && current.numeratorConditionId !== current.denominatorConditionId) return current;
      const reference = conditions.find((item) => CONTROL_NAME.test(item.name)) || conditions[0];
      const other = conditions.find((item) => item.id !== reference.id);
      return { ...current, numeratorConditionId: other.id, denominatorConditionId: reference.id };
    });
  }, [conditions]);

  const importRecordedSamples = () => {
    if (recordedDesign) applySampleDesign(recordedDesign);
  };
  // A study with nothing set up yet takes the samples and conditions the
  // person entered when they ran the pipeline, without another click. Once
  // per saved version, and never over entries someone already made.
  const autoImportedFor = useRef('');
  useEffect(() => {
    if (!recordedDesign || !recordedPlan || !canWriteStudyDesign || busy) return;
    if (autoImportedFor.current === objectId) return;
    // Linking existing samples to this version's cells changes no one's
    // entries, so that also happens on its own.
    const onlyLinks = !recordedPlan.conditionsToCreate.length && !recordedPlan.samplesToCreate.length;
    if ((!onlyLinks && (conditions.length || samples.length)) || recordedPlan.conflicts.length || planIsEmpty(recordedPlan)) return;
    autoImportedFor.current = objectId;
    applySampleDesign(recordedDesign);
  // applySampleDesign is recreated each render; the plan and counts cover what it reads.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordedDesign, recordedPlan, canWriteStudyDesign, busy, objectId, conditions.length, samples.length]);
  const needsSamples = conditions.length > 0 && samples.length === 0;
  useEffect(() => {
    if (needsSamples) setSetupOpen(true);
  }, [needsSamples]);
  const mappedColumn = [...new Set(bindings.map((item) => item.cellMetadataColumn).filter(Boolean))];

  const createCondition = (event) => {
    event.preventDefault();
    if (!conditionName.trim()) return;
    const name = conditionName.trim();
    void mutate('condition', async () => {
      await window.electronAPI.createStudyCondition(projectId, { name });
      setConditionName('');
      setNotice({ kind: 'condition', text: `Added the condition ${name}.` });
    });
  };

  const createSample = (event) => {
    event.preventDefault();
    if (!sample.name.trim() || !sample.conditionId) return;
    const conditionLabel = conditions.find((item) => item.id === sample.conditionId)?.name;
    void mutate('sample', async () => {
      await window.electronAPI.createBiologicalSample(projectId, {
        ...sample,
        name: sample.name.trim(),
      });
      setNotice({ kind: 'sample', text: `Added the sample ${sample.name.trim()}${conditionLabel ? ` (${conditionLabel})` : ''}.` });
      // Keep the condition and modality: samples are usually added a condition at a time.
      setSample((current) => ({ ...current, name: '', donorCode: '', batch: '' }));
    });
  };

  // Removal asks once, inline, beside the list it changes.
  const [removal, setRemoval] = useState(null);
  const deleteCondition = (item) => { setError(''); setRemoval({ kind: 'condition', item }); };
  const deleteSample = (item) => { setError(''); setRemoval({ kind: 'sample', item }); };
  // The latest add or remove, confirmed beside the list it changed.
  const [notice, setNotice] = useState(null);
  // A condition that samples still use cannot be removed; say which ones.
  const samplesUsing = (condition) => samples.filter((item) => item.conditionId === condition.id).map((item) => item.name);
  const confirmRemoval = async () => {
    const { kind, item } = removal;
    setRemoval(null); setNotice(null);
    const ok = await mutate(kind, () => (kind === 'condition'
      ? window.electronAPI.deleteStudyCondition(projectId, item.id)
      : window.electronAPI.deleteBiologicalSample(projectId, item.id)));
    if (ok) setNotice({ kind, text: `Removed the ${kind} ${item.name}.` });
  };
  // The question can sit below a long list; bring it into view and onto its first button.
  const revealPrompt = useCallback((node) => {
    if (!node) return;
    node.scrollIntoView?.({ block: 'nearest' });
    node.querySelector('button')?.focus({ preventScroll: true });
  }, []);
  const removalPrompt = (kind) => {
    if (removal?.kind !== kind) {
      return notice?.kind === kind ? <p role="status" className="text-sm text-success">{notice.text}</p> : null;
    }
    const users = kind === 'condition' ? samplesUsing(removal.item) : [];
    return (
      <div role="group" aria-label={`Remove ${kind}`} ref={revealPrompt} className="flex flex-wrap items-center gap-3 rounded border border-border bg-surface p-3 text-sm">
        {users.length > 0 ? (
          <>
            <span>
              The condition {removal.item.name} is used by {users.length === 1 ? 'sample' : 'samples'} {users.join(', ')}.
              Remove {users.length === 1 ? 'that sample' : 'those samples'} first, then remove the condition.
            </span>
            <button type="button" className="btn btn-secondary text-sm" onClick={() => setRemoval(null)}>OK</button>
          </>
        ) : (
          <>
            <span>{kind === 'condition'
              ? `Remove the condition ${removal.item.name}?`
              : `Remove the sample ${removal.item.name} and its links to datasets?`}</span>
            <button type="button" className="btn btn-secondary text-sm text-danger" disabled={!!busy} onClick={confirmRemoval}>Remove</button>
            <button type="button" className="btn btn-secondary text-sm" onClick={() => setRemoval(null)}>Cancel</button>
          </>
        )}
      </div>
    );
  };

  const createBinding = (event) => {
    event.preventDefault();
    if (
      !objectId ||
      !binding.sampleId ||
      !binding.cellMetadataColumn.trim() ||
      !binding.cellMetadataValue.trim()
    )
      return;
    void mutate('binding', async () => {
      await window.electronAPI.bindSampleToAnalysisObject(projectId, objectId, binding);
      setBinding({
        sampleId: '',
        cellMetadataColumn: binding.cellMetadataColumn,
        cellMetadataValue: '',
      });
    });
  };

  const createContrast = (event) => {
    event.preventDefault();
    const name = comparisonName(contrast, conditions);
    const overall = contrast.testKind === 'overall';
    const included = overall ? overallConditionIds(contrast, conditions) : [];
    if (
      !objectId ||
      !name ||
      !contrast.denominatorConditionId ||
      (overall ? included.length < 2 : !contrast.numeratorConditionId)
    )
      return;
    const { conditionIds: _chosen, ...rest } = contrast;
    void mutate('contrast', async () => {
      await window.electronAPI.createConditionContrast(projectId, {
        ...rest,
        ...(overall ? { numeratorConditionId: included[0], conditionIds: included } : { testKind: 'pairwise' }),
        name,
        analysisObjectId: objectId,
      });
      setContrast(emptyContrast);
      setSavedContrastName(name);
    });
  };

  const slurmTarget = useSlurmTarget(projectId);
  const [runTarget, setRunTarget] = useState('local');
  const runContrast = (item) =>
    void mutate(`run-${item.id}`, async () => {
      const job = await window.electronAPI.createProjectJob(projectId, {
        jobType: 'condition.pseudobulk_de.v1',
        analysisObjectId: item.analysisObjectId,
        parameters: { contrastId: item.id },
        ...(slurmTarget && runTarget === 'slurm' ? { executionTarget: 'slurm' } : {}),
      });
      const run = { projectId, jobId: job.id, startedAt: new Date().toISOString() };
      setPendingJobs(previous => ({ ...previous, [item.id]: run }));
    });

  if (!projectId)
    return <div className="p-8 text-slate-400">Select a project to define its study design.</div>;

  const branchChoices = latestVersions(objects, [objectId, datasetInfo?.id]);

  const comparisonForm = conditions.length >= 2 && samples.length > 0 && <ComparisonForm
      contrast={contrast}
      setContrast={setContrast}
      conditions={conditions}
      selectIds={selectIds}
      busy={busy}
      objectId={objectId}
      onOpenProjects={onOpenProjects}
      onOpenSetup={() => {
        setSetupOpen(true);
        requestAnimationFrame(() => setupRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      }}
      cellTypeColumns={columns}
      batchesKnown={samples.some((item) => item.batch)}
      samples={samples}
      onSubmit={createContrast}
      savedNotice={savedContrastName ? `Saved "${savedContrastName}". Run it under Saved comparisons below.` : ''}
    />;

  return (
    <div className="page-scroll custom-scrollbar text-text">
      <div className="page-column space-y-5">
        <PageHeader
          title="Study Design"
          icon={FlaskConical}
          titleAction={<RefreshButton onClick={() => void refresh()} disabled={!!busy} />}
        />
        {error && !INLINE_ERROR_SOURCES.has(errorSource) && (
          <div
            role="alert"
            className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}
        {!canWriteStudyDesign && (
          <div className="panel text-sm text-textMuted">
            Study design is read-only for your project role. An owner, administrator, or analyst can
            change conditions, samples, mappings, and comparisons.
          </div>
        )}
        {singleSampleWarning && (
          <div
            role="status"
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-300"
          >
            Every cell is mapped through <code>{singleSampleWarning}</code>, which has only one value, so there
            is a single sample. Pick a sample column with one value per biological sample or replicate.
          </div>
        )}
        {activeJobs.length > 0 && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300">
            Condition comparison started. Track it in Runs &amp; Results.
          </div>
        )}
        {branchChoices.length > 1 && (
          <div className="block text-sm">
            <label className="block" htmlFor={selectIds.savedVersion}>
              Branch
            </label>
            <select
              id={selectIds.savedVersion}
              className="input mt-1 w-full max-w-md"
              value={objectId}
              onChange={(event) => setObjectId(event.target.value)}
            >
              <option value="">Select a branch</option>
              {branchChoices.map((object) => (
                <option key={object.id} value={object.id}>
                  {object.displayName || object.name || 'Branch'}
                </option>
              ))}
            </select>
          </div>
        )}

        {recordedDesign && recordedPlan && (
          <section
            className="rounded-lg border border-primary/20 bg-primary/5 p-4 text-sm"
            aria-labelledby={`${formId}-recorded-heading`}
            data-testid="recorded-sample-import"
          >
            <h2 id={`${formId}-recorded-heading`} className="font-bold text-text">
              1. Samples and conditions
            </h2>
            <p className="mt-1 text-textMuted">
              {recordedDesign.samples.length} samples across{' '}
              {new Set(recordedDesign.samples.map((row) => row.conditionName.toLocaleLowerCase('en-US'))).size}{' '}
              conditions, as entered when this analysis was prepared.
            </p>
            {planIsEmpty(recordedPlan) ? (
              <p className="mt-2 text-textMuted">These are already set up. To change them, use Set up conditions and samples by hand below.</p>
            ) : (
              <>
                <p className="mt-2 text-textMuted">
                  {recordedPlan.conditionsToCreate.length || recordedPlan.samplesToCreate.length
                    ? `Adds ${[
                      recordedPlan.conditionsToCreate.length && `${recordedPlan.conditionsToCreate.length} ${recordedPlan.conditionsToCreate.length === 1 ? 'condition' : 'conditions'}`,
                      recordedPlan.samplesToCreate.length && `${recordedPlan.samplesToCreate.length} ${recordedPlan.samplesToCreate.length === 1 ? 'sample' : 'samples'}`,
                    ].filter(Boolean).join(' and ')} and links them to this analysis's cells. Entries you already made are kept.`
                    : "Links your samples to this analysis's cells."}
                </p>
                <button
                  type="button"
                  className="btn btn-primary mt-3 text-sm"
                  onClick={importRecordedSamples}
                  disabled={!canWriteStudyDesign || !!busy}
                >
                  {busy === 'import-samples' ? 'Adding samples…' : 'Use recorded samples'}
                </button>
              </>
            )}
            {recordedPlan.conflicts.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-amber-700 dark:text-amber-300">
                {recordedPlan.conflicts.map((message) => <li key={message}>{message}</li>)}
              </ul>
            )}
          </section>
        )}

        {objectId && !recordedDesign && (canInspectPrivateObject ? (
          <StudyColumnsSetup
            columns={columns}
            sampleColumns={sampleColumns}
            levelsByColumn={levelsByColumn}
            savedConditionBySample={savedConditionBySample}
            callApi={callApi}
            objectKey={objectId}
            disabled={!canWriteStudyDesign}
            busy={busy}
            onApply={applySampleDesign}
            appliedColumn={mappedColumn.length === 1 ? mappedColumn[0] : ''}
          />
        ) : (
          <p className="panel text-sm text-textMuted">
            {uploadedOnly
              ? 'These files have not been analyzed yet. Run them through a pipeline, then pick condition and sample columns here.'
              : 'Open this saved version from Runs & results to pick its condition and sample columns here.'}
          </p>
        ))}

        <fieldset disabled={!canWriteStudyDesign} className="space-y-4 min-w-0">
          {compareFirst.value && comparisonForm}

          <details ref={setupRef} className="card min-w-0 p-4" open={setupOpen} onToggle={(event) => setSetupOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer text-sm font-medium">
              Set up conditions and samples by hand
              <span className="ml-2 font-normal text-textMuted">
                {conditions.length} condition{conditions.length === 1 ? '' : 's'}, {samples.length} sample{samples.length === 1 ? '' : 's'}
              </span>
            </summary>
            <div className="mt-4 space-y-4">
              <ConditionsForm
                conditions={conditions}
                conditionName={conditionName}
                setConditionName={setConditionName}
                busy={busy}
                onSubmit={createCondition}
                onDelete={canWriteStudyDesign && window.electronAPI?.deleteStudyCondition ? deleteCondition : null}
              />
              {removalPrompt('condition')}
              {error && errorSource === 'condition' && <p role="alert" className="text-sm text-danger">{error}</p>}
              {conditions.length > 0 && <BiologicalSamples
                formId={formId}
                samples={samples}
                conditions={conditions}
                sample={sample}
                setSample={setSample}
                selectIds={selectIds}
                busy={busy}
                onSubmit={createSample}
                onDelete={canWriteStudyDesign && window.electronAPI?.deleteBiologicalSample ? deleteSample : null}
              />}
              {removalPrompt('sample')}
              {error && errorSource === 'sample' && <p role="alert" className="text-sm text-danger">{error}</p>}
              {samples.length > 0 && objectId && <SampleMappings
                binding={binding}
                setBinding={setBinding}
                samples={samples}
                selectIds={selectIds}
                busy={busy}
                objectId={objectId}
                mappingsReady={mappingsReady}
                bindings={bindings}
                onSubmit={createBinding}
              />}
              {error && errorSource === 'binding' && <p role="alert" className="text-sm text-danger">{error}</p>}
            </div>
          </details>
          {!compareFirst.value && comparisonForm}
        </fieldset>

        <SavedContrasts
          formShown={Boolean(comparisonForm)}
          contrasts={contrasts}
          canWriteStudyDesign={canWriteStudyDesign}
          busy={busy}
          runContrast={runContrast}
          currentObjectId={objectId}
          moveToCurrent={(item) => void mutate(`move-${item.id}`, () => window.electronAPI.moveConditionContrast(projectId, item.id, objectId))}
          runTargetControl={<RunTargetSelect slurmTarget={slurmTarget} value={runTarget} onChange={setRunTarget} />}
          results={contrastResults}
          pendingRuns={pendingRuns}
          versionNames={Object.fromEntries(objects.map((object) => [object.id, object.displayName || object.name || '']))}
          parentById={Object.fromEntries(objects.filter((object) => object.parentObjId && !object.isSubset).map((object) => [object.id, object.parentObjId]))}
          currentColumns={Array.isArray(objectInfo?.meta_cols) ? objectInfo.meta_cols.map((col) => col.name) : null}
        />
      </div>
    </div>
  );
}
