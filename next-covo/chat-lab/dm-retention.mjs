// No timers. Use the database clock and count live posts only, never tombstones.
// Clients replay normal removal events even when their local cursor predates a sweep.
// A live post can only be appended. A negative result stays valid until
// the sequence changes. Never cache a positive result (pins, age and replies change).
const small=new WeakMap();
export async function expireDirect(store,room,appended=false){
 if(!appended){
  let heads=small.get(store.db);
  if(!heads){heads=new Map();small.set(store.db,heads)}
  const [probe]=await store.run(`WITH h AS MATERIALIZED (SELECT max(seq) n FROM events WHERE room=?1)
  SELECT n,CASE WHEN n<=100 OR n=?2 THEN 0
  WHEN NOT EXISTS(SELECT 1 FROM events INDEXED BY dm_due WHERE room=?1 AND dm_posted>0 AND wire<>'' AND dm_posted<=unixepoch()-604800 AND seq<=n-100) THEN -1
  WHEN EXISTS(SELECT 1 FROM events WHERE room=?1 AND kind='post' AND wire<>'' ORDER BY seq DESC LIMIT 1 OFFSET 100) THEN 1
  ELSE 0 END ready FROM h`,room,heads.get(room)??-1);
  if(!probe.ready&&probe.n){
   if(heads.size>=128)heads.delete(heads.keys().next().value);
   heads.set(room,probe.n);
  }
  if(probe.ready!==1)return 0;
 }
 const rows=await store.run(`WITH
 due AS MATERIALIZED (
   SELECT seq,id FROM events INDEXED BY dm_due WHERE room=?1 AND dm_posted>0 AND wire<>''
    AND dm_posted<=unixepoch()-604800 AND seq<=(SELECT max(seq)-100 FROM events WHERE room=?1)
    AND seq<(SELECT seq FROM events WHERE room=?1 AND kind='post' AND wire<>'' ORDER BY seq DESC LIMIT 1 OFFSET 99)
 ),
 victims AS MATERIALIZED (
   SELECT d.id,d.seq FROM due d
   WHERE NOT EXISTS(SELECT 1 FROM next_dm_pins WHERE room=?1 AND post=d.id)
   AND NOT EXISTS(SELECT 1 FROM events INDEXED BY dm_children WHERE room=?1 AND kind='post' AND target<>'' AND wire<>'' AND target=d.id)
   ORDER BY d.seq LIMIT 32
 ),
 base AS MATERIALIZED (SELECT head FROM room_head WHERE room=?1)
 INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire)
 SELECT base.head+row_number() OVER (ORDER BY v.seq),?1,'expiry:'||v.seq,'',r.epoch,'remove',v.id,''
 FROM victims v CROSS JOIN base CROSS JOIN rooms r WHERE r.id=?1 AND r.server IS NULL AND r.frozen=0
 RETURNING target`,room);
 if(rows.length)store.cleanDirect?.(room,rows.map(r=>r.target));
 return rows.length;
}
