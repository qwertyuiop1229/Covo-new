// Disposable D1 + KV only. KV objects have opaque names, no download URLs.
// Caller supplies an authenticated device session, not credentials from JSON.
const actor='a.uid=? AND a.device=? AND a.pub=? AND a.cutoff<? AND a.frozen=0';
const values=s=>[s.uid,s.device,s.pub,s.at];
export async function attachStorage(store,kv){
 const sql=[
  'CREATE TABLE media_budget(id INTEGER PRIMARY KEY, used INTEGER NOT NULL CHECK(used>=0), ceiling INTEGER NOT NULL)',
  'INSERT INTO media_budget VALUES(1,0,800000000)',
  'CREATE TABLE media_reservations(token TEXT PRIMARY KEY,bytes INTEGER NOT NULL,deadline INTEGER NOT NULL) WITHOUT ROWID',
  'CREATE INDEX reservation_expiry ON media_reservations(deadline)',
  'CREATE TRIGGER media_add AFTER INSERT ON media_reservations BEGIN UPDATE media_budget SET used=used+NEW.bytes WHERE id=1; END',
  'CREATE TRIGGER media_sub AFTER DELETE ON media_reservations BEGIN UPDATE media_budget SET used=used-OLD.bytes WHERE id=1; END',
  "CREATE TABLE media(room TEXT,seq INTEGER,slot INTEGER,object TEXT NOT NULL,expires INTEGER NOT NULL,pending TEXT,gone INTEGER DEFAULT 0,PRIMARY KEY(room,seq,slot)) WITHOUT ROWID",
  `CREATE TRIGGER media_release AFTER DELETE ON media BEGIN
    DELETE FROM media_reservations WHERE token IN(SELECT value FROM json_each(OLD.object));
   END`,
  "CREATE INDEX media_deadline ON media(expires) WHERE gone=0",
  "CREATE INDEX garbage ON media(room,seq,slot) WHERE gone=1",
  `CREATE TRIGGER retire_media AFTER UPDATE OF wire ON events
   WHEN OLD.kind='post' AND OLD.wire<>'' AND NEW.wire='' BEGIN
    UPDATE media SET gone=1 WHERE room=OLD.room AND seq=OLD.seq;
   END`
 ];
 await store.db.batch(sql.map(q=>store.db.prepare(q)));
 store.media=storage(store,kv);
 return store.media;
}
export function storage(store,kv){
 // Reserve against concurrent transfers before KV. An ambiguous failure keeps
 // the reservation until the KV expiration, including after a process crash.
 async function reserve(key,size,deadline){
  const take=()=>store.run(`INSERT INTO media_reservations SELECT ?,?,? FROM media_budget
   WHERE id=1 AND used+?<=ceiling RETURNING token`,key,size,deadline,size);
  if((await take()).length)return;
  await store.run('DELETE FROM media_reservations WHERE token IN (SELECT token FROM media_reservations WHERE deadline<=unixepoch() ORDER BY deadline LIMIT 256)');
  if(!(await take()).length)throw Error('添付の保存容量がいっぱいです。時間をおいて再度お試しください。');
 }
 async function abandon(keys,token){
  const removed=await Promise.allSettled(keys.map(k=>kv.delete(k)));
  if(removed.every(r=>r.status==='fulfilled'))await store.run('DELETE FROM media_reservations WHERE token=?',token);
 }
 const originalKeys=list=>JSON.parse(list).filter(k=>!k.startsWith('thumb:'));
 function checkThumb(preview){
  if(preview!==undefined&&(!(preview instanceof ArrayBuffer)||preview.byteLength<17||preview.byteLength>32784))throw Error('invalid preview');
 }
 const auth=`SELECT e.seq,e.posted FROM events e JOIN access a ON a.room=e.room
   WHERE e.room=? AND e.id=? AND e.grouped=0 AND e.kind='post' AND e.wire<>'' AND e.epoch>=a.since
    AND e.posted>1000*(unixepoch()-259200) AND ${actor} AND a.uid=e.actor AND a.role<>'reader'`;
 const lookup=async(s,room,id,slot)=>(await store.run(`SELECT m.object,m.expires FROM access a
   JOIN events e ON e.room=a.room JOIN media m ON m.room=e.room AND m.seq=e.seq
   WHERE e.room=? AND e.grouped=0 AND e.id=? AND e.kind='post' AND e.wire<>''
   AND m.pending IS NULL AND m.gone=0 AND m.expires>unixepoch() AND m.slot=? AND e.epoch>=a.since AND ${actor}`,room,id,slot,...values(s)))[0];
 let draining;
 async function collect(){
  // The absolute KV expiry is authoritative, so expired objects need no KV delete call.
  await store.run(`DELETE FROM media WHERE (room,seq,slot) IN
    (SELECT room,seq,slot FROM media INDEXED BY media_deadline WHERE gone=0 AND expires<=unixepoch() LIMIT 16)`);
  const rows=await store.run('SELECT room,seq,slot,object FROM media INDEXED BY garbage WHERE gone=1 LIMIT 16');
  const done=[];
  for(const row of rows)try{
   const keys=JSON.parse(row.object);
   for(const key of keys)await kv.delete(key);
   done.push(row);
  }catch{/* Never return stale bytes. Retry on the next foreground change. */}
  if(done.length)await store.db.batch(done.map(r=>store.db.prepare(
   'DELETE FROM media WHERE room=? AND seq=? AND slot=? AND object=? AND gone=1'
  ).bind(r.room,r.seq,r.slot,r.object))).then(results=>{
   for(const r of results){store.reads+=r.meta.rows_read;store.writes+=r.meta.rows_written}
  });
  return done.length;
 }
 return {
  drain(){return draining??=collect().finally(()=>{draining=null})},
  async upload(s,room,id,slot,cipher,preview){
   return this.uploadParts(s,room,id,slot,[cipher],preview);
  },
  async uploadParts(s,room,id,slot,parts,preview){
   checkThumb(preview);
   const cap=24*1024*1024+16;
   if(!Number.isInteger(slot)||slot<0||slot>4||!Array.isArray(parts)||!parts.length||parts.length>2||
    parts.some((p,i)=>!(p instanceof ArrayBuffer)||p.byteLength<17||p.byteLength>cap||
      i<parts.length-1&&p.byteLength!==cap))throw Error('invalid part');
   const args=[room,id,...values(s)];
   const [grant]=await store.run(auth,...args);
   if(!grant)throw Error('denied');
   const expiration=Math.floor(grant.posted/1000)+259200;
   if(expiration*1000-Date.now()<61000)throw Error('expired');
   const keys=[],token=crypto.randomUUID();
   await reserve(token,parts.reduce((n,p)=>n+p.byteLength,preview?.byteLength??0),expiration);
   try{
    if(preview){
     keys.push('thumb:'+crypto.randomUUID());
     await kv.put(keys[0],preview,{expiration});
    }
    for(const [i,part] of parts.entries()){
     const key=i===0?token:crypto.randomUUID();
     keys.push(key);
     await kv.put(key,part,{expiration});
    }
   }catch(e){
    await abandon(keys,token);
    throw e;
   }
   // If the DB response is lost the transaction might have succeeded.
   // Leave the expiring parts intact unless rejection is certain.
   const saved=await store.run(`INSERT INTO media(room,seq,slot,object,expires)
     SELECT ?,x.seq,?,?,? FROM (${auth}) x WHERE 1 ON CONFLICT DO NOTHING RETURNING seq`,
     room,slot,JSON.stringify(keys),expiration,...args);
   if(!saved.length){
    await abandon(keys,token);
    throw Error('stale');
   }
  },
  // Each request transfers exactly one part. A staged prefix is never downloadable.
  async progress(s,room,id,slot){
   const [grant]=await store.run(`SELECT m.pending,m.object FROM (${auth}) x LEFT JOIN media m
    ON m.room=? AND m.seq=x.seq AND m.slot=? AND m.gone=0`,room,id,...values(s),room,slot);
   if(!grant)throw Error('denied');
   return {offset:grant.object?originalKeys(grant.object).length:0,digest:grant.pending,done:!!grant.object&&!grant.pending};
  },
  async putPart(s,room,id,slot,index,part,previous,preview){
   checkThumb(preview);
   if(!Number.isInteger(slot)||slot<0||slot>4||!(part instanceof ArrayBuffer)||part.byteLength<17||
    part.byteLength>24*1024*1024+16||![0,1].includes(index)||(!index&&part.byteLength!==24*1024*1024+16))throw Error('invalid part');
   const args=[room,id,...values(s)];
   const [grant]=await store.run(auth,...args);
   if(!grant)throw Error('denied');
   const expiration=Math.floor(grant.posted/1000)+259200;
   if(expiration*1000-Date.now()<61000)throw Error('expired');
   const key=crypto.randomUUID();
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',part)),b=>b.toString(16).padStart(2,'0')).join('');
   const keys=[key];
   await reserve(key,part.byteLength+(!index&&preview?preview.byteLength:0),expiration);
   try{
    await kv.put(key,part,{expiration});
    if(index===0&&preview){
     keys.push('thumb:'+crypto.randomUUID());await kv.put(keys[1],preview,{expiration});
    }
   }catch(e){await abandon(keys,key);throw e}
   const saved=index===0?await store.run(`INSERT INTO media(room,seq,slot,object,expires,pending)
    SELECT ?,x.seq,?,?,?,? FROM (${auth}) x WHERE 1 ON CONFLICT DO NOTHING RETURNING seq`,
    room,slot,JSON.stringify(keys),expiration,digest,...args):
    await store.run(`UPDATE media SET object=json_insert(object,'$[#]',?),pending=NULL WHERE room=? AND slot=?
     AND pending=? AND gone=0 AND seq IN(SELECT seq FROM (${auth})) RETURNING seq`,key,room,slot,previous,...args);
   if(!saved.length){await abandon(keys,key);throw Error('stale')}
   return digest;
  },
  async getPart(s,room,id,slot,index){
   const manifest=await lookup(s,room,id,slot);
   if(!manifest)throw Error('denied');
   const key=index===-1?JSON.parse(manifest.object).find(k=>k.startsWith('thumb:')):originalKeys(manifest.object)[index];
   if(!Number.isInteger(index)||!key)throw Error('invalid part');
   const data=await kv.get(key,'arrayBuffer');
   if(!data||manifest.object!==(await lookup(s,room,id,slot))?.object)throw Error('gone');
   return {data,expires:manifest.expires*1000};
  },
  async getParts(s,room,id,slot){
   const manifest=await lookup(s,room,id,slot);
   if(!manifest)throw Error('denied');
   const parts=[];
   for(const key of originalKeys(manifest.object)){
    const data=await kv.get(key,'arrayBuffer');
    if(!data||manifest.object!==(await lookup(s,room,id,slot))?.object)throw Error('gone');
    parts.push(data);
   }
   Object.defineProperty(parts,'expires',{value:manifest.expires*1000});
   return parts;
  },
  async get(s,room,id,slot){
   const parts=await this.getParts(s,room,id,slot);
   if(parts.length!==1)throw Error('multipart');
   return parts[0];
  }
 };
}
