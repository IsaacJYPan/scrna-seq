import { afterEach, expect, it, vi } from 'vitest';
import Plotly, { ensure3d } from './plotlyRuntime';
import { downloadPlotImage, nextSceneEye } from './PlotlyRenderer';

vi.mock('./plotlyRuntime', () => ({
  default: { downloadImage: vi.fn(), toImage: vi.fn() },
  needs3d: (data) => Array.isArray(data) && data.some((trace) => trace?.type === 'scatter3d'),
  ensure3d: vi.fn(async () => {}),
  has3d: () => true,
}));
vi.mock('react-plotly.js/factory', () => ({ default: vi.fn(() => () => null) }));
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });

it('preserves the existing unguarded Plotly export contract', async () => {
  const graph = {}, options = { format: 'png', filename: 'original', width: 1000 };
  Plotly.downloadImage.mockResolvedValueOnce('original export');
  expect(await downloadPlotImage(graph, options)).toBe('original export');
  expect(Plotly.downloadImage).toHaveBeenCalledExactlyOnceWith(graph, options);
  expect(Plotly.toImage).not.toHaveBeenCalled();
});

it('does not even render an export when current retained-view access was already lost', async () => {
  await downloadPlotImage({}, { format: 'png' }, () => false);
  expect(Plotly.toImage).not.toHaveBeenCalled();
});

it('does not start a download when access is lost during Plotly image conversion', async () => {
  let finish, allowed = true;
  Plotly.toImage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const exporting = downloadPlotImage({}, { format: 'png', filename: 'retained' }, () => allowed);
  expect(Plotly.toImage).toHaveBeenCalledOnce(); allowed = false; finish('data:image/png;base64,aGVsbG8='); await exporting;
  expect(click).not.toHaveBeenCalled(); expect(document.querySelector('a[download]')).toBeNull();
  expect(Plotly.downloadImage).not.toHaveBeenCalled();
});

it('downloads only the completed current retained image and removes its temporary anchor', async () => {
  Plotly.toImage.mockResolvedValueOnce('data:image/png;base64,aGVsbG8=');
  let downloaded;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloaded = { href: this.href, name: this.download, connected: this.isConnected }; });
  const graph = {};
  await downloadPlotImage(graph, { format: 'png', filename: 'retained-points', width: 1000, height: 700 }, () => true);
  expect(Plotly.toImage).toHaveBeenCalledExactlyOnceWith(graph, { format: 'png', width: 1000, height: 700 });
  expect(click).toHaveBeenCalledOnce(); expect(downloaded).toEqual({ href: 'data:image/png;base64,aGVsbG8=', name: 'retained-points.png', connected: true });
  expect(document.querySelector('a[download]')).toBeNull();
});

it('loads 3D chart support before exporting a 3D figure, and not for 2D ones', async () => {
  Plotly.toImage.mockResolvedValue('data:image/png;base64,aGVsbG8=');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await downloadPlotImage({ data: [{ type: 'scattergl' }] }, { format: 'png' }, () => true);
  expect(ensure3d).not.toHaveBeenCalled();
  await downloadPlotImage({ data: [{ type: 'scatter3d' }] }, { format: 'png' }, () => true);
  expect(ensure3d).toHaveBeenCalledOnce();
});

it('zooms a 3D camera by a constant step and stops at fixed distance bounds', () => {
  const center = { x: 0, y: 0, z: 0 };
  const eye = { x: 1.25, y: 1.25, z: 1.25 };
  const distance = point => Math.hypot(point.x, point.y, point.z);
  const out = nextSceneEye(eye, center, 120), back = nextSceneEye(out, center, -120);
  expect(distance(out) / distance(eye)).toBeCloseTo(Math.exp(0.144), 5);
  expect(distance(back)).toBeCloseTo(distance(eye), 5);
  // One oversized wheel event is capped to a normal step.
  expect(distance(nextSceneEye(eye, center, 5000))).toBeCloseTo(distance(nextSceneEye(eye, center, 240)), 5);
  let far = eye; for (let i = 0; i < 50; i += 1) far = nextSceneEye(far, center, 120) || far;
  expect(distance(far)).toBeCloseTo(4.5, 5);
  // At a bound nothing changes, so the page may scroll instead.
  expect(nextSceneEye(far, center, 120)).toBeNull();
});
