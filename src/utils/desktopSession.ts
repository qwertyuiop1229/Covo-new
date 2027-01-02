const positions = new Map<string,{id:string;top:number}>();
export function inDesktop(){
  return typeof window!=='undefined' && '__COVO_DESKTOP__' in window;
}
function update<T>(map:Map<string,T>,key:string,value:T|undefined){
  map.delete(key);
  if(value!==undefined)map.set(key,value);
  if(map.size>64)map.delete(map.keys().next().value!);
}
export function rememberPosition(key:string,value?:{id:string;top:number}){
  update(positions,key,value);
}
export function positionFor(key:string){return positions.get(key)}
let selectedTab='';
type Preview=()=>{surface:HTMLElement|null;top:number;token?:symbol;source?:(id:string)=>string|undefined;image?:(id:string)=>Blob|undefined};
const retained=new Map<string,{scope:string;preview:Preview;resume:(log:HTMLElement)=>void;dispose:()=>void}>();
let openTabs=new Set<string>();
export function keepTabs(ids:string[]){
  openTabs=new Set(ids);
  for(const [key,id] of destinations)if(!openTabs.has(id))destinations.delete(key);
  for(const [id,view] of retained)if(!openTabs.has(id)){
    retained.delete(id);view.dispose();
  }
}
export function parkTab(id:string,scope:string,resume:(log:HTMLElement)=>void,dispose:()=>void,preview:Preview){
  if(!inDesktop()){
    if(!id.startsWith('web:'))return false;
    if(!retained.has(id)&&retained.size>=4){
      const first=retained.keys().next().value!;
      retained.get(first)?.dispose();retained.delete(first);
    }
  }else if(!openTabs.has(id))return false;
  if(retained.has(id)&&id!==selectedTab&&pendingNav)return false;
  retained.get(id)?.dispose();
  retained.set(id,{scope,resume,dispose,preview});
  return true;
}
const destinations=new Map<string,string>();
export function timelineOwner(key:string){
  if(!inDesktop())return 'web:'+key;
  return pendingNav&&pendingNav.key!==key?destinations.get(key)??'':selectedTab;
}
export function resumeTab(scope:string,log:HTMLElement){
  const [,room,direct]=JSON.parse(scope);
  const owner=timelineOwner((direct?'dm:':'c:')+room);
  if(inDesktop()&&owner!==selectedTab)return false;
  const view=retained.get(owner);
  if(!view){dismissPreview?.();return false}
  retained.delete(owner);
  if(view.scope!==scope){dismissPreview?.();view.dispose();return false}
  view.resume(log);
  return true;
}
export function finishTabPreview(id:string){
  if(id===selectedTab||id===previewOwner)dismissPreview?.();
}
export function activeTabId(){return selectedTab}
export function activateTab(id:string, sameRoom=false){
  if(id===selectedTab)return;
  selectedTab=id;
  if(sameRoom)window.dispatchEvent(new Event('covo-timeline-switch'));
}
// The sidebar reads only navigation IDs. Access, reads and actions still use
// the live workspace until its authorized model arrives.
type Navigation={uid:string;key:string;server?:string;preview?:boolean};
let pendingNav:Navigation|undefined;
const listeners=new Set<()=>void>();
let navTimer:number|undefined;
function publishNav(value?:Navigation){
  clearTimeout(navTimer);
  pendingNav=value;
  if(value)navTimer=window.setTimeout(()=>publishNav(),4000);
  for(const notify of listeners)notify();
}
export function subscribeNavigation(notify:()=>void){
  listeners.add(notify);
  return ()=>{listeners.delete(notify)};
}
export function pendingNavigation(){return pendingNav}
export function settleNavigation(value:Navigation){
  if(value===pendingNav)publishNav();
}
export function clearDesktopSession(){
  window.dispatchEvent(new Event('covo-clear-media'));
  publishNav();
  dismissPreview?.();
  selectedTab='';

  keepTabs([]);
  positions.clear();
}

