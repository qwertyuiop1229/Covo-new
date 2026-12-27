import {nameDiagnosticModule} from '../../src/security/diagnostics';

export type UiPackage={entry:string;revision:string;modules:Record<string,{code:string;dependencies:string[]}>};
const loaded=new Map<string,Promise<unknown>>();

export class UiReleaseMismatch extends Error {
 constructor(){super('protected UI release mismatch');this.name='UiReleaseMismatch'}
}

export function loadUi<T>(bundle:UiPackage, role?:'workspace'|'operator'):Promise<T>{
 const expected=role&&document.querySelector<HTMLMetaElement>('meta[name="covo-'+role+'-release"]')?.content;
 if(expected&&bundle.revision!==expected)return Promise.reject(new UiReleaseMismatch());
 const id=bundle.entry+':'+bundle.revision;
 let result=loaded.get(id);
 if(!result){
  result=install(bundle).catch(error=>{loaded.delete(id);throw error});
  loaded.set(id,result);
 }
 return result as Promise<T>;
}

async function install(bundle:UiPackage){
 const registry=URL.createObjectURL(new Blob(['export const urls = new Map()'],{type:'text/javascript'}));
 const {urls}=await import(registry) as {urls:Map<string,string>};
 const pending=new Set<string>();
 function add(name:string):string{
  const ready=urls.get(name);
  if(ready)return ready;
  if(pending.has(name)||!Object.hasOwn(bundle.modules,name))throw Error('module graph');
  pending.add(name);
  const {code,dependencies}=bundle.modules[name];
  for(const dependency of dependencies)add(dependency);
  const source=code.replace(/__COVO_UI_REGISTRY__|__COVO_UI_(STATIC|PUBLIC)_([\w.-]+)__/g,(_,kind:string|undefined,dependency:string|undefined)=>{
   if(!dependency)return registry;
   if(kind==='PUBLIC')return location.origin+'/'+dependency;
   const url=urls.get(dependency);
   if(!url)throw Error('module dependency');
   return url;
  });
  const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  nameDiagnosticModule(url,name);
  urls.set(name,url);
  pending.delete(name);
  return url;
 }
 try{
  for(const name of Object.keys(bundle.modules))add(name);
  const entry=urls.get(bundle.entry);
  if(!entry)throw Error('missing entry module');
  // Optional UI modules can be imported later in the same tab.
  return await import(entry);
 }catch(error){
  for(const url of urls.values())URL.revokeObjectURL(url);
  URL.revokeObjectURL(registry);
  throw error;
 }
}
