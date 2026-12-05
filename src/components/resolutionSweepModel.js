// Turns a resolution sweep from the analysis server into plain sentences about
// how clusters change as the resolution rises.

export const DEFAULT_SWEEP_RESOLUTIONS = '0.2, 0.4, 0.6, 0.8, 1.2, 1.6';

export function parseResolutionList(text) {
  const parts = String(text || '').split(',').map(part => part.trim()).filter(Boolean);
  const values = parts.map(Number);
  if (!values.length || values.some(value => !Number.isFinite(value))) {
    return { error: 'Enter resolutions as numbers separated by commas, for example 0.2, 0.4, 0.8.' };
  }
  const unique = [...new Set(values.map(value => Math.round(value * 1000) / 1000))].sort((a, b) => a - b);
  if (unique.some(value => value < 0.01 || value > 5)) return { error: 'Each resolution must be between 0.01 and 5.' };
  if (unique.length < 2) return { error: 'Enter at least two resolutions to compare.' };
  if (unique.length > 8) return { error: 'Compare at most 8 resolutions at once.' };
  return { values: unique };
}

const byId = (a, b) => (Number(a) - Number(b)) || String(a).localeCompare(String(b));

// For each step up in resolution: which clusters split, and which merge
// (several clusters feeding one, which usually means unstable boundaries).
export function describeSweepChanges(sweep) {
  const flows = Array.isArray(sweep?.flows) ? sweep.flows : [];
  return flows.map((flow) => {
    const links = Array.isArray(flow.links) ? flow.links : [];
    const outgoing = new Map();
    const incoming = new Map();
    for (const link of links) {
      const from = String(link.from);
      const to = String(link.to);
      outgoing.set(from, [...(outgoing.get(from) || []), { id: to, cells: Number(link.cells) || 0 }]);
      incoming.set(to, [...(incoming.get(to) || []), from]);
    }
    const splits = [...outgoing.entries()]
      .filter(([, parts]) => parts.length > 1)
      .sort(([a], [b]) => byId(a, b))
      .map(([from, parts]) => ({ from, into: parts.sort((a, b) => b.cells - a.cells) }));
    const merges = [...incoming.entries()]
      .filter(([, sources]) => sources.length > 1)
      .sort(([a], [b]) => byId(a, b))
      .map(([to, sources]) => ({ to, from: sources.sort(byId) }));
    return { fromResolution: flow.from_resolution, toResolution: flow.to_resolution, splits, merges };
  });
}
