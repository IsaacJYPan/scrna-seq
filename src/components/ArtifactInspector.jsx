import React, { useCallback, useEffect, useRef, useState } from 'react';
import RefreshButton from './RefreshButton';
import { getArtifactImportReceipt, importArtifactVersion, listArtifactVersions } from '../artifacts/artifactApi';
import { artifactImportRequestSha256, prepareArtifactImportRequest, validateArtifactImportReceipt } from '../artifacts/artifactImportReceipt';
import { artifactBytesLabel as bytesLabel } from '../artifacts/privateRArtifactPolicy';
import ServerDataImporter from './ServerDataImporter';
import RetainedArtifactView from './RetainedArtifactView';
import useExecutionTarget from '../runtime/useExecutionTarget';

const unknownMessage = 'Import completion is unconfirmed. Keep this inspector open and check the original request. No upload is sent again automatically.';
const missingMessage = 'No accepted receipt is available yet. This does not prove the upload was rejected or did not reach the server. Keep the original file and request.';
const definitiveCodes = new Set(['INVALID_ARTIFACT_IMPORT_REQUEST', 'INVALID_ARTIFACT_NAME', 'INVALID_ARTIFACT_TYPE', 'INVALID_ARTIFACT_FILE',
  'INVALID_ARTIFACT_FORMAT', 'ARTIFACT_PREVIEW_INVALID', 'ARTIFACT_FORMAT_CHANGED', 'ARTIFACT_VERSION_READ_ONLY', 'ARTIFACT_IMPORT_SOURCE_CHANGED']);
const failureMessage = failure => failure?.code === 'INVALID_ARTIFACT_IMPORT_RESPONSE'
  ? 'The original import could not be confirmed. Keep its file and check the same request again.'
  : failure?.code === 'ARTIFACT_IMPORT_REQUEST_CONFLICT' ? 'This request identifies different accepted import settings. Keep the original request and check its receipt.'
    : failure?.status === 401 ? 'Sign in again before checking this import outcome.'
      : failure?.status === 403 ? 'Your current access does not permit this action. The original import remains available for an authorized receipt check.'
        : 'The file request could not be confirmed. Keep the original import details and try checking again.';

