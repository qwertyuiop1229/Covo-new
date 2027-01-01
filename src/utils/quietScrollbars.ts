let registered = false;

export function attachQuietScrollbars(root: Document | ShadowRoot) {
  if (!registered) {
    registered = true;
    try { CSS.registerProperty({ name: '--covo-scrollbar-visibility', syntax: '<percentage>', inherits: true, initialValue: '0%' }); }
    catch { /* CSS also declares the property for ordinary document styles. */ }
  }
  const timers = new Map<HTMLElement, number>();
  let hovered: HTMLElement | undefined;
  const controller = new AbortController();
  const options = { capture: true, passive: true, signal: controller.signal };

  const reveal = (element: HTMLElement) => {
    clearTimeout(timers.get(element));
    element.dataset.scrollbarActive = '';
    timers.set(element, window.setTimeout(() => {
      timers.delete(element);
      if (hovered !== element) delete element.dataset.scrollbarActive;
    }, 740));
  };
  const leave = () => {
    if (hovered && !timers.has(hovered)) delete hovered.dataset.scrollbarActive;
    hovered = undefined;
  };
  // Restoring a retained log also emits scroll events. Only reveal on user input.
  let inputAt=-Infinity;
  const intent=()=>{inputAt=performance.now()};
  for(const type of ['wheel','touchmove','pointerdown','keydown'])root.addEventListener(type,intent,options);
  const scroll = (event: Event) => {
    if(performance.now()-inputAt>700)return;
    if (event.target instanceof HTMLElement && event.target.getRootNode() === root) reveal(event.target);
  };
  const pointer = (event: Event) => {
    if (!(event instanceof PointerEvent) || event.pointerType !== 'mouse' || event.buttons) return;
    for (const element of event.composedPath()) {
      if (!(element instanceof HTMLElement) || element.getRootNode() !== root) continue;
      const bounds = element.getBoundingClientRect();
      const vertical = event.clientX >= bounds.right - 10 && event.clientX <= bounds.right + 1 && element.scrollHeight > element.clientHeight + 1;
      const horizontal = event.clientY >= bounds.bottom - 10 && event.clientY <= bounds.bottom + 1 && element.scrollWidth > element.clientWidth + 1;
      if (!vertical && !horizontal) continue;
      const style = getComputedStyle(element);
      if (style.scrollbarWidth === 'none' || !/auto|scroll|overlay/.test(vertical ? style.overflowY : style.overflowX)) continue;
      if (hovered !== element) {
        leave();
        hovered = element;
        reveal(element);
      }
      return;
    }
    leave();
  };

  root.addEventListener('scroll', scroll, options);
  root.addEventListener('pointermove', pointer, options);
  root.addEventListener('pointerout', event => {
    if (!(event as PointerEvent).relatedTarget) leave();
  }, options);
  window.addEventListener('blur', leave, { signal: controller.signal });
  return () => {
    controller.abort();
    if (hovered) delete hovered.dataset.scrollbarActive;
    for (const [element, timer] of timers) {
      clearTimeout(timer);
      delete element.dataset.scrollbarActive;
    }
    timers.clear();
  };
}
