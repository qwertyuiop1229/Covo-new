import {MessageLinkCard} from './MessageLinkCard';
import type {FetchCard} from '../security/linkCard';
import { Fragment, type ReactNode } from 'react';

const candidates = /<[^<>]*>|`[^`]*`|\bhttps?:\/\/[^。、，！？「」『』【】（）\s<>"'`]+/gi;
const formatControls = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\\]/u;

function endOfLink(candidate: string) {
  let end = candidate.length;
  const balance = [...candidate].reduce((count, char) => count + (char === '(' ? 1 : char === ')' ? -1 : 0), 0);
  let extraClosers = Math.max(0, -balance);
  while (end > 0) {
    const last = candidate[end - 1];
    if (/[.,!?;:。、！？）」』】]/u.test(last)) end--;
    else if (last === ')' && extraClosers > 0) { end--; extraClosers--; }
    else break;
  }
  return end;
}

export function SafeTextLinks({ text, message, linkCard, renderText = value => value }: { message?:boolean;linkCard?:FetchCard;text: string; renderText?: (value: string) => ReactNode }) {
  if(!/https?:\/\//i.test(text))return message?<p className="covo-message-body whitespace-pre-wrap break-words">{renderText(text)}</p>:renderText(text);
  const parts: ReactNode[] = [];
  const cards=new Map<string,URL>();
  let cursor = 0;
  for (const match of text.matchAll(candidates)) {
    const raw = match[0];
    if (!/^https?:\/\//i.test(raw) || formatControls.test(raw)) continue;
    const label = raw.slice(0, endOfLink(raw));
    const offset = match.index;
    if (offset && /[:/@?=+#%"'\\]/u.test(text[offset - 1])) continue;
    let href: URL;
    try { href = new URL(label); } catch { continue; }
    if (!['http:', 'https:'].includes(href.protocol) || href.username || href.password) continue;
    if(message&&cards.size<3)cards.set(href.href,href);
    if (offset > cursor) parts.push(<Fragment key={cursor}>{renderText(text.slice(cursor, offset))}</Fragment>);
    parts.push(<a key={'url-' + offset} href={href.href} target="_blank" rel="noopener noreferrer" dir="ltr"
      className={message?"covo-message-link":"break-all text-[var(--dc-text-link)] underline"}>{label}</a>);
    cursor = offset + label.length;
  }
  if (!parts.length&&!message) return renderText(text);
  if (cursor < text.length) parts.push(<Fragment key={cursor}>{renderText(text.slice(cursor))}</Fragment>);
  if(message)return <><p className="covo-message-body whitespace-pre-wrap break-words">{parts}</p>
    {[...cards].map(([key,href])=><MessageLinkCard key={key} href={href} load={linkCard}/>)}</>;
  return <>{parts}</>;
}
