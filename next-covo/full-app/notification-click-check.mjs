import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('../site/next-push.js',import.meta.url),'utf8');
const origin='https://covo-talk.web.app';
for(const scenario of ['active','hidden','closed','empty']){
 const events={},result=[];
 const tab=(path,visible=false)=>({url:new URL(path,origin).href,visibilityState:visible?'visible':'hidden',async focus(){
  if(scenario==='closed'&&visible)throw Error('closed');
  result.push(path);
 }});
 const windows=[tab('/',true),tab('/control',true),tab('https://example.invalid/',true)];
 if(scenario!=='empty')windows.push(tab('/admission.html#talk'));
 if(['active','closed'].includes(scenario))windows.push(tab('/#talk',true));
 const self={location:{origin},addEventListener:(k,v)=>events[k]=v,clients:{matchAll:async()=>windows,openWindow:path=>result.push('open'+path)}};
 runInNewContext(source,{URL,self});
 let task;
 events.notificationclick({notification:{close:()=>result.push('dismiss')},waitUntil:p=>task=p});
 await task;
 assert.deepEqual(result,['dismiss',scenario==='active'?'/#talk':scenario==='empty'?'open/#talk':'/admission.html#talk']);
}
for(const open of [false,true]){
 const events={},seen=[];
 const tab={url:origin+'/#talk',visibilityState:'visible',focus:async()=>{},postMessage:data=>seen.push(data.received)};
 const self={location:{origin},addEventListener:(k,f)=>events[k]=f,clients:{matchAll:async()=>open?[tab]:[],openWindow:path=>seen.push(path)}};
 runInNewContext(source,{URL,self});
 let task;
 events.notificationclick({notification:{close(){},data:{received:123}},waitUntil:p=>task=p});
 await task;
 assert.deepEqual(seen,[open?123:'/?notice=123#talk']);
}
console.log('notification routing 6 cases passed');

for(const open of [false,true]){
 const events={},seen=[],ticket=crypto.randomUUID();
 let data,task;
 const tab={url:origin+'/#talk',visibilityState:'visible',focus:async()=>{},postMessage:m=>seen.push(m.ticket)};
 const self={location:{origin},registration:{showNotification:async(_,n)=>{data=n.data}},addEventListener:(k,f)=>events[k]=f,
 clients:{matchAll:async()=>open?[tab]:[],openWindow:path=>seen.push(path)}};
 runInNewContext(source,{URL,self});
 events.push({data:{text:()=>ticket},waitUntil:p=>task=p});await task;
 assert.equal(data.ticket,ticket);
 events.notificationclick({notification:{close(){},data},waitUntil:p=>task=p});await task;
 assert.deepEqual(seen,[open?ticket:'/?notice='+data.received+'#talk&ticket='+ticket]);
}
console.log('encrypted notice ticket to focused or closed tab passed');
