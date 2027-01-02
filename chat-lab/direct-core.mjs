import {handoff,syncHistory} from './channel-handoff.mjs';
import {expireDirect} from './dm-retention.mjs';
import {social} from './social.mjs';
import {registerChannelKey,channel} from './channel.mjs';
import {guild} from './guild.mjs';
import {readMlsPackage,validateMlsWelcome,validateMlsWire} from '../src/crypto/mlsGroup.ts';
const requireOk=ok=>{if(!ok)throw Error('denied')};
export async function dispatch(store,notify,s,p){
 const sql=(q,...args)=>store.db.prepare(q).bind(...args);
  const {uid,device,pub}=s;
  const one=async(q,...args)=>(await store.run(q,...args))[0];
  const child=device!==s.parent;
  const extra=['palette','linkCard','relation','rename','moveFolder','serverOrder','folder','visibility','inbox','nickname','profile','profileDetails','profileNote','typing','mute','readServer'].includes(p.op);
  if(child&&!extra)requireOk(['rotate','peerTransition','dmAction','channel','guild','list','join','pull','send','restored','restore'].includes(p.op));
  if(p.op==='register'){
   requireOk(typeof p.name==='string'&&/^[a-z0-9_]{3,24}$/.test(p.name));
   if(await one('SELECT 1 FROM handles WHERE name=? AND uid<>?',p.name,uid))return {error:'taken'};
   await store.db.batch([sql('INSERT OR IGNORE INTO users(uid) VALUES(?)',uid),
    sql("INSERT INTO policy(id,rev) SELECT 1,0 WHERE NOT EXISTS(SELECT 1 FROM users WHERE uid=? AND disabled=0 AND cutoff<?)",uid,s.at),
    sql('INSERT OR IGNORE INTO devices(id,uid,pub) VALUES(?,?,?)',device,uid,pub),
    sql('INSERT OR IGNORE INTO handles VALUES(?,?,?)',uid,p.name,device)]);
  }
  const lookup=()=>one('SELECT name'+(['list','register'].includes(p.op)?',(SELECT joinedAt FROM next_joined WHERE uid=h.uid) joinedAt':'')+(store.checkPolicy?',(SELECT config FROM next_ops WHERE id=1) serviceConfig':'')+' FROM handles h JOIN devices d ON d.id=h.device JOIN users u ON u.uid=h.uid WHERE h.uid=? AND d.uid=h.uid AND d.id=? AND d.pub=? AND d.revoked=0 AND u.disabled=0 AND u.cutoff<?',uid,s.parent,s.parentPub,s.at);
  let me=await lookup();
  if(!me&&s.replaced&&!child&&p.op==='list'&&await one('SELECT 1 FROM handles WHERE uid=? AND device=?',uid,s.replaced)){
   // A completed Firestore approval can be retried on the next startup.
   await movePrimary(store,uid,s.replaced,device,pub,s.at);
   me=await lookup();me.retired=s.replaced;
   for(const a of await store.run('SELECT DISTINCT uid FROM members WHERE room IN (SELECT room FROM members WHERE uid=?)',uid))notify(a.uid);
  }
  if(!me){requireOk(p.op==='list');return {name:null}}
  if(me.serviceConfig){
   const service=store.checkPolicy(JSON.parse(me.serviceConfig),uid,p);
   if(p.op==='list')me.serviceStatus=service;
   // Receipts can travel with a publish, history, reaction or guild snapshot.
   if(service?.maintenance?.channelSeen){
    if(p.op==='channel')p={...p,seen:undefined};
    if(p.op==='guild'&&p.history)p={...p,history:{...p.history,seen:undefined}};
   }
  }
  delete me.serviceConfig;
  if(p.op==='channel'){
   if(child)requireOk(s.link===device);
   if(p.cmd==='syncHistory'){
    const [key]=await store.run("SELECT 1 FROM channel_keys WHERE uid=? AND device=? AND pub=? AND retired=0",uid,device,pub);
    if(!key)return {error:'membership'};
    return syncHistory(store,notify,s,p.client);
   }
   if(p.cmd==='handoff')return handoff(store,notify,s,p);
   return channel(store,notify,s,p);
  }
  if(child&&(extra||['guild','list'].includes(p.op)))requireOk(s.link===device&&!await one('SELECT 1 FROM devices WHERE id=? AND (uid<>? OR revoked=1 OR pub<>?)',device,uid,pub));
  if(p.op==='linkCard')return {ok:true};
  if(extra)return social(store,notify,s,p);
  if(p.op==='guild'){
   const result=await guild(store,notify,s,p);
   if(p.cmd==='show'&&!result.error&&p.history){
    const {room,epoch,since,revision,after,seen,cursors,compactKeys,emptyDelta,receiptDelta,receiptVersion,receiptSize,cross}=p.history;
    const child=result.channels?.find(entry=>entry.id===room);
    if(room===p.room||child&&[null,undefined,'text','announcement'].includes(child.kind)){
     // The directory describes the selected channel. Its history still performs
     // the same independent device, membership and history-cursor checks.
     const history=await channel(store,notify,s,{room,cmd:'history',cachedSeq:p.history.cachedSeq,client:p.client,epoch,since,revision,after,seen,cursors,compactKeys,emptyDelta,receiptDelta,receiptVersion,receiptSize,cross});
     return {...result,history};
    }
   }
   if(!p.view||['index','show'].includes(p.cmd)||result.error)return result;
   const index=['decline','leave'].includes(p.cmd);
   try{
    const view=await guild(store,notify,s,{cmd:index?'index':'show',profileVersions:p.profileVersions,room:result.room??p.room});
    return {...result,view};
   }catch(error){
    // Return the committed membership even if its optional overview cannot be prepared.
    if(p.cmd==='joinShared'||p.cmd==='join')return result;
    throw error;
   }
  }
  if(['list','register'].includes(p.op)){
   if(!me.joinedAt&&Number.isSafeInteger(s.joinedAt)&&s.joinedAt>0){
    await store.run('INSERT OR IGNORE INTO next_joined VALUES(?,?)',uid,s.joinedAt);
    me.joinedAt=s.joinedAt;
   }
   if(p.channels&&s.agreement){
    const known=await one(`SELECT (SELECT json_group_array(k.device) FROM channel_keys k WHERE k.uid=c.uid AND k.retired=0 AND k.device<>c.device) newer
      FROM channel_keys c WHERE c.uid=? AND c.device=? AND c.retired=0 AND c.pub=?`,uid,device,pub);
    if(!known){
     await registerChannelKey(store,s);
     if(child||p.syncHistory)notify(uid,'channel-sync/'+device,p.client);
     if(p.syncHistory&&child)me.historyPending=true;
    }else if(known.newer!=='[]'&&p.syncHistory){
     const result=await syncHistory(store,notify,s,p.client);
     if(result.targets.length)me.historyTargets=result.targets;
     if(result.pending)me.historyPending=true;
    }else if(known.newer!=='[]')me.historyTargets=JSON.parse(known.newer);
   }
   const rows=await store.run(`SELECT f.room,h.name,h.uid,h.device,d.pub,f.sender=? outgoing,f.welcome IS NOT NULL accepted,d.revoked OR u.disabled inactive,j.joinedAt
    FROM friends f JOIN handles h ON h.uid=CASE WHEN sender=? THEN recipient ELSE sender END
    JOIN devices d ON h.device=d.id JOIN users u ON u.uid=h.uid LEFT JOIN next_joined j ON j.uid=h.uid
    WHERE (sender=? OR recipient=?)
    AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid=f.sender AND peer=f.recipient) OR (uid=f.recipient AND peer=f.sender))`,uid,uid,uid,uid);
   me.inactive=rows.filter(x=>x.inactive).map(x=>x.room);
   for(let i=rows.length-1;i>=0;i--)if(rows[i].inactive)rows.splice(i,1);else delete rows[i].inactive;
   if(p.prepareDevices===true){
    const rooms=JSON.stringify(rows.filter(r=>r.accepted).map(r=>r.room));
    me.preparing=(await store.run(`SELECT DISTINCT l.room FROM json_each(?) r
     JOIN links l ON l.room=r.value AND l.uid=? AND l.joined IS NULL
     JOIN devices d ON d.id=l.device AND d.revoked=0
     WHERE l.device<>?`,rooms,uid,device)).map(r=>r.room);
   }
   const guilds=p.directory===true?(await guild(store,notify,s,{cmd:'index',iconTags:p.iconTags})).rows:undefined;
   if(p.social&&p.directory&&Array.isArray(p.cached)&&p.cached.length&&p.cached.length<=256){
    // Report only the caller's absent memberships. Never disclose whether the channel exists.
    me.absent=(await store.run(`SELECT value room FROM json_each(?) c
      WHERE NOT EXISTS(SELECT 1 FROM members m WHERE m.uid=? AND m.room=c.value AND m.role NOT IN ('out','ban'))`,
      JSON.stringify(p.cached),uid)).map(x=>x.room);
   }
   if(p.social){
    const ids=JSON.stringify([uid,...rows.filter(x=>x.accepted).map(x=>x.uid)]);
    const profiles=await store.run(`SELECT uid,version,CASE WHEN version=coalesce(json_extract(?,'$."'||uid||'"'),0) THEN NULL ELSE profile END profile
     FROM next_profiles WHERE uid IN (SELECT value FROM json_each(?))`,JSON.stringify(p.versions??{}),ids);
    me.profiles=Object.fromEntries(profiles.map(x=>[x.uid,{version:x.version,value:x.profile?JSON.parse(x.profile):null}]));
    me.aliases=Object.fromEntries((await store.run('SELECT room,nickname FROM next_alias WHERE uid=?',uid)).map(x=>[x.room,x.nickname]));
    const settings=await store.run('SELECT id,collapsed,definition FROM next_folders WHERE uid=? ORDER BY coalesce(json_extract(definition,\'$.rank\'),10000),id',uid);
    const palette=settings.find(x=>x.id==='@palette');
    if(palette)me.palette=JSON.parse(palette.definition);
    const folders=settings.filter(x=>x.id!=='@palette');
    me.serverOrder=JSON.parse(folders.find(x=>x.id==='@server-order')?.definition??'{}').order??[];
    me.folds=Object.fromEntries(folders.filter(x=>x.id!=='@server-order').map(x=>[x.id,!!x.collapsed]));
    me.groups=folders.filter(x=>x.definition&&x.id!=='@server-order').map(x=>({...JSON.parse(x.definition),id:x.id,collapsed:!!x.collapsed}));
    me.blocked=await store.run("SELECT h.uid,h.name FROM blocks b JOIN handles h ON b.peer=h.uid WHERE b.uid=?",uid);
    me.hiddenItems=await store.run('SELECT room,id FROM next_hidden WHERE uid=?',uid);
    me.muted=(await store.run('SELECT room FROM next_mutes WHERE uid=?',uid)).map(x=>x.room);
   }
   return {...me,child,...(s.replaced?{replaced:s.replaced}:{}),guilds,rows:child?rows.filter(r=>r.accepted):rows};
  }
  const {room}=p;
  if(p.op==='invite'){
   requireOk(/^dm\/multi\/[a-f0-9-]{36}$/.test(room)&&typeof p.name==='string');
   const peer=await one('SELECT h.uid FROM handles h JOIN users u ON h.uid=u.uid JOIN devices d ON d.id=h.device WHERE h.name=? AND u.disabled=0 AND d.revoked=0',p.name);
   if(!peer||peer.uid===uid)return {error:'unknown'};
   const pair=JSON.stringify([uid,peer.uid].sort());
   readMlsPackage(p.offer.join.keyPackage,{uid,device,packageId:p.offer.join.packageId});
   const result=await store.run(`INSERT OR IGNORE INTO friends(room,sender,recipient,pair,offer)
    SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM handles WHERE uid=? AND name=?) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid=? AND peer=?) OR (peer=? AND uid=?)) RETURNING room`,
    room,uid,peer.uid,pair,JSON.stringify(p.offer),peer.uid,p.name,uid,peer.uid,uid,peer.uid);
   if(!result.length)return {error:'exists'};
   notify(peer.uid);return {ok:true};
  }
  const row=await one(`SELECT * FROM friends f WHERE room=? AND (sender=? OR recipient=?)
   AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid=f.sender AND peer=f.recipient) OR (uid=f.recipient AND peer=f.sender))
   AND NOT EXISTS(SELECT 1 FROM handles h JOIN users u ON u.uid=h.uid JOIN devices d ON d.id=h.device WHERE h.uid IN (sender,recipient) AND (u.disabled OR d.revoked))`,room,uid,uid);
  requireOk(row);
  const peer=row.sender===uid?row.recipient:row.sender;
  if(row.welcome&&p.op==='peerTransition'){
   requireOk(await one('SELECT 1 FROM devices old JOIN handles h ON h.uid=old.uid JOIN devices d ON d.id=h.device WHERE old.uid=? AND old.pub=? AND old.revoked=1 AND d.pub=? AND d.revoked=0',peer,p.previous,p.current));
   return {ok:true};
  }
  if(row.welcome){
   const link=await one('SELECT * FROM links WHERE room=? AND uid=? AND device=?',room,uid,device);
   if(store.dmRetention&&((p.op==='pull'&&p.resume!==false)||(p.op==='restore'&&p.before==null)||p.op==='join'&&!p.prepareDevice)&&await expireDirect(store,room)){
    notify(peer,room);notify(uid,room,p.op==='pull'?p.client:undefined);
   }
   if(p.op==='archive'||p.op==='restore'){
    requireOk(child?p.op==='restore'&&s.link===device&&link?.device===device:p.op==='archive'||(s.replaced&&p.op==='restore'));
    const guard='a.room=? AND a.uid=? AND a.device=? AND a.pub=? AND a.cutoff<?';
    const args=[room,uid,device,pub,s.at];
    if(p.op==='restore'){
     const rows=await store.run(`SELECT b.seq,e.id,e.actor,CASE WHEN b.seq<? THEN b.data END data
      FROM access a CROSS JOIN dm_archive b ON b.room=a.room AND b.uid=a.uid
      CROSS JOIN events e ON e.room=b.room AND e.seq=b.seq
      WHERE ${guard} AND e.epoch>=a.since AND e.kind='post' AND e.wire<>'' AND e.grouped=0
      AND (EXISTS(SELECT 1 FROM links WHERE room=a.room AND uid=a.uid AND device=a.device) OR EXISTS(SELECT 1 FROM handles WHERE uid=a.uid AND device=a.device))
      ORDER BY b.seq DESC LIMIT 200`,Number.isSafeInteger(p.before)?p.before:Number.MAX_SAFE_INTEGER,...args);
     const page=[];let size=0;
     for(const r of rows){
      if(!r.data)continue;
      if(size+r.data.length>64000)break;
      size+=r.data.length;page.push(r);
     }
     return {page,ids:rows.map(r=>r.id)};
    }
    requireOk(Array.isArray(p.items)&&p.items.length>0&&p.items.length<=200&&p.items.every(i=>typeof i.id==='string'&&typeof i.data==='string'&&/^[A-Za-z0-9_-]{40,16500}$/.test(i.data)));
    await store.db.batch([
     sql(`INSERT OR IGNORE INTO dm_archive
      WITH tail AS MATERIALIZED (
       SELECT seq,position,total FROM dm_archive WHERE room=? AND uid=? ORDER BY seq DESC LIMIT 1
      ), incoming AS MATERIALIZED (
       SELECT DISTINCT e.seq,json_extract(j.value,'$.data') data FROM access a CROSS JOIN json_each(?) j
       CROSS JOIN events e INDEXED BY by_event ON e.room=a.room AND e.grouped=0 AND e.id=json_extract(j.value,'$.id')
       WHERE ${guard} AND e.epoch>=a.since AND e.kind='post' AND e.wire<>'' AND e.seq>coalesce((SELECT seq FROM tail),0)
      )
      SELECT ?,?,seq,coalesce((SELECT position FROM tail),0)+row_number() OVER (ORDER BY seq),
       coalesce((SELECT total FROM tail),0)+sum(length(data)) OVER (ORDER BY seq),data FROM incoming`,
       room,uid,JSON.stringify(p.items),...args,room,uid),
     // Monotonic offsets bound both budgets without rescanning the retained history.
     // A retraction leaves a gap. It cannot bring an evicted message back.
     sql(`DELETE FROM dm_archive WHERE room=? AND uid=? AND seq < (
      WITH tail AS MATERIALIZED (SELECT position,total FROM dm_archive WHERE room=? AND uid=? ORDER BY seq DESC LIMIT 1)
      SELECT seq FROM dm_archive WHERE room=? AND uid=? AND position>(SELECT position FROM tail)-200
       AND total-length(data)>=(SELECT total FROM tail)-262144 ORDER BY seq LIMIT 1)`,room,uid,room,uid,room,uid)
    ]);
    return {ok:true};
   }
   if((child||s.replaced)&&p.op==='join'){
    requireOk(child?s.link===device:!link||link.device===device);
    if(!child&&!link){
     const state=await one('SELECT payload FROM changes WHERE room=? ORDER BY epoch DESC LIMIT 1',room);
     const roster=JSON.parse(state?.payload??row.welcome).event.roster;
     const prior=roster.filter(m=>m.uid===uid);
     requireOk(!prior.some(m=>m.device===device)&&await one('SELECT 1 FROM devices WHERE uid=? AND id=? AND revoked=1',uid,s.replaced));
    }
    if(link?.device!==device){
     requireOk(s.agreement&&p.version===2);
     const join=readMlsPackage(p.join.keyPackage,{uid,device,packageId:p.join.packageId});
     const ops=[];
     if(s.previous)ops.push(sql('UPDATE devices SET revoked=1 WHERE id=? AND uid=? AND revoked=0 AND id<>?',s.previous,uid,s.parent));
     ops.push(sql('INSERT OR IGNORE INTO devices(id,uid,pub) VALUES(?,?,?)',device,uid,pub),
      sql('INSERT INTO policy SELECT 1,0 WHERE NOT EXISTS(SELECT 1 FROM devices WHERE uid=? AND id=? AND pub=? AND revoked=0)',uid,device,pub),
      sql('INSERT OR IGNORE INTO links VALUES(?,?,?,?,NULL)',room,uid,device,JSON.stringify({join,agreement:s.agreement,...(p.prepareDevice===true?{deferred:true}:{})})));
     if(p.prepareDevice!==true)ops.push(sql('UPDATE rooms SET frozen=1 WHERE id=?',room));
     await store.db.batch(ops);
    }
    if(link?.device!==device){
     if(p.prepareDevice===true)notify(uid,'device-sync/'+room,p.client);
     else{notify(uid,room,p.client);notify(peer,room)}
     return {waiting:true};
    }
    requireOk(await one('SELECT 1 FROM access WHERE room=? AND uid=? AND device=? AND pub=? AND cutoff<?',room,uid,device,pub,s.at));
    let epoch=link.joined;
    if(!epoch){
     const proposal=JSON.parse(link.pack).proposal;
     if(!proposal){
      if(p.prepareDevice===true){if(!JSON.parse(link.pack).deferred)notify(uid,'device-sync/'+room,p.client)}
      else if(JSON.parse(link.pack).deferred){notify(uid,'device-sync/'+room,p.client);notify(peer,room)}
      else{notify(uid,room,p.client);notify(peer,room)}
      return {waiting:true};
     }
     const {steps,cut,from}=proposal;

     epoch=steps.at(-1).epoch;
     const author=steps[0];
     await store.db.batch([
      sql("UPDATE rooms SET epoch=? WHERE id=? AND frozen=1 AND epoch=? AND (SELECT head FROM room_head WHERE room=?)=? AND EXISTS(SELECT 1 FROM access WHERE room=? AND uid=? AND device=?)",epoch,room,from,room,cut,room,author.author,author.authorDevice),
      sql('INSERT INTO policy SELECT 1,0 WHERE changes()<>1'),
      ...steps.map(e=>sql('INSERT INTO changes VALUES(?,?,?,?)',room,e.epoch,cut,JSON.stringify({cut,event:e}))),
      sql('UPDATE links SET joined=?,pack=NULL WHERE room=? AND uid=? AND device=? AND pack=? AND joined IS NULL',epoch,room,uid,device,link.pack),
      sql('INSERT INTO policy SELECT 1,0 WHERE changes()<>1'),
      sql("UPDATE rooms SET frozen=0 WHERE id=? AND NOT EXISTS(SELECT 1 FROM links WHERE room=? AND joined IS NULL AND coalesce(json_extract(pack,'$.deferred'),0)=0 AND EXISTS(SELECT 1 FROM devices WHERE id=links.device AND revoked=0))",room,room)
     ]);
     notify(peer,room);notify(uid,room,p.client);
    }
    const grant=JSON.parse((await one('SELECT payload FROM changes WHERE room=? AND epoch=?',room,epoch)).payload);
    const source=await one('SELECT pub FROM devices WHERE id=? AND uid=? AND revoked=0',grant.event.authorDevice,grant.event.author);
    requireOk(source);
    const history=await store.run("SELECT t.id,t.data,e.actor FROM dm_transfer t JOIN events e ON e.room=t.room AND e.id=t.id AND e.grouped=0 WHERE t.room=? AND t.device=? AND e.kind='post' AND e.wire<>'' AND e.seq<=? ORDER BY e.seq",room,device,grant.cut);
    return {...grant,source:source.pub,history};
   }
   if(child)requireOk(link?.joined&&link.device===device&&s.link===device);
   const access=await one('SELECT epoch,frozen FROM access WHERE room=? AND uid=? AND device=? AND pub=? AND cutoff<?',room,uid,device,pub,s.at);
   requireOk(access);
   if(p.op==='dmAction'){
    requireOk(!access.frozen&&access.epoch===p.epoch&&['seen','heart','file','pin'].includes(p.cmd));
    const guard="SELECT seq FROM events WHERE room=?1 AND id=?2 AND grouped=0 AND kind='post' AND wire<>'' AND EXISTS(SELECT 1 FROM access WHERE room=?1 AND uid=?3 AND device=?4 AND pub=?5 AND cutoff<?6 AND epoch=?7 AND frozen=0)";
    const args=[room,p.id,uid,device,pub,s.at,p.epoch];
    if(p.cmd==='file'){requireOk(await one(guard,...args));return {ok:true}}
    if(p.cmd==='pin'){
     requireOk(typeof p.on==='boolean');
     const query=p.on?"INSERT OR IGNORE INTO next_dm_pins SELECT ?1,?2,seq FROM ("+guard+")":
      "DELETE FROM next_dm_pins WHERE room=?1 AND post=?2 AND EXISTS("+guard+")";
     const rows=await store.run(query+' RETURNING post',...args);
     if(rows.length){
      if(!p.on&&store.dmRetention)await expireDirect(store,room);
      notify(peer,room);notify(uid,room,p.client)
     }
     else requireOk(await one(guard,...args));
     return {ok:true};
    }
    const bit=p.bit??2;
    if(p.cmd==='heart')requireOk(typeof p.on==='boolean'&&Number.isInteger(bit)&&bit>0&&bit<=8192&&!(bit&(bit-1)));
    const rows=await store.run((p.cmd==='seen'?
      "INSERT INTO dm_seen SELECT ?1,?3,seq FROM ("+guard+" AND actor<>?3) WHERE true ON CONFLICT(room,uid) DO UPDATE SET seq=excluded.seq WHERE excluded.seq>dm_seen.seq":
      p.on?"INSERT INTO dm_hearts SELECT ?1,?2,?3,?8 WHERE EXISTS("+guard+") ON CONFLICT(room,post,uid) DO UPDATE SET mask=mask|?8 WHERE (mask&?8)=0":
       "UPDATE dm_hearts SET mask=mask&~?8 WHERE (mask&?8)<>0 AND room=?1 AND post=?2 AND uid=?3 AND EXISTS("+guard+")")+(p.cmd==='seen'?" RETURNING uid,seq":" RETURNING uid"),...args,...(p.cmd==='heart'?[bit]:[]));
    if(rows.length){notify(peer,room);notify(uid,room,p.client)}
    return {ok:true,...(p.cmd==='seen'&&rows.length?{cursor:rows[0].seq}:{})};
   }
   if((child||s.replaced)&&p.op==='restored'){
    await store.run('DELETE FROM dm_transfer WHERE room=? AND device=?',room,device);
    return {ok:true};
   }
   let target=null,roster=[],removed=[];
   if(access.frozen||p.prepareDevices===true){
    target=await one(`SELECT l.* FROM links l JOIN devices d ON d.id=l.device AND d.revoked=0
     WHERE l.room=? AND l.joined IS NULL AND (?=1 OR ((l.uid=? OR ?=1) AND l.device<>? AND json_extract(l.pack,'$.deferred')=1))
     ORDER BY coalesce(json_extract(l.pack,'$.deferred'),0),l.rowid LIMIT 1`,room,access.frozen?1:0,uid,p.preparePeer===true?1:0,device);
   }
   if(access.frozen||target){
    const prev=JSON.parse(access.epoch===1?row.welcome:(await one('SELECT payload FROM changes WHERE room=? AND epoch=?',room,access.epoch)).payload);
    roster=prev.event.roster;
    const active=new Set((await store.run('SELECT d.id FROM devices d JOIN members m ON m.uid=d.uid WHERE m.room=? AND d.revoked=0',room)).map(x=>x.id));
    removed=roster.filter(m=>!active.has(m.device)).map(m=>m.uid+':'+m.device);
   }
   const pending=target&&JSON.parse(target.pack);
   if(p.op==='rotate'){
    if((!access.frozen&&!pending?.deferred)||pending?.proposal||target?.device!==p.recipient||p.from!==access.epoch)return {waiting:true};
    const steps=p.steps;
    const kept=roster.filter(m=>!removed.includes(m.uid+':'+m.device));
    requireOk(kept.some(m=>m.device===device&&m.uid===uid));
    if(target)requireOk(!roster.some(m=>m.device===target.device)&&kept.filter(m=>m.uid===target.uid).length<6);
    requireOk(Array.isArray(steps)&&steps.length>0&&steps.length===Number(!!target)+Number(removed.length>0)&&Array.isArray(p.history)&&p.history.length<=50);
    for(const [i,e] of steps.entries()){
     requireOk(e.author===uid&&e.authorDevice===device&&e.kind==='commit'&&e.epoch===p.from+i+1&&validateMlsWire(room,e.epoch-1,'commit',e.wire));
     const last=!!target&&i===steps.length-1;
     requireOk(e.roster.length===kept.length+Number(last)&&kept.every((m,n)=>JSON.stringify(m)===JSON.stringify(e.roster[n])));
     if(last){
      const added=e.roster.at(-1);
      requireOk(validateMlsWelcome(e.welcome)&&added.device===target.device&&added.uid===target.uid&&added.signatureKey===pending.join.signatureKey&&added.packageId===pending.join.packageId);
     }
    }
    // Commit once, without keeping a room frozen until the recipient comes back.
    const epoch=steps.at(-1).epoch;
    try{await store.db.batch([
     sql("UPDATE rooms SET epoch=? WHERE id=? AND frozen=? AND epoch=? AND (SELECT head FROM room_head WHERE room=?)=? AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN devices d ON d.id=json_extract(j.value,'$.device') AND d.uid=json_extract(j.value,'$.uid') WHERE d.id IS NULL OR d.revoked=1) AND EXISTS(SELECT 1 FROM access WHERE room=? AND uid=? AND device=? AND pub=? AND cutoff<?) AND (? IS NULL OR EXISTS(SELECT 1 FROM access WHERE room=? AND uid=? AND device=?))",
      epoch,room,access.frozen,p.from,room,p.cut,JSON.stringify(steps.at(-1).roster),room,uid,device,pub,s.at,target?.device??null,room,target?.uid??null,target?.device??null),
     sql('INSERT INTO policy SELECT 1,0 WHERE changes()<>1'),
     ...steps.map(e=>sql('INSERT INTO changes VALUES(?,?,?,?)',room,e.epoch,p.cut,JSON.stringify({cut:p.cut,event:e}))),
     ...(target?[
      sql('UPDATE links SET joined=?,pack=NULL WHERE room=? AND uid=? AND device=? AND pack=? AND joined IS NULL',epoch,room,target.uid,target.device,target.pack),
      sql('INSERT INTO policy SELECT 1,0 WHERE changes()<>1'),
      sql(`INSERT OR IGNORE INTO dm_transfer SELECT ?,?,e.id,j.value FROM json_each(?) j JOIN events e ON e.room=? AND e.grouped=0 AND e.id=json_extract(j.value,'$.id') WHERE e.kind='post' AND e.wire<>'' AND e.seq<=?`,room,target.device,JSON.stringify(p.history),room,p.cut)
     ]:[]),
     sql("UPDATE rooms SET frozen=0 WHERE id=? AND NOT EXISTS(SELECT 1 FROM links WHERE room=? AND joined IS NULL AND coalesce(json_extract(pack,'$.deferred'),0)=0)",room,room)
    ])}catch(error){
     // Catch up if another replica rotated or posted while the deferred join was prepared.
     const current=await one('SELECT epoch,head FROM rooms JOIN room_head ON room_head.room=rooms.id WHERE id=?',room);
     if(current&&(current.epoch>p.from||pending?.deferred&&current.head>p.cut))return {committed:true};
     throw error;
    }
    notify(uid,room);notify(peer,room);
    return {committed:true};
   }
   if(p.op==='pull'){
    requireOk(Number.isSafeInteger(p.epoch)&&p.epoch>=1&&p.epoch<=access.epoch);
    if(child)requireOk(p.epoch>=link.joined&&p.after>=(await one('SELECT cut FROM changes WHERE room=? AND epoch=?',room,link.joined)).cut);
    const events=await store.pull(s,room,p.after);
    const [updates,reactions,receipts]=await store.readBatch([
     sql('SELECT payload FROM changes WHERE room=? AND epoch>? AND epoch<=? ORDER BY epoch LIMIT 20',room,p.epoch,access.epoch),
     sql("SELECT h.post,h.uid,h.mask FROM dm_hearts h CROSS JOIN events e INDEXED BY by_event ON e.room=h.room AND e.id=h.post AND e.grouped=0 WHERE h.room=? AND e.kind='post' AND e.wire<>'' AND e.seq>=coalesce((SELECT seq FROM events WHERE room=? AND kind='post' AND wire<>'' ORDER BY seq DESC LIMIT 1 OFFSET 99),0)",room,room),
     sql("SELECT uid,seq,NULL post FROM dm_seen WHERE room=?1 UNION ALL SELECT NULL,seq,post FROM next_dm_pins WHERE room=?1 ORDER BY seq DESC",room),
    ]);
    const pins=receipts.filter(r=>r.post).map(r=>r.post),reads=receipts.filter(r=>r.uid).map(({uid,seq})=>({uid,seq}));
    // Position 0 belongs to the caller, position 1 to this room's other member.
    const readThrough=p.rc===1?[reads.find(r=>r.uid===uid)?.seq??0,reads.find(r=>r.uid===peer)?.seq??0]:undefined;
    const timed=Array.isArray(p.times)&&p.times.length>0&&p.times.length<=200&&p.times.every(id=>typeof id==='string'&&/^[0-9a-f-]{36}$/.test(id));
    const times=timed?await store.dmTimes(s,room,p.times):undefined;
    return {pins,reads:readThrough?undefined:reads,rc:readThrough?.some(Boolean)?readThrough:undefined,reactions,times,events:events.filter(e=>e.epoch<=access.epoch),epoch:access.epoch,updates:updates.map(r=>JSON.parse(r.payload)),frozen:access.frozen,
     // The two-device renderer implicitly evicts an existing sibling. Let a
     // current replica coordinate every change it cannot represent.
     add:p.version===2&&pending&&!pending.proposal&&(p.multi===true||
      (!child&&!removed.length&&roster.filter(m=>m.uid===target.uid).length===1))?pending.join:null,agreement:pending?.agreement,removed:removed.length?removed:undefined};
   }
  }
  if(p.op==='handshake')return {offer:JSON.parse(row.offer),welcome:JSON.parse(row.welcome)};
  if(p.op==='decline'){
   requireOk(!row.welcome);
   await store.run('DELETE FROM friends WHERE room=? AND welcome IS NULL',room);notify(peer);return {ok:true};
  }
  if(p.op==='accept'){
   requireOk(uid===row.recipient&&!row.welcome&&validateMlsWelcome(p.welcome.event.welcome));
   await store.db.batch([sql('INSERT INTO rooms VALUES(?,NULL,1,0)',room),
    ...[uid,peer].map(id=>sql("INSERT INTO members VALUES(?,?,'member',1)",room,id)),
    sql('UPDATE friends SET welcome=? WHERE room=? AND welcome IS NULL',JSON.stringify(p.welcome),room),
    sql('INSERT INTO policy(id,rev) SELECT 1,0 WHERE changes()<>1')]);
   notify(peer);notify(uid);return {ok:true};
  }
  requireOk(row.welcome);

  requireOk(p.op==='send'&&p.event.room===room&&['post','remove'].includes(p.event.kind));
  const seq=await store.write(s,p.event);
  if(store.dmRetention&&seq>100)await expireDirect(store,room,true);
  notify(peer,room);notify(uid,room,p.client);return {seq};
 }

