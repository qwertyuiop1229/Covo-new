import assert from 'node:assert/strict';
import {desktopDelivery,desktopRouting,noticeTag,noticeLedger} from '../../chat-lab/desktop-notices.mjs';
const saved=new Map();
globalThis.localStorage={getItem:key=>saved.get(key)};
const uid='user';
const preferences='covo.desktop.notices.1/'+uid;
const fixture={room:'channel/1',actor:'peer',server:'server/1',seq:1,epoch:2,id:'a'};
const sent=[],reports=[];
let reads=0;
const preview={sender:'Alice',title:'General',text:'private'};
const make=(extra={})=>desktopDelivery({
 uid,host:{notify:async data=>{sent.push(data);return 'submitted'}},
 live:()=>true,current:(room,server)=>room===fixture.room&&server===fixture.server,
 resolve:async()=>{reads++;return preview},
 report:entry=>reports.push(entry),...extra
});
const deliver=make();
await Promise.all(Array.from({length:12},()=>deliver(fixture)));
assert.equal(sent.length,1);
assert.equal(reads,1);
assert.equal(sent[0].current,true);
assert.equal(sent[0].text,preview.text);
assert.equal(sent[0].notifyOther,false);
assert.notEqual(await noticeTag('other',fixture),sent[0].tag);
for(const field of ['id','seq','epoch','room']){
 assert.notEqual(await noticeTag(uid,{...fixture,[field]:'other'}),sent[0].tag);
}
for(const key of ['mutedServerIds','mutedChannelIds']){
 saved.set('next-mute/'+uid,JSON.stringify({[key]:[key==='mutedServerIds'?fixture.server:fixture.room]}));
 await make()(fixture);
 assert.equal(reports.at(-1).status,'muted');
}
saved.clear();
for(const [patch,room] of [[{dm:false},'dm/1'],[{group:false},'channel/1']]){
 saved.set(preferences,JSON.stringify(patch));
 await make()({...fixture,room});
 assert.equal(reports.at(-1).status,'muted');
}
saved.set(preferences,JSON.stringify({preview:'hidden',notifyOther:true}));
await make()(fixture);
assert.equal(reads,1);
assert.equal(sent.at(-1).notifyOther,true);
assert.equal(sent.at(-1).text+sent.at(-1).sender+sent.at(-1).room,'');
saved.set(preferences,JSON.stringify({preview:'sender'}));
await make()(fixture);
assert.equal(sent.at(-1).text,'');
assert.equal(sent.at(-1).sender,'Alice');
saved.clear();
await make({resolve:async()=>{saved.set(preferences,'{"preview":"hidden"}');return preview}})(fixture);
assert.equal(sent.at(-1).text+sent.at(-1).sender+sent.at(-1).room,'');
saved.clear();
let live=true;
await make({live:()=>live,resolve:async()=>{live=false;return preview}})(fixture);
assert.equal(reports.at(-1).status,'expired');
await make({resolve:async()=>null})(fixture);
assert.equal(reports.at(-1).status,'stale');
assert.equal(sent.length,4);
assert.doesNotMatch(JSON.stringify(reports),/Alice|General|private/);
console.log('Desktop arrival dedup, per-account tags, muted destinations, privacy and expired sessions passed');


{
 const tag=await noticeTag(uid,fixture);
 for(const mode of ['startup','reconnect','retry']){
  let reads=0,submits=0;
  const gate=Promise.withResolvers();
  const started=Promise.withResolvers();
  const ledger=noticeLedger({live:()=>true,local:{get:async()=>mode==='startup'?gate.promise:null,save:async()=>{}}});
  const queued=Promise.withResolvers();
  let arrivals=0;
  const enqueue=ledger.deliverOnce;
  ledger.deliverOnce=(...args)=>{
   const result=enqueue(...args);
   if(++arrivals===2)queued.resolve();
   return result;
  };
  const watch=()=>make({ledger,resolve:async()=>{reads++;return preview},
   host:{notify:async()=>{
    submits++;
    if(submits===1&&mode!=='startup'){
     started.resolve();
     await gate.promise;
     if(mode==='retry')throw Error('temporary OS failure');
    }
    return 'submitted';
   }}});
  const first=watch()(fixture);
  if(mode!=='startup')await started.promise;
  const second=watch()(fixture);
  await queued.promise;
  gate.resolve({routes:[[tag,fixture]],dismissed:[]});
  await Promise.all([ledger.ready,first,second]);
  console.log(mode,{reads,submits});
  const expected=mode==='startup'?0:mode==='retry'?2:1;
  assert.deepEqual([reads,submits],[expected,expected]);
  assert.ok(ledger.known(tag));
 }
}


