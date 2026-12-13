import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Clock3, GitBranch, Loader2, Maximize2, RefreshCw } from 'lucide-react';
import {
  Background, Controls, MiniMap, Position, ReactFlow, Handle,
  useEdgesState, useNodesState,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import dagre from 'dagre';
import { formatAnalysisObjectDisplayName } from '../backendWorkspaceModel';
import PageHeader from '../components/PageHeader';

const NODE_WIDTH = 216;
const NODE_HEIGHT = 64;

function formatObjectLabel(node) {
  const label = typeof node?.label === 'string' ? node.label.trim() : '';
  if (label && label !== node?.id && !/^(?:ao|job|artifact|object)[_-]/i.test(label)) {
    return formatAnalysisObjectDisplayName(label, node?.createdAt);
  }
  return 'Dataset';
}

function compactRecordedDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  // Saved versions of one dataset are often made on the same day, so the time tells them apart.
  return new Intl.DateTimeFormat(undefined, {
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(date);
}

const RELATIONSHIP_COPY = {
  checkpoint_fork: {
    label: 'Branch from saved version',
    description: 'Created from a saved version. The source analysis remains unchanged.',
  },
  checkpoint: {
    label: 'Saved version',
    description: 'An earlier saved version of this dataset.',
  },
  derived_from: {
    label: 'Derived result',
    description: 'Made by an analysis step that used this dataset.',
  },
  branch: {
    label: 'Analysis branch',
    description: 'Started a separate analysis branch from this dataset.',
  },
  integration_input: {
    label: 'Integration input',
    description: 'Used as an input to an integration result.',
  },
  comparison_input: {
    label: 'Comparison input',
    description: 'Used in a comparison.',
  },
  manual_link: {
    label: 'Linked',
    description: 'A workflow linked these two datasets.',
  },
};

function describeRelationship(edge) {
  const type = typeof edge?.edgeType === 'string' ? edge.edgeType : '';
  return RELATIONSHIP_COPY[type] || {
    label: 'Linked',
    description: 'A workflow linked these two datasets.',
  };
}

function layoutGraph(nodes, edges) {
  const graph = new dagre.graphlib.Graph();
  graph.setDefaultEdgeLabel(() => ({}));
  graph.setGraph({ rankdir: 'TB', nodesep: 32, ranksep: 48, marginx: 20, marginy: 20 });
  nodes.forEach((node) => graph.setNode(node.id, { width: NODE_WIDTH, height: NODE_HEIGHT }));
  edges.forEach((edge) => graph.setEdge(edge.source, edge.target));
  dagre.layout(graph);

  return {
    nodes: nodes.map((node) => {
      const position = graph.node(node.id);
      return {
        ...node,
        targetPosition: Position.Top,
        sourcePosition: Position.Bottom,
        position: { x: position.x - (NODE_WIDTH / 2), y: position.y - (NODE_HEIGHT / 2) },
      };
    }),
    edges,
  };
}

function LineageNode({ data }) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => data.onSelect?.(data.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          data.onSelect?.(data.id);
        }
      }}
      aria-label={`Inspect ${data.label}`}
      aria-pressed={data.selected}
      style={{ width: NODE_WIDTH, height: NODE_HEIGHT }}
      title={`Inspect ${data.label}`}
      className={`rounded-lg border-2 bg-surface px-3 py-2 text-left shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
        data.selected ? 'border-primary ring-2 ring-primary/20' : 'border-border hover:border-primary/60'
      }`}
    >
      <Handle type="target" position={Position.Top} className="!h-2 !w-2 !bg-primary" />
      <div className="flex items-start gap-2">
        <GitBranch size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-text">{data.label}</p>
        </div>
      </div>
      <div className="mt-1 flex items-center gap-2 text-xs font-semibold text-textMuted">
        <span className="truncate normal-case tracking-normal" title={`Recorded analysis ID: ${data.id}`}>
          {data.recordedDate || `ID …${String(data.id).slice(-6)}`}
        </span>
        {data.isRoot && <span className="rounded bg-success/10 px-1.5 py-0.5 text-success">start</span>}
      </div>
      <Handle type="source" position={Position.Bottom} className="!h-2 !w-2 !bg-primary" />
    </div>
  );
}

