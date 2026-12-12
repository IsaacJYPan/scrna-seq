import React from 'react';
import { artifactImageUrl } from '../../artifacts/artifactApi';
import { artifactBytesLabel } from '../../artifacts/privateRArtifactPolicy';

export function SavedPreview({ projectId, value, onImageError }) {
  if (!value) return null;
  const { version, preview } = value;
  const data = preview?.preview;
  return (
    <section
      aria-label="Saved R artifact preview"
      className="rounded border border-border p-3 space-y-2"
    >
      <h3 className="font-medium">
        {version.name} · v{version.versionNumber || 1}
      </h3>
      <div className="text-xs text-textMuted">{artifactBytesLabel(version.sizeBytes)}</div>
      {data?.family === 'metadata' && <p className="text-sm">{data.message}</p>}
      {data?.family === 'text' && (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">{data.text}</pre>
      )}
      {data?.family === 'table' && (
        <div className="max-h-64 overflow-auto">
          <table className="text-xs w-full">
            <thead>
              <tr>
                {data.columns.map((column) => (
                  <th className="text-left p-2" key={column}>
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, column) => (
                    <td className="p-2 border-t border-border" key={column}>
                      {cell == null ? 'NA' : String(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {data.hasMore && (
            <p className="text-xs">Showing a preview; all rows are saved in this version.</p>
          )}
        </div>
      )}
      {data?.family === 'image' && (
        <img
          src={artifactImageUrl(projectId, version.versionId)}
          alt={`Saved figure ${version.name}`}
          className="max-h-80 max-w-full object-contain bg-white"
          onError={onImageError}
        />
      )}
      {version.format.id === 'org.r-project.rds' && (
        <p className="text-xs">
          This is an R object. Load it in an R session to look inside.
        </p>
      )}
      {['org.r-project.rds', 'org.ietf.csv'].includes(version.format.id) && (
        <p className="text-xs">
          To use it again, choose it under Saved files to load when you start a session, then run{' '}
          <code>{`read_input(${JSON.stringify(version.versionId)})`}</code>.
        </p>
      )}
    </section>
  );
}

export function SaveOutputForm({
  publish,
  publicationForm,
  busy,
  setPublicationForm,
  figureSelection,
  replacements,
  inspected,
  inspecting,
  blocked,
  saving,
  controlBusy,
  recoveryBlocked,
  publicationUncertain,
  canSaveFigure,
  canSaveBinding,
  maxFileBytes,
}) {
  return (
    <form
      aria-label="Save R output"
      onSubmit={publish}
      className="rounded border border-border p-3 space-y-3"
    >
      <div>
        <h3 className="font-medium">Save an output</h3>
        <p className="text-xs text-textMuted">
          Save a variable, or choose a figure above. Saved outputs are kept after the session ends.
          {Number.isSafeInteger(maxFileBytes) && ` Up to ${artifactBytesLabel(maxFileBytes)} per file.`}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="text-sm">
          Output type
          <select
            aria-label="R output type"
            className="block border border-border rounded p-2 bg-surface text-text"
            value={publicationForm.type}
            disabled={busy}
            onChange={(event) =>
              setPublicationForm((form) => ({
                ...form,
                type: event.target.value,
                previousVersionId: '',
              }))
            }
          >
            <option value="object">R object (RDS)</option>
            <option value="table">Data frame (CSV)</option>
            {figureSelection && <option value="figure">Selected figure (PNG)</option>}
          </select>
        </label>
        {publicationForm.type !== 'figure' && (
          <label className="text-sm">
            Variable name
            <input
              aria-label="Variable name"
              className="input block"
              value={publicationForm.binding}
              maxLength={256}
              disabled={busy}
              onChange={(event) =>
                setPublicationForm((form) => ({ ...form, binding: event.target.value }))
              }
            />
          </label>
        )}
        <label className="text-sm">
          Saved output name
          <input
            aria-label="Saved output name"
            className="input block"
            value={publicationForm.name}
            maxLength={160}
            disabled={busy}
            onChange={(event) =>
              setPublicationForm((form) => ({ ...form, name: event.target.value }))
            }
          />
        </label>
        <label className="text-sm">
          Save as a new version of
          <select
            aria-label="Save as a new version of"
            className="block border border-border rounded p-2 bg-surface text-text"
            value={publicationForm.previousVersionId}
            disabled={busy}
            onChange={(event) =>
              setPublicationForm((form) => ({ ...form, previousVersionId: event.target.value }))
            }
          >
            <option value="">Nothing (new output)</option>
            {replacements.map((version) => (
              <option key={version.versionId} value={version.versionId}>
                {version.name} · v{version.versionNumber || 1}
              </option>
            ))}
          </select>
        </label>
      </div>
      {publicationForm.type === 'figure' && figureSelection && (
        <p className="text-xs break-all">
          Figure {figureSelection.index + 1} from command {figureSelection.order}
        </p>
      )}
      <button
        className="btn btn-primary text-sm"
        disabled={
          !inspected ||
          inspecting ||
          blocked ||
          busy ||
          saving ||
          controlBusy ||
          recoveryBlocked ||
          publicationUncertain ||
          !publicationForm.name.trim() ||
          (publicationForm.type === 'figure'
            ? !canSaveFigure
            : !canSaveBinding || !publicationForm.binding)
        }
      >
        {saving
          ? `Saving ${publicationForm.type}…`
          : publicationForm.type === 'figure'
            ? 'Save figure'
            : publicationForm.type === 'table'
              ? 'Save table'
              : 'Save object'}
      </button>
      {saving && (
        <p role="status" className="text-xs">
          Saving. A large object can take several minutes; keep the session open until it finishes.
        </p>
      )}
      {publicationUncertain && (
        <p role="status" className="text-xs">
          It is not clear whether the last save finished. Press Refresh session status before saving
          again.
        </p>
      )}
      {publicationForm.type === 'table' && (
        <p className="text-xs text-textMuted">
          A CSV file leaves out row names. Copy them into a column first if you need them.
        </p>
      )}
    </form>
  );
}

export function SavedOutputs({ publications, blocked, busy, inspectSaved }) {
  return (
    <section aria-label="Saved R outputs" className="space-y-3">
      <h3 className="font-medium">Saved outputs</h3>
      {publications.map((publication) => (
        <div key={publication.id} className="rounded border border-border p-3 text-xs space-y-2">
          <div>
            {publication.name} · {publication.type} · {publication.status}
          </div>
          {publication.message && <p>{publication.message}</p>}
          {publication.version && (
            <button
              className="btn btn-secondary text-xs"
              disabled={blocked || busy}
              onClick={() => inspectSaved(publication.version)}
            >
              Show {publication.version.name} · v{publication.version.versionNumber || 1}
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
