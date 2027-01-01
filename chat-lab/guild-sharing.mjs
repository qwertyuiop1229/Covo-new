import {auditEntry} from './guild-audit.mjs';
const denied={error:'membership'};
const active="role NOT IN ('ban','out')";
const codePattern=/^[a-zA-Z0-9_-]{4,32}$/;
export async function redeemShare({p,uid,q,one,guard,tx,run,signal,canInvite}){
 if(typeof p.code!=='string'||!codePattern.test(p.code))return denied;
 const lookup=`SELECT i.room,a.title,a.accent
  FROM guild_share_links i JOIN guild_active a ON a.room=i.room AND a.uid=i.sender AND a.role<>'reader'
  WHERE i.code=?1 AND i.expires>unixepoch() AND i.remaining>0 AND ${canInvite}
  AND NOT EXISTS(SELECT 1 FROM next_limits l WHERE l.uid=i.sender AND l.feature='invite' AND l.until>unixepoch())
  AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid=i.sender AND peer=?2) OR (uid=?2 AND peer=i.sender))
  AND NOT EXISTS(SELECT 1 FROM members WHERE room=i.room AND uid=?2 AND role='ban')`;
 const link=await one(lookup,p.code,uid);
 const preview=({room,title,accent})=>({preview:{serverId:room,serverName:title,serverAccentColor:accent}});
 if(!link){
  // The last invite use can already have been committed when the browser retries.
  const membership=await one(`SELECT a.room,a.title,a.accent FROM guild_share_links i
   JOIN guild_active a ON a.room=i.room AND a.uid=? WHERE i.code=?`,uid,p.code);
  if(!membership)return denied;
  return p.cmd==='sharePreview'?preview(membership):{room:membership.room};
 }
 const room=link.room;
 if(p.cmd==='sharePreview')return preview(link);
 const already=()=>one('SELECT 1 FROM guild_active WHERE room=? AND uid=?',room,uid);
 if(await already())return {room};
 const ok=await tx([guard(lookup,p.code,uid),
  guard("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM members WHERE room=? AND uid=? AND role<>'out') AND (SELECT count(*) FROM members WHERE room=? AND "+active+")<30",room,uid,room),
  q("DELETE FROM members WHERE room=? AND uid=? AND role='out'",room,uid),
  q("INSERT INTO members SELECT id,?,'member',epoch+1 FROM rooms WHERE id=?",uid,room),
  guard('SELECT 1 WHERE changes()=1'),
  q('UPDATE guild_share_links SET remaining=remaining-1 WHERE code=?',p.code),
  q('DELETE FROM guild_invites WHERE room=? AND recipient=?',room,uid),
  q('UPDATE rooms SET frozen=1 WHERE id=?',room),
  q('UPDATE guilds SET rev=rev+1 WHERE id=?',room)]);
 if(!ok)return (await already())?{room}:denied;
 for(const member of await run('SELECT uid FROM guild_active WHERE room=?',room))signal(member.uid);
 return {room};
}
export async function manageShare({canInvite,p,room,uid,actor,permissions,q,guard,tx,one,run}){
 const owner=actor.role==='owner';
 const mayInvite=permissions.invites&&actor.role!=='reader';
 if((p.cmd==='shareCreate'&&!mayInvite)||(p.cmd==='audit'&&!permissions.manageServer))return denied;
 const noTimeout='NOT EXISTS(SELECT 1 FROM team_timeout WHERE server=? AND uid=? AND until>unixepoch())';
 if(await one('SELECT 1 WHERE NOT '+noTimeout,room,uid))return denied;
 const access=guard('SELECT 1 FROM guild_active WHERE room=? AND uid=? AND rev=? AND '+noTimeout,room,uid,actor.rev,room,uid);
 if(p.cmd==='audit'){
  const rows=await run(`SELECT e.id,e.actorId,e.action,e.targetId,e.label,e.minutes,e.at*1000 at
   FROM guild_audit e JOIN guild_active a ON a.room=e.room AND a.uid=? AND a.rev=?
   WHERE e.room=? AND ${noTimeout} ORDER BY e.id DESC LIMIT 30`,uid,actor.rev,room,room,uid);
  return {rows};
 }
 if(p.cmd==='shareList'){
  if(!mayInvite&&!permissions.manageServer)return denied;
  const rows=await run(`SELECT i.code,i.sender,i.expires*1000 expires,i.remaining FROM guild_share_links i
   JOIN guild_active a ON a.room=i.room AND a.uid=i.sender AND a.role<>'reader'
   JOIN guild_active viewer ON viewer.room=i.room AND viewer.uid=? AND viewer.rev=?
   WHERE i.room=? AND i.expires>unixepoch() AND i.remaining>0 AND ${canInvite}
   AND NOT EXISTS(SELECT 1 FROM next_limits l WHERE l.uid=i.sender AND l.feature='invite' AND l.until>unixepoch())
   AND ${noTimeout} ORDER BY i.expires DESC,i.code`,uid,actor.rev,room,room,uid);
  return {rows};
 }
 if(p.cmd==='shareGet'){
  const saved=await one('SELECT code FROM guild_share_links WHERE room=? AND sender=? AND expires>unixepoch() AND remaining>0 ORDER BY expires DESC LIMIT 1',room,uid);
  return {code:saved?.code??null};
 }
 if(p.cmd==='shareRevoke'){
  if(typeof p.code!=='string'||!codePattern.test(p.code))return denied;
  const ok=await tx([access,q('DELETE FROM guild_share_links WHERE room=? AND code=? AND (sender=? OR ?=1)',room,p.code,uid,+owner),
   guard('SELECT 1 WHERE changes()=1'),auditEntry(q,room,uid,'inviteRevoked')]);
  return ok?{ok:true}:denied;
 }
 const code=crypto.randomUUID().replaceAll('-','');
 const ok=await tx([access,
  guard("SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM next_limits WHERE uid=? AND feature='invite' AND until>unixepoch()) AND (SELECT count(*) FROM members WHERE room=? AND "+active+")<30",uid,room),
  q('DELETE FROM guild_share_links WHERE room=? AND (sender=? OR expires<=unixepoch())',room,uid),
  q('INSERT INTO guild_share_links VALUES(?,?,?,unixepoch()+604800,29)',code,room,uid),
  auditEntry(q,room,uid,'inviteCreated')]);
 return ok?{code}:denied;
}