export async function movePrimary(store,uid,previous,device,pub,at){
 const sql=(q,...args)=>store.db.prepare(q).bind(...args);
 try{
   await store.db.batch([
    sql('INSERT INTO policy SELECT 1,0 WHERE NOT EXISTS(SELECT 1 FROM handles h JOIN users u ON u.uid=h.uid WHERE h.uid=? AND h.device=? AND u.disabled=0 AND u.cutoff<?)',uid,previous,at),
    // Clear the pointer within this batch so channel_revoke targets only the lost device.
    sql('UPDATE handles SET device=NULL WHERE uid=? AND device=?',uid,previous),
    sql('UPDATE devices SET revoked=1 WHERE id=? AND uid=?',previous,uid),
    sql('UPDATE rooms SET frozen=1 WHERE server IS NULL AND id IN (SELECT room FROM members WHERE uid=?)',uid),
    sql('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',device,uid,pub),
    sql('UPDATE handles SET device=? WHERE uid=? AND device IS NULL',device,uid),
    // If an exchange was interrupted, put the retained membership back first.
    sql("UPDATE links SET device=json_extract(pack,'$.kept.device'),joined=json_extract(pack,'$.kept.joined'),pack=NULL WHERE uid=? AND device=? AND joined IS NULL AND json_extract(pack,'$.kept.joined')>0",uid,previous),
    sql('DELETE FROM links WHERE uid=? AND device=?',uid,previous),
    sql("DELETE FROM friends WHERE sender=? AND welcome IS NULL",uid)
   ]);

 }catch(error){
  // A concurrent first login can commit the same transition.
  const rows=await store.run('SELECT 1 FROM handles h JOIN devices d ON d.id=h.device WHERE h.uid=? AND h.device=? AND d.pub=? AND d.revoked=0',uid,device,pub);
  if(!rows.length)throw error;
 }
}