let previewOwner='';
let dismissPreview:(()=>void)|undefined;
export function previewToken(uid:string){
  const detail:{uid:string;token?:symbol}={uid};
  window.dispatchEvent(new CustomEvent('covo-preview-check',{detail}));
  return detail.token;
}
// Only display a passive copy during the same uninterrupted authorized session.
// The live log and its actions stay detached until the server returns the new model.
export function previewTab(root:ShadowRoot,uid:string,id:string,key:string,server?:string){
  dismissPreview?.();
  const nav:Navigation={uid,key,server};
  if(inDesktop()){
    destinations.set(key,id);
    publishNav(nav);
  }
  const view=retained.get(id);
  const slot=root?.querySelector<HTMLElement>('.covo-conversation');
  if(!view||!slot?.parentElement||slot.inert)return;
  const [owner,room,direct,,locked]=JSON.parse(view.scope);
  if(locked||uid!==owner||key!==(direct?'dm:':'c:')+room)return;
  const {surface,top,token,image,source}=view.preview();
  if(!surface||!token||previewToken(uid)!==token)return;
  const inertDoc=document.createElement('template').content.ownerDocument;
  const copy=inertDoc.importNode(surface,true);
  copy.querySelectorAll('script,iframe,audio,video,source,object,embed,dialog,[role=dialog],link').forEach(n=>n.remove());
  const urls:string[]=[];
  copy.querySelectorAll('img').forEach(n=>{
    n.removeAttribute('srcset');
    if(n.dataset.cachedImage){
      const cached=source?.(n.dataset.cachedImage);
      if(cached){n.src=cached;return}
      const blob=image?.(n.dataset.cachedImage);
      if(blob){n.src=URL.createObjectURL(blob);urls.push(n.src)}
      else {n.removeAttribute('src');n.style.visibility='hidden'}
      return;
    }
    const path=n.getAttribute('src')||'';
    if(/^\/[a-f0-9]+(?:-[a-f0-9]+)*\.png$/i.test(path)){n.src=location.origin+path;return}
    if(!/^(blob:|data:)/.test(path)){n.removeAttribute('src');n.style.visibility='hidden'}
  });
  const shell=slot.closest<HTMLElement>('.covo-app-shell');
  if(shell)for(const attr of ['data-theme','data-density','data-reduce-motion']){
    const value=shell.getAttribute(attr);
    if(value!==null)copy.setAttribute(attr,value);
  }
  copy.querySelectorAll('textarea,input,select').forEach(control=>{
    control.removeAttribute('aria-label');
  });
  copy.querySelectorAll('[data-scrollbar-active]').forEach(el=>el.removeAttribute('data-scrollbar-active'));
  copy.inert=true;
  copy.style.display='flex';
  const cover=document.createElement('div');
  cover.dataset.covoTabPreview=id;
  cover.setAttribute('aria-hidden','true');
  cover.style.cssText='position:absolute;inset:0;overflow:hidden;z-index:10;background:var(--dc-bg-canvas)';
  cover.append(copy);
  previewOwner=id;
  slot.inert=true;
  slot.parentElement.append(cover);
  // The panel lives outside the slotted timeline. Reserve its actual width
  // before the first paint and whenever the destination layout changes.
  const resize=()=>{
    const side=slot.querySelector<HTMLElement>('.covo-dm-profile-track[data-open],.covo-server-members-track[data-open]:not([data-drawer])');
    cover.style.right=(side&&getComputedStyle(side).position!=='absolute'?side.offsetWidth:0)+'px';
  };
  const layout=new ResizeObserver(resize);
  const observe=()=>{
    layout.disconnect();
    for(const pane of slot.querySelectorAll('.covo-dm-profile-track,.covo-server-members-track'))layout.observe(pane);
    resize();
  };
  const mutation=new MutationObserver(observe);
  mutation.observe(slot,{childList:true});observe();
  const log=copy.querySelector<HTMLElement>('[role=log]');
  if(log)log.scrollTop=top;
  const close=()=>{
    clearTimeout(timer);
    window.removeEventListener('covo-preview-dismiss',close);
    document.removeEventListener('visibilitychange',close);
    for(const url of urls)URL.revokeObjectURL(url);
    layout.disconnect();mutation.disconnect();previewOwner='';slot.inert=false;cover.remove();dismissPreview=undefined;
    settleNavigation(nav);
  };
  const timer=setTimeout(close,4000);
  dismissPreview=close;
  window.addEventListener('covo-preview-dismiss',close);
  document.addEventListener('visibilitychange',close);
  nav.preview=true;
  publishNav(nav);
}
