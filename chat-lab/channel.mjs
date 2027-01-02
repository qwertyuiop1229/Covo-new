import {artwork} from './server-art.mjs';
import {relay} from './channel-relay.mjs';
import {activity} from './channel-activity.mjs';
const denied={error:'membership'};
const changed={error:'changed'};
const b64=x=>typeof x==='string'&&/^[\w-]+$/.test(x);
export async function registerChannelKey(store,s){
 const {uid,device,pub,agreement}=s;
 // Only use the slot assigned by the trusted session. Client requests cannot set it.
 const slot=device===s.parent?0:(s.approvedSlot??1);
 if(!Number.isInteger(slot)||slot<Number(device!==s.parent)||slot>5)throw Error('denied');
 if(!agreement||slot&&s.link!==device)throw Error('denied');
 const q=(sql,...args)=>store.db.prepare(sql).bind(...args);
 // Never allow a late, already retired identity to evict its replacement.
 const ops=[];
 if(slot)ops.push(q(`UPDATE channel_keys SET retired=1 WHERE uid=? AND slot=? AND retired=0 AND device<>?
  AND NOT EXISTS(SELECT 1 FROM channel_keys WHERE device=?)`,uid,slot,device,device));
 ops.push(q(`INSERT OR IGNORE INTO channel_keys(device,uid,slot,pub,agreement)
  SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM devices WHERE id=? AND (revoked<>0 OR uid<>? OR pub<>?))`,device,uid,slot,pub,agreement,device,uid,pub),
  q('INSERT INTO policy SELECT 1,0 WHERE NOT EXISTS(SELECT 1 FROM channel_keys WHERE device=? AND uid=? AND pub=? AND retired=0 AND agreement=? AND slot=?)',device,uid,pub,agreement,slot));
 await store.db.batch(ops);
}
function expiryCandidate(room){
 return "SELECT 1 FROM channel_posts INDEXED BY channel_due WHERE room="+room+" AND pinned=0 AND body<>'' AND posted<=unixepoch()-604800 AND seq<=(SELECT max(seq)-100 FROM channel_posts WHERE room="+room+")";
}
const receiptSources=`channel_seen s JOIN members m ON m.room=s.room AND m.uid=s.uid AND m.since=s.since AND m.role NOT IN ('out','ban')
   JOIN handles h ON h.uid=s.uid JOIN users u ON u.uid=s.uid AND u.disabled=0`;
