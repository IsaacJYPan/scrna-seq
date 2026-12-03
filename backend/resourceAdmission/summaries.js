'use strict';

// Bounded projection of a result's summary for agents and comparison views:
// at most 30 simple fields (numbers, booleans, short strings), nothing else.

function parseMetadata(text) {
  if (text && typeof text === 'object') return text;
  try { return JSON.parse(text || '{}'); } catch { return {}; }
}

function boundedSummary(metadata) {
  const summary = metadata && typeof metadata.summary === 'object' && metadata.summary ? metadata.summary : {};
  const out = {};
  for (const [key, value] of Object.entries(summary).slice(0, 30)) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string' && value.length <= 80) out[key] = value;
  }
  // How samples were integrated, as plain values a run list can compare.
  const integration = summary.integration && typeof summary.integration === 'object' ? summary.integration : null;
  if (integration && typeof integration.method === 'string' && integration.method.length <= 16) {
    out.integrationMethod = integration.method;
    if (typeof integration.batch === 'string' && integration.batch.length <= 16) out.integrationBatch = integration.batch;
  }
  return out;
}

module.exports = { boundedSummary, parseMetadata };
