// Loopback adapter for the isolated Firebase emulators and Miniflare D1 only.
import {valid} from '../admission/approval.ts';
import {checkDevice} from '../admission/device-proof.ts';
import {isolated} from './fixture.mjs';
import {dispatch} from './direct-core.mjs';
import {encode} from '../src/crypto/deviceKeys.ts';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const project='demo-covo-40b';
const requireOk=ok=>{if(!ok)throw Error('denied')};
async function identity(token,proof,body,pin,origin){
 const a=await fetch('http://127.0.0.1:9097/identitytoolkit.googleapis.com/v1/accounts:lookup?key=demo-key',
  {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token})});
 const u=(await a.json()).users?.[0], c=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
 requireOk(a.ok&&u?.emailVerified&&!u.disabled&&c.aud===project&&c.sub===u.localId&&c.exp>Date.now()/1000&&c.auth_time>=Number(u.validSince||0)&&/^[\w-]+$/.test(c.sub));
 const res=await fetch('http://127.0.0.1:8793/v1/projects/'+project+'/databases/(default)/documents/applications/'+c.sub,{headers:{Authorization:'Bearer '+token}});
 requireOk(res.ok);
 const f=(await res.json()).fields, time=f.created.timestampValue;
 const keys=Object.fromEntries(Object.entries(f.keys.mapValue.fields).map(([k,v])=>[k,v.stringValue??Number(v.integerValue)]));
 const entry={keys,created:{seconds:Math.floor(Date.parse(time)/1000),nanoseconds:Number((time.split('.')[1]||'').replace('Z','').padEnd(9,'0'))},
  status:f.status.stringValue,email:f.email.stringValue,provider:f.provider.stringValue,signature:f.signature.stringValue};
 requireOk(entry.email===u.email&&await valid(pin,JSON.stringify([origin,project+'-(default)']),c.sub,entry));
 const parent=keys.deviceId,parentPub=keys.deviceSigningPublicKey;
 const linked=await fetch('http://127.0.0.1:8793/v1/projects/'+project+'/databases/(default)/documents/secondDevice/'+c.sub,{headers:{Authorization:'Bearer '+token}});
 requireOk(linked.ok||linked.status===404);
 let child;
 if(linked.ok){
  const row=(await linked.json()).fields;
  if(row.status.stringValue==='approved'){
   const time=row.created.timestampValue,method=row.method.stringValue,old=row.old?.stringValue;
   const k=Object.fromEntries(Object.entries(row.keys.mapValue.fields).map(([k,v])=>[k,v.stringValue??Number(v.integerValue)]));
   const proofEntry={...entry,keys:k,email:row.email.stringValue,provider:row.provider.stringValue,signature:row.signature.stringValue,
    created:{seconds:Math.floor(Date.parse(time)/1000),nanoseconds:Number((time.split('.')[1]||'').replace('Z','').padEnd(9,'0'))}};
   const purpose=JSON.stringify(['Covo link v1',JSON.stringify([origin,project+'-(default)']),method,parent,...(old?[old]:[])]);
   requireOk(row.parentId.stringValue===parent&&proofEntry.email===u.email&&['device','admin'].includes(method)&&
    await valid(method==='admin'?pin:parentPub,purpose,c.sub,proofEntry));
   child=k;
  }
 }
 const signed=JSON.stringify(['friends-v1',token,body]);
 const signer=await checkDevice(proof,signed,parentPub)?keys:child;
 requireOk(signer&&(signer===keys||await checkDevice(proof,signed,signer.deviceSigningPublicKey)));
 return {uid:c.sub,joinedAt:Number(u.createdAt),device:signer.deviceId,pub:signer.deviceSigningPublicKey,at:c.auth_time,parent,parentPub,agreement:signer.agreementPublicKey,link:child?.deviceId};
}
export async function friendsHost(origin,pin){
 requireOk(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
 const remote=process.env.COVO_REMOTE==='40L';
 let release,ready,task,store,restart,key,url,room,oldSession,oldEvent;
 const streams=new Map();
 if(remote){
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  key=pair.privateKey;
  const pin=encode(await crypto.subtle.exportKey('spki',pair.publicKey));
  restart=async()=>{
   const result=execFileSync(process.execPath,['./node_modules/wrangler/bin/wrangler.js','deploy','--config','wrangler.direct.json','--var','RELAY:'+pin,'--var','BOOT:'+Date.now()],
    {cwd:fileURLToPath(new URL('.',import.meta.url)),env:{...process.env,WRANGLER_SEND_METRICS:'false'},encoding:'utf8',windowsHide:true,timeout:90000});
   url=result.match(/https:\/\/covo-next-direct-40l\.[a-z0-9-]+\.workers\.dev/)[0];
   console.log('40L dedicated worker deployed',result.match(/Version ID: ([a-f0-9-]+)/)?.[1]);
  };
  await restart();
 }else{
  const done=new Promise(r=>release=r),opened=new Promise(r=>ready=r);
  task=isolated(async (db,_,boot)=>{
   for(const q of ['CREATE TABLE handles(uid TEXT PRIMARY KEY REFERENCES users, name TEXT UNIQUE NOT NULL, device TEXT UNIQUE REFERENCES devices)',
    'CREATE TABLE friends(room TEXT PRIMARY KEY, sender TEXT REFERENCES handles, recipient TEXT REFERENCES handles, pair TEXT UNIQUE, offer TEXT, welcome TEXT)',
    'CREATE INDEX incoming ON friends(recipient)','CREATE INDEX outgoing ON friends(sender)',
    'CREATE TABLE links(room TEXT REFERENCES rooms,uid TEXT REFERENCES users,device TEXT REFERENCES devices,pack TEXT,joined INTEGER,PRIMARY KEY(room,uid))',
    'CREATE TABLE changes(room TEXT REFERENCES rooms,epoch INTEGER,cut INTEGER,payload TEXT,PRIMARY KEY(room,epoch))'])await db.run(q);
   await db.run('DROP TRIGGER lost_device');
   await db.run("CREATE TRIGGER lost_device AFTER UPDATE OF revoked ON devices WHEN NEW.revoked=1 BEGIN UPDATE rooms SET frozen=1 WHERE id IN (SELECT room FROM links WHERE device=NEW.id) OR id IN (SELECT room FROM members WHERE uid=NEW.uid AND EXISTS(SELECT 1 FROM handles WHERE device=NEW.id)); END");
   const fs=await import('node:fs');
   const history=['direct-history.sql','direct-archive.sql','guild.sql','profile-details.sql','profile-notes.sql','channel.sql','channel-retention.sql','channel-replies.sql','channel-activity.sql','reaction-mask.sql','channel-receipt-version.sql','channel-receipt-dedup.sql','channel-receipt-delta.sql','channel-mls.sql'].map(f=>fs.readFileSync(new URL(f,import.meta.url),'utf8').replace(/^\uFEFF/,'')).join('\n').replace(/^--.*$/gm,'');
   for(const q of history.split(/;\s*(?=ALTER |CREATE |DROP |$)/).filter(q=>q.trim()))await db.run(q);
   restart=async()=>{store=await boot()};
   ready(db);await done;
  },{restartLab:true});
  store=await Promise.race([opened,task]);
 }
 const notify=(uid,room='',except)=>streams.get(uid)?.forEach(res=>{
  if(res.client!==except)res.write(JSON.stringify(room)+'\n');
 });
 let bytes=0,requests=0,reads=0,writes=0,retries=0;
 async function relay(s,p,admin){
  if(!remote){
   if(admin==='audit')return store.run('SELECT * FROM events WHERE room=?',p.room);
   if(admin==='block')return store.run('INSERT INTO blocks SELECT recipient,sender FROM friends WHERE room=?',p.room);
   return dispatch(store,notify,s,p);
  }
  const body=JSON.stringify({at:Date.now(),s,p,admin});
  const sig=encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,new TextEncoder().encode(body)));
  for(let attempt=0;attempt<3;attempt++){
  const r=await fetch(url+'/direct',{method:'POST',body,headers:{'x-relay':sig},redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!r.ok)console.log('direct denied',p.op,r.status);
  if(r.status>=500){
   if(!['list','pull','handshake'].includes(p.op)||attempt===2)throw Error('unavailable');
   retries++;await new Promise(r=>setTimeout(r,250*(attempt+1)));continue;
  }
  requireOk(r.ok);
  const result=await r.json();
  reads+=result.reads;writes+=result.writes;
  for(const args of result.notifications)notify(...args);
  return result.out;
  }
 }
 async function serve(s,p,req,res){
  const uid=s.uid;
  if(p.op==='watch'){
   const set=streams.get(uid)??new Set();
   requireOk(set.size<8);
   res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'});set.add(res);streams.set(uid,set);
   res.on('close',()=>{set.delete(res);if(!set.size)streams.delete(uid)});
   res.client=p.client;res.write('null\n');return;
  }
  const result=await relay(s,p);
  if(process.env.COVO_TRY!=='1'&&!oldSession&&p.op==='send'&&s.parent!==s.device){
   oldSession=s;oldEvent=p;
  }
  if(p.op==='accept')room=p.room;
  return result;
 }
 return {
  async checkRevoked(){
   requireOk(oldSession&&oldEvent);
   for(const op of [oldEvent,{op:'pull',room,after:0,epoch:2}]){
    let denied=false;
    try{await relay(oldSession,op)}catch(e){denied=e.message==='denied'}
    requireOk(denied);
   }
  },
  restart:()=>restart(),audit:()=>relay(null,{room},'audit'),block:()=>relay(null,{room},'block'),
  async handle(req,res){
   try{
    requireOk(req.method==='POST'&&req.headers.origin===origin&&req.headers.host===new URL(origin).host);
    let body='';req.setEncoding('utf8');
    for await(const c of req){body+=c;requireOk(body.length<96000)}
    const token=req.headers.authorization?.slice(7);
    const s=await identity(token,req.headers['x-device'],body,pin(),origin);
    requests++;bytes+=Buffer.byteLength(body);
    const out=await serve(s,JSON.parse(body),req,res);
    if(out!==undefined){
     const encoded=JSON.stringify(out);bytes+=Buffer.byteLength(encoded);
     res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(encoded);
    }
   }catch(e){console.log('relay rejection',e.name,e.cause?.code??'');if(!res.headersSent)res.writeHead(e.message==='unavailable'?503:403);res.end()}
  },
  store,metrics:()=>({requests,bytes,reads,writes,retries}),async close(){for(const set of streams.values())for(const res of set)res.end();release?.();await task}
 };
}
