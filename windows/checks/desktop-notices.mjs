import assert from 'node:assert/strict';
import {desktopDelivery,desktopRouting,noticeTag} from '../../chat-lab/desktop-notices.mjs';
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

globalThis.window=new EventTarget();
let active=true;
const pending=[],opened=[];
window.addEventListener('covo-desktop-destination',e=>opened.push(e.detail));
const routing=desktopRouting({uid,live:()=>active,call:(op,{data})=>{
 assert.equal(op,'push');
 assert.equal(data.op,'desktopDestination');
 return new Promise(resolve=>pending.push(resolve));
}});
const activate=key=>window.dispatchEvent(new CustomEvent('covo-native-activation',{detail:key}));
const settle=()=>new Promise(resolve=>setImmediate(resolve));
routing.remember('one',fixture);
routing.remember('two',{...fixture,room:'dm/1',id:'b'});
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
