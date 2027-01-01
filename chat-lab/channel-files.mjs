// Isolated channel attachment adapter. KV never contains file keys or names.
import {ATTACHMENT_PREVIEW_MAX_BYTES,ATTACHMENT_TAG_BYTES} from '../src/security/attachmentLimits.ts';
const chunk=24*1024*1024;
export async function channelFiles(store,kv,install=true,dm=false,{thumbnails=false}={}){
 const run=(...args)=>store.run(...args);
 if(install)await run('CREATE TABLE IF NOT EXISTS channel_parts(room TEXT,post TEXT,slot INTEGER,part INTEGER,tag TEXT,expires INTEGER,ready INTEGER,bytes INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(room,post,slot,part)) WITHOUT ROWID');
 if(install)await run('CREATE TABLE IF NOT EXISTS media_usage(op TEXT PRIMARY KEY,day INTEGER NOT NULL,used INTEGER NOT NULL) WITHOUT ROWID');
 // Count attempted mutations, including an uncertain response. One atomic
 // reservation across DM and channel, using D1 UTC rather than client time.
 async function reserve(op,limit=800){
  const [ok]=await run(`INSERT INTO media_usage VALUES(?,unixepoch()/86400,1)
   ON CONFLICT(op) DO UPDATE SET used=CASE WHEN day<excluded.day THEN 1 ELSE used+1 END,day=excluded.day
   WHERE day<excluded.day OR (day=excluded.day AND used<?) RETURNING used`,op,limit);
  if(!ok)throw Error('media-limit');
 }
 const remove=async tag=>{await reserve('delete');await kv.delete(tag)};
 const read=dm?`SELECT x.tag FROM channel_parts x JOIN events t ON t.room=x.room AND t.id=x.post AND t.grouped=0
   JOIN access a ON a.room=x.room AND a.device=? AND a.uid=? AND a.pub=?
   WHERE x.room=? AND x.post=? AND x.slot=? AND x.part=? AND x.ready=1 AND x.expires>unixepoch() AND a.frozen=0 AND t.kind='post' AND t.wire<>''`:`SELECT x.tag FROM channel_parts x JOIN channel_posts t ON t.room=x.room AND t.id=x.post
   JOIN channel_roster r ON r.room=x.room AND r.device=? AND r.uid=? AND r.pub=?
   WHERE x.room=? AND x.post=? AND x.slot=? AND x.part=? AND x.ready=1 AND x.expires>unixepoch()
    AND t.body<>'' AND t.epoch>=r.since AND json_extract(t.boxes,'$."'||r.device||'"') IS NOT NULL`;
 function validate(slot,part){
  if(!Number.isInteger(slot)||slot<0||slot>4||!(part===0||part===1||part===-1&&thumbnails))throw Error('part');
 }
 const uploadAllowed=" AND NOT EXISTS(SELECT 1 FROM next_limits l WHERE l.uid=r.uid AND l.feature IN ('attachment','send') AND l.until>unixepoch())";
 function uploadSource(original=''){
  return dm?` FROM events t JOIN access r ON r.room=t.room AND r.uid=t.actor${original}
     WHERE t.room=? AND t.id=? AND t.grouped=0 AND t.kind='post' AND t.wire<>'' AND r.frozen=0 AND r.epoch=t.epoch AND r.device=? AND r.uid=? AND r.pub=? AND json_extract(t.wire,'$.device')=r.device`:`
    FROM channel_posts t JOIN channel_roster r ON r.room=t.room AND r.device=t.device${original}
    WHERE t.room=? AND t.id=? AND t.body<>'' AND t.epoch=r.epoch AND r.device=? AND r.uid=? AND r.pub=? AND r.role<>'reader'
   `;
 }
 const partTag=(room,id,slot,part,digest)=>['next',room,id,slot,part,digest].join('/');
 const activeOriginal=` AND EXISTS(SELECT 1 FROM channel_parts base WHERE base.room=x.room AND base.post=x.post
  AND base.slot=x.slot AND base.part=0 AND base.ready=1 AND base.expires>unixepoch())`;
 const activeSession=` AND EXISTS(SELECT 1 FROM users u WHERE u.uid=? AND u.disabled=0 AND u.cutoff<?)`;
 return {
  async status(s,room,id,slot,part,digest){
   validate(slot,part);
   if(part<0)throw Error('part');
   const [grant]=await run(`SELECT EXISTS(SELECT 1 FROM channel_parts x WHERE x.room=t.room AND x.post=t.id
    AND x.slot=? AND x.part=? AND x.tag=? AND x.ready=1 AND x.expires>unixepoch()) ready
    ${uploadSource()} ${uploadAllowed}`,slot,part,partTag(room,id,slot,part,digest),room,id,s.device,s.uid,s.pub);
   if(!grant)throw Error('denied');
   return !!grant.ready;
  },
  async put(s,room,id,slot,part,data,expected){
   validate(slot,part);
   const thumbnail=part===-1;
   const limit=thumbnail?ATTACHMENT_PREVIEW_MAX_BYTES:chunk;
   if(!(data instanceof ArrayBuffer)||data.byteLength<=ATTACHMENT_TAG_BYTES||data.byteLength>limit+ATTACHMENT_TAG_BYTES)throw Error('size');
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
   if(expected!==undefined&&digest!==expected)throw Error('digest');
   const tag=partTag(room,id,slot,part,digest);
   const args=[room,id,slot,part];
   await run('DELETE FROM channel_parts WHERE (room,post,slot,part) IN (SELECT room,post,slot,part FROM channel_parts WHERE expires<=unixepoch() ORDER BY expires LIMIT 12)');
   const quota=" AND ((SELECT coalesce(sum(bytes),0) FROM channel_parts WHERE expires>unixepoch())+?<=805306368 OR EXISTS(SELECT 1 FROM channel_parts WHERE room=? AND post=? AND tag=?))";
   const original=thumbnail?` JOIN channel_parts base ON base.room=t.room AND base.post=t.id
    AND base.slot=? AND base.part=0 AND base.ready=1 AND base.expires>unixepoch()`:'';
   // Preserve legacy deadlines. New media is removed with the owning post.
   const persistent=Number.MAX_SAFE_INTEGER;
   const expiry=thumbnail?'base.expires':String(persistent);
   const [saved]=await run(`INSERT INTO channel_parts SELECT t.room,t.id,?,?,?,${expiry},0,? ${uploadSource(original)} ${uploadAllowed} ${quota}
    ON CONFLICT(room,post,slot,part) DO UPDATE SET tag=excluded.tag WHERE channel_parts.tag=excluded.tag AND channel_parts.expires>unixepoch()
    RETURNING expires,ready`,slot,part,tag,data.byteLength,...(thumbnail?[slot]:[]),room,id,s.device,s.uid,s.pub,data.byteLength,room,id,tag);
   if(!saved){
    if((await run("SELECT 1 FROM next_limits WHERE uid=? AND feature IN ('attachment','send') AND until>unixepoch()",s.uid)).length)throw Error('feature restricted');
    throw Error('denied');
   }
   if(!saved.ready){
    try{await reserve('put',thumbnail?400:800)}catch(error){
     if(error.message==='media-limit')await run('DELETE FROM channel_parts WHERE room=? AND post=? AND slot=? AND part=? AND ready=0 AND tag=?',...args,tag);
     throw error;
    }
    await kv.put(tag,data,saved.expires===persistent?{}:{expiration:saved.expires});
    const [committed]=await run('UPDATE channel_parts SET ready=1 WHERE room=? AND post=? AND slot=? AND part=? AND tag=? RETURNING ready',...args,tag);
    if(!committed){
     await run("INSERT OR IGNORE INTO team_cleanup VALUES(?,?)",tag,saved.expires);
     await remove(tag);
     await run("DELETE FROM team_cleanup WHERE tag=?",tag);
     throw Error('denied');
    }
   }
   if(!(await run(thumbnail?read+activeOriginal:read,s.device,s.uid,s.pub,...args)).length){await remove(tag);throw Error('denied')}
  },
  async get(s,room,id,slot,part,reportAvailability=false){
   validate(slot,part);
   const grantArgs=[s.device,s.uid,s.pub,room,id];
   const sessionArgs=[s.uid,s.at];
   const args=[...grantArgs,slot,part,...sessionArgs];
   const query=read+(part===-1?activeOriginal:'')+activeSession;
   const [item]=await run(query,...args);
   if(item){
    const data=await kv.get(item.tag,'arrayBuffer');
    // Access can change while the object is being read.
    if((await run(query,...args))[0]?.tag!==item.tag)throw Error('denied');
    if(data)return data;
   }
   if(reportAvailability){
    const authorized=dm?`SELECT dm_posted posted FROM events t
     JOIN access a ON a.room=t.room AND a.device=? AND a.uid=? AND a.pub=?
     WHERE t.room=? AND t.id=? AND t.grouped=0 AND t.kind='post' AND t.wire<>'' AND a.frozen=0`:`
     SELECT t.posted FROM channel_posts t JOIN channel_roster r ON r.room=t.room AND r.device=? AND r.uid=? AND r.pub=?
     WHERE t.room=? AND t.id=? AND t.body<>'' AND t.epoch>=r.since AND json_extract(t.boxes,'$."'||r.device||'"') IS NOT NULL`;
    const [grant]=await run(authorized+activeSession,...grantArgs,...sessionArgs);
    if(grant&&part===-1)return null;
    if(grant&&grant.posted>Math.floor(Date.now()/1000)-300)return undefined;
   }
   throw Error('denied');
  },
  async eraseBatch(uid){
   const rows=await run('SELECT tag,expires<=unixepoch() expired FROM next_erase_files WHERE uid=? LIMIT 17',uid);
   const tags=[];
   for(const {tag,expired} of rows.slice(0,16)){
    if(!expired)await remove(tag);
    tags.push(tag);
   }
   if(tags.length)await run("DELETE FROM next_erase_files WHERE uid=? AND tag IN (SELECT value FROM json_each(?))",uid,JSON.stringify(tags));
   return rows.length>16;
  },
  async sweep(tags){
   const batch=tags
    ? await run('SELECT tag,expires<=unixepoch() expired FROM team_cleanup WHERE tag IN (SELECT value FROM json_each(?)) LIMIT 16',JSON.stringify(tags))
    : await run('SELECT tag,expires<=unixepoch() expired FROM team_cleanup ORDER BY tag LIMIT 16');
   const done=[];
   try{
    for(const item of batch){
     if(!item.expired)await remove(item.tag);
     done.push(item.tag);
    }
   }finally{
    if(done.length)await run('DELETE FROM team_cleanup WHERE tag IN (SELECT value FROM json_each(?))',JSON.stringify(done));
   }
   return done.length;
  },
  async prune(room){
   // KV expiry is the fallback for a large batch or an interrupted sweep.
   const expired=await run(`SELECT DISTINCT post FROM channel_parts x WHERE room=? AND
    (expires<=unixepoch() OR NOT EXISTS(SELECT 1 FROM channel_posts t WHERE t.room=x.room AND t.id=x.post AND t.body<>'')) LIMIT 8`,room);
   if(expired.length)await this.clean(room,expired.map(x=>x.post));
  },
  async clean(room,id){
   const ids=Array.isArray(id)?id:[id];
   const condition=`room=? AND post IN (SELECT value FROM json_each(?)) AND
    (expires<=unixepoch() OR NOT EXISTS(SELECT 1 FROM ${dm?'events':'channel_posts'} t WHERE t.room=channel_parts.room AND t.id=channel_parts.post AND ${dm?"t.grouped=0 AND t.wire":"t.body"}<>''))`;
   const q=sql=>store.db.prepare(sql+condition).bind(room,JSON.stringify(ids));
   const [,deleted]=await store.db.batch([q('INSERT OR IGNORE INTO team_cleanup SELECT tag,expires FROM channel_parts WHERE '),q('DELETE FROM channel_parts WHERE ')]);
   if(deleted.meta.changes)await this.sweep();
   return deleted.meta.changes;
  }
 };
}
