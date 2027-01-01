import {betaAdmin,authorization,confirmBeta,betaAction} from './windows-beta.mjs';
import {linkCard} from './link-card.mjs';
import {requiresRecentControl} from '../full-app/control-access.mjs';
import {retireDevice} from './retire-linked.mjs';
import {verifyChange} from '../admission/standby.ts';
import {grantTarget} from './authority.mjs';
import {syncAdmission} from './admission-sync.mjs';
import {administer} from './server-admin.mjs';
import {settleSession} from './session-finish.mjs';
import {moderate,submitCase,config,permitted,statusFor} from './moderator.mjs';
import {authorize,authority} from './authority.mjs';
import {erase} from './erase.mjs';
import {presenceAudience,presenceDeliveryLimit,presenceLease,presencePulse,presenceRemaining,presenceSnapshotInterval,socketStatus} from './presence.mjs';
import {NextPush,desktopArrivals,desktopDestination,desktopSnapshot} from './next-push.ts';
import {control,report,pruneDiagnostics,blocked,revoke} from './control.mjs';
import {channelFiles} from './channel-files.mjs';
import {inspectStorage} from './storage-inspection.mjs';
import {storageAction} from './storage-actions.mjs';
import {delivery,current,generationQueue,channelRecipient} from './channel-push.mjs';
import {verifyExchange,confirmedLinked,confirmedReplacement,session,generation,reviewerIdentity,targetReviewer} from '../admission/gate.ts';
import {movePrimary,dispatch} from './direct-core.mjs';
import {Store} from './store.mjs';
import app from './private.generated.txt';
import ui from './ui.generated.json';
const origin='https://covo-talk.web.app';
const policy=env=>({active:true,allowLinked:true,pin:env.PUBLIC_KEY,apiKey:env.FIREBASE_WEB_KEY});
const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Authorization,X-Device,X-File,Content-Type','Access-Control-Max-Age':'600','Cache-Control':'no-store',Vary:'Origin'};
const reject=(status=403)=>new Response(null,{status,headers});
// Attachments can be 16 KiB each. Bound the temporary reads kept by
// one synchronous presence event, including the first scan after wake.
const maxPresenceSessions=256;
function readPresenceSession(ws,sessions){
 if(sessions?.has(ws))return sessions.get(ws);
 const session=ws.deserializeAttachment();
 if(sessions&&sessions.size<maxPresenceSessions)sessions.set(ws,session);
 return session;
}
function writePresenceSession(ws,session,sessions){
 ws.serializeAttachment(session);
 if(sessions?.has(ws))sessions.set(ws,session);
}
export class DirectSignals{
 constructor(state,env){this.state=state;this.env=env;this.afterCommit=generationQueue(generation)}
 async alarm(){
  this.alarmAt=null;
  const now=Date.now();
  const sessions=new Map();
  const due=[],latest=new Map(),{deadlines}=this.presenceIndexes(sessions);
  for(const [ws,deadline] of deadlines){
   if(deadline>now)continue;
   deadlines.delete(ws);
   const s=readPresenceSession(ws,sessions);
   if(!s?.presenceUntil)continue;
   if(s.presenceUntil>now){
    deadlines.set(ws,s.presenceUntil);
    continue;
   }
   due.push([ws,s]);
   const ended=this.lastOnlineAt(s,s.presenceUntil);
   if(Number.isFinite(ended))latest.set(s.uid,Math.max(latest.get(s.uid)??0,ended));
  }
  // Every already-expired device for this account uses the same last activity.
  // Publish immediately even if several close callbacks have yet to run.
  for(const [ws,s] of due){
   writePresenceSession(ws,{...s,presenceStatus:'offline',presenceUntil:0,foreground:false},sessions);
   this.presence(ws,{closing:true,lastOnline:latest.get(s.uid)},sessions);
   ws.close(1000,'presence expired');
  }
  await this.inbox.remind();
 }
 presenceIndexes(sessions){
  if(!this._presenceIndexes){
   const deadlines=new Map(),byUid=new Map();
   // Only routing and deadlines survive the event. Attachments shared
   // with the caller stay in that event's short-lived collection.
   for(const ws of this.state.getWebSockets()){
    const current=readPresenceSession(ws,sessions);
    this.indexPresenceSocket(byUid,current?.uid,ws);
    if(current?.presenceUntil)deadlines.set(ws,current.presenceUntil);
   }
   this._presenceIndexes={deadlines,byUid};
  }
  return this._presenceIndexes;
 }
 nextPresenceAlarm(){
  let next=Infinity;
  for(const deadline of this.presenceIndexes().deadlines.values())next=Math.min(next,deadline);
  return next;
 }
 async writeAlarm(deadline){
  if(this.alarmAt===deadline)return;
  this.alarmAt=deadline;
  try{
   if(Number.isFinite(deadline))await this.state.storage.setAlarm(deadline);
   else await this.state.storage.deleteAlarm();
  }catch(error){
   if(this.alarmAt===deadline)this.alarmAt=null;
   throw error;
  }
 }
 async armPresence(deadline,renewal,now,hint){
  if(this.alarmAt==null){
   // Use the hint only on a cold start. During an alarm or after a storage
   // failure a renewal may need to restore the schedule immediately.
   if(this.alarmAt===undefined&&hint>now+presencePulse/2&&hint<=deadline)return;
   const stored=await this.state.storage.getAlarm();
   this.alarmAt??=stored??Infinity;
  }
  const scheduled=this.alarmAt;
  if(deadline<scheduled){
   await this.writeAlarm(this.nextPresenceAlarm());
   return;
  }
  // Near the scheduled wake, move it only if both kinds of work are
  // sufficiently far ahead. This bounds how often renewals write.
  if(!renewal||scheduled<=now||scheduled-now>presencePulse/2)return;
  const later=scheduled+presenceLease/2;
  const earliest=this.nextPresenceAlarm();
  if(earliest<later)return;
  const next=Math.min(earliest,this.inbox.nextReminderAlarm());
  if(next>=later)await this.writeAlarm(next);
 }
 dmForeground=new Map();
 foregroundFor(uid,device,room,seq){
  // A browser can lose focus before its WebSocket state changes. Only suppress
  // a direct-message push when this device handled that exact arrival.
  if(room.startsWith('dm/')&&(this.dmForeground.get(JSON.stringify([uid,device,room,seq]))??0)<=Date.now())return false;
  return this.state.getWebSockets().some(ws=>{
  const s=ws.deserializeAttachment();
  return ws.readyState===1&&s?.uid===uid&&s.device===device&&s.foreground===true&&(!s.presenceLease||s.presenceUntil>Date.now());
  });
 }
 get inbox(){return this._inbox??=new NextPush(this.state,this.env.DIRECT,
  (...args)=>this.foregroundFor(...args),()=>this.nextPresenceAlarm(),deadline=>this.writeAlarm(deadline))}
 get presenceHistory(){
  if(!this._presenceHistory){
   this._presenceHistory=this.state.storage.sql;
   this._presenceHistory.exec('CREATE TABLE IF NOT EXISTS last_online (uid TEXT PRIMARY KEY, seen INTEGER NOT NULL)');
  }
  return this._presenceHistory;
 }
 presenceHistoryCache=new Map();
 lastOnlineFor(ids){
  // Cache raw timestamps only. Callers supply the authorized, offline IDs.
  // All writes and deletions of these rows invalidate the corresponding entry.
  const cache=this.presenceHistoryCache;
  const known=new Map(),missing=[];
  for(const uid of ids){
   if(cache.has(uid))known.set(uid,cache.get(uid));
   else missing.push(uid);
  }
  if(missing.length){
   const rows=new Map([...this.presenceHistory.exec('SELECT uid,seen FROM last_online WHERE uid IN (SELECT value FROM json_each(?))',JSON.stringify(missing))]
    .map(row=>[row.uid,row.seen]));
   for(const uid of missing){
    const seen=rows.get(uid);
    known.set(uid,seen);
    cache.set(uid,seen);
    if(cache.size>2048)cache.delete(cache.keys().next().value);
   }
  }
  return [...known].filter(([,seen])=>seen!==undefined);
 }
 indexPresenceSocket(index,uid,ws){
  if(!uid)return;
  let sockets=index.get(uid);
  if(!sockets)index.set(uid,sockets=new Set());
  sockets.add(ws);
 }
 removePresenceSocket(uid,ws){
  const indexes=this._presenceIndexes;
  if(!indexes)return;
  indexes.deadlines.delete(ws);
  const sockets=indexes.byUid.get(uid);
  sockets?.delete(ws);
  if(sockets?.size===0)indexes.byUid.delete(uid);
 }
 endSession(ws,session,code){
  const now=Math.min(Date.now(),session.presenceUntil||Infinity);
  try{
   this.presence(ws,{closing:true,lastOnline:this.lastOnlineAt(session,now)},new Map([[ws,session]]));
  }finally{
   this.removePresenceSocket(session.uid,ws);
   // Do not keep the session routable while waiting for the close callback.
   ws.serializeAttachment({ended:true});
   ws.close(code,'access');
  }
 }
 lastOnlineAt(s,now){
  if(s?.hidden||!s?.friends)return;
  const ended=s.presenceStatus==='idle'?Math.min(now,s.presenceAt):s.presenceStatus==='online'||!s.presenceLease?now:0;
  if(ended)return Math.max(ended,s.previousOnlineAt??0);
 }
 saveLastOnline(uid,seen){
  const cache=this.presenceHistoryCache;
  const saved=cache.get(uid);
  if(saved>=seen)return saved;
  cache.delete(uid);
  try{
   const changed=[...this.presenceHistory.exec(`INSERT INTO last_online(uid,seen) VALUES (?,?)
    ON CONFLICT(uid) DO UPDATE SET seen=excluded.seen WHERE excluded.seen>last_online.seen RETURNING seen`,uid,seen)];
   if(!changed.length)return this.lastOnlineFor([uid])[0]?.[1]??seen;
   cache.set(uid,seen);
   if(cache.size>2048)cache.delete(cache.keys().next().value);
  }catch{}
  return seen;
 }
 sentPresence=new WeakMap();
 completePresence=new WeakSet();
 sendPresenceDelta(ws,uid,status,until,lastSeen,now,payloads){
  const delivered=this.sentPresence.get(ws)??new Map();
  const previous=delivered.get(uid);
  // TTL travels in seconds. Compare against the last sent deadline so that
  // sub-second changes cannot accumulate, and never hide an imminent expiry.
  if(previous?.status===status&&(status==='offline'?
   (lastSeen??-1)<=(previous.lastSeen??-1):previous.until>now+1000&&Math.abs(previous.until-until)<1000))return;
  try{
   const ttl=Math.ceil(Math.max(0,until-now)/1000);
   const key=status+':'+ttl+':'+(lastSeen??'');
   let payload=payloads?.get(key);
   if(payload===undefined){
    payload=JSON.stringify({presence:[],uid,status,connected:status!=='offline',ttl,lastSeen});
    payloads?.set(key,payload);
   }
   ws.send(payload);
  }catch{this.completePresence.delete(ws);return}
  // Keep the last delivered state on this socket. A new or hibernated
  // connection can safely receive an extra event.
  delivered.delete(uid);
  delivered.set(uid,{status,until,lastSeen});
  if(delivered.size>presenceDeliveryLimit){this.completePresence.delete(ws);delivered.delete(delivered.keys().next().value)}
  this.sentPresence.set(ws,delivered);
 }
 presence(ws,{closing=false,snapshotOnly=false,repeatRoster=false,lastOnline,snapshot=!closing}={},sessions=this._presenceIndexes?undefined:new Map()){
  const a=readPresenceSession(ws,sessions);
  if(!a?.friends||snapshotOnly&&a.waitingForPresenceRoster)return;
  const now=Date.now();
  const audience=new Set(a.friends),index=this.presenceIndexes(sessions).byUid;
  const peers=[],presence=new Map(),devices=[];
  const relevant=snapshotOnly?audience:new Set([...audience,a.uid]);
  for(const uid of relevant){
   for(const w of index.get(uid)??[]){
    if(w===ws||w.readyState!==1)continue;
    const b=readPresenceSession(w,sessions);
    if(b?.uid!==uid||uid!==a.uid&&!b.friends?.includes(a.uid))continue;
    if(uid!==a.uid&&!snapshotOnly)peers.push([w,b]);
    const status=socketStatus(b,now);
    if(status==='offline')continue;
    const remaining=presenceRemaining(b,now);
    const previous=presence.get(uid);
    presence.set(uid,{status:status==='online'||previous?.status==='online'?'online':'idle',
     remaining:Math.max(previous?.remaining??0,remaining)});
    if(!snapshotOnly&&uid===a.uid)devices.push({socket:w,session:b,audience:new Set(b.friends),status,remaining});
   }
  }
  if(snapshot&&!a.waitingForPresenceRoster)try{
   const seen=a.friends.filter(uid=>presence.has(uid));
   // Only identical roster retries on an already primed socket qualify.
   // Recompute reciprocal access and exact expiry before comparing. Never
   // move the periodic repair deadline forward when no frame was sent.
   const previous=this.sentPresence.get(ws);
   if(repeatRoster&&snapshotOnly&&previous&&this.completePresence.has(ws)
     &&now-a.presenceSnapshotAt<presenceSnapshotInterval
     &&seen.length===[...previous.values()].filter(item=>item.status!=='offline').length
     &&seen.every(uid=>{
      const item=previous.get(uid),current=presence.get(uid);
      return item?.status===current.status&&item.until===now+current.remaining&&item.until>now+1000;
     }))return;
   let lastSeen;
   if(a.presenceHistory&&(!snapshotOnly||repeatRoster&&!this.completePresence.has(ws)))try{
    lastSeen=this.lastOnlineFor(a.friends.filter(uid=>!presence.has(uid)));
   }catch{}
   ws.send(JSON.stringify({presence:seen,away:seen.filter(uid=>presence.get(uid).status==='idle'),
    ttl:seen.map(uid=>Math.ceil(presence.get(uid).remaining/1000)),lastSeen,
    renewViaDm:a.presenceLease&&!a.presenceSnapshotAt?true:undefined}));
   this.sentPresence.set(ws,new Map(seen.slice(0,presenceDeliveryLimit).map(uid=>{
    const {status,remaining}=presence.get(uid);
    return [uid,{status,until:now+remaining}];
   })));
   if(seen.length<=presenceDeliveryLimit&&(!a.presenceHistory||lastSeen!==undefined||snapshotOnly&&this.completePresence.has(ws)))this.completePresence.add(ws);
   else this.completePresence.delete(ws);
   writePresenceSession(ws,{...a,presenceSnapshotAt:now},sessions);
  }catch{this.completePresence.delete(ws)}
  if(snapshotOnly)return;
  const own=closing?'offline':socketStatus(a,now);
  if(own!=='offline')devices.push({audience,status:own,remaining:presenceRemaining(a,now)});
  let seen;
  if(Number.isFinite(lastOnline)){
   if(!devices.length)seen=this.saveLastOnline(a.uid,Math.floor(lastOnline/1000));
   else{
    // Pass the best known activity to a surviving device. This also survives
    // hibernation when only an idle device remains and disconnects later.
    const survivor=devices.find(device=>device.socket);
    if(survivor&&lastOnline>(survivor.session.previousOnlineAt??0)){
     writePresenceSession(survivor.socket,{...survivor.session,previousOnlineAt:lastOnline},sessions);
    }
   }
  }
  const states=new Map(),payloads=new Map();
  for(const [w,b] of peers){
   let visible=states.get(b.uid);
   if(!visible){
    // Each contributing device must be visible to this recipient, as in the snapshot.
    let status='offline',remaining=0;
    for(const device of devices){
     if(!device.audience.has(b.uid))continue;
     status=status==='online'||device.status==='online'?'online':'idle';
     remaining=Math.max(remaining,device.remaining);
    }
    visible={status,until:remaining?now+remaining:0};
    states.set(b.uid,visible);
   }
   this.sendPresenceDelta(w,a.uid,visible.status,visible.until,b.presenceHistory?seen:undefined,now,payloads);
  }
 }
 receiptRoom(room){
  return this.env.DIRECT.prepare('SELECT r.epoch,coalesce(v.revision,0) revision,(SELECT config FROM next_ops WHERE id=1) serviceConfig FROM rooms r JOIN servers sr ON sr.id=r.id AND sr.closed=0 LEFT JOIN channel_versions v ON v.room=r.id WHERE r.id=?').bind(room).first();
 }
 // Send the first expired-lease hint immediately. Remember missed
 // changes until authenticated history binds again. A short retry window
 // lets a future event recover if the first history request failed.
 expiredChannelHint(ws,a,now){
  if(!a.coalesceReauth)return {room:a.room,resync:true};
  if(a.reauth?.room===a.room&&a.reauth.until>now){
   if(!a.reauth.dirty){
    a.reauth.dirty=true;
    ws.serializeAttachment(a);
   }
   return null;
  }
  const dirty=a.reauth?.room===a.room&&a.reauth.dirty===true;
  a.reauth={room:a.room,until:now+1000,dirty};
  ws.serializeAttachment(a);
  return {room:a.room,resync:true};
 }
 queueReceipt(data){
  return new Promise(resolve=>{
   let batch=this.receiptBatch;
   if(!batch){
    batch=this.receiptBatch={entries:[]};
    // Collect work already arriving this turn. Do not wait for a batch to fill.
    batch.timer=setTimeout(()=>this.flushReceipts(batch),0);
   }
   batch.entries.push({data,resolve});
   if(batch.entries.length>=16)this.flushReceipts(batch);
  });
 }
 async flushReceipts(batch){
  if(this.receiptBatch!==batch)return;
  this.receiptBatch=undefined;
  clearTimeout(batch.timer);
  try{
   const byRoom=new Map();
   for(const {data} of batch.entries){
    const room=data.packet.room;
    if(!byRoom.has(room))byRoom.set(room,[]);
    byRoom.get(room).push(data);
   }
   const sockets=this.state.getWebSockets();
   const linked=sockets.some(ws=>{
    const attachment=ws.deserializeAttachment();
    return attachment?.linked&&byRoom.has(attachment.room);
   });
   // No completed authorization snapshot is reused for a later burst.
   const generation=linked?this.afterCommit(batch.entries[0].data.token,true).catch(()=>null):null;
   const snapshots=await Promise.all([...byRoom].map(async ([room,items])=>{
    try{
     const row=await this.receiptRoom(room);
     return [room,items.filter(({packet})=>row?.epoch===packet.row.epoch&&row.revision===packet.revision),
      row?.serviceConfig?JSON.parse(row.serviceConfig):null];
    }catch{return [room,[],null]}
   }));
   const version=await generation;
   const validated=new Map(snapshots.map(([room,items,service])=>[room,{items,service}]));
   for(const ws of sockets){
    const a=ws.deserializeAttachment(),snapshot=validated.get(a?.room);
    if(ws.readyState!==1||!a?.push||!snapshot||snapshot.service&&!permitted(snapshot.service,a.uid,{op:'channel'}))continue;
    const messages=[];
    let renew=false,resync=false;
    const now=Date.now();
    for(const {packet,bind} of snapshot.items){
     packet.valid=true;
     packet.generation=version;
     if(bind&&a.uid===bind.uid&&a.device===bind.device&&a.client===bind.client&&a.room===bind.room&&a.epoch===bind.epoch&&
        (!a.linked||current(a.generation,version))){
      a.until=Math.max(a.until??0,bind.until);
      renew=true;
     }
     if(!channelRecipient(a,packet))continue;
     if(!(a.until>now)){resync=true;continue}
     messages.push({room:a.room,epoch:a.epoch,revision:packet.revision,change:packet.change,
      ackDevice:bind?.uid===a.uid?bind.device:undefined});
    }
    if(renew)ws.serializeAttachment(a);
    const hint=resync?this.expiredChannelHint(ws,a,now):null;
    if(hint)messages.push(hint);
    try{
     if(a.receiptBatch&&messages.length>1){
      const {room,epoch,revision}=messages[0];
      const changes=messages.filter(message=>message.change).map(({change,ackDevice})=>({change,ackDevice}));
      ws.send(JSON.stringify({receiptBatch:{room,epoch,revision,changes,resync:!!hint||undefined}}));
     }else for(const message of messages)ws.send(JSON.stringify(message));
    }catch{}
   }
  }finally{for(const {resolve} of batch.entries)resolve()}
 }
 async fetch(req){
  if(req.method==='POST'){
   if(req.url.startsWith('https://signals.internal/beta/'))return authorization(this.state.storage,req);
   const targets=new Map();
   const data=await req.json(),{bind,packet}=data;
   // Only the reader's desktop endpoints need this cursor when not watching
   // the room. The ordinary channel delta can be limited to active viewers.
   if(data.desktopRead){
    const {uid,rows}=data.desktopRead;
    const frame=JSON.stringify({desktopRead:rows});
    for(const ws of this.state.getWebSockets()){
     const a=ws.deserializeAttachment();
     if(ws.readyState===1&&a?.desktop&&a.uid===uid)try{ws.send(frame)}catch{}
    }
   }
   if(packet?.change?.seen&&!packet.change.likes&&data.token&&(!bind||bind.renew)&&
      !data.alert&&!data.reminder&&data.notices?.length===1&&data.notices[0][0]===null){
    await this.queueReceipt(data);
    return new Response(null,{status:204});
   }
   if(data.serviceUpdate){
    for(const ws of this.state.getWebSockets()){
     const uid=ws.deserializeAttachment()?.uid;
     if(uid)try{ws.send(JSON.stringify({service:statusFor(data.serviceUpdate,uid)}))}catch{}
    }
    return new Response(null,{status:204});
   }
   if(data.visibility){
    const {uid,hidden}=data.visibility;
    for(const w of this.state.getWebSockets()){
     const a=w.deserializeAttachment();
     if(a?.uid!==uid||!!a.hidden===hidden)continue;
     if(hidden)this.presence(w,{closing:true});
     w.serializeAttachment({...a,hidden});
     if(!hidden)this.presence(w);
    }
    return new Response(null,{status:204});
   }
   if(data.deviceLogout){
    const {uid,device,cutoff}=data.deviceLogout;
    this.inbox.sql.exec('DELETE FROM subscribers WHERE uid=? AND device=?',uid,device);
    for(const ws of this.state.getWebSockets()){
     const a=ws.deserializeAttachment();
     if((a?.uid===uid||a?.pending===uid)&&a?.device===device&&a.at<=cutoff)this.endSession(ws,a,4004);
    }
    return new Response(null,{status:204});
   }
   if(data.retired){
    const {uid,device}=data.retired;
    this.inbox.sql.exec('DELETE FROM subscribers WHERE uid=? AND device=?',uid,device);
    for(const ws of this.state.getWebSockets()){
     const a=ws.deserializeAttachment();
     if((a?.uid===uid||a?.pending===uid)&&a?.device===device)this.endSession(ws,a,4004);
    }
   }
   if(data.roster){
    const {uid,client,friends}=data.roster;
    const sessions=new Map();
    const {byUid}=this.presenceIndexes(sessions);
    for(const w of byUid.get(uid)??[]){
     const a=readPresenceSession(w,sessions);
     if(w.readyState===1&&a?.uid===uid&&a.client===client&&a.friends){
      const members=new Set(friends);
      const removed=new Set(a.friends.filter(peer=>!members.has(peer)));
      const first=a.waitingForPresenceRoster||!a.presenceSnapshotAt;
      const changed=first||removed.size>0||a.friends.length!==members.size||a.hidden!==data.roster.hidden;
      writePresenceSession(w,{...a,friends,hidden:data.roster.hidden,waitingForPresenceRoster:false},sessions);
      this.presence(w,{snapshotOnly:!changed,repeatRoster:!changed},sessions);
      if(removed.size){
       for(const id of removed)for(const peer of byUid.get(id)??[]){
        if(peer.readyState===1)this.presence(peer,{snapshotOnly:true},sessions);
       }
      }
     }
    }
    return new Response(null,{status:204});
   }
   if(data.settings){
    try{
     const result=await this.inbox.settings(data.uid,data.device,data.settings);
     if(data.settings.op==='desktopPair'&&result.paired){
      // Only wake matching code windows. The browser still checks its own endpoint.
      const frame=JSON.stringify({browserPaired:data.settings.token.slice(0,6)});
      for(const ws of this.state.getWebSockets())try{
       const session=ws.deserializeAttachment();
       if(ws.readyState===1&&session?.uid===data.uid&&!session.desktop)ws.send(frame);
      }catch{}
     }
     return Response.json(result);
    }catch{return reject()}
   }
   if(data.disconnect){
    this.inbox.purge(data.disconnect);
    for(const ws of this.state.getWebSockets()){
     const a=ws.deserializeAttachment();
     if((a?.uid===data.disconnect||a?.pending===data.disconnect)&&(!data.cutoff||!(a.at>data.cutoff))){
      this.endSession(ws,a,data.cutoff?4004:4003);
     }
    }
    if(data.erased){
     this.presenceHistoryCache.delete(data.disconnect);
     this.presenceHistory.exec('DELETE FROM last_online WHERE uid=?',data.disconnect);
    }
    return new Response(null,{status:204});
   }
   for(const [uid,room='',skip] of data.notices??data){
    if(!targets.has(uid))targets.set(uid,[]);
    targets.get(uid).push([JSON.stringify(room),skip]);
   }
   if(data.reminder)await this.inbox.plan(data.reminder);
   const sockets=this.state.getWebSockets();
   let sendDesktop;
   if(data.alert){
    const {room,seq,author}=data.alert;
    const recipients=[...targets.keys()].filter(id=>id!==author);
    const receipt=this.inbox.schedule(room,seq,recipients);
    if(recipients.length)sendDesktop=()=>this.state.waitUntil(desktopArrivals(this.env.DIRECT,sockets,room,seq,recipients,receipt));
   }
   if(packet){
    // Recheck after commit. A stale publish or failed check can only trigger
    // an authenticated history refresh, never deliver the recipient envelope.
    try{
     const linked=sockets.some(ws=>{const a=ws.deserializeAttachment();return a?.linked&&a.room===packet.room&&(packet.change||targets.has(a.uid))});
     const [version,row]=await Promise.all([
       linked?this.afterCommit(data.token,!!packet.change?.seen):null,
       this.receiptRoom(packet.room)
     ]);
     packet.valid=row?.epoch===packet.row.epoch&&row.revision===packet.revision;
     packet.generation=version;
     if(row?.serviceConfig)packet.service=JSON.parse(row.serviceConfig);
    }catch{packet.valid=false}
   }
   for(const ws of sockets){
    if(ws.readyState!==1)continue;
    const a=ws.deserializeAttachment();
    if(data.desktopWithdraw&&a?.desktop&&targets.has(a.uid)){
     try{ws.send(JSON.stringify({desktopWithdraw:data.desktopWithdraw}))}catch{}
    }
    if(bind&&a?.uid===bind.uid&&a.device===bind.device&&a.client===bind.client&&a.push){
     // Publishing or advancing a receipt already verifies this device. Never switch rooms or cross
     // a generation change while renewing an existing subscription.
     if(!bind.renew){
      const catchUp=a.reauth?.room===bind.room&&a.reauth.dirty;
      delete a.reauth;
      Object.assign(a,bind);ws.serializeAttachment(a);
      // Events missed while history was in flight can be newer than its
      // snapshot. Request one more authenticated catch-up after rebinding.
      if(catchUp)try{ws.send(JSON.stringify({room:a.room,resync:true}))}catch{}
     }
     else if(packet?.valid&&a.room===bind.room&&a.epoch===bind.epoch&&(!a.linked||(current(a.generation,packet.generation)))){
      a.until=bind.until;ws.serializeAttachment(a);
     }
    }
    if(packet?.service&&!permitted(packet.service,a?.uid,{op:'channel'}))continue;
    if(packet?.change&&a?.push&&a.room===packet.room){
     const d=delivery(a,packet,Date.now());
     if(d?.row)try{ws.send(JSON.stringify({room:a.room,epoch:a.epoch,revision:packet.revision,change:packet.change,ackDevice:bind?.uid===a.uid?bind.device:undefined}))}catch{}
     // A quiet channel can outlive its four-minute delivery authorization.
     // Never send receipt details after expiry. Ask the client to reauthorize.
     else if(packet.change.seen&&channelRecipient(a,packet)){
      const hint=this.expiredChannelHint(ws,a,Date.now());
      if(hint)try{ws.send(JSON.stringify(hint))}catch{}
     }
     if(!targets.has(a.uid))continue;
    }
    for(const [event,skip] of targets.get(a?.uid)??[]){
     if(a.client!==skip)try{
      const delta=packet&&!packet.change&&a.push&&event===JSON.stringify(packet.room)&&(delivery(a,packet,Date.now())??{room:packet.room,resync:true,
       ...(!a.room&&packet.valid&&Object.hasOwn(packet.boxes,a.device)?
        {after:packet.row.seq,epoch:packet.row.epoch,revision:packet.revision}:{})});
      if(delta?.resync&&packet.valid&&!(a.until>Date.now())&&channelRecipient(a,packet)){
       const hint=this.expiredChannelHint(ws,a,Date.now());
       if(hint)ws.send(JSON.stringify(hint));
       continue;
      }
      if(a.ownRead&&data.ack?.uid===a.uid&&event===JSON.stringify(data.ack.room))ws.send(JSON.stringify({ownRead:data.ack.seq,room:data.ack.room}));
      else if(a.push&&data.alert?.room?.startsWith('dm/')&&data.alert.author!==a.uid&&event===JSON.stringify(data.alert.room))
       ws.send(JSON.stringify({room:data.alert.room,dmArrival:data.alert.seq}));
      else ws.send(delta?JSON.stringify(delta):event)
     }catch{}
    }
   }
   // Send the chat delta first so an open conversation can share the
   // verified, decrypted row with its notification. Never delay the delta.
   sendDesktop?.();
   return new Response(null,{status:204});
  }
  const [client,server]=Object.values(new WebSocketPair());
  this.state.acceptWebSocket(server);
  server.serializeAttachment({started:Date.now()});
  return new Response(null,{status:101,webSocket:client});
 }
 async pulsePresence(ws,a,presenceStatus,activityAge){
  const now=Date.now(),presenceAt=now-Math.min(3600,activityAge)*1000;
  const presenceUntil=presenceStatus==='offline'?0:now+presenceLease;
  const updated={...a,presenceStatus,presenceUntil,presenceAt,...(presenceStatus==='offline'?{foreground:false}:{})};
  ws.serializeAttachment(updated);
  const transitioned=a.presenceStatus!==presenceStatus;
  const snapshotDue=now-(a.presenceSnapshotAt??0)>=presenceSnapshotInterval;
  const sessions=transitioned||presenceUntil&&snapshotDue?new Map([[ws,updated]]):undefined;
  if(presenceUntil)this.presenceIndexes(sessions).deadlines.set(ws,presenceUntil);
  else this._presenceIndexes?.deadlines.delete(ws);
  // Peers need the status transition immediately. The sending device
  // receives its own list on roster changes or the usual catch-up pulse.
  if(transitioned)this.presence(ws,{snapshot:snapshotDue,lastOnline:presenceStatus==='offline'?this.lastOnlineAt(a,now):undefined},sessions);
  else if(presenceUntil&&snapshotDue)this.presence(ws,{snapshotOnly:true},sessions);
  if(!presenceUntil)return;
  const knownAlarm=this.alarmAt;
  const hint=a.presenceUntil>now&&a.presenceUntil<=presenceUntil?a.presenceAlarmHint:undefined;
  await this.armPresence(presenceUntil,!!a.presenceUntil,now,hint);
  const observed=this.alarmAt;
  if(observed===knownAlarm||observed===hint||!(observed>now+presencePulse/2&&observed<=presenceUntil))return;
  // Hibernation keeps the attachment. Only checkpoint a newly read or
  // rescheduled alarm, and keep any concurrent updates to this socket.
  const current=ws.deserializeAttachment();
  if(ws.readyState===1&&current?.presenceUntil===presenceUntil&&current.presenceStatus===presenceStatus){
   try{ws.serializeAttachment({...current,presenceAlarmHint:observed})}catch{}
  }
 }
 async webSocketMessage(ws,data){
  try{
   const a=ws.deserializeAttachment();
   if(a?.ended)return;
   const pulse=a.uid&&a.presenceLease&&typeof data==='string'&&/^presence:(online|idle|offline)(?::(\d{1,4}))?$/.exec(data);
   if(pulse){
    await this.pulsePresence(ws,a,pulse[1],Number(pulse[2]??0));
    return;
   }
   if(a.uid&&a.desktop&&typeof data==='string'&&data.startsWith('desktop-ok:')&&data.length===47){
    this.inbox.acknowledge(data.slice(11),ws);
    return;
   }
   if(a.uid&&typeof data==='string'&&data.startsWith('dm-shown:')&&data.length<280){
    let room,seq,activityAge;
    try{[room,seq,activityAge]=JSON.parse(data.slice(9))}catch{return}
    if(typeof room!=='string'||!room.startsWith('dm/')||!Number.isSafeInteger(seq)||seq<1)return;
    const key=JSON.stringify([a.uid,a.device,room,seq]);
    if(this.dmForeground.size>=2048)this.dmForeground.delete(this.dmForeground.keys().next().value);
    this.dmForeground.set(key,Date.now()+5000);
    if(a.presenceLease&&a.presenceStatus==='online'&&Number.isSafeInteger(activityAge)&&activityAge>=0&&activityAge<=3600)
     await this.pulsePresence(ws,a,'online',activityAge);
    return;
   }
   if(a.uid&&(data==='foreground'||data==='background')){
    ws.serializeAttachment({...a,foreground:data==='foreground'});return;
   }
   if(a.uid&&data==='leave'){delete a.reauth;ws.serializeAttachment({...a,room:null});return}
   if(a.pending||a.uid||a.started<Date.now()-30000||typeof data!=='string'||data.length>12000)throw Error();
   const {token,proof,body}=JSON.parse(data);
   const {op,client,push,desktop,social,ownRead,presenceHistory,receiptBatch,coalesceReauth,presenceLease:clientLease}=JSON.parse(body);
   if(op!=='watch'||!/^[-a-f0-9]{36}$/.test(client))throw Error();
   ws.serializeAttachment({pending:true});
   const s=await session(token,proof,policy(this.env),fetch,body);
   if(!s)throw Error();
   if(s.signedOut)return ws.close(4004,'access');
   ws.serializeAttachment({pending:s.uid,device:s.device,at:s.at});
   if(await blocked(this.env.DIRECT,s.uid,s.at))return ws.close(4004,"access");
   if(ws.deserializeAttachment()?.pending!==s.uid)return;
   ws.serializeAttachment({uid:s.uid,at:s.at,presenceAt:Date.now(),...(social?{friends:[],waitingForPresenceRoster:true}:{}),device:s.device,client,presenceHistory:presenceHistory===true,presenceLease:clientLease===true,ownRead:ownRead===true,receiptBatch:receiptBatch===true,coalesceReauth:coalesceReauth===true,push:push===true,...(desktop===true&&push===true?{desktop:true}:{}),linked:s.parent!==s.device});
   if(this._presenceIndexes)this.indexPresenceSocket(this._presenceIndexes.byUid,s.uid,ws);
   ws.send('null');
  }catch{ws.close(4003,'access')}
 }
 webSocketClose(ws){
  const a=ws.deserializeAttachment();
  try{
   this.presence(ws,{closing:true,lastOnline:this.lastOnlineAt(a,Math.min(Date.now(),a?.presenceUntil||Infinity))},new Map([[ws,a]]));
  }finally{
   this.removePresenceSocket(a?.uid,ws);
   ws.close(1000);
  }
 }
}
export default {
 scheduled(_event,env,ctx){ctx.waitUntil(pruneDiagnostics(env.DIRECT))},
 async fetch(req,env,ctx){
  if(['/windows/beta/confirm','/windows/beta/status'].includes(new URL(req.url).pathname))return confirmBeta(req,env.SIGNALS.get(env.SIGNALS.idFromName('covo-next-chat-v1')));
  if(req.headers.get('Origin')!==origin)return reject();
  const path=new URL(req.url).pathname;
  if(path==="/release"&&req.method==="GET"&&/^[a-f0-9]{64}$/.test(env.PRIVATE_CHAT_REV??""))
  return Response.json({chat:env.PRIVATE_CHAT_REV,ui:env.PRIVATE_UI_REV},{headers});
  const signals=env.SIGNALS.get(env.SIGNALS.idFromName('covo-next-chat-v1'));
  if(path==='/watch'&&req.method==='GET'&&req.headers.get('Upgrade')?.toLowerCase()==='websocket')return signals.fetch(req);
  const startup=path==='/startup';
  if(path!=='/direct'&&!startup)return reject();
  if(req.method==='OPTIONS'&&!startup)return reject(204);
  const fileHeader=req.headers.get('X-File');
  if(req.method!=='POST'||Number(req.headers.get('Content-Length'))>(startup?10000:fileHeader?25165840:128000))return reject();
  try{
   let token=req.headers.get('Authorization')?.match(/^Bearer ([\w.\-]+)$/)?.[1];
   let proof=req.headers.get('X-Device');
   let body;
   if(startup){
    // Only this fixed, read-only request can use the alternative wire format.
    // Both formats go through the same device, session and maintenance checks.
    if(fileHeader||token||proof||req.headers.get('Content-Type')?.split(';')[0]!=='text/plain')return reject();
    const wire=await req.text();
    if(wire.length>10000)return reject();
    const value=JSON.parse(wire);
    if(!value||Object.keys(value).length!==2||typeof value.token!=='string'||typeof value.proof!=='string'
      ||!(/^[\w.-]{1,8192}$/.test(value.token))||!(/^\d{13}\.[\w-]{86}$/.test(value.proof)))return reject();
    token=value.token;proof=value.proof;
    body='{"op":"app","ui":true}';
   }else{
    if(!token)return reject();
    body=fileHeader??await req.text();
   }
   if(body.length>128000)return reject();
   const p=JSON.parse(body);
   if(body.length>96000&&!(p.op==='channel'&&p.cmd==='art'&&p.action==='create'))return reject();
   if((p.op==='finishPrimary'||p.op==='finishLinked')&&!fileHeader){
    const reviewer=await reviewerIdentity(token,'rights',undefined,async(uid,at,fields)=>{
     await authorize(env.DIRECT,uid,at,fields,{cmd:'rights'});
     if(!fields.registrationSigner?.booleanValue||!(fields.manageGrants?.booleanValue||fields.registrationAllowed?.booleanValue))throw Error('access');
     return uid;
    });
    const store=new Store(env.DIRECT);
    if(p.op==='finishLinked'){
     await confirmedLinked(token,env.PUBLIC_KEY,p.uid,p.old,reviewer,p.slot);
     await retireDevice(env.DIRECT,p.uid,p.old);
    }else{
    const keys=await confirmedReplacement(token,env.PUBLIC_KEY,p.uid,p.old,reviewer);
    await movePrimary(store,p.uid,p.old,keys.deviceId,keys.deviceSigningPublicKey,Math.floor(Date.now()/1000)+1);
    }
    const notices=(await store.run('SELECT DISTINCT uid FROM members WHERE room IN (SELECT room FROM members WHERE uid=?)',p.uid)).map(a=>[a.uid,null]);
    const done=await signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({retired:{uid:p.uid,device:p.old},notices})});
    return done.ok?Response.json({ok:true},{headers}):reject(503);
   }
   if(p.op==='standby'&&!fileHeader&&env.NEXT_AUTH_ADMIN){
    const {uid,at,active}=await reviewerIdentity(token,'rights',undefined,async(uid,at,fields)=>{
     await authorize(env.DIRECT,uid,at,fields,{cmd:'rights'});
     if(!fields.registrationSigner?.booleanValue||!(fields.manageGrants?.booleanValue||fields.registrationAllowed?.booleanValue))throw Error('access');
     if(['activate','add'].includes(p.mode)&&!['pin','cert','iv','box'].every(k=>fields.standby?.mapValue?.fields?.[k]?.stringValue===p.backup?.[k]))throw Error('changed');
     return {uid,at,active:fields.activePin?.stringValue};
    });
    if(!await verifyChange(env.PUBLIC_KEY,uid,token,p,active))return reject();
    const cutoff=Math.floor(Date.now()/1000);
    const task=(async()=>{
     // Deny stale chat sessions even if the admission write loses its response.
     if(p.mode==='activate')await env.DIRECT.prepare('UPDATE users SET cutoff=? WHERE uid=? AND cutoff<?').bind(cutoff,uid,cutoff).run();
     const revoked=p.mode==='activate'?settleSession(env.DIRECT,signals,env.NEXT_AUTH_ADMIN,uid,cutoff).catch(()=>false):Promise.resolve(true);
     ctx.waitUntil(revoked);
     const ack=await env.NEXT_AUTH_ADMIN.fetch('https://auth.internal/standby',{method:'POST',body:JSON.stringify({uid,at,mode:p.mode,backup:p.backup,previous:p.previous,active,cutoff})});
     if(!ack.ok)return false;
     return revoked;
    })();
    ctx.waitUntil(task.catch(()=>{}));
    return await task?Response.json({ok:true},{headers}):reject(503);
   }
   if(p.op==='control'&&!fileHeader){
    if(p.cmd==='windowsBeta'){
     await reviewerIdentity(token,'rights',undefined,async(uid,at,fields)=>{
      if(!betaAdmin(fields))throw Error('access');
      await authorize(env.DIRECT,uid,at,fields,{cmd:'rights'});
     },false);
     return await betaAction(p,signals,env.CHANNEL_MEDIA,headers);
    }
    if(p.cmd==='console'){
     const {flags}=await reviewerIdentity(token,'rights',undefined,(uid,at,fields)=>authorize(env.DIRECT,uid,at,fields,{cmd:'rights'}),false);
     if(!flags.canOpenConsole)return reject();
     return Response.json(ui.operator,{headers});
    }
    const {uid:actor,flags,version,recent}=await reviewerIdentity(token,p.cmd,p.data?.op,(uid,at,fields)=>authorize(env.DIRECT,uid,at,fields,p),requiresRecentControl(p));
    if(p.cmd==='rights')return Response.json(flags,{headers});
    if(p.cmd==='storage'){
     if(p.data?.op==='list')return Response.json(await inspectStorage(env.DIRECT,p.data,flags),{headers});
     const result=await storageAction(env.DIRECT,actor,version,flags,p.data);
     if(p.data?.op==='open')return Response.json(result,{headers:{...headers,'Cache-Control':'no-store'}});
     if(result.notices.length)ctx.waitUntil(signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({notices:result.notices})}));
     if(result.clean&&env.CHANNEL_MEDIA)ctx.waitUntil(channelFiles(new Store(env.DIRECT),env.CHANNEL_MEDIA,false).then(files=>files.sweep(result.cleanupTags)));
     return Response.json({ok:true},{headers});
    }
    if(p.cmd==='grants'||p.cmd==='audit'){
     const task=authority(env.DIRECT,actor,p,uid=>grantTarget(flags,uid,env.NEXT_AUTH_ADMIN,id=>targetReviewer(token,id)),{flags,version,recent,service:env.NEXT_AUTH_ADMIN});
     if(p.cmd==='grants'&&(p.data||recent))ctx.waitUntil(task.catch(()=>{}));
     return Response.json(await task,{headers});
    }
    p.version=version;
    if(['messageDelete','serverAdmin','serverDelete','serverEdit'].includes(p.cmd)){
     const notices=[];
     const store=new Store(env.DIRECT);
     const result=['messageDelete','serverEdit'].includes(p.cmd)?await moderate(env.DIRECT,actor,p,flags):await administer(store,actor,p,flags,(...args)=>notices.push(args));
     if(p.cmd==='messageDelete')for(const {uid} of await store.run("SELECT uid FROM members WHERE room=? AND role NOT IN ('ban','out')",p.data.channel))notices.push([uid,'edit/'+p.data.channel]);
     if(p.cmd==='serverEdit')for(const {uid} of await store.run("SELECT uid FROM members WHERE room=? AND role NOT IN ('ban','out')",p.uid))notices.push([uid,'guild']);
     if(notices.length)ctx.waitUntil(signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({notices,desktopWithdraw:p.cmd==='messageDelete'&&result.ok?{room:p.data.channel,id:p.data.target}:undefined})}));
     if(env.CHANNEL_MEDIA&&(p.cmd==='messageDelete'||result.stage==='complete'||p.data?.operation?.op==='deleteChannel'))ctx.waitUntil(channelFiles(store,env.CHANNEL_MEDIA,false).then(files=>files.sweep()));
     return Response.json(result,{headers});
    }
    if(['reports','operations','recovery','servers'].includes(p.cmd)){
     if(p.cmd==='operations'&&p.data?.op==='save'&&!env.NEXT_AUTH_ADMIN)return reject(503);
     let admissionSyncPending=false;
     const sync=async pending=>{
      try{await syncAdmission(env.DIRECT,env.NEXT_AUTH_ADMIN,pending)}
      catch(error){if(error.message!=='offline')throw error;admissionSyncPending=true}
     };
     const readOperations=p.cmd==='operations'&&p.data?.op==='read';
     const deferSync=async pending=>{
      let timeout;
      const task=sync(pending).catch(()=>{admissionSyncPending=true});
      ctx.waitUntil(task);
      // Keep the settings readable even if the separate intake service stalls.
      await Promise.race([task,new Promise(resolve=>{
       timeout=setTimeout(()=>{admissionSyncPending=true;resolve()},1200);
      })]);
      clearTimeout(timeout);
     };
     const work=moderate(env.DIRECT,actor,p,flags,readOperations?deferSync:sync).then(async result=>{
      if(p.cmd==='operations'&&p.data?.op==='save'){
       const serviceUpdate=await config(env.DIRECT);
       ctx.waitUntil(signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({serviceUpdate})}));
       await sync();
      }
      return admissionSyncPending?{...result,admissionSyncPending:true}:result;
     });
     if(p.cmd==='operations')ctx.waitUntil(work.catch(()=>{}));
     try{return Response.json(await work,{headers})}
     catch(error){if(error.message==='offline')return reject(503);if(error.message==='operations-conflict')return reject(409);if(error.message==='operations-invalid')return Response.json({error:'operations-invalid'},{status:400,headers});throw error}
    }
    const result=await control(env.DIRECT,actor,p,uid=>signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({disconnect:uid})}));
    if(p.includeAccount===true&&result.ok&&['limit','restrict'].includes(p.cmd)){
     return Response.json(await control(env.DIRECT,actor,{cmd:'accounts',uid:p.uid}),{headers});
    }
    return Response.json(result,{headers});
   }
   const fast=p.op==='channel'&&p.push===true;
   const s=await session(token,proof,policy(env),fetch,body);
   if(!s)return reject();
   if(s.signedOut)return reject(401);
   if(fileHeader&&p.op!=='file')return reject();
   if(p.op==='stopDevice'||p.op==='logoutDevice'||p.op==='exchangeDevice'){
    const {uid,device}=s,old=p.old;
    const managed=s.parent===device&&old!==device;
    const ownLinked=p.op==='stopDevice'&&s.link===device&&old===device;
    const exchange=p.op==='exchangeDevice';
    if(exchange&&(old===device||!await verifyExchange(uid,s.pub,s.parent,old,p.grant)))return reject();
    if(!env.NEXT_AUTH_ADMIN||(!exchange&&!managed&&!ownLinked)||typeof old!=='string'||!/^[-\w]{22}$/.test(old)||await blocked(env.DIRECT,uid,s.at))return reject();
    const ack=await env.NEXT_AUTH_ADMIN.fetch('https://auth.internal/'+p.op,{method:'POST',body:JSON.stringify({uid,device,old,...(exchange?{grant:p.grant,at:s.at,pub:s.pub}:{})})});
    if(!ack.ok)return reject(503);
    if(p.op==='logoutDevice'){
     const {signedOutAt:cutoff}=await ack.json();
     const done=await signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({deviceLogout:{uid,device:old,cutoff}})});
     return done.ok?Response.json({ok:true},{headers}):reject(503);
    }
    await retireDevice(env.DIRECT,uid,old);
    const notices=(await new Store(env.DIRECT).run('SELECT DISTINCT uid FROM members WHERE room IN (SELECT room FROM members WHERE uid=?)',uid)).map(a=>[a.uid,null]);
    const done=await signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({retired:{uid,device:old},notices})});
    return done.ok?Response.json({ok:true},{headers}):reject(503);
   }
   if(p.op==='keyBackup'||p.op==='push'&&['key','save','update','test'].includes(p.data?.op)){
    const state=await config(env.DIRECT);
    if(!permitted(state,s.uid,p))return Response.json({error:'limited'},{headers});
   }
   if(p.op==='keyBackup'){
    if(!env.NEXT_AUTH_ADMIN||s.parent!==s.device||fileHeader||await blocked(env.DIRECT,s.uid,s.at))return reject();
    const b=p.backup,encoded=x=>typeof x==='string'&&/^[A-Za-z0-9_-]+$/.test(x);
    if(b?.version!==1||!encoded(b.id)||!encoded(b.proofPublicKey)||![b.code,b.passphrase].every(k=>encoded(k?.iv)&&encoded(k?.ciphertext))||!encoded(b.passphrase.salt))return reject();
    const sealed=k=>({iv:k.iv,ciphertext:k.ciphertext});
    const backup={version:1,id:b.id,proofPublicKey:b.proofPublicKey,code:sealed(b.code),passphrase:{...sealed(b.passphrase),salt:b.passphrase.salt}};
    const result=await env.NEXT_AUTH_ADMIN.fetch('https://auth.internal/backup',{method:'POST',body:JSON.stringify({uid:s.uid,device:s.device,backup,previous:p.previous})});
    return result.ok?Response.json({ok:true},{headers}):reject(503);
   }
   if(p.op==='revoke'){
    if(!env.NEXT_AUTH_ADMIN)return reject(503);
    const task=revoke(env.DIRECT,s).then(cutoff=>settleSession(env.DIRECT,signals,env.NEXT_AUTH_ADMIN,s.uid,cutoff));
    ctx.waitUntil(task.catch(()=>{}));
    if(!await task)return reject(503);
    return Response.json({ok:true},{headers});
   }
   if(p.op==='erase'){
    const claims=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    const store=new Store(env.DIRECT);
    const task=erase(store,s,p.data,!!claims.covoReviewer).then(async result=>{
    if(result.ok){
     await signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({disconnect:s.uid,erased:true})});
     if(result.peers.length)await signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({notices:result.peers.map(uid=>[uid,null])})});
     if(!env.CHANNEL_MEDIA)throw Error('media-limit');
     const files=await channelFiles(store,env.CHANNEL_MEDIA,false,true);
     if(await files.eraseBatch(s.uid))return {more:true};
    }
    return {ok:result.ok,error:result.error};
    });
    ctx.waitUntil(task.catch(()=>{}));
    return Response.json(await task,{headers});
   }
   if(['reports','app','file','status','register','diagnostic'].includes(p.op)){
    const policyState=await config(env.DIRECT);
    if(p.op==='status'){
     if(await blocked(env.DIRECT,s.uid,s.at))return reject();
     return Response.json(statusFor(policyState,s.uid),{headers});
    }
    if(!permitted(policyState,s.uid,p)){
     if(p.op==='app'&&await blocked(env.DIRECT,s.uid,s.at))return reject(401);
     const service=statusFor(policyState,s.uid);
     if(p.op==='app'&&service.maintenance.all&&req.headers.get('Accept')?.includes('application/vnd.covo.status+json')){
      return Response.json({error:'maintenance',service},{headers:{...headers,'Cache-Control':'no-store','Content-Type':'application/vnd.covo.status+json'}});
     }
     return Response.json({error:service.maintenance.all?'maintenance':'limited',service},{status:p.op==='app'||p.op==='register'?503:200,headers:{...headers,'Cache-Control':'no-store'}});
    }
   }
   if(p.op==='reports')return Response.json(await submitCase(env.DIRECT,s,p.data),{headers});
   if(p.op==='file'){
    const dm=/^dm\/multi\/[a-f0-9-]{36}$/.test(p.room);
    if(!env.CHANNEL_MEDIA||!dm&&!/^(?:srv|chn)\/[a-f0-9-]{36}$/.test(p.room)||!/^[-a-f0-9]{36}$/.test(p.id))return reject();
    const store=new Store(env.DIRECT);
    if(!(await store.run('SELECT 1 FROM users WHERE uid=? AND disabled=0 AND cutoff<?',s.uid,s.at)).length)return reject();
    if(dm)await dispatch(store,()=>{},s,{...p,op:'dmAction',cmd:'file'});
    const files=await channelFiles(store,env.CHANNEL_MEDIA,false,dm,{thumbnails:true});
    if(p.cmd==='get'&&!fileHeader){
     const part=await files.get(s,p.room,p.id,0,p.part,p.availability===true);
     if(part==null)return new Response(null,{status:part===null?204:202,headers});
     const kind=p.part===-1?'thumbnail':'original';
     try{env.MEDIA_METRICS?.writeDataPoint({indexes:[kind],doubles:[part.byteLength]})}catch{
      // Metrics are optional and cannot interrupt an attachment download.
     }
     return new Response(part,{headers:{...headers,'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff'}});
    }
    if(typeof p.digest!=='string'||!/^[0-9a-f]{64}$/.test(p.digest))return reject();
    if(p.cmd==='status'&&!fileHeader){
     const ready=await files.status(s,p.room,p.id,0,p.part,p.digest);
     return Response.json({ready},{headers:{...headers,'Cache-Control':'no-store'}});
    }
    if(p.cmd!=='put'||!fileHeader)return reject();
    await files.put(s,p.room,p.id,0,p.part,await req.arrayBuffer(),p.digest);
    return Response.json({ok:true},{headers});
   }
   if(['app','diagnostic','push'].includes(p.op)&&await blocked(env.DIRECT,s.uid,s.at,p.op==='app'?cutoff=>ctx.waitUntil(settleSession(env.DIRECT,signals,env.NEXT_AUTH_ADMIN,s.uid,cutoff)):undefined))return reject(401);
   if(p.op==='push'){
    if(p.data?.op==='desktopSnapshot')return Response.json(await desktopSnapshot(env.DIRECT,s,p.data.items),{headers});
    if(p.data?.op==='desktopDestination')return Response.json(await desktopDestination(env.DIRECT,s,p.data),{headers});
    const answer=await signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({uid:s.uid,device:s.device,settings:p.data})});
    return answer.ok?Response.json(await answer.json(),{headers}):reject();
   }
   if(p.op==='diagnostic')return Response.json(await report(env.DIRECT,s.uid,p.data),{headers});
   if(p.op==='app'){
    if(p.ui===true)return Response.json({transport:app,workspace:ui.workspace},{headers});
    return new Response(app,{headers:{...headers,'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff'}});
   }
   const notices=[];
   const store=new Store(env.DIRECT);
   if(env.CHANNEL_MEDIA)store.pruneMedia=(room,ids)=>ctx.waitUntil(channelFiles(store,env.CHANNEL_MEDIA,false).then(files=>files.clean(room,ids)));
   store.dmRetention=true;
   if(env.CHANNEL_MEDIA)store.cleanDirect=(room,ids)=>ctx.waitUntil(channelFiles(store,env.CHANNEL_MEDIA,false,true).then(f=>f.clean(room,ids)));
   store.checkPolicy=(c,uid,request)=>{const service=statusFor(c,uid);
    if(!permitted(c,uid,request))throw Object.assign(Error('feature restricted'),{service});return service};
   const result=await dispatch(store,(...args)=>notices.push(args),s,p);
   if(p.op==='linkCard'){
    if(fileHeader||!result.ok)return reject();
    return Response.json(await linkCard(p.url),{headers:{...headers,'Cache-Control':'no-store'}});
   }
   if(p.op==='channel'&&p.typing===true&&!result.error&&['history','seen','like'].includes(p.cmd)){
    // A transient signal cannot invalidate an already committed receipt.
    const typing={op:'typing',client:p.client,data:{room:p.room}};
    try{await dispatch(store,(...args)=>notices.push(args),s,typing)}catch{}
   }
   if(env.CHANNEL_MEDIA&&p.op==='guild'&&!result.error&&['destroy','channelDrop','index','create'].includes(p.cmd)){
    ctx.waitUntil(channelFiles(store,env.CHANNEL_MEDIA,false).then(files=>files.sweep()));
   }
   if(env.CHANNEL_MEDIA&&p.op==='send'&&p.event.kind==='remove'){
    const files=await channelFiles(store,env.CHANNEL_MEDIA,false,true);
    ctx.waitUntil(files.clean(p.room,p.event.target));
   }
   if(p.op==='list'&&result.retired){
    const retired={uid:s.uid,device:result.retired};delete result.retired;
    ctx.waitUntil(signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({retired,notices:[]})}));
   }
   if(p.client&&!result.error&&(p.op==='list'&&p.social&&result.rows||
      p.op==='guild'&&(!p.profileRefresh&&['index','show'].includes(p.cmd)||result.view?.people))){
    const friends=await presenceAudience(store,s.uid);
    const roster={uid:s.uid,client:p.client,hidden:false,friends};
    ctx.waitUntil(signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({roster})}));
   }
   const activeGuild=p.op==='list'&&p.social&&result.rows&&p.activeGuild;
   if(activeGuild&&p.client&&typeof activeGuild.room==='string'){
    // Initialize presence from the directory immediately. The overview can take
    // longer, and still runs the same independent access checks as guild/show.
    const {room,history,profileVersions,iconTag,rolesRevision}=activeGuild;
    result.guildView=await dispatch(store,(...args)=>notices.push(args),s,{op:'guild',cmd:'show',client:p.client,room,history,profileVersions,iconTag,rolesRevision});
   }
   const version=s.checked;
   if(env.CHANNEL_MEDIA&&p.op==='channel'&&p.cmd==='remove'&&!result.error){
    const files=await channelFiles(new Store(env.DIRECT),env.CHANNEL_MEDIA,false);
    ctx.waitUntil(files.clean(p.room,p.id));
   }
   const packet=notices.find(x=>x[3])?.[3];
   const receipt=fast&&p.cmd==='seen'&&packet?.change?.seen&&packet.change.actorUid===s.uid;
   const historyRequest=p.op==='guild'&&p.cmd==='show'?p.history:activeGuild?.history;
   const historyResult=result.guildView?.history??result.history;
   const bundledHistory=historyRequest?.push===true&&historyResult?.page;
   const watchRoom=bundledHistory?historyRequest.room:p.room;
   const watchEpoch=bundledHistory?historyResult.epoch:receipt?packet.row.epoch:result.epoch;
   const bind=!result.error&&(bundledHistory&&(!s.link||version)||
    fast&&(receipt||result.page&&(p.cmd==='history'&&(!s.link||version)||p.cmd==='publish')))?{
    renew:!bundledHistory&&p.cmd!=='history',generation:version,uid:s.uid,device:s.device,client:p.client,room:watchRoom,epoch:watchEpoch,
    until:Math.min(Date.now()+240000,JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).exp*1000)}:null;
   const ack=p.op==='dmAction'&&p.cmd==='seen'&&result.cursor?{uid:s.uid,room:p.room,seq:result.cursor}:undefined;
   const read=packet?.change??packet?.row;
   const rows=p.op==='readServer'&&!result.error?result.rows:
    (read?.actorUid??read?.uid)===s.uid&&Number.isSafeInteger(read.seen)?[{room:packet.room,seq:read.seen}]:undefined;
   const desktopWithdraw=result.error?undefined:
    p.op==='send'&&p.event.kind==='remove'&&result.seq?{room:p.room,id:p.event.target}:
    p.op==='channel'&&p.cmd==='remove'&&result.page?{room:p.room,id:p.id}:undefined;
   const desktopRead=rows?.length?{uid:s.uid,rows}:undefined;
   const seq=p.op==='send'&&p.event.kind==='post'?result.seq:packet&&!packet.change?packet.row?.seq:0;
   const alert=seq?{room:p.room,seq,author:s.uid}:undefined;
   const reminder=p.op==='guild'&&(result.room===p.room||result.removed?.includes(p.room))&&!result.error&&['eventAdd','eventDrop','destroy'].includes(p.cmd)?
    {room:p.room,id:p.cmd==='destroy'?'':p.id,start:p.cmd==='eventAdd'?Date.parse(p.startAt):0}:undefined;
   if(notices.length||bind||reminder||desktopRead)ctx.waitUntil(signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({notices:notices.map(n=>n.slice(0,3)),ack,bind,packet,alert,reminder,desktopRead,desktopWithdraw,token:packet?token:undefined})}));
   return Response.json(result,{headers});
  }catch(e){if(e.message?.includes('feature restricted'))return Response.json({error:e.service?.maintenance.all?'maintenance':'limited',...(e.service?.maintenance.all?{service:e.service}:{})},{headers});return reject(e.message==='reauth'?428:e.message==='grant-target-missing'?404:e.message==='grant-target-offline'?503:e.message==='diagnostic-changed'?409:['media-limit','diagnostic-limit'].includes(e.message)?429:e.message?.startsWith('D1_')?503:403)}
 }
};
