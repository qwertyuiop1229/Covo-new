export function auditEntry(q,room,actor,action,target='',label='',minutes=null){
 return q('INSERT INTO guild_audit(room,actorId,action,targetId,label,minutes) VALUES(?,?,?,?,?,?)',room,actor,action,target,label,minutes);
}
