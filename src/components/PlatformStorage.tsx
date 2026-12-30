import { HardDrive,Image as ImageIcon,Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { PlatformControlError, requestPlatformWithTimeout as requestPlatform } from '../services/platformControlClient';
import type { StorageEntry, StorageKind, StoragePage } from '../types/platformStorage';

const date = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'medium' });
const number = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 });

function size(bytes: number) {
  if (bytes < 1024) return number.format(bytes) + ' B';
  if (bytes < 1024 * 1024) return number.format(bytes / 1024) + ' KiB';
  return number.format(bytes / (1024 * 1024)) + ' MiB';
}

const categories: Record<StorageKind, string> = {
  avatar: 'プロフィール画像',
  banner: 'プロフィール背景画像',
  serverIcon: 'サーバーアイコン',
  emoji: 'サーバー絵文字',
  sticker: 'サーバースタンプ',
  attachment: 'チャット添付',
};
type Filter = StorageKind | 'all';
type SelectedFile = { preview?:{url:string;extension:string}; entry: StorageEntry; mode: 'open' | 'delete' };

function ImageTile({entry,user,show}:{entry:StorageEntry;user:User;show:(file:SelectedFile)=>void}){
 const [image,save]=useState<SelectedFile['preview']>();
 const [failed,fail]=useState(false);
 const ref=useRef<HTMLButtonElement>(null);
 const reference=entry.actions!.reference;
 useEffect(()=>{
  const controller=new AbortController();
  let url:string|undefined;
  const observer=new IntersectionObserver(([item])=>{
   if(!item.isIntersecting||controller.signal.aborted)return;
   observer.disconnect();
   void requestPlatform<{mime:string;base64:string}>(user,'storage',controller.signal,{op:'open',reference}).then(({mime,base64})=>{
    if(controller.signal.aborted)return;
    if(!['image/webp','image/png','image/jpeg'].includes(mime))throw Error('format');
    url=URL.createObjectURL(new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:mime}));
    save({url,extension:mime.split('/')[1]});
   }).catch(()=>{if(!controller.signal.aborted)fail(true)});
  });
  observer.observe(ref.current!);
  return ()=>{observer.disconnect();controller.abort();if(url)URL.revokeObjectURL(url)};
 },[reference,user]);
 return <button ref={ref} className="ops-thumb" aria-label="画像を拡大" disabled={!image&&!failed}
  onClick={()=>show({entry,mode:'open',preview:image})}>{image?<img alt="" src={image.url}/>:failed?'再試行':<ImageIcon size={18}/>}</button>;
}

