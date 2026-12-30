const mapping={
 registrationAllowed:'global.registration.manage',delegateGrants:'global.roles.manage',deleteMessages:'global.messages.delete',deleteServers:'global.servers.delete',suspendServers:'global.servers.suspend',manageChannels:'global.channels.manage',manageRoles:'global.serverRoles.manage',manageMembers:'global.serverMembers.manage',
 readReports:'global.reports.read',manageReports:'global.reports.manage',manageOperations:'global.operations.manage',
 inspectRecovery:'global.recovery.inspect',listServers:'global.servers.list',manageServers:'global.servers.manage',
 manageAccounts:'global.accounts.restrict',readStorage:'global.storage.read',openStorage:'global.storage.open',deleteStorage:'global.storage.delete',readDiagnostics:'global.diagnostics.read',
 manageDiagnostics:'global.diagnostics.manage',exportDiagnostics:'global.diagnostics.export',readAudit:'global.audit.read'
};
const choices=Object.values(mapping);
function rights(fields,row){
 const assigned=row?JSON.parse(row.rights):null;
 return Object.fromEntries(Object.entries(mapping).map(([flag,name])=>[flag,assigned?assigned.includes(name):fields[flag]?.booleanValue===true]));
}
export async function authorize(db,uid,at,fields,p){
 if(!Number.isSafeInteger(at)||fields.active?.booleanValue!==true)throw Error('access');
 const row=await db.prepare('SELECT g.rights,g.revision FROM (SELECT ? uid) x LEFT JOIN users u USING(uid) LEFT JOIN next_grants g USING(uid) WHERE coalesce(u.disabled,0)=0 AND coalesce(u.cutoff,0)<?').bind(uid,at).first();
 if(!row)throw Error('access');
 const root=fields.manageGrants?.booleanValue===true;
 const owner=root&&fields.owner?.booleanValue===true;
 const base=owner?Object.fromEntries(Object.keys(mapping).map(flag=>[flag,true])):rights(fields,row.rights?row:null);
 const flags={...base,manageGrants:root||base.delegateGrants,grantRoot:root};
 const canOpenConsole=['registrationAllowed','manageAccounts','readDiagnostics','readStorage','readReports','inspectRecovery','manageOperations','listServers','manageGrants','readAudit'].some(key=>flags[key]);
 const need=({people:({serverAdmin:'listServers',accounts:'manageAccounts',operations:'manageOperations',recovery:'inspectRecovery',diagnostics:'readDiagnostics',grants:'manageGrants'})[p.data?.scope],messageDelete:'deleteMessages',reports:p.data?.op==='update'?'manageReports':'readReports',operations:'manageOperations',recovery:'inspectRecovery',servers:'listServers',serverEdit:p.data?.change?.type==='suspension'?'suspendServers':'manageServers',serverDelete:'deleteServers',serverAdmin:'listServers',accounts:'manageAccounts',limit:'manageAccounts',restrict:'manageAccounts',storage:p.data?.op==='open'?'openStorage':p.data?.op==='delete'?'deleteStorage':'readStorage',audit:'readAudit',grants:'manageGrants',
 diagnostics:p.data?.op==='export'?'exportDiagnostics':['status','delete'].includes(p.data?.op)?'manageDiagnostics':'readDiagnostics'})[p.cmd];
 if(['messageDelete','serverAdmin','serverDelete','serverEdit'].includes(p.cmd)&&!flags.listServers||p.cmd==='reports'&&!flags.readReports)throw Error('access');
 if(p.cmd==='storage'&&!flags.readStorage)throw Error('access');
 if(p.cmd==='diagnostics'&&!flags.readDiagnostics)throw Error('access');
 if(p.cmd!=='rights'&&(!Object.hasOwn(flags,need)||flags[need]!==true))throw Error('access');
 return {uid,flags:{...flags,canOpenConsole},version:row.revision,recent:Date.now()-at*1000<300000};
}
export function audit(db,actor,target,action,detail){
 return db.prepare('INSERT INTO next_audit(action,actor,target,detail) VALUES(?,?,?,?)').bind(action,actor,target,JSON.stringify(detail));
}
// Delegated reviewers cannot read another reviewer's document via Firestore rules.
export async function grantTarget(scope,uid,service,lookup){
 if(!scope.manageGrants)throw Error('access');
 if(scope.grantRoot&&!service)return lookup(uid);
 if(!(scope.grantRoot||scope.delegateGrants)||!service)throw Error('access');
 const r=await service.fetch('https://auth.internal/reviewer',{method:'POST',body:JSON.stringify({uid}),signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error(r.status===404?'grant-target-missing':r.status>=500?'grant-target-offline':'access');
 return r.json();
}
export async function authority(db,actor,p,lookup,scope){
 if(p.cmd==='audit'){
  const {after='',action=''}=p;
  if(typeof action!=='string'||(after!==''&&!/^[1-9]\d{0,15}$/.test(after)))throw Error('invalid');
  const {results}=await db.prepare('SELECT * FROM next_audit WHERE id<?'+(action?' AND action=?':'')+' ORDER BY id DESC LIMIT 31').bind(after?Number(after):Number.MAX_SAFE_INTEGER,...(action?[action]:[])).all();
  return {entries:results.slice(0,30).map(r=>({id:String(r.id),at:r.at*1000,actorId:r.actor,targetId:r.target,action:r.action,...JSON.parse(r.detail)})),next:results.length>30?String(results[29].id):null};
 }
 if(!scope?.flags.manageGrants)throw Error('access');
 let uid=p.uid,handle;
 const read=p.data===undefined;
 if(typeof uid!=='string'||!(read?/^@?[A-Za-z0-9_-]{1,128}$/:/^[A-Za-z0-9_-]{1,128}$/).test(uid))throw Error('access');
 let target;
 if(!uid.startsWith('@')){
  try{target=await lookup(uid)}catch(e){if(!read||e.message!=='grant-target-missing')throw e}
 }
 if(!target&&read){
  const key=uid.replace(/^@/,'').toLowerCase();
  if(!/^[a-z0-9_]{3,24}$/.test(key))throw Error('grant-target-missing');
  const match=await db.prepare('SELECT uid,name FROM handles WHERE name=?').bind(key).first();
  if(!match)throw Error('grant-target-missing');
  uid=match.uid;handle=match.name;
  target=await lookup(uid);
 }
 const protectedTarget=uid===actor||target?.manageGrants?.booleanValue===true||target?.owner?.booleanValue===true;
 if(target?.active?.booleanValue!==true)throw Error('access');
 if(protectedTarget){
  if(!read||!scope.flags.grantRoot)throw Error('access');
  const owner=target.owner?.booleanValue===true;
  const permissions=owner?choices:choices.filter(name=>Object.entries(mapping).some(([flag,key])=>key===name&&target[flag]?.booleanValue===true));
  return {uid,displayName:handle?'@'+handle:uid,permissions,revision:0,active:true,owner,canChangeOwner:false,hasGrant:true,assignablePermissions:[],readOnly:true};
 }
 const signer=target.registrationSigner?.booleanValue===true;
 if(signer&&!scope?.flags.grantRoot)throw Error('access');
 const result=await db.prepare('SELECT u.disabled,g.* FROM (SELECT ? target) x LEFT JOIN users u ON u.uid=x.target LEFT JOIN next_grants g ON g.uid=x.target').bind(uid).first();
 if(result?.disabled)throw Error('access');
 const row=result?.uid?result:null;
 let permissions=Object.entries(rights(target,row)).filter(([,v])=>v).map(([k])=>mapping[k]);
 // A preemptive denial survives a failed D1 commit. Never re-enable on a read.
 const signedRevision=Number(target.signerRevision?.integerValue??0);
 if(signer&&signedRevision>0&&signedRevision>=(row?.revision??0)&&!target.registrationAllowed?.booleanValue)
  permissions=permissions.filter(k=>k!==mapping.registrationAllowed);
 // Only the protected Firestore reviewer may appoint other grant managers.
 if(!scope?.flags.manageGrants)throw Error('access');
 const allowed=scope.flags.grantRoot?choices.filter(k=>k!==mapping.registrationAllowed||signer):Object.entries(mapping)
  .filter(([flag])=>flag!=='delegateGrants'&&flag!=='registrationAllowed'&&scope.flags[flag]).map(([,key])=>key);
 if(permissions.some(k=>!allowed.includes(k)))throw Error('access');
 const sync=async(revision,enabled)=>{
  if(!signer||!revision)return;
  const current=target.registrationAllowed?.booleanValue===true;
  if(signedRevision===revision&&current===enabled)return;
  if(signedRevision>=revision){
   if(!enabled&&!current)return;
   throw Error('changed');
  }
  if(!scope.service)throw Error('offline');
  const r=await scope.service.fetch('https://auth.internal/signer',{method:'POST',body:JSON.stringify({uid,revision,enabled}),signal:AbortSignal.timeout(5000)});
  if(!r.ok)throw Error('offline');
 };
 if(row&&p.data===undefined&&scope.recent!==false)await sync(row.revision,permissions.includes(mapping.registrationAllowed));
 const before={permissions,revision:row?.revision??0,active:permissions.length>0,owner:false};
 if(p.data===undefined)return {...before,uid,displayName:handle?'@'+handle:uid,canChangeOwner:false,hasGrant:!!row||before.active,assignablePermissions:allowed};
 const {requestId,expectedRevision,active,owner,reason,permissions:list}=p.data;
 if(Array.isArray(list)&&((list.includes(mapping.openStorage)||list.includes(mapping.deleteStorage))&&!list.includes(mapping.readStorage)||list.includes(mapping.manageReports)&&!list.includes(mapping.readReports)||[mapping.deleteMessages,mapping.manageServers,mapping.deleteServers,mapping.suspendServers,mapping.manageChannels,mapping.manageMembers,mapping.manageRoles].some(x=>list.includes(x))&&!list.includes(mapping.listServers)))throw Error('invalid');
 if(typeof requestId!=='string'||!/^[-a-f0-9]{36}$/.test(requestId)||owner!==false||typeof reason!=='string'||!reason.trim()||reason.length>200||
 !Array.isArray(list)||list.length>choices.length||new Set(list).size!==list.length||active!==(list.length>0)||list.some(x=>!allowed.includes(x))||
 (list.some(x=>[mapping.manageDiagnostics,mapping.exportDiagnostics].includes(x))&&!list.includes(mapping.readDiagnostics)))throw Error('invalid');
 if(row?.request===requestId&&row.rights===JSON.stringify(list)&&row.revision===expectedRevision+1){await sync(row.revision,list.includes(mapping.registrationAllowed));return {ok:true}}
 if(before.revision!==expectedRevision)throw Error('changed');
 const after={permissions:list,active,owner:false,revision:expectedRevision+1};
 // Deny admission before acknowledging the grant change. Grants go in the opposite order.
 const denyFirst=signer&&!list.includes(mapping.registrationAllowed);
 if(denyFirst)await sync(after.revision,false);
 if(signer&&!denyFirst&&signedRevision>=after.revision&&!target.registrationAllowed?.booleanValue)throw Error('changed');
 await db.batch([
  ...(!scope.flags.grantRoot?[db.prepare('INSERT INTO policy(id,rev) SELECT 1,0 WHERE (SELECT revision FROM next_grants WHERE uid=?) IS NOT ?').bind(actor,scope.version??null)]:[]),
  db.prepare('INSERT INTO next_grants VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET revision=excluded.revision,rights=excluded.rights,request=excluded.request WHERE next_grants.revision=?').bind(uid,after.revision,JSON.stringify(list),requestId,expectedRevision),
  db.prepare('INSERT INTO policy(id,rev) SELECT 1,0 WHERE changes()<>1'),
  audit(db,actor,uid,'platformGrantChanged',{before,after,reason})
 ]);
 if(!denyFirst)await sync(after.revision,list.includes(mapping.registrationAllowed));
 return {ok:true};
}