for(const status of ['in-app','reading']){
 const ledger=noticeLedger({live:()=>true});
 let calls=0;
 const watch=()=>make({ledger,resolve:async()=>preview,host:{notify:async()=>{calls++;return status}}});
 await watch()(fixture);
 await watch()(fixture);
 assert.equal(calls,1,status+' replay');
 assert.equal(ledger.routes.size,0);
}
globalThis.window=new EventTarget();
let active=true;
const pending=[],opened=[];
window.addEventListener('covo-desktop-destination',e=>opened.push(e.detail));
const ledger=noticeLedger({});
const routing=desktopRouting({uid,ledger,live:()=>active,call:(op,{data})=>{
 assert.equal(op,'push');
 assert.equal(data.op,'desktopDestination');
 return new Promise(resolve=>pending.push(resolve));
}});
const activate=key=>window.dispatchEvent(new CustomEvent('covo-native-activation',{detail:key}));
const settle=()=>new Promise(resolve=>setImmediate(resolve));
await ledger.remember('one',fixture);
await ledger.remember('two',{...fixture,room:'dm/1',id:'b'});
activate('unknown');
assert.equal(pending.length,0);
activate('one');
activate('two');
pending.pop()({ok:true});
pending.shift()({ok:true});
await settle();
assert.deepEqual(opened.map(r=>r.key),['dm:dm/1']);
activate('one');
pending.shift()({});
await settle();
assert.equal(opened.length,1);
assert.equal(opened[0].valid(),false);
saved.set(preferences,'{"newTab":false}');
activate('one');
pending.shift()({ok:true});
await settle();
assert.equal(opened[1].key,'c:channel/1');
assert.equal(opened[1].newTab,false);
const check=opened[1].check();
active=false;
pending.shift()({ok:true});
assert.equal(await check,false);
routing.dispose();
active=true;
activate('two');
assert.equal(pending.length,0);
console.log('Notification click ordering, unknown and removed targets, logout during recheck passed');

const os=new Set(['unrelated']);
let record,queries=0,canRead=true;
const local={get:async()=>structuredClone(record),save:async(_,value)=>{record=structuredClone(value)}};
const host={history:async(remove=[])=>{for(const tag of remove)os.delete(tag);return [...os]}};
const boot=()=>noticeLedger({local,host,live:()=>true,call:async(op,{data})=>{
 assert.equal(op,'push');
 assert.equal(data.op,'desktopSnapshot');
 assert.ok(data.items.length<=64);
 queries++;
 if(!canRead)throw Error('offline');
 return {keep:data.items.flatMap((r,i)=>r.seq%2?[i]:[])};
}});
const first=boot();
for(let seq=1;seq<=70;seq++){
 const event={...fixture,seq,id:'post'+seq,text:'sensitive text',sender:'Alice'};
 const tag=await noticeTag(uid,event);
 os.add(tag);
 await first.remember(tag,event);
}
assert.doesNotMatch(JSON.stringify(record),/sensitive text|Alice|peer/);
const manual=record.routes[0][0];
os.delete(manual);
const second=boot();
canRead=false;
await assert.rejects(second.reconcile(),/offline/);
assert.equal(second.routes.size,69);
assert.equal(second.known(manual),true);
assert.equal(os.size,70);
canRead=true;
queries=0;
await second.reconcile();
assert.equal(queries,2);
assert.equal(second.routes.size,34);
assert.equal(os.size,35);
const third=boot();
await third.ready;
assert.equal(third.known(manual),true);
assert.equal(third.routes.size,34);
await third.clear();
assert.deepEqual([...os],['unrelated']);
assert.deepEqual(record,{routes:[],dismissed:[]});
console.log('70 routes across restarts, bounded snapshots, manual dismissal, network failure, account isolation passed');

