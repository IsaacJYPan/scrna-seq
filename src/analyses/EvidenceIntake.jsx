import { X } from 'lucide-react';
import React, { useId } from 'react';
import { ANALYSIS_SERVER_INTAKE_LIMITS } from '../../shared/analysisServerIntake.mjs';
import ServerDataFilePicker from '../components/ServerDataFilePicker';
import { artifactBytesLabel } from '../artifacts/privateRArtifactPolicy';
import { publicErrorMessage } from '../publicError';
import { evidenceFilename, evidenceSize } from './evidenceIntakeAdapters';
import useEvidenceIntake, { evidenceContextLabels as labels } from './useEvidenceIntake';
import { formatDateTime } from '../dates';

function importStatus(outcome) {
  if (outcome?.status === 'accepted') return outcome.receipt.availability === 'recorded' ? 'Saved' : 'Saved earlier, but the file is no longer available';
  return { pending: 'Still copying. Check again in a moment.', failed: 'Copy failed. It is not retried on its own.',
    'legacy-unrecorded': 'Copied by an older version of the app, which kept no record of the exact file',
    conflict: 'Not saved: these details do not match the first attempt' }[outcome?.status] || 'Not confirmed yet';
}

function listStatus({ importStatus: file, attachmentStatus: attachment }) {
  if (attachment === 'accepted') return 'attached';
  if (attachment === 'conflict' || file === 'conflict') return 'not saved, details did not match';
  return { accepted: 'imported, not attached yet', pending: 'still copying', failed: 'copy failed', 'legacy-unrecorded': 'copied by an older version' }[file] || 'not confirmed yet';
}

