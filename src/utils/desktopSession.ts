// Only keep drafts and scroll anchors in this renderer. Never put plaintext in web storage.
const text = new Map<string,string>();
const positions = new Map<string,{id:string;top:number}>();
export function inDesktop(){
  return typeof window!=='undefined' && '__COVO_DESKTOP__' in window;
}
function update<T>(map:Map<string,T>,key:string,value:T|undefined){
  if(!inDesktop())return;
  map.delete(key);
  if(value!==undefined)map.set(key,value);
  if(map.size>64)map.delete(map.keys().next().value!);
}
export function rememberDraft(key:string,value:string){
  update(text,key,value||undefined);
}
export function hasDesktopDrafts(){return text.size>0}
export function draftFor(key:string){return text.get(key)??''}
export function rememberPosition(key:string,value?:{id:string;top:number}){
  update(positions,key,value);
}
export function positionFor(key:string){return positions.get(key)}
let selectedTab='';
export function activeTabId(){return selectedTab}
export function activateTab(id:string, sameRoom=false){
  if(id===selectedTab)return;
  selectedTab=id;
  if(sameRoom)window.dispatchEvent(new Event('covo-timeline-switch'));
}
export function clearDesktopSession(){
  selectedTab='';
  text.clear();
  positions.clear();
}
