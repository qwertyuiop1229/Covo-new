import { useEffect, useRef, useState } from 'react';
import { Camera, Minus, Plus } from 'lucide-react';

export function AvatarEditor({ value, change }: { value?: string; change: (url: string) => void }) {
  const [photo, setPhoto] = useState<HTMLImageElement>();
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const request = useRef(0);
  function move(x: number, y: number, zoom: number) {
    if (!photo) return;
    zoom = Math.min(4, Math.max(1, zoom));
    const scale = 320 * zoom / Math.min(photo.width, photo.height);
    const clamp = (v: number, edge: number) => Math.sign(v) * Math.min(Math.abs(v), Math.max(0, (edge * scale - 320) / 2));
    setView({ x: clamp(x, photo.width), y: clamp(y, photo.height), zoom });
  }
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !photo) return;
    const scale = 320 * view.zoom / Math.min(photo.width, photo.height);
    context.fillStyle = '#24354b';
    context.fillRect(0, 0, 320, 320);
    context.drawImage(photo, 160 + view.x - photo.width * scale / 2, 160 + view.y - photo.height * scale / 2,
      photo.width * scale, photo.height * scale);
  }, [photo, view]);
  useEffect(() => {
    if (photo) canvas.current?.parentElement?.scrollIntoView({ block: 'center' });
  }, [photo]);
  async function select(source: File) {
    const revision = ++request.current;
    setPhoto(undefined);
    setError('');
    if (source.size > 25 * 1024 * 1024 || source.type.includes('svg')) return setError('25 MiB以内の写真を選択してください。');
    const url = URL.createObjectURL(source);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (revision !== request.current) return;
      const still = document.createElement('canvas');
      const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
      still.width = Math.max(1, Math.round(image.width * scale));
      still.height = Math.max(1, Math.round(image.height * scale));
      still.getContext('2d')!.drawImage(image, 0, 0, still.width, still.height);
      const frame = new Image();
      frame.src = still.toDataURL();
      await frame.decode();
      if (revision === request.current) { setView({ x: 0, y: 0, zoom: 1 }); setPhoto(frame); }
    } catch { if (revision === request.current) setError('画像を開けませんでした。別の写真を選択してください。'); }
    finally { URL.revokeObjectURL(url); }
  }
  function apply() {
    const output = document.createElement('canvas');
    for (const size of [144, 112, 88, 64]) {
      output.width = output.height = size;
      const ctx = output.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas.current!, 0, 0, size, size);
      for (const quality of [.86, .7, .52]) {
        let url = output.toDataURL('image/webp', quality);
        if (!url.startsWith('data:image/webp')) url = output.toDataURL('image/jpeg', quality);
        if (url.length <= 8192) { change(url); setPhoto(undefined); return; }
      }
    }
    setError('画像を縮小できませんでした。');
  }
  return <section className="avatar-editor">
    <input hidden type="file" accept="image/*" ref={file} onChange={e => {
      const image = e.target.files?.[0]; e.target.value = ''; if (image) void select(image);
    }} />
    <div className="flex items-center gap-3 flex-wrap">
      <button className="covo-primary inline-flex items-center gap-2" type="button" onClick={() => file.current?.click()}><Camera size={17}/>画像を選択</button>
      {value && <button type="button" onClick={() => { request.current++; change(''); setPhoto(undefined); }}>画像を削除</button>}
    </div>
    {photo && <div className="crop-panel">
      <strong>画像の位置を調整</strong>
      <canvas width={320} height={320} ref={canvas} aria-label="ドラッグして位置を調整"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }} onLostPointerCapture={() => { drag.current = null; }}
        onPointerMove={e => {
          const last = drag.current;
          if (last?.id !== e.pointerId) return;
          const unit = 320 / e.currentTarget.getBoundingClientRect().width;
          move(view.x + (e.clientX - last.x) * unit, view.y + (e.clientY - last.y) * unit, view.zoom);
          last.x = e.clientX; last.y = e.clientY;
        }}/>
      <div className="flex gap-3 items-center"><Minus size={16}/><input type="range" aria-label="画像の拡大率" min="1" max="4" step=".01"
        value={view.zoom} onChange={e => move(view.x, view.y, Number(e.target.value))}/><Plus size={18}/></div>
      <div className="flex gap-4"><button type="button" onClick={() => setPhoto(undefined)}>キャンセル</button>
        <button type="button" className="covo-primary" onClick={apply}>適用</button></div>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
