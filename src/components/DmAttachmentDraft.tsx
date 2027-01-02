import { useEffect, useRef, useState } from 'react';
import { AudioLines, Check, ChevronDown, FileText, Paperclip, SlidersHorizontal, Video, X } from 'lucide-react';
import { attachmentMediaKind, compressAttachmentMedia } from '../utils/attachmentMedia';
import { CHAT_ATTACHMENT_BATCH, DM_ATTACHMENT_MAX_BYTES } from '../security/attachmentLimits';
import { attachmentPreviewType } from '../utils/attachmentPreview';
import { AttachmentZoomImage, closePhotoViewer } from './AttachmentZoomImage';
import type { useAttachmentComposer } from '../hooks/useAttachmentComposer';

type Compression =
  | { status: 'preparing' }
  | { status: 'ready'; file: File }
  | { status: 'error'; message: string };

export function AttachmentBatchPicker({ draft, disabled }: { draft: Pick<ReturnType<typeof useAttachmentComposer>, 'add' | 'files'>; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const full = draft.files.length >= CHAT_ATTACHMENT_BATCH;
  return <>
    <input ref={input} type="file" hidden multiple onChange={event => {
      if (!disabled && !full) draft.add(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
    <button type="button" className="covo-icon covo-file-picker shrink-0" aria-label="ファイルを添付"
      title={full ? '添付は5件まで' : '最大5件・1件48 MiB'} disabled={disabled || full} onClick={() => input.current?.click()}>
      <Paperclip size={18} aria-hidden="true" />
    </button>
  </>;
}

function AttachmentDraftThumbnail({ file, remove, locked }: { file: File; remove: () => void; locked: boolean }) {
  const format = attachmentPreviewType(file.name);
  const mime = format && format.kind !== 'text' ? format.mime : undefined;
  const [url, setUrl] = useState('');
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!mime) return;
    const address = URL.createObjectURL(new Blob([file], { type: mime }));
    setUrl(address);
    return () => URL.revokeObjectURL(address);
  }, [file, mime]);
  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal(); }, [open]);
  return <div className="covo-draft-attachment">
    <button type="button" className="covo-draft-attachment-open" disabled={!url} aria-label={file.name + ' を送信前にプレビュー'}
      onClick={() => setOpen(true)}>
      {format?.kind === 'image' && url && !broken ? <img src={url} alt="" onError={() => setBroken(true)} />
        : format?.kind === 'video' ? <Video size={22} /> : format?.kind === 'audio' ? <AudioLines size={22} /> : <FileText size={22} />}
      <span title={file.name}>{file.name}</span>
    </button>
    <button type="button" className="covo-icon covo-draft-attachment-remove" aria-label={file.name + ' の添付を取り消す'} disabled={locked}
      onClick={remove}><X size={14} /></button>
    {open && url && <dialog ref={dialog} aria-label={file.name} onClose={() => setOpen(false)}
      onCancel={event => { if (format?.kind === 'image') { event.preventDefault(); closePhotoViewer(event.currentTarget); } }}
      className={format?.kind === 'image' ? 'covo-attachment-preview covo-photo-viewer' :
        'covo-attachment-preview animate-dc-pop m-auto w-[min(60rem,calc(100%_-_1.5rem))] max-h-[88dvh] overflow-y-auto rounded-2xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] text-[var(--dc-text-primary)] shadow-2xl'}>
      <header className={format?.kind === 'image' ? 'covo-photo-viewer-header' : 'flex items-center gap-2 px-3 py-2'}>
        <h2 className="flex-1 truncate text-sm font-semibold">{file.name}</h2>
        <button type="button" autoFocus className="covo-icon" aria-label="プレビューを閉じる"
          onClick={() => format?.kind === 'image' ? closePhotoViewer(dialog.current) : dialog.current?.close()}><X size={18} /></button>
      </header>
      {broken ? <p role="status" className="p-4 text-sm">このブラウザーでは表示・再生できません。</p>
        : format?.kind === 'image' ? <AttachmentZoomImage source={url} name={file.name} onError={() => setBroken(true)} />
          : format?.kind === 'video' ? <video src={url} controls playsInline preload="metadata" className="max-h-[65dvh] w-full" onError={() => setBroken(true)} />
            : <audio src={url} controls preload="metadata" className="m-3 max-w-[calc(100%-1.5rem)]" onError={() => setBroken(true)} />}
    </dialog>}
  </div>;
}

