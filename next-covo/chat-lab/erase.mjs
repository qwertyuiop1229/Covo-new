// Called only after the admission session and signed body have been checked.
export async function erase(store,s,request,operator=false){
 const {uid,at}=s;
 if(operator)return {error:'deletion-operator'};
 if(request?.confirmation!=='アカウントを削除'||!Number.isSafeInteger(at)||Math.abs(Date.now()/1000-at)>=300)throw Error('recent sign-in required');
 const run=(...a)=>store.run(...a);
 const [user]=await run('SELECT disabled,cutoff FROM users WHERE uid=?',uid);
 if(!user||user.cutoff>=at)throw Error('denied');
 if(user.disabled===3)return {ok:true,peers:[]};
 if(user.disabled)throw Error('denied');
 const membership="SELECT 1 FROM members WHERE uid=? AND room LIKE 'srv/%' AND role NOT IN ('out','ban')";
 if((await run(membership,uid)).length)return {error:'deletion-server-membership'};
 const q=(sql,...a)=>store.db.prepare(sql).bind(...a);
 const rooms=" IN (SELECT room FROM next_erase_rooms WHERE uid=?)";
 const result=await store.db.batch([
  q("INSERT INTO policy(id,rev) SELECT 1,0 WHERE EXISTS("+membership+") OR NOT EXISTS(SELECT 1 FROM users WHERE uid=? AND disabled=0 AND cutoff<?)",uid,uid,at),
  q('SELECT CASE WHEN sender=?1 THEN recipient ELSE sender END peer FROM friends WHERE sender=?1 OR recipient=?1',uid),
  q("INSERT INTO next_erase_rooms SELECT uid,room FROM members WHERE uid=? AND room LIKE 'dm/multi/%'",uid),
  q("INSERT OR IGNORE INTO next_erase_files SELECT ?1,tag,expires FROM channel_parts WHERE room"+rooms,uid,uid),
  ...['channel_parts','dm_archive','dm_transfer','dm_hearts','dm_seen','next_dm_pins','changes','links','events','receipt_pages','read_waves','members'].map(t=>q('DELETE FROM '+t+' WHERE room'+rooms,uid)),
  q("DELETE FROM next_cases WHERE reporter=? OR EXISTS(SELECT 1 FROM json_each(evidence) j WHERE j.value->>'$.author'=?) OR room"+rooms,uid,uid,uid),
  q('DELETE FROM rooms WHERE id'+rooms,uid),
  q('DELETE FROM next_erase_rooms WHERE uid=?',uid),
  q('DELETE FROM guild_share_links WHERE sender=?',uid),
  q("UPDATE guild_audit SET actorId='' WHERE actorId=?",uid),
  q("UPDATE guild_audit SET targetId='' WHERE targetId=?",uid),
  q('DELETE FROM guild_invites WHERE sender=?1 OR recipient=?1',uid),
  q('DELETE FROM friends WHERE sender=?1 OR recipient=?1',uid),
  q('DELETE FROM blocks WHERE uid=?1 OR peer=?1',uid),
  ...['next_folders','next_alias','next_limits','next_reports','next_hidden','next_mutes','next_profiles','next_joined','next_account_expiry','next_role_names','next_restrictions','guild_answers','channel_seen','channel_likes','handles'].map(t=>q('DELETE FROM '+t+' WHERE uid=?',uid)),
  q('UPDATE channel_keys SET retired=1 WHERE uid=? AND retired=0',uid),
  q('UPDATE devices SET revoked=1 WHERE uid=? AND revoked=0',uid),
  q('DELETE FROM devices WHERE uid=? AND NOT EXISTS(SELECT 1 FROM links WHERE device=devices.id)',uid),
  q('DELETE FROM channel_keys WHERE uid=? AND NOT EXISTS(SELECT 1 FROM channel_posts WHERE device=channel_keys.device)',uid),
  q('UPDATE users SET disabled=3 WHERE uid=?',uid)
 ]);
 return {ok:true,peers:result[1].results.map(x=>x.peer)};
}
