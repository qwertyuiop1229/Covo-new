import { ExpressionCrop } from './ExpressionCrop';
import {LoadingRows} from "./LoadingSkeleton";
import { ImagePlus, LoaderCircle, Pencil, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ExpressionImage } from './ServerExpressionImage';
import { ChatEmojiPicker, ChatEmojiText } from './ChatEmojiPicker';
import {
  addExpressions, compressExpression, optimizationLimit, type CropBox, type ExpressionUpload, deleteExpression, expressionKind, expressionLimits, listExpressions,
  expressionTokenPattern, readExpressionMatch, updateExpression, validateExpressionDetails, type ExpressionKind, type ExpressionScope, type ServerExpression,
} from '../services/serverExpressions';

export function ServerExpressionText({ scope, text }: { scope: ExpressionScope; text: string }) {
  const matches = Array.from(text.matchAll(expressionTokenPattern));
  if (!matches.length) return <ChatEmojiText text={text} />;
  let start = 0;
  return <>{matches.map(match => {
    const before = text.slice(start, match.index);
    start = match.index + match[0].length;
    const item = readExpressionMatch(match);
    const sticker = item && !before && matches.length === 1 && match[0] === text && expressionKind(item.slot) === 'sticker';
    return <span key={match.index}>
      {before && <ChatEmojiText text={before} inline />}
      {item ? <ExpressionImage scope={scope} item={item} size={sticker ? 144 : 24} /> : match[0]}
    </span>;
  })}{start < text.length && <ChatEmojiText text={text.slice(start)} inline />}</>;
}

const blank = { name: '', emoji: '', description: '' };

