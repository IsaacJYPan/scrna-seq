// The number of principal components carried into Cluster, UMAP and Harmony.
// It is chosen once, on the PCA page, and every later step defaults to it.

export const PCA_DIMS_MIN = 5;
export const PCA_DIMS_MAX = 50;

function clamp(value, max = PCA_DIMS_MAX) {
  return Math.min(Math.max(value, PCA_DIMS_MIN), Math.min(PCA_DIMS_MAX, max));
}

// Where the variance curve flattens: the first component past 90% cumulative
// variance that adds under 5% on its own, or the last component after which
// the next one adds less than 0.1% more than it, whichever comes first.
// Variance is relative to the components computed, not the whole dataset.
export function suggestPcaDims(stdevs = []) {
  const variances = stdevs.map(Number).filter(Number.isFinite).map((sd) => sd * sd);
  const total = variances.reduce((sum, value) => sum + value, 0);
  if (variances.length < PCA_DIMS_MIN || total <= 0) return null;
  const percent = variances.map((value) => (value / total) * 100);
  let cumulative = 0;
  let byCumulative = percent.length;
  for (let index = 0; index < percent.length; index += 1) {
    cumulative += percent[index];
    if (cumulative > 90 && percent[index] < 5) { byCumulative = index + 1; break; }
  }
  let byDrop = 0;
  for (let index = 0; index < percent.length - 1; index += 1) {
    if (percent[index] - percent[index + 1] > 0.1) byDrop = index + 2;
  }
  const suggestion = byDrop > 0 ? Math.min(byCumulative, byDrop) : byCumulative;
  return clamp(suggestion, variances.length);
}

export function validPcaDims(value) {
  const number = Number(value);
  return value !== '' && value !== null && Number.isInteger(number)
    && number >= PCA_DIMS_MIN && number <= PCA_DIMS_MAX ? number : null;
}

// The components a later step uses: its own override, else the PCA choice,
// else the step's long-standing default.
export function effectivePcaDims({ override, pcaDims, fallback }) {
  return validPcaDims(override) ?? validPcaDims(pcaDims) ?? fallback;
}
