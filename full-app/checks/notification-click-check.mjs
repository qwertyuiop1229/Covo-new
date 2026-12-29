import {runInNewContext} from 'node:vm';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {MessageChannel} from 'node:worker_threads';
const source=readFileSync(new URL('../../site/next-push.js',import.meta.url),'utf8');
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

for(const acknowledge of [false,true]){
 const handlers={},visited=[];
 const tab={url:origin+'/admission.html?accountSlot=2#talk',visibilityState:'visible',
  focus:async()=>{},postMessage(_,ports){
   if(acknowledge)ports[0].postMessage(true);
   ports[0].close();
  },navigate:async url=>{visited.push(url);return tab}};
 const self={location:{origin},addEventListener:(name,fn)=>handlers[name]=fn,
  clients:{matchAll:async()=>[tab],openWindow:path=>visited.push(path)}};
 runInNewContext(source,{URL,self,MessageChannel,setTimeout,clearTimeout});
 let task;
 const ticket=crypto.randomUUID();
 handlers.notificationclick({notification:{close(){},data:{received:123,ticket}},waitUntil:p=>task=p});
 await task;
 assert.deepEqual(visited,acknowledge?[]:[origin+'/admission.html?accountSlot=2&notice=123#talk&ticket='+ticket]);
}
console.log('An open tab receives the route, or navigates to it when its listener is unavailable');
