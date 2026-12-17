import { Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

type Point = { x: number; y: number };
const origin = { scale: 1, x: 0, y: 0 };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function closePhotoViewer(dialog: HTMLDialogElement | null) {
  if (!dialog?.open || dialog.hasAttribute('data-closing')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !dialog.animate) { dialog.close(); return; }
  dialog.dataset.closing = '';
  const transition = dialog.animate([{ opacity: 1, transform: 'scale(1)' },
    { opacity: 0, transform: 'scale(.985)' }], { duration: 120, easing: 'ease-in', fill: 'forwards' });
  void transition.finished.then(() => {
    if (dialog.open) dialog.close();
  }).catch(() => undefined);
}

export function AttachmentZoomImage({ source, name, onError }: { source: string; name: string; onError: () => void }) {
  const area = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const tap = useRef<{ time: number; point: Point } | undefined>(undefined);
  const start = useRef<Point | undefined>(undefined);
  const moved = useRef(false);
  const lastTouch = useRef(-Infinity);
  const [transform, update] = useState(origin);
  const [animate, setAnimate] = useState(false);

  function zoom(factor: number, anchor?: Point) {
    update(current => {
      const scale = Math.max(1, Math.min(5, current.scale * factor));
      if (scale === 1) return origin;
      const ratio = scale / current.scale;
      const box = area.current?.getBoundingClientRect();
      const x = anchor && box ? anchor.x - box.left - box.width / 2 : 0;
      const y = anchor && box ? anchor.y - box.top - box.height / 2 : 0;
      return bounded({ scale, x: current.x * ratio + x * (1 - ratio), y: current.y * ratio + y * (1 - ratio) });
    });
  }

  function bounded(value: typeof origin) {
    const viewport = area.current;
    const media = image.current;
    if (!viewport || !media) return value;
    const maxX = Math.max(0, (media.clientWidth * value.scale - viewport.clientWidth) / 2);
    const maxY = Math.max(0, (media.clientHeight * value.scale - viewport.clientHeight) / 2);
    return { scale: value.scale, x: Math.max(-maxX, Math.min(maxX, value.x)), y: Math.max(-maxY, Math.min(maxY, value.y)) };
  }

  function toggle(point: Point) {
    setAnimate(true);
    if (transform.scale > 1) update(origin);
    else zoom(2, point);
  }

  useEffect(() => {
    const viewport = area.current;
    if (!viewport) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      setAnimate(true);
      zoom(Math.exp(-Math.max(-150, Math.min(150, event.deltaY)) / 330), { x: event.clientX, y: event.clientY });
    };
    viewport.addEventListener('wheel', wheel, { passive: false });
    const fit = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      setAnimate(false);
      update(current => current.scale === 1 ? current : bounded(current));
    }) : undefined;
    fit?.observe(viewport);
    return () => { viewport.removeEventListener('wheel', wheel); fit?.disconnect(); };
  }, []);

  return <>
    <div ref={area} className="covo-image-zoom" data-zoomed={transform.scale > 1 || undefined} data-animate={animate || undefined}
      onDoubleClick={event => { if (performance.now() - lastTouch.current < 500) return;
        toggle({ x: event.clientX, y: event.clientY }); }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        const point = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
        if (!pointers.current.size) { start.current = point; moved.current = false; }
        else { moved.current = true; tap.current = undefined; }
        pointers.current.set(event.pointerId, point);
      }}
      onPointerMove={event => {
        const previous = pointers.current.get(event.pointerId);
        if (!previous) return;
        const next = { x: event.clientX, y: event.clientY };
        if (start.current && distance(start.current, next) > 8) moved.current = true;
        pointers.current.set(event.pointerId, next);
        const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
        if (other) {
          setAnimate(false);
          const before = distance(previous, other);
          if (before > 0) zoom(distance(next, other) / before, { x: (next.x + other.x) / 2, y: (next.y + other.y) / 2 });
        } else if (transform.scale > 1) {
          setAnimate(false);
          update(current => bounded({ ...current, x: current.x + next.x - previous.x, y: current.y + next.y - previous.y }));
        }
      }}
      onPointerUp={event => {
        pointers.current.delete(event.pointerId);
        if (event.pointerType === 'touch') lastTouch.current = performance.now();
        if (event.pointerType !== 'touch' || moved.current || pointers.current.size) return;
        const point = { x: event.clientX, y: event.clientY };
        const last = tap.current;
        if (last && performance.now() - last.time < 325 && distance(last.point, point) < 30) {
          tap.current = undefined;
          toggle(point);
        } else tap.current = { time: performance.now(), point };
      }}
      onPointerCancel={event => { pointers.current.delete(event.pointerId); tap.current = undefined; }}>
      <img ref={image} src={source} alt={name} draggable={false} onError={onError}
        style={{ transform: `translate(${transform.x}px,${transform.y}px) scale(${transform.scale})` }} />
    </div>
    <div className="covo-image-zoom-controls" aria-label="拡大率">
      <button type="button" className="covo-icon" aria-label="縮小" disabled={transform.scale <= 1} onClick={() => { setAnimate(true); zoom(1 / 1.35); }}><Minus size={17} /></button>
      <button type="button" className="covo-icon" aria-label="拡大率をリセット" onClick={() => { setAnimate(true); update(origin); }}><RotateCcw size={14} />{Math.round(transform.scale * 100)}%</button>
      <button type="button" className="covo-icon" aria-label="拡大" disabled={transform.scale >= 5} onClick={() => { setAnimate(true); zoom(1.35); }}><Plus size={17} /></button>
    </div>
  </>;
}
