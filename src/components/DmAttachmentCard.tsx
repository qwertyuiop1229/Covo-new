import { Download, Eye, FileText, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { DmAttachment } from '../crypto/dmAttachment';
import { AttachmentUnavailable } from '../services/dmAttachmentClient';
import { attachmentPreviewType, readAttachmentText, type AttachmentPreview } from '../utils/attachmentPreview';
import { type AttachmentPreviewCache } from '../hooks/useAttachmentPreviewCache';
import { AttachmentZoomImage, closePhotoViewer, dismissPhotoBackdrop } from './AttachmentZoomImage';

async function thumbnailFor(source: Blob) {
  if (source.size <= 256 * 1024 || (source.size<=2*1024*1024 && /gif|png|webp/.test(source.type)) || !globalThis.createImageBitmap) return source;
  try {
    const image = await createImageBitmap(source);
    try {
      const scale = Math.min(1, 768 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      const small = await new Promise<Blob|null>(resolve => canvas.toBlob(resolve, 'image/webp', .82));
      return small && small.size < source.size ? small : source;
    } finally { image.close(); }
  } catch { return source; }
}

function saveFile(bytes: ArrayBuffer, name: string) {
  const address = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(address), 1000);
}

function AttachmentPreviewContent({ bytes, format, name, onImageError }: {
  bytes: ArrayBuffer;
  format: AttachmentPreview;
  name: string;
  onImageError(): void;
}) {
  const [source, setSource] = useState('');
  const [unplayable, setUnplayable] = useState(false);
  const mime = format.kind === 'text' ? undefined : format.mime;
  useLayoutEffect(() => {
    if (!mime) return;
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, mime]);

  if (format.kind === 'text') {
    try {
      const { text, partial } = readAttachmentText(bytes);
      return <div className="overflow-y-auto p-4">
        <pre className="whitespace-pre-wrap break-all font-mono text-sm">{text}</pre>
        {partial && <p className="mt-3 text-xs text-[var(--dc-text-muted)]">先頭128 KiBを表示中</p>}
      </div>;
    } catch { return <p className="p-5 text-sm">この文字コードはプレビューできません。保存して開いてください。</p>; }
  }
  if (unplayable) return <p role="status" className="p-5 text-sm">このブラウザーでは表示・再生できません。保存して開いてください。</p>;
  if (!source) return null;
  if (format.kind === 'image') return <AttachmentZoomImage source={source} name={name} onError={onImageError} />;
  if (format.kind === 'video') return <video src={source} controls playsInline preload="metadata" aria-label={name} className="mx-auto block max-h-[65dvh] w-full" onError={() => setUnplayable(true)} />;
  return <div className="w-full p-4 sm:p-8"><audio src={source} controls preload="metadata" aria-label={name} className="mx-auto block w-full max-w-xl" onError={() => setUnplayable(true)} /></div>;
}

const expiredMessage = '保存期間の3日を過ぎたため、この添付は取得できません。';

export function DmAttachmentCard({ attachment, download, cache }: {
  attachment: DmAttachment;
  download: (attachment: DmAttachment, signal: AbortSignal) => Promise<ArrayBuffer>;
  cache?: AttachmentPreviewCache;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<ArrayBuffer | null>(null);
  const [thumbnail, setThumbnail] = useState<Blob>();
  const [thumbnailUrl, setThumbnailUrl] = useState('');
  const [imageReady, setImageReady] = useState(false);
  const [expired, setExpired] = useState(false);
  const [visiblePass, retryVisible] = useState(0);
  const tile = useRef<HTMLButtonElement>(null);
  const intersecting = useRef(false);
  const suspended = useRef(false);
  const hasThumbnail = useRef(false);
  hasThumbnail.current = Boolean(thumbnail);
  const format = attachmentPreviewType(attachment.name);
  const inline = Boolean(cache && format?.kind === 'image');
  useLayoutEffect(() => {
    const clear = () => {
      flight.current?.abort();
      flight.current = null;
      hasThumbnail.current = false;
      setPreview(null); setThumbnail(undefined); setImageReady(false); setBusy(false);
    };
    const hide = () => { suspended.current = true; clear(); };
    const show = () => {
      if (!suspended.current || document.hidden) return;
      suspended.current = false;
      retryVisible(pass => pass + 1);
    };
    const visibility = () => { if (document.hidden) hide(); else show(); };
    const reconnect = () => {
      if (!document.hidden && !suspended.current && !hasThumbnail.current && !flight.current) retryVisible(pass => pass + 1);
    };
    clear();
    suspended.current = document.hidden;
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    window.addEventListener('online', reconnect);
    return () => {
      flight.current?.abort(); flight.current = null;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      window.removeEventListener('online', reconnect);
    };
  }, [cache]);
  useEffect(() => {
    if (!attachment.expiresAt || (!preview && !thumbnail)) return;
    const expire = () => {
      flight.current?.abort();
      flight.current = null;
      setExpired(true); setPreview(null); setThumbnail(undefined); setImageReady(false); setBusy(false);
    };
    const timer = setTimeout(expire, Math.max(0, attachment.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [attachment.expiresAt, preview, thumbnail]);
  useLayoutEffect(() => {
    setThumbnailUrl('');
    setImageReady(false);
    if (!thumbnail) return;
    const url = URL.createObjectURL(thumbnail);
    setThumbnailUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [thumbnail]);
  useEffect(() => {
    const panel = dialog.current;
    if (preview && panel && !panel.open) panel.showModal();
  }, [preview]);

  async function retrieve(action: 'preview' | 'save' | 'inline' | 'warm') {
    if (flight.current || suspended.current || document.hidden) return;
    if (attachment.expiresAt && Date.now() >= attachment.expiresAt) {
      setExpired(true);
      if (action !== 'inline' && action!=='warm') setError(expiredMessage);
      return;
    }
    let cached = cache?.get(attachment);
    const controller = new AbortController();
    flight.current = controller;
    if(action!=='warm'){setBusy(true);setError('');}
    let finishAutomatic: (() => void) | undefined;
    try {
      if ((action === 'inline'||action==='warm') && !cached) {
        finishAutomatic = await cache?.startAutomatic(attachment.bytes, controller.signal);
        if (!finishAutomatic || controller.signal.aborted || document.hidden || suspended.current || (action!=='warm' && !intersecting.current)) return;
      }
      cached ??= cache?.get(attachment);
      const data = cached ?? await download(attachment, controller.signal);
      if (controller.signal.aborted || document.hidden || suspended.current) return;
      if (attachment.expiresAt && Date.now() >= attachment.expiresAt) {
        setExpired(true);
        if (action !== 'inline') setError(expiredMessage);
        return;
      }
      if(action==='warm' && !intersecting.current){
        if(!cached)cache?.warm(attachment,data);
        return;
      }
      if (!cached) cache?.put(attachment, data);
      if (intersecting.current && inline && format?.kind === 'image' && !thumbnail) {
        const small = await thumbnailFor(new Blob([data], { type: format.mime }));
        if (controller.signal.aborted || document.hidden || suspended.current) return;
        if (attachment.expiresAt && Date.now()>=attachment.expiresAt) {setExpired(true);return;}
        if(intersecting.current)setThumbnail(small);
      }
      if (action === 'preview') setPreview(data);
      if (action === 'save') saveFile(data, attachment.name);
    } catch (reason) {
      if (controller.signal.aborted || (action==='warm'&&!intersecting.current)) return;
      setError(reason instanceof AttachmentUnavailable && reason.status === 404
        ? (attachment.expiresAt && Date.now() >= attachment.expiresAt ? expiredMessage
          : '添付を取得できません。保存期間は送信から3日です。送信直後の場合は、少し待ってから再試行してください。')
        : '添付を開けませんでした。接続と利用中の端末を確認してください。');
    } finally {
      finishAutomatic?.();
      if (flight.current === controller) flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function imageUnavailable() {
    cache?.evict(attachment);
    hasThumbnail.current = false;
    setThumbnail(undefined);
    setImageReady(false);
    setError('画像を開けませんでした。');
  }

  const retrieveCurrent = useRef(retrieve);
  retrieveCurrent.current = retrieve;

  useEffect(() => {
    const element = tile.current;
    if (!inline || !element || expired || typeof IntersectionObserver === 'undefined') return;
    const warm=(event:Event)=>{
      if(intersecting.current||flight.current||hasThumbnail.current||!cache?.canWarm(attachment))return;
      (event as CustomEvent).detail.work=retrieveCurrent.current('warm');
    };
    element.addEventListener('covo-warm',warm);
    let release:number|undefined;
    let attempted = false;
    const observer = new IntersectionObserver(([entry]) => {
      intersecting.current = entry?.isIntersecting ?? false;
      window.clearTimeout(release);
      if (!intersecting.current) {
        attempted = false;
        release=window.setTimeout(()=>{
          if(!intersecting.current){setThumbnail(undefined);setImageReady(false);}
        },600);
      }
      if (!intersecting.current || document.hidden || suspended.current || attempted || hasThumbnail.current || flight.current || !navigator.onLine) return;
      attempted = true;
      void retrieveCurrent.current('inline');
    }, { threshold: 0.25 });
    observer.observe(element);
    return () => {observer.disconnect();window.clearTimeout(release);element.removeEventListener("covo-warm",warm);};
  }, [inline, expired, cache, visiblePass]);

  return (
    <div className="my-1 max-w-sm rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-2">
      {inline && !expired && <button ref={tile} type="button" className="covo-inline-image" data-ready={imageReady || undefined}
        data-warm-bytes={attachment.bytes<=2*1024*1024?attachment.bytes:undefined}
        aria-label={attachment.name + ' をプレビュー'} aria-busy={busy} disabled={busy || !imageReady} onClick={() => void retrieve('preview')}>
        <span className="covo-inline-image-placeholder" aria-hidden="true" />
        {thumbnailUrl && <img src={thumbnailUrl} alt="" draggable={false} onLoad={() => setImageReady(true)}
          onError={imageUnavailable} />}
      </button>}
      <div className="flex min-w-0 items-center gap-2">
        <FileText size={20} className="shrink-0 text-[var(--dc-text-muted)]" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium" title={attachment.name}>{attachment.name}</span>
          <span className="text-xs text-[var(--dc-text-muted)]">{busy ? '取得・復号中…' : Math.max(1, Math.ceil(attachment.bytes / 1024)) + ' KiB'}</span>
        </span>
        {format && (!inline || expired) && <button type="button" className="covo-icon shrink-0" onClick={() => void retrieve('preview')} disabled={busy}
          aria-label={attachment.name + ' をプレビュー'} title="プレビュー"><Eye size={18} /></button>}
        <button type="button" className="covo-icon shrink-0" onClick={() => void retrieve('save')} disabled={busy}
          aria-label={attachment.name + ' を保存'} title="保存"><Download size={18} /></button>
      </div>
      {error && <p role="alert" className="mt-1 text-xs">{error}{format?.kind === 'image' && !expired &&
        <button type="button" className="ml-2 underline" disabled={busy} onClick={() => void retrieve('preview')}>再試行</button>}</p>}
      {preview && format && (
        <dialog ref={dialog} aria-labelledby={title} onClose={() => setPreview(null)}
          onCancel={event => { if (format.kind === 'image') { event.preventDefault(); closePhotoViewer(event.currentTarget); } }}
          onClick={format.kind === 'image' ? dismissPhotoBackdrop : event => {
            if (event.target === event.currentTarget) event.currentTarget.close();
          }}
          className={format.kind === 'image' ? 'covo-attachment-preview covo-photo-viewer' :
            'covo-attachment-preview animate-dc-pop m-auto w-[min(60rem,calc(100%_-_1.5rem))] max-h-[88dvh] overflow-y-auto rounded-2xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] text-[var(--dc-text-primary)] shadow-2xl'}>
          <header className={format.kind === 'image' ? 'covo-photo-viewer-header' :
            'sticky top-0 z-10 flex items-center gap-2 border-b border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] px-3 py-2 sm:px-4'}>
            <h2 id={title} className="min-w-0 flex-1 truncate text-sm font-semibold">{attachment.name}</h2>
            <button type="button" className="covo-icon" aria-label="表示中のファイルを保存" onClick={() => saveFile(preview, attachment.name)}><Download size={17} /></button>
            <button type="button" autoFocus className="covo-icon" aria-label="プレビューを閉じる"
              onClick={() => format.kind === 'image' ? closePhotoViewer(dialog.current) : dialog.current?.close()}><X size={19} /></button>
          </header>
          <AttachmentPreviewContent bytes={preview} format={format} name={attachment.name} onImageError={() => {
            imageUnavailable();
            setPreview(null);
          }} />
        </dialog>
      )}
    </div>
  );
}
