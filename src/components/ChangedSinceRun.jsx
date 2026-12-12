import { changesSince } from '../versionHistory';

// Shown above a result made on an earlier saved version: what has changed
// since, and whether that could matter for reading it.
export default function ChangedSinceRun({ versions, resultVersionId, currentVersionId }) {
  const since = changesSince(versions, resultVersionId, currentVersionId);
  if (!since || (!since.phrases.length && !since.unrecorded)) return null;
  const shown = since.phrases.slice(0, 6);
  const more = since.phrases.length - shown.length;
  return (
    <div role="note" className={`mb-4 rounded-lg border p-3 text-sm ${since.groups
      ? 'border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200'
      : 'border-border bg-black/10 text-textMuted'}`}>
      {shown.length > 0 ? (
        <>
          <span className="font-medium">Changed since this was run:</span> {shown.join(' · ')}{more > 0 ? ` · ${more} more` : ''}.
        </>
      ) : 'This dataset has been saved since this was run.'}
      {since.groups && ' The groups below are the ones from that run. Run it again to use the current ones.'}
    </div>
  );
}