const activeTags=new Set();
const readLedger=noticeLedger({live:()=>true,host:{history:async tags=>{
 for(const tag of tags)activeTags.delete(tag);
 return [...activeTags];
}}});
for(const room of ['dm/1','chn/1','chn/2']){
 for(const seq of [1,2,3]){
  const tag=room+'-'+seq;
  activeTags.add(tag);
  await readLedger.remember(tag,{room,seq,id:tag});
 }
}
await readLedger.read([{room:'dm/1',seq:2}]);
assert.equal(activeTags.size,7);
assert.ok(activeTags.has('dm/1-3'));
await readLedger.read([{room:'dm/1',seq:1}]);
assert.ok(readLedger.covered({room:'dm/1',seq:2}));
await readLedger.read([{room:'chn/1',seq:2},{room:'chn/2',seq:3}]);
assert.deepEqual([...activeTags],['dm/1-3','chn/1-3']);
const late=desktopDelivery({uid,host:{notify:()=>assert.fail('late delivery')},live:()=>true,current:()=>false,
 resolve:async()=>{await readLedger.read([{room:'chn/1',seq:4}]);return preview},report:r=>reports.push(r),ledger:readLedger});
await late({...fixture,room:'chn/1',seq:4});
assert.equal(reports.at(-1).status,'read');
activeTags.add('dm/1-2');
await readLedger.remember('dm/1-2',{room:'dm/1',seq:2});
assert.deepEqual([...activeTags],['dm/1-3']);
console.log('Partial reads, delayed lower cursor, batch read, read during decryption and submission passed');

for(const room of ['dm/1','chn/1']){
 const shown=new Set(),delivered=[];
 const history=async tags=>{for(const tag of tags)shown.delete(tag);return [...shown]};
 const routes=noticeLedger({host:{history},live:()=>true});
 const group=[...('ABCD')].map((id,index)=>({room:id==='D'?'other':room,id,seq:index+1,epoch:1,actor:'peer'}));
 const tags=await Promise.all(group.map(e=>noticeTag(uid,e)));
 const check=expected=>assert.deepEqual(tags.flatMap((tag,i)=>shown.has(tag)?[group[i].id]:[]).join(''),expected);
 const make=resolve=>desktopDelivery({uid,live:()=>true,resolve,current:()=>false,ledger:routes,
  report:()=>{},host:{notify:async({tag})=>{shown.add(tag);delivered.push(tag);return 'submitted'}}});
 const send=make(async()=>preview);
 for(const event of group)await send(event);
 check('ABCD');
 await routes.withdraw(group[1]);
 check('ACD');
 await routes.withdraw(group[1]);
 await make(async()=>preview)(group[1]);
 check('ACD');
 await routes.read([{room,seq:1}]);
 check('CD');
 await routes.read([{room,seq:3}]);
 check('D');
 assert.equal(delivered.length,4);
 const late={...group[0],seq:5,id:'late'};
 await make(async()=>{await routes.withdraw(late);return preview})(late);
 assert.equal(delivered.length,4);
 const pending={...group[0],seq:6,id:'inflight'};
 const tag=await noticeTag(uid,pending);
 await routes.withdraw(pending);
 shown.add(tag);
 await routes.remember(tag,pending);
 assert.deepEqual([...shown],[tags[3]]);
 console.log(room,'ABCD → ACD → CD → D and deletion before decrypt or registration passed');
}

for(const status of ['submitted','reading','in-app','excluded','os-error']){
 const receipts=[];
 const notify=async()=>{if(status==='os-error')throw Error();return status};
 await make({host:{notify},acknowledge:value=>receipts.push(value)})({...fixture,receipt:'single'});
 assert.deepEqual(receipts,['submitted','reading','in-app'].includes(status)?['single']:[]);
}
console.log('Only successful native or in-app handling acknowledges a Web Push replacement');

