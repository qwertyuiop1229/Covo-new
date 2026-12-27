export const presenceLease=210000;
export const presencePulse=90000;
export const presenceMaxAge=60*60000;
export const presenceSnapshotInterval=45*60000;
export const awayAfter=15*60000;
export const offlineAfter=30*60000;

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
