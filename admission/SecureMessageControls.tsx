import { MessageReportDialog, type MessageReportDraft } from './MessageReportDialog';
import { Download, CornerUpLeft, EyeOff, Flag, Pin, PinOff, SmilePlus, Trash2, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedValue } from '../src/components/AnimatedPresence';
import { ChatEmojiText } from './ChatEmojiPicker';
import {touchContextEvents} from './touchMenus';
import { reactionChoices } from '../src/utils/secureMessageActions';

export function SecureMessageControls({ pinned, busy, readOnly, onReply, onPin, reactionPaused, onReact, onHide, onRetract, onModerate, onReport, direct, attachmentRemoval }: {
  pinned: boolean; busy: boolean; onReply: () => void; onPin?: () => void; reactionPaused?:boolean; onReact: (emoji: string) => void;
  readOnly?: boolean; onHide?: () => void; onRetract?: () => void; direct?: boolean;
  attachmentRemoval?: 'storage' | 'expiry';
  onModerate?: (reason: string) => void; onReport?: () => MessageReportDraft;
}) {
  const [anchorPoint, setAnchorPoint] = useState<{ x: number; y: number; touch: boolean }>();
  const [bubbleMenu, setBubbleMenu] = useState(false);
  const open = anchorPoint !== undefined;
  const { rendered: renderedAnchor, isExiting } = useAnimatedValue(anchorPoint, 100);
  const [report, setReport] = useState<MessageReportDraft>();
  const [confirming, setConfirming] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const portal=holder.current?.closest('.covo-app-shell')??document.body;
  const id = useId();
  useLayoutEffect(() => {
    const row = holder.current?.closest<HTMLElement>('article.covo-message');
    if (!row) return;
    const allow = (target: EventTarget | null) => target instanceof Element && !target.closest('a,input,textarea,video,audio');
    const context = (event: MouseEvent) => {
      const attachment=event.target instanceof Element&&event.target.closest('.cf-file[data-apple=true]');
      if ((!attachment&&!allow(event.target)) || window.getSelection()?.toString()) return;
      event.preventDefault();
      if (!busy) { row.dataset.menuPointer = ''; show(event.clientX, event.clientY, touchContextEvents.has(event) || (event as PointerEvent).pointerType === 'touch'); }
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.target !== row || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      delete row.dataset.menuPointer;
      if (!busy) show(rect.left + 32, rect.top + rect.height / 2);
    };
    row.addEventListener('contextmenu', context);
    const resetPointer = () => { delete row.dataset.menuPointer; };
    row.addEventListener('blur', resetPointer);
    row.addEventListener('keydown', keyboard);
    const tabIndex = row.tabIndex;
    row.tabIndex = 0;
    row.setAttribute('aria-keyshortcuts', 'Shift+F10');
    return () => {
      row.tabIndex = tabIndex;
      row.removeAttribute('aria-keyshortcuts');
      row.removeEventListener('contextmenu', context);
      row.removeEventListener('blur', resetPointer);
      row.removeEventListener('keydown', keyboard);
    };
  }, [busy]);
  function show(x: number, y: number, touch = false) {
    setBubbleMenu(Boolean(holder.current?.closest('[data-bubbles]')));
    setAnchorPoint({ x, y, touch });
  }
  useLayoutEffect(() => {
    const anchor = holder.current;
    const popup = panel.current;
    if (!anchorPoint || !anchor || !popup) return;
    // Lift the menu above the surrounding device panel without losing shadow styles.
    if (typeof popup.showPopover === 'function' && popup.isConnected && !popup.matches(':popover-open')) {
      popup.popover = 'manual';
      Object.assign(popup.style, { margin: '0', right: 'auto', bottom: 'auto' });
      popup.showPopover();
    }
    const row = anchor.closest<HTMLElement>('article.covo-message');
    if (row) row.dataset.menuSelected = '';
    const position = () => {
      const viewport = window.visualViewport;
      const left = (viewport?.offsetLeft ?? 0) + 8;
      const top = (viewport?.offsetTop ?? 0) + 8;
      const right = left + (viewport?.width ?? window.innerWidth) - 16;
      const bottom = top + (viewport?.height ?? window.innerHeight) - 16;
      const x = Math.max(left, Math.min(right, anchorPoint.x));
      const y = Math.max(top, Math.min(bottom, anchorPoint.y));
      const gap = anchorPoint.touch ? 12 : 6;
      const above = y - top - gap;
      const below = bottom - y - gap;
      const zoom = popup.currentCSSZoom || Number(document.documentElement.style.zoom) || 1;
      popup.style.maxWidth = (right - left) / zoom + 'px';
      const showBelow = below >= popup.scrollHeight * zoom || below >= above;
      popup.style.maxHeight = Math.max(0, showBelow ? below : above) / zoom + 'px';
      const width = popup.offsetWidth * zoom;
      const height = popup.offsetHeight * zoom;
      const nearX = x + 6 + width <= right ? x + 6 : x - width - 6 >= left ? x - width - 6 : right - width;
      popup.style.left = Math.max(left, nearX) / zoom + 'px';
      popup.style.top = (showBelow ? y + gap : y - gap - height) / zoom + 'px';
    };
    position();
    if (!anchorPoint.touch) popup.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    const container = anchor.closest('.covo-history');
    const closeOnScroll = () => setAnchorPoint(undefined);
    if (!anchorPoint.touch) container?.addEventListener('scroll', closeOnScroll, { passive: true });
    return () => {
      if (row) delete row.dataset.menuSelected;
      window.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
      container?.removeEventListener('scroll', closeOnScroll);
    };
  }, [anchorPoint, renderedAnchor]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !event.composedPath().includes(panel.current!) && !event.composedPath().includes(holder.current!)) setAnchorPoint(undefined);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  function choose(action: () => void) {
    setAnchorPoint(undefined);
    focusMessage();
    action();
  }
  function focusMessage() {
    holder.current?.closest<HTMLElement>('article.covo-message')?.focus({ preventScroll: true });
  }
  return <div ref={holder} className="contents" data-message-menu-anchor="" data-menu-ready={!busy || undefined} onKeyDown={(event) => {
    if (open && event.key === "Escape") { event.stopPropagation(); choose(() => undefined); }
  }}>
    {!readOnly && <div className="covo-message-hover-tools">
      <button type="button" className="covo-icon" disabled={busy||reactionPaused} aria-label="リアクションを選ぶ"
        title="リアクションを選ぶ" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={(event) => {
          if (open) setAnchorPoint(undefined);
          else { const rect = event.currentTarget.getBoundingClientRect(); show(rect.left, rect.bottom); }
        }}><SmilePlus size={16} aria-hidden="true" /></button>
      <button type="button" className="covo-icon" disabled={busy} aria-label="返信を作成" title="返信を作成"
        onClick={() => choose(onReply)}><CornerUpLeft size={16} aria-hidden="true" /></button>
    </div>}
    {renderedAnchor && createPortal(<div id={id} ref={panel} inert={!open} aria-hidden={!open || undefined}
      className={'covo-secure-actions ' + (renderedAnchor.touch ? '' : isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop')}
      data-bubble-menu={bubbleMenu || undefined} aria-label="メッセージの操作">
      {!readOnly && <><div className="mb-1 flex items-center gap-2 px-2 pt-1 text-xs text-[var(--dc-text-secondary)]">
        <SmilePlus size={15} aria-hidden="true" />リアクション
      </div>
      <div className="covo-quick-reactions grid grid-cols-7 gap-1">
        {reactionChoices.map((emoji) => <button key={emoji} type="button" disabled={busy||reactionPaused} className="covo-icon !p-1"
          aria-label={emoji + ' でリアクション'} onClick={() => choose(() => onReact(emoji))}><ChatEmojiText text={emoji} inline /></button>)}
      </div>
      <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(onReply)}>
        <CornerUpLeft size={17} aria-hidden="true" />返信
      </button>
      {onPin && <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(onPin)}>
        {pinned ? <PinOff size={17} aria-hidden="true" /> : <Pin size={17} aria-hidden="true" />}
        {pinned ? 'ピン留めを外す' : 'ピン留め'}
      </button>}</>}
      {attachmentRemoval&&holder.current?.closest('article.covo-message')?.querySelector('[data-file-download]')&&
        <button type="button" disabled={busy} className="covo-secure-action" onClick={()=>choose(()=>{
          holder.current?.closest('article.covo-message')?.querySelector<HTMLButtonElement>('[data-file-download]')?.click();
        })}><Download size={17} aria-hidden="true"/>添付ファイルをダウンロード</button>}
      {onHide && <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(onHide)}>
        <EyeOff size={17} aria-hidden="true" />自分の画面から削除
      </button>}
      {(onRetract || onModerate) && <button type="button" disabled={busy} className="covo-secure-action !text-[var(--dc-red)]"
        onClick={() => choose(() => setConfirming(true))}>
        <Trash2 size={17} aria-hidden="true" />{attachmentRemoval ? '添付ファイルを削除' : direct ? '送信を取り消す' : 'メッセージを削除'}
      </button>}
      {onReport && <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(() => setReport(onReport()))}>
        <Flag size={17} aria-hidden="true" />メッセージを通報
      </button>}
    </div>, portal)}
    {report && onReport && createPortal(<MessageReportDialog draft={report} dismiss={() => {
      setReport(undefined);
      focusMessage();
    }} />, portal)}
    {confirming && createPortal(<RetractDialog direct={direct} attachmentRemoval={attachmentRemoval} dismiss={() => {
      setConfirming(false);
      focusMessage();
    }} confirm={onModerate ?? onRetract} requireReason={Boolean(onModerate)} busy={busy} />, portal)}
  </div>;
}

