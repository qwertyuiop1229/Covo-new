import {createHash} from 'node:crypto';
import {profileImage} from '../chat-lab/profile-image.mjs';

const channelKinds=new Set(['text','announcement','forum','voice']);
const rolesAllowed=new Set(['member','owner']);
const clean=(value,max,field)=>{
 if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value))throw Error('Invalid '+field);
 return value;
};
const required=(value,max,field)=>{
 if(!clean(value,max,field).trim())throw Error('Missing '+field);
 return value;
};
const color=value=>{
 if(typeof value!=='string'||!/^#[a-f0-9]{6}$/i.test(value))throw Error('Invalid color');
 return value;
};
function newId(kind,path){
 const h=createHash('sha256').update('covo-legacy:'+kind+':'+path).digest('hex').slice(0,32);
 const uuid=h.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');
 return kind==='role'?uuid:kind+'/'+uuid;
}

// Operate only against an explicitly supplied test store. Never import published message or key records.
export async function importLegacyServer({target,testStore,source,accounts}){
 if(target!=='test'||!testStore)throw Error('A test target is required');
 const {server,members,roles,channels,bans=[],invites=[],audit=[],events=[]}=source;
 const id=required(server.id,128,'server ID');
 const room=newId('srv',id);
 const account=key=>{
  const uid=accounts.get(key);
  if(!uid)throw Error('No test account mapping for '+key);
  return uid;
 };
 const owner=account(server.ownerId);
 const memberKeys=new Set(members.map(m=>m.uid));
 const roleIds=new Map(roles.map(r=>[r.id,newId('role',id+'/'+r.id)]));
 const channelIds=new Map(channels.map(c=>[c.id,newId('chn',id+'/'+c.id)]));
 if(members.length>30||roles.length>30||channels.length>29||roleIds.size!==roles.length||channelIds.size!==channels.length)throw Error('Server exceeds D1 limits or has duplicate IDs');
 if(server.suspended||server.deletionJob)throw Error('Inactive servers require a separate migration');
 const icon=server.iconUrl??'';
 if(icon&&!profileImage(icon,8192))throw Error('Unsupported server icon');
 if(members.filter(m=>m.role==='owner').length!==1||!members.some(m=>m.uid===server.ownerId&&m.role==='owner'))throw Error('Invalid owner');
 const ops=[],add=(sql,...args)=>ops.push(testStore.db.prepare(sql).bind(...args));
 const guard=(sql,...args)=>add('INSERT INTO policy(id,rev) SELECT 1,0 WHERE NOT EXISTS('+sql+')',...args);
 add('INSERT INTO servers(id,owner) VALUES(?,?)',room,owner);
 add('INSERT INTO guilds(id,title,description,accent,icon) VALUES(?,?,?,?,?)',room,required(server.name,40,'server name'),clean(server.description??'',240,'description'),color(server.accentColor),icon);
 add('INSERT INTO rooms(id,server,epoch,frozen) VALUES(?,?,1,1)',room,room);
 const roleId=(key)=>{
  const value=roleIds.get(key);
  if(!value)throw Error('Unknown legacy role '+key);
  return value;
 };
 for(const item of roles){
  if(!item.permissions||item.permissions.administrator)throw Error('Administrator roles require an explicit permission review');
  const mapped=roleId(item.id),p=item.permissions;
  if(!Number.isInteger(item.position)||item.position<0||item.position>1000)throw Error('Invalid role position');
  add('INSERT INTO team_roles VALUES(?,?,?,?,?)',room,mapped,required(item.name,32,'role name'),color(item.color),+!!p.sendMessages);
  add('INSERT INTO team_detail VALUES(?,?,?,?,?)',room,mapped,item.position,+!!item.hoist,+!!p.manageMessages);
  add('INSERT INTO guild_power VALUES(?,?,?,?)',room,mapped,+!!p.manageChannels,+!!p.kickMembers);
  add('INSERT INTO guild_overview VALUES(?,?,?)',room,mapped,+!!p.manageServer);
  add('INSERT INTO team_art VALUES(?,?,?,?)',room,mapped,+!!p.createExpressions,+!!p.manageExpressions);
  if(item.delegation&&p.manageRoles)add('INSERT INTO guild_delegation VALUES(?,?)',room,mapped);
  if(p.createInvites===false)add('INSERT INTO next_invite_flags VALUES(?,?)',room,mapped);
 }
 for(const item of members){
  if(!rolesAllowed.has(item.role))throw Error('Unknown Firestore membership role');
  const uid=account(item.uid);
  guard('SELECT 1 FROM handles JOIN users USING(uid) WHERE uid=? AND disabled=0',uid);
  add('INSERT INTO members VALUES(?,?,?,1)',room,uid,item.role);
  for(const role of item.roleIds??[])add('INSERT INTO team_grants VALUES(?,?,?)',room,uid,roleId(role));
  if(item.nickname)add('INSERT INTO next_alias VALUES(?,?,?)',room,uid,clean(item.nickname,32,'nickname'));
  if(item.timeoutUntil>0){
   if(!Number.isSafeInteger(item.timeoutUntil))throw Error('Invalid timeout');
   add('INSERT INTO team_timeout VALUES(?,?,?)',room,uid,Math.ceil(item.timeoutUntil/1000));
  }
 }
 for(const item of bans)add("INSERT INTO members VALUES(?,?,'ban',1)",room,account(item.uid??item.id));
 for(const item of channels){
  if(!channelKinds.has(item.type))throw Error('Unknown Firestore channel type');
  const channel=channelIds.get(item.id);
  const gate=item.accessRoleId?roleId(item.accessRoleId):null;
  add('INSERT INTO servers(id,owner) VALUES(?,?)',channel,owner);
  add('INSERT INTO guilds(id,title,description) VALUES(?,?,?)',channel,required(item.name,40,'channel name'),clean(item.topic??'',200,'topic'));
  add('INSERT INTO rooms(id,server,epoch,frozen) VALUES(?,?,1,1)',channel,channel);
  add('INSERT INTO team_channels VALUES(?,?,?)',channel,room,gate);
  if(item.type==='forum'||item.type==='voice')add('INSERT INTO guild_channel_types VALUES(?,?)',channel,item.type);
  if(item.type==='announcement')add("INSERT INTO next_channel_layout VALUES(?,'','announcement')",channel);
 }
 for(const item of channels.filter(c=>c.parentId)){
  const parent=channels.find(c=>c.id===item.parentId&&!c.parentId);
  if(!parent||parent.type==='voice'||(parent.accessRoleId??null)!==(item.accessRoleId??null))throw Error('Unsupported thread parent or access');
  add('INSERT INTO next_threads VALUES(?,?)',channelIds.get(item.id),channelIds.get(item.parentId));
 }
 for(const invite of invites){
  if(!/^[a-zA-Z0-9_-]{4,32}$/.test(invite.code)||!Number.isSafeInteger(invite.createdAt)||![25,29].includes(invite.maxUses)
    ||!Number.isInteger(invite.usedCount)||invite.usedCount<0||invite.usedCount>invite.maxUses)throw Error('Invalid legacy invite');
  const expiry=Math.floor(invite.createdAt/1000)+604800;
  if(invite.usedCount<invite.maxUses)add('INSERT INTO guild_share_links SELECT ?,?,?,?,? WHERE ?>unixepoch()',invite.code,room,account(invite.createdBy),expiry,invite.maxUses-invite.usedCount,expiry);
 }
 for(const event of events){
  if(!Number.isFinite(Date.parse(event.startAt)))throw Error('Invalid event date');
  const key=newId('role',id+'/event/'+event.id);
  add('INSERT INTO guild_events VALUES(?,?,?,?,?,?,?)',room,key,required(event.title,80,'event title'),clean(event.description??'',400,'event description'),clean(event.location??'',80,'event location'),new Date(event.startAt).toISOString(),account(event.createdBy));
  for(const attendee of new Set(event.rsvpIds??[]))if(memberKeys.has(attendee))add('INSERT INTO guild_answers VALUES(?,?,?)',room,key,account(attendee));
 }
 for(const row of audit){
  if(!Number.isSafeInteger(row.at)||row.at<=0)throw Error('Invalid legacy audit timestamp');
  const target=accounts.get(row.targetId)??channelIds.get(row.targetId)??roleIds.get(row.targetId)??'';
  add('INSERT INTO guild_audit(room,actorId,action,targetId,label,minutes,at) VALUES(?,?,?,?,?,?,?)',room,account(row.actorId),required(row.action,40,'audit action'),target,clean(row.label??'',240,'audit label'),row.minutes??null,Math.floor(row.at/1000));
 }
 add('UPDATE guilds SET rev=rev+1 WHERE id=?',room);
 await testStore.db.batch(ops);
 return {room,channelIds,roleIds};
}

export async function readLegacyFirestoreServer(db,id){
 const ref=db.collection('servers').doc(id);
 const snapshots=await Promise.all([ref.get(),...['members','roles','channels','bans','audit','events'].map(name=>ref.collection(name).get()),
  db.collection('invites').where('serverId','==',id).get()]);
 if(!snapshots[0].exists)throw Error('Legacy server unavailable');
 const docs=snapshot=>snapshot.docs.map(doc=>({...doc.data(),id:doc.id}));
 const time=value=>typeof value?.toMillis==='function'?value.toMillis():value;
 const [,members,roles,channels,bans,audit,events,invites]=snapshots;
 return {
  server:{...snapshots[0].data(),id},
  members:docs(members).map(item=>({...item,timeoutUntil:time(item.timeoutUntil)})),
  roles:docs(roles),
  channels:docs(channels),
  bans:docs(bans),
  events:docs(events),
  audit:docs(audit).map(item=>({...item,at:time(item.at)})),
  invites:docs(invites).map(item=>({...item,code:item.id,createdAt:time(item.createdAt),maxUses:item.maxUses??25,usedCount:item.usedCount??0}))
 };
}
