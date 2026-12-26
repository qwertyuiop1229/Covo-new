import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {createDeviceVault,unlockDeviceVault,encode} from '../../src/crypto/deviceKeys.ts';
import {newMlsPackage,newMlsGroup,commitMlsChange,nextMlsRoster,acceptMlsWelcome,encryptMlsMessage,receiveMlsEvent} from '../../src/crypto/mlsGroup.ts';
import {createOlmIdentity,encryptOlm,decryptOlm,prekeysOf} from '../../src/crypto/olmDm.ts';
import {signedBytes,Store} from './store.mjs';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../../cloudflare-worker/package.json',import.meta.url))('miniflare');
export async function isolated(fn,options={}){
 const dir=options.restartLab?mkdtempSync(join(tmpdir(),"covo40k12-")):null;
 const {restartLab,...settings}=options;
 const boot=()=>new Miniflare(convertV4MiniflareOptions({cf:false,host:'127.0.0.1',modules:true,compatibilityDate:'2026-11-01',
  script:'export default {fetch(){return new Response(null,{status:403})}}',...settings,d1Databases:['LAB'],resourcePersistencePath:dir??undefined,durableObjectsPersist:false}));
 let mf=boot();
 async function restart(){
  if(!dir)throw Error('not persistent');
  await mf.dispose();mf=boot();
  const store=new Store(await mf.getD1Database('LAB'));if(settings.kvNamespaces)store.testKv=await mf.getKVNamespace(settings.kvNamespaces[0]);return store;
 }
 try{
  const db=await mf.getD1Database('LAB');
  const sql=readFileSync(new URL('schema.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'');
  const parts=sql.split(/;\s*(?=CREATE |$)/).filter(s=>s.trim());
  // Every table used by the access view invalidates grants in the same transaction.
  parts.push('CREATE TABLE policy(id INTEGER PRIMARY KEY,rev INTEGER NOT NULL)',
   'INSERT INTO policy VALUES(1,0)');
  for(const table of ['devices','users','servers','rooms','members','blocks']){
   for(const op of ['INSERT','UPDATE','DELETE'])parts.push(
    `CREATE TRIGGER policy_${table}_${op} AFTER ${op} ON ${table}
     BEGIN UPDATE policy SET rev=rev+1 WHERE id=1; END`);
  }
  await db.batch(parts.map(s=>db.prepare(s)));
  await fn(new Store(db),mf,restart);
 }finally{await mf.dispose();if(dir)rmSync(dir,{recursive:true,force:true})}
}
export async function client(uid){
 const pass=crypto.randomUUID(),vault=await createDeviceVault(uid,pass);
 const {deviceSigningKey:key}=await unlockDeviceVault(vault,pass);
 const identity=vault.publicKeys;
 const session={uid,device:identity.deviceId,pub:identity.deviceSigningPublicKey,at:100};
 return {session,identity,key,async event(room,kind,target='',wire='',id=crypto.randomUUID(),epoch=1){
  if(kind==='read')id=uid+':'+target;
  const e={room,id,kind,target,wire,epoch};
  e.sig=encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,signedBytes(session,e)));
  return e;
 }};
}
export async function seed(store,clients,room,epoch=clients.length-1){
 const dm=room.startsWith('dm/'),db=store.db,ops=[];
 const add=(q,...args)=>ops.push(db.prepare(q).bind(...args));
 for(const {session:s} of clients)add("INSERT OR IGNORE INTO users(uid) VALUES(?)",s.uid);
 if(!dm)add('INSERT OR IGNORE INTO servers VALUES(?,?,0)',room.split('/')[0],clients[0].session.uid);
 add('INSERT INTO rooms VALUES(?,?,?,0)',room,dm?null:room.split('/')[0],epoch);
 for(const [i,{session:s}] of clients.entries()){
  add('INSERT OR IGNORE INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
  add('INSERT INTO members VALUES(?,?,?,1)',room,s.uid,i===0&&!dm?'owner':'member');
 }
 await db.batch(ops);
}
export async function channel(room,clients,record){
 const packs=await Promise.all(clients.map(c=>newMlsPackage(c.session.uid,c.session.device)));
 const {keyPackage,expiresAt,...founder}=packs[0].join;
 const group={epoch:0,revision:0,seq:0,roster:[founder],joins:packs.slice(1).map(p=>p.join),removals:[],bans:[],closed:false};
 const states=[await newMlsGroup(room,packs[0])];
 async function change(i){
  const id=crypto.randomUUID(),prior=group.roster;
  const result=await commitMlsChange(room,states[0],group,id);
  const roster=nextMlsRoster(group);
  const commit={id,seq:++group.seq,epoch:++group.epoch,author:founder.uid,kind:'commit',wire:result.wire,roster,welcome:result.welcome};
  states[0]=result.state;
  for(let j=1;j<states.length;j++){
   if(roster.some(m=>m.device===clients[j].session.device))
    states[j]=(await receiveMlsEvent(room,states[j],prior,commit)).state;
  }
  if(i)states[i]=await acceptMlsWelcome(room,packs[i],commit);
  Object.assign(group,{roster,joins:[],removals:[]});
  if(record){const {welcome,...change}=commit;record(structuredClone(change))}
 }
 for(let i=1;i<packs.length;i++){
  group.joins=[packs[i].join];await change(i);
 }
 if(group.roster.length!==clients.length)throw Error('incomplete MLS roster');
 return {
  snapshot(i){return structuredClone({group,state:states[i]})},
  async add(next){
   const i=clients.length,pack=await newMlsPackage(next.session.uid,next.session.device);
   clients.push(next);packs.push(pack);group.joins=[pack.join];await change(i);
  },
  async replace(i,next){
   if(!i||clients[i].session.uid!==next.session.uid)throw Error('replacement');
   group.removals=[clients[i].session.uid+':'+clients[i].session.device];
   await change();
   const pack=await newMlsPackage(next.session.uid,next.session.device);
   packs[i]=pack;
   group.joins=[pack.join];
   await change(i);
   clients[i]=next;
   return group.epoch;
  },
  async remove(uid){group.removals=[uid];await change();return group.epoch},
  async send(i,body,target=''){
   const id=crypto.randomUUID(),uid=clients[i].session.uid;
   const msg=await encryptMlsMessage(room,states[i],group,id,uid,body);
   states[i]=msg.state;
   const wire=room.startsWith('dm/multi/')?JSON.stringify({device:clients[i].session.device,mls:msg.wire}):msg.wire;
   return clients[i].event(room,target?'reaction':'post',target,wire,id,group.epoch);
  },
  async read(i,event){
   const meta=room.startsWith('dm/multi/')?JSON.parse(event.wire):null;
   const r=await receiveMlsEvent(room,states[i],group.roster,{...event,wire:meta?.mls??event.wire,authorDevice:meta?.device,kind:'message',author:event.actor});
   states[i]=r.state;return r.line.text;
  }
 };
}
export async function dm(room,clients,epoch=1){
 const states=await Promise.all(clients.map(c=>createOlmIdentity(c.identity,c.key)));
 return {
  snapshot(i){return {account:states[i].account,peer:states[1-i].bundle}},
  async send(i,body,target=''){
   const me=states[i],other=states[1-i],id=crypto.randomUUID();
   const result=encryptOlm(me.account,me.session,other.bundle,me.session?undefined:prekeysOf(other.bundle)[0],room,
    {version:1,id,sender:clients[i].session.uid,recipient:clients[1-i].session.uid},body);
   me.session=result.session;
   return clients[i].event(room,target?'reaction':'post',target,JSON.stringify(result.message),id,epoch);
  },
  async read(i,event){
   const me=states[i],msg=JSON.parse(event.wire);
   const result=decryptOlm(me.account,me.session,states[1-i].bundle,room,msg);
   me.account=result.account;me.session=result.session;return result.text;
  }
 };
}
