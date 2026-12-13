import React from 'react';
import createPlotlyComponent from 'react-plotly.js/factory';
import Plotly, { ensure3d, has3d, needs3d } from './plotlyRuntime';

const PlotlyPlot = createPlotlyComponent(Plotly);

// Keep exports on the same lazy boundary as the curated plotting runtime.
export async function renderPlotPng(graph, scale = 1) {
  if (needs3d(graph?.data)) await ensure3d();
  return Plotly.toImage(graph, { format: 'png', scale });
}

export async function downloadPlotImage(graph, options, isCurrent) {
  if (needs3d(graph?.data)) await ensure3d();
  if (typeof isCurrent !== 'function') return Plotly.downloadImage(graph, options);
  if (!isCurrent()) return;
  const { filename = 'plot', format = 'png', ...imageOptions } = options;
  const image = await Plotly.toImage(graph, { ...imageOptions, format });
  // The retained viewer may lose access while Plotly is rendering the image.
  if (!isCurrent()) return;
  const link = document.createElement('a');
  link.href = image; link.download = `${filename}.${format}`;
  document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); }
  return image;
}

// Plotly's 3D wheel zoom scales each step by the time since the previous
// camera change, so the first scroll after a pause can throw the cloud out of
// view. Zoom by a constant factor per wheel step instead, within fixed bounds,
// and let the page scroll once a bound is reached.
const SCENE_ZOOM_PER_PIXEL = 0.0012;
const SCENE_MIN_DISTANCE = 0.4;
const SCENE_MAX_DISTANCE = 4.5;

export function nextSceneEye(eye, center, deltaY) {
  const offset = { x: eye.x - center.x, y: eye.y - center.y, z: eye.z - center.z };
  const distance = Math.hypot(offset.x, offset.y, offset.z);
  if (!Number.isFinite(distance) || distance === 0) return null;
  const step = Math.max(-240, Math.min(240, deltaY));
  const next = Math.max(SCENE_MIN_DISTANCE, Math.min(SCENE_MAX_DISTANCE, distance * Math.exp(step * SCENE_ZOOM_PER_PIXEL)));
  if (Math.abs(next - distance) < 1e-6) return null;
  const scale = next / distance;
  return { x: center.x + offset.x * scale, y: center.y + offset.y * scale, z: center.z + offset.z * scale };
}

function wheelPixels(event) {
  if (event.deltaMode === 1) return event.deltaY * 16;
  if (event.deltaMode === 2) return event.deltaY * 400;
  return event.deltaY;
}

export default function PlotlyRenderer({ onInitialized, useResizeHandler, config, boundedSceneZoom = false, ...props }) {
  const [graph, setGraph] = React.useState(null);
  const wants3d = needs3d(props.data);
  const [, setLoaded3d] = React.useState(has3d);
  const ready3d = !wants3d || has3d();
  React.useEffect(() => {
    if (ready3d) return undefined;
    let live = true;
    ensure3d().then(() => { if (live) setLoaded3d(true); }).catch(() => {});
    return () => { live = false; };
  }, [ready3d]);
  // Plotly's global zoom/legend tips outlive their page during tab navigation.
  // Keep the visible modebar controls and data hover labels without those tips.
  const plotConfig = React.useMemo(() => ({ showTips: false, ...config, ...(boundedSceneZoom ? { scrollZoom: false } : {}) }), [config, boundedSceneZoom]);
  React.useEffect(() => {
    if (!graph || !boundedSceneZoom) return undefined;
    const onWheel = (event) => {
      const camera = graph._fullLayout?.scene?.camera;
      if (!camera?.eye || Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
      // Keep Plotly's own time-scaled zoom from running.
      event.stopPropagation();
      const eye = nextSceneEye(camera.eye, camera.center || { x: 0, y: 0, z: 0 }, wheelPixels(event));
      if (!eye) return;
      event.preventDefault();
      // Send the whole camera: a nested eye update is dropped while the
      // layout's camera is still unset (null).
      Plotly.relayout(graph, { 'scene.camera': { ...camera, eye } }).catch(() => {});
    };
    graph.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => graph.removeEventListener('wheel', onWheel, { capture: true });
  }, [graph, boundedSceneZoom]);
  React.useEffect(() => {
    if (!graph || !useResizeHandler || typeof ResizeObserver === 'undefined') return;
    let timer;
    // A hidden tab can miss window.resize. Observe its own box so returning to
    // it, opening the sidebar, and wrapping a toolbar all resize the chart.
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      if (!graph.clientWidth || !graph.clientHeight) return;
      timer = setTimeout(() => {
        if (graph.isConnected && graph.clientWidth && graph.clientHeight) {
          // Navigation can hide the graph again during Plotly's resize debounce.
          Plotly.Plots.resize(graph).catch(() => {});
        }
      }, 80);
    });
    observer.observe(graph);
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [graph, useResizeHandler]);

  const handleInitialized = React.useCallback((figure, element) => {
    setGraph(element);
    onInitialized?.(figure, element);
  }, [onInitialized]);

  if (!ready3d) return null;
  return React.createElement(PlotlyPlot, { ...props, config: plotConfig, useResizeHandler, onInitialized: handleInitialized });
}
