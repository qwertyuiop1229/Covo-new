import {activeTabId,positionFor,rememberPosition} from '../src/utils/desktopSession';
import { ArrowDown, Undo2 } from 'lucide-react';
import { Component, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const buffer = 20;
const estimate = 68;
type Line = { id: string; seq?: number; readSeq?: number; confirmedAt?: number };
// A rendered album covers several message sequences.
const lastSequence = (line: Line) => line.readSeq ?? line.seq ?? 0;
type WindowState = { start: number; end: number; before: number; after: number; head?: string; first?: string };
type Position = { id: string; top: number; scrollTop: number };
type ViewportAnchorProps = {
  head?: string;
  windowStart: number;
  leadingSpace: number;
  notice?: string;
  following: boolean;
  scroll: React.RefObject<HTMLDivElement | null>;
  list: React.RefObject<HTMLDivElement | null>;
  restored(position: Position): void;
  children: ReactNode;
};

class ViewportAnchor extends Component<ViewportAnchorProps> {
  private correctionFrame = 0;
  private position?: Position;

  getSnapshotBeforeUpdate(previous: ViewportAnchorProps) {
    const { head, windowStart, leadingSpace, notice, following, scroll, list } = this.props;
    if (following || !scroll.current || !list.current || (previous.head === head && previous.windowStart === windowStart && previous.leadingSpace === leadingSpace && previous.notice === notice)) return null;
    const bounds = scroll.current.getBoundingClientRect();
    for (const row of list.current.querySelectorAll<HTMLElement>(':scope > [data-chat-row]')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) return { id: row.dataset.chatRow!, top: rect.top - bounds.top };
    }
    return null;
  }

  componentDidUpdate(_previous: ViewportAnchorProps, _state: unknown, snapshot: Pick<Position, 'id' | 'top'> | null) {
    const viewport = this.props.scroll.current;
    if (!snapshot || !viewport) return;
    cancelAnimationFrame(this.correctionFrame);
    const restore = () => {
      const rows = this.props.list.current?.querySelectorAll<HTMLElement>(':scope > [data-chat-row]');
      const row = Array.from(rows ?? []).find(element => element.dataset.chatRow === snapshot.id);
      if (!row) return;
      const top = viewport.getBoundingClientRect().top;
      viewport.scrollTop += (row.getBoundingClientRect().top - top - snapshot.top) / (viewport.currentCSSZoom || 1);
      this.position = { ...snapshot, scrollTop: viewport.scrollTop };
      this.props.restored(this.position);
    };
    restore();
    this.correctionFrame = requestAnimationFrame(() => {
      if (!this.props.following && this.position && Math.abs(viewport.scrollTop - this.position.scrollTop) < 1) restore();
      this.position = undefined;
    });
  }

  componentWillUnmount() { cancelAnimationFrame(this.correctionFrame); }

  render() { return this.props.children; }
}
export type PreviousPage = { cursor: number; load(): Promise<boolean> };
export function leaveTimeline(list:Element|null, direction:1|-1) {
  if(!list || list.closest('[data-reduce-motion="true"]') || matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const animation=list.animate([{transform:'translateY(0)',opacity:1},
    {transform:'translateY('+(-direction*38)+'px)',opacity:.74}],
    {duration:165,easing:'cubic-bezier(.38,0,.48,1)',fill:'forwards'});
  animation.id='covo-depart';
  return animation;
}
export type JumpOrigin = { id:string; top?:number };
export type TimelineHandle = {
  back(from:JumpOrigin):void;
  capture(): JumpOrigin | undefined;
  jump(id: string, remote?: boolean, origin?:JumpOrigin): void;
  latest(): void;
};

function lastRead(key: string, lines: readonly Line[]) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as { ids?: string[]; seq?: number } | string[] | null;
    const ids = Array.isArray(saved) ? saved : saved?.ids;
    const seq = !Array.isArray(saved) && Number.isSafeInteger(saved?.seq) ? saved!.seq! : 0;
    return lines.findLastIndex(line => (lastSequence(line) > 0 && lastSequence(line) <= seq)
      || (Array.isArray(ids) && ids.includes(line.id)));
  } catch { /* Storage can be disabled in private browsing. */ }
  return -1;
}

