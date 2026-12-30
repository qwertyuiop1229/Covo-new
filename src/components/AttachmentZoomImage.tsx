import { Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';

type Point = { x: number; y: number };
type Transform = Point & { scale: number };
const origin = { scale: 1, x: 0, y: 0 };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function closePhotoViewer(dialog: HTMLDialogElement | null) {
  if (!dialog?.open || dialog.hasAttribute('data-closing')) return;
  if (dialog.closest('[data-reduce-motion="true"]') || matchMedia('(prefers-reduced-motion: reduce)').matches || !dialog.animate) { dialog.close(); return; }
  dialog.dataset.closing = '';
  const transition = dialog.animate([{ opacity: 1, transform: 'scale(1)' },
    { opacity: 0, transform: 'scale(.985)' }], { duration: 120, easing: 'ease-in', fill: 'forwards' });
  void transition.finished.then(() => {
    if (dialog.open) dialog.close();
  }, () => {
    if (dialog.open) dialog.close();
  }).finally(() => {
    transition.cancel();
    delete dialog.dataset.closing;
  });
}

export function dismissPhotoBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target instanceof Element && event.target.closest('button, a, .covo-image-zoom')) return;
  closePhotoViewer(event.currentTarget);
}

function photoContains(image: HTMLImageElement | null, point: Point) {
  if (!image?.naturalWidth || !image.naturalHeight) return false;
  const rect = image.getBoundingClientRect();
  const fit = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
  return Math.abs(point.x - (rect.left + rect.width / 2)) <= image.naturalWidth * fit / 2
    && Math.abs(point.y - (rect.top + rect.height / 2)) <= image.naturalHeight * fit / 2;
}

export function useImageZoom(
  area: RefObject<HTMLElement | null>,
  image: RefObject<HTMLImageElement | null>,
  source?: string,
  inline = false,
) {
  const current = useRef<Transform>(origin);
  const frame = useRef(0);
  const [display, setDisplay] = useState({ transform: origin, animate: false });

  function commit(value: Transform, animate = false) {
    const viewport = area.current;
    const media = image.current;
    if (!viewport || !media || !media.naturalWidth) return;
    // The visible pixels can occupy only part of the image element with object-fit: contain.
    const fit = Math.min(media.clientWidth / media.naturalWidth, media.clientHeight / media.naturalHeight);
    const maxX = Math.max(0, (media.naturalWidth * fit * value.scale - viewport.clientWidth) / 2);
    const maxY = Math.max(0, (media.naturalHeight * fit * value.scale - viewport.clientHeight) / 2);
    current.current = value.scale <= 1 ? origin : {
      scale: value.scale,
      x: Math.max(-maxX, Math.min(maxX, value.x)),
      y: Math.max(-maxY, Math.min(maxY, value.y)),
    };
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => setDisplay({ transform: current.current, animate }));
  }

  function relative(point: Point) {
    const viewport = area.current;
    if (!viewport) return origin;
    const box = viewport.getBoundingClientRect();
    return {
      x: (point.x - box.left) * viewport.clientWidth / (box.width || 1) - viewport.clientWidth / 2,
      y: (point.y - box.top) * viewport.clientHeight / (box.height || 1) - viewport.clientHeight / 2,
    };
  }

  function zoom(factor: number, from?: Point, to = from, animate = false) {
    const before = current.current;
    const scale = Math.max(1, Math.min(5, before.scale * factor));
    const ratio = scale / before.scale;
    const initial = from ? relative(from) : origin;
    const next = to ? relative(to) : initial;
    commit({ scale, x: next.x + (before.x - initial.x) * ratio,
      y: next.y + (before.y - initial.y) * ratio }, animate);
  }

  useEffect(() => {
    const viewport = area.current;
    const media = image.current;
    if (!source || !viewport || !media) return;
    current.current = origin;
    setDisplay({ transform: origin, animate: false });
    const wheel = (event: WheelEvent) => {
      if (!media.naturalWidth || !event.deltaY || (inline && current.current.scale === 1 && event.deltaY >= 0)) return;
      event.preventDefault();
      event.stopPropagation();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
      zoom(Math.exp(-Math.max(-150, Math.min(150, delta)) / 280), { x: event.clientX, y: event.clientY },
        undefined, true);
    };
    const fit = new ResizeObserver(() => {
      if (current.current.scale > 1) commit(current.current);
    });
    fit.observe(viewport);
    fit.observe(media);
    viewport.addEventListener('wheel', wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame.current);
      viewport.removeEventListener('wheel', wheel);
      fit.disconnect();
    };
  }, [source, inline]);

  return {
    scale: display.transform.scale,
    animate: display.animate,
    style: { transform: `translate(${display.transform.x}px,${display.transform.y}px) scale(${display.transform.scale})` },
    zoom,
    reset: () => commit(origin, true),
    toggle(point: Point) {
      if (current.current.scale > 1) commit(origin, true);
      else zoom(2.25, point, point, true);
    },
  };
}

