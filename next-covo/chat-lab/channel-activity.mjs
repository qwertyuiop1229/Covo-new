// The cursor is per device. A newly added phone cannot mark messages it
// cannot decrypt as read. Deduplicate users only when viewing a post.
// Current-epoch posts share the same recipient roster. Keep independent
// proofs, but suppress a second delivery of the same account position.
export const receiptCovered=`channel_seen.observed=(SELECT epoch FROM rooms WHERE id=channel_seen.room)
 AND EXISTS(SELECT 1 FROM channel_seen sibling WHERE sibling.room=channel_seen.room AND sibling.uid=channel_seen.uid
 AND sibling.device<>channel_seen.device AND sibling.since=channel_seen.since
 AND sibling.observed=channel_seen.observed AND sibling.seq>=channel_seen.seq)`;
export async function activity(run,me,p){
 const {room,epoch,uid,device,since,pub}=me;
 const path='$."'+device+'"';
 const access='SELECT 1 FROM channel_roster WHERE room=? AND epoch=? AND uid=? AND device=? AND pub=?';
 const auth=[room,epoch,uid,device,pub];
 const target="SELECT seq,epoch FROM channel_posts WHERE room=? AND seq=? AND body<>'' AND epoch>=? AND json_extract(boxes,?) IS NOT NULL";
 if(p.epoch!==epoch)return {error:'changed'};
 if(Number.isSafeInteger(p.seen)&&p.seen>0){
  const ack=await run(`INSERT INTO channel_seen SELECT ?,?,?,?,seq,(SELECT name FROM handles WHERE uid=?2),epoch FROM (${target}) WHERE EXISTS(${access})
   ON CONFLICT(room,uid,device) DO UPDATE SET seq=excluded.seq,since=excluded.since,observed=excluded.observed
   WHERE excluded.seq>channel_seen.seq RETURNING seq,observed,${receiptCovered} covered`,room,uid,device,since,room,p.seen,since,path,...auth);
  if(ack.length&&!ack[0].covered){me.ack=p.seen;me.ackEpoch=ack[0].observed}
 }
 if(!['activity','like'].includes(p.cmd))return;
 if(!Number.isSafeInteger(p.seq)||p.seq<1)return {error:'changed'};
 const args=[room,p.seq,since,path,...auth];
 if(p.cmd==='like'){
  const bit=p.bit??2;
  if(!Number.isInteger(bit)||bit<1||bit>8192||(bit&(bit-1))||me.role==='reader'||typeof p.on!=='boolean')return {error:'membership'};
  if(p.on)await run(`INSERT INTO channel_likes SELECT ?,seq,?,?,? FROM (${target}) WHERE EXISTS(${access} AND role<>'reader') ON CONFLICT(room,seq,uid) DO UPDATE SET mask=mask|excluded.mask WHERE (mask&excluded.mask)=0`,room,uid,since,bit,...args);
  else await run(`UPDATE channel_likes SET mask=mask&~? WHERE (mask&?)<>0 AND room=? AND seq=? AND uid=? AND EXISTS(${target}) AND EXISTS(${access} AND role<>'reader')`,bit,bit,room,p.seq,uid,...args);
 }
 const rows=await run(`SELECT t.id,t.likes_version,h.name,h.uid,
   max(CASE WHEN k.uid<>h.uid AND s.seq>=t.seq AND json_extract(t.boxes,'$."'||s.device||'"') IS NOT NULL THEN 1 ELSE 0 END) seen,
   max(l.mask) mask,max((l.mask&2)<>0) liked
   FROM channel_posts t JOIN channel_keys k ON k.device=t.device
   JOIN members m ON m.room=t.room AND m.role NOT IN ('ban','out') AND m.since<=t.epoch
   JOIN handles h ON h.uid=m.uid JOIN users u ON u.uid=h.uid AND u.disabled=0
   LEFT JOIN channel_seen s ON s.room=t.room AND s.uid=h.uid AND s.since=m.since
   LEFT JOIN channel_likes l ON l.room=t.room AND l.seq=t.seq AND l.uid=h.uid AND l.since=m.since
   WHERE t.room=? AND t.seq=? AND t.epoch>=? AND t.body<>'' AND json_extract(t.boxes,?) IS NOT NULL
   AND EXISTS(${access}) GROUP BY h.uid`,...args);
 if(!rows.length)return {error:'changed'};
 return {account:rows.find(r=>r.uid===uid)?.name,version:rows[0].likes_version,id:rows[0].id,seen:rows.filter(r=>r.seen).map(r=>r.name),masks:rows.filter(r=>r.mask).map(r=>[r.name,r.mask]),likes:rows.filter(r=>r.liked).map(r=>r.name),mine:rows.some(r=>r.uid===uid&&r.liked)};
}
