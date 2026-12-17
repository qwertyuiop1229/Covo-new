import { ArrowUp, Clock3, LayoutGrid, Search, Smile, Sticker, X } from 'lucide-react';
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type KeyboardEvent } from 'react';

import twemojiCodes from '../emoji-assets/twemojiCodes.json';

const catalog = [
  ['😀', '笑顔', 'smile happy'], ['😂', '笑い泣き', 'laugh tears'], ['😍', '大好き', 'love heart'],
  ['😎', 'サングラス', 'cool'], ['😭', '大泣き', 'cry sad'], ['🤔', '考え中', 'think'],
  ['😳', 'びっくり', 'surprise'], ['👍', 'いいね', 'like thumbs'], ['👏', '拍手', 'clap'],
  ['🙌', 'ばんざい', 'celebrate'], ['❤️', 'ハート', 'heart love'], ['✨', 'きらきら', 'sparkles'],
  ['🎉', 'お祝い', 'party'], ['🔥', '炎', 'fire'], ['🐱', 'ねこ', 'cat'], ['🚀', 'ロケット', 'rocket'],
] as const;

const assets = new Set(twemojiCodes);
const quickAssets = import.meta.glob('../emoji-assets/*.png', { eager: true, import: 'default', query: '?url' }) as Record<string, string>;
const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' });

function asset(value: string) {
  if (!/\p{Emoji_Presentation}|\uFE0F|\u20E3/u.test(value)) return undefined;
  const codepoint = (character: string) => character.codePointAt(0)!.toString(16);
  const code = Array.from(value, codepoint).join('-');
  const fallback = Array.from(value.replace(/\uFE0F/g, ''), codepoint).join('-');
  const key = assets.has(code) ? code : assets.has(fallback) ? fallback : undefined;
  return key;
}

function EmojiGraphic({ value, size, className, decorative = false }: {
  value: string; size?: number; className?: string; decorative?: boolean;
}) {
  const key = asset(value);
  if (!key) return value;
  const fast = quickAssets['../emoji-assets/' + key + '.png'];
  if (fast) return <img src={fast} alt={decorative ? '' : value} width={size} height={size} className={className} draggable={false} />;
  // The fragment stays in the browser, so fetching artwork never sends the message's emoji to Pages.
  return <svg width={size} height={size} viewBox="0 0 36 36" className={className}
    role={decorative ? undefined : 'img'} aria-label={decorative ? undefined : value} aria-hidden={decorative || undefined}>
    <use href={'/twemoji-17.svg#e-' + key} width="36" height="36" />
  </svg>;
}

const stickerPrefix = 'COVO-STICKER/1\n';

export function stickerMessage(emoji: string) {
  return stickerPrefix + emoji;
}

export function stickerEmoji(text: string) {
  if (!text.startsWith(stickerPrefix)) return undefined;
  const emoji = text.slice(stickerPrefix.length);
  return catalog.some(([entry]) => entry === emoji) ? emoji : undefined;
}

export const ChatEmojiText = memo(function ChatEmojiText({ text, inline = false }: { text: string; inline?: boolean }) {
  if (!/\p{Emoji_Presentation}|\uFE0F|\u20E3/u.test(text)) return text;
  const emoji = stickerEmoji(text);
  if (emoji && !inline) {
    return <EmojiGraphic value={emoji} size={48} className="covo-sticker-art block my-1" />;
  }
  if (!inline) {
    const symbols = Array.from(graphemes.segment(text.trim()), ({ segment }) => segment)
      .filter(segment => /\S/.test(segment));
    if (symbols.length >= 1 && symbols.every(asset)) {
      return <span className="covo-emoji-only" data-emoji-large={symbols.length <= 3 || undefined}>{symbols.map((symbol, index) =>
        <EmojiGraphic key={index} value={symbol} size={34} />,
      )}</span>;
    }
  }
  return <>{Array.from(graphemes.segment(emoji ?? text), ({ segment, index }) => {
    return asset(segment) ? <EmojiGraphic key={index} value={segment} className="inline size-[1.18em] align-[-0.18em]" /> : segment;
  })}</>;
});

function draftText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node instanceof HTMLElement && node.dataset.covoDraftEmoji) return node.dataset.covoDraftEmoji;
  if (node.nodeName === 'BR') return '\n';
  let text = '';
  let previousBlock = false;
  for (const [index, child] of Array.from(node.childNodes).entries()) {
    const block = child.nodeName === 'DIV' || child.nodeName === 'P';
    if (index > 0 && (block || previousBlock)) text += '\n';
    if (child.nodeName !== 'BR' || node.childNodes.length !== 1) text += draftText(child);
    previousBlock = block;
  }
  return text;
}

