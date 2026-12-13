import PrintPanels from './PrintPanels';
import React, { useRef, useState } from 'react';

export default function PanelSheet({ figures }) {
  const dialog = useRef(null);
  const [columns, setColumns] = useState(2);
  const [title, setTitle] = useState('');
  const [names, setNames] = useState(true);
  const [failed, setFailed] = useState(false);
  const [print, setPrint] = useState(false);
  const unavailable = figures.length > 8 || figures.some(f => !f);
  const previews = figures.every(f => /^data:image\/png;base64,/i.test(f?.thumbnailB64));
  const download = async () => {
    setFailed(false);
    try {
      const images = await Promise.all(figures.map(async figure => {
        const image = new Image();
        image.src = figure.thumbnailB64;
        await image.decode();
        return image;
      }));
      if (!dialog.current?.open) return;
      const canvas = document.createElement('canvas');
      const offset = title ? 88 : 0;
      canvas.width = columns * 880;
      canvas.height = offset + 700 * Math.ceil(images.length / columns);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#172335';
      ctx.font = 'bold 38px sans-serif';
      ctx.fillText(title, 32, 56, canvas.width - 64);
      ctx.font = 'bold 28px sans-serif';
      images.forEach((image, i) => {
        const x = (i % columns) * 880;
        const y = offset + Math.floor(i / columns) * 700;
        const scale = Math.min(832 / image.width, 608 / image.height);
        const width = scale * image.width, height = scale * image.height;
        ctx.fillText(String.fromCharCode(65 + i) + (names ? '   ' + figures[i].title : ''), x + 24, y + 44, 832);
        ctx.drawImage(image, x + (880 - width) / 2, y + 64 + (608 - height) / 2, width, height);
      });
      const link = document.createElement('a');
      link.download = 'figure-layout-preview.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
    } catch { setFailed(true); }
  };
  return <>
    <button type="button" className="btn btn-secondary text-xs" onClick={() => dialog.current.showModal()}>Arrange panels</button>
    <dialog ref={dialog} onClose={() => setPrint(false)} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dialog.current.close();
      }
    }} aria-label="Arrange panels" className="m-auto w-[min(95vw,48rem)] max-h-[90vh] overflow-auto rounded-xl bg-surface text-text p-5 backdrop:bg-black/40">
      <div className="flex justify-between items-center"><h3 className="text-base font-bold">Arrange panels</h3>
        <button type="button" className="btn btn-secondary" onClick={() => dialog.current.close()}>Close</button></div>
      {unavailable ? <p>Select two to eight available figures.</p> : <>
        <div className="flex gap-2 my-3">
          <button type="button" className="btn btn-secondary" aria-pressed={!print} onClick={() => setPrint(false)}>Gallery previews</button>
          <button type="button" className="btn btn-secondary" aria-pressed={print} onClick={() => setPrint(true)}>Print from originals</button>
        </div>
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <input className="input" aria-label="Sheet title" placeholder="Sheet title" maxLength={100} value={title} onChange={e => setTitle(e.target.value)} />
          <label>Columns <select className="input" value={columns} onChange={e => setColumns(Number(e.target.value))}>
            {[1, 2, 3].map(n => <option key={n}>{n}</option>)}</select></label>
          <label><input type="checkbox" checked={names} onChange={e => setNames(e.target.checked)} /> Gallery names</label>
          {!print && previews && <button type="button" className="btn btn-primary" onClick={download}>Download draft PNG</button>}
        </div>
        {print ? <PrintPanels figures={figures} columns={columns} title={title} names={names} />
          : !previews ? <p>Some previews are missing. Use Print from originals.</p> : <>
        {failed && <p role="alert">Could not read one of the previews.</p>}
        <div className="bg-white text-slate-900 p-3">
          {title && <h4 className="font-bold text-lg break-words">{title}</h4>}
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(' + columns + ', minmax(0,1fr))' }}>
            {figures.map((figure, i) => <div key={figure.id}><p className="truncate font-bold">{String.fromCharCode(65 + i)} {names && figure.title}</p>
              <img alt={figure.title} className="w-full aspect-[832/608] object-contain" src={figure.thumbnailB64} /></div>)}
          </div>
        </div>
        </>}
      </>}
    </dialog>
  </>;
}
