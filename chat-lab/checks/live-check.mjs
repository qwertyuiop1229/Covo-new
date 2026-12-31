import {initializeApp} from 'firebase-admin/app';
import {privateRevoke} from '../auth-admin.mjs';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {instrumentCounters,instrumentLoadWorker,measureMixedLoad} from './mixed-load-check.mjs';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../package.json',import.meta.url))('miniflare');
const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const port=Number(process.env.COVO_TEST_LOAD_PORT??8795);
const endpoint='http://127.0.0.1:'+port;
const remote='https://covo-next-chat.astro-fray-server.workers.dev';
export const plugin={name:'local',setup(b){
 if(process.env.COVO_DESKTOP_CHECK==='1'){
  b.onLoad({filter:/WindowsDownload\.tsx$/},a=>({loader:'tsx',contents:readFileSync(a.path,'utf8').replace("publishedWindowsVersion: string = ''","publishedWindowsVersion: string = '0.1.0'")}));
 }
 b.onLoad({filter:/login-entry\.ts$/},()=>({contents:source('../admission/login-entry.ts')+`
 import {getAuth,GoogleAuthProvider,signInWithCredential,signInWithEmailAndPassword} from 'firebase/auth';
 globalThis.mockPassword=(email,password)=>signInWithEmailAndPassword(getAuth(),email,password);
 globalThis.mockGoogle=async email=>{await signInWithCredential(getAuth(),GoogleAuthProvider.credential(JSON.stringify({sub:email,email,email_verified:true})))};
`,loader:'ts',resolveDir:process.cwd()}));
 b.onLoad({filter:/[\\/]removal\.ts$/},()=>({contents:source('../full-app/removal.ts').replaceAll(":'/direct'",":'"+endpoint+"/direct'").replace("'/direct?via=alternate'","'"+endpoint+"/direct?via=alternate'").replace(/await (?:batch\.commit\(\)|store\.remove!\(u.uid\));/g,m=>m+"if(localStorage.cut==='"+(m.includes('batch')?'batch':'vault')+"'){localStorage.cut='stop';await new Promise(()=>{});}"),loader:'ts',resolveDir:process.cwd()}));
 b.onLoad({filter:/start\.ts$/},()=>({contents:source('../admission/start.ts').replaceAll('\r\n','\n').replace('await enter(u,keys,key,box,live,agreement,parent,directory,bindNext,transportEndpoint)',"await (location.hash==='#published-contract'?enter(u,keys,key,box,live,agreement,parent):enter(u,keys,key,box,live,agreement,parent,directory,bindNext,transportEndpoint))").replace(' if(!LOCAL){\n  const title',' if(true){\n  const title').replaceAll(remote,endpoint).replace('https://covo-talk.pages.dev/_chat/startup',endpoint+'/startup').replace("if(!response.ok)throw Error('access')","console.log('direct app',response.status);if(!response.ok)throw Error('access')").replace("}catch{\\n   if(live())","}catch(e){console.log('direct error',e.name);\\n   if(live())"),loader:'ts',resolveDir:process.cwd()}));
}};
export async function testLive(origin,pin,protectedUi){
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9097');
 const appAdmin=initializeApp({projectId:'demo-covo-40b'},'qa-session');
 const revoke=privateRevoke(appAdmin);
 let attempts=0,stopAttempts=0,admissionOffline=false,pendingGuild;
 assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
 const loadSecret=process.env.COVO_MIXED_LOAD_TEST==='1'?'load-'+crypto.randomUUID():null;
 const worker=source('live-worker.mjs').replaceAll('\r\n','\n').replace('https://covo-talk.web.app',origin)
 .replace('   const targets=new Map();',`   if(new URL(req.url).pathname==='/test-expire-channel'){
    const {uid,room}=await req.json();
    let expired=0;
    for(const ws of this.state.getWebSockets()){
     const session=ws.deserializeAttachment();
     if(session?.uid!==uid||session.room!==room)continue;
     ws.serializeAttachment({...session,until:0});
     expired++;
    }
    return Response.json(expired);
   }
   const targets=new Map();`)
 .replace("  const signals=env.SIGNALS.get(env.SIGNALS.idFromName('covo-next-chat-v1'));",m=>m+"\n  if(new URL(req.url).pathname==='/test-expire-channel')return signals.fetch(req);")
 .replace('   const notices=[];\n   const store=', '   let presenceMetrics;\n   const notices=[];\n   const store=')
 .replace('    const friends=await presenceAudience(store,s.uid);',`    const start=performance.now(),reads=store.reads;
    const friends=await presenceAudience(store,s.uid);
    presenceMetrics={reads:store.reads-reads,ms:performance.now()-start};`)
 .replace('    const roster={uid:s.uid,client:p.client,hidden:false,friends};',
   '    const roster={uid:s.uid,client:p.client,hidden:false,friends};\n    presenceMetrics.bytes=new TextEncoder().encode(JSON.stringify({roster})).length;')
 .replace('    result.guildView=await dispatch(', '    await env.TEST_GUILD_READY.fetch(\'https://test.internal/\');\n    result.guildView=await dispatch(')
 .replace('   return Response.json(result,{headers});\n  }catch(e){if(e.message?.includes(',`   return Response.json(result,{headers:presenceMetrics?{...headers,'X-Covo-Test-Presence':JSON.stringify(presenceMetrics)}:headers});
  }catch(e){if(e.message?.includes(`);
 const gate=source('../admission/gate.ts').replaceAll('covo-talk','demo-covo-40b').replace('https://demo-covo-40b.web.app',origin)
 .replace('https://identitytoolkit.googleapis.com','http://127.0.0.1:9097/identitytoolkit.googleapis.com')
 .replaceAll('https://firestore.googleapis.com','http://127.0.0.1:8793');
 const app=source('friends.mjs').replace("location.origin==='https://covo-talk.web.app'","true")
 .replace(remote,endpoint).replace(remote.replace('https:','wss:'),endpoint.replace('http:','ws:'));
 const dir=process.cwd()+'/../chat-lab';
 const code=(await build({stdin:{contents:app,resolveDir:dir},bundle:true,format:'esm',minify:true,write:false})).outputFiles[0].text;
 // Rebuild the pre-9X chat renderer from the two original source fragments.
 const published=process.env.COVO_PUBLIC_10I==='1'?source('../full-app/results/10l-previous.txt'):null;
 if(published){
  assert.equal((await import('node:crypto')).createHash('sha256').update(published).digest('hex'),'4ab1dd96e94c6bfb56a9b48a1e3e5e13f17ab28b21f00acc13c78bd61629986b');
  console.log('public renderer d53844b5');
 }
 const previous=published?published.replaceAll('https://covo-talk.web.app',origin).replaceAll(remote,endpoint).replaceAll(remote.replace('https:','wss:'),endpoint.replace('http:','ws:')):process.env.COVO_MIXED==='1'?(await build({stdin:{contents:app,resolveDir:dir},bundle:true,format:'esm',minify:true,write:false,plugins:[{name:'previous-chat',setup(b){
  b.onLoad({filter:/[\\/](guild|channel)-ui\.mjs$/},a=>{
   const text=readFileSync(a.path,'utf8').replaceAll('\r\n','\n');
   const old=text.replace(' let displayNames=new Map();\n','').replace('nickname:actor=>displayNames.get(actor),','').replace(/^  displayNames=new Map.*\n/m,'').replace('nickname=()=>undefined,','').replace('name:nickname(l.actor)||l.name,','');
   assert.notEqual(old,text);
   return {contents:old,loader:'js',resolveDir:dir};
  });
 }}]})).outputFiles[0].text:null;
 const measure=process.env.COVO_TRAFFIC_CHECK==='1'&&!loadSecret;
 const measuredGate=measure?`
 globalThis.gateCounts={get:0,other:0};
 const fetch=(url,options)=>{
  if(String(url).startsWith('http://127.0.0.1:8793/'))globalThis.gateCounts[(options?.method??'GET')==='GET'?'get':'other']++;
  return globalThis.fetch(url,options);
 };
 `+gate:gate;
 const localWorker=measure?instrumentCounters(worker).replace('worker:workerLoad,durable:', 'gate:globalThis.gateCounts,worker:workerLoad,durable:'):worker;
 const measured=measure&&process.env.COVO_SQL_TRACE?localWorker.replace('reads:0,writes:0,statements:0','tables:{},reads:0,writes:0,statements:0'):localWorker;
 const script=(await build({stdin:{contents:loadSecret?instrumentLoadWorker(worker,loadSecret):measured,resolveDir:dir},bundle:true,format:'esm',write:false,plugins:[{name:'local',setup(b){
  b.onLoad({filter:/gate\.ts$/},()=>({contents:measuredGate,loader:'ts',resolveDir:process.cwd()}));
  b.onResolve({filter:/private\.generated\.txt$/},()=>({path:dir+'/private.generated.txt'}));
  b.onLoad({filter:/private\.generated\.txt$/},()=>({contents:code,loader:'text'}));
  b.onLoad({filter:/ui\.generated\.json$/},()=>({contents:JSON.stringify(protectedUi??{}),loader:'json'}));
  b.onResolve({filter:/ui\.generated\.json$/},a=>({path:dir+'/ui.generated.json'}));
 }}]})).outputFiles[0].text;
 const mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port,cf:false,modules:true,script,compatibilityDate:'2026-01-01',
  serviceBindings:{TEST_GUILD_READY:async()=>{
   const hold=pendingGuild;
   if(hold){pendingGuild=undefined;hold.entered.resolve();await hold.done.promise}
   return new Response(null,{status:204});
  },NEXT_AUTH_ADMIN:async req=>{
   if(admissionOffline&&req.url.endsWith('/admission'))return new Response(null,{status:503});
   if(process.env.COVO_K_INTERRUPT&&req.url.endsWith('/stopDevice')&&++stopAttempts===1){
    await revoke(req);return new Response(null,{status:503});
   }
   return req.url.endsWith("/revoke")&&++attempts===1?new Response(null,{status:503}):revoke(req)}},bindings:{CHANNEL_STREAM:"test",PUBLIC_KEY:pin,FIREBASE_WEB_KEY:'demo-key'},kvNamespaces:['CHANNEL_MEDIA'],kvPersist:false,d1Databases:['DIRECT'],durableObjects:{SIGNALS:{className:'DirectSignals',useSQLite:true}}}));
 const db=await mf.getD1Database('DIRECT');
 const schema=(source('direct.sql')+'\n'+source('direct-freeze.sql')+'\n'+source('direct-history.sql')+'\n'+source('direct-archive.sql')+'\n'+source('guild.sql')+'\n'+source('profile-details.sql')+'\n'+source('profile-notes.sql')+'\n'+source('channel.sql')+'\n'+source('channel-retention.sql')+'\n'+source('channel-replies.sql')+'\n'+source('channel-activity.sql')+'\n'+source('reaction-mask.sql')+'\n'+source('channel-receipt-version.sql')+'\n'+source('channel-receipt-dedup.sql')+'\n'+source('channel-receipt-delta.sql')+'\n'+source('channel-files.sql')+'\n'+source('channel-mls.sql')+'\n'+source('dm-retention.sql')).replace(/^--.*$/gm,'');
 await db.batch(schema.split(/;\s*(?=ALTER |CREATE |DROP |INSERT INTO policy|$)/).filter(q=>q.trim()).map(q=>db.prepare(q)));
 const traffic=measure?async()=>{
  const response=await mf.dispatchFetch(endpoint+'/test-load-metrics',{headers:{Origin:origin}});
  assert.ok(response.ok);
  const {worker:w,durable:d,gate}=await response.json();
  return {rowsRead:w.reads+d.reads,rowsWritten:w.writes+d.writes,statements:w.statements+d.statements,
   gateGet:gate.get,gateOther:gate.other,ws:d.webSocketMessages,worker:w.requests,
   ...(w.tables?{tables:[w.tables,d.tables]}:{})};
 }:undefined;
 return {previous,traffic,mixedLoad:loadSecret?browser=>measureMixedLoad({db,secret:loadSecret,metrics:async()=>{
   const response=await mf.dispatchFetch(endpoint+'/test-load-metrics',{headers:{Origin:origin}});
   return response.json();
  },send:async(token,body)=>{
   const response=await mf.dispatchFetch(endpoint+'/direct',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+token,'X-Device':'fixture'},body:JSON.stringify(body)});
   return response.ok?response.json():{error:'access',status:response.status};
  },watch:async(token,client,record)=>{
   const {webSocket:ws}=await mf.dispatchFetch(endpoint+'/watch',{headers:{Origin:origin,Upgrade:'websocket'}});
   const ready=Promise.withResolvers();
   ws.accept();
   ws.addEventListener('message',event=>{const value=JSON.parse(event.data);if(value===null)ready.resolve();else record(value)});
   ws.addEventListener('close',event=>ready.reject(Error('Fixture watch closed '+event.code)),{once:true});
   ws.send(JSON.stringify({token,proof:'fixture',body:JSON.stringify({op:'watch',client,push:true,social:true,receiptBatch:true,coalesceReauth:true,presenceLease:true,presenceHistory:true})}));
   const timer=setTimeout(()=>ready.reject(Error('Fixture watch did not become ready')),6000);
   try{await ready.promise}catch(error){ws.close();throw error}finally{clearTimeout(timer)}
   ws.send('presence:online');
   return ws;
  }},browser):undefined,expireChannel:async (uid,room)=>{
  const response=await mf.dispatchFetch(endpoint+'/test-expire-channel',{method:'POST',headers:{Origin:origin},body:JSON.stringify({uid,room})});
  assert.equal(response.status,200);
  assert.ok(await response.json()>0,'No active channel subscription to expire');
 },holdGuildResume:()=>{
  assert.equal(pendingGuild,undefined);
  const hold=pendingGuild={entered:Promise.withResolvers(),done:Promise.withResolvers()};
  return {entered:hold.entered.promise,release(){
   if(pendingGuild===hold)pendingGuild=undefined;
   hold.done.resolve();
  }};
 },setAdmissionOffline:value=>{admissionOffline=value},checkRotation:async uid=>{
  const store=(await import('firebase-admin/firestore')).getFirestore(appAdmin);
  const ref=store.doc('keyRecovery/'+uid);
  const {device,backup}= (await ref.get()).data();
  const send=(previous,b)=>revoke(new Request('https://auth.internal/backup',{method:'POST',body:JSON.stringify({uid,device,backup:b,previous})}));
  assert.equal((await send(null,backup)).status,204);
  const old=backup.id;
  const writes=await Promise.allSettled(['a','b'].map(id=>send(old,{...backup,id})));
  assert.equal(writes.filter(x=>x.value?.ok).length,1);
  const active=(await ref.get()).data().backup.id;
  assert.ok(active==='a'||active==='b');
  assert.equal((await send(old,{...backup,id:active})).status,204);
  await assert.rejects(send(null,backup));
  assert.equal((await ref.get()).data().backup.id,active);
  console.log('rotation replay and concurrent update passed');
 },paused:async()=> (await (await import('firebase-admin/firestore')).getFirestore(appAdmin).doc('serviceState/admission').get()).data()?.paused,checkRevoked:async email=>{
  const {getAuth}=await import('firebase-admin/auth');
  const record=await getAuth(appAdmin).getUserByEmail(email);
  const cutoff=await db.prepare('SELECT cutoff FROM users WHERE uid=?').bind(record.uid).first('cutoff');
  assert.ok(cutoff>0&&Date.parse(record.tokensValidAfterTime)>=cutoff*1000);
  assert.equal(attempts,2);console.log('Firebase refresh cutoff confirmed after 503');
 },close:()=>mf.dispose(),db,media:await mf.getKVNamespace('CHANNEL_MEDIA')};
}
