import {buildPushPayload} from '@block65/webcrypto-web-push';
type Batch = { queue:Map<string,number>; tokens:Set<string>; accepted:Set<string> };
type Row = { endpoint:string; uid:string; prefs:string; last:number; event:string };
type Sql = { exec<T = Row>(sql:string,...args:(string|number)[]):{toArray():T[]} };
const encoder = new TextEncoder();
const b64 = (data:ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const encode = (data:object) => b64(encoder.encode(JSON.stringify(data)).buffer);
const id = /^[\w-]{1,128}$/;
const allowed = /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm|wp)\/send|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|web\.push\.apple\.com)\/[a-zA-Z0-9_:=-]{16,2000}$/;

export function validPreference(p:any) {
  return p && typeof p.dm==='boolean' && typeof p.group==='boolean' && typeof p.quiet==='boolean'
    && Array.isArray(p.muted) && p.muted.length <= 500 && p.muted.every((s:unknown)=>typeof s==='string' && s.length<=256);
}


const appAvailable = `NOT EXISTS(SELECT 1 FROM next_ops WHERE id=1 AND json_extract(config,'$.maintenance.all')=1
  AND (json_extract(config,'$.maintenanceUntil') IS NULL OR json_extract(config,'$.maintenanceUntil')>unixepoch('subsec')*1000)
  AND CASE json_extract(config,'$.maintenanceAudience')
    WHEN 'only' THEN a.uid IN (SELECT value FROM json_each(coalesce(json_extract(config,'$.maintenanceUsers'),json_extract(config,'$.testers'))))
    WHEN 'except' THEN a.uid NOT IN (SELECT value FROM json_each(coalesce(json_extract(config,'$.maintenanceUsers'),json_extract(config,'$.testers'))))
    ELSE 1 END)`;