function draftEmoji(value: string) {
  const node = document.createElement('span');
  node.dataset.covoDraftEmoji = value;
  node.contentEditable = 'false';
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', value);
  const key = asset(value);
  if (!key) { node.textContent = value; return node; }
  const quick = quickAssets['../emoji-assets/' + key + '.png'];
  if (quick) {
    const img = new Image();
    img.src = quick;
    img.alt = '';
    img.draggable = false;
    node.append(img);
  } else {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', '/twemoji-17.svg#e-' + key);
    svg.append(use);
    node.append(svg);
  }
  return node;
}

type EmojiComposerProps = Omit<ComponentPropsWithRef<'textarea'>, 'value' | 'onKeyDown'> & {
  value: string;
  setValue: (value: string) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
};

const draftEmojiEvent = 'covo-draft-emoji';

export function EmojiComposer({ value, setValue, ref, className, onKeyDown, ...props }: EmojiComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const saved = useRef<Range | undefined>(undefined);
  const initial = useRef<{ prefix: string; suffix: string; emoji: string } | undefined>(undefined);
  const [rich, setRich] = useState(false);
  const editorClass = (className ?? '') + ' covo-emoji-editor';
  const limit = props.maxLength ?? Infinity;

  function rangeFor(field: HTMLDivElement) {
    const selection = window.getSelection();
    const current = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
    if (current && field.contains(current.commonAncestorContainer)) return current;
    if (saved.current && field.contains(saved.current.commonAncestorContainer)) return saved.current;
    const end = document.createRange();
    end.selectNodeContents(field);
    end.collapse(false);
    return end;
  }

  function placeCaret(field: HTMLDivElement, node: Node) {
    field.focus({ preventScroll: true });
    const caret = document.createRange();
    caret.setStartAfter(node);
    caret.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(caret);
    saved.current = caret;
  }

  function insert(field: HTMLDivElement, node: Node, length: number) {
    const range = rangeFor(field);
    if (draftText(field).length - draftText(range.cloneContents()).length + length > limit) return false;
    range.deleteContents();
    range.insertNode(node);
    placeCaret(field, node);
    setValue(draftText(field));
    return true;
  }

  useLayoutEffect(() => {
    const field = editor.current;
    if (!field) return;
    const pending = initial.current;
    if (pending) {
      initial.current = undefined;
      const node = draftEmoji(pending.emoji);
      field.replaceChildren(document.createTextNode(pending.prefix), node, document.createTextNode(pending.suffix));
      placeCaret(field, node);
      setValue(draftText(field));
    } else if (value !== draftText(field)) {
      field.replaceChildren(document.createTextNode(value));
      saved.current = undefined;
      if (!value) {
        const focused = document.activeElement === field;
        setRich(false);
        if (focused) requestAnimationFrame(() => input.current?.focus());
      }
    }
  }, [rich, value, setValue]);

  useLayoutEffect(() => {
    const native = input.current;
    if (!native) return;
    const listener = (raw: Event) => {
      const { detail } = raw as CustomEvent<{ emoji: string; inserted: boolean }>;
      if (props.disabled || props.readOnly) return;
      if (editor.current) {
        detail.inserted = insert(editor.current, draftEmoji(detail.emoji), detail.emoji.length);
        return;
      }
      const start = native.selectionStart;
      const end = native.selectionEnd;
      if (value.length - (end - start) + detail.emoji.length > limit) return;
      initial.current = { prefix: value.slice(0, start), suffix: value.slice(end), emoji: detail.emoji };
      detail.inserted = true;
      setRich(true);
    };
    native.addEventListener(draftEmojiEvent, listener);
    return () => native.removeEventListener(draftEmojiEvent, listener);
  });

  function readInput(field: HTMLDivElement) {
    const next = draftText(field);
    if (next.length <= limit) setValue(next);
    else {
      const text = document.createTextNode(value);
      field.replaceChildren(text);
      placeCaret(field, text);
    }
  }

  return <div className="covo-emoji-composer-shell relative min-w-0 flex-1">
    <textarea {...props} ref={(node) => {
      input.current = node;
      if (typeof ref === 'function') return ref(node);
      if (ref) ref.current = node;
    }} value={value} onKeyDown={onKeyDown} className={editorClass}
      style={rich ? { ...props.style, display: 'none' } : props.style}
      required={!rich && props.required} />
    {rich && <div ref={editor} contentEditable={!props.disabled && !props.readOnly} suppressContentEditableWarning
      data-covo-rich-draft="" role="textbox" aria-multiline="true" aria-label={props['aria-label']}
      aria-disabled={props.disabled || undefined} aria-readonly={props.readOnly || undefined}
      aria-placeholder={props.placeholder} data-placeholder={props.placeholder}
      tabIndex={props.disabled ? -1 : 0} spellCheck={props.spellCheck} enterKeyHint={props.enterKeyHint}
      className={editorClass + ' covo-rich-draft'}
      onKeyDown={onKeyDown}
      onBlur={event => { saved.current = rangeFor(event.currentTarget).cloneRange(); }}
      onInput={event => {
        if (!(event.nativeEvent as InputEvent).isComposing) readInput(event.currentTarget);
      }}
      onCompositionEnd={event => readInput(event.currentTarget)}
      onPaste={event => {
        event.preventDefault();
        const text = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
        if (text) insert(event.currentTarget, document.createTextNode(text), text.length);
      }}
      onCopy={event => {
        const range = rangeFor(event.currentTarget);
        if (range.collapsed) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', draftText(range.cloneContents()));
      }}
      onCut={event => {
        const range = rangeFor(event.currentTarget);
        if (range.collapsed) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', draftText(range.cloneContents()));
        if (!props.readOnly && !props.disabled) { range.deleteContents(); readInput(event.currentTarget); }
      }}
      onDrop={event => event.preventDefault()} />}
  </div>;
}

