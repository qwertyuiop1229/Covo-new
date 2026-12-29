import {guild} from './guild.mjs';
import {audit} from './authority.mjs';
const check=v=>{if(!v)throw Error('access')};
const roleFields={createInvites:'createInvites',manageRoles:'manageRoles',manageServer:'manageServer',kickMembers:'kick',manageChannels:'events',createExpressions:'createArt',manageExpressions:'manageArt',sendMessages:'writable',manageMessages:'moderate'};
const operations={
 createThread:['channelAdd','threadCreated'],createChannel:['channelAdd','channelCreated'],updateChannel:['channelEdit','channelUpdated'],channelAccess:['channelEdit','channelAccess'],deleteChannel:['channelDrop','channelDeleted'],
 kick:['kick','kick'],ban:['ban','serverBan'],unban:['unban','serverUnban'],timeout:['timeout','timeout'],saveRole:['roleSave','roleUpdated'],deleteRole:['roleDrop','roleDeleted'],assignRoles:['grant','rolesAssigned']
};
export async function administer(store,actor,p,flags,notify){
 const room=p.uid,db=store.db,d=p.data,drop=p.cmd==='serverDelete';
 check(typeof room==='string'&&/^srv\/[-\w]{1,64}$/.test(room)&&flags.listServers&&(drop?flags.deleteServers:flags.manageChannels||flags.manageMembers||flags.manageRoles));
 const q=(sql,...a)=>db.prepare(sql).bind(...a);
 const root=await q('SELECT s.owner,g.rev,g.title FROM servers s JOIN guilds g USING(id) WHERE s.id=? AND s.closed=0',room).first();
 check(root);
 const {owner,rev,title}=root;
 const member=async uid=>{
  check(flags.manageMembers||flags.manageRoles);
  const r=await q("SELECT m.uid,m.role,m.since,coalesce(t.until,0)*1000 timeoutUntil,(SELECT json_group_array(role) FROM team_grants WHERE server=m.room AND uid=m.uid) roles FROM members m LEFT JOIN team_timeout t ON t.server=m.room AND t.uid=m.uid WHERE m.room=? AND m.uid=? AND m.role<>'out'",room,uid).first();
  check(r);
  return {uid,present:r.role!=='ban',protected:uid===actor||uid===owner||r.role==='owner',joinedAt:r.since,banAt:r.role==='ban'?rev:null,timeoutUntil:r.timeoutUntil,roleIds:JSON.parse(r.roles).sort()};
 };
 if(!d){
  if(drop)return {name:title,stage:'ready',revision:rev};
  if(p.member)return member(p.member);
  const channels=flags.manageChannels?(await q('SELECT c.id,g.title name,g.description topic,c.gate accessRoleId,(SELECT parent FROM next_threads WHERE id=c.id) parentId FROM team_channels c JOIN guilds g USING(id) WHERE c.server=?',room).all()).results:[];
  if(flags.manageChannels)channels.unshift({id:room,name:'一般',topic:'',accessRoleId:null,parentId:null});
  const roles=flags.manageRoles||flags.manageChannels?(await q('SELECT id,name,color,writable,position,hoist,moderate,createArt,manageArt,events,kick,manageServer,NOT EXISTS(SELECT 1 FROM next_invite_flags f WHERE f.server=team_roles.server AND f.id=team_roles.id) createInvites,EXISTS(SELECT 1 FROM guild_delegation d WHERE d.server=team_roles.server AND d.id=team_roles.id) manageRoles FROM team_roles LEFT JOIN guild_overview USING(server,id) LEFT JOIN team_detail USING(server,id) LEFT JOIN team_art USING(server,id) LEFT JOIN guild_power USING(server,id) WHERE server=?',room).all()).results:[];
  return {revision:rev,channelsAllowed:flags.manageChannels,rolesAllowed:flags.manageRoles,membersAllowed:flags.manageMembers,channels,roles:roles.map(r=>({...r,hoist:!!r.hoist,revision:rev,permissions:Object.fromEntries(Object.entries(roleFields).map(([k,v])=>[k,!!r[v]]))}))};
 }
 check(typeof d.reason==='string'&&d.reason.trim()&&d.reason.length<=200&&d.version===rev);
 let cmd='destroy',operation='serverDeletionCompleted';
 const args={room,rev},additional=[];
 if(drop)check(d.action==='start'&&d.confirmation===room);
 else{
  const o=d.operation;
  check(Object.hasOwn(operations,o.op)&&typeof d.requestId==='string'&&/^[-a-f0-9]{36}$/.test(d.requestId));
  [cmd,operation]=operations[o.op];
  if(cmd.startsWith('channel')){
   check(flags.manageChannels);
   if(cmd!=='channelAdd'||o.op==='createThread'){
    const c=o.channel===room&&o.op==='createThread'?{title:'一般',description:'',gate:null}:await q('SELECT g.title,g.description,c.gate FROM team_channels c JOIN guilds g USING(id) WHERE c.id=? AND c.server=?',o.channel,room).first();
    check(c&&c.title===o.expectedName&&c.description===o.expectedTopic&&c.gate===o.expectedAccessRoleId);
    Object.assign(args,{id:o.channel,title:c.title,topic:c.description,gate:c.gate});
   }
   if(o.op==='createThread'){check(o.channel===o.parent);args.parent=o.parent;delete args.id}
   if(o.op==='channelAccess')args.gate=o.roleId;
   else if(cmd!=='channelDrop')Object.assign(args,{title:o.name,topic:o.topic});
  }else if(cmd==='roleSave'||cmd==='roleDrop'){
   check(flags.manageRoles);
   if(cmd==='roleDrop'){check(o.revision===rev);args.id=o.roleId}
   else{
    const r=o.role;
    check((r.revision===0||r.revision===rev)&&!r.permissions.administrator);
    Object.assign(args,{[r.revision?'id':'newId']:r.id,title:r.name,color:r.color,position:r.position,hoist:r.hoist});
    for(const [key,value] of Object.entries(roleFields))args[value]=!!r.permissions[key];
    if(!r.revision)operation='roleCreated';
   }
  }else{
   check(cmd==='grant'?flags.manageRoles:flags.manageMembers);
   const m=await member(o.target);
   check(!m.protected&&m.joinedAt===o.expectedJoinedAt&&m.banAt===o.expectedBanAt&&m.timeoutUntil===o.expectedTimeoutUntil&&JSON.stringify(m.roleIds)===JSON.stringify(o.expectedRoleIds));
   args.target=m.uid;
   if(cmd==='timeout')args.minutes=o.minutes;
   if(cmd==='grant'){
    const diff=[...new Set([...m.roleIds,...o.roleIds])].filter(id=>m.roleIds.includes(id)!==o.roleIds.includes(id));
    check(diff.length>=1&&diff.length<=30&&new Set(o.roleIds).size===o.roleIds.length&&o.roleIds.every(id=>typeof id==='string'&&id.length<=64));
    args.id=diff[0];args.on=o.roleIds.includes(args.id);
    for(const id of diff.slice(1)){
     additional.push(q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE NOT EXISTS(SELECT 1 FROM team_roles WHERE server=? AND id=?)',room,id),
      q(o.roleIds.includes(id)?'INSERT INTO team_grants VALUES(?,?,?)':'DELETE FROM team_grants WHERE server=? AND uid=? AND role=?',room,m.uid,id));
    }
   }
  }
 }
 // Only the validated command reaches the normal membership/epoch transaction.
 const context={run:store.run.bind(store),db:{prepare:db.prepare.bind(db),batch:ops=>db.batch([
  q('INSERT INTO policy(id,rev) SELECT 1,0 WHERE (SELECT revision FROM next_grants WHERE uid=?) IS NOT ? OR NOT EXISTS(SELECT 1 FROM guilds WHERE id=? AND rev=?)',actor,p.version??null,room,rev),
  ...drop?[]:[q('INSERT INTO next_actions VALUES(?,?,?)',actor,d.requestId,room)],
  audit(db,actor,room,'platformServerAdministration',{serverId:room,operation,reason:d.reason}),...additional,...ops])}};
 const result=await guild(context,notify,{uid:owner},{...args,cmd});
 check(result&&!result.error);
 return drop?{stage:'complete',name:title,revision:rev+1}:{ok:true};
}
