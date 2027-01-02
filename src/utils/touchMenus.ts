export const touchContextEvents = new WeakSet<Event>();

type Hold = { target: Element; id: number; x: number; y: number; opened: boolean };
let users = 0;
let detach: (() => void) | undefined;

export function attachTouchMenus() {
  if (++users === 1) detach = listenForHolds();
  return () => {
    if (--users === 0) {
      detach?.();
      detach = undefined;
    }
  };
}

function listenForHolds() {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const selector = '[data-hold-menu],article.covo-message';
  const skip = 'input,textarea,select,a,[contenteditable=true],audio,video,canvas,dialog,[role=menu],.covo-secure-actions';
  let timer: number | undefined;
  let hold: Hold | undefined;
  const stopTimer = () => { window.clearTimeout(timer); timer = undefined; };
  const clear = () => { stopTimer(); hold = undefined; };
  const openHold = (next: Hold) => {
    stopTimer();
    const { target, x, y } = next;
    const bounds = target.getBoundingClientRect();
    if (!target.isConnected || x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) {
      clear();
      return;
    }
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 });
    touchContextEvents.add(menu);
    next.opened = true;
    target.dispatchEvent(menu);
  };

  window.addEventListener('pointerdown', event => {
    clear();
    const origin = event.composedPath()[0];
    if (!event.isPrimary || event.pointerType !== 'touch' || !(origin instanceof Element)) return;
    const file=origin.closest('.cf-file,.covo-preview-frame');
    if(origin.closest(skip)&&!(file&&origin.matches('audio,video,canvas')))return;
    const target = origin.closest(selector);
    const button = origin.closest('button');
    if (!target || (button && button !== target && !file && !button.matches('.covo-directory-row'))) return;
    const next: Hold = { target, id: event.pointerId, x: event.clientX, y: event.clientY, opened: false };
    hold = next;
    timer = window.setTimeout(() => openHold(next), 480);
  }, options);

  window.addEventListener('pointermove', event => {
    if (hold?.id === event.pointerId && !hold.opened &&
      Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 9) clear();
  }, options);
  for (const name of ['pointerup', 'pointercancel'] as const) window.addEventListener(name, event => {
    if (hold?.id === event.pointerId && !hold.opened) clear();
  }, options);
  window.addEventListener('click', event => {
    // A generated release click has no new pointerdown. A deliberate tap does.
    if (!hold?.opened || (!event.detail && (event as PointerEvent).pointerType !== 'touch')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, options);
  window.addEventListener('contextmenu', event => {
    if (!hold || touchContextEvents.has(event)) return;
    if ((event as PointerEvent).pointerType === 'touch' || event.composedPath().includes(hold.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!hold.opened && event.isTrusted) openHold(hold);
    }
  }, options);
  window.addEventListener('wheel', () => { if (!hold?.opened) clear(); }, options);
  for (const name of ['blur', 'visibilitychange']) window.addEventListener(name, clear, options);
  return () => { clear(); controller.abort(); };
}
