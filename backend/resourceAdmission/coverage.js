'use strict';

// How much of the data a run actually analyzed. A method can finish without
// errors while testing only a few of its groups (for example cell types with
// too few samples in one condition are skipped), so "passed" alone misleads.
// Coverage is read from what the run reported: `<unit>_tested` and
// `<unit>_skipped` counts from a library method's summary output, or the
// built-in condition comparison's tested count and skipped cell types.

const UNIT = /^[a-z][a-z0-9_]{0,40}$/;

function count(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 && n <= 1e7 ? n : null;
}

function describe(tested, skipped, unit) {
  const total = tested + skipped;
  if (!total) return null;
  return {
    tested,
    skipped,
    total,
    unit,
    // At most half tested: the result speaks for a minority of the data.
    low: skipped > 0 && skipped >= tested,
    text: `${tested} of ${total} ${unit} tested`,
  };
}

// From a method's summary values (snake-case `x_tested` / `x_skipped` pairs).
function coverageFromMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return null;
  for (const [key, value] of Object.entries(metrics)) {
    const m = /^(.*)_tested$/.exec(key);
    if (!m || !UNIT.test(m[1])) continue;
    const tested = count(value);
    const skipped = count(metrics[`${m[1]}_skipped`]);
    if (tested === null || skipped === null) continue;
    const found = describe(tested, skipped, m[1].replace(/_/g, ' '));
    if (found) return found;
  }
  return null;
}

// From a result's stored metadata: a recorded coverage, a method summary, or
// the built-in condition comparison's summary.
function coverageFromMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return null;
  const recorded = metadata.coverage;
  if (recorded && typeof recorded === 'object') {
    const tested = count(recorded.tested);
    const skipped = count(recorded.skipped);
    const unit = typeof recorded.unit === 'string' && /^[a-z][a-z0-9 ]{0,40}$/.test(recorded.unit) ? recorded.unit : 'groups';
    if (tested !== null && skipped !== null) return describe(tested, skipped, unit);
  }
  const summary = metadata.summary && typeof metadata.summary === 'object' ? metadata.summary : null;
  if (!summary) return null;
  const tested = count(summary.testedCellTypeCount);
  if (tested !== null && Array.isArray(summary.skippedCellTypes)) {
    return describe(tested, Math.min(summary.skippedCellTypes.length, 1000), 'cell types');
  }
  return coverageFromMetrics(summary);
}

// The run's technical status for people and agents: it finished and its
// outputs were checked, and whether it covered most of the data.
function technicalValidation(coverage) {
  return coverage && coverage.low ? 'passed_with_warnings' : 'passed';
}

function coverageWarning(coverage) {
  if (!coverage || !coverage.low) return null;
  return `Only ${coverage.tested} of ${coverage.total} ${coverage.unit} were tested; ${coverage.skipped} were skipped. `
    + 'Read the method\'s overview table for why before interpreting or accepting the result.';
}

module.exports = { coverageFromMetrics, coverageFromMetadata, technicalValidation, coverageWarning };
