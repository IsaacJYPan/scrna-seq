import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, GitBranch, Loader2, ShieldCheck } from 'lucide-react';
import { publicErrorMessage } from '../publicError';
import PageHeader from '../components/PageHeader';
import RefreshButton from '../components/RefreshButton';
import { latestVersions } from './latestVersions';
import { formatDateTime } from '../dates';

function messageFor(error, fallback) {
  return publicErrorMessage(error, fallback);
}

function savedAnalysisLabel(object) {
  return object?.displayName || object?.name || 'Dataset';
}

function analysisMethodLabel(summary) {
  const type = String(summary?.producingJobType || '');
  if (/seurat/i.test(type)) return 'Preprocessing workflow';
  if (/deg|condition/i.test(type)) return 'Condition comparison';
  if (/enrichment/i.test(type)) return 'Pathway enrichment';
  return 'Recorded analysis step';
}

// Only compare recorded scientific settings. Job parameters can also contain
// storage references and identifiers that do not belong in this table.
const comparisonFields = [
  ['normalizationMethod', 'Normalization', 'normalize'], ['variableFeatures', 'Variable genes', 'normalize'],
  ['pcaDims', 'Requested PCs', 'pca'], ['clusterDims', 'PCs for clustering', 'cluster'],
  ['clusterResolution', 'Resolution', 'cluster'], ['umapDims', 'PCs for UMAP', 'umap'],
  ['umapNeighbors', 'UMAP neighbors', 'umap'], ['umapMinDist', 'UMAP minimum distance', 'umap'],
  ['minFeaturesFilter', 'Min genes'], ['maxFeaturesFilter', 'Max genes'], ['maxPercentMt', 'Max mitochondrial RNA (%)'],
];

const stages = ['qc', 'normalize', 'pca', 'cluster', 'umap'];

function recordedSetting(summary, key, stage = 'qc') {
  const recorded = summary?.resolvedParameters;
  const params = recorded?.params ?? recorded;
  // A QC-only job may store defaults for steps it never performed.
  const stop = stages.indexOf(params?.stopAfter);
  if (stop >= 0 && stop < stages.indexOf(stage)) return null;
  if (params?.applyQcFilter === false && ['minFeaturesFilter', 'maxFeaturesFilter', 'maxPercentMt'].includes(key)) return 'Off';
  const value = params?.[key];
  if (key === 'normalizationMethod') return ['LogNormalize', 'SCTransform'].includes(value) ? value : null;
  return Number.isFinite(value) ? value : null;
}

function BranchSettings({ comparison, leftName, rightName }) {
  const rows = comparisonFields.map(([key, label, stage]) => [label,
    recordedSetting(comparison.left?.summary, key, stage), recordedSetting(comparison.right?.summary, key, stage),
  ]).filter(([, a, b]) => a !== null || b !== null);
  if (!rows.length) return <p>No pipeline settings recorded for these versions.</p>;
  return <div className="overflow-x-auto">
    <table className="mt-3 w-full text-left text-sm">
      <caption className="sr-only">Recorded pipeline settings</caption>
      <thead><tr><th>Setting</th><th className="break-all">{leftName}</th><th className="break-all">{rightName}</th></tr></thead>
      <tbody>{rows.map(([label, a, b]) => (
        <tr key={label} className={a !== b ? 'bg-primary/5 font-semibold text-text' : ''}>
          <th className="py-1 font-inherit">{label}</th><td>{a ?? 'Unrecorded'}</td><td>{b ?? 'Unrecorded'}</td>
        </tr>
      ))}</tbody>
    </table>
  </div>;
}

function reviewStatusLabel(status) {
  const labels = {
    open: 'Open for review',
    approved: 'Approved',
    changes_requested: 'Changes requested',
    rejected: 'Not approved',
  };
  return labels[status] || 'Review recorded';
}

function comparisonRelationshipLabel(relation) {
  const labels = {
    shared_lineage: 'Shared lineage',
    diverged: 'Separate saved versions',
    unrelated: 'No recorded relationship',
  };
  return labels[relation] || 'Recorded relationship';
}

function activityLabel(action) {
  const labels = {
    'branch.created': 'Private branch created',
    'branch.published': 'Branch shared for review',
    'branch.promoted': 'Final project analysis updated',
    'review.requested': 'Review requested',
    'review.decided': 'Review decision recorded',
    'export.downloaded': 'Research record exported',
    'reproducibility.exported': 'Research record exported',
    'methods.exported': 'Methods draft exported',
  };
  return labels[action] || 'Recorded project update';
}

