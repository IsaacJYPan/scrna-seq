import React, { useState } from 'react';

const WIDTH = 2100; // Seven inches at 300 layout units per inch.
const MAX_BYTES = 16 * 1024 * 1024;

async function originalPng(file) {
  if (!file || file.size > MAX_BYTES) throw new Error();
  const header = new DataView(await file.slice(0, 24).arrayBuffer());
  const width = header.getUint32(16), height = header.getUint32(20);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(12) !== 0x49484452 || !width || !height ||
      Math.max(width, height) > 8192 || width * height > 24000000) throw new Error();
  const src = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file.slice(0, file.size, 'image/png'));
  });
  const image = new Image();
  image.src = src;
  await image.decode();
  return { src, width, height };
}

function placement(image, columns) {
  const width = WIDTH / columns - 48;
  const height = width * 0.75;
  const scale = Math.min(width / image.width, height / image.height);
  return { width, height, ppi: Math.floor(300 / scale) };
}

function saveSheet(images, columns, title, labels) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const { width, height } = placement(images[0], columns);
  const row = height + 84;
  const offset = title ? 86 : 0;
  const total = offset + Math.ceil(images.length / columns) * row;
  svg.setAttribute('width', '7in');
  svg.setAttribute('height', total / 300 + 'in');
  svg.setAttribute('viewBox', '0 0 ' + WIDTH + ' ' + total);
  const add = (tag, attrs) => {
    const el = document.createElementNS(svg.namespaceURI, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    svg.appendChild(el);
    return el;
  };
  const text = (x, y, label, size, available) => {
    const style = { x, y, 'font-family': 'sans-serif', 'font-size': size, 'font-weight': 'bold' };
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = 'bold ' + size + 'px sans-serif';
    if (measure.measureText(label).width > available) {
      style.textLength = available;
      style.lengthAdjust = 'spacingAndGlyphs';
    }
    add('text', style).textContent = label;
  };
  if (title) text(24, 60, title, 48, WIDTH - 48);
  images.forEach((image, i) => {
    const x = (i % columns) * WIDTH / columns + 24;
    const y = offset + Math.floor(i / columns) * row;
    text(x, y + 44, labels[i], 34, width);
    add('image', { x, y: y + 60, width, height, href: image.src, preserveAspectRatio: 'xMidYMid meet' });
  });
  const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'figure-panels.svg';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export default function PrintPanels({ figures, columns, title, names }) {
  const [files, setFiles] = useState({});
  const labels = figures.map((f, i) => String.fromCharCode(65 + i) + (names ? '  ' + f.title : ''));
  const images = figures.map(f => files[f.id]?.image);
  async function choose(id, file) {
    const pending = { file };
    setFiles(current => ({ ...current, [id]: pending }));
    let result;
    try { result = { image: await originalPng(file) }; }
    catch { result = { failed: true }; }
    setFiles(current => current[id] === pending ? { ...current, [id]: result } : current);
  }
  return <div className="space-y-3">
    <p>Choose the original PNG for each panel. Files stay in this browser. The 7-inch SVG embeds the full PNGs with editable labels.</p>
    {figures.map((figure, i) => <div key={figure.id} className="flex gap-3 items-center">
      {images[i] && <img className="w-20 h-20 object-contain bg-white" src={images[i].src} alt={'Panel ' + labels[i]} />}
      <div className="min-w-0">
        <label className="block break-words">{labels[i]}
          <input className="block max-w-full" type="file" accept="image/png"
            onChange={event => choose(figure.id, event.target.files[0])} />
        </label>
        {files[figure.id]?.failed && <p role="alert">Use a PNG up to 16 MiB, 24 megapixels and 8192 pixels per side.</p>}
        {images[i] && <p>{placement(images[i], columns).ppi} ppi at print size</p>}
      </div>
    </div>)}
    <button type="button" className="btn btn-primary" disabled={!images.every(Boolean)}
      onClick={() => saveSheet(images, columns, title, labels)}>Download print SVG</button>
  </div>;
}