// Only read positions are persisted. Row heights and decrypted content stay in memory.
export function ChatTimeline<T extends Line>({ lines, own, initialReadThrough, onVisible, onReadReceipts, roomKey, handle, render, scroll, prefix, older, historyComplete }: {
  initialReadThrough?: number;
  older?: PreviousPage;
  historyComplete?: boolean;
  onVisible?:(lines:T[])=>void;
  onReadReceipts?:(lines:T[])=>void;
  lines: readonly T[]; own(line: T): boolean; roomKey: string; prefix: string;
  handle: React.RefObject<TimelineHandle | null>; scroll: React.RefObject<HTMLDivElement | null>;
  render(line: T, index: number): ReactNode;
}) {
  const key = 'covo.read.v1.' + roomKey;
  const [positionKey]=useState(()=>activeTabId()+'/'+key);
  const [initial] = useState(() => {
    const local = roomKey ? lastRead(key, lines) : -1;
    const confirmed = initialReadThrough === undefined ? -1
      : lines.findLastIndex(line => lastSequence(line) > 0 && lastSequence(line) <= initialReadThrough);
    const seen = Math.max(local, confirmed);
    const first = lines.findIndex((line, i) => i > seen && !own(line) &&
      (initialReadThrough === undefined ? local >= 0 : lastSequence(line) > initialReadThrough));
    const saved=positionFor(positionKey);
    const restored=saved?lines.findIndex(line=>line.id===saved.id):-1;
    return { seen, first, start:restored>=0?restored:first, offset:restored>=0?saved?.top:undefined };
  });
  const offset=useRef(initial.offset);
  const root = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [marker, setMarker] = useState<string | undefined>(lines[initial.first]?.id);
  const seenId = useRef(lines[initial.seen]?.id);
  const seenIndex = useRef(initial.seen);
  const [away, setAway] = useState(false);
  const follow = useRef(initial.start < 0);
  const previous = useRef(lines);
  const centered = useRef<string|undefined>(undefined);
  const latest=useRef<(()=>void)|undefined>(undefined);
  const departure = useRef<Animation|undefined>(undefined);
  useLayoutEffect(()=>()=>departure.current?.cancel(),[]);
  const anchor = useRef<Position | undefined>(undefined);
  const [origin,setOrigin]=useState<JumpOrigin>();
  const target = useRef<{ id?: string; origin?:JumpOrigin; restoreTop?: number; focus?: boolean; measured?: boolean; direction?: number; motion?: { start:number; from:number; duration:number } } | null>({ id: lines[initial.start]?.id });
  const paging = useRef<{ movingUp: boolean; top: number; edge?: PreviousPage['cursor']; attempted: boolean; pending: boolean }>({ movingUp: false, top: 0, attempted: false, pending: false });
  const [failed, setFailed] = useState<PreviousPage['cursor']>();
  const [windowRange, setRange] = useState<WindowState>(() => {
    const index = initial.start < 0 ? lines.length : initial.start;
    const start = Math.max(0, index - buffer - 10);
    const end = Math.min(lines.length, index + buffer + 12);
    return { start, end, before: start * estimate, after: (lines.length - end) * estimate, head: lines[0]?.id, first: lines[start]?.id };
  });
  // Keep the existing visible rows mounted on the commit that prepends a page.
  // A search can also fill a gap in the middle of the virtual window.
  // Keep the visible anchor mounted even when the head did not change.
  let rebased = windowRange.head !== lines[0]?.id && windowRange.first
    ? lines.findIndex(line => line.id === windowRange.first) : -1;
  if(!target.current && lines!==previous.current && anchor.current){
    const id=anchor.current.id;
    const from=previous.current.findIndex(line=>line.id===id);
    const to=lines.findIndex(line=>line.id===id);
    if(from>=windowRange.start && from<windowRange.end && to>=0 && to!==from)
      rebased=Math.max(0,windowRange.start+to-from);
  }
  const shift = rebased < 0 ? 0 : rebased - windowRange.start;
  const start = shift ? rebased : windowRange.start;
  const end = shift ? Math.min(lines.length, windowRange.end + shift) : windowRange.end;
  const range = shift ? { start, end, before: Math.max(0, windowRange.before + (start - windowRange.start) * estimate), after: windowRange.after } : windowRange;
  async function loadOlder(force = false) {
    const request = paging.current;
    if (!older || request.pending || document.hidden || !navigator.onLine || (!force && request.attempted)) return;
    request.pending = true;
    request.attempted = true;
    if (force) setFailed(undefined);
    let ok = false;
    try { ok = await older.load(); }
    catch { /* The cursor stays available for a retry. */ }
    finally { request.pending = false; }
    if (!ok && request.edge === older.cursor) setFailed(older.cursor);
    // A committed page can arrive before the promise resolves.
    scroll.current?.dispatchEvent(new Event('covo-history-ready'));
  }
  useLayoutEffect(() => {
    const list = root.current;
    const viewport = scroll.current ?? list?.closest<HTMLElement>('.covo-history');
    if (!viewport || !list) return;
    const resuming=viewport.dataset.resumeTop!==undefined;
    const resume=resuming?positionFor(positionKey):undefined;
    if(resume&&lines.some(line=>line.id===resume.id)){
      // A seek can replace hundreds of rows with a short authorized window.
      // Restore by identity, before the browser clamps the old scrollTop.
      delete viewport.dataset.resumeTop;
      centered.current=undefined;
      follow.current=false;
      target.current={id:resume.id,measured:true};
      offset.current=resume.top;
      anchor.current=undefined;
    }else if(resuming){
      const top=Number(viewport.dataset.resumeTop);
      delete viewport.dataset.resumeTop;
      if(Number.isFinite(top)&&top>=0){
        viewport.scrollTop=top;
        paging.current.top=top;
      }
    }
    if (paging.current.edge !== older?.cursor) {
      paging.current.edge = older?.cursor;
      paging.current.attempted = false;
      if (failed !== undefined) setFailed(undefined);
    }
    const old = previous.current;
    previous.current = lines;
    const tail = lines.at(-1);
    const added = tail && old.at(-1)?.id !== tail.id && !old.some((item) => item.id === tail.id);
    if(added&&follow.current)centered.current=undefined;
    if (added && ((follow.current && !document.hidden && document.hasFocus()) || (!resuming && own(tail)))) target.current = {};
    if (marker && !lines.some((line) => line.id === marker)) {
      const index = old.findIndex((line) => line.id === marker);
      setMarker(lines.find((line, i) => i >= index && !own(line))?.id);
    } else if (added && (!follow.current || document.hidden || !document.hasFocus()) && !marker) {
      const previousTail = lines.findIndex((item) => item.id === old.at(-1)?.id);
      const first = lines.find((line, i) => i > previousTail && !own(line));
      if (first) {
        setMarker(first.id);
        if ((document.hidden || !document.hasFocus()) && follow.current) {
          follow.current = false;
          target.current = { id: first.id };
        }
      }
    }
    if (seenId.current) {
      const index = lines.findIndex((line) => line.id === seenId.current);
      seenIndex.current = index >= 0 ? index : lastRead(key, lines);
    }
    const rows = Array.from(list.querySelectorAll<HTMLElement>(':scope > [data-chat-row]'));
    const top = () => viewport.getBoundingClientRect().top;
    const scale = () => viewport.currentCSSZoom || viewport.getBoundingClientRect().height / Math.max(1, viewport.offsetHeight) || 1;
    function centeredTop(row:HTMLElement) {
      // Measure in the scrolling element's own coordinates, including iPad
      // viewport changes and CSS zoom. Exclude the date/unread separators.
      const rect=(row.querySelector('article.covo-message')??row).getBoundingClientRect();
      const zoom=scale();
      const y=viewport!.scrollTop+(rect.top-top())/zoom-viewport!.clientTop;
      const offset=Math.max(0,(viewport!.clientHeight-rect.height/zoom)/2);
      return Math.max(0,Math.min(viewport!.scrollHeight-viewport!.clientHeight,y-offset));
    }
    function keepAnchor() {
      if(centered.current){
        const row=rows.find(item=>item.dataset.chatRow===centered.current);
        if(row){viewport!.scrollTop=centeredTop(row);return}
        centered.current=undefined;
      }
      const saved = anchor.current;
      const row = rows.find(item => item.dataset.chatRow === saved?.id);
      if (!saved || !row) return;
      const moved = paging.current.top - saved.scrollTop;
      const correction = (row.getBoundingClientRect().top - top() - saved.top) / scale() + moved;
      if (Math.abs(correction) >= .5) {
        viewport!.scrollTop += correction;
        saved.scrollTop=paging.current.top=viewport!.scrollTop;
        saved.top=row.getBoundingClientRect().top-top();
      }
    }
    const height = (idx: number) => heights.current.get(lines[idx]?.id) ?? estimate;
    const offsets = [0];
    function measure() {
      const zoom = scale();
      for (const row of rows) heights.current.set(row.dataset.chatRow!, row.getBoundingClientRect().height / zoom);
      for (let i = 0; i < lines.length; i++) offsets[i + 1] = offsets[i] + height(i);
    }
    function move(start: number, end: number, force = false) {
      const next = { start, end, before: offsets[start], after: offsets[lines.length] - offsets[end], head: lines[0]?.id, first: lines[start]?.id };
      if (force || windowRange.head !== next.head || start !== range.start || end !== range.end || next.before !== range.before || next.after !== range.after) setRange(next);
    }
    function center(index: number, force = false) {
      move(Math.max(0, index - buffer - 8), Math.min(lines.length, index + buffer + 12), force);
    }
    function remember(index: number) {
      if (!roomKey || document.hidden || index <= seenIndex.current || !lines[index]) return;
      seenIndex.current = index;
      seenId.current = lines[index].id;
      try {
        // A short chain keeps the position usable after a retraction.
        const recent = lines.slice(Math.max(0, index - 4), index + 1).reverse();
        const seq = Math.max(...recent.map(lastSequence));
        localStorage.setItem(key, JSON.stringify({ ids: recent.map(line => line.id), seq: seq || undefined }));
      } catch { /* Session-only position. */ }
    }
    let warmTimer:number|undefined;
    function cancelWarm() { window.clearTimeout(warmTimer); warmTimer=undefined; }
    function warmNearby(first:number,last:number) {
      cancelWarm();
      warmTimer=window.setTimeout(async()=>{
        const connection=(navigator as Navigator & {connection?:{saveData?:boolean;effectiveType?:string}}).connection;
        if(document.hidden || !navigator.onLine || connection?.saveData || /2g/.test(connection?.effectiveType??''))return;
        const pass=warmTimer;
        const candidates=rows.flatMap(row=>{
          const i=Number(row.dataset.index);
          const distance=Math.max(first-i,i-last);
          if(distance<=0||distance>buffer)return [];
          return Array.from(row.querySelectorAll<HTMLElement>('[data-warm-bytes]'),tile=>({tile,distance}));
        }).sort((a,b)=>a.distance-b.distance);
        let budget=4*1024*1024;
        for(const {tile} of candidates.slice(0,8)){
          if(pass!==warmTimer||!tile.isConnected||document.hidden||!navigator.onLine)return;
          const bytes=Number(tile.dataset.warmBytes);
          if(bytes>budget)continue;
          const task:{work?:Promise<void>}={};
          tile.dispatchEvent(new CustomEvent('covo-warm',{detail:task}));
          if(task.work){budget-=bytes;await task.work;}
        }
      },400);
    }
    function update() {
      cancelWarm();
      if (target.current || !viewport!.clientHeight || document.hidden) return;
      const boxTop = top();
      const zoom = scale();
      const bottom = boxTop + viewport!.clientHeight * zoom;
      const gap = viewport!.scrollHeight - viewport!.scrollTop - viewport!.clientHeight;
      setAway(!follow.current && gap > 70);
      const visible:T[]=[];
      const receiptRows:T[]=[];
      const now=Date.now();
      const scope=viewport!.getRootNode() as Document|ShadowRoot;
      const unobstructed=!document.hidden && document.hasFocus()
        && !scope.querySelector('dialog[open], [role="dialog"][aria-modal="true"]');
      let first = -1, last = -1, read = -1, visiblePixels = 0;
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= boxTop || rect.top >= bottom) continue;
        visiblePixels += rect.height / zoom;
        const index = Number(row.dataset.index);
        if (first < 0) {
          first = index;
          anchor.current = { id: row.dataset.chatRow!, top: rect.top - boxTop, scrollTop: viewport!.scrollTop };
          rememberPosition(positionKey,follow.current ? undefined : {id:anchor.current.id,top:anchor.current.top/zoom});
        }
        last = index;
        if (unobstructed && rect.bottom <= bottom + 1 &&
            rect.bottom-Math.max(boxTop,rect.top)>=Math.min(32,rect.height)) {
          read = index;
          const line=lines[index];
          if ((onReadReceipts || onVisible && line?.confirmedAt && Math.abs(now-line.confirmedAt)<30000 && !own(line)) && line) {
            const y=(Math.max(boxTop,rect.top)+Math.min(bottom,rect.bottom))/2;
            if (row.contains(scope.elementFromPoint(rect.left+rect.width/2,y))) {
              receiptRows.push(line);
              if (line.confirmedAt && Math.abs(now-line.confirmedAt)<30000 && !own(line)) visible.push(line);
            }
          }
        }
      }
      const height = viewport!.clientHeight;
      const lookAhead = Math.min(height * 1.75, Math.max(height * .65, visiblePixels * 1.25));
      if (older && (paging.current.movingUp || viewport!.scrollTop < 2) && viewport!.scrollTop <= lookAhead) void loadOlder();
      if(visible.length)onVisible?.(visible);
      if(unobstructed)onReadReceipts?.(receiptRows);
      if(read>=0){
        const row=rows[read-range.start];
        const rect=row?.getBoundingClientRect();
        if(rect && row.contains(scope.elementFromPoint(rect.left+rect.width/2,(Math.max(boxTop,rect.top)+rect.bottom)/2)))remember(read);
      }
      if (first < 0) {
        // Dragging the scrollbar can land directly in an unmounted portion.
        const y = (boxTop - list!.getBoundingClientRect().top) / zoom;
        if (y >= offsets[lines.length] || y + viewport!.clientHeight < 0) return;
        anchor.current = undefined;
        const index = offsets.findIndex((value) => value > y);
        center(Math.max(0, index < 0 ? lines.length - 1 : index - 1));
      } else {
        warmNearby(first,last);
        const start = Math.max(0, first - buffer), end = follow.current ? lines.length : Math.min(lines.length, last + buffer + 1);
        if (windowRange.head !== lines[0]?.id || Math.abs(start - range.start) >= 4 || Math.abs(end - range.end) >= 4 || end > range.end || start < range.start) move(start, end);
      }
    }
    measure();
    if (!target.current && range.start >= lines.length) target.current = {};
    const destination = target.current;
    let animationFrame=0;
    const capture=():JumpOrigin|undefined=>{
      const row=rows.find(item=>item.getBoundingClientRect().bottom>top());
      if(!row?.dataset.chatRow)return;
      return {id:row.dataset.chatRow,top:(row.getBoundingClientRect().top-top())/scale()};
    };
    const go = (id?: string, remote=false, restoreTop?:number, from?:JumpOrigin) => {
      const index = id ? lines.findIndex((line) => line.id === id) : lines.length;
      if (index < 0) return;
      cancelAnimationFrame(animationFrame);
      departure.current?.cancel();
      centered.current=undefined;
      const mounted=id?rows.some(item=>item.dataset.chatRow===id):range.end===lines.length;
      const direction=mounted?0:index<range.start?-1:1;
      paging.current.movingUp=false;
      follow.current=false;
      target.current = { id, origin:from, restoreTop, focus: true, direction:remote?-1:direction };
      if(mounted)move(range.start,range.end,true);
      else center(index, true);
    };
    latest.current=()=>go();
    handle.current = { capture, jump:(id,remote=false,from=capture())=>{
      if(!lines.some(line=>line.id===id))return;
      go(id,remote,undefined,from);
    }, back:from=>{
      setOrigin(undefined);
      go(from.id,false,from.top);
    }, latest: () => {
      setOrigin(undefined);
      viewport.dispatchEvent(new Event('covo-latest'));
      if(range.end===lines.length){go();return}
      departure.current?.cancel();
      const travel=departure.current=leaveTimeline(list,1);
      if(!travel){go();return}
      void travel.finished.then(()=>{
        travel.cancel();
        if(departure.current===travel&&list.isConnected)latest.current?.();
      },()=>{});
    } };
    if (destination) {
      const index = destination.id ? lines.findIndex((line) => line.id === destination.id) : lines.length;
      const row = rows.find((item) => item.dataset.chatRow === destination.id);
      if ((index >= 0 && index < lines.length && !row) || (index === lines.length && range.end !== lines.length)) {
        center(index);
        return;
      }
      if (row && !destination.focus && !destination.measured) {
        target.current = { ...destination, measured: true };
        center(index, true);
        return;
      }
      if(destination.id&&index<0){
        target.current=null;
        keepAnchor();
      }else if(destination.focus){
        const height=viewport.clientHeight;
        const max=Math.max(0,viewport.scrollHeight-height);
        const clamp=(y:number)=>Math.max(0,Math.min(max,y));
        const goalTop=()=>!row?Math.max(0,viewport.scrollHeight-viewport.clientHeight)
          :destination.restoreTop===undefined?centeredTop(row)
          :clamp(viewport.scrollTop+(row.getBoundingClientRect().top-top())/scale()-destination.restoreTop);
        const end=goalTop();
        const reduced=list.closest('[data-reduce-motion="true"]')||matchMedia('(prefers-reduced-motion: reduce)').matches;
        if(!destination.motion&&!reduced){
          const offset=destination.direction?destination.direction*Math.min(156,height*.25):0;
          const from=offset?clamp(end-offset):viewport.scrollTop;
          if(Math.abs(from-end)>2){
            viewport.scrollTop=from;
            destination.motion={from,start:performance.now(),duration:offset?315:Math.min(410,230+Math.abs(end-from)*.21)};
          }
        }
        const motion=destination.motion;
        if(motion&&!reduced&&performance.now()-motion.start<motion.duration){
          const cancel=()=>{
            cancelAnimationFrame(animationFrame);
            target.current=null;
            anchor.current=undefined;
            paging.current.top=viewport.scrollTop;
            move(range.start,range.end,true);
          };
          const step=(now:number)=>{
            if(target.current!==destination)return;
            const t=Math.max(0,Math.min(1,(now-motion.start)/motion.duration));
            const goal=goalTop();
            const progress=t*t*(3-2*t);
            viewport.scrollTop=motion.from+(goal-motion.from)*progress;
            if(t<1)animationFrame=requestAnimationFrame(step);
            else move(range.start,range.end,true);
          };
          animationFrame=requestAnimationFrame(step);
          viewport.addEventListener('wheel',cancel,{passive:true});
          viewport.addEventListener('pointerdown',cancel);
          return ()=>{
            cancelAnimationFrame(animationFrame);
            viewport.removeEventListener('wheel',cancel);
            viewport.removeEventListener('pointerdown',cancel);
          };
        }
        viewport.scrollTop=end;
        if(destination.origin)setOrigin(destination.origin);
        centered.current=destination.restoreTop===undefined?destination.id:undefined;
      }
      target.current = null;
      follow.current = !row||!!destination.focus&&viewport.scrollHeight-viewport.clientHeight-viewport.scrollTop<4;
      if (row) {
        if(!destination.focus)viewport.scrollTop += (row.getBoundingClientRect().top - top()) / scale() - (offset.current ?? 10);
        offset.current=undefined;
        if (destination.focus && destination.restoreTop===undefined) {
          row.querySelector<HTMLElement>('article.covo-message, [data-chat-message], [tabindex="-1"]')?.focus({ preventScroll: true });
          const reduced = !!list.closest('[data-reduce-motion="true"]') || matchMedia('(prefers-reduced-motion: reduce)').matches;
          const bubble = (list.closest('[data-bubbles]') && row.querySelector<HTMLElement>('.covo-receipted-content [data-id]'))
            || row.querySelector<HTMLElement>('article.covo-message');
          if (bubble) {
            bubble.getAnimations().filter(animation => animation.id === 'covo-bubble-jump').forEach(animation => animation.cancel());
            const frames = reduced
              ? [{ filter: 'brightness(1.22)' }, { filter: 'brightness(1.22)' }]
              : [0, -7, 6, -4, 3, 0].map(x => ({ transform: 'translateX(' + x + 'px)' }));
            const message=bubble.closest<HTMLElement>('article.covo-message');
            message?.setAttribute('data-bubble-jump','');
            const animation=bubble.animate(frames, { duration: 1000, easing: 'ease-out' });
            animation.id = 'covo-bubble-jump';
            const clearHighlight=()=>{
              if(!bubble.getAnimations().some(item=>item!==animation&&item.id==='covo-bubble-jump'))message?.removeAttribute('data-bubble-jump');
            };
            animation.finished.then(clearHighlight,clearHighlight);
          } else if (!reduced)
            row.animate([{ backgroundColor: 'rgba(120,151,235,.28)' }, { backgroundColor: 'transparent' }], { duration: 1150 });
        }
      } else if(!destination.id) {
        viewport.scrollTop = viewport.scrollHeight;

      }
    } else if (follow.current && !centered.current && range.end === lines.length) viewport.scrollTop = viewport.scrollHeight;
    else keepAnchor();
    paging.current.top = viewport.scrollTop;
    let frame = 0;
    function schedule() {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
    }
    if (shift !== 0) { move(range.start,range.end,true); schedule(); }
    else update();
    function scrolled() {
      if (viewport!.scrollTop !== paging.current.top) {
        centered.current=undefined;
        departure.current?.cancel();
        paging.current.movingUp = viewport!.scrollTop < paging.current.top;
        paging.current.top = viewport!.scrollTop;
        follow.current = viewport!.scrollHeight - viewport!.clientHeight - viewport!.scrollTop < 4;
      }
      schedule();
    }
    function wheel(event: WheelEvent) {
      if (event.deltaY < 0) { paging.current.movingUp = true; schedule(); }
    }
    const observer = new ResizeObserver(() => {
      measure();
      if (!target.current && Math.abs(viewport.scrollTop - paging.current.top) < 1) {
        if (follow.current&&!centered.current) viewport.scrollTop = viewport.scrollHeight;
        else keepAnchor();
        paging.current.top = viewport.scrollTop;
      }
      schedule();
    });
    observer.observe(viewport);
    observer.observe(list);
    viewport.addEventListener('scroll', scrolled, { passive: true });
    if (older) {
      viewport.addEventListener('wheel', wheel, { passive: true });
      viewport.addEventListener('covo-history-ready', schedule);
      window.addEventListener('online', schedule);
    }
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('focus',schedule);
    document.addEventListener('close',schedule,true);
    return () => {
      observer.disconnect();
      cancelWarm();
      cancelAnimationFrame(frame);
      viewport.removeEventListener('scroll', scrolled);
      viewport.removeEventListener('wheel', wheel);
      viewport.removeEventListener('covo-history-ready', schedule);
      window.removeEventListener('online', schedule);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('focus',schedule);
      document.removeEventListener('close',schedule,true);
      handle.current = null;
    };
  }, [lines, windowRange, marker, roomKey, key, scroll, handle, own, onVisible, onReadReceipts, older, failed]);
  return <ViewportAnchor head={lines[0]?.id} windowStart={range.start} leadingSpace={range.before} notice={older && failed === older.cursor ? 'retry' : historyComplete && !older ? 'start' : undefined} following={follow.current || !!target.current}
    scroll={scroll} list={root} restored={position=>{anchor.current=position;paging.current.top=position.scrollTop}}>
    {historyComplete && !older && <p className="covo-history-start">これより前のメッセージはありません</p>}
    {older && failed === older.cursor && <button type="button" className="covo-load-older" onClick={() => void loadOlder(true)}>過去のメッセージの読み込みを再試行</button>}
    <div ref={root} id={prefix + 'timeline'} className="covo-timeline" style={{ paddingTop: range.before, paddingBottom: range.after }}>
      {lines.slice(range.start, range.end).map((line, i) => (
        <div data-chat-row={line.id} data-index={range.start + i} key={line.id}>
          {marker === line.id && <div className="covo-unread" role="separator" aria-label="新規メッセージ"><span>新規メッセージ</span></div>}
          {render(line, range.start + i)}
        </div>
      ))}
    </div>
    {origin&&lines.some(line=>line.id===origin.id)&&<button type="button" className="covo-jump-back"
      aria-controls={prefix+'timeline'} onClick={()=>{
        scroll.current?.focus({preventScroll:true});
        handle.current?.back(origin);
      }}><Undo2 size={16} aria-hidden="true"/>{origin.top===undefined?'元のメッセージに戻る':'元のスクロール位置に戻る'}</button>}
    <button type="button" aria-label="最新のメッセージへ" className="covo-jump" hidden={!away}
      aria-controls={prefix + 'timeline'} onClick={() => { scroll.current?.focus({preventScroll:true}); handle.current?.latest(); }}>
      <ArrowDown size={21} strokeWidth={2.4} aria-hidden="true" />
    </button>
  </ViewportAnchor>;
}
