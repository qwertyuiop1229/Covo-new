import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {localStatus,socketStatus,awayAfter,offlineAfter,presenceLease,presenceMaxAge,presenceSnapshotInterval} from './presence.mjs';
const now=1e9;
assert.equal(localStatus(now,now,false),'online');
assert.equal(localStatus(now,now+awayAfter-1,false),'online');
assert.equal(localStatus(now,now+awayAfter,false),'idle');
assert.equal(localStatus(now,now+offlineAfter-1,false),'idle');
assert.equal(localStatus(now,now+offlineAfter,false),'offline');
assert.equal(localStatus(now,now,true),'offline');
const s={friends:[],presenceLease:true,presenceStatus:'online',presenceUntil:now+presenceLease};
assert.equal(socketStatus(s,now+presenceLease-1),'online');
assert.equal(socketStatus(s,now+presenceLease),'offline');
assert.equal(socketStatus({...s,presenceStatus:'idle'},now),'idle');
assert.equal(socketStatus({...s,hidden:true},now),'offline');
assert.equal(socketStatus({...s,followers:[],friends:undefined},now),'offline');
assert.equal(socketStatus({friends:[],presenceAt:now},now),'online');
assert.equal(socketStatus({friends:[],presenceAt:now-presenceMaxAge},now),'offline');
assert.equal(socketStatus({...s,presenceAt:now-presenceMaxAge},now),'offline');
console.log('15 and 30 minute thresholds, hidden, manual offline, expired connection and old browser tested');

import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const directory=fileURLToPath(new URL('.',import.meta.url));
const {outputFiles:[bundle]}=await build({
 stdin:{contents:"export {DirectSignals} from './live-worker.mjs';",resolveDir:directory},
 bundle:true,write:false,format:'esm',platform:'browser',
 plugins:[{name:'no-ui-artifacts',setup(builder){
  builder.onResolve({filter:/\.(?:generated\.txt|generated\.json)$/},args=>({path:args.path,namespace:'test-ui'}));
  builder.onLoad({filter:/.*/,namespace:'test-ui'},()=>({contents:'export default ""'}));
 }}]
});
const {DirectSignals}=await import('data:text/javascript;base64,'+Buffer.from(bundle.contents).toString('base64'));
const socket=session=>({
 readyState:1, session, messages:[],
 serializeAttachment(value){this.session=value},
 deserializeAttachment(){return this.session},
 send(value){this.messages.push(JSON.parse(value))},
 close(){this.readyState=3},
});
const clock=Date.now();
const recipient=socket({uid:'friend',client:'observer',friends:['person'],presenceHistory:true});
const stranger=socket({uid:'stranger',friends:['person']});
const tablet=socket({uid:'person',device:'tablet',friends:['friend'],presenceLease:true,presenceStatus:'online',presenceUntil:clock-1});
const phone=socket({uid:'person',device:'phone',friends:['friend'],presenceLease:true,presenceStatus:'idle',presenceAt:clock-900000,presenceUntil:clock+60000});
let alarm=null,reminders=0;
const db=new DatabaseSync(':memory:');
const sql={exec(query,...args){if( /^SELECT /.test(query))return db.prepare(query).all(...args);db.prepare(query).run(...args);return []}};
const signals=new DirectSignals({
 getWebSockets:()=>[recipient,stranger,tablet,phone],
 storage:{sql,getAlarm:async()=>alarm,setAlarm:async value=>{alarm=value}}
},{});
signals._inbox={remind:async()=>{reminders++}};
await signals.alarm();
assert.equal(tablet.readyState,3);
assert.equal(recipient.messages.at(-1).status,'idle');
assert.equal(stranger.messages.length,0);
assert.equal(reminders,1);
await signals.webSocketMessage(phone,'presence:offline');
assert.equal(recipient.messages.at(-1).status,'offline');
const lastOnline=Math.floor((clock-900000)/1000);
assert.equal(recipient.messages.at(-1).lastSeen,lastOnline);
const reopened=new DirectSignals(signals.state,{});
reopened.presence(recipient);
assert.deepEqual(recipient.messages.at(-1).lastSeen,[['person',lastOnline]]);
await signals.webSocketMessage(phone,'presence:online');
assert.equal(recipient.messages.at(-1).status,'online');
assert.equal(alarm,phone.session.presenceUntil);
assert.equal(signals.nextPresenceAlarm(),alarm);
await signals.webSocketMessage(phone,'presence:idle:1200');
assert.equal(recipient.messages.at(-1).ttl,2400);
await signals.webSocketMessage(phone,'presence:online:0');
const received=recipient.messages.length, phoneMessages=phone.messages.length;
await signals.webSocketMessage(phone,'presence:online');
assert.equal(phone.messages.length,phoneMessages);
phone.session.presenceSnapshotAt=clock-presenceSnapshotInterval;
await signals.webSocketMessage(phone,'presence:online');
assert.equal(phone.messages.length,phoneMessages+1);
assert.equal(recipient.messages.length,received);
assert.equal(stranger.messages.length,0);
phone.session.foreground=true;
const room='dm/multi/focus-check',seq=1;
signals.dmForeground.set(JSON.stringify(['person','phone',room,seq]),Date.now()+5000);
assert.equal(signals.foregroundFor('person','phone',room,seq),true);
await signals.webSocketMessage(phone,'background');
assert.equal(signals.foregroundFor('person','phone',room,seq),false);
assert.equal(signals.foregroundFor('person','phone','srv/focus-check',seq),false);
const roster=await signals.fetch(new Request('https://signals.internal/',{method:'POST',
 body:JSON.stringify({roster:{uid:'friend',client:'observer',friends:[],hidden:false}})}));
assert.equal(roster.status,204);
assert.deepEqual(recipient.messages.at(-1).presence,[]);
assert.deepEqual(recipient.messages.at(-1).lastSeen,[]);
assert.deepEqual(phone.messages.at(-1).presence,[]);
console.log('Silent disconnect, 1-hour cap, multiple devices, and a snapshot only on the existing heartbeat after 45 minutes verified');
