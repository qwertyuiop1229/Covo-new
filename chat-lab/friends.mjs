import {rewrapPage} from './channel-crypto.mjs';
import {recordDmPost} from '../src/utils/recentDm.ts';
import {pausedOperation} from '../src/types/serviceOperations.ts';
import {desktopDelivery,desktopRouting,noticeLedger,desktopPrefs,noticeTag} from './desktop-notices.mjs';
import {unpackReceiptFrame} from './channel-push.mjs';
import {guildIconTag} from './guild-icons.mjs';
import {retryFinish} from '../admission/retry-finish.ts';
import {decodeSecureMessageAction} from '../src/utils/secureMessageActions.ts';
import {roomCode} from '../full-app/history-key.ts';
import {openPost} from './channel-crypto.mjs';
import {downloadFor,sender,attachmentPicker,attachmentView,upload,attachmentPending,uploadingAttachment} from './channel-file-ui.mjs';
import {fileInfo,label} from './media-file.mjs';
import {guildUI} from './guild-ui.mjs';
import {archiveFor} from './direct-archive.mjs';
import {sealHistory,openHistory} from './direct-history.mjs';
import {openDB} from 'idb';
import {encode,decode} from '../src/crypto/deviceKeys.ts';
import {newMlsPackage,newMlsGroup,readMlsPackage,commitMlsChange,nextMlsRoster,acceptMlsWelcome,encryptMlsMessage,receiveMlsEvent} from '../src/crypto/mlsGroup.ts';
import {prove} from '../admission/device-proof.ts';
import {signedBytes} from './store.mjs';
import {dmPresenceAge,localStatus,presenceMaxAge,presencePulse,awayAfter,offlineAfter} from './presence.mjs';
import {queueWatchRefresh} from './watch-refresh.mjs';
const text=new TextEncoder(),alg={name:'ECDSA',hash:'SHA-256'};
const bytes=x=>text.encode(JSON.stringify(x));
const check=value=>{if(!value)throw Error('changed')};
const db=openDB('covo-next-direct',1,{upgrade(d){d.createObjectStore('local')}});
export async function vault(scope){
 const d=await db,k='key/'+scope;
 let key=await d.get('local',k);
 if(!key){
  key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  await d.add('local',key,k);
 }
 const params=(room,iv)=>({name:'AES-GCM',iv,additionalData:bytes([scope,room])});
 return {
  async get(room){
   const record=await d.get('local',scope+room);
   if(!record)return null;
   return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(params(room,record.iv),key,record.data)));
  },
  async cachedChannels(){
   const result=new Set();
   for(const k of await d.getAllKeys('local',IDBKeyRange.bound(scope,scope+'\uffff'))){
    const name=k.slice(scope.length);
    let room=name.replace(/^(?:mls-pool|mls-upload|outgoing|parts\/outgoing)\//,'');
    if(name.startsWith('channel-mls/')){
     try{const group=JSON.parse(name.slice('channel-mls/'.length));if(group[0]==='Covo channel MLS v1')room=group[1]}catch{continue}
    }
    const dm=name.replace(/^(history|parts|outgoing)\//,'');
    if(/^dm\/multi\/[a-f0-9-]{36}$/.test(dm))result.add(dm);
    if(room!==name&&/^(srv|chn)\/[a-f0-9-]{36}$/.test(room))result.add(room);
   }
   return [...result];
  },
  async forgetDM(rooms){
   if(!rooms.length)return;
   const tx=d.transaction('local','readwrite');
   for(const room of rooms)if(/^dm\/multi\/[a-f0-9-]{36}$/.test(room)){
    for(const k of ['','history/','parts/','outgoing/'])tx.store.delete(scope+k+room);
   }
   await tx.done;
  },
  async forgetChannel(room,device){
   if(!/^(?:srv|chn)\/[0-9a-f-]{36}$/.test(room))return;
   await navigator.locks.request('covo-next-mls/'+JSON.stringify([room,device]),async()=>{
    const tx=d.transaction('local','readwrite',{durability:'strict'});
    const prefix=scope+'channel-mls/'+JSON.stringify(['Covo channel MLS v1',room]).slice(0,-1)+',';
    await Promise.all([tx.store.delete(IDBKeyRange.bound(prefix,prefix+'\uffff')),
     ...['mls-pool/','mls-upload/','outgoing/','parts/outgoing/'].map(path=>tx.store.delete(scope+path+room)),tx.done]);
   });
  },
  async parts(room){return d.get('local',scope+'parts/'+room)},
  async save(room,state,chunks){
   const iv=crypto.getRandomValues(new Uint8Array(12));
   const data=await crypto.subtle.encrypt(params(room,iv),key,bytes(state));
   const tx=d.transaction('local','readwrite',{durability:'strict'});
   if(chunks===null)await tx.store.delete(scope+'parts/'+room);
   else if(chunks)await tx.store.put(chunks,scope+'parts/'+room);
   await tx.store.put({iv,data},scope+room);await tx.done;
  }
 };
}
export async function enter(user,keys,key,box,live,agreement,parent,directory,bindNext,endpoint){
 const client=crypto.randomUUID();
 const host=window.__COVO_DESKTOP__;
 const desktop=host?.version===1&&typeof host.notify==='function';
 const uid=user.uid,device=keys.deviceId,scope=JSON.stringify([uid,device]);
 const local=await navigator.locks.request(scope,()=>vault(scope));
 const sign=async data=>encode(await crypto.subtle.sign(alg,key,data));
 const binding=(room,from,to,data)=>bytes(['direct-v1',room,from,to,data]);
 async function verify(peer,data,sig){
  const pub=await crypto.subtle.importKey('spki',decode(peer.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  check(await crypto.subtle.verify(alg,pub,decode(sig),binding(peer.room,peer.uid,uid,data)));
 }
 let socket;
 let lastActivity=Date.now(),presenceTimer,sentStatus,sentAt=0,localPresence;
 const updatePresence=(hidden=false)=>{
  clearTimeout(presenceTimer);
  const now=Date.now(),status=localStatus(lastActivity,now,hidden||document.hidden||!document.hasFocus());
  if(status!==localPresence){localPresence=status;window.dispatchEvent(new CustomEvent('next-local-presence',{detail:{uid,status}}))}
  if(!stream?.ready||socket?.readyState!==WebSocket.OPEN)return;
  if(status!==sentStatus||status!=='offline'&&now-sentAt>=presencePulse){
   socket.send('presence:'+status+(status==='offline'?'':':'+Math.max(0,Math.floor((now-lastActivity)/1000))));
   sentStatus=status;sentAt=now;
  }
  if(status==='offline')return;
  const changeAt=lastActivity+(status==='online'?awayAfter:offlineAfter);
  presenceTimer=setTimeout(updatePresence,Math.max(1,Math.min(changeAt,sentAt+presencePulse)-now));
 };
 const activity=event=>{
  if(!event.isTrusted||document.hidden||!document.hasFocus())return;
  const now=Date.now();
  if(now-lastActivity<1000)return;
  lastActivity=now;updatePresence();
 };
 let checkDmReceipt=()=>{};
 const syncFocus=()=>{
  if(!document.hidden&&document.hasFocus()&&localPresence==='offline')lastActivity=Date.now();
  if(stream?.ready&&socket?.readyState===WebSocket.OPEN)socket.send(!document.hidden&&document.hasFocus()?'foreground':'background');
  updatePresence();
  if(!document.hidden&&document.hasFocus()){
   if(servers.active)servers.resumeReceipts();
   else checkDmReceipt();
  }
 };
 const guildProfiles=new Map();
 const iconTags=new WeakMap();
 function isPaused(op,fields={}){
  const policy=me?.serviceStatus;
  if(!policy||policy.maintenanceUntil&&policy.maintenanceUntil<=(policy.serverNow??Date.now())+performance.now()-policyReceived)return false;
  return pausedOperation(policy.maintenance,op,fields.cmd,fields.event?.kind,fields.forumTopic,fields.data,fields.action);
 }
 // Reuse encrypted payloads only. A new authorized response still supplies
 // membership, signed identities, visible rows, reactions and receipts.
 const windowsByRoom=new Map();
 async function call(op,fields={},signal,binary,fullPage=false){
  const directHistory=op==='channel'&&fields.cmd==='history';
  const query=directHistory?fields:op==='guild'&&fields.cmd==='show'?fields.history:null;
  const cacheRoom=query&&!query.after&&!query.before&&!query.overview&&!query.around?query.room:null;
  const known=!fullPage&&cacheRoom?windowsByRoom.get(cacheRoom):null;
  if(known?.size){
   const compact={...query,cachedSeq:[...known.keys()]};
   fields=directHistory?compact:{...fields,history:compact};
  }
  if(isPaused(op,fields)){
   if(op==='typing')return {ok:true};
   if(!(op==='file'&&fields.cmd==='get'&&fields.availability))
    window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message:'この機能はメンテナンス中です。終了後にお試しください。'}}));
   throw Error('limited');
  }
  if(fields.typing&&isPaused('typing'))fields={...fields,typing:false};
  const activeGuild=op==='list'?fields.activeGuild:undefined;
  const guildRoom=activeGuild?.room??fields.room;
  const withProfiles=activeGuild||op==='guild'&&(fields.cmd==='show'||fields.view);
  const cachedProfiles=withProfiles?{...me?.profiles,...guildProfiles.get(guildRoom)}:undefined;
  if(cachedProfiles){
   const profileVersions=Object.fromEntries(Object.entries(cachedProfiles).slice(-300).map(([id,p])=>[id,p.version]));
   fields=activeGuild?{...fields,activeGuild:{...activeGuild,profileVersions}}:{...fields,profileVersions};
  }
  const index=op==='list'&&fields.directory||op==='guild'&&fields.cmd==='index';
  const show=op==='guild'&&fields.cmd==='show';
  const icons=new Map();
  if(index||show||activeGuild){
   const eligible=(guilds??[]).filter(item=>item.icon&&(index||item.room===guildRoom));
   const known=eligible.slice(0,64);
   const selected=activeGuild&&eligible.find(item=>item.room===guildRoom);
   if(selected&&!known.includes(selected))known[known.length-1]=selected;
   const tags=await Promise.all(known.map(item=>{
    const icon=item.icon;
    let cached=iconTags.get(item);
    if(cached?.icon!==icon){
     cached={icon,tag:guildIconTag(icon)};
     iconTags.set(item,cached);
    }
    icons.set(item.room,icon);
    return cached.tag;
   }));
   if(tags.length&&(index||show))fields=show?{...fields,iconTag:tags[0]}:{...fields,iconTags:Object.fromEntries(known.map((item,i)=>[item.room,tags[i]]))};
   if(selected)fields.activeGuild.iconTag=tags[known.indexOf(selected)];
  }
  const token=await user.getIdToken(),body=JSON.stringify({op,...fields,...(['channel','watch','list','pull','dmAction','send','guild','typing'].includes(op)&&parent?{certificate:{keys:parent.keys,status:parent.status,email:parent.email,provider:parent.provider,signature:parent.signature,created:{seconds:parent.created.seconds,nanoseconds:parent.created.nanoseconds}}}:{})});
  const proof=await prove(key,JSON.stringify(['friends-v1',token,body]));
  const production=location.origin==='https://covo-talk.web.app';
  // Token refresh and signing can finish after the tab was closed or locked.
  if(signal?.aborted||!live())throw Error('channelChanged');
  if(production&&op==='watch'&&signal){
   const watch=endpoint?endpoint.replace(/^http/,'ws').replace(/\/direct$/,'/watch'):'wss://covo-next-chat.astro-fray-server.workers.dev/watch';
   const ws=socket=new WebSocket(watch);
   return new ReadableStream({
    start(controller){
     const timeout=setTimeout(()=>ws.close(),15000);
     signal.addEventListener('abort',()=>ws.close(),{once:true});
     ws.onopen=()=>signal.aborted||!live()?ws.close():ws.send(JSON.stringify({token,proof,body}));
     ws.onmessage=e=>{clearTimeout(timeout);controller.enqueue(text.encode(e.data+'\n'))};
     ws.onclose=e=>{clearTimeout(timeout);if(e.code===4004&&live()&&!signal.aborted&&user.auth.currentUser===user)void user.auth.signOut();if(e.code===4003&&live()&&!signal.aborted)void run(async()=>{throw Error('access')});controller.close()};
    }
   }).getReader();
  }
  const r=await fetch(endpoint??(production?'https://covo-next-chat.astro-fray-server.workers.dev/direct':'/direct'),{method:'POST',body:binary??body,signal:signal??AbortSignal.timeout(op==='file'?90000:15000),
   headers:{Authorization:'Bearer '+token,'X-Device':proof,...(binary?{'X-File':body}:{})},cache:'no-store',redirect:'error'});
  if(r.status===503){
   const denied=await r.json().catch(()=>null);
   if(denied?.service?.maintenance.all){applyService(denied.service);throw Error('channelChanged')}
   if(denied?.error==='limited')throw Error('limited');
  }
  if(op==='file'&&r.status===429)throw Error('media-limit');
  if(op==='stopDevice'&&r.status>=500)throw Error('temporary');
  // Self-removal can disconnect this session before its signed request returns.
  // Accept only the acknowledgement, never data for a disposed session.
  if(op==='stopDevice'&&fields.old===device&&r.ok)return {ok:(await r.json()).ok===true};
  if(r.status===401&&live()&&user.auth.currentUser===user){await user.auth.signOut();throw Error('channelChanged')}
  if(r.status===403)throw Error('access');check(live()&&r.ok);
  if(op==='watch')return r.body.getReader();
  if(op==='file'&&fields.cmd==='get'){
   if(r.headers.get('Content-Type')?.includes('application/json')){
    const denied=await r.json();
    if(denied.service)applyService(denied.service);
    throw Error('limited');
   }
   if(r.status===202)throw Error('attachment-pending');
   if(r.status===204)return null;
   return r.arrayBuffer();
  }
  const result=await r.json();
  const page=cacheRoom&&(directHistory?result.page:result.history?.page);
  if(Array.isArray(page)&&live()){
   const latest=new Map();
   let remaining=128*1024;
   for(const row of page){
    if(row.reuse){
     const cached=known?.get(row.seq);
     if(!cached||cached.id!==row.id||cached.sig!==row.sig){
      if(fullPage)throw Error('channelChanged');
      return call(op,directHistory?query:{...fields,history:query},signal,binary,true);
     }
     row.body=cached.body;row.box=cached.box;
     delete row.reuse;
    }
    if(!row.body||!row.box||!row.sig||latest.size>=30)continue;
    remaining-=row.body.length+row.box.length+row.sig.length+row.id.length;
    if(remaining<0)continue;
    latest.set(row.seq,{id:row.id,sig:row.sig,body:row.body,box:row.box});
   }
   windowsByRoom.delete(cacheRoom);
   if(latest.size)windowsByRoom.set(cacheRoom,latest);
   if(windowsByRoom.size>16)windowsByRoom.delete(windowsByRoom.keys().next().value);
  }
  const view=result.view??result;
  if(icons.size){
   // Only decorate authorized rows sent by the server. A removed icon is an empty string.
   const rows=show?[view]:op==='list'?view.guilds:view.rows;
   for(const row of rows??[]){
    const icon=icons.get(show?guildRoom:row.room);
    if(row.icon===null&&icon)row.icon=icon;
   }
   if(result.guildView?.icon===null&&icons.has(guildRoom))result.guildView.icon=icons.get(guildRoom);
  }
  const profileView=activeGuild?result.guildView:view;
  if(withProfiles&&Array.isArray(profileView?.profiles)){
   const profiles=Object.fromEntries(profileView.profiles.flatMap(row=>{
    const cached=cachedProfiles[row.uid];
    return row.profile?[[row.uid,{version:row.version,value:JSON.parse(row.profile)}]]:
     cached?.version===row.version?[[row.uid,cached]]:[];
   }));
   profileView.profiles=profiles;
   const guild=result.room??guildRoom;
   if(guild){
    guildProfiles.delete(guild);
    guildProfiles.set(guild,profiles);
    if(guildProfiles.size>3)guildProfiles.delete(guildProfiles.keys().next().value);
   }
  }
  if(result.error==='maintenance'&&result.service?.maintenance.all){applyService(result.service);throw Error('channelChanged')}
  if(result.error==='limited'){if(result.service)applyService(result.service);throw Error('limited')}
  if(result.error&&op!=='guild'&&op!=='channel')throw Error(result.error);
  return result;
 }
 const unbind=bindNext?.(async(op,data,signal)=>{
  check(live());
  if(op==='stopDevice')return retryFinish(()=>live()&&user.auth.currentUser===user,()=>call(op,{old:data.old}));
  if(op==='logoutDevice')return call(op,{old:data.old});
  if(op==='keyBackup')return call(op,{backup:data.backup,previous:data.previous});
  if(op==='revoke')return call(op,{});
  if(op==='profileInvite')return call('guild',{cmd:'invite',room:data.room,rev:data.rev,target:data.peer,client},signal);
  if(op==='syncHistory'){
   const result=await call('channel',{cmd:'syncHistory',client},signal);
   for(const target of result.targets??[])prepareChannels(target);
   // A completed transfer can predate our watch connection. Recheck the active
   // channel from its latest window, even when no envelopes remain to copy.
   if(result.targets&&live()){
    servers.invalidateOverview();invalidatePreview();
    if(servers.active)await servers.restoreHistory();
   }
   return result;
  }
  if(op==='palette')return call(op,{data,client},signal);
  if(op==='serverOrder'){
   const result=await call(op,{data,client});
   me.serverOrder=result.order;
   home?.show({...me,guilds:guilds??[]},servers.room??current,false,servers.active&&!servers.room);
   return result;
  }
  if(op==='rename'||op==='moveFolder'){
   const r=await call(op,{data,client});
   await refresh();return r;
  }
  if(op==='inbox'){
   const result=await call(op,{data,client});
   for(const row of result.rows??[]){
    check(live());
    try{row.text=label(await openPost(row.room,row,keys,agreement))}catch{row.text=null}
   }
   check(live());return result;
  }
  if(op==='previewSharedInvite')return call('guild',{cmd:'sharePreview',code:data.code,client});
  if(op==='guildLinks')return call('guild',{cmd:'shareList',room:data.room,client},signal);
  if(op==='guildAudit')return call('guild',{cmd:'audit',room:data.room,client});
  if(op==='joinInvite'){
   let result=await call('guild',{cmd:'joinShared',code:data.code,client,view:true});
   if(result.error){
    const index=await call('guild',{cmd:'index',client});
    const invite=index.rows.find(x=>x.ticket===data.code);
    if(!invite)throw Error('invite');
    result=await call('guild',{cmd:'join',room:invite.room,ticket:invite.ticket,client,view:true});
   }
   if(!result.room)throw Error('invite');
   current=roomShown=null;dirty=true;chat.replaceChildren();
   void servers.open(me,result.room,true,result.view?.error?undefined:result.view).catch(error=>{
    if(live())console.error('Could not open the joined server',error);
   });
   return {room:result.room};
  }
  if(desktop&&op==='readServer'){
   const result=await call(op,{data,client},signal);
   if(Array.isArray(result?.rows))void ledger.read(result.rows).catch(()=>{});
   return result;
  }
  return call(op,{data,client},signal);
 },uid);
 async function invite(name){
  if(isPaused('invite'))throw Error('limited');
  const room='dm/multi/'+crypto.randomUUID(),pack=await newMlsPackage(uid,device);
  const offer={join:pack.join,sig:await sign(binding(room,uid,name,pack.join))};
  await local.save(room,{pack});
  await call('invite',{room,name,offer});
 }
 async function accept(peer){
  if(isPaused('accept'))throw Error('limited');
  const {room}=peer,{offer,welcome:existing}=await call('handshake',{room});
  check(!existing);
  const pub=await crypto.subtle.importKey('spki',decode(peer.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  check(await crypto.subtle.verify(alg,pub,decode(offer.sig),binding(room,peer.uid,me.name,offer.join)));
  const join=readMlsPackage(offer.join.keyPackage,{uid:peer.uid,device:peer.device,packageId:offer.join.packageId});
  const creator=await newMlsPackage(uid,device),{keyPackage,...founder}=creator.join;
  const group={epoch:0,revision:0,seq:0,roster:[founder],joins:[join],removals:[],bans:[],closed:false};
  const id=crypto.randomUUID(),result=await commitMlsChange(room,await newMlsGroup(room,creator),group,id);
  const event={id,seq:1,epoch:1,author:uid,kind:'commit',wire:result.wire,roster:nextMlsRoster(group),welcome:result.welcome};
  const welcome={event,sig:await sign(binding(room,uid,peer.uid,event))};
  await local.save(room,{createdHere:true,state:result.state,roster:event.roster,after:0,lines:[],pub:peer.pub});
  await call('accept',{room,welcome});
  current=room;
 }
 const archive=archiveFor(local,call,uid);
 async function recoverLines(room){
  if(await local.get('history/'+room))return archive.restore(room);
  const key=await (await db).get('local',scope+'history-key');
  if(!key)return [];
  try{return await archive.restore(room,await roomCode(key,uid,room),true)}
  catch(e){if(e.message==='code')return [];throw e}
 }
 const combine=(earlier,later)=>{
  const existing=new Set(later.map(l=>l.id));
  return [...earlier.filter(l=>!existing.has(l.id)),...later];
 };
 async function sync(peer,message,retry,idOverride,background=false){
  const {room}=peer;
  let s=await local.get(room);
  if((me.child||me.replaced&&!s?.pack)&&!s?.state){
   if(!s){
    s={joining:await newMlsPackage(uid,device)};
    await local.save(room,s);
   }
   const grant=await call('join',{room,client,version:2,join:s.joining.join,...(background?{prepareDevice:true}:{})});
   if(grant.waiting)return background?{waiting:true}:{waiting:true,lines:await recoverLines(room)};
   const e=grant.event;
   check([uid,peer.uid].includes(e.author)&&e.roster.at(-1).device===device&&e.roster.at(-1).uid===uid);
   const transferred=await openHistory(room,device,e.id,grant.history,uid,{privateKey:agreement,publicKey:await crypto.subtle.importKey("spki",decode(keys.agreementPublicKey),{name:"ECDH",namedCurve:"P-256"},true,[])},grant.source);
   const lines=combine(await recoverLines(room),transferred);
   s={state:await acceptMlsWelcome(room,s.joining,e),epoch:e.epoch,after:grant.cut,roster:e.roster,lines,pub:peer.pub,receipt:!!transferred.length};
   await local.save(room,s);
  }
  check(s);
  if(s.pack){
   const {welcome}=await call('handshake',{room}),e=welcome.event;
   await verify(peer,e,welcome.sig);
   check(e.author===peer.uid&&e.roster.length===2&&e.roster[0].uid===peer.uid&&e.roster[0].device===peer.device&&e.roster[1].uid===uid&&e.roster[1].device===device);
   s={createdHere:true,state:await acceptMlsWelcome(room,s.pack,e),roster:e.roster,after:0,lines:[],pub:peer.pub};
   await local.save(room,s);
  }
  if(s.pub!==peer.pub){
   // Only accept an authenticated key transition after verifying the previous
   // trusted key against its revoked D1 entry. MLS still authenticates commits.
   const change=await call('peerTransition',{room,previous:s.pub,current:peer.pub});
   check(change?.ok);
   s.pub=peer.pub;await local.save(room,s);
  }
  s.epoch??=1;
  let firstPage=true;
  async function pull(){
   let contestedEpoch;
   for(;;){
    const checkpoint=[s.after,s.epoch];
    const times=firstPage&&!background?(s.lines??[]).filter(line=>line.posted===undefined).slice(-200).map(line=>line.id):[];
    const page=await call('pull',{room,...(times.length?{times}:{}),version:2,rc:1,multi:true,prepareDevices:true,preparePeer:!background,after:s.after,epoch:s.epoch,resume:!background&&roomShown!==room&&firstPage});
    firstPage=false;
    s.pins=page.pins??[];s.reactions=page.reactions??[];
    s.reads=page.rc?[{uid,seq:page.rc[0]},{uid:peer.uid,seq:page.rc[1]}]:page.reads??[];
    if(page.times){
     const found=new Map(page.times.map(item=>[item.id,item.posted]));
     const requested=new Set(times);
     for(const line of s.lines??[])if(requested.has(line.id))line.posted=found.get(line.id)??null;
    }
    const rows=page.events;
    const advance=async()=>{
     while(page.updates.length&&page.updates[0].cut===s.after){
      const {event:e}=page.updates.shift();
      check(e.epoch===s.epoch+1);
      if(s.rotation?.steps.at(-1).id===e.id){
       s.state=s.rotation.state;delete s.rotation;
      }else if(!s.rotation?.steps.some(step=>step.id===e.id)){
       s.state=(await receiveMlsEvent(room,s.state,s.roster,e)).state;
       delete s.rotation;
      }
      s.epoch=e.epoch;s.roster=e.roster;
     }
    };
    await advance();
    for(const e of rows){
     if(e.epoch>s.epoch)break;
     check(e.seq===s.after+1);
     if(e.kind==='remove'||(e.kind==='post'&&!e.wire)){
      s.lines=s.lines.filter(l=>l.id!==(e.kind==='remove'?e.target:e.id));
      if(e.id===s.pending?.event.id)delete s.pending;
      s.after=e.seq;await advance();continue;
     }
     check(e.kind==='post');
     let body;
     if(e.actor===uid&&JSON.parse(e.wire).device===device){
      check(e.id===s.pending?.event.id&&e.wire===s.pending.event.wire);
      body=s.pending.body;delete s.pending;
     }else{
      const packet=JSON.parse(e.wire);
      check([peer.uid,uid].includes(e.actor));
      let r;
      try{r=await receiveMlsEvent(room,s.state,s.roster,{...e,wire:packet.mls,authorDevice:packet.device,kind:"message",author:e.actor});}
      catch{throw Error("decrypt-failed")}

      s.state=r.state;body=r.line.text;
     }
     s.lines.push({mine:e.actor===uid,body,id:e.id,seq:e.seq,posted:e.posted});s.after=e.seq;await advance();
    }
    if(checkpoint[0]!==s.after||checkpoint[1]!==s.epoch||page.times)await local.save(room,s);
    if(rows.length===50||s.epoch<page.epoch){check(checkpoint[0]!==s.after||checkpoint[1]!==s.epoch);continue;}
    if(page.add||page.removed?.length){
     if(contestedEpoch===s.epoch)return false;
     const pack=page.add;
     if(pack)check([uid,peer.uid].includes(pack.uid)&&pack.device!==device);
     let state=s.state,roster=s.roster;
     const steps=[],retired=page.removed??[];
     check(!retired.includes(uid+':'+device));
     for(const remove of [...(retired.length?[true]:[]),...(pack?[false]:[])]){
      const epoch=s.epoch+steps.length,id=crypto.randomUUID();
      const group={epoch,revision:0,seq:s.after,roster,joins:remove?[]:[pack],removals:remove?retired:[],bans:[],closed:false};
      const result=await commitMlsChange(room,state,group,id);
      state=result.state;roster=nextMlsRoster(group);
      steps.push({id,epoch:epoch+1,author:uid,authorDevice:device,kind:'commit',wire:result.wire,roster,welcome:result.welcome});
     }
     s.rotation={steps,state};await local.save(room,s);
     const history=pack?await sealHistory(room,{device:pack.device,agreement:page.agreement},steps.at(-1).id,s.lines,uid,peer.uid,sign):[];
     const answer=await call('rotate',{room,prepareDevices:true,preparePeer:!background,from:s.epoch,cut:s.after,steps,client,recipient:pack?.device,history});
     if(answer.committed)continue;
     // A peer can finish the same device change between pull and rotate.
     // Reconcile once before replacing the composer. Never replay a send.
     if(answer.waiting&&contestedEpoch===undefined){
      contestedEpoch=s.epoch;
      continue;
     }
     return false;
    }
    if(page.frozen)return false;
    return true;
   }
  }
  if(!await pull())return {waiting:true};
  if(s.receipt){
   await call('restored',{room});delete s.receipt;await local.save(room,s);
  }
  if(s.pending&&s.pending.event.epoch!==s.epoch){
   if(retry){message=s.pending.body;delete s.pending}
  }
  if(message){
   if(isPaused('send',{event:{kind:'post'}}))throw Error('limited');
   check(!s.pending);
   const id=idOverride??crypto.randomUUID(),group={epoch:s.epoch,roster:s.roster,joins:[],removals:[],closed:false};
   const enc=await encryptMlsMessage(room,s.state,group,id,uid,message);
   const action=decodeSecureMessageAction(message);
   const event={room,id,kind:'post',epoch:s.epoch,target:action?.type==='reply'?action.target:'',wire:JSON.stringify({device,mls:enc.wire})};
   s.state=enc.state;s.pending={event,body:message};
   await local.save(room,s);
  }
  if((message||retry)&&s.pending){
   const {event}=s.pending;
   const at=(await user.getIdTokenResult()).claims.auth_time;
   const sig=await sign(signedBytes({uid,device,at},event));
   await call('send',{client,room,event:{...event,sig}});
   if(!await pull())return {waiting:true};
  }
  if(!background&&!me.child)try{
   if((!me.replaced||s.createdHere)&&!await local.get('history/'+room)){
    const key=await (await db).get('local',scope+'history-key');
    if(key)await local.save('history/'+room,{code:await roomCode(key,uid,room),saved:[],lines:[]});
   }
   await archive.save(room,peer.uid,s.lines)
  }catch(e){
   if(e.message==='access')throw e;
   hint.textContent='履歴の保存が止まりました。次にこの会話を開いたときに再開します。';
  }
  recordDmPost(uid,room,s.lines?.at(-1)?.posted);
  return s;
 }
 const preparing=new Map(),requested=new Set();
 let preparationRunning=false;
 function prepareConversations(rooms,newDevice=false){
  for(const room of rooms)preparing.set(room,(preparing.get(room)??true)&&newDevice);
  if(preparing.size&&!preparationRunning)void prepareNext();
 }
 async function prepareNext(){
  preparationRunning=true;
  try{
   for(const [room,newDevice] of preparing){
    if(!live()||document.hidden||!navigator.onLine)break;
    preparing.delete(room);
    await run(async()=>{
     const peer=me?.rows.find(row=>row.accepted&&row.room===room);
     if(!peer||!live()||document.hidden||!navigator.onLine)return;
     try{
      const saved=await local.get(room);
      if(newDevice&&(saved?.state||saved?.pack)){requested.add(room);return}
      if(!newDevice&&!saved?.state&&!saved?.pack)return;
      await sync(peer,null,false,undefined,true);
      if(newDevice)requested.add(room);
     }catch{
      // Keep the current view intact. A reconnect or explicit open can retry.
     }
    },false);
   }
  }finally{preparationRunning=false}
 }
 const panel=document.createElement('article'),header=document.createElement('h2'),list=document.createElement('div'),chat=document.createElement('div'),hint=document.createElement('p');
 panel.append(header,list,chat,hint);
 const main=box.closest('main'),title=box.querySelector('h1'),description=title.nextElementSibling;
 title.hidden=true;description.hidden=true;
 function admissionCard(view,heading,text){
  main.dataset.authView=view;
  main.dataset.admissionStep='';
  delete main.dataset.deviceView;
  main.querySelector('nav').hidden=true;
  title.textContent=heading;
  description.textContent=text;
  title.hidden=description.hidden=false;
  header.hidden=true;
 }
 description.after(panel);
 const options=document.createElement('details'),summary=document.createElement('summary');
 summary.textContent='端末の確認・ログアウト';options.dataset.devices="";options.append(summary);
 for(const b of box.querySelectorAll(':scope > button'))options.append(b);
 box.append(options);options.style.margin='1rem 0';
 summary.style.cursor='pointer';summary.style.color='var(--muted)';
 panel.style.textAlign='left';
 hint.setAttribute('role','status');
 let policyReceived=0;
 let me,current,stream,chain=Promise.resolve(),input,log,roomShown;
 function action(parent,name,fn,primary=false){
  const b=document.createElement('button');b.textContent=name;b.type='button';
  if(primary)b.className='primary';
  b.onclick=()=>{b.disabled=true;void run(fn).finally(()=>b.disabled=false)};
  parent.append(b);return b;
 }
 function form(parent,name,placeholder,label,fn){
  const f=document.createElement('form'),i=document.createElement('input'),b=document.createElement('button');
  i.setAttribute('aria-label',name);i.placeholder=placeholder;i.required=true;i.maxLength=name.endsWith('メッセージ')?2000:25;
  i.autocapitalize='none';i.autocomplete='off';b.className='primary';b.textContent=label;
  f.append(i,b);parent.append(f);
  i.publish=fn;
  f.onsubmit=e=>{
   e.preventDefault();if(b.disabled||(!i.value.trim()&&!i.hasFiles?.()))return;
   const v=i.value;b.disabled=true;
   void run(async()=>{await fn(v.trim());if(i.value===v)i.value=''}).finally(()=>b.disabled=false);
  };return i;
 }
 const handle=v=>{
  const name=v.toLowerCase().replace(/^@/,'');
  if(!/^[a-z0-9_]{3,24}$/.test(name))throw Error('name');
  return name;
 };
 const servers=guildUI({desktop,receiptPaused:()=>isPaused('channel',{cmd:'seen'}),secondary:!!parent,profiles:()=>me.profiles,local,leave:()=>{if(socket?.readyState===1)socket.send("leave")},uid,client,call,keys,agreement,sign,live,run,action,form,header,list,chat,hint,back:refresh,navigate:showServer,
  connection:()=>stream?.ready&&!document.hidden&&navigator.onLine?stream:undefined});
 let serverButton,registeredForChannels=false,historyPending=false;
 const pendingTargets=new Set();
 let transferring=false;
 function prepareChannels(target){
  if(target&&target!==device&&/^[\w-]{22}$/.test(target))pendingTargets.add(target);
  if(transferring||!live()||!pendingTargets.size)return;
  transferring=true;
  void (async()=>{
   for(const target of pendingTargets){
    if(!live())break;
    const marker='handoff/'+target;
    try{
     await navigator.locks.request(scope+marker,async()=>{
      if(!live())return;
      const transfer=fields=>call('channel',{client,cmd:'handoff',target,...fields});
      const {rooms}=await transfer({});
      if(!rooms)return;
      for(const room of rooms){
       let before,rechecking=false;
       while(live()){
        const result=await transfer({room,before});
        if(!result.page)throw Error('handoff');
        if(!result.page.length)break;
        const items=await rewrapPage(room,result.page,keys,agreement,target,result.agreement);
        if(!live())return;
        const ack=await transfer({room,items});
        // Another signed-in device can fill some or all of this page first.
        if(ack.written!==items.length){
         if(rechecking||!Number.isInteger(ack.written))throw Error('handoff');
         rechecking=true;continue;
        }
        rechecking=false;
        if(!result.more)break;
        before=items.at(-1).seq;
       }
       if(!live())return;
      }
      // Future sessions recheck missing keys on the server.
     });
     pendingTargets.delete(target);
    }catch{/* Resume missing boxes on the next connection. */}
   }
  })().finally(()=>{transferring=false});
 }
 const entry=()=>{serverButton=action(list,'サーバー',()=>servers.open(me));};
 let guilds,dirty=true,restore=true;
 const inviteTags=new Set();
 const inviteTag=item=>noticeTag(uid,{room:item.room,id:item.ticket,epoch:0,seq:1});
 async function syncInvites(rows){
  await ledger.ready;
  if(!ledger.invites.size||rows!==guilds||!canNotify())return;
  const valid=new Set(await Promise.all(rows.filter(g=>g.ticket).map(inviteTag)));
  if(rows===guilds&&canNotify())await ledger.pruneInvites(valid);
 }
 async function announceInvite(item){
  if(!desktop||!canNotify())return;
  const tag=await inviteTag(item);
  if(!canNotify()||inviteTags.has(tag)||!guilds?.some(g=>g.ticket===item.ticket))return;
  inviteTags.add(tag);
  const {group,muted,preview,notifyOther}=desktopPrefs(uid);
  if(!group||muted.includes(item.room))return;
  const sender=me.profiles?.[item.senderId]?.value?.displayName||item.sender;
  const status=await host.notify({tag,preview,notifyOther,current:false,sender:preview==='hidden'?'':sender.slice(0,64),
   room:preview==='hidden'?'':item.title,text:preview==='detail'?'サーバーへの招待が届きました。受信ボックスをご確認ください。':''});
  if(status==='submitted')await ledger.rememberInvite(tag,()=>guilds?.some(g=>g.ticket===item.ticket));
 }
 function updateGuilds(rows){
  const previous=guilds;
  guilds=rows;dirty=false;
  if(desktop)void syncInvites(rows).catch(()=>{});
  if(previous)for(const item of rows)if(item.ticket&&!previous.some(old=>old.ticket===item.ticket))void announceInvite(item).catch(()=>{});
 }
 const lastKey='next-last/'+scope,lastDmKey='next-last-dm/'+scope;
 function savedDm(){try{return localStorage.getItem(lastDmKey)??(previous()?.kind==='dm'?previous().thread:null)}catch{return null}}
 function remember(value){try{if(value)localStorage.setItem(lastKey,JSON.stringify(value));else localStorage.removeItem(lastKey)}catch{}}
 async function notification(){
  const received=Number(sessionStorage.getItem('next-notice'));
  if(!received||!navigator.onLine||!live())return;
  const ticket=sessionStorage.getItem('next-ticket')??undefined;
  try{
   const reg=await navigator.serviceWorker?.getRegistration('/');
   const endpoint=(await reg?.pushManager.getSubscription())?.endpoint;
   if(!endpoint||!live()){takeNotice({received,ticket});return}
   const target=await call('push',{data:{op:'destination',received,endpoint,ticket}});
   return {target,received,ticket};
  }catch{ /* Retry only on reconnect or the next user-initiated open. */ }
 }
 function takeNotice(result){
  if(!result||!live()||Number(sessionStorage.getItem('next-notice'))!==result.received||
     result.ticket!==(sessionStorage.getItem('next-ticket')??undefined))return;
  sessionStorage.removeItem('next-ticket');
  sessionStorage.removeItem('next-notice');
  if(result.target?.kind==='dm'||result.target?.kind==='channel')return result.target;
 }
 let generation=Symbol();
 const invalidatePreview=()=>{
  generation=Symbol();
  window.dispatchEvent(new Event('covo-preview-dismiss'));
 };
 const authorizePreview=({detail})=>{
  if(detail?.uid===uid&&live()&&!accessDenied&&!restore&&me?.name&&!me.replaced&&stream?.ready&&socket?.readyState===1&&!document.hidden&&navigator.onLine)
   detail.token=generation;
 };
 const canUseLiveDirectory=()=>home&&stream?.ready&&!dirty&&me?.name&&!me.child&&!me.replaced&&!restore&&!document.hidden&&navigator.onLine;
 function previous(){if(!desktop&&new URL(location.href).searchParams.get("pairWindows")==="1")return null;try{return JSON.parse(localStorage.getItem(lastKey))}catch{return null}}
 async function openNoticeChannel(target){
  const history=servers.viewing(target.server,target.channel)?undefined:{room:target.channel,push:true,cursors:true};
  const view=await call('guild',{cmd:'show',room:target.server,client,history});
  if(!live()||view.error||target.channel!==target.server&&!view.channels?.some(channel=>channel.id===target.channel))return false;
  current=roomShown=null;
  delete panel.dataset.dmView;
  await servers.open(me,target.server,true,view,target.channel);
  return true;
 }
 function showServer(id,data){
  if(!home)return;
  list.hidden=!!data.selected;
  if(!id){
   remember(null);updateGuilds(data.rows);delete panel.dataset.dmView;
   if(home.supportsServerDirectory)home.show({...me,guilds},undefined,false,true);
   else home.hide();
   return
  }
  if(data.selected)remember({kind:'channel',server:id,channel:data.selected});
  const entry={room:id,title:data.title,ownerId:data.ownerId,profiles:data.profiles,events:data.events,power:data.power,channels:data.channels,selected:data.selected,people:data.people,roles:data.roles,grants:data.grants,roleOrder:data.roleOrder,role:data.role,accent:data.accent,icon:data.icon,description:data.description,rev:data.rev};
  guilds=guilds?.some(g=>g.room===id)?guilds.map(g=>g.room===id?entry:g):[...(guilds??[]),entry];
  delete panel.dataset.dmView;
  home.show({...me,guilds},id);
 }
 let presence=new Map(),lastSeen=new Map(),presenceTimeout;
 function clearPresence(){
  if(!presence.size)return;
  presence.clear();
  freshPresence.clear();
  clearTimeout(presenceTimeout);
  window.dispatchEvent(new CustomEvent('next-signal',{detail:{account:uid,presence:[]}}));
 }
 const freshPresence=new Map();
 function expirePresence(){
  clearTimeout(presenceTimeout);
  const now=Date.now();
  let next=Infinity;
  for(const [friend,until] of freshPresence){
   if(until>now){next=Math.min(next,until);continue}
   freshPresence.delete(friend);presence.delete(friend);
   window.dispatchEvent(new CustomEvent('next-signal',{detail:{account:uid,presence:[],uid:friend,status:'offline',connected:false}}));
  }
  if(Number.isFinite(next))presenceTimeout=setTimeout(expirePresence,next-now);
 }
 const home=directory?.(box,uid,a=>void run(async()=>{
  if(!me?.name)return;
  if(a.type==='OPEN_SERVER_TOOLS'){
   let opened=false;
   try{
    const view=await call('guild',{cmd:'show',room:a.serverId,client});
    if(!live()||view.error)return;
    current=roomShown=null;delete panel.dataset.dmView;chat.replaceChildren();
    await servers.open(me,a.serverId,false,view);
    opened=live();
   }finally{a.done(opened)}
   return;
  }
  if(a.type==='COMMUNITY'){
   try{
    const result=await call('guild',{...a.change,client,room:a.serverId});
    if(!live()||result.error){a.done(false);return}
    if(a.change.cmd==='leave'||result.removed){
     if(servers.room===a.serverId){
      servers.exit();current=roomShown=null;remember(null);chat.replaceChildren();list.replaceChildren();
     }
     dirty=true;
     await refresh();
     await Promise.allSettled((result.removed??[]).map(id=>local.forgetChannel(id,device)));
    }else if(servers.active)await servers.show(me);
    a.done(true);
   }catch{a.done(false)}
   return;
  }
  if(a.type==='UPDATE_SERVER_OVERVIEW'){
   const item=guilds?.find(g=>g.room===a.serverId);
   if(!servers.active||!item||item.role!=='owner'&&!item.power?.manageServer||!item.rev||item.rev!==a.rev){hint.textContent='設定が変更されました。開き直してください。';a.done?.(false);return}
   const result=await call('guild',{cmd:'overview',room:item.room,client,view:true,rev:item.rev,title:a.name,description:a.description,accent:a.accentColor,icon:a.iconUrl}).catch(error=>{a.done?.(false);throw error});
   if(!live())return;
   if(result.error){hint.textContent=result.error==='title'?'サーバー名は40文字以内、説明は240文字以内で入力してください。':'権限と設定を確認してください。';a.done?.(false);return}
   await servers.show(me,result.view);
   a.done?.(true);
   return;
  }
  if(a.type==='TEAM_CHANGE'){
   const item=guilds?.find(g=>g.room===a.serverId);
   if(!servers.active||!item||item.role!=='owner'&&!a.change.forumTopic&&!(a.change.cmd==='kick'?item.power?.kick:['roleSave','roleDrop','grant','grantBatch'].includes(a.change.cmd)?item.power?.manageRoles:item.power?.events)||item.rev!==a.rev){a.done(false);return}
   try{
    const result=await call('guild',{...a.change,room:item.room,client,view:true,rev:item.rev});
    if(!live())return;
    if(result.error){a.done(false);return}
    if(a.change.cmd==='channelAdd')await servers.open(me,item.room,true,result.view,result.created);
    else await servers.show(me,result.view);
    if(a.change.cmd==='channelDrop'){
     try{await local.forgetChannel(a.change.id,device)}catch{hint.textContent='チャンネルを削除しました。この端末の保存データを整理できませんでした。'}
    }
    a.done(true);
   }catch(e){a.done(false);throw e}
   return;
  }
  if(a.type==='ADD_SERVER'){
   const id='srv/'+crypto.randomUUID();
   let result;
   try{result=await call('guild',{cmd:'create',room:id,title:a.name,accent:a.accentColor,icon:a.iconUrl,client,view:true})}
   catch(e){a.onError?.('作成結果を確認できません。再読み込みして一覧を確認してください。');throw e}
   if(!live())return;
   if(result.error||result.room!==id){a.onError?.(result.error==='image'?'サーバーアイコンの画像を選び直してください。':'サーバー名と作成上限を確認してください。');return}
   current=roomShown=null;chat.replaceChildren();chat.dataset.nextLoading='';dirty=true;
   try{return await servers.open(me,id,true,result.view)}finally{delete chat.dataset.nextLoading}
  }
  if(a.type==='SELECT_HOME'&&!a.subView){
   const thread=current??savedDm();
   if(thread&&me.rows.some(row=>row.accepted&&row.room===thread)&&!me.hiddenItems?.some(item=>item.room===thread&&!item.id))a={...a,subView:{threadId:thread}};
  }
  if(a.type==='SELECT_HOME'&&(!a.subView||a.subView==='friends'))return openFriends();
  if(['SELECT_SERVER','SELECT_CHANNEL','SET_MODAL'].includes(a.type)){
   if(a.serverId&&a.type!=='SET_MODAL'&&servers.viewing(a.serverId,a.channelId??a.serverId))return;
   if(a.serverId||a.modal?.serverId)chat.dataset.nextLoading='';
   current=roomShown=null;delete panel.dataset.dmView;chat.replaceChildren();
   if(!stream?.ready)dirty=true;
   const id=a.serverId??a.modal?.serverId;
   try{await servers.open(me,id,a.type!=='SET_MODAL',undefined,a.channelId??id,a.type==='SELECT_CHANNEL',a.type==='SELECT_SERVER'&&servers.room!==id)}
   finally{delete chat.dataset.nextLoading}
   if(a.modal?.type==='invite'){const menu=list.querySelector('details[data-invite]');if(menu)menu.open=true}
   return;
  }
  if(a.type==='ADD_FRIEND_REQUEST'){
   if(me.child){window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message:'フレンド申請は最初に登録した端末から送信してください。'}}));return}
   await invite(handle(a.username));
   await refresh();
   const message='フレンド申請を送信しました。';
   if(home)window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message}}));
   else hint.textContent=message;
   return;
  }
  const peer=me.rows.find(r=>a.userId?r.uid===a.userId:r.room===a.subView?.threadId);
  if(a.type==='BLOCK_USER'||a.type==='REMOVE_FRIEND_RELATION'&&(peer?.accepted||me.blocked?.some(x=>x.uid===a.userId))){
   await call('relation',{client,data:{peer:a.userId,room:peer?.room,action:a.type==='BLOCK_USER'?'block':peer?'remove':'unblock'}});
   if(current&&current===peer?.room){current=roomShown=null;remember(null);chat.replaceChildren()}
   return refresh();
  }
  if(!peer)return;
  if(a.type==='ACCEPT_FRIEND'&&!peer.accepted&&!peer.outgoing)await accept(peer);
  else if(a.type==='REMOVE_FRIEND_RELATION'&&!peer.accepted)await call('decline',{room:peer.room});
  else if(peer.accepted&&['OPEN_DM_WITH_USER','SELECT_HOME'].includes(a.type)){
   if(servers.active)servers.exit(true);
   else if(current===peer.room&&roomShown===current&&log?.isConnected)return;
   current=peer.room;
   list.hidden=false;delete list.dataset.nextServerPanel;
   if(home){panel.dataset.dmView='';chat.dataset.nextLoading='';home.show({...me,guilds:guilds??[]},peer.room)}
   // An authenticated history request still checks membership. Use the
   // live directory only for navigation, and refresh it on denied access.
   if(canUseLiveDirectory()&&!sessionStorage.getItem('next-notice')){
    try{return await openSelectedPeer(peer)}
    catch(error){if(error.message!=='access')throw error}
    return refresh();
   }
  }
  else return;
  try{await refresh()}
  finally{delete chat.dataset.nextLoading}
 }),hint,()=>({online:presence,lastSeen}));
 async function openFriends(){
  list.hidden=false;delete list.dataset.nextServerPanel;
  current=roomShown=null;remember(null);
  if(home&&me?.name)home.show({...me,guilds:guilds??[]},undefined,true);
  servers.exit(true);
  try{await refresh()}
  catch(error){
   if(home&&me?.name)home.show({...me,guilds:guilds??[]});
   throw error;
  }
 }
 let startupRestoreTimer;
 async function refresh({resolvedNotice,selectedNotice,skipStartupWait=false,resumeGuild=false}={}){
  const cache=me?.profiles??{};
  const versions=Object.fromEntries(Object.entries(cache).slice(0,300).map(([id,v])=>[id,v.version]));
  const candidates=home&&dirty?await local.cachedChannels().catch(()=>[]):[];
  const cursorKey='next-cache-after/'+scope;
  let after='';
  try{after=localStorage.getItem(cursorKey)??''}catch{}
  const cached=candidates.filter(id=>!id.startsWith('dm/')).sort().filter(id=>id>after).slice(0,256);
  const before=me?.rows?.filter(x=>x.accepted).map(x=>x.room)??[];
  // Only combine restoration after the initial directory has authorized
  // the server. The socket subscription still precedes the history snapshot.
  const resume=home&&(resumeGuild||skipStartupWait)&&!selectedNotice&&resolvedNotice===undefined&&!sessionStorage.getItem('next-notice');
  const saved=resume&&restore?previous():null;
  const activeGuild=saved?.kind==='channel'&&typeof saved.channel==='string'&&guilds?.some(g=>!g.ticket&&g.room===saved.server)
   ?{room:saved.server,history:{room:saved.channel,push:true,cursors:true}}
   :resume&&!restore?servers.reconnectRequest():undefined;
  const {guildView,...directory}=await call('list',{social:!!home,versions,client,channels:!registeredForChannels,syncHistory:!registeredForChannels,prepareDevices:dirty||!registeredForChannels,directory:!!home&&dirty,
   cached:cached.length?cached:undefined,activeGuild});check(live());
  me=directory;
  if(me.palette)window.dispatchEvent(new CustomEvent('covo-palettes',{detail:{uid,book:me.palette}}));
  if(me.historyPending)historyPending=true;
  for(const target of me.historyTargets??[])prepareChannels(target);
  prepareChannels();
  publishPolicy(me.serviceStatus);
  if(me.name&&me.rows){
   // A complete directory already contains the caller's DM visibility.
   // Never upload the private list of cached DM identifiers on reconnect.
   const stale=new Set(before);
   if(me.guilds)for(const id of candidates)if(id.startsWith('dm/'))stale.add(id);
   const active=new Set(me.rows.map(x=>x.room));
   const expired=[],last=previous()?.thread;
   for(const room of stale)if(!active.has(room)){
    if(current===room){current=roomShown=null;chat.replaceChildren();remember(null)}
    if(last===room)remember(null);
    if(!me.inactive?.includes(room))expired.push(room);
   }
   await local.forgetDM(expired);
  }
  if(me.name&&me.guilds)try{
   if(cached.length===256)localStorage.setItem(cursorKey,cached.at(-1));
   else localStorage.removeItem(cursorKey);
  }catch{}
  if(me.name&&me.guilds&&me.absent?.length){
   const missing=new Set(me.absent);
   for(const id of cached)if(missing.has(id)){
    check(live());
    await local.forgetChannel(id,device).catch(()=>{hint.textContent='この端末の保存データを整理できませんでした。'});
    const old=previous();
    if(old?.thread===id||old?.server===id||old?.channel===id)remember(null);
   }
  }
  for(const [id,p] of Object.entries(me.profiles??{}))if(!p.value&&cache[id]?.version===p.version)me.profiles[id]=cache[id];
  if(me.muted)try{
   const k='next-mute/'+uid;
   const value=JSON.stringify({mutedServerIds:me.muted.filter(x=>x.startsWith('server:')).map(x=>x.slice(7)),mutedChannelIds:me.muted.filter(x=>!x.startsWith('server:'))});
   if(localStorage.getItem(k)!==value){localStorage.setItem(k,value);window.dispatchEvent(new Event('next-mute'))}
  }catch{}
  if(registeredForChannels&&!me.name)throw Error('access');
  registeredForChannels=!!me.name;
  if(me.guilds)updateGuilds(me.guilds);
  if(!me.name){
   if(main.dataset.authView!=='profile-setup'||!list.querySelector('form')){
    admissionCard('profile-setup','あなたのIDを決めましょう','友だちがあなたを探すときに使うIDです。半角英数字と _ で3〜24文字で入力してください。');
    description.id='covo-profile-id-help';
    list.replaceChildren();
    const handleInput=form(list,'ユーザーID','例：sora','このIDで始める',async v=>{
     await call('register',{name:handle(v)});
     localStorage.removeItem('next-handle/'+uid);
     await refresh();
    });
    handleInput.id='covo-profile-id';
    handleInput.setAttribute('aria-describedby',description.id);
    handleInput.value=localStorage.getItem('next-handle/'+uid)??'';
    const label=document.createElement('label');
    label.htmlFor=handleInput.id;
    label.textContent='ユーザーID';
    handleInput.before(label);
   }
   return;
  }
  if(['profile-setup','chat-access'].includes(main.dataset.authView)){
   delete main.dataset.authView;
   delete main.dataset.admissionStep;
   title.hidden=description.hidden=true;
   header.hidden=false;
   list.replaceChildren();
  }
  accessDenied=false;
  home?.holdStartup?.();
  if(!stream&&(desktop||!document.hidden)){
   const saved=restore&&home&&!skipStartupWait&&resolvedNotice===undefined&&!selectedNotice
    &&!sessionStorage.getItem('next-notice')?previous():null;
   void watch();
   if(saved?.kind==='channel'&&guilds?.some(g=>!g.ticket&&g.room===saved.server)){
    // The first socket snapshot refreshes the directory after subscribing.
    // Let it restore the channel once, with a fallback for a slow connection.
    clearTimeout(startupRestoreTimer);
    startupRestoreTimer=setTimeout(()=>void run(async()=>{
     if(restore&&live())await refresh({skipStartupWait:true});
    }),600);
    return;
   }
  }
  if(me.child)prepareConversations(me.rows.filter(row=>row.accepted&&!requested.has(row.room)).map(row=>row.room),true);
  if(me.preparing?.length)prepareConversations(me.preparing);
  if(home&&(restore||selectedNotice||sessionStorage.getItem('next-notice'))){
   const initial=restore&&!sessionStorage.getItem('next-notice');
   clearTimeout(startupRestoreTimer);
   restore=false;
   const captured=resolvedNotice===undefined&&!selectedNotice?await notification():resolvedNotice;
   const notice=captured?takeNotice(captured):selectedNotice;
   if(!live())return;
   const target=notice??(initial?previous():null);
   if(notice?.kind==='dm'&&me.rows.some(x=>x.accepted&&x.room===notice.thread)&&!me.hiddenItems?.some(h=>h.room===notice.thread&&!h.id)){
    servers.exit();current=notice.thread;
   }else if(notice?.kind==='channel'&&guilds?.some(g=>!g.ticket&&g.room===notice.server)){
    if(await openNoticeChannel(notice))return;
   }
   if(!current&&!servers.active&&target?.kind==='dm'&&!me.hiddenItems?.some(h=>h.room===target.thread&&!h.id)&&me.rows.some(x=>x.accepted&&x.room===target.thread))current=target.thread;
   else if(!notice&&!current&&!servers.active&&target?.kind==='channel'&&guilds?.some(g=>!g.ticket&&g.room===target.server)){
    const matching=activeGuild?.room===target.server&&activeGuild.history?.room===target.channel;
    const view=(matching&&guildView)||await call('guild',{cmd:'show',room:target.server,client,history:{room:target.channel,push:true,cursors:true}});
    if(!view.error&&(target.channel===target.server||view.channels.some(x=>x.id===target.channel)))return servers.open(me,target.server,true,view,target.channel);
    remember(null);
   }
  }
  if(servers.active){delete panel.dataset.dmView;return servers.reconnected(me,activeGuild,guildView)}
  const peer=me.rows.find(x=>x.accepted&&x.room===current);
  if(peer)return openSelectedPeer(peer);
  current=roomShown=null;delete panel.dataset.dmView;chat.replaceChildren();
  header.textContent='フレンド　@'+me.name;
  if(home){list.replaceChildren();home.show({...me,guilds:guilds??[]});return}
  const focused=list.contains(document.activeElement);
  if(me.child){
   list.replaceChildren();
   entry();
   for(const p of me.rows)action(list,'@'+p.name+' と話す',async()=>{current=p.room;await refresh()},true);
   if(!me.rows.length)list.textContent='最初の端末からフレンドを追加してください。';
   return;
  }
  const draft=list.querySelector('[aria-label="相手のID"]')?.value;
  list.replaceChildren();
  entry();
  const name=form(list,'相手のID','相手のID（@からでもOK）','申請する',async v=>{await invite(handle(v));name.value='';await refresh()});
  name.value=draft??'';if(focused)name.focus();
  for(const p of me.rows){
   const row=document.createElement('div');list.append(row);
   if(p.accepted)action(row,'@'+p.name+' と話す',async()=>{current=p.room;await refresh()},true);
   else{
    row.textContent='@'+p.name+(p.outgoing?' に申請中':' からの申請');
    if(!p.outgoing)action(row,'承認して話す',async()=>{await accept(p);await refresh()},true);
    action(row,p.outgoing?'申請を取り消す':'見送る',async()=>{await call('decline',{room:p.room});await refresh()});
   }
  }
 }
 function recovery(peer,parent,waiting){
  const details=document.createElement(panel.renderThread?"div":"details"),label=document.createElement("summary");
  const dialog=panel.renderThread?document.createElement("dialog"):null;
  if(dialog){
   dialog.className="covo-utility-dialog";
   const title=document.createElement("h2");title.textContent="会話の履歴";
   dialog.setAttribute("aria-label",title.textContent);
   const close=document.createElement("button");close.type="button";close.textContent="閉じる";
   close.className="covo-utility-close";close.onclick=()=>dialog.close();
   dialog.append(title,close,details);
  }
  label.textContent=me.child||waiting?'復元コードで履歴を開く':me.replaced?'履歴の復元・保存':'履歴のバックアップ';
  label.style.cssText='cursor:pointer;margin:12px 0;color:var(--muted)';
  if(!dialog){details.append(label);parent.append(details)}
  const attached=()=>dialog?parent.isConnected&&current===peer.room:details.isConnected;
  const open=dialog?()=>{
   if(!live()||!attached()||dialog.open)return;
   parent.append(dialog);
   dialog.addEventListener("close",()=>dialog.remove(),{once:true});
   dialog.showModal();
  }:undefined;
  const note=document.createElement('p');details.append(note);
  if(me.child||me.replaced){
   note.textContent='この会話を保存したときのコードを入力してください。';
   const i=form(details,'復元コード','コードを貼り付け','履歴を復元',async value=>{
    const lines=await archive.restore(peer.room,value);
    if(!live()||current!==peer.room||!attached())return;
    i.value='';note.textContent=lines.length+'件の履歴を復元しました。';
    if(waiting)await draw(peer,{waiting:true,lines});
    else{
     const state=await local.get(peer.room);
     check(state?.state);
     state.lines=combine(lines,state.lines);
     await local.save(peer.room,state);
     await draw(peer,await sync(peer));
    }
   });
   i.maxLength=64;i.type='password';i.spellcheck=false;
   if(me.child||waiting)return open;
  }
  {
   const info=document.createElement('p');details.append(info);
   info.textContent='この会話の直近最大200件を暗号化して保存します。次からはこの端末で会話を開いたときに更新します。';
   action(details,'保存して復元コードを表示',async()=>{
    if(me.replaced&&!await local.get('history/'+peer.room)){
     const available=await call('restore',{room:peer.room,before:0});
     if(available.ids?.length){note.textContent='保存済みの履歴があります。元の復元コードを入力してください。';return}
    }
    const code=await archive.enable(peer.room);
    await archive.save(peer.room,peer.uid,(await local.get(peer.room)).lines);
    note.textContent='保存しました。このコードは本人だけで保管してください。管理者にも渡さないでください。';
    const out=document.createElement('input');out.readOnly=true;out.value=code;out.setAttribute('aria-label','この会話の復元コード');
    out.onclick=()=>out.select();details.replaceChildren(...(dialog?[]:[label]),note,out);
    action(details,'コピー',async()=>{try{await navigator.clipboard.writeText(code);note.textContent='コピーしました。安全な場所に保存してください。'}catch{out.select();note.textContent='選択したコードをコピーしてください。'}});
   });
  }
  return open;
 }
 let dm,reader,ackTimer;
 const confirmDmRead=(room,seq,sibling=false)=>{
  if(desktop)void ledger.read([{room,seq}]).catch(()=>{});
  if(home&&Number.isSafeInteger(seq))window.dispatchEvent(new CustomEvent('next-dm-read',{detail:{account:uid,room,seq,sibling}}));
 };
 async function openSelectedPeer(peer){
  if(home)panel.dataset.dmView='';
  if(roomShown!==peer.room){chat.replaceChildren();list.replaceChildren();header.textContent='@'+peer.name;roomShown=null}
  remember({kind:'dm',thread:peer.room});
  try{localStorage.setItem(lastDmKey,peer.room)}catch{}
  if(!roomShown)chat.dataset.nextLoading='';
  home?.show({...me,guilds:guilds??[]},peer.room);
  try{return await showPeer(peer)}
  finally{delete chat.dataset.nextLoading}
 }
 async function showPeer(peer){
  try{await draw(peer,await sync(peer))}
  catch(error){
   if(error.message!=="decrypt-failed"||!panel.renderThread)throw error;
   await draw(peer,{waiting:true,decryptFailed:true});
  }
 }
 async function draw(peer,s){
  reader?.disconnect();
  check(live());
  if(s.waiting){
   roomShown=null;list.replaceChildren();chat.replaceChildren();
   header.textContent='個チャを準備しています';
   chat.textContent=me.replaced?'もう1台の端末か相手がこの個チャを開くと、自動で会話を再開できます。':me.child?'普段の端末がオンラインのときに自動で準備します。準備が終わると、最近のメッセージも最大50件引き継ぎます。':'新しい端末でこの会話を開いたままお待ちください。完了すると自動で切り替わります。';
   if(panel.renderThread){
    const message=s.decryptFailed?undefined:chat.textContent;
    const history=document.createElement("div");chat.replaceChildren(history);
    action(list,"フレンドに戻る",openFriends);
    const backup=me.child||me.replaced?recovery(peer,chat,true):null;
    reader=new IntersectionObserver(()=>{});
    panel.renderThread(history,{uid,title:peer.name,room:peer.room,direct:true,me:uid,selfName:me.name,observer:reader,locked:true,waiting:false,
     recoveryNote:s.lines?.length?"保存した履歴を表示しています。会話の準備ができると送信できます。":message,
     decryptFailed:s.decryptFailed, retry:()=>run(()=>showPeer(peer)), backup:backup??undefined,
     rows:s.lines?.map(line=>({...line,name:line.mine?me.name:peer.name,body:label(line.body),seq:0,read:[],likes:[]}))??[]});
    return;
   }
   if(me.child||me.replaced){
    if(s.lines?.length){
     header.textContent='@'+peer.name+' の履歴';
     const recoveryNote=me.child?'保存した履歴を表示しています。自動準備が終わると、送信できるようになります。':'保存した履歴を表示しています。もう1台の端末か相手がこの個チャを開くと、送信できるようになります。';
     chat.textContent=recoveryNote;
     const history=document.createElement('section');history.setAttribute('role','log');
     history.style.cssText='max-height:38dvh;overflow:auto;overflow-wrap:anywhere';
     for(const l of s.lines){const p=document.createElement('p');p.textContent=(l.mine?'自分　':'@'+peer.name+'　')+label(l.body);history.append(p)}
     chat.append(history);history.scrollTop=history.scrollHeight;
    }else recovery(peer,chat,true);
   }

   action(chat,'進み具合を確認',refresh);
   action(list,'フレンドに戻る',openFriends);
   return;
  }
  if(roomShown!==peer.room){
   list.replaceChildren();chat.replaceChildren();header.textContent='@'+peer.name;
   roomShown=peer.room;
   action(list,'フレンドに戻る',openFriends);
   log=document.createElement('div');log.setAttribute('role','log');log.dataset.thread='';
   log.style.cssText='max-height:36dvh;overflow:auto;display:flex;flex-direction:column;gap:6px';chat.append(log);
   input=form(chat,'メッセージ',peer.name+' にメッセージ','送信',async (msg,id)=>{
    check(roomShown===peer.room&&current===peer.room);
    if(dm.files.length){
     try{
      await upload(dm,call,async(text,f)=>{
       const id=f.attemptId??=crypto.randomUUID();await dm.checkpoint();
       let updated=await sync(peer);
       if(!updated.lines?.some(l=>l.id===id)){
        if(updated.pending)throw Error('pending');
        updated=await sync(peer,text,false,id);
       }
       await draw(peer,updated);f.post={id};
      },()=>current===peer.room&&live());
     }catch(e){dm.warn(e.message==='media-limit'?'今日の添付の上限に達しました。日本時間の午前9時以降に再開できます。':'添付の送信を中断しました。送信ボタンで再開できます。');throw Error('channelChanged')}
    }
    if(msg){
     const body=dm.lastFile?'COVO-MESSAGE/1\n'+JSON.stringify(['reply',dm.lastFile])+'\n'+msg:msg;
     await draw(peer,await sync(peer,body,false,id));
    }
    dm.lastFile=null;
   });
   dm={room:peer.room,input,epoch:s.epoch,local};
   await attachmentPicker(dm,hint,action);
   dm.backup=recovery(peer,chat,false);
  }
  if(dm.epoch!==s.epoch){clearTimeout(ackTimer);dm.confirmed=0;dm.ackQueued=0}
  dm.epoch=s.epoch;dm.lines=s.lines;
  if(s.reads){
   const seq=s.reads.find(r=>r.uid===uid)?.seq??0;
   if(seq>(dm.confirmed??0))confirmDmRead(peer.room,seq);
   dm.confirmed=Math.max(dm.confirmed??0,seq);
  }
  const seen=id=>s.reads?.find(r=>r.uid===id)?.seq??0;
  reader=new IntersectionObserver(entries=>{
   if(isPaused('dmAction',{cmd:'seen'})||document.hidden||!document.hasFocus()||current!==peer.room||!live())return;
   const item=entries.filter(e=>e.isIntersecting&&e.target.isConnected).sort((a,b)=>b.target.dataset.seq-a.target.dataset.seq)[0]?.target;
   if(!item)return;
   const active=dm,seq=Number(item.dataset.seq);
   if(seq<=Math.max(seen(uid),active.confirmed??0,active.ackQueued??0))return;
   active.ackQueued=seq;
   clearTimeout(ackTimer);
   const sendAck=()=>void run(async()=>{
    try{
     if(isPaused('dmAction',{cmd:'seen'})||active!==dm||active.epoch!==s.epoch||!item.isConnected||current!==peer.room||document.hidden||!document.hasFocus()||!live()||seq<=(active.confirmed??0)||seq!==active.ackQueued)return;
     const result=await call('dmAction',{room:peer.room,client,epoch:s.epoch,cmd:'seen',id:item.dataset.id});
     if(Number.isSafeInteger(result.cursor)){
      if(active.epoch===s.epoch)active.confirmed=Math.max(active.confirmed??0,result.cursor);
      confirmDmRead(peer.room,result.cursor);
     }
    }finally{
     if(active.ackQueued===seq)active.ackQueued=0;
    }
   });
   // Give the primary a short head start. If it is offline a visible replica takes over.
   if(me.child){
    const siblings=s.roster?.filter(r=>r.uid===uid)??[];
    const rank=Math.max(0,siblings.findIndex(r=>r.device===device)-1);
    ackTimer=setTimeout(sendAck,350+rank*180+Math.random()*80);
   }
   else sendAck();
  });
  const snapshotReader=reader;
  const timeline=log;
  checkDmReceipt=()=>{
   if(!timeline?.isConnected||reader!==snapshotReader||current!==peer.room||!live())return;
   const root=timeline.viewport?.()??timeline;
   for(const item of root.querySelectorAll('[data-seq]')){
    const seq=Number(item.dataset.seq);
    if(item.closest('[data-mine=true]')||seq<=seen(uid)||seq<=Number(dm.confirmed??0))continue;
    snapshotReader.unobserve(item);
    snapshotReader.observe(item);
   }
  };
  if(panel.renderThread){
   const store=dm,active=()=>live()&&dm===store&&current===peer.room&&log.isConnected;
   const mutate=async fn=>{
    let ok=false;
    await run(async()=>{if(active()){try{ok=(await fn())!==false}catch{}}});
    return ok;
   };
   const render=()=>{
    if(!active()||store.lines!==s.lines)return;
    input.disabled=!!s.pending;
    panel.renderThread(log,{linkCard:(url,signal)=>call("linkCard",{url},signal),uid,title:peer.name,room:peer.room,epoch:s.epoch,direct:true,me:uid,profiles:{[uid]:me.profiles?.[uid]?.value},peer:{uid:peer.uid,name:peer.name,profile:me.profiles?.[peer.uid]?.value},readThrough:dm.confirmed??0,observer:reader,locked:!!s.pending,...attachmentPending(store,active,run),
     backup:store.backup,
     send:sender(store,active,run,()=>store.repaint?.()),
     rows:s.lines.map(line=>{
      const likes=(s.reactions??[]).filter(r=>r.post===line.id).map(r=>r.uid);
      const pinned=!!s.pins?.includes(line.id);
      return { ...line,pinned,pin:()=>run(async()=>{
       if(!active()||store.lines!==s.lines)return;
       await call('dmAction',{room:peer.room,client,epoch:s.epoch,cmd:'pin',id:line.id,on:!pinned});
       await draw(peer,await sync(peer));
      }),batch:fileInfo(line.body)?.batch,masks:(s.reactions??[]).filter(r=>r.post===line.id).map(r=>[r.uid,r.mask]),body:label(line.body),actor:line.mine?uid:peer.uid,name:line.mine?me.name:peer.name,
       read:line.mine&&line.seq<=seen(peer.uid)?[peer.uid]:[],likes,
       uploading:uploadingAttachment(store,line.id),
       open:fileInfo(line.body)?downloadFor(store,{...line,payload:line.body},call,active):undefined,
       thumbnail:fileInfo(line.body)?.thumb?downloadFor(store,{...line,payload:line.body},call,active,true):undefined,
       react:(bit,on)=>mutate(async()=>{
        if(!active())throw Error('channelChanged');
        await call('dmAction',{room:peer.room,client,epoch:s.epoch,cmd:'heart',id:line.id,bit,on});
        await draw(peer,await sync(peer));
       }),
       remove:!line.mine?undefined:()=>mutate(async()=>{
        if(!active())throw Error('channelChanged');
        const at=(await user.getIdTokenResult()).claims.auth_time;
        const event={room:peer.room,id:crypto.randomUUID(),kind:'remove',epoch:s.epoch,target:line.id,wire:''};
        const sig=await sign(signedBytes({uid,device,at},event));
        await call('send',{room:peer.room,event:{...event,sig},client});
        const updated=await sync(peer);
        await draw(peer,updated);
        return !!updated.lines&&!updated.lines.some(item=>item.id===line.id);
       })
      }
     })
    });
   };
   store.repaint=render;render();
   chat.querySelector('[data-retry]')?.remove();
   if(s.pending)action(chat,'確認して再送',async()=>{if(active())await draw(peer,await sync(peer,null,true))},true).dataset.retry='';
   return;
  }
  const kept=new Map(Array.from(log.querySelectorAll('[data-media]'),node=>[node.dataset.media,node]));
  const atBottom=log.scrollHeight-log.scrollTop-log.clientHeight<40,top=log.scrollTop;
  log.replaceChildren();
  for(const line of s.lines){
   const p=document.createElement('div');p.textContent=label(line.body);
   p.dataset.mine=String(line.mine);p.style.cssText='max-width:88%;padding:8px 12px;border-radius:15px;text-align:left;white-space:pre-wrap;'+(line.mine?'align-self:end;background:#505bd7;color:white':'align-self:start;background:color-mix(in srgb,var(--fg) 10%,transparent)');
   if(line.mine&&line.id){
    const remove=async()=>{
     if(!confirm('このメッセージを相手の画面からも取り消しますか？'))return;
     const at=(await user.getIdTokenResult()).claims.auth_time;
     const event={room:peer.room,id:crypto.randomUUID(),kind:'remove',epoch:s.epoch,target:line.id,wire:''};
     const sig=await sign(signedBytes({uid,device,at},event));
     await call('send',{room:peer.room,event:{...event,sig},client});
     await draw(peer,await sync(peer));
    };
    p.title='右クリックまたはタップで送信を取り消す';
    p.tabIndex=0;p.setAttribute('role','button');
    p.oncontextmenu=e=>{e.preventDefault();void run(remove)};
    p.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();void run(remove)}};
    p.onclick=e=>{
     if(e.pointerType==='mouse')return;
     const old=log.querySelector('[data-cancel]');
     const close=old===p.nextElementSibling&&old;
     old?.remove();
     if(close)return;
     const cancel=document.createElement('button');
     cancel.dataset.cancel='';cancel.textContent='送信を取り消す';cancel.style.alignSelf='end';
     cancel.onclick=()=>{cancel.remove();void run(remove)};
     p.after(cancel);cancel.scrollIntoView({block:'nearest'});
    };
   }
   log.append(p);
   if(fileInfo(line.body)){
    const view=kept.get(line.id)??document.createElement('section');
    view.dataset.media=line.id;log.append(view);
    if(!kept.has(line.id))attachmentView(view,{payload:line.body,body:label(line.body),id:line.id},dm,call,()=>live()&&current===peer.room);
   }
   if(!line.id)continue;
   if(!line.mine&&line.seq>seen(uid)){p.dataset.seq=line.seq;p.dataset.id=line.id;reader.observe(p)}
   const bar=document.createElement('small');bar.style.cssText='align-self:'+(line.mine?'end':'start')+';color:var(--muted)';
   if(line.mine&&line.seq<=seen(peer.uid))bar.textContent='既読 ';
   const hearts=(s.reactions??[]).filter(r=>r.post===line.id),mine=hearts.some(r=>r.uid===uid);
   const heart=action(bar,(mine?'♥':'♡')+(hearts.length?' '+hearts.length:''),async()=>{
    if(!bar.isConnected||current!==peer.room)return;
    await call('dmAction',{room:peer.room,client,epoch:s.epoch,cmd:'heart',id:line.id,on:!mine});
    await draw(peer,await sync(peer));
   });
   heart.style.cssText='padding:2px 6px;min-height:24px;background:transparent;color:inherit';
   heart.setAttribute('aria-label',mine?'いいねを取り消す':'いいね');heart.setAttribute('aria-pressed',String(mine));log.append(bar);
  }
  input.disabled=!!s.pending;
  if(s.pending){input.value='';log.append('送信待ち　'+label(s.pending.body));action(log,'確認して再送',async()=>{await draw(peer,await sync(peer,null,true));if(input.value.trim()===s.pending.body)input.value=''},true);}
  log.scrollTop=atBottom?log.scrollHeight:top;
 }
 function run(fn,clearHint=true){
  chain=chain.then(()=>navigator.locks.request(scope,async()=>{if(live()){if(clearHint)hint.textContent='';await fn()}})).catch(e=>{
   if(e.message==='channelChanged')return;
   invalidatePreview();
   home?.cancelStartup?.();
   if(servers.active&&(e.message==='membership'||e.message==='access')){servers.clear();list.replaceChildren();chat.replaceChildren()}
   if(e.message==='access'){
    if(desktop)clearNotices();
    accessDenied=true;servers.exit();delete panel.dataset.dmView;home?.hide();stop();
    admissionCard('chat-access','端末と利用権限の確認が必要です','この端末の登録や利用許可を確認してから再接続してください。');
    guilds=[];dirty=true;list.replaceChildren();chat.replaceChildren();current=roomShown=null;
   }
   if(e.message!=='limited')console.warn('direct',e.message.slice(0,70));
   const message=({limited:'この機能はメンテナンスまたは利用制限のため使えません。',changed:'IDが使用中か、承認待ちの申請があります。',membership:'参加状況が変わりました。サーバー一覧を開き直してください。',code:'この会話の復元コードを確認してください。',empty:'この会話には保存された履歴がありません。',name:'半角英数字と _ で3〜24文字にしてください。',taken:'このIDは使用中です。',unknown:'相手のIDを確認してください。',exists:'すでに申請済みか、フレンドになっています。'})[e.message]??'接続と利用許可を確認してください。';
   if(home&&!['membership','access'].includes(e.message))window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message}}));
   else {
    if(main.dataset.authView==='chat-access'){
     hint.replaceChildren();description.after(hint);
     action(hint,'再接続',refresh);return;
    }
    hint.textContent=message;
    if(!['limited','changed','name','taken','unknown','exists','code','empty'].includes(e.message))action(hint,'再接続',refresh);
   }
  });return chain;
 }
 let receiptDeadline,receiptsPaused=0;
 function publishPolicy(service){
  clearTimeout(receiptDeadline);
  const resume=()=>{
   if(!live())return;
   if(servers.active)servers.resumeReceipts();
   else checkDmReceipt();
  };
  const paused=(service?.maintenance?.dmSeen?1:0)|(service?.maintenance?.channelSeen?2:0);
  if(receiptsPaused & ~paused & (servers.active?2:1))queueMicrotask(resume);
  receiptsPaused=paused;
  if(paused&&service.maintenanceUntil){
   const until=performance.now()+service.maintenanceUntil-(service.serverNow??Date.now());
   const wake=()=>{
    const remaining=until-performance.now();
    if(remaining>0)receiptDeadline=setTimeout(wake,Math.min(remaining+10,2147483647));
    else{const shouldResume=receiptsPaused & (servers.active?2:1);receiptsPaused=0;if(shouldResume)resume()}
   };
   wake();
  }
  policyReceived=performance.now();
  window.covoThreadPolicy={uid,service:service&&{
   maintenance:service.maintenance,maintenanceUntil:service.maintenanceUntil,serverNow:service.serverNow
  },received:policyReceived};
  window.dispatchEvent(new Event('covo-thread-policy'));
 }
 function applyService(service){
  if(!live())return;
  publishPolicy(service);
  if(service.maintenance.all)window.dispatchEvent(new CustomEvent('next-maintenance',{detail:{uid,service}}));
  else if(me&&home){me.serviceStatus=service;home.show({...me,guilds:guilds??[]},servers.active?servers.room:current,false,servers.active&&!servers.room)}
 }
 const activeRoom=(room,server)=>servers.active?servers.viewing(server,room):current===room;
 async function previewPost(event,detail){
  const {room,actor,id,seq,server}=event;
  if(room.startsWith('dm/')){
   const peer=me?.rows?.find(p=>p.accepted&&p.room===room&&p.uid===actor);
   if(!peer||me.hiddenItems?.some(item=>item.room===room&&!item.id))return null;
   if(!detail)return {sender:peer.name};
   const state=await local.get(room);
   let data=state;
   if((state?.after??0)<seq)data=await sync(peer,null,false,undefined,true);
   const line=data?.lines?.find(l=>!l.mine&&l.id===id&&l.seq===seq);
   if(!line)return data?.waiting?{}:null;
   const action=decodeSecureMessageAction(line.body);
   if(action&&action.type!=='reply')return null;
   return {sender:peer.name,text:label(action?.text??line.body)};
  }
  const guild=guilds?.find(g=>g.room===server&&!g.ticket);
  const channel=guild?.channels?.find(ch=>ch.id===room);
  const title=[guild?.title,channel?.title].filter(Boolean).join(' · ');
  const member=guild?.people?.find(p=>p.uid===actor);
  if(!detail&&member?.name)return {sender:member.name,title};
  const row=await servers.desktopPost(event);
  if(!row)return null;
  return {sender:row.name,title,text:row.body};
 }
 const canNotify=()=>live()&&!accessDenied&&user.auth.currentUser===user;
 const ledger=desktop?noticeLedger({local,host,call,live:canNotify}):null;
 const routing=desktop?desktopRouting({uid,call,ledger,host,live:canNotify}):null;
 const clearNotices=()=>{void ledger?.clear().catch(()=>{})};
 const stopNoticeAuth=desktop?user.auth.onAuthStateChanged(next=>{
  if(next?.uid!==uid)clearNotices();
 }):null;
 const displayedDm=new Map();
 let failures=0,reconnect;
 async function watch(){
  const c=stream=new AbortController();
  const deliver=desktop&&desktopDelivery({uid,host,current:activeRoom,remember:ledger.remember,known:ledger.known,covered:ledger.covered,
   live:()=>canNotify()&&stream===c,
   foreground:detail=>{
    if(!document.hidden&&document.hasFocus()&&canNotify())
     window.dispatchEvent(new CustomEvent('covo-foreground-preview',{detail:{account:uid,...detail}}));
   },
   resolve:previewPost,
   acknowledge:token=>{try{if(socket?.readyState===1)socket.send('desktop-ok:'+token)}catch{}},
   report:detail=>window.dispatchEvent(new CustomEvent('covo-desktop-result',{detail}))
  });
  const invalidate=queueWatchRefresh(run,async rooms=>{
   if(stream!==c)return;
   if(home)window.dispatchEvent(new CustomEvent('next-invalid',{detail:[...rooms]}));
   if(rooms.has('guild'))dirty=true;
   if(rooms.size===1&&rooms.has('profile')&&servers.active)return servers.refreshProfiles(me);
   if(rooms.has(null)||rooms.has(''))return refresh({resumeGuild:true});
   if(rooms.has('guild')){
    if(home&&(!servers.active||servers.room)){
     const result=await call('guild',{cmd:'index',client});
     if(live()&&result.rows){
      const active=servers.room;
      const detail=active&&guilds?.find(g=>g.room===active&&!g.ticket);
      updateGuilds(result.rows.map(g=>detail&&g.room===active&&!g.ticket?detail:g));
      if(!active||guilds.includes(detail))home.show({...me,guilds},active??current,false,servers.active&&!active);
     }
    }
    if(servers.active)return servers.show(me);
    if(serverButton?.isConnected)serverButton.textContent='サーバー（更新あり）';
   }
   if(servers.active)return servers.update(rooms);
   const peer=me.rows.find(x=>x.room===current&&x.accepted);
   if(peer&&rooms.has(current))await showPeer(peer);
  });
  try{
   const r=await call('watch',{client,push:true,...(desktop?{desktop:true}:{}),ownRead:true,receiptBatch:true,coalesceReauth:true,presenceLease:true,presenceHistory:true,social:!!home},c.signal);
   let carry='';const decoder=new TextDecoder();
   for(;;){
    const {done,value}=await r.read();if(done)break;
    // Another device can finish a handoff between the directory request
    // and the first watch frame. A delta from the last sequence misses it.
    if(!c.ready&&historyPending&&live()&&stream===c){
     historyPending=false;
     servers.invalidateOverview();invalidatePreview();
     const room=servers.reconnectRequest()?.history?.room;
     if(room)invalidate(new Set(['restored/'+room]));
    }
    if(!c.ready){if(desktop)void routing.reconcile().catch(()=>{});c.ready=true;c.opened=Date.now();sentStatus=undefined;syncFocus()}
    if(Date.now()-c.opened>=15000)failures=0;
    carry+=decoder.decode(value,{stream:true});
    const lines=carry.split('\n');carry=lines.pop();
    const rooms=new Set(lines.flatMap(line=>unpackReceiptFrame(JSON.parse(line))));
    if(live()&&stream===c)for(const event of rooms){
     if(typeof event==='string'&&event.startsWith('channel-sync/')){
      rooms.delete(event);prepareChannels(event.slice('channel-sync/'.length));continue;
     }
     if(typeof event==='string'&&event.startsWith('history-sync/')){
      rooms.delete(event);
      const prefix='history-sync/'+device+'/';
      if(event.startsWith(prefix)){
       const room=event.slice(prefix.length);
       servers.invalidateOverview();invalidatePreview();
       if(servers.active)rooms.add('restored/'+room);
      }
      continue;
     }
     if(typeof event==='string'&&event.startsWith('device-sync/')){
      rooms.delete(event);
      prepareConversations([event.slice('device-sync/'.length)]);
      continue;
     }
     if(event?.change?.actorUid===uid&&servers.active)servers.confirmSibling(event);
     if(event?.service){rooms.delete(event);applyService(event.service);continue}
     if(event?.browserPaired){
      rooms.delete(event);
      window.dispatchEvent(new CustomEvent('covo-browser-paired',{detail:event.browserPaired}));
      continue;
     }
     if(event?.desktopWithdraw){
      rooms.delete(event);
      if(desktop)void ledger.withdraw(event.desktopWithdraw).catch(()=>{});
      continue;
     }
     if(Array.isArray(event?.desktopRead)){
      rooms.delete(event);
      if(desktop)void ledger.read(event.desktopRead).catch(()=>{});
      continue;
     }
     if(event?.desktopArrival){
      rooms.delete(event);
      // The same stream chunk may also contain the timeline delta.
      // Let invalidate() enqueue it first, without a timer or an extra pull.
      if(deliver)queueMicrotask(()=>{
       if(live()&&stream===c)void run(()=>deliver(event.desktopArrival),false);
      });
      continue;
     }
     if(event?.ownRead){
      if(dm&&event.room===current&&dm.room===current)dm.confirmed=Math.max(dm.confirmed??0,event.ownRead);
      confirmDmRead(event.room,event.ownRead,true);
      rooms.delete(event);
      continue;
     }
     if(Number.isSafeInteger(event?.dmArrival)&&event.room?.startsWith('dm/')){
      rooms.delete(event);rooms.add(event.room);
      if(event.room!==current && me?.rows.some(row=>row.accepted&&row.room===event.room))
       recordDmPost(uid,event.room,Math.floor(Date.now()/1000));
      if(home&&!document.hidden&&document.hasFocus()){
       if(event.dmArrival>(displayedDm.get(event.room)??0)){
        if(displayedDm.size>=256)displayedDm.delete(displayedDm.keys().next().value);
        displayedDm.set(event.room,event.dmArrival);
        const title=me?.rows.find(row=>row.room===event.room)?.name;
        window.dispatchEvent(new CustomEvent('covo-foreground-message',{detail:{account:uid,arrivals:[{room:event.room,title,seq:event.dmArrival}]}}));
       }
       if(socket?.readyState===WebSocket.OPEN){
        const ack=[event.room,event.dmArrival];
        const now=Date.now();
        const age=c.renewViaDm?dmPresenceAge(now,lastActivity,sentStatus,sentAt):undefined;
        if(age!==undefined)ack.push(age);
        socket.send('dm-shown:'+JSON.stringify(ack));
        if(age!==undefined){sentAt=now;updatePresence()}
       }
      }
      continue;
     }
     if(event?.typing||event?.presence){
      if(Array.isArray(event.presence)){
       if(Array.isArray(event.lastSeen)){
        lastSeen=new Map(event.lastSeen.map(([id,seen])=>[id,Math.max(seen,lastSeen.get(id)??0)]));
       }else if(event.uid&&Number.isSafeInteger(event.lastSeen))lastSeen.set(event.uid,Math.max(event.lastSeen,lastSeen.get(event.uid)??0));
       const now=Date.now(),until=ttl=>now+(Number.isSafeInteger(ttl)?Math.max(0,Math.min(presenceMaxAge,ttl*1000)):presenceMaxAge);
       if(!event.uid){
        if(event.renewViaDm===true)c.renewViaDm=true;
        presence=new Map(event.presence.map(id=>[id,event.away?.includes(id)?'idle':'online']));
        freshPresence.clear();event.presence.forEach((friend,index)=>freshPresence.set(friend,until(event.ttl?.[index])));
       }else if(event.connected){presence.set(event.uid,event.status==='idle'?'idle':'online');freshPresence.set(event.uid,until(event.ttl))}
       else{presence.delete(event.uid);freshPresence.delete(event.uid)}
       expirePresence();
      }
      const guild=guilds?.find(g=>g.room===servers.room);
      const member=guild?.people?.find(x=>x.uid===event.uid);
      const name=member?.nickname??guild?.profiles?.[event.uid]?.value?.displayName??me.profiles?.[event.uid]?.value?.displayName??member?.name??me.rows.find(x=>x.accepted&&x.uid===event.uid)?.name;
      if(event.typing&&name)servers.observeTyping(event.typing,event.uid);
      window.dispatchEvent(new CustomEvent('next-signal',{detail:{...event,account:uid,name}}));
      rooms.delete(event);
     }
    }
    if(!rooms.size||!live()||stream!==c)continue;
    if(rooms.has('guild')||rooms.has('profile')||rooms.has(null)||rooms.has(''))servers.invalidateOverview();
    invalidatePreview();
    invalidate(rooms);
   }
  }catch{}finally{if(stream===c){invalidatePreview();stream=null;clearPresence();if(live()&&(desktop||!document.hidden)&&!accessDenied&&navigator.onLine){
    if(c.ready&&Date.now()-c.opened>=15000)failures=0;
    const delays=[1200,2800,6000,12000,25000,50000,90000,120000];
    if(failures<delays.length){
     const wait=delays[failures++];
     reconnect=setTimeout(()=>{reconnect=undefined;if(!accessDenied&&navigator.onLine)resume()},wait+Math.random()*wait*.25);
    }else action(hint,'再接続',()=>{failures=0;resume()});
   }}}
 }
 let background;
 const stop=event=>{
  invalidatePreview();
  if(event?.type==='offline')servers.pauseReceipts();
  updatePresence(true);clearTimeout(presenceTimer);clearTimeout(background);clearTimeout(reconnect);reconnect=undefined;stream?.abort();stream=null;clearPresence();
 };
 const visibility=()=>{
  expirePresence();
  syncFocus();
  clearTimeout(background);
  if(document.hidden){
   if(desktop)return;
   if(stream?.ready)background=setTimeout(()=>{if(document.hidden)stop()},10000);
   else stop();
  }else{
   resume();
   prepareConversations([]);
  }
 };
 let pendingResume,retryVisible=false,accessDenied=false;
 const finished=()=>{
  pendingResume=null;
  if(retryVisible&&!stream&&live()&&(desktop||!document.hidden)&&navigator.onLine&&!reconnect&&!accessDenied)resume();
  retryVisible=false;
 };
 const resume=()=>{
  if(!live()||(!desktop&&document.hidden)||!navigator.onLine||accessDenied){stop();return}
  if(pendingResume&&!stream)retryVisible=true;
  if(!stream&&!pendingResume){
   clearTimeout(reconnect);
   reconnect=undefined;
   dirty=true;
   // Both hosts send null after authenticating watch. Read the directory
   // there, with presence already attached, to cover the offline gap once.
   if(me?.name&&!accessDenied)void watch();
   else pendingResume=run(refresh).finally(finished);
  }
 };
 // Offline closes the old connection. The new one may already be ready when
 // online arrives after pageshow or visibilitychange.
 const online=()=>{failures=0;if(!stream)resume()};
 let lastTyped=0,typedRoom;
 const typing=e=>{
  if(e.detail.cancel&&e.detail.uid===uid){servers.cancelTyping(e.detail.room);return}
  if(!live()||document.hidden||e.detail.uid!==uid||(typedRoom===e.detail.room&&Date.now()-lastTyped<5000))return;
  typedRoom=e.detail.room;lastTyped=Date.now();if(servers.typing(typedRoom))return;
  void call('typing',{client,data:{room:e.detail.room}}).catch(()=>{});
 };
 window.addEventListener('next-input',typing);
 const onNotice=()=>{if(live())void run(async()=>{
  if(!sessionStorage.getItem('next-notice'))return;
  const resolvedNotice=canUseLiveDirectory()?(await notification())??null:undefined;
  if(!live())return;
  const target=resolvedNotice?.target;
  let selectedNotice;
  if(target?.kind==='dm'&&canUseLiveDirectory()&&!me.hiddenItems?.some(item=>item.room===target.thread&&!item.id)){
   const peer=me.rows.find(row=>row.accepted&&row.room===target.thread);
   if(peer&&(selectedNotice=takeNotice(resolvedNotice))){
    servers.exit();current=peer.room;
    // The history request still checks access. Refresh on a stale directory.
    try{return await openSelectedPeer(peer)}
    catch(error){if(error.message!=='access')throw error}
   }
  }
  if(target?.kind==='channel'&&canUseLiveDirectory()&&guilds?.some(g=>!g.ticket&&g.room===target.server)){
   if(takeNotice(resolvedNotice)){
    try{if(await openNoticeChannel(target))return}
    catch(error){if(error.message!=='access'&&error.message!=='membership')throw error}
    // The authorization check failed. Discard the old directory and refresh
    // it without reopening the rejected channel from the same notification.
    dirty=true;
    return refresh({resolvedNotice:null});
   }
  }
  dirty=true;
  await refresh({resolvedNotice:selectedNotice?null:resolvedNotice,selectedNotice});
 })};
 window.addEventListener('next-notice',onNotice);
 const activityEvents=['pointerdown','pointermove','keydown','touchstart','wheel'];
 const activityOptions={passive:true,capture:true};
 for(const type of activityEvents)window.addEventListener(type,activity,activityOptions);
 const reloads=new Set();
 const reloadTab=event=>{
  const {uid:owner,key}=event.detail??{};
  if(!desktop||!live()||owner!==uid||typeof key!=='string'||reloads.has(key)||key==='discover')return;
  const server=servers.room;
  reloads.add(key);
  run(async()=>{
   if(key==='home'&&!servers.active&&!current)return refresh();
   if(key.startsWith('c:')&&servers.active&&servers.room===server){
    const channel=key.slice(2);
    if(servers.viewing(server,channel))return servers.update(new Set([channel]));
    return servers.show(me);
   }
   if(key==='s:'+server&&servers.active)return servers.show(me);
   if(!servers.active&&key==='dm:'+current){
    const peer=me.rows.find(x=>x.room===current&&x.accepted);
    if(peer)return showPeer(peer);
   }
  }).finally(()=>reloads.delete(key));
 };
 window.addEventListener('covo-preview-check',authorizePreview);
 if(desktop)window.addEventListener('covo-tab-refresh',reloadTab);
 const dispose=()=>{
  window.removeEventListener('covo-preview-check',authorizePreview);
  window.removeEventListener('covo-tab-refresh',reloadTab);
  routing?.dispose();
  stopNoticeAuth?.();
  if(desktop&&user.auth.currentUser?.uid!==uid)clearNotices();
  clearTimeout(receiptDeadline);
  if(window.covoThreadPolicy?.uid===uid&&window.covoThreadPolicy.received===policyReceived)delete window.covoThreadPolicy;
  clearTimeout(startupRestoreTimer);clearTimeout(presenceTimeout);for(const type of activityEvents)window.removeEventListener(type,activity,activityOptions);window.removeEventListener('focus',syncFocus);window.removeEventListener('blur',syncFocus);window.removeEventListener('next-notice',onNotice);window.removeEventListener('next-input',typing);unbind?.();home?.dispose();stop();observer.disconnect();document.removeEventListener('visibilitychange',visibility);window.removeEventListener('offline',stop);window.removeEventListener('online',online);window.removeEventListener('pagehide',stop);window.removeEventListener('pageshow',resume)};
 const observer=new MutationObserver(()=>{if(!live())dispose()});observer.observe(box,{childList:true});
 window.addEventListener('focus',syncFocus);window.addEventListener('blur',syncFocus);
 document.addEventListener('visibilitychange',visibility);window.addEventListener('offline',stop);window.addEventListener('online',online);window.addEventListener('pagehide',stop);window.addEventListener('pageshow',resume);
 pendingResume=run(refresh).finally(finished);
 await pendingResume;
}