export function PlatformStorage({ user, categorized = false }: { user: User; categorized?: boolean }) {
  const [preview,showPreview]=useState(false);
  const [previous,track]=useState<(string|undefined)[]>([]);
  const [query, setQuery] = useState<{ kind: Filter; cursor?: string }>({ kind: 'all' });
  const [page, setPage] = useState<StoragePage>();
  const [seen, setSeen] = useState<Map<string, StorageEntry>>(new Map());
  const [retryPage, setRetryPage] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<SelectedFile>();
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void requestPlatform<StoragePage>(user, 'storage', controller.signal, { op: 'list', cursor: query.cursor, ...(query.kind === 'all' ? {} : { kind: query.kind }) }).then((result) => {
      if (controller.signal.aborted) return;
      setPage(result);
      setSeen((existing) => {
        const next = new Map(existing);
        for (const entry of result.entries) next.set(entry.id, entry);
        return next;
      });
    }).catch((failure) => {
      if (controller.signal.aborted) return;
      if (failure instanceof PlatformControlError && (failure.status === 401 || failure.status === 403)) {
        setSeen(new Map());
        setPage(undefined);
        setRetryPage(false);
        setError('ストレージの閲覧権限がありません。');
      } else if (failure instanceof PlatformControlError && failure.status === 400 && query.cursor) {
        setError('一覧の続きが取得できませんでした。最初のページから確認してください。');
      } else {
        setRetryPage(!!query.cursor);
        setError('一覧を読み込めませんでした。接続とストレージの稼働状況を確認してください。');
      }
    });
    return () => controller.abort();
  }, [user, query]);

  function load(cursor?: string, kind = query.kind) {
    setRetryPage(false);
    if (!cursor){setSeen(new Map());track([])}
    setError('');
    setPage(undefined);
    setQuery({ kind, cursor });
  }

  let knownBytes = 0;
  let unknownCount = 0;
  for (const entry of seen.values()) {
    if (entry.bytes === null) unknownCount++;
    else knownBytes += entry.bytes;
  }

  const groups = new Map<StorageKind, StorageEntry[]>();
  for (const entry of page?.entries ?? []) {
    const kind = entry.kind ?? 'attachment';
    const list = groups.get(kind) ?? [];
    list.push(entry);
    groups.set(kind, list);
  }

  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-storage">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="platform-storage" className="flex items-center gap-2 font-bold"><HardDrive size={19} aria-hidden="true" />ストレージ</h2>
      <button type="button" className="covo-secondary min-h-11" disabled={!page && !error} onClick={() => load()}>
        {query.cursor ? '最初から確認' : '更新'}
      </button>
    </div>
    <p className="text-sm text-[var(--dc-text-secondary)]">
      {categorized ? '画像とチャット添付の保存状況を用途で絞り込めます。暗号化された添付は会話内で開けます。' : '暗号化された添付の容量と保存期限を確認できます。'}
    </p>
    {categorized && <label className="grid max-w-xs gap-1 text-sm">ファイルの用途
      <select className="covo-field min-h-11" value={query.kind} onChange={event => load(undefined, event.target.value as Filter)}>
        <option value="all">すべての用途</option>
        {Object.entries(categories).map(([kind, title]) => <option key={kind} value={kind}>{title}</option>)}
      </select>
    </label>}
    {feedback && <p role="status" className="text-sm">{feedback}</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {retryPage && <button type="button" className="covo-secondary min-h-11" onClick={() => load(query.cursor)}>このページを再試行</button>}
    {!page && !error && <p role="status" className="text-sm">保存状況を取得しています…</p>}
    {page && <>
      <dl className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--dc-border-subtle)] p-3 sm:grid-cols-3">
        <div><dt className="text-xs text-[var(--dc-text-secondary)]">確認したファイル</dt><dd className="font-semibold">{number.format(seen.size)} 件</dd></div>
        <div><dt className="text-xs text-[var(--dc-text-secondary)]">計測できた容量</dt><dd className="font-semibold">{size(knownBytes)}</dd></div>
        <div><dt className="text-xs text-[var(--dc-text-secondary)]">容量未記録</dt><dd className="font-semibold">{number.format(unknownCount)} 件</dd></div>
      </dl>
      <p className="text-xs text-[var(--dc-text-secondary)]">読み込み済みページの集計 · 取得時刻 {date.format(page.observedAt)}</p>
      {categorized&&page.entries.some(e=>e.actions?.open)&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={preview} onChange={e=>showPreview(e.target.checked)}/>表示中の画像をプレビュー</label>}
      {groups.size ? Array.from(groups, ([kind, entries]) => <section key={kind} className="rounded-xl border border-[var(--dc-border-subtle)] px-3 py-2">
        <h3 className="font-semibold">{categories[kind]} <span className="ml-1 text-xs text-[var(--dc-text-secondary)]">{entries.length} 件</span></h3>
        <ul className="divide-y divide-[var(--dc-border-subtle)]">{entries.map((entry) => <li key={entry.id} className="ops-file">
          {preview&&entry.actions?.open?<ImageTile user={user} entry={entry} key={entry.actions.reference} show={setSelected}/>:<span className="ops-thumb">{entry.format==='image'?<ImageIcon size={18}/>:<Lock size={16}/>}</span>}
          <div className="min-w-0">
            <p className="break-all text-sm font-medium">{categories[kind]} · {entry.id.slice(0,8)}</p>
            <p className="text-xs text-[var(--dc-text-secondary)]">{entry.format==='image'?entry.id:'暗号化済み · 会話内で表示'}</p>
          </div>
          <div className="text-xs text-[var(--dc-text-secondary)] sm:text-right">
            <p>{entry.bytes === null ? '容量未記録' : size(entry.bytes)}{entry.storedAt !== null && ' · 保存 ' + date.format(entry.storedAt)}</p>
            {entry.expiresAt !== null && <p>期限 {date.format(entry.expiresAt)}</p>}
            {categorized && entry.actions && <div className="mt-2 flex flex-wrap justify-end gap-2">
              {entry.actions.open && !preview && <button type="button" className="covo-secondary min-h-11" onClick={() => setSelected({ entry, mode: 'open' })}>プレビュー・保存</button>}
              {entry.actions.remove && <button type="button" className="covo-secondary min-h-11 text-[var(--dc-red)]" onClick={() => setSelected({ entry, mode: 'delete' })}>削除</button>}
            </div>}
          </div>
        </li>)}
      </ul></section>) : <p role="status" className="next-control-empty text-sm">{page.next ? 'このページに表示できるファイルはありません。' : '表示できるファイルはありません。'}</p>}
      <div className="flex gap-2 items-center text-sm">
      {!!previous.length&&<button className="covo-secondary" onClick={()=>{load(previous.at(-1));track(previous.slice(0,-1))}}>前のページ</button>}
      {previous.length+1} ページ
      {page.next && <button type="button" className="covo-secondary min-h-11" onClick={() => {track([...previous,query.cursor]);load(page.next!)}}>次のページ</button>}</div>
    </>}
    {selected && <StorageFileDialog user={user} selected={selected} close={() => setSelected(undefined)} removed={() => {
      setSelected(undefined);
      setFeedback('ファイルを削除しました。');
      load();
    }} />}
  </section>;
}

