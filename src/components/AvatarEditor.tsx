import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { avatarBannerColor } from '../utils/avatarBannerColor';
import { Camera, Minus, Plus } from 'lucide-react';

export function ProfileImageButton({ label, children, open, banner }: { label: string; children: ReactNode; open: () => void; banner?: boolean }) {
  return <button type="button" className={'covo-edit-avatar' + (banner ? ' covo-edit-banner' : '')} aria-label={label} onClick={open}>
    {children}<span className="covo-edit-avatar-camera" aria-hidden="true"><Camera size={22}/></span>
  </button>;
}

export function AvatarEditor({ value, change, avatar, kind = 'avatar', input, suggestBanner }: { value?: string; change: (url: string, bannerColor?: string) => void; suggestBanner?: boolean; avatar?: ReactNode; kind?: 'avatar' | 'banner' | 'server'; input?: RefObject<HTMLInputElement | null> }) {
  const height = kind === 'banner' ? 112 : 320;
  const label = kind === 'banner' ? '背景画像' : kind === 'server' ? 'サーバーアイコン' : 'プロフィール画像';
  const [photo, setPhoto] = useState<HTMLCanvasElement>();
  const [error, setError] = useState('');
  const ownInput = useRef<HTMLInputElement>(null);
  const file = input ?? ownInput;
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const request = useRef(0);
  function move(x: number, y: number, zoom: number) {
    if (!photo) return;
    zoom = Math.min(4, Math.max(1, zoom));
    const scale = Math.max(320 / photo.width, height / photo.height) * zoom;
    const clamp = (v: number, edge: number, frame: number) => Math.sign(v) * Math.min(Math.abs(v), Math.max(0, (edge * scale - frame) / 2));
    setView({ x: clamp(x, photo.width, 320), y: clamp(y, photo.height, height), zoom });
  }
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !photo) return;
    const scale = Math.max(320 / photo.width, height / photo.height) * view.zoom;
    context.fillStyle = '#24354b';
    context.fillRect(0, 0, 320, height);
    context.drawImage(photo, 160 + view.x - photo.width * scale / 2, height / 2 + view.y - photo.height * scale / 2,
      photo.width * scale, photo.height * scale);
  }, [photo, view, height]);
  useEffect(() => {
    if (photo) canvas.current?.parentElement?.scrollIntoView({ block: 'center' });
  }, [photo]);
  async function select(source: File) {
    const revision = ++request.current;
    setPhoto(undefined);
    setError('');
    if (source.size > 25 * 1024 * 1024 || !/^image\/(?:jpeg|png|webp|gif|avif|bmp)$/.test(source.type)) return setError('25 MiB以内の写真を選択してください。');
    const url = URL.createObjectURL(source);
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const frame = new Image();
        frame.onload = () => resolve(frame);
        frame.onerror = () => reject(Error('image load'));
        frame.src = url;
      });
      if (revision !== request.current) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      if (!width || !height || width * height > 40_000_000) throw Error('image dimensions');
      const still = document.createElement('canvas');
      const scale = Math.min(1, 2048 / Math.max(width, height));
      still.width = Math.max(1, Math.round(width * scale));
      still.height = Math.max(1, Math.round(height * scale));
      still.getContext('2d')!.drawImage(image, 0, 0, still.width, still.height);
      setView({ x: 0, y: 0, zoom: 1 });
      setPhoto(still);
    } catch { if (revision === request.current) setError('画像を開けませんでした。別の写真を選択してください。'); }
    finally { URL.revokeObjectURL(url); }
  }
  function apply() {
    const output = document.createElement('canvas');
    for (const size of kind === 'banner' ? [640, 480, 360, 256] : [144, 112, 88, 64]) {
      output.width = size;
      output.height = Math.round(size * height / 320);
      const ctx = output.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(canvas.current!, 0, 0, size, output.height);
      for (const quality of [.86, .7, .52]) {
        let url = output.toDataURL('image/webp', quality);
        if (!url.startsWith('data:image/webp')) url = output.toDataURL('image/jpeg', quality);
        if (url.length <= (kind === 'banner' ? 32_000 : 8192)) {
          let color: string | undefined;
          if (suggestBanner) {
            const sample = document.createElement('canvas');
            sample.width = sample.height = 24;
            const context = sample.getContext('2d');
            if (context) {
              context.drawImage(output, 0, 0, 24, 24);
              color = avatarBannerColor(context.getImageData(0, 0, 24, 24).data);
            }
          }
          change(url, color);
          setPhoto(undefined);
          return;
        }
      }
    }
    setError('画像を縮小できませんでした。');
  }
  return <section className="avatar-editor" data-image-kind={kind}>
    <input hidden type="file" accept="image/*" ref={file} onChange={e => {
      const image = e.target.files?.[0]; e.target.value = ''; if (image) void select(image);
    }} />
    <div className="flex items-center gap-3 flex-wrap">
      {!input && (avatar ? (
        <ProfileImageButton label={label + 'を変更'} open={() => file.current?.click()}>{avatar}</ProfileImageButton>
      ) : (
        <button className="covo-primary inline-flex items-center gap-2" type="button" onClick={() => file.current?.click()}><Camera size={17}/>{label}を選択</button>
      ))}
      {value && <button type="button" className="covo-secondary covo-reset-image" onClick={() => { request.current++; change(''); setPhoto(undefined); setError(''); }}>{input ? label + 'を初期状態に戻す' : '初期画像に戻す'}</button>}
    </div>
    {photo && <div className="crop-panel">
      <strong>{label}の位置を調整</strong>
      <canvas width={320} height={height} ref={canvas} tabIndex={0} onKeyDown={event=>{
          const offsets: Record<string, [number, number]> = {ArrowUp:[0,-4],ArrowDown:[0,4],ArrowLeft:[-4,0],ArrowRight:[4,0]};
          const delta = offsets[event.key];
          if (delta) { event.preventDefault(); move(view.x + delta[0], view.y + delta[1], view.zoom); }
        }} aria-label="ドラッグして位置を調整"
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
