import {useLayoutEffect, useRef, type PointerEvent, type RefObject} from 'react';

export function ThreadScrollbar({viewport, hasTimeline}: {
  viewport: RefObject<HTMLDivElement | null>;
  hasTimeline: boolean;
}) {
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const drag = useRef<{pointer: number; y: number; top: number} | null>(null);

  useLayoutEffect(() => {
    const scroll = viewport.current;
    const rail = track.current;
    const handle = thumb.current;
    if (!scroll || !rail || !handle) return;

    let frame = 0;
    const update = () => {
      frame = 0;
      const height = rail.clientHeight;
      const maxScroll = scroll.scrollHeight - scroll.clientHeight;
      handle.hidden = maxScroll <= 1 || height <= 28;
      if (handle.hidden) return;
      const size = Math.max(28, height * scroll.clientHeight / scroll.scrollHeight);
      const progress = Math.max(0, Math.min(1, scroll.scrollTop / maxScroll));
      handle.style.height = size + 'px';
      handle.style.transform = 'translateY(' + (height - size) * progress + 'px)';
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    const timeline = scroll.querySelector('.covo-timeline');
    if (timeline) observer.observe(timeline);
    scroll.addEventListener('scroll', schedule, {passive: true});
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scroll.removeEventListener('scroll', schedule);
    };
  }, [viewport, hasTimeline]);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!viewport.current || drag.current || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    drag.current = {pointer: event.pointerId, y: event.clientY, top: viewport.current.scrollTop};
    handle.dataset.dragging = '';
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    const scroll = viewport.current;
    if (active?.pointer !== event.pointerId || !scroll || !track.current) return;
    const travel = track.current.getBoundingClientRect().height - event.currentTarget.getBoundingClientRect().height;
    if (travel <= 0) return;
    scroll.scrollTop = active.top + (event.clientY - active.y) / travel * (scroll.scrollHeight - scroll.clientHeight);
  };
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    delete event.currentTarget.dataset.dragging;
  };

  return <div className="covo-thread-scrollbar" ref={track} aria-hidden="true">
    <div className="covo-thread-scrollbar-thumb" ref={thumb} hidden onPointerDown={start} onPointerMove={move}
      onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}/>
  </div>;
}
