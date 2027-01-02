import {receiptCovered} from './channel-activity.mjs';
import {profileImage} from './profile-image.mjs';
import {profileNote} from './profile-note.mjs';
import {profileDetails} from './profile-details.mjs';
const invalid={error:'invalid'};
const color=s=>typeof s==='string'&&/^#[a-f0-9]{6}$/i.test(s);
function clean(input){
 const out={},limits={displayName:32,bio:256,pronouns:40,customStatus:128};
 for(const [k,v] of Object.entries(input)){
  if(k==='status')continue; // Older clients may still submit this obsolete profile field.
  if(Object.hasOwn(limits,k)){
   if(typeof v!=='string'||v.length>limits[k]||/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/.test(v))return;
   if(v.trim())out[k]=v.trim();
   continue;
  }
  if((k==='avatarUrl'||k==='bannerUrl')&&v==='')continue;
  if(!((k==='avatarColor'||k==='bannerColor'||k==='defaultBannerColor')&&color(v)
   ||k==='profileThemeColors'&&Array.isArray(v)&&v.length===2&&v.every(color)
   ||k==='avatarDecoration'&&['none','neon','sakura','aurora','gold','frost','orbit','tide','prism'].includes(v)
   ||k==='avatarUrl'&&profileImage(v,87000)||k==='bannerUrl'&&profileImage(v,32000)))return;
  out[k]=v;
 }
 return out;
}
export async function social(store,notify,s,p){
 const {uid,device,pub}=s,{client,data}=p;
 const run=(...args)=>store.run(...args);
 if(p.op==='profileNote')return profileNote(store,uid,data);
 if(p.op==='profileDetails')return profileDetails(store,uid,data?.peer);
 if(p.op==='palette'){
  if(!data)return invalid;
  if(data.page!==undefined){
   if(!Number.isInteger(data.page)||data.page<0||data.page>4147350)return invalid;
   const rows=await run(`SELECT DISTINCT json_extract(j.value,'$.id') id FROM next_folders f,json_each(f.definition,'$.items') j
    WHERE f.id='@palette' AND f.uid<>? AND json_extract(j.value,'$.share')=1
    AND json_extract(j.value,'$.id')>=? ORDER BY 1 LIMIT 13`,uid,Math.max(150,data.page));
   return {colors:rows.slice(0,12).map(x=>x.id),next:rows[12]?.id??null};
  }
  const {items,revision}=data;
  if(!Number.isSafeInteger(revision)||revision<0||!Array.isArray(items)||items.length>5||
    items.some(x=>!Number.isInteger(x?.id)||x.id<0||x.id>=4147350||typeof x.share!=='boolean')||
    new Set(items.map(x=>x.id)).size!==items.length)return invalid;
  const book={items:items.map(({id,share})=>({id,share:id>=150&&share})),revision:revision+1};
  const rows=await run(`INSERT INTO next_folders SELECT ?1,'@palette',0,?2 WHERE ?3=0 OR EXISTS(
   SELECT 1 FROM next_folders WHERE uid=?1 AND id='@palette')
   ON CONFLICT(uid,id) DO UPDATE SET definition=excluded.definition
   WHERE json_extract(next_folders.definition,'$.revision')=?3 RETURNING definition`,uid,JSON.stringify(book),revision);
  if(!rows.length)return {conflict:JSON.parse((await run("SELECT definition FROM next_folders WHERE uid=? AND id='@palette'",uid))[0]?.definition??'{"revision":0,"items":[]}')};
  notify(uid,'',client);
  return {book};
 }
 if(p.op==='serverOrder'){
  const order=data?.order;
  if(!Array.isArray(order)||order.length>256||new Set(order).size!==order.length||
     !order.every(id=>typeof id==='string'&&/^srv\/[a-f0-9-]{36}$/.test(id)))return invalid;
  const changes=await run(`INSERT INTO next_folders
   SELECT ?2,'@server-order',0,json_object('order',json_group_array(id))
   FROM (SELECT requested.value id FROM json_each(?1) requested
    JOIN guild_active g ON g.room=requested.value AND g.uid=?2 ORDER BY requested.key)
   WHERE true ON CONFLICT(uid,id) DO UPDATE SET definition=excluded.definition
   WHERE next_folders.definition<>excluded.definition RETURNING definition`,JSON.stringify(order),uid);
  if(changes.length)notify(uid,'',client);
  const saved=changes[0]??(await run("SELECT definition FROM next_folders WHERE uid=? AND id='@server-order'",uid))[0];
  return {ok:true,order:JSON.parse(saved.definition).order};
 }
 if(p.op==='moveFolder'&&Array.isArray(data.order)){
  const order=data.order;
  if(order.length<2||order.length>100||new Set(order).size!==order.length||!order.every(id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(id)))return invalid;
  const result=await run(`WITH requested AS MATERIALIZED (SELECT value id,key rank FROM json_each(?1)),
    matched AS MATERIALIZED (SELECT f.id,r.rank FROM next_folders f JOIN requested r ON f.id=r.id WHERE f.uid=?2 AND f.definition IS NOT NULL)
    UPDATE next_folders AS f SET definition=json_set(definition,'$.rank',(SELECT rank FROM matched WHERE id=f.id))
    WHERE uid=?2 AND (SELECT count(*) FROM matched)=?3 AND id IN (SELECT id FROM matched)
    AND json_extract(definition,'$.rank') IS NOT (SELECT rank FROM matched WHERE id=f.id) RETURNING id`,JSON.stringify(order),uid,order.length);
  if(result.length)notify(uid,'',client);
  return {ok:true};
 }
 if(p.op==='moveFolder'){
  const {room,id,previous,name}=data;
  if(typeof room!=='string'||!/^srv\/[a-f0-9-]{36}$/.test(room)||![id,previous].every(x=>x===null||typeof x==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(x))||id===previous)return invalid;
  const create=name!==undefined;
  if(create&&(!id||typeof name!=='string'||!name.trim()||name.length>40))return invalid;
  const q=(sql,...a)=>store.db.prepare(sql).bind(...a);
  const ops=[q(`INSERT INTO policy(id,rev) SELECT 1,0 WHERE
    NOT EXISTS(SELECT 1 FROM guild_active WHERE uid=?1 AND room=?2)
    OR (SELECT id FROM next_folders WHERE uid=?1 AND EXISTS(SELECT 1 FROM json_each(definition,'$.servers') WHERE value=?2)) IS NOT ?3`,uid,room,previous)];
  if(previous)ops.push(q(`UPDATE next_folders SET definition=json_remove(definition,'$.servers['||
    (SELECT key FROM json_each(definition,'$.servers') WHERE value=? LIMIT 1)||']') WHERE uid=? AND id=?`,room,uid,previous),
   q("DELETE FROM next_folders WHERE uid=? AND id=? AND json_array_length(definition,'$.servers')=0",uid,previous));
  if(create)ops.push(q("INSERT INTO next_folders SELECT ?,?,0,? WHERE (SELECT count(*) FROM next_folders WHERE uid=? AND id NOT IN ('@server-order','@palette'))<100",uid,id,JSON.stringify({name:name.trim(),color:'#5865f2',servers:[room]}),uid));
  else if(id)ops.push(q("UPDATE next_folders SET definition=json_insert(definition,'$.servers[#]',?) WHERE uid=? AND id=? AND json_array_length(definition,'$.servers')<100",room,uid,id));
  if(id)ops.push(q("INSERT INTO policy(id,rev) SELECT 1,0 WHERE changes()<>1"));
  try{await store.db.batch(ops)}catch(e){if(/UNIQUE constraint failed/.test(e.message))return {error:'changed'};throw e}
  notify(uid,'',client);return {ok:true};
 }
 if(p.op==='folder'){
  if(!/^[a-zA-Z0-9_-]{1,64}$/.test(data.id)||typeof data.on!=='boolean')return invalid;
  if(!data.servers){
   const rows=await run("UPDATE next_folders SET collapsed=? WHERE uid=? AND id=? AND collapsed<>? RETURNING id",+data.on,uid,data.id,+data.on);
   if(rows.length)notify(uid,'',client);
   return {ok:true};
  }
  const {name,servers}=data;
  if(servers!==undefined&&(!Array.isArray(servers)||!servers.length||servers.length>100||!servers.every(x=>typeof x==='string'&&/^srv\/[a-f0-9-]{36}$/.test(x))||typeof name!=='string'||!name.trim()||name.length>64||!color(data.color)))return invalid;
  const definition=servers?JSON.stringify({name,color:data.color,servers:[...new Set(servers)]}):null;
  await run("INSERT INTO next_folders SELECT ?1,?2,?3,?4 WHERE (SELECT count(*) FROM next_folders WHERE uid=?1 AND id<>'@server-order')<100 OR EXISTS(SELECT 1 FROM next_folders WHERE uid=?1 AND id=?2) ON CONFLICT(uid,id) DO UPDATE SET collapsed=excluded.collapsed,definition=coalesce(definition,excluded.definition) WHERE collapsed<>excluded.collapsed OR (definition IS NULL AND excluded.definition IS NOT NULL)",uid,data.id,+data.on,definition);
  notify(uid,'',client);return {ok:true};
 }
 if(p.op==='rename'){
  if(typeof data.name!=='string'||!/^[a-z0-9_]{3,24}$/.test(data.name)||/^_|_$|__/.test(data.name))return invalid;
  const result=await run("UPDATE OR IGNORE handles SET name=? WHERE uid=? AND name=? AND NOT EXISTS(SELECT 1 FROM friends WHERE recipient=? AND welcome IS NULL) RETURNING name",data.name,uid,data.previous,uid);
  if(!result.length)return {error:'changed'};
  for(const x of await run("SELECT CASE WHEN sender=?1 THEN recipient ELSE sender END peer FROM friends WHERE sender=?1 OR recipient=?1 UNION SELECT DISTINCT b.uid FROM guild_active a JOIN guild_active b ON b.room=a.room WHERE a.uid=?1",uid))notify(x.peer);
  notify(uid,'',client);return result[0];
 }
 if(p.op==='relation'){
  const {peer,action,room}=data;
  if(typeof peer!=='string'||peer===uid||!['block','unblock','remove'].includes(action))return invalid;
  const q=(sql,...args)=>store.db.prepare(sql).bind(...args);
  if(action==='unblock'){
   const changed=await run('DELETE FROM blocks WHERE uid=? AND peer=? RETURNING peer',uid,peer);
   if(changed.length)notify(peer);
  }else{
   const pair=JSON.stringify([uid,peer].sort());
   const ops=[];
   if(action==='remove')ops.push(q('DELETE FROM guild_invites WHERE (recipient=?1 AND sender=?2) OR (recipient=?2 AND sender=?1)',uid,peer));
   if(action==='block')ops.push(q("INSERT OR IGNORE INTO blocks SELECT ?,uid FROM handles WHERE uid=?",uid,peer));
   else ops.push(q("INSERT INTO policy(id,rev) SELECT 1,0 WHERE NOT EXISTS(SELECT 1 FROM friends WHERE pair=? AND room=? AND welcome IS NOT NULL)",pair,room));
   ops.push(q("UPDATE members SET role='out' WHERE room=(SELECT room FROM friends WHERE pair=?)",pair),
    q("DELETE FROM next_dm_pins WHERE room=(SELECT room FROM friends WHERE pair=?)",pair),
    q("DELETE FROM friends WHERE pair=?",pair));
   await store.db.batch(ops);
   if(action==='remove'||(await run('SELECT 1 FROM handles WHERE uid=?',peer)).length)notify(peer);
  }
  notify(uid,'',client);return {ok:true};
 }
 if(p.op==='visibility'){
  const {room,id='',on}=data;
  if(typeof room!=='string'||typeof id!=='string'||typeof on!=='boolean')return invalid;
  const access=id?
   `SELECT a.uid,a.room,t.id FROM channel_roster a JOIN channel_posts t ON a.room=t.room
    WHERE a.uid=? AND a.device=? AND a.pub=? AND a.room=? AND t.id=? AND t.body<>'' AND t.epoch>=a.since
    AND json_extract(t.boxes,'$."'||a.device||'"') IS NOT NULL`:
   "SELECT uid,room,'' FROM access WHERE uid=? AND device=? AND pub=? AND room=? AND server IS NULL AND frozen=0 AND cutoff<?";
  const sql=on?'INSERT OR IGNORE INTO next_hidden '+access:'DELETE FROM next_hidden WHERE (uid,room,id) IN ('+access+')';
  const changed=await run(sql+' RETURNING room',uid,device,pub,room,id||s.at);
  if(changed.length)notify(uid,'',client);
  return {ok:true};
 }
 if(p.op==='inbox'){
  const path='$."'+device+'"';
  const cursor=data.before;
  if(cursor&&(!data.details||typeof cursor.room!=='string'||!Number.isSafeInteger(cursor.seq)||!Number.isSafeInteger(cursor.posted)))return invalid;
  const more=!!cursor;
  const prepare=(sql,...args)=>store.db.prepare(sql).bind(...args);
  const batch=async(...queries)=>(await store.db.batch(queries)).map(result=>result.results);
  const channelsQuery=()=>prepare(`SELECT a.room,coalesce(c.server,a.room) server,g.title,
    coalesce((SELECT t.seq FROM channel_posts t JOIN channel_keys k ON k.device=t.device
     WHERE t.room=a.room AND t.seq>coalesce((SELECT max(seq) FROM channel_seen WHERE room=a.room AND uid=a.uid AND since=a.since),0)
     AND t.epoch>=a.since AND t.body<>'' AND k.uid<>a.uid AND json_extract(t.boxes,?) IS NOT NULL
     ORDER BY t.seq DESC LIMIT 1),0) unreadSeq
    FROM channel_roster a JOIN guilds g ON g.id=a.room LEFT JOIN team_channels c ON c.id=a.room
    WHERE a.uid=? AND a.device=? AND a.pub=?`,path,uid,device,pub);
  const dmsQuery=()=>prepare(`SELECT a.room,(SELECT json_array(count(*),max(e.seq)) FROM events e WHERE e.room=a.room AND e.seq>coalesce(d.seq,0)
    AND e.actor<>a.uid AND e.kind='post' AND e.grouped=0 AND e.wire<>'') summary
    FROM access a LEFT JOIN dm_seen d ON d.room=a.room AND d.uid=a.uid
    WHERE a.server IS NULL AND a.frozen=0 AND a.uid=? AND a.device=? AND a.pub=? AND a.cutoff<?`,uid,device,pub,s.at);
  const [channelRows,dmRows]=more?[[],[]]:await batch(channelsQuery(),dmsQuery());
  const channels=channelRows.map(c=>({...c,unread:Number(c.unreadSeq>0)}));
  const dms=dmRows.flatMap(({room,summary})=>{
   const [unread,unreadSeq]=JSON.parse(summary);
   return unread?[{room,unread,unreadSeq}]:[];
  });
  const visible=channels.filter(c=>c.server!==c.room||c.unread);
  if(!data.details)return {channels:visible,dms};
  const rolesQuery=()=>prepare(`SELECT g.server,r.name,g.role,
    (SELECT json_group_array(json_array(n.room,n.start,n.name)) FROM next_role_names n
     WHERE n.server=g.server AND n.uid=g.uid AND n.role=g.role AND n.room IN (SELECT value FROM json_each(?))) timeline
    FROM team_grants g JOIN team_roles r ON r.server=g.server AND r.id=g.role
    WHERE g.uid=? AND g.server IN (SELECT value FROM json_each(?))`,JSON.stringify(channels.map(x=>x.room)),uid,JSON.stringify(channels.filter(x=>x.server===x.room).map(x=>x.room)));
  // Return one recipient envelope only. Mentions are matched on the device.
  const postsSql=`SELECT a.room,t.id,t.seq,t.epoch,t.device,t.reply,t.posted,t.body,t.sig,k.pub,k.uid,json_extract(t.boxes,?) box
    FROM channel_roster a CROSS JOIN channel_posts t ON t.room=a.room JOIN channel_keys k ON k.device=t.device
    WHERE a.uid=? AND a.device=? AND a.pub=? AND t.epoch>=a.since AND t.body<>'' AND k.uid<>a.uid
    AND json_extract(t.boxes,?) IS NOT NULL AND NOT EXISTS(SELECT 1 FROM next_hidden h WHERE h.uid=a.uid AND h.room=t.room AND h.id=t.id)
    ${more?'AND (t.posted,t.room,t.seq)<(?,?,?)':''} ORDER BY t.posted DESC,t.room DESC,t.seq DESC LIMIT 81`;
  const postsArgs=[path,uid,device,pub,path];
  const [roles,rows]=more
   ?[[],await run(postsSql,...postsArgs,cursor.posted,cursor.room,cursor.seq)]
   :await batch(rolesQuery(),prepare(postsSql,...postsArgs));
  let before;
  if(rows.length>80){rows.pop();const {posted,room,seq}=rows.at(-1);before={posted,room,seq}}
  return {channels:visible,dms,roles:roles.map(({timeline,...role})=>({...role,timeline:JSON.parse(timeline)})),rows,before};
 }
 if(p.op==='profile'){
  const profile=clean(data.profile);
  if(!profile||!Number.isSafeInteger(data.version)||data.version<0)return invalid;
  const rows=await run(`INSERT INTO next_profiles SELECT ?,1,? WHERE
   (?=0 OR EXISTS(SELECT 1 FROM next_profiles WHERE uid=?)) AND EXISTS(SELECT 1 FROM users WHERE uid=? AND disabled=0)
   ON CONFLICT(uid) DO UPDATE SET profile=excluded.profile,version=version+1 WHERE version=? RETURNING version`,
   uid,JSON.stringify(profile),data.version,uid,uid,data.version);
  if(!rows.length)return {error:'changed'};
  notify(uid,'',client);
  const peers=await run(`WITH related AS (
    SELECT recipient id,1 friend FROM friends WHERE sender=?1 AND welcome IS NOT NULL
    UNION SELECT sender,1 FROM friends WHERE recipient=?1 AND welcome IS NOT NULL
    UNION SELECT b.uid,0 FROM guild_active a JOIN guild_active b ON b.room=a.room
     WHERE a.uid=?1 AND a.room LIKE 'srv/%' AND b.uid<>?1
   )
   SELECT id,max(friend) friend FROM related r
    WHERE NOT EXISTS(SELECT 1 FROM blocks WHERE uid=?1 AND peer=r.id)
      AND NOT EXISTS(SELECT 1 FROM blocks WHERE uid=r.id AND peer=?1) GROUP BY id`,uid);
  for(const peer of peers)notify(peer.id,peer.friend?'':'profile');
  return {...rows[0],profile};
 }
 const room=data.room;
 if(typeof room!=='string'||!/^(srv|chn|dm\/multi)\/[a-f0-9-]{36}$/.test(room))return invalid;
 if(p.op==='nickname'){
  if(!room.startsWith('srv/')||typeof data.nickname!=='string'||data.nickname.length>32||/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(data.nickname))return invalid;
  const value=data.nickname.trim();
  const rows=await run("INSERT INTO next_alias(room,uid,nickname) SELECT room,uid,? FROM guild_active WHERE room=? AND uid=? ON CONFLICT(room,uid) DO UPDATE SET nickname=excluded.nickname WHERE next_alias.nickname<>excluded.nickname RETURNING nickname",value,room,uid);
  if(!rows.length){
   const [same]=await run("SELECT n.nickname FROM next_alias n JOIN guild_active a USING(room,uid) WHERE n.room=? AND n.uid=? AND n.nickname=?",room,uid,value);
   return same??invalid;
  }
  for(const m of await run("SELECT uid FROM guild_active WHERE room=?",room))notify(m.uid,'guild');
  return rows[0];
 }
 if(p.op==='mute'){
  if(typeof data.on!=='boolean'||!(await run("SELECT 1 FROM guild_active WHERE uid=? AND room=?",uid,room)).length)return invalid;
  if(data.server&&!room.startsWith('srv/'))return invalid;
  await run(data.on?'INSERT OR IGNORE INTO next_mutes VALUES(?,?)':'DELETE FROM next_mutes WHERE uid=? AND room=?',uid,data.server?'server:'+room:room);
  notify(uid,'',client);return {ok:true};
 }
 if(p.op==='typing'){
  const dm=room.startsWith('dm/');
  const table=dm?'access':'channel_roster';
  const recipients=await run("SELECT DISTINCT uid FROM "+table+" WHERE room=? AND uid<>? AND EXISTS(SELECT 1 FROM "+table+" WHERE room=? AND uid=? AND device=? AND pub=? AND role<>'reader'"+(dm?' AND frozen=0':'')+")",room,uid,room,uid,device,pub);
  for(const r of recipients)notify(r.uid,{typing:room,uid});
  return {ok:true};
 }
 if(p.op!=='readServer'||room.startsWith('dm/'))return invalid;
 const rows=await run(`INSERT INTO channel_seen
 SELECT a.room,a.uid,a.device,a.since,e.seq,h.name,e.epoch FROM channel_roster a
 JOIN handles h ON h.uid=a.uid JOIN channel_posts e ON e.room=a.room AND e.seq=(
 SELECT t.seq FROM channel_posts t WHERE t.room=a.room AND t.body<>'' AND t.epoch>=a.since
 AND json_extract(t.boxes,'$."'||a.device||'"') IS NOT NULL ORDER BY t.seq DESC LIMIT 1)
 WHERE a.uid=? AND a.device=? AND a.pub=? AND (a.room=? OR (?=0 AND a.room IN (SELECT id FROM team_channels WHERE server=?)))
 AND EXISTS(SELECT 1 FROM guild_active WHERE uid=? AND room=?)
 ON CONFLICT(room,uid,device) DO UPDATE SET seq=excluded.seq,since=excluded.since,observed=excluded.observed
 WHERE excluded.seq>channel_seen.seq RETURNING room,seq,${receiptCovered} covered`,uid,device,pub,room,data.single?1:0,room,uid,room);
 const changedRooms=rows.filter(row=>!row.covered).map(row=>row.room);
 if(changedRooms.length){
  const targets=await run('SELECT room,uid FROM guild_active WHERE room IN (SELECT value FROM json_each(?))',JSON.stringify(changedRooms));
  for(const t of targets)notify(t.uid,t.room);
 }
 return {rows:rows.map(({room,seq})=>({room,seq}))};
}
