import { CornerUpLeft, EyeOff, Flag, Pin, PinOff, SmilePlus, Trash2, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedValue } from './AnimatedPresence';
import { MessageReportDialog, type MessageReportDraft } from './MessageReportDialog';
import { ChatEmojiText } from './ChatEmojiPicker';
import { reactionChoices } from '../utils/secureMessageActions';

export function SecureMessageControls({ pinned, busy, readOnly, onReply, onPin, onReact, onHide, onRetract, onModerate, onReport, direct, attachmentRemoval }: {
  pinned: boolean; busy: boolean; onReply: () => void; onPin: () => void; onReact: (emoji: string) => void;
  readOnly?: boolean; onHide?: () => void; onRetract?: () => void; direct?: boolean;
  attachmentRemoval?: 'storage' | 'expiry';
  onModerate?: (reason: string) => void; onReport?: () => MessageReportDraft;
}) {
  const [anchorPoint, setAnchorPoint] = useState<{ x: number; y: number }>();
  const [bubbleMenu, setBubbleMenu] = useState(false);
  const open = anchorPoint !== undefined;
  const { rendered: renderedAnchor, isExiting } = useAnimatedValue(anchorPoint, 100);
  const [confirming, setConfirming] = useState(false);
  const [report, setReport] = useState<MessageReportDraft>();
  const holder = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const row = holder.current?.closest<HTMLElement>('article.covo-message');
    if (!row) return;
    const allow = (target: EventTarget | null) => target instanceof Element && !target.closest('a,input,textarea,video,audio');
    const context = (event: MouseEvent) => {
      if (!allow(event.target) || window.getSelection()?.toString()) return;
      event.preventDefault();
      if (!busy) show(event.clientX, event.clientY);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.target !== row || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      if (!busy) show(rect.left + 32, rect.top + rect.height / 2);
    };
    row.addEventListener('contextmenu', context);
    row.addEventListener('keydown', keyboard);
    const tabIndex = row.tabIndex;
    row.tabIndex = 0;
    row.setAttribute('aria-keyshortcuts', 'Shift+F10');
    return () => {
      row.tabIndex = tabIndex;
      row.removeAttribute('aria-keyshortcuts');
      row.removeEventListener('contextmenu', context);
      row.removeEventListener('keydown', keyboard);
    };
  }, [busy]);
  function show(x: number, y: number) {
    setBubbleMenu(Boolean(holder.current?.closest('[data-bubbles]')));
    setAnchorPoint({ x, y });
  }
  useLayoutEffect(() => {
    const anchor = holder.current;
    const popup = panel.current;
    if (!anchorPoint || !anchor || !popup) return;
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
      const above = y - top - 6;
      const below = bottom - y - 6;
      const showBelow = below >= popup.scrollHeight || below >= above;
      popup.style.maxHeight = Math.max(0, showBelow ? below : above) + 'px';
      popup.style.left = Math.max(left, Math.min(x + 6, right - popup.offsetWidth)) + 'px';
      popup.style.top = (showBelow ? y + 6 : y - 6 - popup.offsetHeight) + 'px';
    };
    position();
    popup.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    const container = anchor.closest('.covo-message-list');
    const closeOnScroll = () => setAnchorPoint(undefined);
    container?.addEventListener('scroll', closeOnScroll, { passive: true });
    return () => {
      if (row) delete row.dataset.menuSelected;
      window.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('resize', position);
      container?.removeEventListener('scroll', closeOnScroll);
    };
  }, [anchorPoint, renderedAnchor]);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !holder.current?.contains(event.target)) setAnchorPoint(undefined);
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
      <button type="button" className="covo-icon" disabled={busy} aria-label="リアクションを選ぶ"
        title="リアクションを選ぶ" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={(event) => {
          if (open) setAnchorPoint(undefined);
          else { const rect = event.currentTarget.getBoundingClientRect(); show(rect.left, rect.bottom); }
        }}><SmilePlus size={16} aria-hidden="true" /></button>
      <button type="button" className="covo-icon" disabled={busy} aria-label="返信を作成" title="返信を作成"
        onClick={() => choose(onReply)}><CornerUpLeft size={16} aria-hidden="true" /></button>
    </div>}
    {renderedAnchor && createPortal(<div id={id} ref={panel} inert={!open} aria-hidden={!open || undefined}
      className={'covo-secure-actions ' + (isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop')}
      data-bubble-menu={bubbleMenu || undefined} aria-label="メッセージの操作">
      {!readOnly && <><div className="mb-1 flex items-center gap-2 px-2 pt-1 text-xs text-[var(--dc-text-secondary)]">
        <SmilePlus size={15} aria-hidden="true" />リアクション
      </div>
      <div className="covo-quick-reactions grid grid-cols-7 gap-0.5 border-b border-[var(--dc-border-subtle)] p-1 pb-2">
        {reactionChoices.map((emoji) => <button key={emoji} type="button" disabled={busy} className="covo-icon !p-1"
          aria-label={emoji + ' でリアクション'} onClick={() => choose(() => onReact(emoji))}><ChatEmojiText text={emoji} inline /></button>)}
      </div>
      <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(onReply)}>
        <CornerUpLeft size={17} aria-hidden="true" />返信
      </button>
      <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(onPin)}>
        {pinned ? <PinOff size={17} aria-hidden="true" /> : <Pin size={17} aria-hidden="true" />}
        {pinned ? 'ピン留めを外す' : 'ピン留め'}
      </button></>}
      {onHide && <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(onHide)}>
        <EyeOff size={17} aria-hidden="true" />自分の画面から削除
      </button>}
      {onReport && <button type="button" disabled={busy} className="covo-secure-action" onClick={() => choose(() => setReport(onReport()))}>
        <Flag size={17} aria-hidden="true" />メッセージを通報
      </button>}
      {(onRetract || onModerate) && <button type="button" disabled={busy} className="covo-secure-action !text-[var(--dc-red)]"
        onClick={() => choose(() => setConfirming(true))}>
        <Trash2 size={17} aria-hidden="true" />{attachmentRemoval ? '添付ファイルを削除' : direct ? '送信を取り消す' : 'メッセージを削除'}
      </button>}
    </div>, document.body)}
    {report && onReport && createPortal(<MessageReportDialog draft={report} dismiss={() => {
      setReport(undefined);
      focusMessage();
    }} />, document.body)}
    {confirming && createPortal(<RetractDialog direct={direct} attachmentRemoval={attachmentRemoval} dismiss={() => {
      setConfirming(false);
      focusMessage();
    }} confirm={onModerate ?? onRetract} requireReason={Boolean(onModerate)} busy={busy} />, document.body)}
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
      <button type="button" autoFocus className="covo-secure-action" onClick={() => dialog.current?.close()}>キャンセル</button>
      <button type="button" disabled={busy || !confirm || (requireReason && !reason.trim())} className="covo-primary" onClick={() => {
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

export function SecureReplyLink({ label, jump, removed, removing }: { label?: string; jump?: () => void; removed?: boolean; removing?: boolean }) {
  if (!jump) return <p className="mb-1 text-xs text-[var(--dc-text-muted)]">
    {removing ? '返信元の削除を確認中…' : removed ? '返信元のメッセージは削除されました' : '返信元はこの端末の履歴にありません'}
  </p>;
  return <button type="button" className="covo-secure-reply max-w-full text-left" onClick={jump}>
    <CornerUpLeft size={14} aria-hidden="true" /><span className="truncate"><ChatEmojiText text={label ?? ''} inline /></span>
  </button>;
}

export function SecurePins({ pins, jump }: { pins: Array<{ id: string; label: string }>; jump: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return <div ref={root} className="shrink-0" onKeyDown={(event) => {
    if (open && event.key === 'Escape') { event.stopPropagation(); setOpen(false); toggle.current?.focus(); }
  }}>
    <button ref={toggle} type="button" className="covo-icon" aria-label="ピン留め一覧"
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}><Pin size={17} /></button>
    {open && <section id={id} aria-label="ピン留め済みのメッセージ" className="covo-secure-pins animate-dc-pop">
      <h2 className="mb-2 px-2 pt-1 text-sm font-bold">ピン留め済みのメッセージ</h2>
      {pins.length ? <ul className="grid gap-1">
        {pins.map(({ id, label }) => <li key={id}><button type="button" className="covo-secure-action w-full min-w-0 text-left"
          onClick={() => { setOpen(false); jump(id); }}><Pin className="shrink-0" size={15} /><span className="line-clamp-2 break-words"><ChatEmojiText text={label} inline /></span></button></li>)}
      </ul> : <p className="px-2 pb-2 text-sm text-[var(--dc-text-secondary)]">表示できるピン留めはありません。</p>}
    </section>}
  </div>;
}
