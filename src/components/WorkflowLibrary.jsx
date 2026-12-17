import MethodBrowser from './MethodBrowser';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { serializeWorkflow, WORKFLOW_LIMITS } from '../../shared/workflowPackage.mjs';
import { inspectForInstalledExecutor, inspectRecipePackage } from '../../shared/recipePackage.mjs';
import { readPipelineFile, downloadPipeline } from '../pipelines/pipelineFiles';
import { workflowRequest } from '../pipelines/workflowApi';

function ExecutionDiagnostics({ inspection }) {
  if (inspection.sourceSchemaVersion === 1 || inspection.execution.executable) return null;
  return <div className="mt-3 rounded-lg border border-border bg-surface p-3 text-sm" role="status">
    <p className="font-medium">Valid recipe · execution unavailable</p>
    <p className="mt-1 text-textMuted">You can review, install, and share this version. Its required execution capabilities are unavailable.</p>
    <details className="mt-2"><summary>Required capabilities ({inspection.execution.missing.length})</summary>
    <ul className="mt-2 list-disc space-y-1 pl-5">{inspection.execution.missing.map((problem, index) => <li key={`${problem.capability}:${problem.stepId || ''}:${index}`}>
      {problem.stepId && <span className="font-medium">{problem.stepId}: </span>}{problem.message}
    </li>)}</ul>
    </details>
  </div>;
}