function RetractDialog({ direct, attachmentRemoval, dismiss, confirm, busy, requireReason }: {
  direct?: boolean; dismiss: () => void; confirm?: (reason: string) => void; busy: boolean; requireReason: boolean;
  attachmentRemoval?: 'storage' | 'expiry';
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const [reason, setReason] = useState('');
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return <dialog ref={dialog} aria-labelledby={title} aria-describedby={description} onClose={dismiss}
    className="covo-attachment-preview animate-dc-pop m-auto w-[min(25rem,calc(100%_-_1.5rem))] rounded-2xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-5 text-[var(--dc-text-primary)] shadow-2xl">
    <h2 id={title} className="text-lg font-semibold">{attachmentRemoval ? '添付ファイルを削除しますか？' : direct ? '送信を取り消しますか？' : 'メッセージを削除しますか？'}</h2>
    <p id={description} className="mt-2 text-sm text-[var(--dc-text-secondary)]">
      {attachmentRemoval === 'storage' ? 'この投稿に含まれるファイルを保存先から削除します。相手がすでに保存したファイルは残ります。'
        : attachmentRemoval === 'expiry' ? 'この添付を会話から取り消します。旧形式のファイルは保管期限に失効します。'
          : direct ? '更新済みの Covo で本文が非表示になります。相手が旧版を開いている間や、すでに保存した内容には本文が残ります。' : 'この会話の対応端末で非表示になります。相手がすでに保存した内容は残ります。'}
    </p>
    {requireReason && <label className="mt-4 grid gap-1 text-sm">
      削除理由（監査ログに記録）
      <input className="covo-field w-full" value={reason} maxLength={200} onChange={(event) => setReason(event.currentTarget.value)} />
      <span className="text-xs text-[var(--dc-text-secondary)]">メッセージ本文を含めずに理由を記入してください。</span>
    </label>}
    <div className="mt-5 flex flex-wrap justify-end gap-2">
      <button type="button" autoFocus className="covo-secondary" onClick={() => dialog.current?.close()}>キャンセル</button>
      <button type="button" disabled={busy || !confirm || (requireReason && !reason.trim())} className="covo-primary covo-retract-confirm" onClick={() => {
        dismiss();
        confirm?.(reason.trim());
      }}>{direct && !attachmentRemoval ? '送信を取り消す' : '削除する'}</button>
    </div>
  </dialog>;
}

export function SecureReactions({ reactions, uid, busy, toggle }: {
  reactions?: Map<string, Set<string>>; uid: string; busy: boolean; toggle: (emoji: string) => void;
}) {
  if (!reactions?.size) return null;
  return <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="リアクション一覧">
    {Array.from(reactions, ([emoji, users]) => (
      <button key={emoji} type="button" className="covo-reaction-chip" aria-label={emoji + ' ' + users.size + '件'}
        aria-pressed={users.has(uid)} disabled={busy} onClick={() => toggle(emoji)}>
        <ChatEmojiText text={emoji} inline /> <span>{users.size}</span>
      </button>
    ))}
  </div>;
}

export function SecureReplyDraft({ name, cancel }: { name?: string; cancel: () => void }) {
  return <div className="covo-secure-reply w-full">
    <CornerUpLeft size={15} aria-hidden="true" />
    <span className={name === undefined ? 'min-w-0 flex-1 break-words' : 'min-w-0 flex-1 truncate'}>
      {name === undefined ? '返信元を表示できません。送信するには返信を取り消してください。' : <ChatEmojiText text={name + ' に返信'} inline />}
    </span>
    <button type="button" className="covo-icon" aria-label="返信を取り消す" onClick={cancel}><X size={16} /></button>
  </div>;
}

export function SecureReplyLink({ author, authorColor, preview, label, avatar, icon, jump, removed, removing }: {
  author?: string; authorColor?: string; preview?: string; label?: string; avatar?: React.ReactNode; icon?: React.ReactNode;
  jump?: () => void; removed?: boolean; removing?: boolean;
}) {
  if (!jump) return <p className="covo-reply-reference covo-reply-unavailable">
    {removing ? '返信元の削除を確認中…' : removed ? '返信元のメッセージは削除されました' : '返信元のメッセージは削除されたか、この端末の履歴にありません'}
  </p>;
  return <button type="button" className="covo-reply-reference covo-secure-reply" onClick={jump}>
    {avatar&&<span className="covo-reply-avatar" aria-hidden="true">{avatar}</span>}
    {author&&<strong className="covo-reply-author" style={{color:authorColor}}><ChatEmojiText text={author} inline /></strong>}
    <span className="covo-reply-preview"><ChatEmojiText text={preview ?? label ?? ''} inline /></span>
    {icon}
  </button>;
}

type PinEntry = { id: string; label: string; unpin?: () => Promise<boolean> };
export type PinPageSource = (before?: number) => Promise<{ entries: PinEntry[]; next?: number }>;

export function SecurePins({ pins, jump, load, canJump }: {
  pins: PinEntry[]; jump: (id: string) => void; load?: PinPageSource; canJump?: (id: string) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<PinEntry[]>([]);
  const [next, setNext] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const session = useRef(0);
  const id = useId();
  function close() {
    session.current++;
    setOpen(false);
    setBusy(false);
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (root.current && !event.composedPath().includes(root.current)) close();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  async function fetchPins(before?: number) {
    if (!load) return;
    const current = session.current;
    setBusy(true);
    setFailure('');
    try {
      const page = await load(before);
      if (current !== session.current) return;
      setEntries(previous => before ? [...previous, ...page.entries.filter(entry => !previous.some(item => item.id === entry.id))] : page.entries);
      setNext(page.next);
    } catch {
      if (current === session.current) setFailure('ピン留めを取得できませんでした。');
    } finally {
      if (current === session.current) setBusy(false);
    }
  }
  async function remove(entry: PinEntry) {
    if (!entry.unpin) return;
    const current = session.current;
    setBusy(true);
    setFailure('');
    try {
      if (!await entry.unpin()) throw Error('unpin');
      if (current === session.current) setEntries(previous => previous.filter(item => item.id !== entry.id));
    } catch {
      if (current === session.current) setFailure('ピン留めを解除できませんでした。');
    } finally {
      if (current === session.current) setBusy(false);
    }
  }
  const shown = load ? entries : pins;
  return <div ref={root} className="shrink-0" onKeyDown={event => {
    if (open && event.key === 'Escape') { event.stopPropagation(); close(); toggle.current?.focus(); }
  }}>
    <button ref={toggle} type="button" className="covo-icon" aria-label="ピン留め一覧"
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => {
        if (open) { close(); return; }
        setOpen(true);
        setEntries([]);
        setNext(undefined);
        setFailure('');
        void fetchPins();
      }}><Pin size={17} /></button>
    {open && <section id={id} aria-label="ピン留め済みのメッセージ" className="covo-secure-pins animate-dc-pop">
      <h2 className="mb-2 px-2 pt-1 text-sm font-bold">ピン留め済みのメッセージ</h2>
      {shown.length > 0 && <ul className="grid gap-1">
        {shown.map(entry => <li key={entry.id} className="flex items-center gap-1">
          {(!canJump || canJump(entry.id)) ? <button type="button" className="covo-secure-action min-w-0 flex-1 text-left"
            onClick={() => { close(); jump(entry.id); }}><Pin className="shrink-0" size={15} /><span className="line-clamp-2 break-words"><ChatEmojiText text={entry.label} inline /></span></button>
            : <p className="min-w-0 flex-1 break-words px-2 py-1 text-sm"><ChatEmojiText text={entry.label} inline /></p>}
          {entry.unpin && <button type="button" className="covo-icon shrink-0" aria-label={'ピン留めを解除 ' + entry.label}
            title="ピン留めを解除" disabled={busy} onClick={() => void remove(entry)}><X size={16}/></button>}
        </li>)}
      </ul>}
      {busy && <p role="status" className="px-2 py-1 text-sm">読み込み中…</p>}
      {failure && <p role="alert" className="px-2 py-1 text-sm">{failure}</p>}
      {!busy && !failure && !shown.length && <p className="px-2 pb-2 text-sm text-[var(--dc-text-secondary)]">表示できるピン留めはありません。</p>}
      {load && (next !== undefined || failure && !shown.length) &&
        <button type="button" className="covo-secondary mt-2" disabled={busy} onClick={() => void fetchPins(next)}>{failure ? '再試行' : 'さらに表示'}</button>}
    </section>}
  </div>;
}
