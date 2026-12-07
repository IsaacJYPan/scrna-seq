import React, { useCallback, useEffect, useState } from 'react';
import { publicErrorMessage } from '../publicError';
import { formatDate } from './analysisRunDisplay';

// Datasets hidden from a project's list, with a way to show each again. Only
// the top of each hidden branch is listed; showing it brings back the versions
// made from it too.
export default function HiddenDatasets({ projectId, refreshKey = 0, onShown }) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async () => {
    const api = window.electronAPI || {};
    if (!projectId || !api.listProjectAnalysisObjects) return;
    try {
      const all = await api.listProjectAnalysisObjects(projectId, { includeHidden: 'true' });
      const hiddenIds = new Set(all.filter((obj) => obj.hiddenAt).map((obj) => obj.id));
      setHidden(all.filter((obj) => obj.hiddenAt && !hiddenIds.has(obj.parentObjectId)));
      setError('');
    } catch (e) {
      setError(publicErrorMessage(e, 'Hidden datasets could not be listed.'));
    }
  }, [projectId]);

  // Loaded up front so the link only appears when something is hidden.
  useEffect(() => {
    void load();
  }, [open, load, refreshKey]);

  const show = async (obj) => {
    setBusyId(obj.id);
    try {
      const result = await window.electronAPI.setProjectAnalysisObjectHidden(projectId, obj.id, false);
      await onShown?.(result?.affectedIds || [obj.id]);
      await load();
    } catch (e) {
      setError(publicErrorMessage(e, `"${obj.displayName || 'This dataset'}" could not be shown again.`));
    } finally {
      setBusyId('');
    }
  };

  if (!projectId) return null;
  if (!open && !error && (hidden === null || hidden.length === 0)) return null;
  return (
    <div className="mt-3 text-sm">
      <button type="button" className="font-medium text-primary hover:underline" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {open ? 'Hide the list of hidden datasets' : 'Show hidden datasets'}
      </button>
      {open && (
        <div className="mt-2 rounded-lg border border-border p-3">
          {error && <p role="alert" className="mb-2 text-danger">{error}</p>}
          {hidden === null ? (
            <p className="text-textMuted">Loading…</p>
          ) : hidden.length === 0 ? (
            <p className="text-textMuted">No hidden datasets in this project.</p>
          ) : (
            <ul className="space-y-2">
              {hidden.map((obj) => (
                <li key={obj.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-text">{obj.displayName || 'Untitled dataset'}</span>
                    <span className="block text-xs text-textMuted">
                      {[
                        Number.isFinite(obj.metadata?.summary?.cells) ? `${obj.metadata.summary.cells.toLocaleString()} ${obj.metadata.summary.cells === 1 ? 'cell' : 'cells'}` : null,
                        obj.createdAt ? `made ${formatDate(obj.createdAt)}` : null,
                        obj.hiddenAt ? `hidden ${formatDate(obj.hiddenAt)}` : null,
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <button type="button" className="btn btn-secondary text-xs" disabled={busyId === obj.id} onClick={() => void show(obj)}>
                    Show again
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