export async function unread(db:any,room:string,seq:number,targets:string[],allowRead=false,desktop=false,device?:string){
 const single=targets.length===1;
 const sql=unreadSql(room.startsWith('dm/'),allowRead,desktop,false,single)+(device?' AND a.device=?':'');
 return (await db.prepare(sql).bind(seq,room,single?targets[0]:JSON.stringify(targets),...(device?[device]:[])).all()).results;
}
function unreadSql(dm:boolean,allowRead:boolean,desktop:boolean,batch=false,single=false){
 const seq=batch?"json_extract(q.value,'$.seq')":"?";
 const target=single?'a.room=? AND a.uid=?':batch?"a.room=json_extract(q.value,'$.room')":"a.room=? AND a.uid IN (SELECT value FROM json_each(?))";
 const session=desktop&&dm?',a.cutoff':desktop?',(SELECT cutoff FROM users WHERE uid=a.uid AND disabled=0) cutoff':'';
 const sql=dm?`SELECT a.uid,a.device,a.room server${desktop?',e.id,e.epoch,e.actor':''}${session} FROM access a
 JOIN events e ON e.room=a.room AND e.seq=${seq} AND e.kind='post' AND e.wire<>'' AND e.actor<>a.uid
 WHERE ${target} AND a.frozen=0
 AND NOT EXISTS(SELECT 1 FROM next_mutes m WHERE m.uid=a.uid AND m.room=a.room)
 ${allowRead?'':'AND NOT EXISTS(SELECT 1 FROM dm_seen d WHERE d.room=a.room AND d.uid=a.uid AND d.seq>=e.seq)'}`:
 `SELECT a.uid,a.device,coalesce(c.server,a.room) server${desktop?',e.id,e.epoch,k.uid actor,a.since':''}${session} FROM channel_roster a
 JOIN channel_posts e ON e.room=a.room AND e.seq=${seq} AND e.body<>'' AND e.epoch>=a.since
 ${desktop?'JOIN channel_keys k ON k.device=e.device AND k.uid<>a.uid':''}
 LEFT JOIN team_channels c ON c.id=a.room
 WHERE ${desktop?'NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.uid=a.uid AND b.peer=k.uid) OR (b.peer=a.uid AND b.uid=k.uid)) AND ':''}NOT EXISTS(SELECT 1 FROM next_mutes m WHERE m.uid=a.uid AND m.room IN (a.room,'server:'||coalesce(c.server,a.room))) AND ${target}
 AND json_extract(e.boxes,'$."'||a.device||'"') IS NOT NULL
 ${allowRead?'':'AND NOT EXISTS(SELECT 1 FROM channel_seen d WHERE d.room=a.room AND d.uid=a.uid AND d.seq>=e.seq AND d.since<=e.epoch)'}`;
 return sql+' AND '+appAvailable;
}
export async function desktopSnapshot(db:any,session:{uid:string;device:string;at:number},items:any[]){
 if(!Array.isArray(items)||!items.length||items.length>64||items.some(i=>!i||typeof i.room!=='string'||i.room.length>256||
  typeof i.id!=='string'||i.id.length>128||!Number.isSafeInteger(i.seq)||i.seq<=0||!Number.isSafeInteger(i.epoch)))return {};
 const {uid,device,at}=session;
 const branches=[true,false].filter(dm=>items.some(i=>i.room.startsWith('dm/')===dm)).map(dm=>{
  const sql=unreadSql(dm,false,true,true);
  return `SELECT q.key AS idx FROM json_each(?1) q WHERE EXISTS(
    ${sql} AND a.uid=?2 AND a.device=?3 AND EXISTS(SELECT 1 FROM users WHERE uid=a.uid AND disabled=0 AND cutoff<?4) AND e.id=json_extract(q.value,'$.id')
    AND e.epoch=json_extract(q.value,'$.epoch')
    AND ${dm?'a.room':"coalesce(c.server,a.room)"}=json_extract(q.value,'$.server')
    ${dm?'':"AND a.since=json_extract(q.value,'$.since')"}
  )`;
 });
 const result=await db.prepare(branches.join(' UNION ALL ')+' ').bind(JSON.stringify(items),uid,device,at).all();
 if(!Array.isArray(result.results)||!Number.isFinite(at))return {};
 return {keep:result.results.map((row:{idx:number})=>row.idx)};
}
export async function desktopDestination(db:any,session:{uid:string;device:string;at:number},data:any){
 const {room,seq,id,epoch,server,since}=data;
 if(typeof room!=='string'||room.length>256||typeof id!=='string'||id.length>128||
   !Number.isSafeInteger(seq)||seq<=0||!Number.isSafeInteger(epoch))return {};
 const {uid,device,at}=session;
 const rows=await unread(db,room,seq,[uid],true,true,device);
 const valid=rows.some((r:any)=>r.uid===uid&&r.device===device&&r.cutoff!=null&&at>r.cutoff&&
  r.id===id&&r.epoch===epoch&&r.server===server&&r.since===since);
 return valid?{ok:true}:{};
}

