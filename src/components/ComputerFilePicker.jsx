import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

// Lists input files in the folders the person shared from their connected
// computer (the runner's allow-folder command) and reports the chosen one.
export default function ComputerFilePicker({ projectId, extensions, selected, onSelect, disabled }) {
  const [state, setState] = useState({ loading: true, error: '', listing: null });
  const extensionKey = (extensions || []).join(',');

  useEffect(() => {
    let cancelled = false;
    const api = window.electronAPI || {};
    if (!api.listComputerFiles) {
      setState({ loading: false, error: 'Adding files from your computer is unavailable.', listing: null });
      return undefined;
    }
    setState({ loading: true, error: '', listing: null });
    api.listComputerFiles(projectId, extensionKey ? extensionKey.split(',') : [])
      .then(listing => { if (!cancelled) setState({ loading: false, error: '', listing }); })
      .catch(error => { if (!cancelled) setState({ loading: false, error: error?.message || 'Your computer did not answer.', listing: null }); });
    return () => { cancelled = true; };
  }, [projectId, extensionKey]);

  if (state.loading) {
    return <p className="flex items-center gap-2 text-xs text-textMuted"><Loader2 size={12} className="animate-spin" aria-hidden="true" /> Asking your computer for files…</p>;
  }
  if (state.error) return <p className="text-xs text-danger">{state.error}</p>;
  const { computer, folders = [], files = [] } = state.listing || {};
  const where = computer?.name ? `"${computer.name}"` : 'your computer';
  if (!folders.length) {
    return (
      <p className="text-xs text-textMuted">
        No folders on {where} are shared with the app yet. On that computer, run{' '}
        <code className="rounded bg-surface px-1">node cairn-runner.cjs allow-folder &lt;folder&gt;</code>, then try again.
      </p>
    );
  }
  if (!files.length) {
    return <p className="text-xs text-textMuted">No matching files in the folders shared from {where} ({folders.map(f => f.name).join(', ')}).</p>;
  }
  return (
    <fieldset className="max-h-64 space-y-1 overflow-y-auto" disabled={disabled}>
      <legend className="sr-only">Files on {where}</legend>
      {files.map(file => {
        const id = `${file.folderId}:${file.relativePath}`;
        const checked = selected && `${selected.folderId}:${selected.relativePath}` === id;
        return (
          <label key={id} className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm ${checked ? 'bg-primary/10' : 'hover:bg-surface'}`}>
            <input type="radio" name="computer-file" checked={Boolean(checked)} onChange={() => onSelect(file)} />
            <span className="min-w-0 flex-1 truncate">
              <span className="text-textMuted">{file.folderName}/</span>{file.relativePath}
            </span>
            <span className="shrink-0 text-xs text-textMuted">{formatBytes(file.sizeBytes)}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
