export async function profileNote(store, uid, data) {
 const {peer,body,revision}=data??{};
 if(typeof peer!=='string'||!peer||peer.length>128||peer===uid)return {error:'invalid'};
 const current=async()=>(await store.run('SELECT body,revision FROM next_profile_notes WHERE owner=? AND peer=?',uid,peer))[0]
  ??{body:'',revision:0};
 if(body===undefined)return current();
 if(typeof body!=='string'||body.length>500||body.includes('\0')||
    !Number.isSafeInteger(revision)||revision<0)return {error:'invalid'};
 const value=body.trim();
 const rows=revision===0?await store.run(`INSERT INTO next_profile_notes(owner,peer,body,revision)
  SELECT ?1,?2,?3,1 WHERE EXISTS(SELECT 1 FROM users WHERE uid=?1 AND disabled=0)
   AND EXISTS(SELECT 1 FROM users WHERE uid=?2 AND disabled=0)
   AND (EXISTS(SELECT 1 FROM friends WHERE (sender=?1 AND recipient=?2) OR (recipient=?1 AND sender=?2))
    OR EXISTS(SELECT 1 FROM guild_active a JOIN guild_active b ON b.room=a.room
      WHERE a.uid=?1 AND b.uid=?2 AND a.room LIKE 'srv/%'))
  ON CONFLICT(owner,peer) DO NOTHING RETURNING body,revision`,uid,peer,value):
  await store.run(`UPDATE next_profile_notes SET body=?3,revision=revision+1
   WHERE owner=?1 AND peer=?2 AND revision=?4 AND body<>?3
    AND EXISTS(SELECT 1 FROM users WHERE uid=?1 AND disabled=0) RETURNING body,revision`,uid,peer,value,revision);
 if(rows[0])return rows[0];
 const stored=await current();
 return stored.revision>0&&stored.body===value?stored:{error:stored.revision?'changed':'unavailable'};
}
