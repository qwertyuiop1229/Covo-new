export async function retireDevice(db,uid,old){
     const q=sql=>db.prepare(sql).bind(uid,old);
     await db.batch([
      q('UPDATE devices SET revoked=1 WHERE uid=? AND id=? AND revoked=0 AND NOT EXISTS(SELECT 1 FROM handles WHERE device=devices.id)'),
      q('UPDATE channel_keys SET retired=1 WHERE uid=? AND device=? AND slot>0 AND retired=0'),
      // A pending addition that never joined has no key to remove. Release its
      // pause only if the entire committed roster is still active.
      q(`UPDATE rooms SET frozen=0 WHERE frozen=1 AND server IS NULL
        AND id IN (SELECT room FROM links WHERE uid=?1 AND device=?2 AND joined IS NULL)
        AND NOT EXISTS(SELECT 1 FROM links WHERE room=rooms.id AND device<>?2 AND joined IS NULL)
        AND (SELECT count(*) FROM members m JOIN users u ON u.uid=m.uid WHERE m.room=rooms.id AND u.disabled=0 AND m.role NOT IN ('out','ban'))=2
        AND (SELECT count(DISTINCT d.uid)
             FROM json_each(CASE WHEN rooms.epoch=1 THEN (SELECT welcome FROM friends WHERE room=rooms.id)
                  ELSE (SELECT payload FROM changes WHERE room=rooms.id AND epoch=rooms.epoch) END,'$.event.roster') j
             LEFT JOIN devices d ON d.id=json_extract(j.value,'$.device') AND d.uid=json_extract(j.value,'$.uid')
             HAVING count(d.id)=count(*) AND max(d.revoked)=0)=2`),
      q('DELETE FROM links WHERE uid=? AND device=?')
     ]);
   }
