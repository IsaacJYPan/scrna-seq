// Cluster colours the way ggplot2/Seurat pick them (scales::hue_pal: hues evenly
// spaced from 15 to 375 degrees at chroma 100, luminance 65 in polar CIE-Luv), so
// every one of n clusters gets its own colour and the app matches R figures.

const WHITE = { x: 95.047, y: 100, z: 108.883 };

function luvToHex(l, u, v) {
  const y = l > 8 ? WHITE.y * ((l + 16) / 116) ** 3 : (WHITE.y * l) / 903.3;
  const den = WHITE.x + 15 * WHITE.y + 3 * WHITE.z;
  const u0 = (4 * WHITE.x) / den;
  const v0 = (9 * WHITE.y) / den;
  const up = u / (13 * l) + u0;
  const vp = v / (13 * l) + v0;
  const x = (9 * y * up) / (4 * vp);
  const z = (y * (12 - 3 * up - 20 * vp)) / (4 * vp);
  const lin = [
    3.240479 * x - 1.53715 * y - 0.498535 * z,
    -0.969256 * x + 1.875992 * y + 0.041556 * z,
    0.055648 * x - 0.204043 * y + 1.057311 * z,
  ].map((c) => c / 100);
  const gamma = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return `#${lin
    .map((c) => Math.round(Math.min(1, Math.max(0, gamma(c))) * 255).toString(16).padStart(2, '0'))
    .join('')}`;
}

export function clusterPalette(n) {
  const count = Math.max(1, Math.floor(Number(n) || 1));
  // hue_pal drops the last hue when the range spans the full circle.
  const step = 360 / count;
  return Array.from({ length: count }, (_, i) => {
    const h = ((15 + i * step) * Math.PI) / 180;
    return luvToHex(65, 100 * Math.cos(h), 100 * Math.sin(h));
  });
}
