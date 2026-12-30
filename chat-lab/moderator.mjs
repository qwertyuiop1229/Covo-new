import {audit} from './authority.mjs';
import {defaultServiceStatus,isFeatureReleased,pausedOperation,maintenanceLabels,rolloutLabels} from '../src/types/serviceOperations.ts';
import {reportReasons,reportStates} from '../src/types/reports.ts';
const check=x=>{if(!x)throw Error('access')};
const uid=x=>typeof x==='string'&&/^[-\w]{1,128}$/.test(x);
const text=(x,n)=>typeof x==='string'&&x.trim()&&x.length<=n;
const summary='id,kind,reason,created createdAt,status,revision';
export async function submitCase(db,s,input){
 const {room,reason,target,context}=input;
 check(['dm','mls'].includes(room.kind));
 const dm=room.kind==='dm',key=dm?room.thread:room.channel;
 check(typeof key==='string'&&(dm?/^dm\/multi\/[-\w]+$/:/^(srv|chn)\/[-\w]+$/).test(key)&&key.length<=160);
 check(Object.hasOwn(reportReasons,reason)&&typeof reason==='string'&&Array.isArray(context)&&context.length<=2&&target.author!==s.uid);
 const messages=[target,...context];
 check(new Set(messages.map(m=>m.id)).size===messages.length);
 const evidence=messages.map(({id,author,excerpt})=>{
  check(uid(id)&&uid(author)&&typeof excerpt==='string'&&excerpt.length<=2000&&(dm||excerpt.trim()));
  return {id,author,excerpt};
 });
 const source=dm?"SELECT actor author,id FROM events WHERE room=?1 AND grouped=0 AND kind='post' AND wire<>''":"SELECT k.uid author,p.id FROM channel_posts p JOIN channel_keys k ON p.device=k.device WHERE p.room=?1 AND p.body<>'' AND p.epoch>=a.since AND json_extract(p.boxes,?2) IS NOT NULL";
 const stamp=Date.now(),id=stamp+'-'+crypto.randomUUID();
 const row=await db.prepare(`INSERT INTO next_cases(id,reporter,room,post,kind,reason,created,evidence)
 SELECT ?3,?4,?1,?5,?6,?7,?8,?9 FROM ${dm?'access':'(SELECT r.*,u.cutoff FROM channel_roster r JOIN users u USING(uid))'} a WHERE a.room=?1 AND a.uid=?4 AND a.device=?10 AND a.pub=?11 AND a.cutoff<?12
 AND NOT EXISTS(SELECT 1 FROM json_each(?9) j WHERE NOT EXISTS(SELECT 1 FROM (${source}) m WHERE m.id=j.value->>'$.id' AND m.author=j.value->>'$.author'))
 AND (SELECT count(*) FROM next_cases WHERE created>=?13)<50 AND (SELECT count(*) FROM next_cases WHERE created>=?13 AND reporter=?4)<3
 ON CONFLICT(reporter,room,post) DO NOTHING RETURNING id`).bind(key,'$."'+s.device+'"',id,s.uid,target.id,room.kind,reason,stamp,JSON.stringify(evidence),s.device,s.pub,s.at,stamp-stamp%86400000).first();
 if(row)return {id,duplicate:false};
 const prev=await db.prepare(`SELECT c.id FROM next_cases c JOIN ${dm?'access':'(SELECT r.*,u.cutoff FROM channel_roster r JOIN users u USING(uid))'} a ON a.uid=c.reporter AND a.room=c.room
 WHERE c.room=?1 AND c.reporter=?3 AND c.post=?4 AND a.cutoff<?5 AND a.device=?6 AND a.pub=?7
 AND NOT EXISTS(SELECT 1 FROM json_each(?8) j WHERE NOT EXISTS(SELECT 1 FROM (${source}) m WHERE m.id=j.value->>'$.id' AND m.author=j.value->>'$.author'))`).bind(key,'$."'+s.device+'"',s.uid,target.id,s.at,s.device,s.pub,JSON.stringify(evidence)).first();
 if(!prev){
  const day=stamp-stamp%86400000;
  const limits=await db.prepare('SELECT count(*) n,sum(reporter=?) personal FROM next_cases WHERE created>=?').bind(s.uid,day).first();
  if(limits.n>=50||limits.personal>=3)return {error:'report-daily-limit'};
  throw Error('access');
 }
 return {id:prev.id,duplicate:true};
}
export async function config(db,onPending){
 const row=await db.prepare(onPending?
  'SELECT o.config,a.revision,a.paused FROM next_ops o LEFT JOIN next_admission a ON a.id=o.id WHERE o.id=1':
  'SELECT config FROM next_ops WHERE id=1').first();
 if(onPending&&row?.revision!=null)await onPending({revision:row.revision,paused:row.paused,config:row.config});
 return row?JSON.parse(row.config):{...defaultServiceStatus(),testers:[]};
}
export function activeMaintenance(c,now=Date.now()){
 return c.maintenanceUntil!=null&&c.maintenanceUntil<=now?defaultServiceStatus().maintenance:c.maintenance;
}
function appliesTo(c,user){
 const tester=(c.maintenanceUsers??c.testers).includes(user);
 return c.maintenanceAudience==='only'?tester:c.maintenanceAudience==='except'?!tester:true;
}
export function permitted(c,user,p){
 const tester=c.testers.includes(user),m=appliesTo(c,user)?activeMaintenance(c):defaultServiceStatus().maintenance;
 if(p.op==='linkCard')return !m.attachment&&!m.fileGet&&permitted(c,user,{op:'file',cmd:'get'});
 const feature=p.op==='file'?'attachments':p.op==='reports'?'reports':p.op==='channel'?'groups':['send','pull','dmAction','restore','restored'].includes(p.op)?'dm':null;
 return !m.all&&!(m.registration&&p.op==='register')&&!pausedOperation(m,p.op,p.cmd,p.event?.kind,p.forumTopic,p.data,p.action)&&(!feature||isFeatureReleased({rollout:c.rollout,tester},feature));
}
export async function moderate(db,actor,p,flags,onPending){
 const q=(sql,...args)=>db.prepare(sql).bind(...args);
 const d=p.data??{};
 const guard=()=>q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE (SELECT revision FROM next_grants WHERE uid=?) IS NOT ?',actor,p.version??null);
 const changed=()=>q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE changes()<>1');
 if(p.cmd==='reports'){
  if(d.op==='list'){
   check(!d.status||Object.hasOwn(reportStates,d.status));
   const rows=(await q('SELECT '+summary+' FROM next_cases WHERE id<?'+(d.status?' AND status=?':'')+' ORDER BY id DESC LIMIT 31',d.after||'~',...(d.status?[d.status]:[])).all()).results;
   return {entries:rows.slice(0,30),next:rows.length>30?rows[29].id:null};
  }
  const open=d.op==='open';
  check(open||d.op==='update'&&Object.hasOwn(reportStates,d.status)&&Number.isSafeInteger(d.revision));
  const activity={at:Date.now(),actor,action:open?'opened':'updated',...(!open?{status:d.status}:{})};
  const [,result]=await db.batch([guard(),q(`UPDATE next_cases SET history=json_insert(CASE WHEN json_array_length(history)>=50 THEN json_remove(history,'$[0]') ELSE history END,'$[#]',json(?))${open?'':',status=?,revision=revision+1'} WHERE id=?${open?'':' AND revision=?'} RETURNING ${open?summary+',reporter,room,evidence,history':'id'}`,JSON.stringify(activity),...(open?[d.id]:[d.status,d.id,d.revision])),changed()]);
  if(!open)return {ok:true};
  const {room,evidence,history,...data}=result.results[0], [target,...context]=JSON.parse(evidence);
  return {...data,room:data.kind==='dm'?{kind:'dm',thread:room}:{kind:'mls',channel:room,server:(await q('SELECT server FROM team_channels WHERE id=?',room).first())?.server??room},target,context,history:JSON.parse(history)};
 }
 if(p.cmd==='servers'){
  const rows=(await q("SELECT g.id,s.closed,g.title name,g.description,g.accent accentColor,g.rev revision,s.owner ownerId,(SELECT count(*) FROM members m WHERE m.room=g.id AND m.role NOT IN ('ban','out')) memberCount FROM guilds g JOIN servers s USING(id) WHERE g.id LIKE 'srv/%' AND s.closed IN (0,2) AND g.id>? ORDER BY g.id LIMIT 26",p.after??'').all()).results;
  return {servers:rows.slice(0,25).map(({id,name,ownerId,memberCount,description,accentColor,revision,closed})=>({id,name,ownerId,memberCount,suspended:closed===2,management:{name,description,accentColor,revision,suspended:closed===2}})),next:rows.length>25?rows[24].id:null,canModerate:flags.deleteMessages,canDeleteServers:flags.deleteServers,canSuspendServers:flags.suspendServers,canAdministerServers:flags.manageChannels||flags.manageRoles||flags.manageMembers,canManageServers:flags.manageServers};
 }
 if(p.cmd==='operations'&&d.op==='tester'){
  check(uid(d.id));
  const row=await q('SELECT uid FROM users WHERE uid=? UNION SELECT uid FROM handles WHERE name=? LIMIT 2',d.id,d.id).all();
  return {uid:row.results.length===1?row.results[0].uid:null};
 }
 if(p.cmd==='operations'&&d.op==='read'){
  const current=await config(db,onPending),serverNow=Date.now();
  const ids=[...new Set([...current.testers,...(current.maintenanceUsers??[])])];
  const names=ids.length?Object.fromEntries((await q('SELECT uid,name FROM handles WHERE uid IN (SELECT value FROM json_each(?))',JSON.stringify(ids)).all()).results.map(r=>[r.uid,r.name])):{};
  return {...current,maintenance:activeMaintenance(current,serverNow),serverNow,names};
 }
 check(text(d.reason,200)&&uid(d.requestId));
 const subject=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([p.cmd,p.uid,d]))))).join('-');
 const previous=await q('SELECT subject FROM next_actions WHERE actor=? AND request=?',actor,d.requestId).first();
 if(previous){check(subject===previous.subject&&p.cmd!=='recovery');return {ok:true}}
 const batch=[guard(),q('INSERT INTO next_actions VALUES(?,?,?)',actor,d.requestId,subject)];
 if(p.cmd==='messageDelete'){
  const {channel,target}=d;
  check(flags.listServers&&flags.deleteMessages&&/^srv\/[-\w]+$/.test(p.uid)&&typeof channel==='string'&&typeof target==='string'&&/^[a-f0-9-]{36}$/.test(target));
  await db.batch([...batch,
   q(`UPDATE channel_posts SET reply='',body='',boxes='{}',sig='',pinned=0,posted=0 WHERE room=? AND id=? AND body<>''
     AND (room=? OR EXISTS(SELECT 1 FROM team_channels WHERE id=channel_posts.room AND server=?))`,channel,target,p.uid,p.uid),changed(),
   q('INSERT OR IGNORE INTO team_cleanup SELECT tag,expires FROM channel_parts WHERE room=? AND post=?',channel,target),
   q('DELETE FROM channel_parts WHERE room=? AND post=?',channel,target),
   audit(db,actor,p.uid,'platformMessageDeleted',{serverId:p.uid,channel,target,reason:d.reason})]);
  return {ok:true};
 }
 if(p.cmd==='recovery'){
  check(uid(d.uid));
  // A linked phone may only have opened a server, without joining any DM.
  const row=await q(`WITH known(id,off) AS (
   SELECT id,revoked FROM devices WHERE uid=?1
   UNION ALL SELECT device,retired FROM channel_keys WHERE uid=?1
  ), merged AS (SELECT id,max(off) off FROM known GROUP BY id)
  SELECT disabled,(SELECT count(*) FROM merged WHERE off=0) activeDevices,
    (SELECT count(*) FROM merged WHERE off<>0) revokedDevices FROM users WHERE uid=?1`,d.uid).first();
  check(row);
  const history=await q("SELECT 1 FROM members m JOIN dm_archive b ON b.uid=m.uid AND b.room=m.room JOIN events e ON e.room=m.room AND e.seq=b.seq WHERE m.uid=? AND m.role NOT IN ('out','ban') AND e.kind='post' AND e.wire<>'' AND e.epoch>=m.since LIMIT 1",d.uid).first();
  await db.batch([...batch,audit(db,actor,d.uid,'recoverySupportViewed',{reason:d.reason})]);
  return {account:row.disabled===3?'deleting':'registered',devices:row.activeDevices+row.revokedDevices?'managed':'none',activeDevices:row.activeDevices,revokedDevices:row.revokedDevices,backup:history?'configured':'absent'};
 }
 if(p.cmd==='serverEdit'){
  if(d.change.type==='suspension'){
   const e=d.expected,on=d.change.suspended;
   check(flags.suspendServers&&/^srv\/[-\w]+$/.test(p.uid)&&typeof on==='boolean'&&e.suspended===!on);
   batch.push(q('UPDATE servers SET closed=? WHERE id=? AND closed=?',on?2:0,p.uid,on?0:2),changed(),
    q('UPDATE servers SET closed=? WHERE id IN (SELECT id FROM team_channels WHERE server=?) AND closed=?',on?2:0,p.uid,on?0:2),
    q('UPDATE guilds SET rev=rev+1 WHERE id=? AND rev=?',p.uid,e.revision),changed(),
    q('UPDATE rooms SET epoch=epoch+1 WHERE id IN (SELECT id FROM team_channels WHERE server=?)',p.uid),
    audit(db,actor,p.uid,'platformServerChanged',{serverId:p.uid,reason:d.reason,fields:['suspended'],suspended:on}));
   await db.batch(batch);return {ok:true};
  }
  const {name,description,accentColor}=d.change.overview;
  check(flags.manageServers&&/^srv\/[-\w]+$/.test(p.uid)&&d.change.type==='overview'&&text(name,40)&&typeof description==='string'&&description.length<=240&&/^#[\da-f]{6}$/i.test(accentColor));
  const e=d.expected;
  batch.push(q('UPDATE guilds SET title=?,description=?,accent=?,rev=rev+1 WHERE id=? AND rev=? AND title=? AND description=? AND accent=? AND EXISTS(SELECT 1 FROM servers WHERE id=? AND closed=0)',name,description,accentColor,p.uid,e.revision,e.name,e.description,e.accentColor,p.uid),changed(),audit(db,actor,p.uid,'platformServerChanged',{serverId:p.uid,reason:d.reason,fields:Object.keys({name,description,accentColor}).filter(k=>e[k]!==d.change.overview[k])}));
 }else{
  check(p.cmd==='operations'&&d.op==='save');
  const {revision,maintenance,rollout,testers,notice,maintenanceUntil=null,maintenanceAudience='all'}=d.settings??{};
  const requireSettings=valid=>{if(!valid)throw Error('operations-invalid')};
  requireSettings(Number.isSafeInteger(revision)&&revision>=0&&Array.isArray(testers)&&testers.length<=64&&testers.every(uid)&&new Set(testers).size===testers.length&&testers.join(',').length<=3000);
  requireSettings(!!maintenance&&!!rollout&&Object.keys(defaultServiceStatus().maintenance).every(k=>typeof maintenance[k]==='boolean')&&Object.keys(rolloutLabels).every(k=>['all','test','except','off'].includes(rollout[k])));
  requireSettings(['all','only','except'].includes(maintenanceAudience));
  requireSettings(Object.keys(maintenance).every(k=>Object.hasOwn(maintenanceLabels,k)&&typeof maintenance[k]==='boolean')&&Object.keys(rollout).length===Object.keys(rolloutLabels).length);
  if(notice!==null)requireSettings(!!notice&&Object.keys(notice).length===5&&text(notice.title,80)&&text(notice.text,600)&&['all','test'].includes(notice.audience)&&Number.isSafeInteger(notice.start)&&Number.isSafeInteger(notice.end)&&notice.end>notice.start&&notice.end-notice.start<=90*86400000);
  const before=await config(db);
  if(before.revision!==revision)throw Error('operations-conflict');
  const now=Date.now(),effective=activeMaintenance(before,now);
  const active=Object.values(effective).some(Boolean),nextActive=Object.values(maintenance).some(Boolean);
  const previous=before.maintenanceUsers??before.testers;
  const maintenanceUsers=d.settings.maintenanceUsers??before.maintenanceUsers??testers;
  requireSettings(Array.isArray(maintenanceUsers)&&maintenanceUsers.length<=64&&maintenanceUsers.every(uid)&&new Set(maintenanceUsers).size===maintenanceUsers.length&&maintenanceUsers.join(',').length<=3000);
  const listChanged=previous.length!==maintenanceUsers.length||maintenanceUsers.some(id=>!previous.includes(id));
  const changesMaintenance=Object.keys(maintenanceLabels).some(key=>!!effective[key]!==!!maintenance[key])
   ||(active?before.maintenanceUntil??null:null)!==maintenanceUntil
   ||active&&((before.maintenanceAudience??'all')!==maintenanceAudience||maintenanceAudience!=='all'&&listChanged);
  const intent=active?nextActive?'edit':'release':nextActive?'start':undefined;
  if(d.maintenanceIntent&&d.maintenanceIntent!==intent||active&&changesMaintenance&&d.maintenanceIntent!==intent)throw Error('operations-conflict');
  requireSettings(maintenanceUntil===null||nextActive&&Number.isSafeInteger(maintenanceUntil)&&maintenanceUntil>now&&maintenanceUntil-now<=90*86400000);
  requireSettings(!nextActive||maintenanceAudience==='all'||maintenanceUsers.length>0);
  const next={revision:revision+1,maintenance,maintenanceUntil,maintenanceUsers,maintenanceAudience:nextActive?maintenanceAudience:'all',rollout,testers,notice};
  const admissionValue=c=>c.maintenance.all||c.maintenance.registration?c.maintenanceUntil??1:0;
  if(admissionValue(before)!==admissionValue(next)||admissionValue(next)&&((before.maintenanceAudience??'all')!==next.maintenanceAudience||next.maintenanceAudience!=='all'&&listChanged))
   batch.push(q('INSERT OR REPLACE INTO next_admission VALUES(1,?,?)',next.revision,admissionValue(next)));
  batch.push(q('INSERT INTO next_ops VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,config=excluded.config WHERE next_ops.revision=?',next.revision,JSON.stringify(next),revision),changed(),audit(db,actor,'service','serviceOperationsChanged',{reason:d.reason,fields:['maintenance','maintenanceUntil','maintenanceAudience','maintenanceUsers','rollout','testers','notice'].filter(k=>JSON.stringify(before[k])!==JSON.stringify(next[k]))}));
 }
 try{await db.batch(batch)}catch(error){
  if(p.cmd==='operations'&&(await config(db)).revision!==d.settings.revision){
   if((await q('SELECT subject FROM next_actions WHERE actor=? AND request=?',actor,d.requestId).first())?.subject===subject)return {ok:true};
   throw Error('operations-conflict');
  }
  throw error;
 }
 return {ok:true};
}

export function statusFor(c,user){
 const {testers,notice,revision,rollout,maintenanceUntil}=c,serverNow=Date.now();
 const tester=testers.includes(user);
 const affected=appliesTo(c,user);
 return {tester,revision,rollout,maintenance:affected?activeMaintenance(c,serverNow):defaultServiceStatus().maintenance,maintenanceUntil:affected?maintenanceUntil??null:null,serverNow,notice:notice&&(tester||notice.audience==='all')&&notice.end>serverNow?notice:null};
}
