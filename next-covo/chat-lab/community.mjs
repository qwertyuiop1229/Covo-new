const denied={error:'membership'};
export const powers=`SELECT coalesce(max(f.id IS NULL),1) invites,max(d.id IS NOT NULL) manageRoles,coalesce(max(o.manageServer),0) manageServer,coalesce(max(p.events),0) events,coalesce(max(p.kick),0) kick,coalesce(max(b.createArt),0) createArt,coalesce(max(b.manageArt),0) manageArt FROM team_grants a LEFT JOIN team_art b ON b.server=a.server AND b.id=a.role LEFT JOIN next_invite_flags f ON f.server=a.server AND f.id=a.role LEFT JOIN guild_delegation d ON d.server=a.server AND d.id=a.role LEFT JOIN guild_overview o ON o.server=a.server AND o.id=a.role LEFT JOIN guild_power p ON p.server=a.server AND p.id=a.role
 WHERE a.server=? AND a.uid=?`;
export async function community({room,uid,p,actor,run,q,guard,tx,signal}){
 const {cmd,id}=p;
 const safe=(v,n)=>typeof v==='string'&&v.length<=n&&!/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/.test(v);
 const ops=[guard("SELECT 1 FROM guild_active WHERE room=? AND uid=? AND rev=?",room,uid,actor.rev)];
 if(cmd==='destroy'){
  if(actor.role!=='owner'||p.rev!==actor.rev)return denied;
  ops.push(guard("SELECT 1 FROM guild_active WHERE room=? AND uid=? AND role='owner'",room,uid));
  const ids=[room,...(await run('SELECT id FROM team_channels WHERE server=?',room)).map(x=>x.id)];
  const audience=await run("SELECT uid FROM members WHERE room=? UNION SELECT recipient FROM guild_invites WHERE room=?",room,room);
  const group=JSON.stringify(ids),inside=' IN (SELECT value FROM json_each(?))';
  ops.push(q('INSERT OR IGNORE INTO team_cleanup SELECT tag,expires FROM channel_parts WHERE room'+inside,group),
   q('DELETE FROM team_channels WHERE server=?',room),
   q('DELETE FROM team_roles WHERE server=?',room),
   q("DELETE FROM next_mutes WHERE room='server:'||? OR room"+inside,room,group),
   ...['guild_events','guild_invites','channel_parts','channel_seen','channel_likes','channel_relay','channel_packages','channel_leaders','server_art','channel_posts','channel_versions','members'].map(table=>q('DELETE FROM '+table+' WHERE room'+inside,group)),
   ...['rooms','guilds','servers'].map(table=>q('DELETE FROM '+table+' WHERE id'+inside,group)));
  if(!await tx(ops))return denied;
  for(const t of audience)signal(t.uid);
  return {removed:ids};
 }
 if(!safe(id,36)||!/^[-a-f0-9]{36}$/.test(id))return denied;
 if(cmd==='answer'){
  if(typeof p.on!=='boolean')return denied;
  ops.push(guard('SELECT 1 FROM guild_events WHERE room=? AND id=?',room,id),
   q(p.on?'INSERT OR IGNORE INTO guild_answers VALUES(?,?,?)':'DELETE FROM guild_answers WHERE room=? AND id=? AND uid=?',room,id,uid));
 }else{
  if(actor.role==='reader')return denied;
  if(actor.role!=='owner'){
   ops.push(guard("SELECT 1 FROM ("+powers+") WHERE events=1 AND NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())",room,uid,room,uid));
  }
  if(cmd==='eventAdd'){
   if(!safe(p.title,80)||!p.title.trim()||!safe(p.description,400)||!safe(p.location,80)||!safe(p.startAt,32)||!Number.isFinite(Date.parse(p.startAt)))return denied;
   ops.push(q('INSERT INTO guild_events VALUES(?,?,?,?,?,?,?)',room,id,p.title.trim(),p.description.trim(),p.location.trim()||'テキストチャンネル',new Date(p.startAt).toISOString(),uid),
    q('INSERT INTO guild_answers VALUES(?,?,?)',room,id,uid));
  }else if(cmd==='eventDrop')ops.push(q('DELETE FROM guild_events WHERE room=? AND id=?',room,id));
  else return denied;
 }
 if(!await tx(ops))return denied;
 for(const a of await run('SELECT uid FROM guild_active WHERE room=?',room))signal(a.uid);
 return {room};
}
export async function scheduled(run,room,uid){
 const rows=await run(`SELECT e.*,json_group_array(a.uid) FILTER(WHERE a.uid IS NOT NULL) attendees
 FROM guild_events e LEFT JOIN guild_answers a ON a.room=e.room AND a.id=e.id
 WHERE e.room=? AND EXISTS(SELECT 1 FROM guild_active WHERE room=? AND uid=?) GROUP BY e.id ORDER BY e.startAt`,room,room,uid);
 return rows.map(({attendees,...e})=>({...e,serverId:room,rsvpIds:JSON.parse(attendees)}));
}
