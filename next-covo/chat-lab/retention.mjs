// Lab only. No production endpoint. Trusted server timestamps and verified
// complete device snapshots are prerequisites. Never infer approval from age.
export const week=7*86400000;
export const setup='ALTER TABLE events ADD COLUMN posted INTEGER NOT NULL DEFAULT 0';
export function eligible(posts,now){
 const visible=posts.filter(p=>!p.pending&&!p.removed);
 const protectedIds=new Set(posts.flatMap(p=>[p.replyTo,p.pinned?p.id:null]));
 return new Set(visible.slice(0,-100).filter(p=>p.posted>0&&p.posted<=now-week&&!protectedIds.has(p.id)).map(p=>p.id));
}
export function agreed(devices,snapshots,revision,head){
 if(!devices.length||new Set(devices).size!==devices.length)throw Error('roster');
 const lists=devices.map(id=>snapshots.get(id));
 if(lists.some(s=>!s?.complete||s.revision!==revision||s.head!==head))return [];
 return [...lists[0].ids].filter(id=>lists.every(s=>s.ids.has(id)));
}
// Small PK ranges, atomically reject stale plans and keep the last 100
// actual posts even if receipts dominate the log. No payload inspection.
export const sweep=`WITH allowed(id) AS MATERIALIZED (SELECT value FROM json_each(?1)),
floor(seq) AS MATERIALIZED (
 SELECT seq FROM events WHERE room=?2 AND kind='post' AND wire<>'' ORDER BY seq DESC LIMIT 1 OFFSET 99
), victims(seq) AS MATERIALIZED (
 SELECT seq FROM events WHERE room=?2 AND seq BETWEEN ?3 AND ?4 AND seq<?5
 AND (SELECT max(seq) FROM events WHERE room=?2)=?5
 AND (SELECT rev FROM policy WHERE id=1)=?6
 AND (SELECT frozen FROM rooms WHERE id=?2)=0
 AND ((kind='post' AND seq<(SELECT seq FROM floor) AND posted>0 AND posted<=?7 AND id IN (SELECT id FROM allowed))
 OR (kind IN ('read','reaction') AND target IN (SELECT id FROM allowed)
 AND EXISTS(SELECT 1 FROM events p WHERE p.room=?2 AND p.grouped=0 AND p.id=events.target
 AND p.kind='post' AND p.seq<(SELECT seq FROM floor) AND p.posted>0 AND p.posted<=?7))))
DELETE FROM events WHERE room=?2 AND seq IN (SELECT seq FROM victims)`;
export function batch(ids,room,lo,hi,head,revision,now){
 if(!ids.length||hi-lo>=1000||hi<lo)throw Error('batch');
 const args=[JSON.stringify(ids),room,lo,hi,head,revision,now-week];
 return [sweep].map(sql=>[sql,args]);
}
