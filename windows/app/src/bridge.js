(() => {
  if (window !== window.top || location.origin !== 'https://covo-talk.web.app') return;
  const invoke = (action) => window.__TAURI_INTERNALS__.invoke('desktop_window', {action});
  const notify = (event) => window.__TAURI_INTERNALS__.invoke('desktop_notice',{event});
  const history = (remove=[]) => window.__TAURI_INTERNALS__.invoke('desktop_history',{remove});
  Object.defineProperty(window,'__COVO_DESKTOP__',{value:Object.freeze({version:1,google:(cancel=false)=>window.__TAURI_INTERNALS__.invoke("desktop_google",{cancel}),window:invoke,notify,history,activation:()=>window.__TAURI_INTERNALS__.invoke('desktop_activation'),pair:()=>window.__TAURI_INTERNALS__.invoke('desktop_pair')})});
  window.addEventListener('click',event=>{
    if(!event.isTrusted || event.defaultPrevented) return;
    const anchor=event.composedPath().find(el=>el instanceof HTMLAnchorElement);
    if(!anchor || anchor.target!=='_blank') return;
    const url=new URL(anchor.href);
    if(url.origin===location.origin && url.pathname==='/' && ['#chat','#talk'].includes(url.hash) &&
       ['0','1','2'].includes(url.searchParams.get('accountSlot'))) {
      event.preventDefault();
      location.assign(url.href);
    }
  });
  const ready = () => {
    const started = performance.now();
    const check = async () => {
      const mounted = Array.from(document.querySelectorAll('body > div,[data-next-workspace]'))
        .some(el => !el.hidden && el.shadowRoot?.querySelector('input[type=email],.covo-app-shell'));
      if (mounted) {
        try { await invoke('ready'); } catch { /* The web UI remains usable. */ }
        return;
      }
      if (performance.now()-started<20000) setTimeout(check,250);
    };
    check();
  };
  window.addEventListener('DOMContentLoaded',ready,{once:true});
})();