function StorageFileDialog({ user, selected, close, removed }: {
  user: User; selected: SelectedFile; close: () => void; removed: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [image, setImage] = useState<SelectedFile["preview"]>(selected.preview);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<{ reason: string; id: string }>(undefined);
  const deleting = selected.mode === 'delete';
  const reference = selected.entry.actions!.reference;
  const title = deleting ? '保存先から削除しますか？' : 'ファイルのプレビュー';

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (deleting||selected.preview) return;
    const controller = new AbortController();
    let url: string | undefined;
    void requestPlatform<{ mime: string; base64: string }>(user, 'storage', controller.signal, { op: 'open', reference })
      .then(({ mime, base64 }) => {
        if (controller.signal.aborted) return;
        if (!['image/webp', 'image/png', 'image/jpeg'].includes(mime)) throw Error('format');
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setImage({ url, extension: mime.split('/')[1] });
      }).catch(() => { if (!controller.signal.aborted) setError('画像を開けませんでした。権限や保存状況を確認してください。'); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [user, deleting, reference, attempt]);

  async function remove() {
    const trimmed = reason.trim();
    if (!trimmed || busy) return;
    if (pending.current?.reason !== trimmed) pending.current = { reason: trimmed, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      await requestPlatform(user, 'storage', AbortSignal.timeout(30000), {
        op: 'delete', reference, reason: trimmed, requestId: pending.current.id,
      });
      removed();
    } catch {
      setError('削除を確認できませんでした。権限と現在の一覧を確認してください。');
      setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-label={title} onClose={close} onCancel={event => { if (busy) event.preventDefault(); }}
    className="covo-attachment-preview dc-floating-surface m-auto max-h-[85dvh] w-[min(28rem,calc(100%_-_2rem))] overflow-y-auto rounded-2xl border p-5 text-[var(--dc-text-primary)]">
    <h2 className="font-bold">{title}</h2>
    <p className="mt-1 break-all text-xs text-[var(--dc-text-secondary)]">{selected.entry.id}</p>
    {error && <p role="alert" className="mt-3 text-sm">{error}</p>}
    {deleting ? <form className="mt-3 grid gap-3" onSubmit={event => { event.preventDefault(); void remove(); }}>
      {selected.entry.kind === 'attachment' && <p className="text-sm">添付の投稿を会話から取り消し、保存先からファイルを削除します。</p>}
      <label className="grid gap-1 text-sm">削除理由（監査ログに記録）
        <input className="covo-field min-h-11" value={reason} onChange={event => setReason(event.target.value)} maxLength={200} required disabled={busy}/>
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={close}>キャンセル</button>
        <button type="submit" className="covo-primary min-h-11" disabled={busy || !reason.trim()}>{busy ? '削除中…' : '削除する'}</button>
      </div>
    </form> : <>
      {image ? <img className="mx-auto my-3 max-h-[55dvh] max-w-full rounded-lg object-contain" src={image.url} alt="保存された画像"/>
        : !error && <p role="status" className="my-3 text-sm">画像を取得しています…</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" className="covo-secondary min-h-11" onClick={close}>閉じる</button>
        {image ? <a className="covo-primary inline-flex min-h-11 items-center" href={image.url} download={selected.entry.id + '.' + image.extension}>ダウンロード</a>
          : error && <button type="button" className="covo-secondary min-h-11" onClick={() => { setError(''); setAttempt(value => value + 1); }}>再試行</button>}
      </div>
    </>}
  </dialog>;
}