export function focusChatComposer(input: HTMLTextAreaElement | null) {
  (input?.parentElement?.querySelector<HTMLElement>('[data-covo-rich-draft]') ?? input)?.focus();
}

export function ChatEmojiPicker({ disabled, onEmoji, onSticker }: {
  disabled?: boolean;
  onEmoji: (value: string) => boolean;
  onSticker: (value: string) => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<'emoji' | 'sticker' | null>(null);
  const [query, setQuery] = useState('');
  const [feedback, setFeedback] = useState('');
  const [preview, setPreview] = useState<(typeof catalog)[number]>();
  const [category, setCategory] = useState('all');
  const recent = useRef({ emoji: [] as string[], sticker: [] as string[] });
  const normalized = query.normalize('NFKC').trim().toLowerCase();
  const entries = (category === 'recent' && mode && !normalized
    ? recent.current[mode].flatMap(item => catalog.filter(([value]) => value === item))
    : catalog).filter(([value, name, keywords]) => (value + ' ' + name + ' ' + keywords).includes(normalized));

  function remember(kind: 'emoji' | 'sticker', value: string) {
    recent.current[kind] = [value, ...recent.current[kind].filter(item => item !== value)].slice(0, 16);
  }

  useEffect(() => {
    if (!mode) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        setMode(null);
        setQuery('');
        setFeedback(''); setPreview(undefined);
      }
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [mode]);

  function close(restoreFocus = true) {
    setMode(null);
    setCategory('all');
    setQuery('');
    setFeedback(''); setPreview(undefined);
    if (restoreFocus) toggle.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      close();
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) ||
      !(event.target instanceof HTMLButtonElement) || !event.target.hasAttribute('data-emoji-choice')) return;
    const choices = Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[data-emoji-choice]') ?? []);
    const columns = mode === 'sticker' ? 4 : 6;
    const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key] ?? 0;
    const position = choices.indexOf(event.target) + offset;
    if (position >= 0 && position < choices.length) { event.preventDefault(); choices[position]?.focus(); }
  }

  return (
    <div ref={root} onBlur={(event) => {
      if (mode && event.relatedTarget instanceof Node && !root.current?.contains(event.relatedTarget)) close(false);
    }}>
      <button ref={toggle} type="button" className="covo-icon" disabled={disabled} aria-label="絵文字とスタンプ"
        aria-expanded={Boolean(mode)} aria-controls={mode ? id : undefined}
        onClick={() => mode ? close() : setMode('emoji')}><Smile size={19} aria-hidden="true" /></button>
      {mode && !disabled && (
        <section id={id} aria-label="絵文字とスタンプを選ぶ" onKeyDown={onKeyDown}
          className="covo-emoji-panel absolute bottom-[calc(100%+0.5rem)] right-0 z-30 grid w-[min(26rem,100%)] gap-2 rounded-2xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-3 shadow-xl">
          <div className="covo-emoji-tabs flex items-center gap-1">
            <button type="button" className="covo-secondary flex items-center gap-2" aria-pressed={mode === 'emoji'}
              onClick={() => { setMode('emoji'); setCategory('all'); setFeedback(''); setPreview(undefined); }}><Smile size={15} />絵文字</button>
            <button type="button" className="covo-secondary flex items-center gap-2" aria-pressed={mode === 'sticker'}
              onClick={() => { setMode('sticker'); setCategory('all'); setFeedback(''); setPreview(undefined); }}><Sticker size={15} />スタンプ</button>
            <button type="button" className="covo-icon ml-auto" aria-label="選択を閉じる" onClick={() => close()}><X size={16} /></button>
          </div>
          <div className="covo-emoji-search"><Search size={16} aria-hidden="true" /><input autoFocus={!window.matchMedia('(any-pointer: coarse)').matches} autoComplete="off" spellCheck={false} maxLength={60} value={query}
            className="covo-field w-full" aria-label="絵文字を検索" placeholder="絵文字の名前で検索"
            onChange={(event) => { setQuery(event.target.value); setFeedback(''); setPreview(undefined); }} /></div>
          <div className="covo-emoji-library">
            <nav aria-label="絵文字の分類" className="covo-emoji-rail">
              <button type="button" className="covo-icon" aria-label="すべて" aria-pressed={category === 'all'} onClick={() => { setCategory('all'); setQuery(''); }}><LayoutGrid size={17} /></button>
              <button type="button" className="covo-icon" aria-label="最近使った項目" aria-pressed={category === 'recent'} onClick={() => { setCategory('recent'); setQuery(''); }}><Clock3 size={17} /></button>
            </nav>
            <div className="covo-emoji-library-content">
              <p className="px-1 pb-1 text-xs font-semibold text-[var(--dc-text-secondary)]">{normalized ? '検索結果' : category === 'recent' ? '最近使った項目' : mode === 'sticker' ? 'スタンプ' : '絵文字'}</p>
              <div className={'grid gap-1 ' + (mode === 'sticker' ? 'grid-cols-4' : 'grid-cols-6')}>
            {entries.map((entry) => {
              const [value, label] = entry;
              return <button key={value} data-emoji-choice type="button" aria-pressed={mode === 'sticker' ? preview?.[0] === value : undefined}
              title={label} aria-label={label} className="covo-emoji-choice flex min-h-11 items-center justify-center rounded-xl"
              onClick={() => {
                if (mode === 'sticker') { setPreview(entry); return; }
                if (onEmoji(value)) { remember('emoji', value); close(false); }
                else setFeedback('メッセージは2,000文字までです。');
              }}>
              <EmojiGraphic value={value} size={mode === 'sticker' ? 34 : 26} decorative />
            </button>;
            })}
              </div>
              {!entries.length && <p role="status" className="px-1 py-2 text-sm">{category === 'recent' && !normalized ? 'まだ使った項目がありません。' : '該当する絵文字がありません。'}</p>}
            </div>
          </div>
          {feedback && <p role="status" className="text-sm">{feedback}</p>}
          {mode === 'sticker' && <div className="flex min-h-14 items-center gap-2 rounded-xl bg-[var(--dc-bg-modifier-hover)] px-2">
            {preview ? <>
              <EmojiGraphic value={preview[0]} size={42} decorative />
              <span className="flex-1 text-sm">{preview[1]}</span>
            </> : <span className="flex-1 px-2 text-sm text-[var(--dc-text-muted)]">スタンプを選ぶ</span>}
            <button type="button" className="covo-primary inline-flex min-h-11 items-center gap-1" disabled={!preview}
              onClick={() => { if (preview) { remember('sticker', preview[0]); close(); onSticker(stickerMessage(preview[0])); } }}>
              <ArrowUp size={16} aria-hidden="true" />送信
            </button>
          </div>}
        </section>
      )}
    </div>
  );
}

export function insertChatEmoji(input: HTMLTextAreaElement, emoji: string) {
  const detail = { emoji, inserted: false };
  input.dispatchEvent(new CustomEvent(draftEmojiEvent, { detail }));
  return detail.inserted;
}
