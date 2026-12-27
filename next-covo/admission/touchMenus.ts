export const touchContextEvents=new WeakSet<Event>();

export function attachTouchMenus() {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const selector = '[data-hold-menu],article.covo-message';
  const skip = 'input,textarea,select,a,[contenteditable=true],audio,video,canvas,[role=menu]';
  let timer: number | undefined;
  let held: Element | undefined;
  let x = 0, y = 0;
  const cancel = () => { clearTimeout(timer); timer = undefined; };
  window.addEventListener('pointerdown', e => {
    cancel();
    held = undefined;
    const origin=e.composedPath()[0];
    if (!e.isPrimary || e.pointerType !== 'touch' || !(origin instanceof Element) || origin.closest(skip)) return;
    const target = origin.closest(selector);
    const button = origin.closest('button');
    if (!target || (button && button !== target && !button.matches('.covo-directory-row'))) return;
    x = e.clientX; y = e.clientY;
    timer = window.setTimeout(() => {
      timer = undefined;
      if (!target.isConnected || !target.contains((target.getRootNode() as ShadowRoot|Document).elementFromPoint(x,y))) return;
      const event=new MouseEvent('contextmenu', { bubbles:true, cancelable:true, clientX:x, clientY:y, button:2 });
      touchContextEvents.add(event);
      target.dispatchEvent(event);
      held = target;
    }, 480);
  }, options);
  window.addEventListener('pointermove', e => {
    if (timer !== undefined && Math.hypot(e.clientX-x,e.clientY-y)>9) cancel();
  }, options);
  window.addEventListener('click', e => {
    if (held && e.detail && Math.hypot(e.clientX-x,e.clientY-y)<24) {
      e.preventDefault(); e.stopImmediatePropagation(); held=undefined;
    }
  }, options);
  window.addEventListener('contextmenu', e => {
    const origin=e.composedPath()[0];
    if (!(origin instanceof Element) || origin.closest(skip)) return;
    const target = origin.closest(selector);
    if (!target) return;
    if (held === target && e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (timer !== undefined) { held = target; touchContextEvents.add(e); cancel(); }
  }, options);
  for (const name of ['scroll','pointerup','pointercancel','blur','visibilitychange']) window.addEventListener(name,cancel,options);
  return () => { cancel(); controller.abort(); };
}
