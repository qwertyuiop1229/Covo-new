// Return only shared memberships. Server labels and icons are already in the caller's directory.
export async function profileDetails(store, uid, peer) {
 if(typeof peer!=='string'||!peer||peer.length>128||peer===uid)return {error:'invalid'};
 const rows=await store.run(`WITH own_friends(id,room) AS (
  SELECT recipient,room FROM friends WHERE sender=?1 AND welcome IS NOT NULL
  UNION ALL SELECT sender,room FROM friends WHERE recipient=?1 AND welcome IS NOT NULL
 ), common_servers(room) AS (
  SELECT a.room FROM guild_active a JOIN guild_active b ON a.room=b.room
  WHERE a.uid=?1 AND b.uid=?2 AND a.room LIKE 'srv/%'
 ), common_friends(id) AS (
  SELECT recipient FROM friends WHERE sender=?2 AND welcome IS NOT NULL
  UNION ALL SELECT sender FROM friends WHERE recipient=?2 AND welcome IS NOT NULL
 )
 SELECT (SELECT accepted FROM next_friend_since j JOIN own_friends f ON f.room=j.room WHERE f.id=?2) accepted,
  (SELECT json_group_array(room) FROM (SELECT room FROM common_servers ORDER BY room)) servers,
  (SELECT json_group_array(id) FROM (
   SELECT x.id FROM common_friends x JOIN own_friends o USING(id) JOIN users u ON u.uid=x.id AND u.disabled=0
   JOIN handles h ON h.uid=x.id JOIN devices d ON d.id=h.device AND d.revoked=0
   WHERE EXISTS(SELECT 1 FROM own_friends WHERE id=?2)
    AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid IN (?1,?2) AND peer=x.id) OR (uid=x.id AND peer IN (?1,?2)))
   ORDER BY x.id
  )) friends
 FROM handles h JOIN users u ON u.uid=h.uid AND u.disabled=0
 JOIN devices d ON d.id=h.device AND d.revoked=0
 WHERE h.uid=?2 AND (EXISTS(SELECT 1 FROM own_friends WHERE id=?2) OR EXISTS(SELECT 1 FROM common_servers))
  AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid=?1 AND peer=?2) OR (uid=?2 AND peer=?1))`,uid,peer);
 const row=rows[0];
 return row?{accepted:row.accepted,servers:JSON.parse(row.servers),friends:JSON.parse(row.friends)}:{error:'unavailable'};
}
