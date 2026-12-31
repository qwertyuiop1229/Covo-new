// The login and protected workspace bundles have separate module instances.
// Keep progress on the shared splash and only advance on completed milestones.
const root=()=>document.documentElement;
const splash=()=>document.querySelector<HTMLElement>('[data-covo-splash]');
const active=()=>root().matches('[data-covo-starting],[data-covo-workspace-starting]');
export function resetSplash(){
 const el=splash();
 if(!el)return;
 delete el.dataset.complete;
 delete el.dataset.progress;
 el.style.removeProperty('--remaining');
}
export function advanceSplash(percent:number){
 const el=splash();
 if(!el||!active()||Number(el.dataset.progress??0)>=percent)return;
 el.dataset.progress=String(percent);
 el.style.setProperty('--remaining',(100-percent)+'%');
}
export function releaseSplash(owner:string,ready=false){
 if(!root().hasAttribute(owner))return;
 if(ready)advanceSplash(96);
 root().removeAttribute(owner);
 const el=splash();
 if(el&&!active()&&(el.dataset.progress==='96'||'__COVO_DESKTOP__' in window)){
  el.dataset.complete='';
  el.style.setProperty('--remaining','0%');
  el.dataset.progress='100';
 }
}
