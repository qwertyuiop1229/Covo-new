import {expiring} from './expiry-scope.mjs';
// Isolated fresh-room protocol. Never enable on a legacy encrypted-only log.
// Protected references are authenticated metadata. Message text stays opaque.
import {decode} from '../../src/crypto/deviceKeys.ts';
export const week=604800000;
// Canonical IDs are already packed on insertion. Keep their unique index untouched.
export const extension=[
 'ALTER TABLE events ADD COLUMN posted INTEGER NOT NULL DEFAULT 0',
 'ALTER TABLE events ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0',
 "CREATE INDEX reply_parent ON events(room,target) WHERE kind='post' AND target<>'' AND wire<>''",
 'CREATE TABLE maintenance(room TEXT PRIMARY KEY, base INTEGER DEFAULT 0, dirty INTEGER DEFAULT 0, pos INTEGER DEFAULT 0, due INTEGER DEFAULT 0, version INTEGER DEFAULT 0) WITHOUT ROWID',
 `CREATE TRIGGER invalidate_remove AFTER INSERT ON events WHEN NEW.kind='remove' BEGIN
  UPDATE events SET wire='',actor='',posted=0,target='',pinned=0 WHERE room=NEW.room AND grouped=0 AND id=NEW.target AND kind='post' AND EXISTS(SELECT 1 FROM maintenance WHERE room=NEW.room);
  UPDATE maintenance SET version=version+1,base=0,pos=0,due=min(due,(unixepoch()+86400)*1000) WHERE room=NEW.room;
 END`
];
export async function install(store,room){
 if(!expiring(room))throw Error('legacy');
 if(!(await store.run("SELECT name FROM sqlite_master WHERE name='maintenance'")).length)
  await store.db.batch(extension.map(sql=>store.db.prepare(sql)));
 await store.run('INSERT OR IGNORE INTO maintenance(room) VALUES(?)',room);
}
export function pinData(session,room,id,on,version){
 return new TextEncoder().encode(JSON.stringify(['lab-pin-v1',session.device,session.at,room,id,on,version]));
}
export async function pin(store,s,room,id,on,version,proof){
 const key=await crypto.subtle.importKey('spki',decode(s.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 if(typeof on!=='boolean'||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,proof,pinData(s,room,id,on,version)))throw Error('signature');
 const [r,v]=await store.db.batch([
  store.db.prepare(`UPDATE events SET pinned=? WHERE room=? AND grouped=0 AND id=? AND kind='post' AND wire<>''
    AND EXISTS(SELECT 1 FROM access a JOIN maintenance m ON a.room=m.room
     WHERE a.room=events.room AND a.uid=? AND a.device=? AND a.pub=? AND a.cutoff<? AND a.frozen=0
      AND a.since<=events.epoch AND (a.role IN ('owner','mod') OR (a.server IS NULL AND a.role='member')) AND m.version=?)`)
   .bind(+on,room,id,s.uid,s.device,s.pub,s.at,version),
  store.db.prepare('UPDATE maintenance SET version=version+1,base=0,pos=0 WHERE room=? AND changes()>0').bind(room)
 ]);
 for(const x of [r,v]){store.reads+=x.meta.rows_read;store.writes+=x.meta.rows_written}
 if(!r.meta.changes)throw Error('denied');
}
// Process one 4096-sequence search block at a time. D1 batch is atomic.
// Keep IDs as replay barriers and preserve the high-water sequence.
export function cleanup(room,start,now,head){
 const end=Math.min(start+4096,head);
 const commands=[];
 function add(sql,...args){commands.push([sql,args])}
 add(`UPDATE events SET wire='',actor='',target='',posted=0
 WHERE room=?1 AND seq>?2 AND seq<=?3 AND kind='post' AND pinned=0 AND posted>0 AND posted<=?4 AND wire<>''
 AND seq<(SELECT seq FROM events WHERE room=?1 AND kind='post' AND wire<>'' ORDER BY seq DESC LIMIT 1 OFFSET 99)
 AND NOT EXISTS(SELECT 1 FROM events c INDEXED BY reply_parent WHERE c.room=?1 AND c.kind='post' AND c.target<>'' AND c.target=events.id AND c.wire<>'')`,room,start,end,now-week);
 add(`UPDATE maintenance SET version=version+1 WHERE room=? AND changes()>0`,room);
 add(`DELETE FROM events WHERE room=?1 AND seq>?2 AND seq<=?3 AND seq<?4 AND kind IN ('read','reaction')
 AND NOT EXISTS(SELECT 1 FROM events p INDEXED BY by_event WHERE p.room=?1 AND p.grouped=0 AND p.id=events.target AND p.kind='post' AND p.wire<>'')`,room,start,end,head);
 add('UPDATE maintenance SET dirty=1 WHERE room=? AND changes()>0',room);
 const dirty=" AND EXISTS(SELECT 1 FROM maintenance m WHERE m.room=?1 AND m.dirty=1)";
 // Rebuild only the affected range. Recheck full IDs on lookup as in relay.mjs.
 add('DELETE FROM receipt_pages WHERE room=? AND last_seq>? AND last_seq<=?'+dirty,room,start,end);
 add(`INSERT INTO receipt_pages SELECT room,seq+63-(seq-1)%64 AS stop,json_group_array(substr(target,1,8)||printf('%02d',(seq-1)%64))
 FROM events WHERE room=? AND seq>? AND seq<=? AND grouped=1 ${dirty} GROUP BY stop`,room,start,end-end%64);
 if(end===start+4096){
  add('DELETE FROM receipt_blocks WHERE room=? AND last_seq=?'+dirty,room,end);
  add(`INSERT INTO receipt_blocks SELECT room,substr(prefix,1,1),?,json_group_object(prefix,json(pages))
   FROM (SELECT room,substr(target,1,8) prefix,json_group_array(DISTINCT seq+63-(seq-1)%64) pages
   FROM events WHERE room=? AND seq>? AND seq<=? AND grouped=1 ${dirty.replace("?1","?2")} GROUP BY substr(target,1,8))
   GROUP BY substr(prefix,1,1)`,end,room,start,end);
 }
 // Preserve tail even when all readers disappear, so no cursor is reused.
 add(`UPDATE read_waves SET items=(SELECT json_group_array(json(j.value)) FROM json_each(read_waves.items) j
 WHERE EXISTS(SELECT 1 FROM events p WHERE p.room=?1 AND p.grouped=0 AND p.id=json_extract(j.value,'$[1]') AND p.wire<>'' AND p.kind='post'))
 WHERE room=?1 AND page>=?2 AND page<=?3 AND EXISTS(SELECT 1 FROM json_each(read_waves.items) j
 WHERE NOT EXISTS(SELECT 1 FROM events p WHERE p.room=?1 AND p.grouped=0 AND p.id=json_extract(j.value,'$[1]') AND p.wire<>'' AND p.kind='post'))`,room,start/32,Math.floor((end-1)/32));
 add("DELETE FROM read_waves WHERE room=? AND page>=? AND page<=? AND tail<? AND items='[]'",room,start/32,Math.floor((end-1)/32),head);
 // Skip finished blocks until an unpin or withdrawal invalidates them.
 if(end===start+4096&&end<head)add(`UPDATE maintenance SET base=?3 WHERE room=?1 AND base=?2
   AND NOT EXISTS(SELECT 1 FROM events WHERE room=?1 AND seq>?2 AND seq<=?3
     AND kind='post' AND wire<>'' AND pinned=0)`,room,start,end);
 add('UPDATE maintenance SET dirty=0,pos=CASE WHEN ?=1 THEN base ELSE ? END,due=? WHERE room=?',
     +(end===head),end,end===head?now+86400000:0,room);
 return commands;
}
// Trigger on foreground synchronization. No cron and no votes or inactivity-based device revocation.
// Guard the entire batch, including the cursor, against competing room writers.
export function maintain(store,room,now=Date.now()){
 const pending=store.sweeps??=new Map();
 if(!pending.has(room))pending.set(room,runSweep(store,room,now).finally(()=>pending.delete(room)));
 return pending.get(room);
}
async function runSweep(store,room,now){
 const [m]=await store.run(`SELECT pos,version,(SELECT head FROM room_head WHERE room=?1) head
 FROM maintenance WHERE room=?1 AND due<=?2 AND EXISTS(SELECT 1 FROM rooms WHERE id=?1 AND frozen=0)`,room,now);
 if(!m)return false;
 if(!m.head){
  // No post in an empty, server-timestamped room can expire before this.
  // A withdrawal can bring this deadline forward via invalidate_remove.
  await store.run(`UPDATE maintenance SET due=? WHERE room=? AND due<=?
    AND NOT EXISTS(SELECT 1 FROM events WHERE room=? LIMIT 1)`,now+week,room,now,room);
  return false;
 }
 const guard=store.db.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM maintenance m JOIN rooms r ON r.id=m.room
 WHERE m.room=?1 AND pos=?2 AND version=?3 AND due<=?4 AND frozen=0 AND
 (SELECT head FROM room_head WHERE room=?1)=?5) THEN 1 ELSE json('stale') END`).bind(room,m.pos,m.version,now,m.head);
 const result=await store.db.batch([guard,...cleanup(room,m.pos,now,m.head).map(([q,args],i)=>store.db.prepare(i||!store.expired?q:q+" RETURNING seq,epoch").bind(...args))]);
 for(const r of result){store.reads+=r.meta.rows_read;store.writes+=r.meta.rows_written}
 if(result[1].meta.changes||result[3].meta.changes)store.readers?.clear();
 if(result[1].results.length)store.expired?.(room,result[1].results);
 if(store.media&&result[1].meta.changes)await store.media.drain().catch(()=>{});
 return {expired:result[1].meta.changes,related:result[3].meta.changes,more:m.pos+4096<m.head};
}

// Foreground entry point for the lab. Never display a restored cache before
// checking current access and matching cached IDs against live rows.
// cache Map<seq,{id,wire,...}> includes only posts, with their local derivatives.
export async function resume(store,s,room,cache,now=Date.now()){
 const auth=`SELECT m.version FROM access a JOIN maintenance m ON m.room=a.room
 WHERE a.room=? AND a.uid=? AND a.device=? AND a.pub=? AND a.cutoff<? AND a.frozen=0`;
 const identity=[room,s.uid,s.device,s.pub,s.at];
 try{
  if(!(await store.run(auth,...identity)).length)throw Error('denied');
  const work=await maintain(store,room,now);
  if(store.media&&!work?.expired)await store.media.drain().catch(()=>{});
  const ids=JSON.stringify(Array.from(cache,([seq,p])=>[seq,p.id]));
  const [grant,live]=await store.db.batch([
   store.db.prepare(auth).bind(...identity),
   store.db.prepare(`SELECT e.seq,e.pinned,EXISTS(
    SELECT 1 FROM events c INDEXED BY reply_parent WHERE c.room=e.room AND c.kind='post'
     AND c.target<>'' AND c.target=e.id AND c.wire<>'' AND c.epoch>=a.since) AS referenced FROM access a CROSS JOIN json_each(?) j
    CROSS JOIN events e WHERE a.room=? AND a.uid=? AND a.device=? AND a.pub=? AND a.cutoff<? AND a.frozen=0
    AND e.room=a.room AND e.seq=json_extract(j.value,'$[0]') AND e.id=json_extract(j.value,'$[1]')
    AND e.epoch>=a.since AND e.kind='post' AND e.wire<>''`).bind(ids,...identity)
  ]);
  store.reads+=grant.meta.rows_read+live.meta.rows_read;
  if(!grant.results.length)throw Error('denied');
  const keep=new Map(live.results.map(p=>[p.seq,p]));
  for(const [seq,p] of cache){
   if(!keep.has(seq))cache.delete(seq);
   else {p.pinned=!!keep.get(seq).pinned;p.referenced=!!keep.get(seq).referenced}
  }
  return work;
 }catch(e){cache.clear();throw e}
}
