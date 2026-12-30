import { Search, X } from 'lucide-react';
import { useEffect, useMemo, useId, useRef, useState } from 'react';
import { ChatEmojiText, stickerEmoji } from './ChatEmojiPicker';
import { AvatarWithStatus } from '../src/components/AvatarWithStatus';
import type { User } from '../src/types/covo';
import { searchMessagePage } from '../src/utils/messageSearch';

interface Message {
  id: string;
  text?: string;
}

export type HistorySource = {
  cursor: string;
  seek(id:string): Promise<boolean>;
  scan(signal?:AbortSignal): Promise<boolean>;
  searching(active:boolean):void;
};

interface Props<T extends Message> {
  docked?: boolean;
  history?: HistorySource;
  messages: readonly T[];
  author: (message: T) => string;
  authorProfile?: (message:T)=>User;
  messageText?: (message:T)=>string;
  jump: (id: string) => void;
}

const defaultText=(message:Message)=>message.text??'';

export function SecureMessageSearch<T extends Message>({ messages, author, authorProfile, jump, history, docked, messageText=defaultText }: Props<T>) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const [failed, setFailed] = useState(false);
  const [settled, setSettled] = useState('');
  const [composing,setComposing] = useState(false);
  const hasQuery = Boolean(query.normalize('NFKC').trim());
  const {count,matches}=useMemo(()=>open?searchMessagePage(messages,query,limit,message=>{
    const text=messageText(message);
    return stickerEmoji(text)||text;
  }):{count:0,matches:[]},[open,messages,query,limit,messageText]);

  useEffect(() => {
    setFailed(false);
    if (!open || !hasQuery || composing) { setSettled(''); return; }
    const timer = setTimeout(() => setSettled(query), 320);
    return () => clearTimeout(timer);
  }, [open,query,composing,hasQuery]);
  // Look only as far as needed for the visible result page. The room queue
  // rechecks the cursor if scrolling or another lookup already filled it.
  const more = !!history && hasQuery && count < limit;
  useEffect(() => {
    if (!open || !hasQuery || !history) return;
    history.searching(true);
    return () => history.searching(false);
  }, [open,hasQuery,!!history]);
  useEffect(() => {
    if (!open || !history || !more || failed || settled!==query || composing) return;
    const request=new AbortController();
    history.scan(request.signal).catch(()=>false).then(ok=>{
      if(!request.signal.aborted&&!ok)setFailed(true);
    });
    return ()=>request.abort();
  },[open,history?.cursor,more,failed,settled,query,composing]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !event.composedPath().includes(root.current!)) {
        setOpen(false);
        setQuery('');
      }
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  function close() {
    setOpen(false);
    setQuery('');
    if (docked) input.current?.blur();
    else toggle.current?.focus();
  }

  const updateQuery = (event: React.ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value); setLimit(20); };
  const composition = { onCompositionStart: () => setComposing(true), onCompositionEnd: () => setComposing(false) };
  return (
    <div ref={root} className={docked ? 'covo-docked-search' : 'shrink-0'}>
      {docked && <input ref={input} autoComplete="off" spellCheck={false} aria-label="メッセージ本文を検索"
        placeholder="この会話を検索" maxLength={160} value={query} onFocus={()=>setOpen(true)} onChange={updateQuery} {...composition}
        aria-expanded={open} aria-controls={open?id:undefined} onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.stopPropagation();close();}}}/> }
      <button ref={toggle} type="button" className="covo-icon" aria-label="復号済みメッセージを検索"
        aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => docked ? input.current?.focus() : open ? close() : setOpen(true)}>
        <Search size={18} aria-hidden="true" />
      </button>
      {open && (
        <section id={id} aria-label="メッセージ検索"
          className={'covo-search-results animate-dc-pop absolute z-30 flex flex-col max-h-[min(65dvh,34rem)] gap-2 overflow-hidden rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-3 shadow-xl '+(docked?'':'inset-x-2 top-11 sm:left-auto sm:right-3 sm:w-88')}
          onKeyDown={(event) => { if (event.key === 'Escape') {
            event.stopPropagation();
            if (!event.nativeEvent.isComposing) close();
          } }}>
          {!docked&&<div className="flex shrink-0 items-center gap-2">
            <input autoFocus autoComplete="off" spellCheck={false} aria-label="メッセージ本文を検索"
              className="covo-field min-w-0 flex-1" placeholder="この会話のメッセージを検索"
              {...composition} maxLength={160} value={query} onChange={updateQuery} />
            <button type="button" className="covo-icon shrink-0" aria-label="検索を閉じる" onClick={close}><X size={17} /></button>
          </div>}
          <p className="text-xs text-[var(--dc-text-muted)]">検索語は送信せず、この端末で検索</p>
          {hasQuery && (
            <>
              <p role="status" className="text-xs text-[var(--dc-text-secondary)]">{count}件{more&&!failed?' · 過去の履歴を検索中…':''}</p>
              {failed&&more&&<button type="button" className="covo-secondary" onClick={()=>setFailed(false)}>検索を再試行</button>}
              <ul key={query} className="min-h-0 max-h-[min(42dvh,24rem)] space-y-1 overflow-y-auto overscroll-contain" onScroll={(event) => {
                const el = event.currentTarget;
                if ((limit < count || history && !more) && el.scrollHeight - el.scrollTop - el.clientHeight < 160) setLimit(limit + 20);
              }}>
                {matches.map((message) => {
                  const person=authorProfile?.(message);
                  return (
                  <li key={message.id}>
                    <button type="button" onClick={() => { close(); jump(message.id); }}
                      className="covo-search-result w-full min-w-0 rounded-lg px-2 py-2 text-left hover:bg-[var(--dc-bg-modifier-hover)]">
                      {person&&<span aria-hidden="true" className="shrink-0"><AvatarWithStatus user={person} size={28} showStatus={false}/></span>}
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-semibold"><ChatEmojiText text={author(message)} inline /></span>
                        <span className="line-clamp-3 break-words text-sm"><ChatEmojiText text={messageText(message)} inline /></span>
                      </span>
                    </button>
                  </li>
                  );
                })}
                {(limit < count || history && !more) && <li><button type="button" className="covo-secondary min-h-11 w-full"
                  onClick={() => setLimit(limit + 20)}>さらに表示</button></li>}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}