export function ServerExpressionsSettings({ scope, kind, canCreate, canManage }: {
  scope: ExpressionScope; kind: ExpressionKind; canCreate: boolean; canManage: boolean;
}) {
  const [rows, setRows] = useState<ServerExpression[]>();
  const [editing, setEditing] = useState<ServerExpression | 'new'>();
  const [remove, setRemove] = useState<ServerExpression>();
  const [details, setDetails] = useState(blank);
  const [usage,setUsage]=useState<ExpressionKind|'both'>(kind);
  const [source,setSource]=useState<File>();
  const [selection,setSelection]=useState(0);
  const [crop,setCrop]=useState<CropBox>();
  const [images,setImages]=useState<Partial<Record<ExpressionKind,Blob>>>({});
  const useEmoji=usage!=='sticker', useSticker=usage!=='emoji';
  const blob=useSticker?images.sticker:images.emoji;
  const full=(mode:ExpressionKind)=> (rows??[]).filter(r=>expressionKind(r.slot)===mode).length>=expressionLimits[mode].slots;
  const [preview, setPreview] = useState('');
  const [notice,setNotice]=useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const limit = expressionLimits[kind];
  const label = kind === 'emoji' ? '絵文字' : 'スタンプ';
  const matching = rows?.filter(item => expressionKind(item.slot) === kind) ?? [];

  useEffect(() => {
    let current = true;
    void listExpressions(scope).then(value => { if (current) setRows(value); },
      () => { if (current) setError('一覧を読み込めませんでした。'); });
    return () => { current = false; };
  }, [scope.server, scope.uid]);

  useEffect(() => {
    if (!blob) { setPreview(''); return; }
    const url = URL.createObjectURL(blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  function open(item: ServerExpression | 'new') {
    setNotice('');setEditing(item); setUsage(kind); setSource(undefined); setCrop(undefined); setImages({}); setError('');
    setDetails(item === 'new' ? blank : { name: item.name, emoji: item.emoji, description: item.description });
  }

  function choose(file?: File) {
    if (!file) return;
    setError(''); setImages({}); setCrop(undefined); setSource(undefined);
    if(file.size>optimizationLimit){setError('自動最適化は25 MiBまでです。');return}
    setSelection(n=>n+1); setSource(file);
    const name=file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_]/g, '_').slice(0,30);
    setDetails(current=>({...current,name:current.name || (/^[a-zA-Z0-9_]{2,30}$/.test(name)?name:'custom_image')}));
  }
  async function prepare(box:CropBox){
    if(!source||busy)return;
    setBusy(true);setError('');
    try{
      const emoji=useEmoji?await compressExpression(source,'emoji',box):undefined;
      const sticker=useSticker?await compressExpression(source,'sticker',box):undefined;
      setImages({emoji,sticker});setCrop(box);
    }catch(cause){setError(cause instanceof Error?cause.message:'画像を処理できませんでした。')}
    finally{setBusy(false)}
  }

  async function save() {
    if (!rows || !editing || busy || (editing==='new'&&!crop)) return;
    const values = { ...details, name: details.name.trim(), emoji: details.emoji.trim(), description: details.description.trim() };
    if (useEmoji && !validateExpressionDetails('emoji',values.name,'','')) {
      setError('絵文字の名前は英数字とアンダースコアで2〜32文字にしてください。');return;
    }
    if (useSticker && !validateExpressionDetails('sticker',values.name,values.emoji,values.description)) {
      setError('スタンプの名前は2〜30文字、関連する絵文字は1つ選んでください。');return;
    }
    setBusy(true); setError('');
    try {
      if (editing === 'new' && blob && canCreate) {
        const uploads:ExpressionUpload[]=[];
        if(useEmoji) uploads.push({kind:'emoji',details:{...values,emoji:'',description:''},blob:images.emoji!});
        if(useSticker) uploads.push({kind:'sticker',details:values,blob:images.sticker!});
        const { items, catalogChanged } = await addExpressions(scope,uploads,rows);
        setRows([...rows,...items]);
        if (!items.some(item=>expressionKind(item.slot)===kind)) setNotice(usage==='emoji'?'絵文字に追加しました。':'スタンプに追加しました。');
        if (catalogChanged) void listExpressions(scope).then(setRows, () => undefined);
      } else if (editing !== 'new') {
        await updateExpression(scope.server, editing, values);
        setRows(rows.map(item => item.id === editing.id ? { ...item, ...values } : item));
      } else return;
      setEditing(undefined); setImages({}); setSource(undefined);
    } catch {
      setError('保存できませんでした。権限を確認し、一覧を更新してからやり直してください。');
    } finally { setBusy(false); }
  }

  return <section className="covo-expression-settings" aria-label={label}>
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div><h2 className="text-xl font-semibold">{label}</h2>
        <p className="mt-1 text-sm text-[var(--dc-text-secondary)]">このサーバーで使えるカスタム{label}。{matching.length} / {limit.slots} 件</p></div>
      {canCreate && <button type="button" className="covo-primary inline-flex min-h-11 items-center gap-2" disabled={!rows || matching.length >= limit.slots || busy} onClick={() => open('new')}>
        <ImagePlus size={17} />{label}をアップロード
      </button>}
    </header>
    {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
    {error && <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      <span>{error}</span><button type="button" className="covo-secondary" disabled={busy} onClick={() => {
        setError(''); void listExpressions(scope).then(setRows, () => setError('一覧を読み込めませんでした。'));
      }}>一覧を更新</button>
    </div>}
    {editing && <form onSubmit={event => { event.preventDefault(); void save(); }} className="covo-expression-form mt-4 grid gap-3 rounded-xl border border-[var(--dc-border-subtle)] p-4">
      <div className="flex items-center justify-between"><h3 className="font-semibold">{editing === 'new' ? label + 'を追加' : label + 'を編集'}</h3>
        <button type="button" className="covo-icon" aria-label="編集を閉じる" disabled={busy} onClick={() => { setEditing(undefined); setImages({}); setSource(undefined); }}><X size={18} /></button></div>
      {editing === 'new' && <>
        <div className="expression-use" role="group" aria-label="使い方">
          {(['emoji','sticker','both'] as const).map(mode=><button key={mode} type="button"
            disabled={busy || (mode!=='emoji'&&full('sticker')) || (mode!=='sticker'&&full('emoji'))}
            aria-pressed={usage===mode} onClick={()=>{
              if(mode===usage)return;
              setUsage(mode); setCrop(undefined); setImages({}); setError('');
              if(mode!=='emoji') setDetails(d=>({...d,emoji:d.emoji||'✨'}));
            }}>{mode==='both'?'両方':mode==='emoji'?'絵文字のみ':'スタンプのみ'}</button>)}
        </div>
        {usage==='both'&&<p className="text-xs text-[var(--dc-text-secondary)]">それぞれ1枠ずつ使います。追加後は別々に編集・削除できます。動く画像は絵文字用に静止画にします。</p>}
        <label className="grid gap-1 text-sm">画像ファイル
          <input className="covo-field w-full min-w-0" type="file" accept="image/png,image/jpeg,image/webp,image/apng" disabled={busy}
            onChange={event=>{choose(event.target.files?.[0]);event.target.value=''}}/>
          <span className="text-xs text-[var(--dc-text-secondary)]">PNG・JPEG・WebP・APNG ／ 1 MiBを超える画像は自動で最適化（最大25 MiB）</span>
        </label>
        {source&&!crop&&<ExpressionCrop key={selection} file={source} busy={busy}
          apply={box=>void prepare(box)} cancel={()=>{setSource(undefined);setError('')}}/>}
        {crop&&<button type="button" className="justify-self-start text-sm" disabled={busy} onClick={()=>{setCrop(undefined);setImages({})}}>切り抜き直す</button>}
      </>}
      {editing === 'new' && crop && <div className="grid gap-2">
        <p className="text-sm font-medium">プレビュー {blob && <span className="ml-2 text-xs font-normal text-[var(--dc-text-secondary)]">圧縮後 約 {Math.ceil(blob.size / 1024)} KiB</span>}</p>
        <div className="covo-expression-preview">
          <div className="covo-expression-preview-dark" aria-label="ダーク背景">
            {preview ? <img src={preview} alt="ダーク背景のプレビュー" width={96} height={96} /> : <ImagePlus size={28} />}
          </div>
          <div className="covo-expression-preview-light" aria-label="ライト背景">
            {preview ? <img src={preview} alt="ライト背景のプレビュー" width={96} height={96} /> : <ImagePlus size={28} />}
          </div>
        </div>
      </div>}
      { (editing!=='new'||crop) && <><label className="grid gap-1 text-sm">名前<input className="covo-field" maxLength={usage==='both'?30:useEmoji?32:60} value={details.name} onChange={event => setDetails({ ...details, name: event.target.value })} required /></label>
      {useSticker && <>
        <div className="flex items-end gap-2">
          <label className="grid min-w-0 flex-1 gap-1 text-sm">関連する絵文字<input className="covo-field" value={details.emoji} maxLength={32} placeholder="例：🎉" onChange={event => setDetails({ ...details, emoji: event.target.value })} required /></label>
          <div className="relative"><ChatEmojiPicker emojiOnly onSticker={() => undefined}
            onEmoji={value => { setDetails({ ...details, emoji: value }); return true; }} disabled={busy} /></div>
        </div>
        <label className="grid gap-1 text-sm">画像の説明<input className="covo-field" value={details.description} maxLength={100} onChange={event => setDetails({ ...details, description: event.target.value })} /></label>
      </>}
      <button className="covo-primary inline-flex min-h-11 items-center justify-center gap-2 justify-self-end" type="submit" disabled={busy || editing === 'new' && !blob}>
        {busy && <LoaderCircle className="animate-spin" size={16} />}{editing === 'new' ? '追加する' : '変更を保存'}
      </button></>}
    </form>}
    {!rows && !error && <LoadingRows label="サーバーの絵文字とスタンプを読み込んでいます" avatar count={3}/>}
    {!!rows && !matching.length && <p className="mt-5 text-sm text-[var(--dc-text-muted)]">まだカスタム{label}がありません。</p>}
    <ul className="mt-4 divide-y divide-[var(--dc-border-subtle)]">
      {matching.map(item => <li key={item.id} className="flex min-h-16 items-center gap-3 py-2">
        <ExpressionImage scope={scope} item={item} size={40} decorative />
        <div className="min-w-0 flex-1"><p className="truncate font-medium">{item.name}</p>
          {item.emoji && <p className="text-xs text-[var(--dc-text-secondary)]"><ChatEmojiText text={item.emoji} inline />{item.description && ' ' + item.description}</p>}</div>
        {(canManage || canCreate && item.author === scope.uid) && <>
          <button type="button" className="covo-icon min-h-11 min-w-11" aria-label={item.name + 'を編集'} disabled={busy} onClick={() => open(item)}><Pencil size={17} /></button>
          <button type="button" className="covo-icon min-h-11 min-w-11" aria-label={item.name + 'を削除'} disabled={busy} onClick={() => { setRemove(item); setError(''); }}><Trash2 size={17} /></button>
        </>}
      </li>)}
    </ul>
    {remove && <div className="covo-expression-form flex flex-wrap items-center gap-2 rounded-xl border border-[var(--dc-border-subtle)] p-3">
      <p className="min-w-0 flex-1 text-sm">「{remove.name}」を削除しますか？</p>
      <button type="button" className="covo-secondary" disabled={busy} onClick={() => setRemove(undefined)}>キャンセル</button>
      <button type="button" className="covo-danger min-h-11" disabled={busy} onClick={() => {
        setBusy(true);
        void deleteExpression(scope.server, remove).then(() => {
          setRows(current => current?.filter(item => item.id !== remove.id)); setRemove(undefined);
          if (editing !== 'new' && editing?.id === remove.id) setEditing(undefined);
        }, () => setError('削除できませんでした。権限と一覧を確認してください。')).finally(() => setBusy(false));
      }}>削除する</button>
    </div>}
  </section>;
}

