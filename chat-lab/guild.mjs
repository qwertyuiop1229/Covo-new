import {profileImage} from './profile-image.mjs';
import {guildIconTag} from './guild-icons.mjs';
import {community,scheduled,powers} from './community.mjs';
import {redeemShare,manageShare} from './guild-sharing.mjs';
import {auditEntry} from './guild-audit.mjs';
import {team} from './team.mjs';
const active="role NOT IN ('ban','out')";
// Check role and timeout again when accepting an earlier invitation.
const canInvite=`(EXISTS(SELECT 1 FROM guild_active ga WHERE ga.room=i.room AND ga.uid=i.sender AND ga.role='owner')
 OR (NOT EXISTS(SELECT 1 FROM team_timeout tt WHERE tt.server=i.room AND tt.uid=i.sender AND tt.until>unixepoch())
 AND coalesce((SELECT max(f.id IS NULL) FROM team_grants a LEFT JOIN next_invite_flags f ON f.server=a.server AND f.id=a.role WHERE a.server=i.room AND a.uid=i.sender),1)))`;
const changed={error:'membership'};
const valid=x=>typeof x==='string'&&x.length>0&&x.length<=128;
async function omitKnownIcon(row,tag){
 if(row.icon&&typeof tag==='string'&&tag.length===43&&await guildIconTag(row.icon)===tag)row.icon=null;
}
export async function guild(store,notify,s,p){
 const {uid}=s,{cmd,room,target}=p;
 const q=(sql,...args)=>store.db.prepare(sql).bind(...args);
 const guard=(sql,...args)=>q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE NOT EXISTS('+sql+')',...args);
 const run=(...a)=>store.run(...a);
 const one=async(...a)=>(await run(...a))[0];
 const signal=id=>notify(id,'guild',id===uid?p.client:undefined);
 const tx=async ops=>{
  try{await store.db.batch(ops);return true}
  catch(e){if(/UNIQUE constraint failed: (policy.id|guild_invites|servers.id|team_roles.server)|\blimit: SQLITE_CONSTRAINT/.test(e.message))return false;throw e}
 };
 if(cmd==='index'){
  const rows=await run(`SELECT room,title,role,rev,NULL ticket,NULL sender,NULL senderId,accent,(SELECT icon FROM guilds WHERE id=room) icon,(SELECT owner FROM servers WHERE id=room) ownerId,
   CASE WHEN a.role='owner' THEN 1 WHEN a.role IN ('member','mod') AND NOT EXISTS(
    SELECT 1 FROM team_timeout t WHERE t.server=a.room AND t.uid=a.uid AND t.until>unixepoch()
   ) THEN EXISTS(
    SELECT 1 FROM team_grants t JOIN guild_delegation d ON d.server=t.server AND d.id=t.role
    WHERE t.server=a.room AND t.uid=a.uid
   ) ELSE 0 END manageRoles FROM guild_active a WHERE uid=? AND room LIKE 'srv/%'
   UNION ALL SELECT room,title,NULL,NULL,ticket,name,i.sender,(SELECT accent FROM guilds WHERE id=i.room),(SELECT icon FROM guilds WHERE id=i.room),NULL ownerId,0 manageRoles FROM guild_pending i WHERE recipient=? AND ${canInvite}`,uid,uid);
  const tags=p.iconTags;
  if(tags&&typeof tags==='object'&&!Array.isArray(tags)&&Object.keys(tags).length<=64)
   await Promise.all(rows.map(row=>omitKnownIcon(row,tags[row.room])));
  for(const row of rows)if(!row.ticket)delete row.senderId;
  return {rows};
 }
 if(cmd==='create'){
  if(typeof p.title!=='string'||!p.title.trim()||p.title.length>40||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(p.title))return {error:'title'};
  if(!/^srv\/[a-f0-9-]{36}$/.test(room))return changed;
  if(p.icon!==undefined&&p.icon!==''&&!profileImage(p.icon,8192))return {error:'image'};
  const ok=await tx([
   guard("SELECT 1 WHERE (SELECT count(*) FROM servers WHERE owner=? AND id LIKE 'srv/%' AND closed IN (0,2))<3",uid),
   q('INSERT INTO servers(id,owner) VALUES(?,?)',room,uid),
   q('INSERT INTO guilds(id,title,accent,icon) VALUES(?,?,?,?)',room,p.title.trim(),typeof p.accent==='string'&&/^#[a-f0-9]{6}$/i.test(p.accent)?p.accent:'#5865f2',p.icon??''),
   q('INSERT INTO rooms(id,server,epoch,frozen) VALUES(?,?,1,1)',room,room),
   q("INSERT INTO members VALUES(?,?,'owner',1)",room,uid)
  ]);
  if(!ok)return changed;
  signal(uid);return {room};
 }
 if(cmd==='sharePreview'||cmd==='joinShared')return redeemShare({p,uid,q,one,guard,tx,run,signal,canInvite});
 if(!valid(room)||!/^srv\/[a-f0-9-]{36}$/.test(room))return changed;
 if(cmd==='join'||cmd==='decline'){
  if(!valid(p.ticket))return changed;
  const test=guard(`SELECT 1 FROM guild_pending i WHERE room=? AND recipient=? AND ticket=? AND ${canInvite}`,room,uid,p.ticket);
  const clear=q('DELETE FROM guild_invites WHERE room=? AND recipient=?',room,uid);
  if(cmd==='decline'){
   const invite=await one('SELECT sender FROM guild_invites WHERE room=? AND recipient=? AND ticket=?',room,uid,p.ticket);
   if(!invite||!await tx([test,clear]))return changed;
   signal(uid);signal(invite.sender);return {};
  }
  if(!await tx([test,
   guard("SELECT 1 WHERE (SELECT count(*) FROM members WHERE room=? AND "+active+")<30",room),
   q("DELETE FROM members WHERE room=? AND uid=? AND role='out'",room,uid),
   q("INSERT INTO members SELECT id,?,'member',epoch+1 FROM rooms WHERE id=? AND server=?",uid,room,room),
   clear,q('UPDATE rooms SET frozen=1 WHERE id=?',room),
   q('UPDATE guilds SET rev=rev+1 WHERE id=?',room)
  ]))return {error:'full'};
 }else{
  const columns=cmd==='show'?'role,rev,title,accent,description,(SELECT icon FROM guilds WHERE id=room) icon,(SELECT owner FROM servers WHERE id=room) ownerId':'role,rev';
  const actor=await one('SELECT '+columns+' FROM guild_active WHERE room=? AND uid=?',room,uid);
  if(!actor)return changed;
  const owner=actor.role==='owner',mod=actor.role==='mod';
  if(['shareCreate','shareRevoke','shareGet','shareList','audit'].includes(cmd)){
   const permissions=owner?{invites:1,manageServer:1}:await one(powers,room,uid);
   return manageShare({canInvite,p,room,uid,actor,permissions,q,guard,tx,one,run});
  }
  if(['destroy','answer','eventAdd','eventDrop'].includes(cmd))return community({room,uid,p,actor,run,q,guard,tx,signal});
  if(['timeout','channelAdd','channelEdit','channelArrange','channelDrop','roleSave','roleDrop','grant','grantBatch'].includes(cmd))
   return team({p,actor,uid,q,guard,tx,run,signal});
  if(cmd==='overview'){
   if(actor.role==='reader'||actor.rev!==p.rev)return changed;
   if(typeof p.title!=='string'||!p.title.trim()||p.title.length>40||/[\x00-\x1f\x7f]/.test(p.title)||
    typeof p.description!=='string'||p.description.length>240||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(p.description)||
    typeof p.accent!=='string'||!/^#[a-f0-9]{6}$/i.test(p.accent))return {error:'title'};
   if(p.icon!==undefined&&p.icon!==''&&!profileImage(p.icon,8192))return {error:'image'};
   const title=p.title.trim(),description=p.description.trim(),accent=p.accent;
   const ok=await tx([
    guard("SELECT 1 FROM guild_active WHERE uid=? AND room=? AND role=? AND rev=?",uid,room,actor.role,p.rev),
    ...owner?[]:[guard('SELECT 1 FROM ('+powers+') WHERE manageServer=1 AND NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())',room,uid,room,uid)],
    q("UPDATE guilds SET title=?,description=?,accent=?,icon=coalesce(?,icon),rev=rev+1 WHERE id=? AND rev=?",title,description,accent,p.icon??null,room,p.rev),
    guard('SELECT 1 WHERE changes()=1'),auditEntry(q,room,uid,'serverUpdated')]);
   if(!ok)return changed;
   for(const member of await run("SELECT uid FROM members WHERE room=? AND "+active,room))signal(member.uid);
   return {room};
  }
  if(cmd==='show'){
   const peopleQuery=q(`SELECT h.name,n.nickname,m.uid,m.role,j.joinedAt,EXISTS(SELECT 1 FROM team_grants z WHERE z.server=m.room AND z.uid=m.uid) protected,t.until*1000 timeout FROM members m JOIN handles h ON h.uid=m.uid
    LEFT JOIN next_alias n ON n.room=m.room AND n.uid=m.uid
    LEFT JOIN next_joined j ON j.uid=m.uid
    LEFT JOIN team_timeout t ON t.server=m.room AND t.uid=m.uid AND t.until>unixepoch()
    WHERE m.room=? AND m.role<>'out' AND (m.role<>'ban' OR ?=1)
    AND EXISTS(SELECT 1 FROM guild_active WHERE room=? AND uid=? AND rev=?)
    ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'mod' THEN 1 WHEN 'ban' THEN 3 ELSE 2 END,h.name`,room,+owner,room,uid,actor.rev);
   const pendingQuery=()=>q(`SELECT recipient,ticket FROM guild_pending i WHERE room=? AND sender=? AND ${canInvite}`,room,uid);
   const channelsQuery=q(`SELECT c.id,c.gate,(SELECT parent FROM next_threads WHERE id=c.id) parentId,g.title,g.description AS topic,m.role,l.category,coalesce(k.kind,l.kind) kind FROM team_channels c LEFT JOIN next_channel_layout l ON l.id=c.id LEFT JOIN guild_channel_types k ON k.id=c.id LEFT JOIN next_channel_order o ON o.id=c.id
    JOIN guilds g ON g.id=c.id JOIN members m ON m.room=c.id AND m.uid=? AND m.role NOT IN ('out','ban')
    WHERE c.server=? ORDER BY coalesce(o.position,29),c.rowid`,uid,room);
   const [people,channels,pending=[]]=await store.readBatch([
    peopleQuery,channelsQuery,...(actor.role==='reader'?[]:[pendingQuery()])
   ]);
   if(!people.length)return changed;
   const power=owner?{events:1,kick:1,manageServer:1,manageRoles:1}:actor.role==='reader'||people.some(x=>x.uid===uid&&x.timeout>Date.now())?{events:0,kick:0,invites:0,manageRoles:0}:await one(powers,room,uid);
   // Role definitions change with the guild revision. Membership, grants,
   // channel visibility, timeouts and profiles are evaluated on every request.
   const rolesUnchanged=Number.isSafeInteger(p.rolesRevision)&&p.rolesRevision===actor.rev;
   const roles=rolesUnchanged?undefined:await run('SELECT id,name,color,writable,position,hoist,moderate,createArt,manageArt,events,kick,manageServer,NOT EXISTS(SELECT 1 FROM next_invite_flags f WHERE f.server=team_roles.server AND f.id=team_roles.id) createInvites,EXISTS(SELECT 1 FROM guild_delegation d WHERE d.server=team_roles.server AND d.id=team_roles.id) manageRoles,EXISTS(SELECT 1 FROM guild_administrator x WHERE x.server=team_roles.server AND x.id=team_roles.id) administrator FROM team_roles LEFT JOIN guild_overview USING(server,id) LEFT JOIN team_detail USING(server,id) LEFT JOIN team_art USING(server,id) LEFT JOIN guild_power USING(server,id) WHERE server=? ORDER BY coalesce(position,0) DESC, name, id',room);
   const grants=(rolesUnchanged||roles.length)?await run('SELECT uid,role FROM team_grants WHERE server=?',room):[];
   const order=(rolesUnchanged||roles.length)?await run('SELECT uid,ordering FROM member_role_order WHERE server=?',room):[];
   const roleOrder=Object.fromEntries(order.map(row=>[row.uid,JSON.parse(row.ordering)]));
   const events=await scheduled(run,room,uid);

   const versions=p.profileVersions;
   const profiles=versions&&typeof versions==='object'&&!Array.isArray(versions)?await run(`SELECT n.uid,n.version,
    CASE WHEN n.version=coalesce(json_extract(?1,'$."'||n.uid||'"'),0) THEN NULL ELSE n.profile END profile
    FROM guild_active m JOIN next_profiles n USING(uid)
    WHERE m.room=?2 AND EXISTS(SELECT 1 FROM guild_active WHERE room=?2 AND uid=?3)
     AND NOT EXISTS(SELECT 1 FROM blocks WHERE uid=?3 AND peer=n.uid)
     AND NOT EXISTS(SELECT 1 FROM blocks WHERE uid=n.uid AND peer=?3)`,JSON.stringify(versions),room,uid):undefined;
   await omitKnownIcon(actor,p.iconTag);
   return {...actor,events,power,people,pending,channels,...(rolesUnchanged?{rolesUnchanged:true}:{roles}),grants,roleOrder,...(profiles?{profiles}:{})};
  }
  if(!valid(target)||actor.rev!==p.rev)return changed;
  const ops=[guard('SELECT 1 FROM guild_active WHERE room=? AND uid=? AND rev=?',room,uid,p.rev)];
  if(cmd==='invite'||cmd==='cancel'){
   if(actor.role==='reader'||target===uid)return changed;
   if(cmd==='invite')ops.push(guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())',room,uid));
   if(cmd==='cancel'){
    if(!valid(p.ticket))return changed;
    ops.push(q('DELETE FROM guild_invites WHERE room=? AND sender=? AND recipient=? AND ticket=?',room,uid,target,p.ticket));
   }
   else{
    const token=crypto.randomUUID().replaceAll('-','');
    ops.push(q('DELETE FROM guild_invites WHERE room=? AND recipient=? AND expires<=unixepoch()',room,target),
     q('INSERT INTO guild_invites VALUES(?,?,?,?,unixepoch()+604800)',room,target,uid,token),
     guard(`SELECT 1 FROM guild_pending i JOIN users u ON u.uid=i.recipient AND u.disabled=0
      WHERE i.room=? AND i.recipient=? AND i.ticket=? AND ${canInvite} AND (SELECT count(*) FROM members WHERE room=? AND ${active})<30`,room,target,token,room));
   }
   if(!await tx(ops))return {error:'invitation'};
   signal(uid);signal(target);return {};
  }
  const person=await one(`SELECT m.role,a.role effective FROM members m
   LEFT JOIN guild_active a USING(room,uid) WHERE m.room=? AND m.uid=?`,room,target);
  if(!person||person.role==='owner'||person.role==='out'||person.effective==='owner'&&!owner&&cmd!=='leave')return changed;
  const role=({leave:'out',kick:'out',ban:'ban',unban:'out',role:p.role})[cmd];
  if(cmd==='leave'){if(target!==uid)return changed}
  else if(cmd==='unban'){if(!owner||person.role!=='ban')return changed}
  else if(cmd==='role'){
   if(!owner||!['reader','member','mod'].includes(role)||person.role==='ban'||person.role===role)return changed;
  }else if(cmd==='kick'&&!owner&&!mod){
   if(uid===target||person.role!=='member'||actor.role==='reader')return changed;
   ops.push(guard('SELECT 1 FROM ('+powers+') WHERE kick=1 AND NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())',room,uid,room,uid),
    guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM team_grants WHERE server=? AND uid=?)',room,target));
  }else if(!['kick','ban'].includes(cmd)||target===uid||person.role==='ban'||(!owner&&!(mod&&['reader','member'].includes(person.role))))return changed;
  if(mod&&cmd!=='leave')ops.push(guard('SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())',room,uid));
  const revoke=['out','ban','reader'].includes(role);
  const obsolete=revoke?await run('SELECT recipient FROM guild_invites WHERE room=? AND sender=?',room,target):[];
  ops.push(q('UPDATE members SET role=? WHERE room=? AND uid=? AND role=?',role,room,target,person.role),
   guard('SELECT 1 WHERE changes()=1'),
   q('UPDATE guilds SET rev=rev+1 WHERE id=?',room));
  if(cmd!=='leave')ops.push(auditEntry(q,room,uid,({kick:'kick',ban:'serverBan',unban:'serverUnban',role:'rolesAssigned'})[cmd],target,cmd==='role'?p.role:''));
  if(role==='reader')ops.push(q('DELETE FROM team_grants WHERE server=? AND uid=? AND role IN (SELECT id FROM guild_administrator WHERE server=?)',room,target,room));
  if(revoke)ops.push(q('DELETE FROM guild_invites WHERE room=? AND (sender=? OR recipient=?)',room,target,target));
  if(!await tx(ops))return changed;
  for(const i of obsolete)signal(i.recipient);
  if(role==='out'||role==='ban')signal(target);
 }
 for(const m of await run("SELECT uid FROM members WHERE room=? AND "+active,room))signal(m.uid);
 return {room};
}