export default function EvidenceIntake(props) {
  const state = useEvidenceIntake(props), id = useId();
  const { legacyLocal, intent, sourceKind, setSourceKind, file, setFile, serverSelection, setServerSelection, name, setName, caption, setCaption,
    context, setContext, items, cursor, loaded, loading, selected, original, frozen, phase, busy, lastCheck, error, setError, notice, allowed,
    sourceAllowed, serviceId, writer, load, newDraft, check, admit, copy, attach, observeSource, deny, callbacks, available, active, canWrite } = state;
  const imported = selected?.importOutcome, attached = selected?.attachmentOutcome, recipe = frozen?.recipe;
  const confirmed = lastCheck === 'confirmed', canPrepare = sourceKind === 'local' ? !!file : !!serverSelection && sourceAllowed !== false;
  const checksum = imported?.status === 'accepted' ? imported.receipt.acceptance.sha256 : frozen?.sourceKind === 'local' ? recipe.importRequest.sha256 : null;
  return <section aria-label={legacyLocal ? 'Local result intake' : 'Result intake'} className="space-y-4 rounded-lg border border-border bg-surface p-4 sm:p-5">
    <header className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h3 className="font-semibold">Import a table or figure</h3><p className="mt-1 max-w-xl text-xs leading-relaxed text-textMuted">Bring in a CSV, TSV, PNG or JPEG you already have, then attach it to this analysis with a caption. Unfinished imports are kept, so you can come back to them later.</p></div><button type="button" className="btn btn-ghost p-1.5" aria-label="Close imports" title="Close imports" onClick={props.onClose}><X size={16} aria-hidden="true" /></button></header>
    {error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-danger">{error}</p>}
    {notice && <p role="status" className="text-sm leading-relaxed">{notice}</p>}
    {busy && <p role="status" className="text-sm text-textMuted">{phase}</p>}
    {frozen ? <section aria-label={legacyLocal ? 'Saved local import request' : 'Saved import request'} className="space-y-3 border-t border-border pt-4 min-w-0">
      <p className="text-xs text-textMuted">{attached?.status === 'accepted' ? 'Attached. Everyone in this project can read its caption.' : `${recipe.attachment.action === 'correct' ? 'Replaces the file of an attached result' : 'New result'} · only you can see this until it is attached`}</p>
      <h4 className="break-words text-sm font-semibold">{recipe.importRequest.name}</h4><p className="whitespace-pre-wrap break-words text-sm">{recipe.attachment.caption}</p>
      <dl className="space-y-2 text-xs"><div><dt className="text-textMuted">File import</dt><dd>{importStatus(imported)}</dd></div><div><dt className="text-textMuted">Attachment</dt><dd>{attached?.status === 'accepted' ? 'Attached' : attached?.status === 'conflict' ? 'Not attached: these details do not match the first attempt' : 'Not attached yet'}</dd></div></dl>
      <div className="flex flex-wrap gap-2"><button type="button" className="btn btn-secondary text-xs" disabled={!available || busy} onClick={() => void check()}>Check again</button>
        {!selected && original && lastCheck === 'missing' && writer && <button type="button" className="btn btn-secondary text-xs" disabled={busy} onClick={() => void admit()}>Try saving again</button>}
        {imported?.status === 'accepted' && imported.receipt.version && <button type="button" className="btn btn-secondary text-xs" disabled={!available || busy} onClick={() => callbacks.current.onPreview?.(imported.receipt.version)}>Preview file</button>}
        {attached?.status === 'accepted' && <button type="button" className="btn btn-primary text-xs" disabled={!available || busy} onClick={() => callbacks.current.onInspect?.(attached.receipt.acceptedRevision)}>View attached result</button>}
      </div>
      {attached?.status === 'accepted' && attached.receipt.acceptedRevision.id !== attached.receipt.attachment.headRevisionId && <p className="text-xs text-textMuted">A newer attachment revision is current. This request confirms the original saved revision.</p>}
      {selected && imported.status === 'unconfirmed' && <div className="space-y-3">
        {frozen.sourceKind === 'local' ? <><p className="text-xs leading-relaxed text-textMuted">To continue, explicitly choose the original file. Its filename, size, checksum and settings must match. No file bytes are kept in browser storage.</p><label htmlFor={`${id}-reselect`} className="block text-sm">Original file<input id={`${id}-reselect`} type="file" accept=".csv,.tsv,.png,.jpg,.jpeg" disabled={!writer || busy} onChange={event => setFile(event.target.files?.[0] || null)} className="mt-2 block w-full min-w-0 text-xs" /></label>{file && <p className="break-words text-xs text-textMuted">Selected: {file.name}</p>}</>
          : <p className="text-xs leading-relaxed text-textMuted">Continuing uses the original server selection and request. A changed file or expired selection requires a new request; the original selection is never replaced silently.</p>}
        <button type="button" className="btn btn-secondary text-xs" disabled={!writer || busy || !confirmed || !selected.canStartImport || frozen.sourceKind === 'server' && sourceAllowed === false || frozen.sourceKind === 'local' && !file} onClick={() => void copy()}>{frozen.sourceKind === 'server' ? 'Copy original server file' : 'Upload original file'}</button>
      </div>}
      {selected && imported.status === 'accepted' && imported.receipt.availability === 'recorded' && attached.status === 'unconfirmed' && <button type="button" className="btn btn-primary text-sm" disabled={!writer || busy || !confirmed || !selected.canAttach} onClick={() => void attach()}>{recipe.attachment.action === 'correct' ? 'Save original source correction' : 'Attach to this analysis'}</button>}
      {frozen.sourceKind === 'server' && (selected?.canStartImport === false || sourceAllowed === false) && writer && <p className="text-xs text-textMuted">Starting a server copy is currently unavailable. Your recorded file can still be attached when it is available; checking its acceptance never needs the original folder.</p>}
      {imported?.status === 'failed' && <p className="text-sm text-danger">{imported.receipt.error.message}</p>}
      {imported?.status === 'legacy-unrecorded' && <p className="text-xs text-textMuted">No exact version or checksum is inferred from this historical copy. Prepare a new import explicitly to obtain a verified saved result.</p>}
      <details className="text-xs"><summary className="cursor-pointer text-textMuted">File details</summary><dl className="mt-3 space-y-2">
        <div><dt>Source</dt><dd>{frozen.sourceKind === 'server' ? 'On the server' : 'On this computer'}</dd></div><div><dt>Original filename</dt><dd className="break-words">{evidenceFilename(frozen)}</dd></div><div><dt>File size</dt><dd>{artifactBytesLabel(evidenceSize(frozen))}</dd></div>
        {frozen.sourceKind === 'server' && <div><dt>Original server folder and file</dt><dd className="break-all">{recipe.importRequest.rootId} / {recipe.importRequest.relativePath}</dd></div>}
        <div><dt>SHA-256</dt><dd className="break-all font-mono">{checksum || 'Recorded only after the original server file is copied and verified.'}</dd></div><div><dt>Import request</dt><dd className="break-all font-mono">{recipe.requestId}</dd></div><div><dt>Attachment request</dt><dd className="break-all font-mono">{recipe.attachment.requestId}</dd></div>
        {Object.entries(labels).map(([key, label]) => <div key={key}><dt>{label}</dt><dd className="whitespace-pre-wrap break-words">{recipe.attachment.suppliedOrigin[key] || 'Unknown / not supplied'}</dd></div>)}
      </dl></details>
      <p className="text-xs leading-relaxed text-textMuted">Check again only looks up what happened. It never copies or attaches the file a second time.</p>
      <button type="button" className="text-xs text-textMuted underline" disabled={busy || !confirmed} onClick={() => newDraft({})}>Import another file</button>
    </section> : <form aria-label={legacyLocal ? 'Import local evidence' : 'Import evidence'} onSubmit={admit} className="space-y-3">
      {intent?.attachmentId && <p className="text-xs text-textMuted">This file will correct the chosen attachment. Earlier sources and discussion stay with their saved revisions.</p>}
      {!legacyLocal && <fieldset className="space-y-2"><legend className="text-sm">File location</legend><div className="flex flex-wrap gap-2">{[['local', 'On this computer'], ['server', 'On the server']].map(([kind, label]) => <button key={kind} type="button" aria-pressed={sourceKind === kind} disabled={busy} onClick={() => { setSourceKind(kind); setFile(null); setServerSelection(null); }} className={`btn btn-secondary text-xs ${sourceKind === kind ? 'border-primary bg-primary/10 text-primary' : ''}`}>{label}</button>)}</div></fieldset>}
      {sourceKind === 'local' ? <><label htmlFor={`${id}-file`} className="block text-sm">Local result file<input id={`${id}-file`} type="file" accept=".csv,.tsv,.png,.jpg,.jpeg" disabled={!writer || busy} onChange={event => { const value = event.target.files?.[0] || null; setFile(value); if (value && !name) setName(value.name); }} className="mt-2 block w-full min-w-0 text-xs" /></label><p className="text-xs text-textMuted">Up to 25 MB.</p></>
        : <ServerDataFilePicker projectId={props.projectId} userId={props.userId} serviceId={serviceId} available={available && writer} disabled={busy} allowedExtensions={['csv', 'tsv', 'png', 'jpg', 'jpeg']} maxFileBytes={ANALYSIS_SERVER_INTAKE_LIMITS.fileBytes}
          emptyAction={<button type="button" className="btn btn-primary text-xs" disabled={busy} onClick={() => { setSourceKind('local'); setServerSelection(null); }}>Upload from this computer instead</button>}
          onSelect={value => { setServerSelection(value); if (value && !name) setName(value.file.name); }} onAuthority={value => observeSource(value)} onDenied={deny} onError={caught => setError(caught ? publicErrorMessage(caught, 'Server files could not be listed. Refresh the server folder.') : '')} />}
      <label htmlFor={`${id}-name`} className="block text-sm">Saved file name</label><input id={`${id}-name`} value={name} maxLength={160} disabled={!writer || busy} onChange={event => setName(event.target.value)} className="w-full rounded border border-border bg-background p-2 text-sm" />
      <label htmlFor={`${id}-caption`} className="block text-sm">Caption</label><textarea id={`${id}-caption`} aria-label="Result caption" value={caption} rows={3} maxLength={4000} disabled={!writer || busy} onChange={event => setCaption(event.target.value)} className="w-full rounded border border-border bg-background p-3 text-sm" />
      <details className="text-sm"><summary className="cursor-pointer">Where it came from (optional)</summary><p className="mt-2 text-xs text-textMuted">These are unverified notes or citations. Leave unknown information blank.</p><div className="mt-3 space-y-3">{Object.entries(labels).map(([key, label]) => <div key={key}><label htmlFor={`${id}-${key}`} className="block text-sm">{label}</label><textarea id={`${id}-${key}`} value={context[key] || ''} rows={2} maxLength={4000} disabled={!writer || busy} onChange={event => setContext(previous => ({ ...previous, [key]: event.target.value }))} className="mt-1 w-full rounded border border-border bg-background p-2 text-sm" /></div>)}</div></details>
      <p className="text-xs leading-relaxed text-textMuted">The file stays private. People in this project see only the caption and where it came from, and only after you attach it.</p><button type="submit" className="btn btn-primary text-sm" disabled={!writer || busy || !canPrepare || !name.trim() || !caption.trim()}>{sourceKind === 'server' ? 'Import server file' : 'Import local file'}</button>
    </form>}
    {!available ? <p className="text-xs text-textMuted">Reconnect to this workspace to recover the original request.</p> : !active || !canWrite || allowed === false ? <p className="text-xs text-textMuted">You can recover your accepted requests with current read access. Continuing imports or attachments requires write access to an active analysis.</p> : null}
    <section aria-label={legacyLocal ? 'Your saved local imports' : 'Your saved imports'} className="space-y-3 border-t border-border pt-4"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-semibold">Your imports</h4><button type="button" className="text-xs text-textMuted underline" disabled={!available || loading} onClick={() => void load()}>Refresh imports</button></div>
      <p className="text-xs leading-relaxed text-textMuted">Files you imported for this analysis. Only you see this list.</p>{loading && <p role="status" className="text-xs text-textMuted">Finding your imports…</p>}{loaded && !items.length && !error && <p className="text-xs text-textMuted">You have not imported anything for this analysis yet.</p>}
      <ul className="space-y-2">{items.map(item => <li key={item.requestId} className="min-w-0 border-b border-border pb-3"><p className="break-words text-sm font-medium">{item.name}</p><p className="mt-1 whitespace-pre-wrap break-words text-xs text-textMuted">{item.caption}</p><p className="mt-2 text-xs text-textMuted">{item.sourceKind === 'server' ? 'From the server' : 'From this computer'} · {formatDateTime(item.createdAt)} · {listStatus(item)}</p><button type="button" className="mt-2 text-xs text-primary underline" disabled={!available || busy} onClick={() => void check(item.requestId)}>Open import</button></li>)}</ul>
      {cursor && <button type="button" className="btn btn-secondary text-xs" disabled={!available || loading} onClick={() => void load(cursor)}>Load older imports</button>}
    </section>
  </section>;
}