function receiptVisible(epoch,devicePath){
 return `(s.observed=${epoch} OR EXISTS(SELECT 1 FROM channel_posts t WHERE t.room=s.room AND t.seq=s.seq AND t.body<>'' AND json_extract(t.boxes,${devicePath}) IS NOT NULL))`;
}
const receiptProjection=(visible,cross)=>`SELECT json_group_array(json_object('uid',s.uid,'name',h.name,'seq',s.seq,'epoch',s.observed,'visible',${visible}${cross?", 'device',s.device":''}))`;
function receiptSize(positions){
 return [positions.length,new Set(positions.map(position=>position.uid)).size];
}
function historyCursors(positions,current){
 if(!positions)return;
 const latest=new Map();
 for(const {uid,name,seq,epoch,visible,device} of positions){
  if(!visible)continue;
  const readerDevice=epoch===current?device:undefined;
  const key=uid+':'+epoch+':'+(readerDevice??'');
  if((latest.get(key)?.seq??-1)<seq)latest.set(key,{uid,name,seq,epoch,...(readerDevice?{readerDevice}:{})});
 }
 return [...latest.values()];
}
export async function channel(store,notify,s,p){
 const {room,cmd,post}=p,{uid,device,pub}=s;
 if(!/^(?:srv|chn)\/[a-f0-9-]{36}$/.test(room))return denied;
 const run=(...args)=>store.run(...args);
 const self=[room,uid,device,pub];
 const access='SELECT * FROM channel_roster WHERE room=? AND uid=? AND device=? AND pub=? AND NOT EXISTS(SELECT 1 FROM guild_channel_types WHERE id=channel_roster.room)';
 const liveHistory=cmd==='history'&&!p.before&&!p.around&&!p.floor&&!p.scan&&!p.forward&&p.cursors!=='page';
 const useReceiptVersion=liveHistory&&p.receiptVersion!==undefined;
 const resumeProbe=liveHistory&&p.emptyDelta===true&&!p.seen&&!p.overview&&
  Number.isSafeInteger(p.after)&&p.after>0&&Number.isSafeInteger(p.revision)&&
  Number.isSafeInteger(p.epoch)&&Number.isSafeInteger(p.since);
 // A single SQLite snapshot proves device access and that the history
 // cursor is current. Only then project the still-live read positions.
 // A hole in the retained versions means a rename, removal, or an older snapshot.
 // In those cases keep using the complete authorized cursor projection.
 const tryReceiptDelta=useReceiptVersion&&p.receiptDelta===true&&Number.isSafeInteger(p.receiptVersion)&&p.receiptVersion>=0;
 const useReceiptSize=useReceiptVersion&&p.receiptSize!==undefined;
 const [receiptRows,receiptReaders]=Array.isArray(p.receiptSize)&&p.receiptSize.length===2?p.receiptSize:[];
 const compareReceiptCost=tryReceiptDelta&&Number.isSafeInteger(receiptRows)&&receiptRows>=0&&receiptRows<=180&&
  Number.isSafeInteger(receiptReaders)&&receiptReaders>=0&&receiptReaders<=30&&receiptReaders<=receiptRows&&
  (receiptRows===0)===(receiptReaders===0);
 // The receipt parameters follow the four identity and four timeline parameters.
 const knownVersion='?9',devicePath='?10';
 // Use the previous authorized snapshot to price a full read. Each missed
 // version can add at most one reader to the delta. The upper bound lets
 // dense updates skip opening the journal, which itself incurs billed reads.
 // The measured costs are about five reads per full-snapshot row and seven
 // plus the average device rows per changed account in the delta.
 const receiptCost=compareReceiptCost?`AND 2+min(r.receiptVersion,16)
  +(7+?11)*(r.receiptVersion-${knownVersion}) < 5*?12+1`:'';
 const [me]=resumeProbe?await run(`WITH actor AS MATERIALIZED (${access}),
  state AS MATERIALIZED (
   SELECT actor.*,coalesce((SELECT revision FROM channel_versions WHERE room=actor.room),0) revision
   FROM actor
  ), candidate AS MATERIALIZED (
   SELECT state.*,epoch=? AND since=? AND revision=?
    AND NOT EXISTS(SELECT 1 FROM channel_posts WHERE room=state.room AND seq>?)
    AND NOT EXISTS(${expiryCandidate('state.room')}) AS caughtUp
   FROM state
  ), receiptState AS MATERIALIZED (
   SELECT candidate.*,${useReceiptVersion?`CASE WHEN caughtUp THEN
    coalesce((SELECT version FROM channel_receipt_version WHERE room=candidate.room),0) END`:'NULL'} receiptVersion
   FROM candidate
  )${tryReceiptDelta?`, changedReceipts AS MATERIALIZED (
   SELECT json_extract(entry.value,'$[1]') uid
   FROM receiptState r CROSS JOIN json_each(
    CASE WHEN r.caughtUp AND r.receiptVersion-${knownVersion} BETWEEN 1 AND 16 THEN
     (SELECT recent FROM channel_receipt_version WHERE room=r.room)
    END
   ) entry
   WHERE json_extract(entry.value,'$[0]') BETWEEN ${knownVersion}+1 AND r.receiptVersion
    AND json_extract(entry.value,'$[2]')=r.epoch
  ), receiptResult AS MATERIALIZED (
   SELECT r.*,CASE WHEN r.caughtUp AND r.receiptVersion-${knownVersion} BETWEEN 1 AND 16 ${receiptCost}
    THEN r.receiptVersion-${knownVersion}=(SELECT count(*) FROM changedReceipts) ELSE 0 END receiptDelta
   FROM receiptState r
  )`:''}
  SELECT r.*,CASE WHEN caughtUp AND (receiptVersion IS NULL OR receiptVersion IS NOT ${knownVersion}) THEN
   ${tryReceiptDelta?`CASE WHEN r.receiptDelta THEN (
    ${receiptProjection('1',p.cross===true)}
    FROM (SELECT DISTINCT uid FROM changedReceipts) changes
    CROSS JOIN ${receiptSources}
    WHERE s.room=r.room AND s.uid=changes.uid AND s.observed=r.epoch AND s.observed>=r.since
   ) ELSE`:''} (
    ${receiptProjection(receiptVisible('r.epoch',devicePath),p.cross===true)}
    FROM ${receiptSources} WHERE s.room=r.room AND s.observed>=r.since
   ) ${tryReceiptDelta?'END':''}
  END AS positions,
  CASE WHEN caughtUp THEN (SELECT rights FROM art_rights WHERE uid=r.uid AND room=coalesce((SELECT server FROM team_channels WHERE id=r.room),r.room)) END AS rights
  FROM ${tryReceiptDelta?'receiptResult':'receiptState'} r`,
  ...self,p.epoch,p.since,p.revision,p.after,Number.isSafeInteger(p.receiptVersion)?p.receiptVersion:null,'$."'+device+'"',
  ...(compareReceiptCost?[Math.ceil(receiptRows/Math.max(1,receiptReaders)),receiptRows]:[])):await run(access,...self);
 if(!me)return denied;
 const {epoch,since,role}=me;
 if(me.caughtUp){
  const positions=me.positions===null?undefined:JSON.parse(me.positions);
  return {scanKeys:undefined,contextEnd:undefined,rights:me.rights??0,guildRevision:undefined,
   ...(useReceiptVersion?{receiptVersion:me.receiptVersion}:{}),...(me.receiptDelta?{receiptDelta:true}:{}),
   ...(useReceiptSize&&positions&&!me.receiptDelta?{receiptSize:receiptSize(positions)}:{}),
   cursors:historyCursors(positions,p.cross===true?epoch:undefined),epoch,since,role,remaining:me.remaining,revision:me.revision,
   reset:false,roster:undefined,poolJoin:undefined,page:[],first:undefined,last:undefined,more:false};
 }
 if(cmd==='art')return artwork(run,p,me);
 if(cmd==='keys'){
  if(p.epoch!==epoch)return changed;
  const {kind,item}=p;
  const pool=kind==='pool'?item:p.pool;
  if(kind==='pool'||pool!==undefined){
   if(!['pool','join'].includes(kind)||!Array.isArray(pool)||pool.length>2)return denied;
   for(const x of pool)await relay(store,s,room,epoch,'reserve',x);
   if(kind==='pool')return {ok:true};
  }
  if(typeof kind!=='string'||kind==='reserve')return denied;
  const signal=async prefix=>{
   for(const x of await run("SELECT uid FROM members WHERE room=? AND role NOT IN ('out','ban')",room))
    notify(x.uid,prefix+room);
  };
  const recover=async()=>{
   // When nobody has started, the guarded update cannot succeed. Check the
   // deadline first and keep the atomic authorization and timeout checks in relay.
   const deadline=()=>run(`SELECT 121+max(started,coalesce((SELECT max(created) FROM channel_relay WHERE room=?1 AND epoch=?2),0))-unixepoch() delay FROM channel_leaders WHERE room=?1 AND epoch=?2 AND device<>?`,room,epoch,device);
   const [due]=await deadline();
   if(!due||due.delay>1)return {value:null,delay:(due?.delay??0)*1000};
   const value=await relay(store,s,room,epoch,'recover');
   if(value){await signal('edit/');return {value}}
   const [latest]=await deadline();
   return {value,delay:(latest?.delay??0)*1000};
  };
  if(kind==='recover')return recover();
  const value=await relay(store,s,room,epoch,kind,item,()=>signal('starting/'));
  if(kind==='join'&&value.length){
   const steps=Object.fromEntries((await run(`SELECT kind,payload,device FROM channel_relay WHERE room=? AND epoch=? AND EXISTS(${access} AND epoch=?)`,room,epoch,...self,epoch)).map(x=>[x.kind,{...JSON.parse(x.payload),device:x.device}]));
   return {value,steps,...(pool?{poolAccepted:true}:{})};
  }
  // With no join packets the client keeps its existing package stock and
  // would check recovery next. Use the same conditional update in this reply.
  if(kind==='join'&&p.recoverPending===true&&role!=='reader')return {value,recovery:await recover(),...(pool?{poolAccepted:true}:{})};
  if(item&&value?.length&&Number(kind)+1===(await run('SELECT count(*) n FROM channel_roster WHERE room=? AND epoch=?',room,epoch))[0].n)await signal('keys/');
  return {value,...(pool?{poolAccepted:true}:{})};
 }
 const version=async()=> (await run('SELECT revision FROM channel_versions WHERE room=?',room))[0]?.revision??0;
 // A history request can commit a pending read just like a standalone
 // acknowledgement. Publish its change even when the page is empty.
 const historyAck=cmd==='history'&&Number.isSafeInteger(p.seen)&&p.seen>0;
 if(historyAck||['seen','activity','like'].includes(cmd)){
  if(cmd==='seen'&&(!Number.isSafeInteger(p.seen)||p.seen<1))return denied;
  const r=(await activity(run,me,p))??{ok:true};
  if(!r.error&&(cmd==='like'||me.ack)){
   const seq=cmd==='like'?p.seq:me.ack;
   const [target]=await run("SELECT t.id,t.boxes,h.name,coalesce((SELECT revision FROM channel_versions WHERE room=t.room),0) revision FROM channel_posts t JOIN handles h ON h.uid=? WHERE t.room=? AND t.seq=? AND t.body<>'' AND EXISTS("+access+" AND epoch=?)",uid,room,seq,...self,epoch);
   if(target){
    const change={seq,id:target.id,actorUid:uid,actor:target.name,seen:me.ack,readerDevice:me.ack?device:undefined,epoch:me.ackEpoch,...(cmd==='like'?{masks:r.masks,likes:r.likes,version:r.version}:{})};
    notify(null,room,undefined,{room,change,row:{epoch},boxes:Object.fromEntries(Object.keys(JSON.parse(target.boxes)).map(d=>[d,true])),revision:target.revision});
   }
  }
  if(!historyAck)return r;
 }
 if(p.seen&&cmd==='publish')await activity(run,me,p);
 const wipe="reply='',body='',boxes='{}',sig='',pinned=0,posted=0";
 const sweepCandidate=expiryCandidate('?1');
 const sweep=async()=>!(await run(sweepCandidate+' LIMIT 1',room)).length?[]:run(`UPDATE channel_posts INDEXED BY channel_due SET ${wipe}
  WHERE room=?1 AND pinned=0 AND body<>'' AND posted<=unixepoch()-604800
  AND seq<(SELECT seq FROM channel_posts WHERE room=?1 AND body<>'' ORDER BY seq DESC LIMIT 1 OFFSET 99)
  AND NOT EXISTS(SELECT 1 FROM channel_posts c INDEXED BY channel_children WHERE c.room=?1 AND c.reply<>'' AND c.body<>'' AND c.reply=channel_posts.id)
  RETURNING id`,room).then(rows=>{if(rows.length)store.pruneMedia?.(room,rows.map(item=>item.id));return rows});
 const announce=async()=>{
  const peers=await run("SELECT uid FROM members WHERE room=? AND role NOT IN ('out','ban')",room);
  for(const x of peers)notify(x.uid,'edit/'+room,x.uid===uid?p.client:undefined);
 };
 const edit=cmd==='pin'||cmd==='remove';
 if(edit){
  if(!/^[a-f0-9-]{36}$/.test(p.id)||!Number.isSafeInteger(p.revision)||p.epoch!==epoch)return changed;
  if(cmd==='pin'&&typeof p.on!=='boolean')return denied;
  if((await sweep()).length)await announce();
  const result=await run(`UPDATE channel_posts SET ${cmd==='pin'?'pinned='+(p.on?1:0):wipe}
   WHERE room=? AND id=? AND body<>'' AND epoch>=? AND json_extract(boxes,?) IS NOT NULL
   AND coalesce((SELECT revision FROM channel_versions WHERE room=channel_posts.room),0)=?
   AND EXISTS(${access} AND epoch=? AND (role IN ('owner','mod') ${cmd==='remove'?"OR (role='member' AND channel_posts.device IN (SELECT device FROM channel_keys WHERE uid=?))":''}))
   RETURNING seq`,room,p.id,since,'$."'+device+'"',p.revision,...self,epoch,...(cmd==='remove'?[uid]:[]));
  if(!result.length)return changed;
  await sweep();await announce();
 }
 let roster;
 if(cmd==='publish'||epoch!==p.epoch){
  roster=await run(`SELECT ${cmd==='publish'&&epoch===p.epoch?'m.uid,k.device':'m.uid,k.device,k.pub,k.agreement,m.since'} FROM rooms r
   CROSS JOIN members m ON m.room=r.id
   CROSS JOIN users u ON u.uid=m.uid AND u.disabled=0
   CROSS JOIN channel_keys k INDEXED BY channel_slot ON k.uid=m.uid AND k.retired=0
   WHERE r.id=? AND r.epoch=? AND m.role NOT IN ('out','ban') ${cmd==='publish'&&epoch===p.epoch?'':'ORDER BY k.device'}`,room,epoch);
  if(!roster.some(x=>x.device===device))return changed;
 }
 if(cmd==='publish'){
  if(role==='reader')return denied;
  if(!post||post.epoch!==epoch)return changed;
  if(post.uid!==uid||post.device!==device||!/^[-a-f0-9]{36}$/.test(post.id)||!b64(post.sig)||post.sig.length!==86||
    !b64(post.body)||post.body.length<39||post.body.length>8050||!post.boxes||Object.keys(post.boxes).length!==roster.length||
    !roster.every(x=>b64(post.boxes[x.device])&&post.boxes[x.device].length===151))return denied;
  const reply=post.reply??'';
  if(typeof reply!=='string'||reply&&!/^[a-f0-9-]{36}$/.test(reply))return denied;
  const result=await run(`INSERT OR IGNORE INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted,reply)
    SELECT room,1+coalesce((SELECT max(seq) FROM channel_posts WHERE room=?),0),?,epoch,device,?,?,?,unixepoch(),?
    FROM (${access}) WHERE epoch=? AND role<>'reader'
    AND (?='' OR EXISTS(SELECT 1 FROM channel_posts t WHERE t.room=? AND t.id=? AND t.body<>'' AND t.epoch>=? AND json_extract(t.boxes,?) IS NOT NULL)) RETURNING seq,coalesce((SELECT revision FROM channel_versions WHERE room=?),0) AS rev`,
    room,post.id,post.body,JSON.stringify(post.boxes),post.sig,reply,...self,epoch,reply,room,reply,since,'$."'+device+'"',room);
  if(!result.length){
   const [same]=await run('SELECT seq FROM channel_posts WHERE room=? AND id=? AND device=? AND sig=? AND epoch=? AND EXISTS('+access+' AND epoch=?)',room,post.id,device,post.sig,epoch,...self,epoch);
   if(!same)return changed;
  }else{
    const [{name}]=await run('SELECT name FROM handles WHERE uid=?',uid);
    const row={posted:Math.floor(Date.now()/1000),seen:me.ack,seenEpoch:me.ackEpoch,seq:result[0].seq,id:post.id,reply,epoch,uid,device,pub,name,body:post.body,sig:post.sig,pinned:0};
    let packet={room,row,boxes:post.boxes,revision:result[0].rev};
    for(const id of new Set(roster.map(x=>x.uid))){notify(id,room,id===uid?p.client:undefined,packet);packet=undefined}
   }
 }else if(cmd!=='history'&&cmd!=='pins'&&!edit)return denied;
 // A read-only history load can get the expiry check and revision
 // together. If expiry work is due, re-read after any pruning commits.
 let revision;
 if(cmd==='history'){
  const [snapshot]=await run('SELECT EXISTS('+sweepCandidate+') due,coalesce((SELECT revision FROM channel_versions WHERE room=?1),0) revision',room);
  if(snapshot.due){if((await sweep()).length)await announce()}
  else revision=snapshot.revision;
 }else if(!edit&&(await sweep()).length)await announce();
 revision??=await version();
 const reset=p.revision!==undefined&&(revision!==p.revision||p.epoch!==epoch);
 const after=cmd!=='pins'&&!reset&&p.since===since&&Number.isSafeInteger(p.after)&&p.after>0?p.after:0;
 const before=!reset&&!after&&p.since===since&&Number.isSafeInteger(p.before)&&p.before>0?p.before:0;
 // Seek through the unique (room,id) index. Keep the access check in the
 // history statement and return no context for an invisible target.
 const seek=cmd==='history'&&before&&typeof p.around==='string'&&p.around.length<=64;
 const floor=cmd==='history'&&before&&!seek&&Number.isSafeInteger(p.floor)&&p.floor>0?p.floor:0;
 const ascending=!!after||!!floor&&p.forward===true;
 const limit=after||cmd==='history'&&before&&!seek&&p.scan===true?80:30;
 const bound=seek?"min(?,(SELECT seq+16 FROM channel_posts WHERE room=? AND id=? AND body<>'' AND epoch>=? AND json_extract(boxes,?1) IS NOT NULL))":"?";
 const historySql=`SELECT (SELECT json_group_array(json_array(lh.name,l.mask)) FROM channel_likes l JOIN handles lh ON lh.uid=l.uid WHERE l.room=t.room AND l.seq=t.seq) likes,t.posted,t.likes_version,t.seq,t.reply,t.pinned,t.id,t.device,t.body,t.epoch,t.sig,k.pub,k.uid,h.name,json_extract(t.boxes,?) box${cmd==='pins'?'':",CASE WHEN k.uid=? THEN t.boxes END receiptBoxes"}
  FROM channel_posts t JOIN channel_keys k ON k.device=t.device JOIN handles h ON h.uid=k.uid
  WHERE t.room=? ${cmd==='pins'?"AND t.pinned=1":''} AND json_extract(t.boxes,?1) IS NOT NULL AND t.body<>'' AND t.epoch>=? AND t.seq${after?'>':'<'}${bound}${floor?' AND t.seq>=?':''} AND EXISTS(${access} AND epoch=? AND since=?)
  ORDER BY t.seq ${ascending?'ASC':'DESC'} LIMIT ${limit+1}`;
 const historyArgs=['$."'+device+'"',...(cmd==='pins'?[]:[uid]),room,since,after||before||Number.MAX_SAFE_INTEGER,...(seek?[room,p.around,since]:floor?[floor]:[]),...self,epoch,since];
 // An older page needs per-post reader evidence, but already-open clients
 // do not need the room-wide cursor snapshot again. A reset ignores the
 // older boundary and returns a full snapshot for the new timeline.
 const pageOnly=cmd==='history'&&!!before&&p.cursors==='page';
 const cursorVisibility=pageOnly?'':', '+receiptVisible('?','?')+' visible';
 const cursorSql=`SELECT s.uid,h.name,s.seq,s.observed epoch,s.device,s.since${cursorVisibility}
   FROM ${receiptSources}
   WHERE s.room=? AND s.observed>=? AND EXISTS(${access} AND epoch=?)`;
 const cursorArgs=[...(pageOnly?[]:[epoch,'$."'+device+'"']),room,since,...self,epoch];
 let rows,positions,rights,guildRevision,receiptVersion;
 // Mutations that replace a window must include the same reader proof as
 // opening it. An edit advances channel_versions and clears client cursors.
 if(cmd==='history'||edit||cmd==='publish'&&reset){
  const q=(sql,...args)=>store.db.prepare(sql).bind(...args);
  // Return the marker from the same D1 batch as the full receipt snapshot.
  // A catch-up that actually found posts can still skip a subsequent unchanged read.
  const versionColumn=useReceiptVersion?', coalesce((SELECT version FROM channel_receipt_version WHERE room=?),0) receiptVersion':'';
  const rightsQuery=p.overview===true&&room.startsWith('srv/')
    ?q('SELECT (SELECT rights FROM art_rights WHERE uid=? AND room=?) rights,rev AS guildRevision'+versionColumn+' FROM guilds WHERE id=?',uid,room,room,...(useReceiptVersion?[room]:[]))
    :q('SELECT (SELECT rights FROM art_rights WHERE uid=? AND room=coalesce((SELECT server FROM team_channels WHERE id=?),?)) rights'+versionColumn,uid,room,room,...(useReceiptVersion?[room]:[]));
  const [history,receipts,permissions]=await store.readBatch([
   q(historySql,...historyArgs),q(cursorSql,...cursorArgs),rightsQuery
  ]);
  rows=history;positions=receipts;rights=permissions[0]?.rights??0;guildRevision=permissions[0]?.guildRevision;receiptVersion=permissions[0]?.receiptVersion;
 }else{
  rows=await run(historySql,...historyArgs);
  if(cmd==='publish'&&p.cursors)positions=await run(cursorSql,...cursorArgs);
 }
 const page=rows.slice(0,limit);
 if(!ascending)page.reverse();
 // An empty join may follow thousands of invisible or withdrawn rows.
 // Only take a cursor when no rows are eligible in the SAME statement.
 let last=page.at(-1)?.seq;
 if(!last&&!before&&!after&&cmd==='history'){
  const [empty]=await run("SELECT coalesce(max(seq),0) AS cursor FROM channel_posts WHERE room=? HAVING NOT EXISTS(SELECT 1 FROM channel_posts WHERE room=? AND body<>'' AND epoch>=?)",room,room,since);
  last=empty?.cursor;
 }
 // Only the author's own earlier posts need a roster intersection. Never
 // send archived device lists or the envelopes belonging to other users.
 let eligible=roster;
 if((cmd==='history'||edit)&&page.some(t=>t.epoch<epoch&&t.box&&t.receiptBoxes)&&!eligible){
  // Match the ordering of the original roster even when a page is loaded later.
  eligible=await run(`SELECT k.device,m.since FROM members m JOIN users u ON u.uid=m.uid AND u.disabled=0
   JOIN channel_keys k ON k.uid=m.uid AND k.retired=0
   WHERE m.room=? AND m.role NOT IN ('out','ban') AND EXISTS(${access} AND epoch=?) ORDER BY k.device`,room,...self,epoch);
 }
 const issued=new Set();
 const readable=page.filter(row=>row.box).map(({receiptBoxes,...row})=>{
  if(!receiptBoxes||!positions)return row;
  const boxes=JSON.parse(receiptBoxes);
  // A later read position covers an older post only if the same reader
  // device received an envelope for that post during its current membership.
  const readers=new Set();
  for(const reader of positions){
   if(reader.uid!==uid&&reader.seq>=row.seq&&reader.since<=row.epoch&&Object.hasOwn(boxes,reader.device))
    readers.add(reader.name);
  }
  if((cmd==='history'||edit)&&row.epoch<epoch&&eligible&&!issued.has(row.epoch)){
   issued.add(row.epoch);
   row.readableBy=eligible.flatMap((member,i)=>member.since<=row.epoch&&Object.hasOwn(boxes,member.device)?[i]:[]);
  }
  return {...row,readers:[...readers]};
 });
 // Omit only previously delivered ciphertext. Authorization, envelope presence,
 // retention, current reactions and reader evidence are still checked above.
 if(cmd==='history'&&p.overview===true&&guildRevision!==undefined&&
    Array.isArray(p.cachedPosts)&&p.cachedPosts.length<=30){
  const known=new Set(p.cachedPosts);
  for(const row of readable)if(known.has(row.id)){
   delete row.body;delete row.box;row.reuse=true;
  }
 }
 if(cmd==='history'&&!after&&!before&&!p.overview&&Array.isArray(p.cachedSeq)&&p.cachedSeq.length<=30){
  const known=new Set(p.cachedSeq.filter(Number.isSafeInteger));
  for(const row of readable)if(known.has(row.seq)){
   delete row.body;delete row.box;row.reuse=true;
  }
 }
 // Older clients still receive a public key on every row.
 let scanKeys;
 if(cmd==='history'&&(p.scan===true||pageOnly||after)&&p.compactKeys===true&&readable.length){
  const keys=Object.fromEntries(readable.map(row=>[row.device,row.pub]));
  const repeatedBytes=readable.reduce((sum,row)=>sum+9+row.pub.length,0);
  if(JSON.stringify(keys).length+12<repeatedBytes){
   scanKeys=keys;
   for(const row of readable)delete row.pub;
  }
 }
 const cursors=pageOnly?undefined:historyCursors(positions,p.cross===true?epoch:undefined);
 const target=seek&&readable.find(row=>row.id===p.around);
 const contextEnd=target?Math.min(before,target.seq+16):undefined;
 return {scanKeys,contextEnd,rights,guildRevision,cursors,...(receiptVersion===undefined?{}:{receiptVersion}),
  ...(useReceiptSize&&positions?{receiptSize:receiptSize(positions)}:{}),epoch,since,role,remaining:me.remaining,revision,reset,roster:epoch===p.epoch?undefined:roster?.map(({since,...member})=>member),poolJoin:cmd==='history'&&epoch!==p.epoch?true:undefined,page:readable,first:page[0]?.seq,last,more:rows.length>limit};
}
