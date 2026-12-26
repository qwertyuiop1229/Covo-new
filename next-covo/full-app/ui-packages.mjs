import {init,parse} from 'es-module-lexer';
import {basename} from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

export function reachable(outputs,root,eager=false){
 const visited=new Set();
 function add(name){
  if(visited.has(name))return;
  visited.add(name);
  for(const item of outputs[name].imports)
   if(!item.external&&(!eager||item.kind==='import-statement'))add(item.path);
 }
 add(root);
 return visited;
}

export async function uiPackage(files,outputs,entry,published){
 await init;
 const modules={};
 for(const name of reachable(outputs,entry)){
  if(published.has(name))continue;
  const original=files[basename(name)],dependencies=new Set(),edits=[];
  let dynamic=false;
  const matched=new Set();
  for(const item of parse(original)[0]){
   if(!item.specifier?.startsWith('./'))continue;
   const target=basename(item.specifier),path='site/'+target;
   const isDynamic=item.type==='dynamic';
   matched.add(path);
   assert.ok(outputs[path],target);
   if(published.has(path)){
    const marker='__COVO_UI_PUBLIC_'+target+'__';
    edits.push([item.start,item.end,isDynamic?JSON.stringify(marker):marker]);
   }else if(!isDynamic){
    dependencies.add(target);
    edits.push([item.start,item.end,'__COVO_UI_STATIC_'+target+'__']);
   }else{
    dynamic=true;
    edits.push([item.start,item.end,'__covoUiUrls.get('+JSON.stringify(target)+')']);
   }
  }
  for(const item of outputs[name].imports)if(!item.external)assert.ok(matched.has(item.path),name+' → '+item.path);
  let code=original;
  for(const [start,end,replace] of edits.reverse())code=code.slice(0,start)+replace+code.slice(end);
  if(dynamic)code='import {urls as __covoUiUrls} from "__COVO_UI_REGISTRY__";\n'+code;
  modules[basename(name)]={code,dependencies:[...dependencies]};
 }
 assert.ok(modules[basename(entry)]);
 return {entry:basename(entry),revision:createHash('sha256').update(JSON.stringify(modules)).digest('hex'),modules};
}