export function AttachmentZoomImage({ source, name, onError }: { source: string; name: string; onError: () => void }) {
  const area = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const active = useRef(new Map<number, Point>());
  const tap = useRef<{ time: number; point: Point } | undefined>(undefined);
  const start = useRef<{ time: number; point: Point; outside: boolean } | undefined>(undefined);
  const moved = useRef(false);
  const lastTouch = useRef(-Infinity);
  const zoom = useImageZoom(area, image, source);
  const cancel = (id: number) => {
    if (!active.current.delete(id)) return;
    moved.current = true;
    tap.current = undefined;
  };

  return <>
    <div ref={area} className="covo-image-zoom" data-zoomed={zoom.scale > 1 || undefined} data-animate={zoom.animate || undefined}
      onDoubleClick={event => {
        const point = { x: event.clientX, y: event.clientY };
        if (performance.now() - lastTouch.current >= 500 && photoContains(image.current, point)) zoom.toggle(point);
      }}
      onPointerDown={event => {
        if (event.button !== 0 || active.current.size >= 2) return;
        const point = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
        if (event.pointerType === 'touch') lastTouch.current = performance.now();
        if (!active.current.size) {
          start.current = { time: performance.now(), point, outside: !photoContains(image.current, point) };
          moved.current = false;
        } else {
          moved.current = true;
          tap.current = undefined;
        }
        active.current.set(event.pointerId, point);
      }}
      onPointerMove={event => {
        const previous = active.current.get(event.pointerId);
        if (!previous) return;
        const next = { x: event.clientX, y: event.clientY };
        if (start.current && distance(start.current.point, next) > 7) moved.current = true;
        active.current.set(event.pointerId, next);
        const other = [...active.current.entries()].find(([id]) => id !== event.pointerId)?.[1];
        if (other) {
          const before = distance(previous, other);
          if (before > 0) zoom.zoom(distance(next, other) / before, midpoint(previous, other), midpoint(next, other));
        } else if (moved.current) zoom.zoom(1, previous, next);
      }}
      onPointerUp={event => {
        if (!active.current.delete(event.pointerId)) return;
        const point = { x: event.clientX, y: event.clientY };
        const now = performance.now();
        const touch = event.pointerType === 'touch';
        if (touch) lastTouch.current = now;
        if (moved.current || active.current.size || !start.current || distance(start.current.point, point) > 7
          || (touch && now - start.current.time > 300)) {
          tap.current = undefined;
          return;
        }
        const inside = photoContains(image.current, point);
        if (start.current.outside && !inside) {
          closePhotoViewer(event.currentTarget.closest('dialog'));
          return;
        }
        if (!touch || !inside) return;
        const last = tap.current;
        if (last && now - last.time < 325 && distance(last.point, point) < 30) {
          tap.current = undefined;
          zoom.toggle(point);
        } else tap.current = { time: now, point };
      }}
      onPointerCancel={event => cancel(event.pointerId)}
      onLostPointerCapture={event => cancel(event.pointerId)}>
      <img ref={image} src={source} alt={name} draggable={false} referrerPolicy="no-referrer" onError={onError} style={zoom.style} />
    </div>
    <div className="covo-image-zoom-controls" aria-label="拡大率">
      <button type="button" className="covo-icon" aria-label="縮小" disabled={zoom.scale <= 1} onClick={() => zoom.zoom(1 / 1.35, undefined, undefined, true)}><Minus size={17} /></button>
      <button type="button" className="covo-icon" aria-label="拡大率をリセット" onClick={zoom.reset}><RotateCcw size={14} />{Math.round(zoom.scale * 100)}%</button>
      <button type="button" className="covo-icon" aria-label="拡大" disabled={zoom.scale >= 5} onClick={() => zoom.zoom(1.35, undefined, undefined, true)}><Plus size={17} /></button>
    </div>
  </>;
}
