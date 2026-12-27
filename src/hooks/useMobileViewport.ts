import { useLayoutEffect, useEffect, useState } from 'react';

const compactQuery = '(width < 48rem)';
const touchQuery = '(any-pointer: coarse)';

export function useCompactWorkspace() {
  const [compact, setCompact] = useState(() => window.matchMedia(compactQuery).matches);
  useEffect(() => {
    const media = window.matchMedia(compactQuery);
    const update = () => setCompact(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);
  return compact;
}

export function useWorkspaceZoom(level: number) {
  useLayoutEffect(() => {
    const style = document.documentElement.style;
    const previous = style.zoom;
    const previousScale = style.getPropertyValue('--covo-ui-zoom');
    const scale = Number.isFinite(level) && level > 0 ? level / 100 : 1;
    style.zoom = scale === 1 ? '' : String(scale);
    style.setProperty('--covo-ui-zoom', String(scale));
    return () => {
      style.zoom = previous;
      if (previousScale) style.setProperty('--covo-ui-zoom', previousScale);
      else style.removeProperty('--covo-ui-zoom');
    };
  }, [level]);
}

export function useMobileViewport() {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const touch = window.matchMedia(touchQuery);
    const standalone = window.matchMedia('(display-mode: standalone)');
    const root = document.documentElement;
    let frame = 0;
    const clearKeyboard = () => {
      if (!root.hasAttribute('data-covo-keyboard')) return;
      root.removeAttribute('data-covo-keyboard');
      root.style.removeProperty('--covo-visual-height');
      root.style.removeProperty('--covo-visual-top');
      root.style.removeProperty('--covo-keyboard-safe-bottom');
    };
    const update = () => {
      frame = 0;
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      const editable = active instanceof HTMLElement &&
        active.matches('textarea, input:not([type=checkbox],[type=radio],[type=button],[type=file],[type=range],[type=color],[readonly]), [contenteditable=true]');
      const viewportGap = window.innerHeight - viewport.height;
      if (!touch.matches || !editable || viewport.scale > 1.02 || viewportGap < 100) {
        clearKeyboard();
        return;
      }
      root.setAttribute('data-covo-keyboard', '');
      root.style.setProperty('--covo-keyboard-safe-bottom', '0px');
      root.style.setProperty('--covo-visual-height', Math.round(viewport.height) + 'px');
      root.style.setProperty('--covo-visual-top', Math.max(0, Math.round(viewport.offsetTop)) + 'px');
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const updateStandalone = () => {
      const appleStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
      root.toggleAttribute('data-covo-standalone', standalone.matches || appleStandalone);
    };
    updateStandalone();
    standalone.addEventListener('change', updateStandalone);
    touch.addEventListener('change', schedule);
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      standalone.removeEventListener('change', updateStandalone);
      touch.removeEventListener('change', schedule);
      viewport.removeEventListener('resize', schedule);
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      root.removeAttribute('data-covo-standalone');
      clearKeyboard();
    };
  }, []);
}