const nodeTypes = { lineage: LineageNode };

function getActiveSelection(currentWs, datasetInfo) {
  const projectId = datasetInfo?.projectId || currentWs?.selectedProjectId || null;
  if (!projectId) return { projectId: null, objectId: null };
  if (datasetInfo?.id && datasetInfo?.projectId === projectId) {
    return { projectId, objectId: datasetInfo.id };
  }
  const selectedIds = Array.isArray(currentWs?.selectedObjectIds) ? currentWs.selectedObjectIds : [];
  const selectedObject = (currentWs?.objects || []).find((object) => (
    object?.projectId === projectId && selectedIds.includes(object.id)
  ));
  return { projectId, objectId: selectedObject?.id || null };
}

function EdgeList({ title, edges, nodeById, onSelect }) {
  return (
    <section className="rounded-xl border border-border bg-surface/70 p-4">
      <h3 className="text-sm font-bold text-text">{title}</h3>
      {edges.length === 0 ? (
        <p className="mt-2 text-sm text-textMuted">None recorded.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {edges.map((edge) => {
            const relatedId = title === 'Parents' ? edge.parentAnalysisObjectId : edge.childAnalysisObjectId;
            const related = nodeById.get(relatedId);
            const relationship = describeRelationship(edge);
            const isVisible = Boolean(related);
            return (
              <li key={edge.id}>
                {isVisible ? (
                  <button
                    type="button"
                    onClick={() => onSelect?.(relatedId)}
                    className="w-full rounded-lg border border-border/70 bg-background/60 p-3 text-left transition-colors hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <p className="truncate text-sm font-semibold text-text">{formatObjectLabel(related)}</p>
                    <p className="mt-2 text-xs font-semibold text-primary">{relationship.label}</p>
                    <p className="mt-1 text-xs leading-relaxed text-textMuted">{relationship.description}</p>
                  </button>
                ) : (
                  <div className="rounded-lg border border-border/70 bg-background/60 p-3 text-left">
                    <p className="text-sm font-semibold text-text">Related object not shown</p>
                    <p className="mt-1 text-xs leading-relaxed text-textMuted">This relationship is recorded, but its other object is outside this bounded lineage view.</p>
                    <p className="mt-2 text-xs font-semibold text-primary">{relationship.label}</p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * Read-only project lineage. Durable edges are created only by reviewed worker
 * handlers, so this UI never offers client-side graph or provenance mutation.
 */
export default function LineageExplorer({ currentWs, datasetInfo, theme }) {
  const { projectId, objectId } = getActiveSelection(currentWs, datasetInfo);
  const [graph, setGraph] = useState(null);
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [isFreshForSelection, setIsFreshForSelection] = useState(false);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const graphSelection = useRef(null);
  const requestRef = useRef(0);
  const canvasRef = useRef(null);
  const manualViewportRef = useRef(false);
  const [flow, setFlow] = useState(null);
  const [showMinimap, setShowMinimap] = useState(false);
  const fitGraph = useCallback(() => {
    manualViewportRef.current = false;
    flow?.fitView({ padding: 0.18, maxZoom: 1, duration: 0 });
  }, [flow]);

  useEffect(() => {
    manualViewportRef.current = false;
  }, [projectId, objectId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !flow || typeof ResizeObserver === 'undefined') return;
    let frame;
    let previousSize;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      if (width < 1 || height < 1) return;
      setShowMinimap(width >= 700 && height >= 440);
      if (previousSize && Math.abs(width - previousSize.width) < 2 && Math.abs(height - previousSize.height) < 2) return;
      previousSize = { width, height };
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!manualViewportRef.current) flow.fitView({ padding: 0.18, maxZoom: 1, duration: 0 });
      });
    });
    observer.observe(canvas);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [flow]);

  // Selection, theme changes and collaborator refreshes preserve deliberate pan
  // and zoom. New graph content is fitted only while automatic fitting is active.
  useEffect(() => {
    if (!flow || manualViewportRef.current || nodes.length === 0) return;
    const frame = requestAnimationFrame(() => flow.fitView({ padding: 0.18, maxZoom: 1, duration: 0 }));
    return () => cancelAnimationFrame(frame);
  }, [flow, graph, nodes.length]);

  const loadLineage = useCallback(async () => {
    const requestId = ++requestRef.current;
    if (!projectId || !objectId) {
      setGraph(null);
      setBranches([]);
      setNodes([]);
      setEdges([]);
      setSelectedNodeId(null);
      setIsFreshForSelection(false);
      setFailed(false);
      return;
    }
    const getLineage = window.electronAPI?.getProjectAnalysisObjectLineage;
    if (typeof getLineage !== 'function') {
      setGraph(null);
      setFailed(true);
      return;
    }
    setLoading(true);
    setFailed(false);
    setIsFreshForSelection(false);
    try {
      const [response, branchRows] = await Promise.all([
        getLineage(projectId, objectId),
        typeof window.electronAPI?.listAnalysisBranches === 'function'
          ? window.electronAPI.listAnalysisBranches(projectId).catch(() => [])
          : Promise.resolve([]),
      ]);
      if (requestRef.current !== requestId) return;
      const safeGraph = response && typeof response === 'object' ? response : null;
      setGraph(safeGraph);
      setBranches(Array.isArray(branchRows) ? branchRows : []);
      const refreshing = graphSelection.current === objectId;
      setSelectedNodeId(previous => refreshing && Array.isArray(safeGraph?.nodes) && safeGraph.nodes.some(node => node?.id === previous) ? previous : objectId);
      graphSelection.current = objectId;
      setIsFreshForSelection(true);
    } catch {
      if (requestRef.current !== requestId) return;
      setGraph(null);
      setBranches([]);
      setSelectedNodeId(null);
      setIsFreshForSelection(false);
      setFailed(true);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [objectId, projectId, setEdges, setNodes]);

  useEffect(() => {
    loadLineage();
    return () => { requestRef.current += 1; };
  }, [loadLineage]);

  // Keep the empty fallbacks referentially stable. Without this memoization an
  // unavailable/initial graph continuously retriggers the layout effect.
  const graphNodes = useMemo(() => (Array.isArray(graph?.nodes) ? graph.nodes : []), [graph]);
  const graphEdges = useMemo(() => (Array.isArray(graph?.edges) ? graph.edges : []), [graph]);
  const nodeById = useMemo(() => new Map(graphNodes.map((node) => [node.id, node])), [graphNodes]);
  const selectedNode = nodeById.get(selectedNodeId) || null;
  const selectedParents = graphEdges.filter((edge) => edge.childAnalysisObjectId === selectedNodeId);
  const selectedChildren = graphEdges.filter((edge) => edge.parentAnalysisObjectId === selectedNodeId);
  const selectedBranches = branches.filter((branch) => (
    branch.baseAnalysisObjectId === selectedNodeId || branch.headAnalysisObjectId === selectedNodeId
  ));

  useEffect(() => {
    const rawNodes = graphNodes
      .filter((node) => typeof node?.id === 'string' && node.id)
      .map((node) => ({
        id: node.id,
        type: 'lineage',
        data: {
          id: node.id,
          label: formatObjectLabel(node),
          objectType: typeof node.objectType === 'string' ? node.objectType : 'dataset',
          recordedDate: compactRecordedDate(node.createdAt),
          isRoot: node.id === graph?.rootObjectId,
          onSelect: setSelectedNodeId,
        },
      }));
    const knownIds = new Set(rawNodes.map((node) => node.id));
    const rawEdges = graphEdges
      .filter((edge) => knownIds.has(edge.parentAnalysisObjectId) && knownIds.has(edge.childAnalysisObjectId))
      .map((edge) => ({
        id: typeof edge.id === 'string' ? edge.id : `${edge.parentAnalysisObjectId}-${edge.childAnalysisObjectId}`,
        source: edge.parentAnalysisObjectId,
        target: edge.childAnalysisObjectId,
        type: 'default',
        animated: false,
        ariaLabel: describeRelationship(edge).label,
      }));
    const layout = layoutGraph(rawNodes, rawEdges);
    setNodes(layout.nodes);
    setEdges(layout.edges);
  }, [graph, graphEdges, graphNodes, setEdges, setNodes]);

  // Keep selection independent of layout so inspecting a node never re-runs Dagre.
  const visibleNodes = useMemo(() => nodes.map(node => ({
    ...node, data: { ...node.data, selected: node.id === selectedNodeId },
  })), [nodes, selectedNodeId]);
  const visibleEdges = useMemo(() => edges.map(edge => {
    const related = edge.source === selectedNodeId || edge.target === selectedNodeId;
    const color = related ? '#3b82f6' : theme === 'dark' ? '#94a3b8' : '#64748b';
    return {
      ...edge,
      style: { stroke: color, strokeWidth: related ? 3 : 1.6 },
      markerEnd: { type: 'arrowclosed', color, width: related ? 7 : 10, height: related ? 7 : 10 },
    };
  }), [edges, selectedNodeId, theme]);

  const focusNode = useCallback(id => {
    setSelectedNodeId(id);
    const node = nodes.find(candidate => candidate.id === id);
    if (!node || !flow?.setCenter) return;
    manualViewportRef.current = true;
    flow.setCenter(node.position.x + NODE_WIDTH / 2, node.position.y + NODE_HEIGHT / 2, {
      zoom: Math.max(1, flow.getZoom()),
      duration: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 220,
    });
  }, [nodes, flow]);

  const onNodeClick = useCallback((_event, node) => setSelectedNodeId(node.id), []);

  if (!projectId) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-8">
        <div className="max-w-lg rounded-xl border border-dashed border-border bg-surface p-8 text-center">
          <GitBranch size={38} className="mx-auto text-primary" aria-hidden="true" />
          <h2 className="mt-4 text-xl font-bold text-text">Select a project</h2>
          <p className="mt-2 text-sm text-textMuted">Analysis lineage is available after you select a project.</p>
        </div>
      </div>
    );
  }

  if (!objectId) {
    return (
      <div className="flex h-full items-center justify-center bg-background p-8">
        <div className="max-w-lg rounded-xl border border-dashed border-border bg-surface p-8 text-center">
          <GitBranch size={38} className="mx-auto text-primary" aria-hidden="true" />
          <h2 className="mt-4 text-xl font-bold text-text">Select a dataset</h2>
          <p className="mt-2 text-sm text-textMuted">Choose a dataset on the Projects page to view its recorded relationships.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="lineage-view flex h-full min-h-0 flex-col bg-background">
      <PageHeader title="Lineage" icon={GitBranch} className="shrink-0 border-b border-border bg-surface/60 px-4 py-3 sm:px-6"
        description={<span className="sr-only">Where the selected dataset came from and what was made from it.</span>}
        actions={<>
          {nodes.length > 0 && <button type="button" onClick={fitGraph} aria-label="Fit graph to view" className="btn btn-secondary inline-flex items-center gap-2"><Maximize2 size={16} aria-hidden="true" />Fit graph</button>}
          <button onClick={loadLineage} disabled={loading} className="btn btn-secondary inline-flex items-center gap-2 text-sm">
            {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />} Refresh
          </button>
        </>}>
        {!isFreshForSelection && <p className="flex items-center gap-1.5 text-xs text-textMuted" aria-live="polite">
          <Clock3 size={13} aria-hidden="true" />
          Refresh to check for collaborator changes.
        </p>}
      </PageHeader>

      {failed ? (
        <div className="m-6 flex max-w-2xl items-start gap-3 rounded-xl border border-danger/30 bg-danger/10 p-4 text-danger">
          <AlertTriangle size={20} className="mt-0.5 shrink-0" />
          <div><p className="font-bold">Lineage unavailable</p><p className="mt-1 text-sm">The lineage metadata could not be loaded. Check your project access and retry.</p></div>
        </div>
      ) : loading && !graph ? (
        <div className="flex flex-1 items-center justify-center"><Loader2 size={34} className="animate-spin text-primary" aria-label="Loading lineage" /></div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
          {graph?.truncated && (
            <div className="mx-6 mt-5 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-amber-900 dark:text-amber-100" role="status">
              <AlertTriangle size={20} className="mt-0.5 shrink-0" />
              <div><p className="font-bold">Lineage view is bounded</p><p className="mt-1 text-sm">This graph reached its safe display limit. It may not include every recorded relationship.</p></div>
            </div>
          )}
          <div className="grid grid-cols-1 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <section ref={canvasRef} aria-label="Recorded lineage graph" className="relative h-[440px] min-h-[440px] border-b border-border bg-slate-100 dark:bg-slate-950/40 lg:h-full lg:min-h-[360px] lg:border-b-0 lg:border-r">
            {graphNodes.length === 0 ? (
              <div className="flex h-full min-h-[340px] items-center justify-center p-8 text-center">
                <div><GitBranch size={38} className="mx-auto text-textMuted" aria-hidden="true" /><p className="mt-3 font-bold text-text">This is a root analysis</p><p className="mt-1 text-sm text-textMuted">No parent or child relationships have been recorded yet.</p></div>
              </div>
            ) : (
              <ReactFlow
                nodes={visibleNodes} edges={visibleEdges} minZoom={0.01} nodesFocusable={false} elementsSelectable={false} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
                onNodeClick={onNodeClick} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.18, maxZoom: 1 }}
                onInit={setFlow} onMoveStart={(event) => { if (event) manualViewportRef.current = true; }}
                nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false}
                proOptions={{ hideAttribution: true }}
              >
                <Background color={theme === 'dark' ? '#334155' : '#d8e0ea'} gap={16} />
                <Controls showFitView={false} showInteractive={false} onZoomIn={() => { manualViewportRef.current = true; }} onZoomOut={() => { manualViewportRef.current = true; }} className="border border-border bg-surface fill-slate-400" />
                {showMinimap && <MiniMap pannable zoomable nodeColor={node => node.data.selected ? '#2563eb' : '#94a3b8'} maskColor="rgba(15, 23, 42, 0.7)" style={{ width: 96, height: 60 }} className="border border-border bg-surface" />}
              </ReactFlow>
            )}
          </section>
          <aside tabIndex={0} aria-label="Lineage details" className="min-h-0 bg-surface p-4 custom-scrollbar lg:overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset">
            {selectedNode ? (
              <div className="space-y-3">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-primary">Selected analysis</p>
                    {graph?.rootObjectId && nodeById.has(graph.rootObjectId) && selectedNodeId !== graph.rootObjectId && (
                      <button type="button" onClick={() => focusNode(graph.rootObjectId)} className="text-xs font-bold text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">Jump to start</button>
                    )}
                  </div>
                  <h3 className="mt-1 break-words text-lg font-bold text-text">{formatObjectLabel(selectedNode)}</h3>
                  <button type="button" className="mt-2 text-sm font-medium text-primary hover:underline" onClick={() => focusNode(selectedNodeId)}>Center on selection</button>
                </div>
                <EdgeList title="Parents" edges={selectedParents} nodeById={nodeById} onSelect={focusNode} />
                <EdgeList title="Children" edges={selectedChildren} nodeById={nodeById} onSelect={focusNode} />
                <section className="rounded-xl border border-border bg-surface/70 p-4">
                  <h3 className="text-sm font-bold text-text">Analysis branches</h3>
                  {selectedBranches.length === 0 ? (
                    <p className="mt-2 text-sm text-textMuted">None based on this saved version.</p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {selectedBranches.map((branch) => (
                        <li key={branch.id} className="rounded-lg border border-border/70 bg-background/60 p-3">
                          <p className="text-sm font-semibold text-text">{branch.name || 'Analysis branch'}</p>
                          <p className="mt-1 text-xs text-textMuted">
                            {branch.visibility === 'project' ? 'Shared with the project' : 'Private draft'} · saved version {branch.version}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            ) : (
              <div className="flex h-full min-h-64 flex-col items-center justify-center text-center"><GitBranch size={38} className="text-textMuted" aria-hidden="true" /><p className="mt-3 text-sm text-textMuted">Select a dataset to inspect its recorded relationships.</p></div>
            )}
          </aside>
        </div>
        </div>
      )}
    </div>
  );
}
