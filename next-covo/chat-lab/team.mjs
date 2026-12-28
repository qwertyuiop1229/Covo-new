import {auditEntry} from './guild-audit.mjs';
const denied={error:'membership'};
const name=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n&&!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
export async function team({p,actor,uid,q,guard,tx,run,signal}){
 const {cmd,room,rev,id,title,topic='',gate=null,target}=p;
 const delegated=actor.role!=='owner';
 const forumTopic=cmd==='channelAdd'&&p.forumTopic===true;
 if(p.administrator!==undefined&&(typeof p.administrator!=='boolean'||cmd!=='roleSave'))return denied;
 const roleTask=['roleSave','roleDrop','grant','grantBatch'].includes(cmd);
 const batch=cmd==='grantBatch';
 let additions=[],removals=[];
 if(batch){
  if(!name(target,128)||!Array.isArray(p.roles)||p.roles.length>30||!p.roles.every(role=>name(role,64))||new Set(p.roles).size!==p.roles.length)return denied;
  const current=(await run('SELECT role FROM team_grants WHERE server=? AND uid=?',room,target)).map(row=>row.role);
  additions=p.roles.filter(role=>!current.includes(role));
  removals=current.filter(role=>!p.roles.includes(role));
 }
 if(forumTopic&&(typeof p.parent!=='string'||actor.role==='reader'))return denied;
 if(rev!==actor.rev||delegated&&!forumTopic&&!roleTask&&(!['channelAdd','channelEdit','channelArrange','channelDrop'].includes(cmd)||gate!==null||actor.role==='reader'))return denied;
 const ops=[guard("SELECT 1 FROM guild_active WHERE room=? AND uid=? AND rev=? AND role=?",room,uid,rev,actor.role)];
 if(delegated&&roleTask){
  if(!['member','mod'].includes(actor.role)||p.manageRoles||p.administrator)return denied;
  // The revision guard below covers role/grant changes made after these reads.
  const roles=await run(`SELECT r.id,r.writable,NOT EXISTS(SELECT 1 FROM next_invite_flags f WHERE f.server=r.server AND f.id=r.id) createInvites,coalesce(t.position,0) position,t.moderate,b.createArt,b.manageArt,
   w.kick,w.events,o.manageServer,d.id IS NOT NULL manageRoles,x.id IS NOT NULL administrator,g.uid IS NOT NULL mine
   FROM team_roles r LEFT JOIN team_detail t USING(server,id) LEFT JOIN team_art b USING(server,id)
   LEFT JOIN guild_power w USING(server,id) LEFT JOIN guild_overview o USING(server,id)
   LEFT JOIN guild_administrator x USING(server,id) LEFT JOIN guild_delegation d USING(server,id) LEFT JOIN team_grants g ON g.server=r.server AND g.role=r.id AND g.uid=?
   WHERE r.server=?`,uid,room);
  const mine=roles.filter(r=>r.mine);
  // Removing the last restrictive role restores default invitation rights too.
  if(!mine.some(m=>m.createInvites)&&(cmd!=='roleSave'||p.createInvites!==false))return denied;
  const rank=Math.max(0,...mine.filter(r=>r.manageRoles).map(r=>r.position));
  const manageable=r=>r&&r.position<rank&&!r.manageRoles&&!r.administrator&&!r.mine&&
   ['writable','moderate','createArt','manageArt','events','kick','manageServer'].every(key=>!r[key]||mine.some(m=>m[key]));
  const changedRoles=batch?[...additions,...removals]:id===undefined?[]:[id];
  if(!rank||changedRoles.some(id=>!manageable(roles.find(r=>r.id===id)))||cmd==='roleSave'&&!manageable(p))return denied;
  if(batch&&p.roles.some(id=>!roles.some(r=>r.id===id)))return denied;
  if(batch)ops.push(guard('SELECT 1 FROM guild_active WHERE room=? AND uid=? AND role=\'member\' AND NOT EXISTS(SELECT 1 FROM team_grants g JOIN team_detail t ON g.server=t.server AND g.role=t.id WHERE g.server=? AND g.uid=? AND t.position>=?)',room,target,room,target,rank));
  if(batch&&changedRoles.length)ops.push(guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM team_channels WHERE server=? AND gate IN (SELECT value FROM json_each(?)))',room,JSON.stringify(changedRoles)));
  if(id!==undefined)ops.push(guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM team_channels WHERE server=? AND gate=?)',room,id));
  ops.push(guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())',room,uid));
  if(cmd==='grant')ops.push(guard(`SELECT 1 FROM guild_active WHERE room=? AND uid=? AND role='member'
    AND NOT EXISTS(SELECT 1 FROM team_grants g JOIN team_detail t ON g.server=t.server AND g.role=t.id WHERE g.server=? AND g.uid=? AND t.position>=?)`,room,target,room,target,rank));
 }else if(delegated&&!forumTopic){
  ops.push(guard("SELECT 1 FROM team_grants g JOIN guild_power p ON p.server=g.server AND p.id=g.role WHERE g.server=? AND g.uid=? AND p.events=1 AND NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())",room,uid,room,uid));
  if(cmd!=='channelAdd')ops.push(guard('SELECT 1 FROM team_channels WHERE server=? AND id=? AND gate IS NULL',room,id));
 }
 const requireRole=id=>guard('SELECT 1 FROM team_roles WHERE server=? AND id=?',room,id);
 const requireChannel=id=>guard('SELECT 1 FROM team_channels WHERE server=? AND id=?',room,id);
 let created,invalidated=[],auditLabel=title??'';
 if(batch){
  const desired=JSON.stringify(p.roles),added=JSON.stringify(additions),removed=JSON.stringify(removals);
  ops.push(
   guard('SELECT 1 FROM guild_active WHERE room=? AND uid=?',room,target),
   guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(SELECT 1 FROM team_roles r WHERE r.server=? AND r.id=j.value))',desired,room),
   guard(`SELECT 1 FROM guild_active WHERE room=? AND uid=? AND (role<>'reader' OR NOT EXISTS(
    SELECT 1 FROM guild_administrator WHERE server=? AND id IN (SELECT value FROM json_each(?))))`,room,target,room,added),
   q('DELETE FROM team_grants WHERE server=? AND uid=? AND role IN (SELECT value FROM json_each(?))',room,target,removed),
   q('INSERT INTO team_grants SELECT ?,?,value FROM json_each(?)',room,target,added),
   q(`DELETE FROM team_timeout WHERE server=? AND uid=? AND EXISTS(
    SELECT 1 FROM guild_administrator WHERE server=? AND id IN (SELECT value FROM json_each(?)))`,room,target,room,added),
   q(`INSERT INTO member_role_order VALUES(?,?,?) ON CONFLICT(server,uid) DO UPDATE SET ordering=excluded.ordering
    WHERE member_role_order.ordering<>excluded.ordering`,room,target,desired));
 }else if(cmd==='timeout'){
  if(!name(target,128)||target===uid||![0,1,5,10,60,1440,10080].includes(p.minutes))return denied;
  if(p.minutes){
   invalidated=await run('SELECT recipient FROM guild_invites WHERE room=? AND sender=?',room,target);
   ops.push(q('DELETE FROM guild_invites WHERE room=? AND sender=?',room,target));
  }
  ops.push(guard("SELECT 1 FROM guild_active WHERE room=? AND uid=? AND role<>'owner'",room,target),
   p.minutes?q("INSERT OR REPLACE INTO team_timeout VALUES(?,?,unixepoch()+?)",room,target,p.minutes*60):
    q('DELETE FROM team_timeout WHERE server=? AND uid=?',room,target));
 }else if(cmd==='channelAdd'||cmd==='channelEdit'){
  if(!name(title,40)||typeof topic!=='string'||topic.length>200||gate!==null&&!name(gate,64))return denied;
  if(gate)ops.push(requireRole(gate));
  if(cmd==='channelAdd'){
   created='chn/'+crypto.randomUUID();
   ops.push(guard('SELECT 1 WHERE (SELECT count(*) FROM team_channels WHERE server=?)<29',room),
    q('INSERT INTO servers(id,owner) SELECT ?,owner FROM servers WHERE id=?',created,room),
    q('INSERT INTO guilds(id,title,description) VALUES(?,?,?)',created,title.trim(),topic),
    q('INSERT INTO rooms(id,server,epoch,frozen) VALUES(?,?,1,1)',created,created),
    q('INSERT INTO team_channels(id,server,gate) VALUES(?,?,?)',created,room,gate));
   if(p.parent!==undefined){
    if(!name(p.parent,64))return denied;
    if(forumTopic){
     const [parent]=await run("SELECT c.gate FROM team_channels c JOIN guild_channel_types k ON k.id=c.id AND k.kind='forum' JOIN members m ON m.room=c.id AND m.uid=? AND m.role IN ('owner','mod','member') WHERE c.server=? AND c.id=?",uid,room,p.parent);
     if(!parent)return denied;
     ops.push(guard("SELECT 1 FROM guild_channel_types k JOIN members m ON m.room=k.id AND m.uid=? AND m.role IN ('owner','mod','member') WHERE k.id=? AND k.kind='forum' AND NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch()) AND NOT EXISTS(SELECT 1 FROM next_limits WHERE uid=? AND feature='send' AND until>unixepoch())",uid,p.parent,room,uid,uid));
    }
    if(p.parent===room&&gate!==null)return denied;
    if(p.parent!==room)ops.push(guard('SELECT 1 FROM team_channels WHERE id=? AND server=? AND gate IS ? AND id NOT IN (SELECT id FROM next_threads) AND id NOT IN (SELECT id FROM guild_channel_types WHERE kind=\'voice\')',p.parent,room,gate));
    ops.push(
     q('INSERT INTO next_threads VALUES(?,?)',created,p.parent));
   }
  }else{
   if(!name(id,64))return denied;
   ops.push(requireChannel(id),q('UPDATE guilds SET title=?,description=? WHERE id=?',title.trim(),topic,id),
    guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM next_threads t LEFT JOIN team_channels c ON c.id=t.parent WHERE t.id=? AND c.gate IS NOT ?)',id,gate),
    q('UPDATE team_channels SET gate=? WHERE id=? OR id IN (SELECT id FROM next_threads WHERE parent=?)',gate,id,id));
  }
  if(p.category!==undefined||p.kind!==undefined){
   if(p.parent!==undefined||typeof p.category!=='string'||p.category!==''&&!name(p.category,32)||!['text','announcement','forum'].includes(p.kind))return denied;
   const channel=created??id;
   if(cmd==='channelEdit')ops.push(guard("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM next_threads WHERE id=?) AND coalesce((SELECT kind FROM guild_channel_types WHERE id=?),'text')=?",id,id,['voice','forum'].includes(p.kind)?p.kind:'text'));
   const kind=p.kind==='announcement'?'announcement':'text';
   if(p.kind==='forum')ops.push(q('INSERT INTO guild_channel_types VALUES(?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind',channel,p.kind));
   else if(cmd==='channelEdit')ops.push(q('DELETE FROM guild_channel_types WHERE id=?',channel));
   if(!p.category&&kind==='text'){
    if(cmd==='channelEdit')ops.push(q('DELETE FROM next_channel_layout WHERE id=?',channel));
   }else ops.push(q('INSERT INTO next_channel_layout VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET category=excluded.category,kind=excluded.kind WHERE category<>excluded.category OR kind<>excluded.kind',channel,p.category.trim(),kind));
  }
 }else if(cmd==='channelArrange'){
  if(!name(id,64)||typeof p.category!=='string'||p.category!==''&&!name(p.category,32)||
     p.before!=null&&(!name(p.before,64)||p.before===id))return denied;
  const category=p.category.trim();
  const ordered=await run(`SELECT c.id,c.gate,g.title,coalesce(l.category,'') category
   FROM team_channels c JOIN guilds g ON g.id=c.id LEFT JOIN next_channel_layout l ON l.id=c.id LEFT JOIN next_channel_order o ON o.id=c.id
   WHERE c.server=? AND NOT EXISTS(SELECT 1 FROM next_threads t WHERE t.id=c.id)
   ORDER BY coalesce(o.position,29),c.rowid`,room);
  const moving=ordered.find(c=>c.id===id);
  const before=p.before==null?undefined:ordered.find(c=>c.id===p.before);
  if(!moving||delegated&&moving.gate!==null||p.before!=null&&(!before||before.category!==category||delegated&&before.gate!==null))return denied;
  const next=ordered.filter(c=>c.id!==id);
  const last=next.findLastIndex(c=>c.category===category);
  next.splice(before?next.indexOf(before):last>=0?last+1:next.length,0,moving);
  if(moving.category===category&&next.every((c,index)=>c===ordered[index]))return {room};
  auditLabel=moving.title;
  ops.push(q(`INSERT INTO next_channel_layout VALUES(?,?,'text')
    ON CONFLICT(id) DO UPDATE SET category=excluded.category WHERE category<>excluded.category`,id,category),
   ...next.map((c,index)=>q(`INSERT INTO next_channel_order VALUES(?,?)
    ON CONFLICT(id) DO UPDATE SET position=excluded.position WHERE position<>excluded.position`,c.id,index)));
 }else if(cmd==='channelDrop'&&name(id,64)){
  const ids=[id,...(await run('SELECT t.id FROM next_threads t JOIN team_channels c ON t.id=c.id WHERE t.parent=? AND c.server=?',id,room)).map(x=>x.id)];
  // Bound statement count even when one parent owns every thread.
  const list='('+ids.map(()=>'?').join(',')+')';
  ops.push(requireChannel(id),
   q("UPDATE members SET role='out' WHERE role<>'out' AND room IN "+list,...ids),
   q('UPDATE servers SET closed=1 WHERE id IN '+list,...ids),q('DELETE FROM team_channels WHERE id IN '+list,...ids),
   q('INSERT OR IGNORE INTO team_cleanup SELECT tag,expires FROM channel_parts WHERE room IN '+list,...ids),
   ...['channel_parts','channel_seen','channel_likes','channel_relay','channel_packages','channel_leaders',
    'server_art','channel_posts','channel_versions','members'].map(table=>q('DELETE FROM '+table+' WHERE room IN '+list,...ids)),
   ...['rooms','guilds','servers'].map(table=>q('DELETE FROM '+table+' WHERE id IN '+list,...ids)));
 }else if(cmd==='roleSave'){
  if(!name(title,32)||typeof p.writable!=='boolean'||typeof p.color!=='string'||!/^#[a-f0-9]{6}$/i.test(p.color))return denied;
  if(id!==undefined){
   if(!name(id,64))return denied;
   ops.push(requireRole(id),q('UPDATE team_roles SET name=?,color=?,writable=? WHERE server=? AND id=?',title.trim(),p.color,+p.writable,room,id));
  }else{
   if(p.newId!==undefined&&!/^[a-f0-9-]{36}$/.test(p.newId))return denied;
   created=p.newId??crypto.randomUUID();
   ops.push(guard('SELECT 1 WHERE (SELECT count(*) FROM team_roles WHERE server=?)<30',room),
    q('INSERT INTO team_roles VALUES(?,?,?,?,?)',room,created,title.trim(),p.color,+p.writable));
  }
  // Like the original, this role grant is additive to default membership.
  // Only a non-default switch needs storage.
  if(p.createInvites!==undefined){
   if(typeof p.createInvites!=='boolean')return denied;
   if(!p.createInvites||id!==undefined)ops.push(q(p.createInvites?'DELETE FROM next_invite_flags WHERE server=? AND id=?':'INSERT OR IGNORE INTO next_invite_flags VALUES(?,?)',room,id??created));
  }
  if(p.administrator!==undefined&&!delegated){
   ops.push(q(p.administrator?'INSERT OR IGNORE INTO guild_administrator VALUES(?,?)':'DELETE FROM guild_administrator WHERE server=? AND id=?',room,id??created));
   if(p.administrator)ops.push(q(`DELETE FROM team_grants WHERE server=? AND role=? AND uid IN (SELECT uid FROM members WHERE room=? AND role='reader')`,room,id??created,room),q(`DELETE FROM team_timeout WHERE server=? AND uid IN
    (SELECT uid FROM team_grants WHERE server=? AND role=?)`,room,room,id??created));
  }
  if(p.manageRoles!==undefined){
   if(typeof p.manageRoles!=='boolean')return denied;
   ops.push(q(p.manageRoles?'INSERT OR IGNORE INTO guild_delegation VALUES(?,?)':'DELETE FROM guild_delegation WHERE server=? AND id=?',room,id??created));
  }
  if(p.manageServer!==undefined){
   if(typeof p.manageServer!=='boolean')return denied;
   ops.push(q('INSERT OR REPLACE INTO guild_overview VALUES(?,?,?)',room,id??created,+p.manageServer));
  }
  if(p.kick!==undefined||p.events!==undefined){
   if(typeof p.kick!=='boolean'||typeof p.events!=='boolean')return denied;
   ops.push(q('INSERT OR REPLACE INTO guild_power VALUES(?,?,?,?)',room,id??created,+p.events,+p.kick));
  }
  if(p.createArt!==undefined||p.manageArt!==undefined){
   if(typeof p.createArt!=='boolean'||typeof p.manageArt!=='boolean')return denied;
   ops.push(q('INSERT OR REPLACE INTO team_art VALUES(?,?,?,?)',room,id??created,+p.createArt,+p.manageArt));
  }
  if(p.position!==undefined){
   if(!Number.isInteger(p.position)||p.position<0||p.position>1000||typeof p.hoist!=='boolean'||typeof p.moderate!=='boolean')return denied;
   ops.push(q('INSERT OR REPLACE INTO team_detail VALUES(?,?,?,?,?)',room,id??created,p.position,+p.hoist,+p.moderate));
  }
 }else if(cmd==='roleDrop'&&name(id,64)){
  ops.push(requireRole(id),guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM team_channels WHERE server=? AND gate=?)',room,id),
   q('DELETE FROM team_roles WHERE server=? AND id=?',room,id));
 }else if(cmd==='grant'&&name(target,128)&&name(id,64)&&typeof p.on==='boolean'){
  ops.push(requireRole(id),guard('SELECT 1 FROM guild_active WHERE room=? AND uid=?',room,target),
   q(p.on?'INSERT OR IGNORE INTO team_grants VALUES(?,?,?)':'DELETE FROM team_grants WHERE server=? AND uid=? AND role=?',room,target,id));
  if(p.on&&!delegated)ops.push(guard(`SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM guild_administrator WHERE server=? AND id=?) OR EXISTS(SELECT 1 FROM guild_active WHERE room=? AND uid=? AND role<>'reader')`,room,id,room,target),q(`DELETE FROM team_timeout WHERE server=? AND uid=? AND
   EXISTS(SELECT 1 FROM guild_administrator WHERE server=? AND id=?)`,room,target,room,id));
 }else return denied;
 const action=({timeout:'timeout',channelAdd:p.parent?'threadCreated':'channelCreated',channelEdit:'channelUpdated',channelArrange:'channelArranged',channelDrop:'channelDeleted',roleSave:'roleUpdated',roleDrop:'roleDeleted',grant:'rolesAssigned',grantBatch:'rolesAssigned'})[cmd];
 if(!batch||additions.length||removals.length)ops.push(q('UPDATE guilds SET rev=rev+1 WHERE id=?',room));
 ops.push(auditEntry(q,room,uid,action,target??created??id??'',auditLabel,cmd==='timeout'?p.minutes:null));
 if(!await tx(ops))return denied;
 for(const i of invalidated)signal(i.recipient);
 for(const m of await run("SELECT uid FROM members WHERE room=? AND role NOT IN ('out','ban')",room))signal(m.uid);
 return {room,created};
}