function ArtifactInspectorScope({ projectId, canWrite = false, userId }) {
  const [items, setItems] = useState([]), [nextCursor, setNextCursor] = useState(null), [selected, setSelected] = useState(null);
  const [error, setError] = useState(''), [importError, setImportError] = useState('');
  const [loading, setLoading] = useState(false), [importing, setImporting] = useState(false);
  const [file, setFile] = useState(null), [name, setName] = useState(''), [artifactType, setArtifactType] = useState('auto');
  const [replacement, setReplacement] = useState(false), [inspection, setInspection] = useState(0);
  const [pending, setPending] = useState(null), [confirmation, setConfirmation] = useState(null), [learnedReadOnly, setLearnedReadOnly] = useState(false);
  const [serverImported, setServerImported] = useState(null);
  const listRequest = useRef(null), importRequest = useRef(null), mounted = useRef(false), inFlight = useRef(false);
  const pendingRef = useRef(null), selectionGeneration = useRef(0), projectRef = useRef(projectId), fileInput = useRef(null);
  projectRef.current = projectId;
  const writer = canWrite && !learnedReadOnly;

  const revokeView = useCallback(() => {
    selectionGeneration.current++;
    setItems([]); setSelected(null); setNextCursor(null); setLearnedReadOnly(true);
    setConfirmation(current => current ? { ...current, availability: 'unavailable', version: null } : null);
    setServerImported(null);
  }, []);
  const refresh = useCallback(async before => {
    if (!projectId || !mounted.current) return false;
    listRequest.current?.abort();
    const controller = new AbortController(); listRequest.current = controller;
    setLoading(true); setError('');
    try {
      const response = await listArtifactVersions(projectId, { signal: controller.signal, before });
      if (!mounted.current || controller.signal.aborted || projectRef.current !== projectId) return false;
      if (!Array.isArray(response?.items)) throw new Error('Unreadable artifact list');
      setItems(current => before ? [...current, ...response.items.filter(item => !current.some(existing => existing.versionId === item.versionId))] : response.items);
      setNextCursor(response.nextCursor);
      return true;
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted && projectRef.current === projectId) {
        setError('Saved files could not be refreshed. Check your current project access and try again.');
        if ([401, 403, 404].includes(failure.status)) revokeView();
      }
      return false;
    } finally { if (mounted.current && !controller.signal.aborted && projectRef.current === projectId) setLoading(false); }
  }, [projectId, revokeView]);
  useEffect(() => {
    mounted.current = true; refresh();
    return () => { mounted.current = false; listRequest.current?.abort(); importRequest.current?.abort(); };
  }, [refresh]);

  const inspect = version => {
    selectionGeneration.current++;
    setSelected(version); setInspection(value => value + 1); setError('');
    if (!pendingRef.current) setReplacement(false);
  };
  const currentAttempt = (attempt, controller) => mounted.current && !controller.signal.aborted
    && projectRef.current === projectId && pendingRef.current?.requestId === attempt.requestId;
  const keepPending = attempt => { pendingRef.current = attempt; setPending(attempt); };
  const confirm = async (receipt, attempt, controller, firstConfirmation = true) => {
    if (!mounted.current || controller.signal.aborted || projectRef.current !== projectId) return;
    if (firstConfirmation && pendingRef.current?.requestId !== attempt.requestId) return;
    if (!receipt.canImport) setLearnedReadOnly(true);
    setConfirmation(receipt); setImportError('');
    if (firstConfirmation) {
      pendingRef.current = null; setPending(null); setFile(null); setName(''); setReplacement(false);
      if (fileInput.current) fileInput.current.value = '';
    }
    const unchangedSelection = selectionGeneration.current === attempt.selectionGeneration;
    const refreshed = await refresh();
    if (!mounted.current || controller.signal.aborted || projectRef.current !== projectId) return;
    if (firstConfirmation && receipt.version && refreshed && unchangedSelection && selectionGeneration.current === attempt.selectionGeneration) inspect(receipt.version);
  };
  const upload = async (attempt, controller) => {
    const prepared = { ...attempt, phase: 'uploading' }; keepPending(prepared);
    try {
      const result = await importArtifactVersion(projectId, { file: prepared.file, name: prepared.request.name,
        artifactType: prepared.request.artifactType, previousVersionId: prepared.request.previousVersionId || undefined,
        requestId: prepared.request.requestId, expectedRequestSha256: prepared.requestSha256, signal: controller.signal });
      if (!currentAttempt(prepared, controller)) return;
      const receipt = await validateArtifactImportReceipt(result, prepared.request, { post: true });
      if (currentAttempt(prepared, controller)) await confirm(receipt, prepared, controller);
    } catch (failure) {
      if (!currentAttempt(prepared, controller)) return;
      if (!prepared.uncertain && definitiveCodes.has(failure.code)) {
        pendingRef.current = null; setPending(null);
        setImportError('This upload was rejected before acceptance. Review the file format, size, purpose and name before starting another request.');
      } else {
        keepPending({ ...prepared, phase: 'unknown', uncertain: true }); setImportError(failureMessage(failure));
        if ([401, 403].includes(failure.status)) setLearnedReadOnly(true);
      }
    }
  };
  const submit = async event => {
    event.preventDefault();
    if (!file || !writer || !projectId || pendingRef.current || inFlight.current) return;
    inFlight.current = true;
    const controller = new AbortController(); importRequest.current = controller;
    const attempt = { requestId: globalThis.crypto.randomUUID(), file, originalName: name, artifactType,
      previousVersionId: replacement ? selected?.versionId || null : null, previousName: replacement ? selected?.name : null,
      selectionGeneration: selectionGeneration.current, phase: 'preparing', uncertain: false, checked: false };
    keepPending(attempt); setImporting(true); setImportError(''); setConfirmation(null);
    try {
      const request = await prepareArtifactImportRequest({ file, name, artifactType, previousVersionId: attempt.previousVersionId,
        projectId, ownerUserId: userId, requestId: attempt.requestId });
      if (!currentAttempt(attempt, controller)) return;
      const requestSha256 = await artifactImportRequestSha256(request);
      if (currentAttempt(attempt, controller)) await upload({ ...attempt, request, requestSha256 }, controller);
    } catch (failure) {
      if (currentAttempt(attempt, controller)) {
        pendingRef.current = null; setPending(null);
        setImportError(failure.code === 'INVALID_ARTIFACT_IMPORT_INPUT' ? failure.message : 'The exact file could not be prepared. Keep it and try again before uploading.');
      }
    } finally { inFlight.current = false; if (mounted.current && !controller.signal.aborted) setImporting(false); }
  };
  const check = async () => {
    const attempt = pendingRef.current || confirmation && { requestId: confirmation.requestId, request: confirmation.request, selectionGeneration: selectionGeneration.current };
    if (!attempt?.request || inFlight.current) return;
    const recoveringPending = !!pendingRef.current;
    inFlight.current = true; setImporting(true); setImportError('');
    const controller = new AbortController(); importRequest.current = controller;
    if (recoveringPending) keepPending({ ...attempt, phase: 'checking' });
    try {
      const value = await getArtifactImportReceipt(projectId, attempt.requestId, { signal: controller.signal });
      if (!mounted.current || controller.signal.aborted || recoveringPending && !currentAttempt(attempt, controller)) return;
      const receipt = await validateArtifactImportReceipt(value, attempt.request);
      if (!mounted.current || controller.signal.aborted || recoveringPending && !currentAttempt(attempt, controller)) return;
      await confirm(receipt, attempt, controller, recoveringPending);
    } catch (failure) {
      if (!mounted.current || controller.signal.aborted || recoveringPending && !currentAttempt(attempt, controller)) return;
      if (recoveringPending) keepPending({ ...attempt, phase: 'unknown', uncertain: true, checked: true });
      setImportError(failure.code === 'ARTIFACT_IMPORT_NOT_FOUND' ? missingMessage : failureMessage(failure));
      if ([401, 403].includes(failure.status) || failure.status === 404 && failure.code !== 'ARTIFACT_IMPORT_NOT_FOUND') revokeView();
    } finally { inFlight.current = false; if (mounted.current && !controller.signal.aborted) setImporting(false); }
  };
  const retry = async () => {
    const attempt = pendingRef.current;
    if (!attempt?.request || !attempt.checked || !writer || inFlight.current) return;
    inFlight.current = true; setImporting(true); setImportError('');
    const controller = new AbortController(); importRequest.current = controller;
    try { await upload({ ...attempt, uncertain: true }, controller); }
    finally { inFlight.current = false; if (mounted.current && !controller.signal.aborted) setImporting(false); }
  };

  if (!projectId) return null;
  const canReplace = writer && selected?.canReplace && (!userId || selected.ownerId === String(userId));
  const frozen = !!pending;
  return <section aria-label="Saved files" className="rounded-xl border border-border bg-surface/50 p-5 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-lg font-semibold">Saved files</h3><p className="text-sm text-textMuted">Look at saved tables, figures and analysis versions, or import a file of your own.</p></div>
      <RefreshButton label="Refresh saved files" disabled={loading} loading={loading} onClick={() => refresh()} />
    </div>
    {(writer || frozen) && <form onSubmit={submit} className="rounded-lg border border-border p-3 space-y-3" aria-label="Import a file">
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">File to import<input ref={fileInput} aria-label="File to import" className="block w-full mt-1 text-sm text-textMuted file:mr-3 file:rounded-md file:border file:border-solid file:border-border file:bg-surface file:px-3 file:py-2 file:text-sm file:font-medium file:text-text hover:file:bg-black/5 dark:hover:file:bg-white/5 disabled:opacity-60" type="file" onChange={event => { if (!pendingRef.current) setFile(event.target.files?.[0] || null); }} disabled={frozen || importing || !writer} /></label>
        <label className="text-sm">Display name<input className="input mt-1 w-full" value={name} maxLength={160} placeholder="Use the file name" onChange={event => { if (!pendingRef.current) setName(event.target.value); }} disabled={frozen || importing || !writer} /></label>
      </div>
      <div className="flex flex-wrap items-end gap-3"><label className="text-sm">File type<select aria-label="File type" className="input mt-1 block" value={artifactType} onChange={event => { if (!pendingRef.current) setArtifactType(event.target.value); }} disabled={frozen || importing || !writer}><option value="auto">Detect from file</option><option value="sample-sheet">Sample sheet (CSV/TSV)</option></select></label>
        {(canReplace || pending?.previousVersionId) && <label className="text-sm flex items-center gap-2"><input type="checkbox" checked={frozen ? !!pending.previousVersionId : replacement} onChange={event => { if (!pendingRef.current) setReplacement(event.target.checked); }} disabled={frozen || importing || !writer} />New version of the selected file</label>}
        {!frozen && <button className="btn btn-primary text-sm" disabled={!file || importing || !writer}>{replacement ? 'Save as new version' : 'Import file'}</button>}
        {!frozen && !file && writer && <span className="pb-2 text-xs text-textMuted">Choose a file first.</span>}
      </div>
      <p className="text-xs text-textMuted">Only you can see a file you import. Replacing a file saves a new version and keeps the earlier one. RDS files can't be previewed here; open them in the R console.</p>
    </form>}
    {(pending || confirmation) && <section aria-label="Artifact import recovery" className="space-y-3 rounded-lg border border-border p-3 text-sm">
      {pending ? <>
        <p role="status">{pending.phase === 'preparing' ? 'Preparing exact file…' : pending.phase === 'uploading' ? 'Importing file…' : pending.phase === 'checking' ? 'Checking import outcome…' : unknownMessage}</p>
        <p className="break-words text-xs text-textMuted">{pending.file.name} · {pending.request?.name || pending.originalName || pending.file.name} · {pending.artifactType === 'sample-sheet' ? 'Sample sheet' : 'Detect from file'}</p>
        {pending.previousVersionId && <p className="break-words text-xs text-textMuted">Original replacement target: {pending.previousName} · {pending.previousVersionId}. Selecting another file does not change this request.</p>}
        <p className="text-xs leading-relaxed text-textMuted">File and settings stay fixed while this request is unconfirmed. Recovery is kept only while this inspector remains open in this window; it is not restored after closing it or changing account, project or server. Your original laptop file is unchanged.</p>
      </> : <>
        <p role="status">The original import was accepted{confirmation.availability === 'unavailable' ? ', but its saved file is currently unavailable.' : '.'} No additional version was created by checking its outcome.</p>
        <p className="break-words text-xs text-textMuted">{confirmation.request.name} · version {confirmation.acceptance.versionNumber} · {bytesLabel(confirmation.acceptance.sizeBytes)}</p>
        {confirmation.version && selected?.versionId !== confirmation.version.versionId && <p className="text-xs text-textMuted">Your current file selection was kept. Inspect the confirmed imported version when ready.</p>}
      </>}
      {importError && <p role="alert" className="text-sm text-danger">{importError}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn btn-secondary text-sm" disabled={importing || pending && !pending.request} onClick={() => void check()}>Check import outcome</button>
        {pending?.checked && writer && <button type="button" className="btn btn-secondary text-sm" disabled={importing} onClick={() => void retry()}>Retry original upload</button>}
        {confirmation?.version && <button type="button" className="btn btn-secondary text-sm" disabled={importing} onClick={() => inspect(confirmation.version)}>Inspect imported version</button>}
      </div>
      {!writer && <p className="text-xs text-textMuted">Receipt checks require current project read access. Starting or retrying uploads requires current write access.</p>}
      <details className="break-all text-xs text-textMuted"><summary className="cursor-pointer">Original import identity</summary><p className="mt-2">{pending?.requestId || confirmation.requestId}</p>
        {(pending?.request?.sha256 || confirmation?.request.sha256) && <p className="mt-1 font-mono">SHA-256: {pending?.request?.sha256 || confirmation.request.sha256}</p>}
      </details>
    </section>}
    {!pending && !confirmation && importError && <p role="alert" className="text-danger text-sm">{importError}</p>}
    <ServerDataImporter projectId={projectId} userId={userId} canWrite={writer} onOutcome={async outcome => {
      if (!outcome || outcome.status === 'succeeded' && !outcome.version) { setServerImported(null); await refresh(); }
    }} onImported={async version => {
      const refreshed = await refresh();
      if (refreshed && mounted.current && projectRef.current === projectId) setServerImported(version);
    }} />
    {serverImported && <div role="status" className="space-y-2 rounded border border-border p-3 text-sm">
      <p>Server file imported. Your current file selection was kept.</p>
      <p className="break-words [overflow-wrap:anywhere]">{serverImported.name} · v{serverImported.versionNumber}</p>
      <button type="button" className="text-primary underline" onClick={() => inspect(serverImported)}>Inspect imported server version</button>
    </div>}
    {error && <p role="alert" className="text-danger text-sm">{error}</p>}
    <div className="grid gap-4 lg:grid-cols-[minmax(220px,1fr)_minmax(0,2fr)]">
      <div className="space-y-2 max-h-[600px] overflow-y-auto" aria-label="Saved file list">{items.map(item => <button key={item.versionId} type="button" className={`w-full rounded-lg border p-3 text-left ${selected?.versionId === item.versionId ? 'border-primary bg-primary/5' : 'border-border bg-surface'}`} onClick={() => inspect(item)}>
        <span className="block font-medium text-sm break-words">{item.name}{item.versionNumber ? ` · v${item.versionNumber}` : ''}</span>
        <span className="block text-xs text-textMuted">{item.type} · {bytesLabel(item.sizeBytes)}</span><span className="block text-xs text-textMuted break-all">{item.versionId}</span>
      </button>)}
        {!loading && !error && items.length === 0 && <p className="text-sm text-textMuted">No saved files are available for your workspace yet.</p>}
        {nextCursor && <button className="btn btn-secondary text-sm" disabled={loading} onClick={() => refresh(nextCursor)}>More saved files</button>}
      </div>
      <div className="min-w-0 space-y-3">{selected ? <RetainedArtifactView key={`${selected.versionId}:${inspection}`} projectId={projectId} userId={userId}
        reference={{ kind: 'artifact-version', versionId: selected.versionId, sha256: selected.sha256 }} /> : items.length > 0 && <p className="text-sm text-textMuted">Select a saved file to see its details and preview.</p>}</div>
    </div>
  </section>;
}

export default function ArtifactInspector(props) {
  const connection = useExecutionTarget();
  if (connection.blocked) return <p role="status" className="text-sm text-textMuted">Reconnect to this workspace to see saved files.</p>;
  return <ArtifactInspectorScope key={JSON.stringify([props.userId ?? null, connection.identity, connection.epoch, props.projectId])} {...props} />;
}
