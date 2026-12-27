import {expiring} from './expiry-scope.mjs';
// No HTTP entry point. Session (including authenticated time and public key)
// comes from a trusted fixture, never from an application's JSON.
import {encode,decode} from '../../src/crypto/deviceKeys.ts';
import {validateMlsWire} from '../../src/crypto/mlsGroup.ts';

const access='a.room=? AND a.uid=? AND a.device=? AND a.pub=? AND a.cutoff<?';
const identity=(s,r)=>[r,s.uid,s.device,s.pub,s.at];
const readable="e.epoch>=a.since AND (e.kind IN ('post','remove') OR EXISTS(SELECT 1 FROM events p WHERE p.room=e.room AND p.grouped=0 AND p.id=e.target AND p.kind='post' AND p.epoch>=a.since AND p.wire<>''))";
export function signedBytes(s,e){
 return new TextEncoder().encode(JSON.stringify([expiring(e.room)?'Covo expiry v2':'Covo lab v1',s.uid,s.device,s.at,e.room,e.epoch,e.id,e.kind,e.target,e.wire]));
}
export async function verify(s,e){
 const key=await crypto.subtle.importKey('spki',decode(s.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,decode(e.sig),signedBytes(s,e)))throw Error('signature');
 if(!Number.isSafeInteger(e.epoch)||typeof e.wire!=='string'||e.wire.length>64000||
   (e.kind==='read'?e.id!==s.uid+':'+e.target:!/^[0-9a-f-]{36}$/.test(e.id))||!['post','reaction','read','remove'].includes(e.kind)||
   (e.kind==='post'?e.target!==''&&((!expiring(e.room)&&!e.room.startsWith('dm/multi/'))||!/^[0-9a-f-]{36}$/.test(e.target)):!/^[0-9a-f-]{36}$/.test(e.target)))throw Error('event');
 if(['read','remove'].includes(e.kind)){
  if(e.wire)throw Error('metadata');
  return;
 }
 if(e.room.startsWith('dm/multi/')){
  // Separate test namespace: reject v1 Olm envelopes and bind the outer
  // authenticated device to the sender checked by the receiving MLS client.
  const packet=JSON.parse(e.wire);
  if(packet.device!==s.device||Object.keys(packet).length!==2||typeof packet.mls!=='string'||
   !validateMlsWire(e.room,e.epoch,'message',packet.mls))throw Error('device MLS');
  return;
 }
 if(e.room.startsWith('dm/')){
  const packet=JSON.parse(e.wire);
  if(packet.version!==1||packet.sender!==s.uid||packet.id!==e.id||!packet.recipient||
    !/^[A-Za-z0-9+/]+$/.test(packet.ciphertext)||packet.ciphertext.length>24000||
    ![0,1].includes(packet.messageType)||!/^[A-Za-z0-9+/]{43}$/.test(packet.sessionId)||
    Object.keys(packet).some(k=>!['id','sender','recipient','version','messageType','sessionId','ciphertext'].includes(k)))throw Error('envelope');
  return packet.recipient;
 }
 if(!validateMlsWire(e.room,e.epoch,'message',e.wire))throw Error('MLS');
}
// Persist only canonical MLS ciphertext as bytes. Preserve exact wire
// equality for retries and read both text and BLOB rows during transition.
function storedWire(e){
 if(!e.wire||e.room.startsWith('dm/'))return e.wire;
 const bytes=decode(e.wire);
 return encode(bytes.buffer)===e.wire?bytes.buffer:e.wire;
}
function unpack(row){
 if(typeof row.id!=='string'){
  const hex=Array.from(new Uint8Array(row.id),n=>n.toString(16).padStart(2,'0')).join('');
  if(hex.length!==32||row.wire||row.kind!=='post')throw Error('invalid marker');
  row.id=hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
 }
 if(row.wire!=null&&typeof row.wire!=='string')row.wire=encode(new Uint8Array(row.wire).buffer);
 return row;
}
// Merge at the same D1 snapshot. Filter the original post before limiting.
function waveQuery(single){
 return `SELECT json_extract(j.value,'$[0]') seq,'batch:' id,json_extract(j.value,'$[3]') actor,
 json_extract(j.value,'$[2]') epoch,'read' kind,p.id target,'' wire,p.epoch visible
 FROM read_waves w CROSS JOIN json_each(w.items) j
 CROSS JOIN events p INDEXED BY by_event
 WHERE w.room=?1 AND w.page>=CAST(?2/32 AS INTEGER) AND w.tail>?2 AND json_extract(j.value,'$[0]')>?2
 AND p.room=w.room AND p.grouped=0 AND p.id=json_extract(j.value,'$[1]') AND p.kind='post' AND p.wire<>''
 ${single?'AND EXISTS(SELECT 1 FROM access a WHERE '+access+' AND a.frozen=0 AND a.since<=p.epoch)':''}
 ORDER BY w.page,j.key LIMIT 50`;
}
export class Store{
 constructor(db){this.db=db;this.reset()}
 reset(){this.reads=0;this.writes=0;this.batchedReads=0}
 async run(q,...args){
  const r=await this.db.prepare(q).bind(...args).all();
  this.reads+=r.meta.rows_read;this.writes+=r.meta.rows_written;
  return r.results;
 }
 async readBatch(statements){
  const result=await this.db.batch(statements);
  for(const {meta} of result){
   this.reads+=meta.rows_read;this.batchedReads+=meta.rows_read;
  }
  return result.map(item=>item.results);
 }
 async write(s,e,onNewPost){
  const peer=await verify(s,e),wire=storedWire(e);
  // Authorization, target visibility and mutation share one SQLite statement.
  const timed=this.dmRetention&&e.room.startsWith('dm/multi/')&&e.kind==='post';
  const retained=expiring(e.room)&&e.kind==='post';
  const extra=e.kind==='post'&&!e.target?'':` AND EXISTS(SELECT 1 FROM events p WHERE p.room=a.room AND p.grouped=0 AND p.id=? AND p.kind='post'
    AND p.epoch>=a.since AND p.wire<>'' ${e.kind==='read'?"AND p.actor<>a.uid":e.kind==='remove'?"AND (p.actor=a.uid OR (a.server IS NOT NULL AND a.role IN ('owner','mod')))":''})`;
  const rows=await this.run(`INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire${timed?",dm_posted":retained?",posted":""})
   SELECT (SELECT head+1 FROM room_head WHERE room=a.room),a.room,?,a.uid,a.epoch,?,?,?${timed?",unixepoch()":retained?",unixepoch()*1000":""} FROM access a WHERE ${access} AND a.epoch=? AND a.frozen=0
   AND (a.role<>'reader' OR ?='read') AND (a.server IS NULL)=?
   ${peer?"AND EXISTS(SELECT 1 FROM members WHERE room=a.room AND uid=? AND uid<>a.uid AND role='member')":''}
   ${extra} ON CONFLICT DO NOTHING RETURNING seq`,retained&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(e.id)?
     Uint8Array.from(e.id.replaceAll('-','').match(/../g),h=>parseInt(h,16)).buffer:e.id,e.kind,e.target,wire,...identity(s,e.room),e.epoch,e.kind,
   Number(e.room.startsWith('dm/')),...(peer?[peer]:[]),...(extra?[e.target]:[]));
  if(rows.length){
   if(e.kind==='post')onNewPost?.();
   if(this.media&&e.kind==='remove')await this.media.drain().catch(()=>{});
   return rows[0].seq;
  }
  // A retry can acknowledge exactly one existing event. Never overwrite an ID.
  const hit=await this.run(`SELECT e.seq FROM access a JOIN events e ON e.room=a.room WHERE ${access}
   AND a.frozen=0 AND e.epoch=a.epoch AND e.epoch=? AND e.actor=a.uid AND e.kind=? AND e.target=? AND (e.wire=? OR e.wire=?)
   AND ${readable} AND e.grouped=0 AND e.id=?`,
    ...identity(s,e.room),e.epoch,e.kind,e.target,wire,e.wire,e.id);
  if(!hit.length)throw Error('denied');
  return hit[0].seq;
 }
 async dmTimes(s,room,ids){
  if(!this.dmRetention)return [];
  return this.run(`SELECT e.id,nullif(e.dm_posted,0) posted
   FROM json_each(?) i JOIN events e INDEXED BY by_event ON e.room=? AND e.id=i.value AND e.grouped=0
   JOIN access a ON a.room=e.room AND e.epoch>=a.since
   WHERE e.kind='post' AND e.wire<>'' AND a.frozen=0 AND ${access}`,JSON.stringify(ids),room,...identity(s,room));
 }
 async pull(s,room,after=0,expectedEpoch){
  if(!Number.isSafeInteger(after)||after<0)throw Error('cursor');
  // A new member can read a reply without learning a pre-join parent ID.
  const target=expiring(room)?`CASE WHEN e.kind IN ('post','remove') AND e.target<>''
   AND NOT EXISTS(SELECT 1 FROM events src INDEXED BY by_event WHERE src.room=e.room AND src.grouped=0
    AND src.id IN (e.target,unhex(replace(e.target,'-',''))) AND src.kind='post' AND src.epoch>=a.since) THEN '' ELSE e.target END`:'e.target';
  const query=this.db.prepare(`SELECT a.since AS allowedSince,a.frozen AS locked,a.epoch AS currentEpoch,e.seq,e.id,e.actor,e.epoch,e.kind,${target} AS target,e.wire,${this.dmRetention&&room.startsWith('dm/')?"nullif(e.dm_posted,0)":expiring(room)?"e.posted":'NULL'} AS posted FROM access a
    LEFT JOIN events e ON e.room=a.room AND e.seq>? AND ${readable}
    WHERE ${access} ORDER BY e.seq LIMIT 50`).bind(after,...identity(s,room));
  const responses=await this.db.batch([query,...(expiring(room)?[this.db.prepare(waveQuery(true)).bind(room,after,...identity(s,room))]:[])]);
  for(const r of responses){this.reads+=r.meta.rows_read;this.writes+=r.meta.rows_written}
  const rows=responses[0].results;
  if(!rows.length||(expiring(room)&&rows[0].locked))throw Error('denied');
  if(expectedEpoch!==undefined&&(rows[0].currentEpoch!==expectedEpoch||rows[0].locked))throw Error('rotation');
  const page=rows[0].seq==null?[]:rows.map(({allowedSince,locked,currentEpoch,...row})=>unpack(row));
  if(responses[1]){
   page.push(...responses[1].results.map(({visible,...r})=>r));
   page.sort((a,b)=>a.seq-b.seq);page.splice(50);
  }
  if(expiring(room))Object.defineProperty(page,'since',{value:rows[0].allowedSince});
  return page;
 }
 // Atomic snapshot for authenticated sessions with the same cursor.
 async shared(sessions,room,after=0){
  if(sessions.length>60 || !Number.isSafeInteger(after)||after<0)throw Error('cursor');
  // A snapshot contains both the policy version and the events. No TTL window.
  const cache=this.grants?.room===room?this.grants:null;
  const [version,members,events,waves]=await this.db.batch([
   this.db.prepare('SELECT rev FROM policy WHERE id=1'),
   this.db.prepare(`SELECT uid,device,pub,cutoff,since,epoch,frozen FROM access WHERE room=?
    LIMIT CASE WHEN (SELECT rev FROM policy WHERE id=1)=? THEN 0 ELSE -1 END`).bind(room,cache?.rev??-1),
   this.db.prepare(`SELECT e.seq,e.id,e.actor,e.epoch,e.kind,e.target,e.wire,
      CASE WHEN e.kind IN ('read','reaction') THEN p.epoch WHEN e.target<>'' THEN coalesce(p.epoch,0) ELSE e.epoch END AS visible
      FROM events e LEFT JOIN events p ON p.room=e.room AND p.grouped=0 AND p.id=e.target AND p.kind='post' AND (e.kind IN ('post','remove') OR p.wire<>'')
      WHERE e.room=? AND e.seq>? AND (e.kind NOT IN ('read','reaction') OR p.seq IS NOT NULL)
      ORDER BY e.seq LIMIT 50`).bind(room,after),
   ...(expiring(room)?[this.db.prepare(waveQuery(false)).bind(room,after)]:[])
  ]);
  if(waves){
   this.reads+=waves.meta.rows_read;
   events.results.push(...waves.results);events.results.sort((a,b)=>a.seq-b.seq);events.results.splice(50);
  }
  this.reads+=version.meta.rows_read+members.meta.rows_read+events.meta.rows_read;
  const rev=version.results[0]?.rev;
  if(!Number.isSafeInteger(rev))throw Error('missing policy');
  const active=cache?.rev===rev?cache.active:new Map(members.results.map(m=>[m.device,m]));
  this.grants={room,rev,active};
  const page=events.results.map(({visible,...event})=>unpack(event));
  return Promise.all(sessions.map(s=>{
   const m=active.get(s.device);
   if(!m || (expiring(room)&&m.frozen) || m.uid!==s.uid || m.pub!==s.pub || !(s.at>m.cutoff))return null;
   // A page filtered after LIMIT can falsely look like end of history.
   if(events.results.some(e=>e.epoch<m.since || (e.visible<m.since&&(expiring(room)||['read','reaction'].includes(e.kind)))))return this.pull(s,room,after);
   return page;
  }));
 }
 async role(s,room,uid,role){
  if(!['reader','member','mod','out','ban'].includes(role))throw Error('role');
  const rows=await this.run(`UPDATE members SET role=? WHERE room=? AND uid=? AND role NOT IN ('owner','out','ban')
   AND EXISTS(SELECT 1 FROM access a WHERE ${access} AND a.server IS NOT NULL AND
    (a.role='owner' OR (a.uid=? AND ?='out') OR (a.role='mod' AND members.role<>'mod' AND ?<>'mod')) ) RETURNING uid`,
    role,room,uid,...identity(s,room),uid,role,role);
  if(!rows.length)throw Error('denied');
 }
}