{
 let token='click-after-exit';
 const host={activation:async()=>{const t=token;token=null;return t},history:async()=>[]};
 const ledger=noticeLedger({host,live:()=>true,local:{get:async()=>({routes:[[token,fixture]],dismissed:[]}),save:async()=>{}}});
 const routing=desktopRouting({uid,ledger,host,live:()=>true,call:async(op,{data})=>{
  assert.equal(data.op,'desktopDestination');
  return {ok:true};
 }});
 const before=opened.length;
 await routing.reconcile();
 assert.equal(opened.length,before);
 window.dispatchEvent(new Event('covo-desktop-mounted'));
 await settle();
 assert.equal(opened.length,before+1);
 assert.equal(opened.at(-1).key,'c:channel/1');
 window.dispatchEvent(new Event('covo-desktop-mounted'));
 await routing.reconcile();
 assert.equal(ledger.routes.size,0);
 assert.equal(opened.length,before+1);
 routing.dispose();
 console.log('Cold notification click waits for encrypted storage and mounted tabs, consumed once');
}

{
 let token='activate-during-reconnect',approve;
 const tag=token;
 const host={activation:async()=>{const t=token;token=null;return t},history:async()=>[]};
 const ledger=noticeLedger({host,live:()=>true});
 await ledger.remember(tag,fixture);
 const routing=desktopRouting({uid,ledger,host,live:()=>true,call:async(op,{data})=>{
  assert.equal(data.op,'desktopDestination');
  return new Promise(resolve=>{approve=resolve});
 }});
 const before=opened.length;
 window.dispatchEvent(new Event('covo-desktop-mounted'));
 window.dispatchEvent(new Event('covo-activation-pending'));
 await settle();
 await routing.reconcile();
 approve({ok:true});
 await settle();
 assert.equal(opened.length,before+1,'reconnect must preserve the click during permission validation');
 await routing.reconcile();
 assert.equal(ledger.routes.size,0);
 routing.dispose();
 console.log('Reconnect during native activation preserved the authorized destination exactly once');
}

for(const change of ['cancel','withdraw','read','revoke']){
 const tag='picker-'+change;
 let release,checks=0;
 const host={history:async()=>[]};
 const ledger=noticeLedger({host,live:()=>true});
 await ledger.remember(tag,fixture);
 const routing=desktopRouting({uid,ledger,host,live:()=>true,call:async()=>{
  checks++;
  return {ok:change!=='revoke'||checks===1};
 }});
 window.addEventListener('covo-desktop-destination',event=>{release=event.detail.hold()},{once:true});
 activate(tag);
 await settle();
 const choice=opened.at(-1);
 await routing.reconcile();
 assert.equal(choice.valid(),true);
 assert.equal(checks,1);
 if(change==='withdraw')await ledger.withdraw(fixture);
 if(change==='read')await ledger.read([fixture]);
 if(change!=='cancel')assert.equal(await choice.check(),false);
 release();
 await routing.reconcile();
 assert.equal(ledger.routes.size,0);
 routing.dispose();
}
console.log('Picker survives reconnect and respects dismissal, read, withdrawal and access revocation');

{
 const tag=await noticeTag(uid,{room:'server',id:'invite-token',epoch:0,seq:1});
 os.add(tag);
 const first=boot();
 await first.rememberInvite(tag,()=>true);
 assert.doesNotMatch(JSON.stringify(record),/invite-token/);
 const restored=boot();
 const inbox=[];
 const listener=e=>inbox.push(e.detail.uid);
 window.addEventListener('covo-open-inbox',listener);
 let waiting=tag;
 const routing=desktopRouting({uid,ledger:restored,live:()=>true,
  host:{activation:async()=>{const value=waiting;waiting=null;return value}},
  call:()=>assert.fail('invite should not request message details')});
 await routing.reconcile();
 window.dispatchEvent(new Event('covo-desktop-mounted'));
 await settle();
 assert.deepEqual(inbox,[uid]);
 await restored.pruneInvites(new Set([tag]));
 assert.ok(os.has(tag));
 await restored.pruneInvites(new Set());
 activate(tag);
 assert.deepEqual(inbox,[uid]);
 assert.deepEqual([...os],['unrelated']);
 os.add(tag);
 await restored.rememberInvite(tag,()=>true);
 await restored.clear();
 assert.deepEqual([...os],['unrelated']);
 os.add(tag);
 await restored.rememberInvite(tag,()=>true);
 assert.deepEqual([...os],['unrelated']);
 assert.deepEqual(record,{routes:[],dismissed:[]});
 routing.dispose();
 window.removeEventListener('covo-open-inbox',listener);
 console.log('Invitation activation after restart, expiry, logout and late submission passed');
}
