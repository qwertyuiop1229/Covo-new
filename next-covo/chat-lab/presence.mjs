export const presenceLease=210000;
export const presencePulse=90000;
export const presenceMaxAge=60*60000;
export const presenceSnapshotInterval=45*60000;
export const presenceDeliveryLimit=256;
export const awayAfter=15*60000;
export const offlineAfter=30*60000;

export function dmPresenceAge(now,lastActivity,sentStatus,sentAt){
 if(sentStatus==='online'&&now-sentAt>=presencePulse/2&&localStatus(lastActivity,now,false)==='online')
  return Math.max(0,Math.floor((now-lastActivity)/1000));
}

export async function presenceAudience(store,uid){
 const peers=await store.run(`WITH related AS (
   SELECT recipient uid FROM friends WHERE sender=?1 AND welcome IS NOT NULL
   UNION SELECT sender FROM friends WHERE recipient=?1 AND welcome IS NOT NULL
   UNION SELECT b.uid FROM guild_active a JOIN guild_active b ON b.room=a.room
    WHERE a.uid=?1 AND a.room LIKE 'srv/%' AND b.uid<>?1
  )
  SELECT uid FROM related r WHERE NOT EXISTS(SELECT 1 FROM blocks WHERE uid=?1 AND peer=r.uid)
   AND NOT EXISTS(SELECT 1 FROM blocks WHERE uid=r.uid AND peer=?1)`,uid);
 return peers.map(row=>row.uid);
}

export function localStatus(lastActivity,now,hidden){
 if(hidden||now-lastActivity>=offlineAfter)return 'offline';
 return now-lastActivity>=awayAfter?'idle':'online';
}

export function presenceRemaining(session,now){
 const observedAt=session?.presenceAt??(session?.presenceUntil?session.presenceUntil-presenceLease:undefined);
 return Number.isFinite(observedAt)?Math.max(0,presenceMaxAge-(now-observedAt)):0;
}

export function socketStatus(session,now){
 if(!session?.friends||session.hidden)return 'offline';
 if(!presenceRemaining(session,now))return 'offline';
 if(!session.presenceLease)return 'online'; // Older clients expire from their connection time.
 if(!session.presenceUntil||session.presenceUntil<=now)return 'offline';
 return session.presenceStatus==='idle'?'idle':session.presenceStatus==='online'?'online':'offline';
}
