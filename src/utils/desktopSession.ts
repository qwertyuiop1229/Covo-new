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
export function rememberPosition(key:string,value?:{id:string;top:number}){
  update(positions,key,value);
}
export function positionFor(key:string){return positions.get(key)}
let selectedTab='';
const retained=new Map<string,{scope:string;resume:(log:HTMLElement)=>void;dispose:()=>void}>();
let openTabs=new Set<string>();
export function keepTabs(ids:string[]){
  openTabs=new Set(ids);
  for(const [id,view] of retained)if(!openTabs.has(id)){
    retained.delete(id);view.dispose();
  }
}
export function parkTab(id:string,scope:string,resume:(log:HTMLElement)=>void,dispose:()=>void){
  if(!openTabs.has(id))return false;
  retained.get(id)?.dispose();
  retained.set(id,{scope,resume,dispose});
  return true;
}
export function resumeTab(scope:string,log:HTMLElement){
  const view=retained.get(selectedTab);
  if(!view)return false;
  retained.delete(selectedTab);
  if(view.scope!==scope){view.dispose();return false}
  view.resume(log);
  return true;
}
export function activeTabId(){return selectedTab}
export function activateTab(id:string, sameRoom=false){
  if(id===selectedTab)return;
  selectedTab=id;
  if(sameRoom)window.dispatchEvent(new Event('covo-timeline-switch'));
}
export function clearDesktopSession(){
  selectedTab='';

  keepTabs([]);
  positions.clear();
}
