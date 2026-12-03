import React from 'react';
import { FileUp, History, Loader2 } from 'lucide-react';

// Shown on analysis steps when there is nothing loaded to work on: the
// selected saved version is not open in the person's live R session (for
// example after the analysis server restarted), or the selection is uploaded
// files that have not been analyzed yet. The step's own prerequisites cannot
// be judged until a saved version is open.
export default function LiveUnavailable({ reopening = false, uploadedOnly = false, onOpenTab }) {
  if (uploadedOnly && !reopening) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-background">
        <div className="text-center max-w-sm">
          <FileUp size={40} className="mx-auto mb-4 text-textMuted" aria-hidden="true" />
          <h2 className="text-xl font-bold text-text mb-2">Not analyzed yet</h2>
          <p className="text-textMuted">These are uploaded files. Run them through a pipeline first, then open the result here.</p>
          {onOpenTab && <button type="button" className="btn btn-primary mt-4 text-sm" onClick={() => onOpenTab('pipeline-manager')}>Open Pipelines</button>}
        </div>
      </div>
    );
  }
  return (
    <div className="h-full flex items-center justify-center p-8 bg-background">
      <div className="text-center max-w-sm">
        {reopening
          ? <Loader2 size={40} className="mx-auto mb-4 animate-spin text-primary" aria-hidden="true" />
          : <History size={40} className="mx-auto mb-4 text-textMuted" aria-hidden="true" />}
        <h2 className="text-xl font-bold text-text mb-2">{reopening ? 'Reopening your saved version' : 'Saved version not open'}</h2>
        <p className="text-textMuted">
          {reopening
            ? 'Loading it into your live session. This takes a moment; the step appears when it is ready.'
            : 'This step needs the saved version loaded in your live session. Open it from Runs & Results.'}
        </p>
        {!reopening && onOpenTab && (
          <button type="button" className="btn btn-primary mt-4 text-sm" onClick={() => onOpenTab('history')}>Open Runs &amp; Results</button>
        )}
      </div>
    </div>
  );
}
