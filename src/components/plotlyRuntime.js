import Plotly from 'plotly.js/lib/core';
import bar from 'plotly.js/lib/bar';
import heatmap from 'plotly.js/lib/heatmap';
import scattergl from 'plotly.js/lib/scattergl';
import violin from 'plotly.js/lib/violin';

// Only the trace types the app draws. Histograms are drawn as bars from
// server-side bins, and violins carry their own box overlay.
Plotly.register([bar, heatmap, scattergl, violin]);

// 3D charts need WebGL scene code that only the 3D UMAP uses (about a quarter
// of this runtime). Load it the first time a figure contains a 3D trace.
let scene3d = null;
let loaded3d = false;
export const has3d = () => loaded3d;
export function needs3d(data) {
  return Array.isArray(data) && data.some((trace) => trace?.type === 'scatter3d');
}
export function ensure3d() {
  if (!scene3d) {
    scene3d = import('plotly.js/lib/scatter3d').then((module) => {
      Plotly.register(module.default || module);
      loaded3d = true;
    }).catch((error) => {
      scene3d = null;
      throw error;
    });
  }
  return scene3d;
}

export default Plotly;