// Desktop alerts cover each post, including bursts that Web Push coalesces.
// Never forward plaintext, keys or another device's envelope.
export async function desktopArrivals(db:any,sockets:Iterable<any>,room:string,seq:number,targets:string[],receipt?:(uid:string,device:string,socket:any)=>string|undefined){
 const allowed=new Set(targets);
 const active=new Map<string,Map<string,any[]>>();
 for(const socket of sockets){
  if(socket.readyState!==1)continue;
  const a=socket.deserializeAttachment();
  if(!a?.desktop||!allowed.has(a.uid))continue;
  const devices=active.get(a.uid)??new Map();
  const list=devices.get(a.device)??[];
  list.push({socket,client:a.client});
  devices.set(a.device,list);
  active.set(a.uid,devices);
 }
 if(!active.size)return;
 // One connected desktop can be looked up directly by its device key.
 // For group fanout retain the indexed membership query and check each socket below.
 const users=[...active.keys()];
 const devices=users.length===1?active.get(users[0]):undefined;
 const device=devices?.size===1?devices.keys().next().value:undefined;
 const rows=await unread(db,room,seq,users,false,true,device);
 for(const {uid,device,server,id,epoch,actor,since,cutoff} of rows){
  for(const {socket,client} of active.get(uid)?.get(device)??[]){
   try{
    const a=socket.deserializeAttachment();
    if(socket.readyState!==1||!a?.desktop||cutoff==null||!(a.at>cutoff)||a.uid!==uid||a.device!==device||a.client!==client)continue;
    socket.send(JSON.stringify({desktopArrival:{room,seq,server,id,epoch,actor,since,receipt:receipt?.(uid,device,socket)}}));
   }catch{/* Socket closed while checking eligibility. */}
  }
 }
}
export class NextPush {
 sql:Sql;
 constructor(private state:any,private db:any,private isForeground:(uid:string,device:string,room:string,seq:number)=>boolean=()=>false,private presenceAlarm:()=>number=()=>Infinity,private writeAlarm=(deadline:number)=>
  Number.isFinite(deadline)?state.storage.setAlarm(deadline):state.storage.deleteAlarm()){
  this.sql=state.storage.sql;
  this.sql.exec('CREATE TABLE IF NOT EXISTS reminders(room TEXT,id TEXT,start INTEGER,PRIMARY KEY(room,id))');
  this.sql.exec('CREATE INDEX IF NOT EXISTS due ON reminders(start)');
  this.sql.exec('CREATE TABLE IF NOT EXISTS subscribers(endpoint TEXT PRIMARY KEY,uid TEXT,device TEXT,prefs TEXT,last INTEGER,event TEXT)');
  this.sql.exec('CREATE INDEX IF NOT EXISTS byUser ON subscribers(uid)');
  this.sql.exec('CREATE TABLE IF NOT EXISTS signing(id INTEGER PRIMARY KEY,jwk TEXT,pub TEXT)');
 }
  async key() {
    const get=()=>this.sql.exec<{jwk:string;pub:string}>('SELECT * FROM signing WHERE id=1').toArray()[0];
    const stored=get();
    if(stored) return stored;
    const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const jwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
    const pub=b64(await crypto.subtle.exportKey('raw',pair.publicKey));
    this.sql.exec('INSERT OR IGNORE INTO signing VALUES (1,?,?)',JSON.stringify(jwk),pub);
    return get();
  }
  private deliver(row:Row,p:any,event:string,now:number){
    const ticket=p.keys?crypto.randomUUID():undefined;
    if(ticket)p.routes=[{ticket,event,at:now},...(p.routes??[]).filter((r:any)=>now-r.at<86400000)].slice(0,12);
    this.sql.exec('UPDATE subscribers SET last=?,event=?,prefs=? WHERE endpoint=?',now,event,JSON.stringify(p),row.endpoint);
    return this.send(row.endpoint,p.keys,ticket);
  }
  async send(endpoint:string,keys?:{auth:string;p256dh:string},ticket?:string) {
    const {jwk,pub}=await this.key();
    if(keys&&ticket){
     const init=await buildPushPayload({data:ticket,options:{ttl:300}},{endpoint,keys,expirationTime:null},{subject:'https://covo-talk.web.app',publicKey:pub,privateKey:JSON.parse(jwk).d});
     const send=()=>fetch(endpoint,{...init,redirect:'manual',signal:AbortSignal.timeout(5000)});
     let res=await send().catch(()=>null);
     if(!res||res.status===429||res.status>=500){
      const wait=res?.headers.get('Retry-After');
      if(!wait||wait==='0'||wait==='1'){
       await new Promise(resolve=>setTimeout(resolve,1000));
       res=await send().catch(()=>null);
      }
     }
     if(!res)return false;
     if(res.status===410||res.status===404)this.sql.exec('DELETE FROM subscribers WHERE endpoint=?',endpoint);
     return res.ok;
    }
    const key=await crypto.subtle.importKey('jwk',JSON.parse(jwk),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
    const input=encode({typ:'JWT',alg:'ES256'})+'.'+encode({aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+3600,sub:'https://covo-talk.web.app'});
    const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,encoder.encode(input));
    const response=await fetch(endpoint,{method:'POST',body:new Uint8Array(0),redirect:'manual',headers:{
      TTL:'30',Topic:'covo-update',Authorization:'vapid t='+input+'.'+b64(sig)+', k='+pub,
    }});
    if(response.status===410 || response.status===404) this.sql.exec('DELETE FROM subscribers WHERE endpoint=?',endpoint);
    return response.ok;
  }

