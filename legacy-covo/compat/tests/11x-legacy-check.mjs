import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {isolated} from '../../../chat-lab/fixture.mjs';
import {importLegacyServer} from '../../../full-app/import-legacy-server.mjs';
import {matchLegacyAccounts} from '../../../full-app/legacy-identity.mjs';
import {dispatch} from '../../../chat-lab/direct-core.mjs';

assert.ok(process.argv.includes('--read-legacy'), 'Explicit read-only legacy check required');
const require=createRequire(import.meta.url);
const cli=join(process.env.LOCALAPPDATA,'Covo-dev-tools/firebase-cli/node_modules/firebase-tools/lib');
const {requireAuth}=require(join(cli,'requireAuth.js'));
const {getProjectDefaultAccount}=require(join(cli,'auth.js'));
const {Client}=require(join(cli,'apiv2.js'));
const config=JSON.parse(readFileSync(new URL('../firebase-applet-config.json',import.meta.url),'utf8'));
assert.equal(config.projectId,'ai-studio-applet-webapp-8c740');
assert.equal(config.firestoreDatabaseId,'ai-studio-discordui-86fae2cd-ecdb-4bb4-ba5f-7e2fdb6b3ff1');
await requireAuth({project:config.projectId,...getProjectDefaultAccount(process.cwd())});
const api=new Client({urlPrefix:'https://firestore.googleapis.com',apiVersion:'v1'});
const documents='projects/'+config.projectId+'/databases/'+config.firestoreDatabaseId+'/documents';
function value(field){
 if('mapValue' in field)return fields(field.mapValue.fields??{});
 if('arrayValue' in field)return (field.arrayValue.values??[]).map(value);
 if('integerValue' in field)return Number(field.integerValue);
 if('doubleValue' in field)return field.doubleValue;
 if('timestampValue' in field)return Date.parse(field.timestampValue);
 if('booleanValue' in field)return field.booleanValue;
 if('stringValue' in field)return field.stringValue;
 if('nullValue' in field)return null;
 return undefined;
}
const fields=obj=>Object.fromEntries(Object.entries(obj).map(([key,val])=>[key,value(val)]));
const document=doc=>({...fields(doc.fields??{}),id:doc.name.split('/').at(-1)});
async function list(path,pageSize){
 const {body}=await api.get(documents+'/'+path,{queryParams:{pageSize}});
 if(body.nextPageToken)throw Error('Legacy collection exceeds the trial read limit');
 return (body.documents??[]).map(document);
}
const servers=await list('servers',10);
assert.equal(servers.length,1,'This trial expects one legacy server');
const [server]=servers;
const base='servers/'+encodeURIComponent(server.id)+'/';
const [members,roles,channels,bans,audit,events,query]=await Promise.all([
 ...[['members',31],['roles',31],['channels',30],['bans',100],['audit',100],['events',100]].map(([name,limit])=>list(base+name,limit)),
 api.post(documents+':runQuery',{structuredQuery:{from:[{collectionId:'invites'}],where:{fieldFilter:{field:{fieldPath:'serverId'},op:'EQUAL',value:{stringValue:server.id}}},limit:101}})
]);
const invites=query.body.filter(row=>row.document).map(({document:raw})=>{
 const item=document(raw);
 return {...item,code:item.id,maxUses:item.maxUses??25,usedCount:item.usedCount??0};
});
assert.ok(invites.length<=100,'Legacy invites exceed the trial read limit');
const source={server,members,roles,channels,bans,audit,events,invites};
const sealedPosts=[];
if(process.argv.includes('--account-and-history')){
 const auth=new Client({urlPrefix:'https://identitytoolkit.googleapis.com',apiVersion:'v1'});
 const lookup=async(project,query)=>{
  try{return (await auth.post('projects/'+project+'/accounts:lookup',query)).body.users??[]}
  catch(e){return {unavailable:e.status??null}}
 };
 const old=await lookup(config.projectId,{localId:[...new Set(members.map(m=>m.uid))]});
 const emails=Array.isArray(old)?old.filter(account=>account.emailVerified&&account.email).map(account=>account.email):[];
 const next=emails.length?await lookup('covo-talk',{email:emails}):[];
 const matched=Array.isArray(old)&&Array.isArray(next)?matchLegacyAccounts(old,next).size:0;
 const count=async(path,collection,where)=>{
  const query={from:[{collectionId:collection}],select:{fields:[{fieldPath:'__name__'}]},limit:101,...(where?{where}:{})};
  const response=await api.post(path+':runQuery',{structuredQuery:query});
  const total=response.body.filter(row=>row.document).length;
  if(total>100)throw Error('Legacy history exceeds the trial read limit');
  return total;
 };
 const paths=channels.map(channel=>documents+'/'+base+'channels/'+encodeURIComponent(channel.id));
 const plain=await Promise.all(paths.map(path=>count(path,'messages')));
 const mls=await Promise.all(paths.map(path=>count(path+'/mls/state','events',
  {fieldFilter:{field:{fieldPath:'kind'},op:'EQUAL',value:{stringValue:'message'}}})));
 if(process.argv.includes('--stage-encrypted')){
  for(const [index,path] of paths.entries()){
   const wire=await api.post(path+'/mls/state:runQuery',{structuredQuery:{
    from:[{collectionId:'events'}],select:{fields:['wire','epoch','seq'].map(fieldPath=>({fieldPath}))},limit:101,
    where:{fieldFilter:{field:{fieldPath:'kind'},op:'EQUAL',value:{stringValue:'message'}}}}});
   const rows=wire.body.filter(row=>row.document).map(row=>({...document(row.document),channel:channels[index].id}));
   if(rows.length!==mls[index]||rows.some(row=>typeof row.wire!=='string'||!row.wire||!Number.isSafeInteger(row.seq)||!Number.isSafeInteger(row.epoch)))throw Error('Legacy snapshot changed during read');
   sealedPosts.push(...rows);
  }
 }
 console.log(JSON.stringify({legacyAuth:Array.isArray(old)?old.length:old,nextAuth:Array.isArray(next)?next.length:next,matched,
  legacyPlainMessages:plain.reduce((a,b)=>a+b,0),legacyMlsMessages:mls.reduce((a,b)=>a+b,0),legacyInviteDocuments:invites.length}));
}
const originalUids=new Set([server.ownerId,...members.map(m=>m.uid),...bans.map(b=>b.uid??b.id),...audit.map(a=>a.actorId),...invites.map(i=>i.createdBy),...events.map(e=>e.createdBy)]);
const accounts=new Map([...originalUids].map((uid,i)=>[uid,'trial'+i]));
await isolated(async store=>{
 const file=name=>readFileSync(new URL('../../../chat-lab/'+name+'.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'');
 const schema=file('direct').slice(file('direct').indexOf('CREATE TABLE handles'))+'\n'+file('guild');
 for(const stmt of schema.split(/;\s*(?=ALTER |CREATE |$)/).filter(x=>x.trim()))await store.run(stmt);
 for(const uid of accounts.values()){
  await store.run('INSERT INTO users(uid) VALUES(?)',uid);
  await store.run("INSERT INTO devices(id,uid,pub) VALUES(?,?,'test')",uid,uid);
  await store.run('INSERT INTO handles VALUES(?,?,?)',uid,uid,uid);
 }
 const {room,channelIds,roleIds}=await importLegacyServer({target:'test',testStore:store,source,accounts});
 const show=uid=>dispatch(store,()=>{},{uid,parent:uid,device:uid,parentPub:'test',pub:'test',at:100},{op:'guild',cmd:'show',room});
 const owner=await show(accounts.get(server.ownerId));
 assert.equal(owner.title,server.name);
 assert.equal(owner.description,server.description??'');
 assert.equal(owner.accent,server.accentColor);
 assert.equal(owner.icon,server.iconUrl??'');
 assert.equal(owner.events.length,events.length);
 assert.equal(owner.roles.length,roles.length);
 for(const original of channels){
  const copied=owner.channels.find(c=>c.id===channelIds.get(original.id));
  assert.equal(copied?.title,original.name);
  assert.equal(copied.topic,original.topic??'');
  assert.equal(copied.kind??'text',original.type);
  assert.equal(copied.gate,original.accessRoleId?roleIds.get(original.accessRoleId):null);
 }
 for(const original of members){
  const target=accounts.get(original.uid);
  const current=await show(target);
  assert.equal(current.role,original.role);
  const person=current.people.find(p=>p.uid===target);
  assert.equal(person.nickname??'',original.nickname??'');
  for(const channel of channels.filter(c=>c.accessRoleId)){
   assert.equal(current.channels.some(c=>c.id===channelIds.get(channel.id)),original.role==='owner'||(original.roleIds??[]).includes(channel.accessRoleId));
  }
 }
 for(const original of bans)assert.ok((await show(accounts.get(original.uid??original.id))).error);
 let cipherCopies=0;
 if(sealedPosts.length){
  await store.run('CREATE TABLE legacy_cipher_trial(channel TEXT,seq INTEGER,epoch INTEGER,wire TEXT,PRIMARY KEY(channel,seq)) WITHOUT ROWID');
  const rows=sealedPosts.map(row=>({...row,channel:channelIds.get(row.channel)}));
  await store.db.batch(rows.map(row=>store.db.prepare('INSERT INTO legacy_cipher_trial VALUES(?,?,?,?)').bind(row.channel,row.seq,row.epoch,row.wire)));
  const digest=rows=>createHash('sha256').update(JSON.stringify(rows.sort((a,b)=>a.channel.localeCompare(b.channel)||a.seq-b.seq))).digest('hex');
  const actual=await store.run('SELECT channel,seq,epoch,wire FROM legacy_cipher_trial');
  assert.equal(digest(actual),digest(rows.map(({channel,seq,epoch,wire})=>({channel,seq,epoch,wire}))));
  cipherCopies=actual.length;
 }
 const counts={cipherCopies,servers:1,members:members.length,roles:roles.length,channels:channels.length,bans:bans.length,
  events:events.length,audit:audit.length,activeInvites:(await store.run('SELECT count(*) count FROM guild_share_links'))[0].count};
 console.log(JSON.stringify(counts));
});
