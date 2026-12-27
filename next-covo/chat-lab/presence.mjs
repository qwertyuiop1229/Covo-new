export const presenceLease=210000;
export const presencePulse=90000;
export const awayAfter=15*60000;
export const offlineAfter=30*60000;

export function localStatus(lastActivity,now,hidden){
 if(hidden||now-lastActivity>=offlineAfter)return 'offline';
 return now-lastActivity>=awayAfter?'idle':'online';
}

export function socketStatus(session,now){
 if(!session?.friends||session.hidden)return 'offline';
 if(!session.presenceLease)return 'online'; // Browser still on the previous release.
 if(!session.presenceUntil||session.presenceUntil<=now)return 'offline';
 return session.presenceStatus==='idle'?'idle':session.presenceStatus==='online'?'online':'offline';
}