export function AttachmentBatchDraft({ draft, disabled }: { draft: Pick<ReturnType<typeof useAttachmentComposer>, 'add' | 'files' | 'original' | 'setOriginal' | 'qualityLocked' | 'processing' | 'notice' | 'remove'>; disabled: boolean }) {
  const [qualityOpen,setQualityOpen]=useState(false);
  const quality=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!qualityOpen)return;
    const close=(event:PointerEvent)=>{if(!event.composedPath().includes(quality.current!))setQualityOpen(false)};
    window.addEventListener('pointerdown',close,true);
    return ()=>window.removeEventListener('pointerdown',close,true);
  },[qualityOpen]);
  useEffect(()=>{if(disabled||draft.qualityLocked||!draft.files.length)setQualityOpen(false)},[disabled,draft.qualityLocked,draft.files.length]);
  if (!draft.files.length) return draft.notice
    ? <p role="status" className="w-full px-1 text-xs text-[var(--dc-text-secondary)]">{draft.notice}</p> : null;
  return <section aria-label="送信する添付ファイル" className="covo-draft-attachments w-full min-w-0">
    {!draft.processing&&<div className="covo-draft-attachment-strip">
      {draft.files.map(entry => <AttachmentDraftThumbnail key={entry.id} file={entry.file} locked={disabled}
        remove={() => draft.remove(entry.id)} />)}
    </div>}
    <div className="flex min-h-8 items-center justify-between gap-2">
      <span role="status" className="text-xs text-[var(--dc-text-secondary)]">{draft.processing || `${draft.files.length}/${CHAT_ATTACHMENT_BATCH} 件`}</span>
      {draft.files.some(({ file }) => attachmentMediaKind(file)) &&
        <div ref={quality} className="covo-draft-quality-menu" onKeyDown={event=>{
          if(event.key==='Escape'&&qualityOpen){event.stopPropagation();setQualityOpen(false);quality.current?.querySelector('button')?.focus()}
        }}>
          <button type="button" className="covo-secondary covo-draft-quality" aria-label="添付の画質" aria-expanded={qualityOpen}
            disabled={disabled||draft.qualityLocked} onClick={()=>setQualityOpen(open=>!open)}>
            <SlidersHorizontal size={13} aria-hidden="true" />
            {draft.original?'オリジナル':'容量を抑える'}
            <ChevronDown size={12} aria-hidden="true" />
          </button>
          {qualityOpen&&<div className="covo-draft-quality-options" role="group" aria-label="添付の画質を選択">
            {[false,true].map(original=><button type="button" key={String(original)} aria-pressed={draft.original===original}
              onClick={()=>{draft.setOriginal(original);setQualityOpen(false);quality.current?.querySelector('button')?.focus()}}>
              {original?'オリジナル':'容量を抑える'}{draft.original===original&&<Check size={13} aria-hidden="true"/>}
            </button>)}
          </div>}
        </div>}
    </div>
  </section>;
}

function fileSize(bytes: number) {
  return bytes >= 1024 * 1024
    ? (bytes / (1024 * 1024)).toFixed(2) + ' MiB'
    : Math.max(1, Math.ceil(bytes / 1024)) + ' KiB';
}

export function DmAttachmentDraft({ file, busy, locked, sendDisabled = false, cancelLocked = true, onSend, onRemove }: {
  file: File;
  busy: boolean;
  locked: boolean;
  sendDisabled?: boolean;
  cancelLocked?: boolean;
  onSend: (file: File) => void;
  onRemove: () => void;
}) {
  const media = attachmentMediaKind(file);
  const [original, setOriginal] = useState(false);
  const [compression, setCompression] = useState<Compression>({ status: 'preparing' });
  const option = original || !media;
  useEffect(() => {
    if (option || compression.status !== 'preparing') return;
    const controller = new AbortController();
    void compressAttachmentMedia(file, controller.signal).then((result) => {
      if (!controller.signal.aborted) setCompression({ status: 'ready', file: result });
    }, (error) => {
      if (!controller.signal.aborted) setCompression({ status: 'error', message: error instanceof Error ? error.message : '圧縮できませんでした。' });
    });
    return () => controller.abort();
  }, [file, option, compression.status]);

  const selected = option ? file : compression.status === 'ready' ? compression.file : undefined;
  const tooLarge = option && file.size > DM_ATTACHMENT_MAX_BYTES;
  const preparing = !option && compression.status === 'preparing';
  const canSend = Boolean(selected) && !tooLarge && !busy && !sendDisabled;
  const info = tooLarge ? 'オリジナルは25 MiBの上限を超えています。'
    : preparing ? '端末内で圧縮中…'
    : !option && compression.status === 'error' ? compression.message
    : selected && selected !== file ? fileSize(file.size) + ' → ' + fileSize(selected.size) : fileSize(file.size);

  return (
    <section aria-label="送信する添付ファイル"
      className="animate-dc-pop mb-1 w-full min-w-0 rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-2 sm:p-3">
      <div className="flex min-w-0 items-center gap-2">
        <FileText size={18} className="shrink-0 text-[var(--dc-text-muted)]" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={file.name}>{file.name}</span>
        <button type="button" className="covo-icon shrink-0" aria-label="添付を取り消す" disabled={busy || (locked && cancelLocked)} onClick={onRemove}><X size={16} /></button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {media && <div role="group" aria-label="送信する画質" className="covo-attachment-quality flex shrink-0 gap-1 rounded-lg bg-[var(--dc-bg-input)] p-1">
          <button type="button" className="rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors"
            aria-pressed={!original} disabled={busy || locked} onClick={() => setOriginal(false)}>圧縮</button>
          <button type="button" className="rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors"
            aria-pressed={original} disabled={busy || locked} onClick={() => setOriginal(true)}>オリジナル</button>
        </div>}
        <button type="button" className="covo-secondary ml-auto shrink-0" disabled={!canSend}
          onClick={() => { if (selected) onSend(selected); }}>{busy ? '処理中…' : '暗号化して添付を送信'}</button>
      </div>
      <p role="status" className="mt-2 text-xs text-[var(--dc-text-secondary)]">{info}</p>
      <p className="mt-1 text-xs text-[var(--dc-text-muted)]">最大25 MiB・保存3日</p>
    </section>
  );
}