export default function AnalysisBranches({ currentWs, datasetInfo, userId, setActiveTab, isActive = true }) {
  const projectId = datasetInfo?.projectId || currentWs?.selectedProjectId || currentWs?.projects?.[0]?.id || null;
  const project = currentWs?.projects?.find((item) => item.id === projectId) || null;
  const canReview = project?.role === 'owner' || project?.role === 'admin';
  const objects = useMemo(
    () => (currentWs?.objects || []).filter((object) => object.projectId === projectId),
    [currentWs?.objects, projectId]
  );
  const ownedObjects = useMemo(
    () => objects.filter((object) => Number(object.ownerUserId) === Number(userId)
      && object.objectType !== 'matrix' && object.hasSavedVersion !== false),
    [objects, userId]
  );
  const [branches, setBranches] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [finalProjectAnalysis, setFinalProjectAnalysis] = useState(null);
  const [auditEvents, setAuditEvents] = useState([]);
  const [commentsByReview, setCommentsByReview] = useState({});
  const [commentDrafts, setCommentDrafts] = useState({});
  const [comparison, setComparison] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [baseObjectId, setBaseObjectId] = useState(datasetInfo?.id || '');
  const [leftBranchId, setLeftBranchId] = useState('');
  const [rightBranchId, setRightBranchId] = useState('');
  const [headSelections, setHeadSelections] = useState({});

  const refresh = useCallback(async () => {
    if (!projectId || !window.electronAPI?.listAnalysisBranches) return;
    setLoading(true);
    setError('');
    try {
      const [nextBranches, nextReviews, nextFinalProjectAnalysis, nextAudit] = await Promise.all([
        window.electronAPI.listAnalysisBranches(projectId),
        window.electronAPI.listAnalysisBranchReviews(projectId),
        window.electronAPI.getCanonicalAnalysis(projectId).catch(() => null),
        window.electronAPI.listProjectAuditEvents
          ? window.electronAPI.listProjectAuditEvents(projectId, { limit: 12 }).catch(() => [])
          : Promise.resolve([]),
      ]);
      setBranches(Array.isArray(nextBranches) ? nextBranches : []);
      setComparison(previous => {
        if (!previous) return null;
        const changed = [previous.left, previous.right].some(side => side?.branchId
          && nextBranches?.find(branch => branch.id === side.branchId)?.version !== side.version);
        return changed ? null : previous;
      });
      setReviews(Array.isArray(nextReviews) ? nextReviews : []);
      setFinalProjectAnalysis(nextFinalProjectAnalysis || null);
      setAuditEvents(Array.isArray(nextAudit) ? nextAudit : []);
      if (window.electronAPI.listAnalysisBranchReviewComments) {
        const entries = await Promise.all((Array.isArray(nextReviews) ? nextReviews : [])
          .slice(0, 20)
          .map(async (review) => [
            review.id,
            await window.electronAPI.listAnalysisBranchReviewComments(projectId, review.id)
              .catch(() => []),
          ]));
        setCommentsByReview(Object.fromEntries(entries));
      }
    } catch (refreshError) {
      setError(messageFor(refreshError, 'Could not load analysis branches.'));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  // The page stays mounted while hidden, so read again each time it is opened.
  useEffect(() => { if (isActive) void refresh(); }, [refresh, isActive]);
  useEffect(() => {
    const selectedIsOwned = ownedObjects.some((object) => object.id === datasetInfo?.id);
    setBaseObjectId(selectedIsOwned ? datasetInfo.id : (ownedObjects[0]?.id || ''));
  }, [datasetInfo?.id, ownedObjects]);

  useEffect(() => {
    setLeftBranchId('');
    setRightBranchId('');
    setComparison(null);
  }, [projectId]);

  const mutate = async (key, action) => {
    setBusy(key);
    setError('');
    try {
      await action();
      await refresh();
    } catch (mutationError) {
      setError(messageFor(mutationError, 'The branch operation failed.'));
    } finally {
      setBusy(null);
    }
  };

  const create = async (event) => {
    event.preventDefault();
    if (!name.trim() || !ownedObjects.some(object => object.id === baseObjectId)) return;
    await mutate('create', async () => {
      await window.electronAPI.createAnalysisBranch(projectId, {
        name: name.trim(), description: description.trim(), baseAnalysisObjectId: baseObjectId,
      });
      setName('');
      setDescription('');
    });
  };

  const requestReview = (branch) => mutate(`review-${branch.id}`, () => (
    window.electronAPI.requestAnalysisBranchReview(projectId, branch.id, {
      title: `Review ${branch.name}`,
      summary: 'Review this saved version for final-project selection.',
    })
  ));

  const approvedByBranch = new Map(
    reviews.filter((review) => review.status === 'approved')
      .map((review) => [review.branchId, review])
  );
  const objectById = new Map(objects.map((object) => [object.id, object]));
  const finalObject = finalProjectAnalysis
    ? objectById.get(finalProjectAnalysis.analysisObjectId)
    : null;

  if (!projectId) {
    return <div className="h-full grid place-items-center text-textMuted">Select a project to manage analysis branches.</div>;
  }

  return (
    <div className="page-scroll custom-scrollbar">
      <div className="page-column space-y-5">
        <PageHeader title="Analysis Branches" icon={GitBranch} description="Try alternative analyses from a saved dataset version without changing the original." titleAction={<RefreshButton onClick={refresh} disabled={loading || !!busy} loading={loading} />} />

        {error && <div className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</div>}

        {branches.length >= 2 && (
          <section className="rounded-xl border border-border bg-surface p-4 space-y-3">
            <h3 className="font-bold text-text">Compare branches</h3>
            <div className="flex flex-wrap items-end gap-3">
              {[
                ['Left branch', leftBranchId, setLeftBranchId],
                ['Right branch', rightBranchId, setRightBranchId],
              ].map(([label, selected, select]) => (
                <label key={label} className="min-w-0 flex-1 basis-48 text-sm">{label}
                  <select className="input mt-1 w-full" aria-label={label} value={selected} disabled={!!busy}
                    onChange={event => { select(event.target.value); setComparison(null); }}>
                    <option value="">Select a branch</option>
                    {branches.map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </select>
                </label>
              ))}
              <button className="btn btn-secondary" disabled={!leftBranchId || !rightBranchId || leftBranchId === rightBranchId || !!busy}
                onClick={() => mutate('compare', async () => {
                  setComparison(null);
                  setComparison(await window.electronAPI.compareAnalysisBranches(projectId, leftBranchId, rightBranchId));
                })}>Compare recorded history</button>
            </div>
            {comparison && (
              <div className="space-y-2 text-sm text-textMuted">
                <div>Relationship: <span className="font-bold text-text">{comparisonRelationshipLabel(comparison.relation)}</span></div>
                <div>First saved version: <span>{analysisMethodLabel(comparison.left?.summary)}</span></div>
                <div>Second saved version: <span>{analysisMethodLabel(comparison.right?.summary)}</span></div>
                <BranchSettings comparison={comparison}
                  leftName={branches.find(branch => branch.id === leftBranchId)?.name}
                  rightName={branches.find(branch => branch.id === rightBranchId)?.name} />
              </div>
            )}
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-5">
          <section className="space-y-3">
            <div className="rounded-xl border border-border bg-surface p-4">
              <h3 className="text-sm font-semibold text-text">Final project analysis</h3>
              {finalProjectAnalysis ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-text">
                  <ShieldCheck size={18} className="text-success" />
                  <span className="font-semibold">Final project analysis selected</span>
                  <span className="text-textMuted">Project selection revision {finalProjectAnalysis.version}</span>
                  {finalObject && <span className="text-textMuted">· {savedAnalysisLabel(finalObject)}</span>}
                </div>
              ) : <p className="mt-2 text-sm text-textMuted">None chosen yet. After a branch is approved, choose Set as final project analysis so collaborators know which result to report.</p>}
            </div>

            {loading && branches.length === 0 ? (
              <div className="rounded-xl border border-border bg-surface p-10 grid place-items-center"><Loader2 className="animate-spin text-primary" /></div>
            ) : branches.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-surface p-6 text-sm text-textMuted"><p className="font-medium text-text">No branches yet</p><p className="mt-1">A branch is your own copy of a saved dataset version where you can try something different, such as another QC cutoff or clustering resolution. The original version is not changed, and only you see the branch until you choose Share for review.</p></div>
            ) : branches.map((branch) => {
              const owned = branch.ownerUserId === Number(userId);
              const branchReviews = reviews.filter((review) => review.branchId === branch.id);
              const approved = approvedByBranch.get(branch.id);
              const sourceObject = objectById.get(branch.baseAnalysisObjectId);
              const headObject = objectById.get(branch.headAnalysisObjectId);
              const latestReview = branchReviews[0];
              return (
                <article key={branch.id} className="rounded-xl border border-border bg-surface p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="font-bold text-text">{branch.name}</div>
                      <div className="text-xs text-textMuted mt-1">Branch revision {branch.version} · Owner: {owned ? 'You' : 'Project collaborator'}</div>
                      <div className="text-xs text-textMuted mt-1">Source: {sourceObject ? savedAnalysisLabel(sourceObject) : 'Dataset unavailable'}</div>
                      <div className="text-xs text-textMuted mt-1">Current dataset: {headObject ? savedAnalysisLabel(headObject) : 'Dataset unavailable'}</div>
                      <div className="text-xs text-textMuted mt-1">Review: {latestReview ? reviewStatusLabel(latestReview.status) : 'Not requested'}</div>
                    </div>
                    <span className={`text-xs rounded-full border px-2 py-1 ${branch.visibility === 'private' ? 'border-amber-500/30 text-amber-700 dark:text-amber-300' : 'border-success/30 text-success'}`}>
                      {branch.visibility === 'private' ? 'Private draft' : 'Shared with project'}
                    </span>
                  </div>
                  {branch.description && <p className="text-sm text-textMuted">{branch.description}</p>}
                  {branchReviews.length > 0 && (
                    <div className="space-y-2 border-t border-border pt-3">
                      {branchReviews.map((review) => (
                        <div key={review.id} className="rounded border border-border bg-background/50 p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-text">{review.title}</span>
                            <span className="rounded border border-border px-2 py-1 text-textMuted">{reviewStatusLabel(review.status)}</span>
                          </div>
                          {review.summary && <p className="mt-2 text-textMuted">{review.summary}</p>}
                          {review.decisionNote && (
                            <p className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-text">
                              <span className="font-semibold">Decision note:</span> {review.decisionNote}
                            </p>
                          )}
                          {(commentsByReview[review.id] || []).map((comment) => (
                            <p key={comment.id} className="mt-2 rounded border border-border bg-surface p-2 text-textMuted">
                              <span className="font-semibold text-text">Review comment:</span> {comment.body}
                            </p>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {owned && branch.visibility === 'private' && (
                      <button className="btn btn-secondary text-xs" disabled={!!busy} onClick={() => mutate(`publish-${branch.id}`, () => window.electronAPI.publishAnalysisBranch(projectId, branch.id))}>Share for review</button>
                    )}
                    {owned && branch.visibility === 'project' && (
                      <button className="btn btn-secondary text-xs" disabled={!!busy} onClick={() => requestReview(branch)}>Request review</button>
                    )}
                    {canReview && approved && approved.headAnalysisObjectId === branch.headAnalysisObjectId && (
                      <button className="btn btn-primary text-xs" disabled={!!busy} onClick={() => mutate(`promote-${branch.id}`, () => window.electronAPI.promoteAnalysisBranch(projectId, branch.id, approved.id))}>Set as final project analysis</button>
                    )}
                    <button
                      className="btn btn-secondary text-xs"
                      disabled={!!busy}
                      onClick={() => mutate(`export-${branch.id}`, () => (
                        window.electronAPI.downloadReproducibilityManifest(projectId, { branchId: branch.id })
                      ))}
                    >
                      <Download size={13} /> Download review record
                    </button>
                    <button
                      className="btn btn-secondary text-xs"
                      disabled={!!busy}
                      title="A Methods section drafted from the recorded parameters, software versions and method citations"
                      onClick={() => mutate(`methods-${branch.id}`, () => (
                        window.electronAPI.downloadMethodsText(projectId, { branchId: branch.id })
                      ))}
                    >
                      <Download size={13} /> Download Methods draft
                    </button>
                  </div>
                  {owned && (
                    <div className="flex flex-col sm:flex-row gap-2 border-t border-border pt-3">
                      <select
                        className="input flex-1 text-xs"
                        aria-label={`Choose a newer saved version for ${branch.name}`}
                        value={headSelections[branch.id] || ''}
                        onChange={(event) => setHeadSelections((current) => ({
                          ...current, [branch.id]: event.target.value,
                        }))}
                      >
                        <option value="">Select a newer dataset</option>
                        {latestVersions(ownedObjects, [headSelections[branch.id]])
                          .filter((object) => object.id !== branch.headAnalysisObjectId)
                          .map((object) => <option key={object.id} value={object.id} title={savedAnalysisLabel(object)}>{savedAnalysisLabel(object)}</option>)}
                      </select>
                      <button
                        className="btn btn-secondary text-xs"
                        disabled={!headSelections[branch.id] || !!busy}
                        onClick={() => mutate(`advance-${branch.id}`, () => window.electronAPI.advanceAnalysisBranch(
                          projectId, branch.id, headSelections[branch.id], branch.version
                        ))}
                      >
                        Update saved version
                      </button>
                    </div>
                  )}
                </article>
              );
            })}
          </section>

          <aside className="space-y-5">
            <form className="rounded-xl border border-border bg-surface p-4 space-y-3" onSubmit={create}>
              <h3 className="font-bold text-text">Create a private branch</h3>
              <label className="block space-y-1 text-sm"><span>Branch name</span><input className="input w-full" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. alternate QC strategy" maxLength={80} /></label>
              <label className="block space-y-1 text-sm"><span>Description</span><textarea className="input w-full min-h-20" value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What are you testing?" maxLength={1000} /></label>
              <label className="block space-y-1 text-sm"><span>Start from</span><select aria-label="Branch source dataset" className="input w-full" value={baseObjectId} onChange={(event) => setBaseObjectId(event.target.value)}>
                <option value="">Choose a saved dataset version</option>
                {latestVersions(ownedObjects, [baseObjectId, datasetInfo?.id]).map((object) => <option key={object.id} value={object.id} title={savedAnalysisLabel(object)}>{savedAnalysisLabel(object)}</option>)}
              </select></label>
              {ownedObjects.length === 0 && <p className="text-xs text-textMuted">Open a dataset and save a version before creating a branch.</p>}
              <button className="btn btn-primary w-full" disabled={!name.trim() || !baseObjectId || !!busy}>{busy === 'create' ? 'Creating…' : 'Create private branch'}</button>
              {objects.some((object) => Number(object.ownerUserId) !== Number(userId)) && (
                <div className="rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs text-textMuted">
                  To continue from a collaborator&apos;s dataset, first save your own copy of it in Runs &amp; results.
                  {setActiveTab && (
                    <button type="button" className="mt-2 block font-semibold text-primary hover:underline" onClick={() => setActiveTab('history')}>
                      Open Runs &amp; Results
                    </button>
                  )}
                </div>
              )}
            </form>

            {canReview && reviews.some((review) => review.status === 'open') && (
              <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
                <h3 className="font-bold text-text">Open reviews</h3>
                {reviews.filter((review) => review.status === 'open').map((review) => (
                  <div key={review.id} className="border-t border-border pt-3 first:border-0 first:pt-0">
                    <div className="text-sm font-semibold text-text">{review.title}</div>
                    <div className="text-xs text-textMuted mt-1">Saved version available for review</div>
                    {(commentsByReview[review.id] || []).map((comment) => (
                      <div key={comment.id} className="mt-2 rounded border border-border bg-background p-2 text-xs text-textMuted">
                        <span className="font-semibold text-text">Reviewer:</span> {comment.body}
                      </div>
                    ))}
                    <div className="mt-2 flex gap-2">
                      <input
                        className="input min-w-0 flex-1 text-xs"
                        value={commentDrafts[review.id] || ''}
                        maxLength={4000}
                        placeholder="Add a method or provenance comment"
                        onChange={(event) => setCommentDrafts((current) => ({
                          ...current, [review.id]: event.target.value,
                        }))}
                      />
                      <button
                        className="btn btn-secondary text-xs"
                        disabled={!commentDrafts[review.id]?.trim() || !!busy}
                        onClick={() => mutate(`comment-${review.id}`, async () => {
                          await window.electronAPI.addAnalysisBranchReviewComment(
                            projectId, review.id, commentDrafts[review.id].trim()
                          );
                          setCommentDrafts((current) => ({ ...current, [review.id]: '' }));
                        })}
                      >Comment</button>
                    </div>
                    <div className="flex gap-2 mt-2">
                      <button className="btn btn-primary text-xs" disabled={!!busy} onClick={() => mutate(`approve-${review.id}`, () => window.electronAPI.decideAnalysisBranchReview(projectId, review.id, 'approved', 'Approved for final project consideration.'))}>Approve</button>
                      <button className="btn btn-secondary text-xs" disabled={!!busy} onClick={() => mutate(`changes-${review.id}`, () => window.electronAPI.decideAnalysisBranchReview(projectId, review.id, 'changes_requested', 'Changes requested before promotion.'))}>Request changes</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <h3 className="font-bold text-text flex items-center gap-2">Project activity</h3>
              {auditEvents.length === 0 ? (
                <p className="text-xs text-textMuted">No recorded branch or export activity yet.</p>
              ) : auditEvents.slice(0, 8).map((event) => (
                <div key={event.id} className="border-t border-border pt-2 first:border-0 first:pt-0">
                  <div className="text-xs font-semibold text-text">{activityLabel(event.action)}</div>
                  <div className="text-xs text-textMuted">{formatDateTime(event.createdAt)}</div>
                </div>
              ))}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