export default function WorkflowLibrary({ userEmail, projectId, selectedObject, enabled, consoleEnabled = enabled, showConsoleNote = true, unsavedLiveChanges, onOpen, runtimeProfileId }) {
  const key = `cairn:workflows:${userEmail}`;
  const [library, setLibrary] = useState(() => {
    try {
      const values = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(values) || values.length > 20) return [];
      return values.map(source => inspectRecipePackage(source).package);
    } catch { return []; }
  });
  const [pending, setPending] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const opening = useRef(null);
  const capabilities = useMemo(() => ({ environmentProfiles: runtimeProfileId ? [runtimeProfileId] : [] }), [runtimeProfileId]);
  const pendingInspection = useMemo(() => pending ? inspectForInstalledExecutor(pending, capabilities) : null, [pending, capabilities]);
  const inspections = useMemo(() => library.map(workflow => inspectForInstalledExecutor(workflow, capabilities)), [library, capabilities]);
  useEffect(() => () => opening.current?.abort(), [projectId, selectedObject?.id]);
  const save = values => { localStorage.setItem(key, JSON.stringify(values.map(serializeWorkflow))); setLibrary(values); };
  const open = async (workflow, executable) => {
    if (!executable) { setError('This recipe requires an execution capability that is unavailable.'); return; }
    opening.current?.abort();
    const controller = new AbortController();
    opening.current = controller;
    setBusy(true); setError('');
    try {
      const instance = await workflowRequest(projectId, 'open', 'POST', { source: serializeWorkflow(workflow), analysisObjectId: selectedObject.id }, controller.signal);
      if (!controller.signal.aborted) onOpen(instance);
    } catch (error) { if (error.name !== 'AbortError') setError(error.message); }
    finally { setBusy(false); }
  };
  return <section className="rounded-xl border border-border bg-surface/50 p-5" aria-label="Workflow files">
    <div className="flex items-center justify-between gap-4">
      <h3 className="text-lg font-semibold">Workflow files</h3>
      <label className="btn btn-secondary inline-flex cursor-pointer items-center gap-2 text-sm"><Upload size={15} aria-hidden="true" />Import workflow
        <input aria-label="Workflow package file" type="file" accept=".json" className="sr-only" onChange={async event => {
          const file = event.target.files?.[0]; event.target.value = ''; setPending(null); setError('');
          if (!file) return;
          try {
            if (file.size > WORKFLOW_LIMITS.bytes) throw new Error('Workflow package exceeds 512 KiB.');
            setPending(inspectRecipePackage(await readPipelineFile(file)).package);
          } catch (error) { setError(error.message); }
        }} />
      </label>
    </div>
    <p className="mt-2 text-sm text-textMuted">Workflow files describe a whole analysis: its inputs, steps and settings. Import one to rerun it on your dataset.</p>
    {!pending && <MethodBrowser onError={setError} onSelect={workflow => {
      setError('');
      setPending(inspectRecipePackage(serializeWorkflow(workflow)).package);
    }} />}
    {error && <p role="alert" className="mt-3 text-danger">{error}</p>}
    {pending && <div className="mt-4 border-t border-border pt-4">
      <p className="font-medium">{pending.name} · {pending.version}</p><p className="text-sm text-textMuted">{pending.description}</p>
      {pending.tabs?.length > 0 && <p className="mt-2 text-sm">Tabs: {pending.tabs.map(tab => tab.label).join(', ')}</p>}
      {pending.schemaVersion === 2 && <div className="mt-2 text-sm">
        <p>Inputs: {Object.keys(pending.inputs).join(', ') || 'None'}</p>
        <p>Operations: {pending.steps.map(step => `${step.label} (${step.operation.kind})`).join(', ') || 'None'}</p>
      </div>}
      <ExecutionDiagnostics inspection={pendingInspection} />
      <details className="my-3 text-sm"><summary>{pending.schemaVersion === 1 ? 'Review R source' : 'Review source and environment files'}</summary>{Object.entries(pending.files).map(([name, source]) => <div key={name}><p className="mt-3 font-medium">{name}</p><pre className="max-h-60 overflow-auto whitespace-pre-wrap">{source}</pre></div>)}</details>
      <p className="my-3 text-sm text-textMuted">Run code from authors you trust. A run can read the selected analysis and its workflow inputs.</p>
      <button className="btn btn-primary text-sm" onClick={() => {
        try {
          const existing = library.find(item => item.id === pending.id && item.version === pending.version);
          if (existing && serializeWorkflow(existing) !== serializeWorkflow(pending)) throw new Error('This version is installed with different contents. Use a new version number.');
          if (!existing && library.length >= 20) throw new Error('Remove an installed version before adding more than 20.');
          if (!existing) save([...library, pending]);
          setPending(null);
        } catch (error) { setError(error.message); }
      }}>Install {pending.name}</button>
    </div>}
    {inspections.map(inspection => {
      const workflow = inspection.package;
      // v1 packages keep their existing path; the server still checks the environment.
      const runnable = workflow.schemaVersion === 1 || inspection.execution.executable;
      return <div key={`${workflow.id}@${workflow.version}`} className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <div className="min-w-0 flex-1"><p className="font-medium">{workflow.name} <span className="text-sm text-textMuted">{workflow.version}</span></p><p className="text-sm text-textMuted">{workflow.tabs?.length || 0} tabs · {workflow.steps.length} steps · format v{workflow.schemaVersion}</p>
        <ExecutionDiagnostics inspection={inspection} />
      </div>
      <div className="flex gap-2">
        <button className="btn btn-primary text-sm" disabled={!runnable || busy || !enabled || !selectedObject || unsavedLiveChanges} onClick={() => open(workflow, runnable)}>Open {workflow.name}</button>
        <button className="btn btn-secondary text-sm" onClick={() => downloadPipeline(workflow, `${workflow.id}-${workflow.version}.pipeline.json`)}>Export</button>
        <button className="btn btn-secondary text-sm" onClick={() => { try { save(library.filter(item => item.id !== workflow.id || item.version !== workflow.version)); } catch (error) { setError(error.message); } }}>Remove</button>
      </div>
    </div>;
    })}
    {(unsavedLiveChanges || (!enabled && (consoleEnabled || showConsoleNote))) && <p className="mt-3 text-sm text-textMuted">{unsavedLiveChanges
      ? 'Your latest steps are still saving. Try again once the bar at the top says All changes saved.'
      : consoleEnabled ? 'Select a dataset you own in a project you can edit.' : 'Running imported workflows needs the R console, which is off on this server. You can still import and export files.'}</p>}
  </section>;
}
