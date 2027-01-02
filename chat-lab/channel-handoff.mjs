// Only transport individual encrypted post keys between active devices of the same account.
const denied={error:'membership'};
const batchSize=64;
const allowed=`SELECT a.room,a.since,b.agreement FROM channel_roster a
 JOIN channel_roster b ON b.uid=a.uid AND b.room=a.room AND b.since=a.since
 WHERE a.uid=?1 AND a.device=?2 AND a.pub=?3 AND b.device=?4
 AND NOT EXISTS(SELECT 1 FROM guild_channel_types WHERE id=a.room)`;
export async function handoff(store,notify,s,p){
 const {uid,device,pub}=s,{target,room,items}=p;
 if(typeof target!=='string'||!/^[-_a-zA-Z0-9]{22}$/.test(target)||target===device)return denied;
 const args=[uid,device,pub,target,'$."'+device+'"','$."'+target+'"'];
 const missing=`t.body<>'' AND t.epoch>=a.since AND json_extract(t.boxes,?5) IS NOT NULL AND json_extract(t.boxes,?6) IS NULL`;
 if(room===undefined&&!items){
  const rows=await store.run(allowed+' AND EXISTS(SELECT 1 FROM channel_posts t WHERE t.room=a.room AND '+missing+' LIMIT 1)',...args);
  return {rooms:rows.map(r=>r.room)};
 }
 if(typeof room!=='string'||!/^(?:srv|chn)\/[a-f0-9-]{36}$/.test(room))return denied;
 const eligible=allowed+' AND a.room=?7';
 if(items!==undefined){
  if(!Array.isArray(items)||!items.length||items.length>batchSize||!items.every(x=>Number.isSafeInteger(x?.seq)&&x.seq>0&&typeof x.id==='string'&&x.id.length<=64&&typeof x.box==='string'&&/^[\w-]{151}$/.test(x.box)))return denied;
  const rows=await store.run(`WITH authorized AS MATERIALIZED (${eligible})
   UPDATE channel_posts AS t SET boxes=json_set(boxes,?6,json_extract(?8,'$."'||seq||'".box'))
   WHERE room=?7 AND seq IN (SELECT CAST(key AS INTEGER) FROM json_each(?8))
   AND id=json_extract(?8,'$."'||seq||'".id')
   AND EXISTS(SELECT 1 FROM authorized a WHERE ${missing}) RETURNING seq`,
    ...args,room,JSON.stringify(Object.fromEntries(items.map(x=>[x.seq,x]))));
  if(rows.length)notify(uid,'history-sync/'+target+'/'+room);
  return {written:rows.length};
 }
 const before=p.before??Number.MAX_SAFE_INTEGER;
 if(!Number.isSafeInteger(before)||before<1)return denied;
 const rows=await store.run(`WITH authorized AS MATERIALIZED (${eligible})
  SELECT a.agreement,t.seq,t.epoch,t.id,t.device,k.uid,t.reply,json_extract(t.boxes,?5) box
  FROM authorized a CROSS JOIN channel_posts t ON t.room=a.room CROSS JOIN channel_keys k ON k.device=t.device
  WHERE t.seq<?8 AND ${missing} ORDER BY t.seq DESC LIMIT ${batchSize+1}`,...args,room,before);
 return {agreement:rows[0]?.agreement,more:rows.length>batchSize,page:rows.slice(0,batchSize).map(({agreement,...r})=>r)};
}

// Check both directions. Device creation order does not imply key coverage.
export async function syncHistory(store,notify,s,client){
 const rows=await store.run(`SELECT DISTINCT b.device,
 EXISTS(SELECT 1 FROM channel_posts p WHERE p.room=a.room AND p.epoch>=a.since AND p.body<>''
 AND json_extract(p.boxes,'$."'||a.device||'"') IS NOT NULL AND json_extract(p.boxes,'$."'||b.device||'"') IS NULL) outgoing,
 EXISTS(SELECT 1 FROM channel_posts p WHERE p.room=a.room AND p.epoch>=a.since AND p.body<>''
 AND json_extract(p.boxes,'$."'||b.device||'"') IS NOT NULL AND json_extract(p.boxes,'$."'||a.device||'"') IS NULL) incoming
 FROM channel_roster a JOIN channel_roster b ON a.uid=b.uid AND a.room=b.room AND a.since=b.since
 WHERE a.uid=? AND a.device=? AND a.pub=? AND a.device<>b.device
 AND NOT EXISTS(SELECT 1 FROM guild_channel_types WHERE id=a.room)`,s.uid,s.device,s.pub);
 const pending=rows.some(row=>row.incoming);
 if(pending)notify(s.uid,'channel-sync/'+s.device,client);
 return {sources:[...new Set(rows.filter(row=>row.incoming).map(row=>row.device))],targets:[...new Set(rows.filter(row=>row.outgoing).map(row=>row.device))],pending,peers:rows.length>0};
}