 async settings(uid:string,device:string,data:any){
  const {op,endpoint,prefs}=data;
  if(op==='key')return {key:(await this.key()).pub};
  if(['desktopPair','desktopLinks','desktopUnlink','desktopPolicy'].includes(op)){
   const rows=this.sql.exec('SELECT endpoint,prefs FROM subscribers WHERE uid=?',uid).toArray();
   const links=[];
   let matched=false;
   for(const sub of rows){
    const p=JSON.parse(sub.prefs);
    if(op==='desktopPair'&&typeof data.token==='string'&&p.offer?.token===data.token&&p.offer.until>Date.now()){
     p.link={device,id:crypto.randomUUID(),at:Date.now()};
     delete p.offer;
     this.sql.exec('UPDATE subscribers SET prefs=? WHERE endpoint=?',JSON.stringify(p),sub.endpoint);
     return {paired:true};
    }
    if(p.link?.device!==device)continue;
    if(op==='desktopPolicy'&&p.link.id===data.id){
     if(typeof data.dm!=='boolean'||typeof data.group!=='boolean'||typeof data.all!=='boolean')throw Error('policy');
     matched=true;
     if(p.link.dm!==data.dm||p.link.group!==data.group||p.link.all!==data.all){
      Object.assign(p.link,{dm:data.dm,group:data.group,all:data.all});
      this.sql.exec('UPDATE subscribers SET prefs=? WHERE endpoint=?',JSON.stringify(p),sub.endpoint);
     }
    }
    if(op==='desktopUnlink'&&p.link.id===data.id){
     delete p.link;delete p.offer;
     this.sql.exec('UPDATE subscribers SET prefs=? WHERE endpoint=?',JSON.stringify(p),sub.endpoint);
    }else links.push({id:p.link.id,at:p.link.at,dm:p.link.dm!==false,group:p.link.group!==false,all:p.link.all===true});
   }
   if(op==='desktopPolicy'&&!matched)throw Error('link unavailable');
   return op==='desktopPair'?{paired:false}:{links};
  }
  if(typeof endpoint!=='string'||!allowed.test(endpoint))throw Error('endpoint');
  if(op==='remove'){this.sql.exec('DELETE FROM subscribers WHERE endpoint=? AND uid=? AND device=?',endpoint,uid,device);return {}}
  const subscription=()=>this.sql.exec('SELECT prefs,last,event FROM subscribers WHERE endpoint=? AND uid=? AND device=?',endpoint,uid,device).toArray()[0];
  const row=subscription();
  if(row&&['desktopOffer','desktopStatus','desktopDetach'].includes(op)){
   const p=JSON.parse(row.prefs);
   if(op==='desktopStatus')return {paired:!!p.link};
   if(op==='desktopOffer')p.offer={token:crypto.randomUUID(),until:Date.now()+120000};
   else{delete p.offer;delete p.link}
   this.sql.exec('UPDATE subscribers SET prefs=? WHERE endpoint=?',JSON.stringify(p),endpoint);
   return {token:p.offer?.token,paired:!!p.link};
  }
  if(op==='destination'){
   const route=(sub:Row|undefined)=>{
    if(!sub)return;
    const prefs=JSON.parse(sub.prefs);
    if(data.ticket||prefs.keys){
     const match=prefs.routes?.find((r:any)=>r.ticket===data.ticket);
     if(match&&Date.now()-match.at<=86400000)return {event:match.event,prefs};
    }else if(sub.event&&Number.isSafeInteger(data.received)&&data.received>=sub.last-2000&&
      data.received<=sub.last+32000&&Date.now()-sub.last<=86400000)return {event:sub.event,prefs};
   };
   const requested=route(row);
   if(!requested||requested.prefs.quiet)return {};
   const {event}=requested;
   const reminder=event.startsWith('[');
   let room:string,server:string;
   if(reminder){
    const [eventRoom,id,start]=JSON.parse(event);
    room=server=eventRoom;
    if(!requested.prefs.group||requested.prefs.muted.includes(room)||
      !(await this.attendees(room,id,start)).some((x:any)=>x.uid===uid&&x.device===device))return {};
   }else{
    const pos=event.lastIndexOf('/'),seq=Number(event.slice(pos+1));
    if(pos<1||!Number.isSafeInteger(seq)||seq<1)return {};
    room=event.slice(0,pos);
    const match=(await unread(this.db,room,seq,[uid],true,false,device)).find((x:any)=>x.device===device&&x.uid===uid);
    if(!match)return {};
    server=match.server;
   }
   // The D1 read yields. Recheck this endpoint and the same ticket after
   // logout, replacement or preference changes without a second D1 read.
   const current=route(subscription()),dm=!reminder&&room.startsWith('dm/');
   if(!current||current.event!==event)return {};
   const {prefs}=current;
   if(prefs.quiet||!(dm?prefs.dm:prefs.group&&!prefs.muted.includes(room)&&!prefs.muted.includes(server)))return {};
   return dm?{kind:'dm',thread:room}:{kind:'channel',channel:room,server};
  }
  if(op==='status'){
   if(!row)return {enabled:false,routing:false};
   const {keys,dm,group,link}=JSON.parse(row.prefs);
   return {enabled:true,routing:!!keys,...(link?{paired:true}:{}),choices:{dm,group}};
  }
  if(op==='test'&&row&&row.last<Date.now()-30000){
   this.sql.exec('UPDATE subscribers SET last=? WHERE endpoint=?',Date.now(),endpoint);
   const keys=JSON.parse(row.prefs).keys;
   if(!await this.send(endpoint,keys,keys?crypto.randomUUID():undefined))throw Error('delivery');
   return {};
  }
  if(!(op==='save'||op==='update'&&row)||!validPreference(prefs))throw Error('preferences');
  const previous=op==='save'&&typeof data.previous==='string'&&data.previous!==endpoint&&allowed.test(data.previous)?data.previous:'';
  if(!row&&this.sql.exec('SELECT endpoint FROM subscribers WHERE uid=? AND NOT (device=? AND endpoint=?) LIMIT 8',uid,device,previous).toArray().length>=8)throw Error('limit');
  const old=row?JSON.parse(row.prefs):{};
  const keys=data.keys??old.keys;
  if(keys&&(!/^[\w-]{22}$/.test(keys.auth)||!/^B[\w-]{86}$/.test(keys.p256dh)))throw Error('subscription keys');
  delete prefs.routes;delete prefs.keys;delete prefs.link;delete prefs.offer;
  const prior=previous&&!row?this.sql.exec('SELECT prefs FROM subscribers WHERE endpoint=? AND uid=? AND device=?',previous,uid,device).toArray()[0]:undefined;
  const link=old.link??(prior&&JSON.parse(prior.prefs).link);
  if(link)prefs.link=link;
  if(old.offer)prefs.offer=old.offer;
  if(keys){prefs.keys={auth:keys.auth,p256dh:keys.p256dh};if(old.routes)prefs.routes=old.routes}
  if(row&&row.prefs===JSON.stringify(prefs))return {};
  const changed=this.sql.exec('INSERT INTO subscribers VALUES(?,?,?,?,0,?) ON CONFLICT(endpoint) DO UPDATE SET prefs=excluded.prefs WHERE subscribers.uid=excluded.uid AND subscribers.device=excluded.device RETURNING 1 AS saved',endpoint,uid,device,JSON.stringify(prefs),'').toArray();
  if(!changed.length)throw Error('conflict');
  if(previous)this.sql.exec('DELETE FROM subscribers WHERE uid=? AND device=? AND endpoint=?',uid,device,previous);
  return {};
 }
 purge(uid:string){this.sql.exec('DELETE FROM subscribers WHERE uid=?',uid)}
 private receipts=new Map<string,{socket:any;accept:()=>void}>();
 acknowledge(token:string,socket:any){
  const entry=this.receipts.get(token);
  if(!entry||entry.socket!==socket)return;
  this.receipts.delete(token);
  entry.accept();
 }
 private pending=new Map<string,Batch>();
 private reminderAt?:number;
 nextReminderAlarm(){
  return this.reminderAt??=this.sql.exec<{start:number}>('SELECT start FROM reminders ORDER BY start LIMIT 1').toArray()[0]?.start??Infinity;
 }
 private async arm(){
  await this.writeAlarm(Math.min(this.nextReminderAlarm(),this.presenceAlarm()));
 }
 async plan({room,id,start}:{room:string;id:string;start:number}){
  if(!id)this.sql.exec('DELETE FROM reminders WHERE room=?',room);
  else if(start>Date.now())this.sql.exec('INSERT OR REPLACE INTO reminders VALUES(?,?,?)',room,id,start);
  else this.sql.exec('DELETE FROM reminders WHERE room=? AND id=?',room,id);
  this.reminderAt=undefined;
  await this.arm();
 }
 private async attendees(room:string,id:string,start:number){
  return (await this.db.prepare(`SELECT a.uid,a.device FROM guild_events e JOIN guild_answers g USING(room,id)
   JOIN channel_roster a ON a.room=e.room AND a.uid=g.uid
   WHERE e.room=? AND e.id=? AND e.startAt=?
   AND NOT EXISTS(SELECT 1 FROM next_mutes m WHERE m.uid=a.uid AND m.room IN (a.room,'server:'||a.room)) AND ${appAvailable}`)
   .bind(room,id,new Date(start).toISOString()).all()).results;
 }
 async remind(){
  const batch=this.sql.exec<{room:string;id:string;start:number}>('SELECT * FROM reminders WHERE start<=? ORDER BY start LIMIT 8',Date.now()).toArray();
  for(const {room,id,start} of batch){
   const event=JSON.stringify([room,id,start]);
   if(start>Date.now()-300000&&this.sql.exec('SELECT uid FROM subscribers LIMIT 1').toArray().length){
    const jobs=[];
    const recipients=await this.attendees(room,id,start);
    // A cancellation or reschedule can run while D1 is resolving the audience.
    if(!this.sql.exec('SELECT 1 FROM reminders WHERE room=? AND id=? AND start=?',room,id,start).toArray().length)continue;
    for(const {uid,device} of recipients){
     for(const row of this.sql.exec('SELECT * FROM subscribers WHERE uid=? AND device=?',uid,device).toArray()){
      const p=JSON.parse(row.prefs);
      if(p.quiet||!p.group||p.muted.includes(room)||row.event===event)continue;
      jobs.push(this.deliver(row,p,event,Date.now()));
     }
    }
    await Promise.allSettled(jobs);
   }
   this.sql.exec('DELETE FROM reminders WHERE room=? AND id=? AND start=?',room,id,start);
   this.reminderAt=undefined;
  }
  await this.arm();
 }
 schedule(room:string,seq:number,targets:string[]){
  if(!targets.length)return;
  // Skip only endpoints that cannot receive this event even at the end of the batch.
  // D1 still checks membership, revocation, deletion, mute and read state at delivery.
  const active=this.sql.exec<Row & {desktop?:string;enabled:number}>(`SELECT DISTINCT uid,json_extract(prefs,'$.link.device') desktop,
    (event<>? AND json_extract(prefs,'$.quiet')=0 AND json_extract(prefs,?)=1) enabled FROM subscribers
   WHERE uid IN (SELECT value FROM json_each(?))
   AND (enabled OR json_extract(prefs,'$.link.all')=1)`,room+'/'+seq,room.startsWith('dm/')?'$.dm':'$.group',JSON.stringify(targets)).toArray();
  if(!active.some(a=>a.enabled))return;
  const waiting=this.pending.get(room);
  const batch=waiting??{queue:new Map<string,number>(),tokens:new Set<string>(),accepted:new Set<string>()};
  const {queue,tokens,accepted}=batch;
  for(const {uid,enabled} of active)if(enabled)queue.set(uid,Math.max(seq,queue.get(uid)??0));
  // Never delay Web Push beyond its normal coalescing window. Missing receipts fail open.
  const linked=new Set(active.filter(a=>a.desktop).map(a=>JSON.stringify([a.uid,a.desktop])));
  const issue=linked.size?(uid:string,device:string,socket:any)=>{
   const pair=JSON.stringify([uid,device]);
   if(!linked.has(pair)||this.pending.get(room)!==batch||this.receipts.size>=4096)return;
   const token=crypto.randomUUID();
   const key=JSON.stringify([uid,device,seq]);
   tokens.add(token);
   this.receipts.set(token,{socket,accept:()=>accepted.add(key)});
   return token;
  }:undefined;
  if(waiting)return issue;
  this.pending.set(room,batch);
  this.state.waitUntil(new Promise<void>(resolve=>setTimeout(resolve,1100)).then(async()=>{
   this.pending.delete(room);
   for(const token of tokens)this.receipts.delete(token);
   for(const n of new Set(queue.values()))await this.flush(room,n,[...queue].filter(([,i])=>i===n).map(([uid])=>uid),accepted);
  }));
  return issue;
 }
 async flush(room:string,seq:number,targets:string[],accepted?:Set<string>){
  let onlyDevice:string|undefined;
  if(targets.length===1||accepted?.size){
   // Re-read links locally so unlinking during the coalescing window takes
   // effect immediately. Never suppress another profile of the same user.
   const profiles=this.sql.exec<Row & {device:string;desktop?:string;automatic:number|null;allDevices:number}>(
    "SELECT uid,device,json_extract(prefs,'$.link.device') desktop,json_extract(prefs,?) automatic,json_extract(prefs,'$.link.all') allDevices FROM subscribers WHERE uid IN (SELECT value FROM json_each(?))",room.startsWith('dm/')?'$.link.dm':'$.link.group',
    JSON.stringify(targets)).toArray();
   const covered=(p:typeof profiles[number])=>!!p.desktop&&p.automatic!==0&&accepted?.has(JSON.stringify([p.uid,p.desktop,seq]));
   const all=new Set(profiles.filter(p=>p.allDevices&&covered(p)).map(p=>p.uid));
   const remaining=profiles.filter(p=>!all.has(p.uid)&&!covered(p));
   if(remaining.length===1)onlyDevice=remaining[0].device;
   targets=[...new Set(remaining.map(p=>p.uid))];
   if(!targets.length)return;
  }
  const candidates=await unread(this.db,room,seq,targets,false,false,onlyDevice);
  const now=Date.now(),event=room+'/'+seq;
  const work:Promise<boolean>[]=[];
  for(const {uid,device,server} of candidates){
   if(this.isForeground(uid,device,room,seq))continue;
   for(const row of this.sql.exec('SELECT * FROM subscribers WHERE uid=? AND device=?',uid,device).toArray()){
    const p=JSON.parse(row.prefs);
    if(p.link&&p.link[room.startsWith('dm/')?'dm':'group']!==false&&accepted?.has(JSON.stringify([uid,p.link.device,seq])))continue;
    if(p.quiet||row.event===event||(!room.startsWith('dm/')&&row.last>now-5000&&row.event.slice(0,row.event.lastIndexOf('/'))===room)||!(room.startsWith('dm/')?p.dm:p.group&&!p.muted.includes(room)&&!p.muted.includes(server)))continue;
    work.push(this.deliver(row,p,event,now));
   }
  }
  await Promise.allSettled(work);
 }
}
