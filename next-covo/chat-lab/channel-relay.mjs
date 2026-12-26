// Public MLS material only. Sessions are supplied by the authenticated caller.
export async function relay(store,s,room,epoch,kind,item,elected){
 const auth='SELECT 1 FROM channel_roster WHERE room=? AND epoch=? AND uid=? AND device=? AND pub=?';
 const args=[room,epoch,s.uid,s.device,s.pub];
 const run=(...a)=>store.run(...a);
 if(kind==='reserve'){
  const id=item.value.join.packageId,payload=JSON.stringify(item);
  if(payload.length>8192||payload.includes('privatePackage')||item.value.join.device!==s.device||item.value.join.uid!==s.uid||
     !Number.isSafeInteger(item.value.expires))throw Error('package');
  await run(`INSERT OR IGNORE INTO channel_packages SELECT ?,?,?,?,?,NULL WHERE EXISTS(${auth})
    AND ? BETWEEN unixepoch()+60 AND unixepoch()+604900
    AND (SELECT count(*) FROM channel_packages WHERE room=? AND device=? AND epoch IS NULL AND expires>unixepoch())<4`,
    room,s.device,id,payload,item.value.expires,...args,item.value.expires,room,s.device);
  return;
 }
 const founder='SELECT device FROM channel_leaders WHERE room=? AND epoch=?';
 if(kind==='recover'){
  // Only an incomplete enrollment can time out. Bump the room epoch with
  // a compare-and-set so late commits cannot join the replacement group.
  const rows=await run(`UPDATE rooms SET epoch=epoch+1 WHERE id=? AND epoch=? AND EXISTS(${auth} AND role<>'reader')
   AND EXISTS(SELECT 1 FROM channel_leaders l WHERE l.room=?1 AND l.epoch=?2 AND l.device<>? AND
    max(l.started,coalesce((SELECT max(created) FROM channel_relay WHERE room=?1 AND epoch=?2),0))<=unixepoch()-120)
   AND (SELECT count(*) FROM channel_relay WHERE room=?1 AND epoch=?2)<(SELECT count(*)-1 FROM channel_roster WHERE room=?1 AND epoch=?2)
   AND NOT EXISTS(SELECT 1 FROM channel_roster r WHERE r.room=?1 AND r.epoch=?2
     AND NOT EXISTS(SELECT 1 FROM channel_packages k WHERE k.room=?1 AND k.device=r.device AND k.epoch IS NULL AND k.expires>unixepoch()+30))
   RETURNING epoch`,room,epoch,...args,s.device);
  return rows[0]?.epoch??null;
 }
 if(kind==='join'){
  const q=(sql,...a)=>store.db.prepare(sql).bind(...a);
  // First available member coordinates. Reserve one distinct package per
  // device in the same D1 transaction; never reassign a consumed package.
  const result=await store.db.batch([
   q(`INSERT OR IGNORE INTO channel_leaders SELECT ?,?,?,unixepoch() WHERE EXISTS(${auth})
    AND NOT EXISTS(SELECT 1 FROM channel_roster r WHERE r.room=? AND r.epoch=?
      AND NOT EXISTS(SELECT 1 FROM channel_packages k WHERE k.room=r.room AND k.device=r.device AND k.epoch IS NULL AND k.expires>unixepoch()+30))`,room,epoch,s.device,...args,room,epoch),
   q(`UPDATE channel_packages SET epoch=? WHERE room=? AND epoch IS NULL AND EXISTS(${auth})
     AND (?=(${founder})) AND device IN(SELECT device FROM channel_roster WHERE room=? AND epoch=?)
     AND NOT EXISTS(SELECT 1 FROM channel_packages k WHERE k.room=? AND k.device=channel_packages.device AND k.epoch=?)
     AND id=(SELECT id FROM channel_packages k WHERE k.room=? AND k.device=channel_packages.device AND k.epoch IS NULL AND k.expires>unixepoch()+30 ORDER BY expires,id LIMIT 1)`,
     epoch,room,...args,s.device,room,epoch,room,epoch,room,epoch,room),
   q(`SELECT device,payload,(${founder}) AS leader FROM channel_packages WHERE room=? AND epoch=? AND EXISTS(${auth})`,room,epoch,room,epoch,...args)
  ]);
  if(result[0].meta.changes&&result[2].results.length>1)await elected?.();
  return result[2].results.map(r=>({...JSON.parse(r.payload),device:r.device,leader:r.leader}));
 }
 if(!/^([1-9]|[1-5][0-9])$/.test(kind))throw Error('step');
 if(item){
  const payload=JSON.stringify(item);
  if(payload.length>90000||payload.includes('privatePackage'))throw Error('payload');
  await run(`INSERT OR IGNORE INTO channel_relay SELECT ?,?,?,?,?,unixepoch() WHERE EXISTS(${auth}) AND ?=(${founder})
    AND ?=(SELECT count(*)+1 FROM channel_relay WHERE room=?1 AND epoch=?2)
    AND ?<(SELECT count(*) FROM channel_roster WHERE room=?1 AND epoch=?2)`,
   room,epoch,kind,s.device,payload,...args,s.device,room,epoch,Number(kind),Number(kind));
 }
 const rows=await run(`SELECT device,payload FROM channel_relay WHERE room=? AND epoch=? AND kind=? AND EXISTS(${auth})`,room,epoch,kind,...args);
 return rows.map(r=>({...JSON.parse(r.payload),device:r.device}));
}
