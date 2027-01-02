export function desktopPrefs(uid){
 let prefs={},muted=[];
 try{
  prefs=JSON.parse(localStorage.getItem('covo.desktop.notices.1/'+uid)||'{}')??{};
  const saved=JSON.parse(localStorage.getItem('next-mute/'+uid)||'null');
  muted=[saved?.mutedServerIds,saved?.mutedChannelIds].filter(Array.isArray).flat();
 }catch{}
 return {
  preview:['sender','hidden'].includes(prefs.preview)?prefs.preview:'detail',
  notifyOther:prefs.notifyOther===true,
  newTab:prefs.newTab!==false,
  dm:prefs.dm!==false,
  group:prefs.group!==false,
  muted
 };
}
export async function noticeTag(uid,{room,id,seq,epoch}){
 const encoded=new TextEncoder().encode(JSON.stringify([uid,room,id,seq,epoch]));
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',encoded));
 return btoa(String.fromCharCode(...bytes.slice(0,12))).replaceAll('+','-').replaceAll('/','_');
}

export function desktopDelivery({uid,host,live,current,resolve,report,foreground,acknowledge,ledger}){
 const sent=new Set();
 return async event=>{
  const {room,seq,id,epoch,actor}=event;
  if(!live()||!room||!id||actor===uid||!Number.isSafeInteger(seq)||seq<=0||!Number.isSafeInteger(epoch))return;
  const tag=await noticeTag(uid,event);
  if(!live()||sent.has(tag))return;
  if(ledger)return ledger.deliverOnce(tag,()=>submit(event,tag));
  return submit(event,tag);
 };
 async function submit(event,tag){
  const {room,seq,id,server}=event;
  if(!live()||sent.has(tag))return;
  sent.add(tag);
  if(sent.size>512)sent.delete(sent.values().next().value);
  const finish=status=>report({tag,seq,status});
  const allowed=p=>(room.startsWith('dm/')?p.dm:p.group)&&!p.muted.includes(room)&&!p.muted.includes(server);
  if(ledger?.covered(event))return finish('read');
  const initial=desktopPrefs(uid);
  if(!allowed(initial))return finish('muted');
  let data={};
  if(initial.preview!=='hidden'){
   try{data=await resolve(event,initial.preview==='detail')}
   catch{data={}} // An unavailable decryption key must not expose unverified text.
   if(!data)return finish('stale');
  }
  if(!live())return finish('expired');
  if(ledger?.covered(event))return finish('read');
  const prefs=desktopPrefs(uid);
  if(!allowed(prefs))return finish('muted');
  const {preview,notifyOther}=prefs;
  if(preview==='detail'&&data.text&&!current(room,server))foreground?.({room,seq,text:data.text,sender:data.sender});
  const clip=(value,n)=>Array.from(value??'').slice(0,n).join('');
  try{
   const status=await host.notify({tag,preview,notifyOther,current:current(room,server),
    sender:preview==='hidden'?'':clip(data.sender,64),room:preview==='hidden'?'':clip(data.title,80),
    text:preview==='detail'?clip(data.text,240):''});
   if(live()&&event.receipt&&['reading','in-app','submitted'].includes(status))acknowledge?.(event.receipt);
   if(status==='submitted')await ledger?.remember(tag,event);
   finish(status);
   return status;
  }catch{sent.delete(tag);finish('os-error')}
 };
}

export function desktopRouting({uid,live,call,ledger,host}){
 const routes=ledger.routes;
 let generation=0,opening;
 const activate=async({detail:tag})=>{
  const route=routes.get(tag);
  if(!live())return;
  if(ledger.invites?.has(tag)){
   generation++;
   window.dispatchEvent(new CustomEvent('covo-open-inbox',{detail:{uid}}));
   return;
  }
  if(!route)return;
  const ticket=++generation;
  const attempt={tag,held:false};
  opening=attempt;
  const valid=()=>ticket===generation&&live()&&routes.get(tag)===route;
  const check=async()=>{
   if(!valid())return false;
   try{
    const answer=await call('push',{data:{op:'desktopDestination',...route}});
    return valid()&&answer?.ok===true;
   }catch{return false}
  };
  try{
   if(!await check()||!valid())return;
   const key=(route.room.startsWith('dm/')?'dm:':'c:')+route.room;
   const hold=()=>{
    attempt.held=true;
    return ()=>{if(opening===attempt)opening=undefined};
   };
   window.dispatchEvent(new CustomEvent('covo-desktop-destination',{detail:{
    uid,key,server:route.server,newTab:desktopPrefs(uid).newTab,check,valid,hold
   }}));
  }finally{
   if(opening===attempt&&!attempt.held)opening=undefined;
  }
 };
 // A protocol click can launch a cold process. The OS may already have
 // removed the clicked toast, before the encrypted route table is restored.
 let queued,disposed=false,ready=false,chain=Promise.resolve();
 const dispatch=()=>{
  if(!ready||disposed||!live()||!queued)return;
  const tag=queued;
  queued=undefined;
  void activate({detail:tag});
 };
 const mounted=()=>{ready=true;dispatch()};
 const take=()=>{
  if(!host?.activation)return;
  chain=chain.then(async()=>{
   await ledger.ready;
   if(disposed||!live())return;
   const tag=await host.activation();
   if(!disposed&&tag&&(routes.has(tag)||ledger.invites?.has(tag))){queued=tag;dispatch()}
   return tag;
  }).catch(()=>{});
  return chain;
 };
 window.addEventListener('covo-activation-pending',take);
 window.addEventListener('covo-desktop-mounted',mounted);
 window.addEventListener('covo-native-activation',activate);
 return {async reconcile(){
  const tag=await take();
  if(!disposed&&live())await ledger.reconcile(tag,()=>queued||opening?.tag);
 },dispose(){
  disposed=true;
  window.removeEventListener('covo-activation-pending',take);
  window.removeEventListener('covo-desktop-mounted',mounted);
  window.removeEventListener('covo-native-activation',activate);
  generation++;
 }};
}

// The vault is scoped to the authenticated account and device. Only route
// identifiers are recorded. A dismissed tag is never posted again on replay.
export function noticeLedger({local,host,call,live}){
 const key='desktop-notices/v1';
 // Reconnecting replaces the stream, but not this account's encrypted ledger.
 // Wait only for the same tag. A failed submission must not block its retry.
 const deliveries=new Map(),foregroundHandled=new Set();
 async function deliverOnce(tag,submit){
  const previous=deliveries.get(tag);
  const work=(previous?.catch(()=>{})??ready).then(()=>{
   if(closed||!live()||routes.has(tag)||dismissed.has(tag)||foregroundHandled.has(tag))return;
   return submit().then(status=>{
    // Reading and in-app events have no OS route. Keep only their opaque tags in memory.
    if(!closed&&(status==='reading'||status==='in-app')){
     foregroundHandled.add(tag);
     if(foregroundHandled.size>512)foregroundHandled.delete(foregroundHandled.values().next().value);
    }
   });
  });
  deliveries.set(tag,work);
  try{await work}
  finally{if(deliveries.get(tag)===work)deliveries.delete(tag)}
 }
 const routes=new Map(),dismissed=new Set(),invites=new Set();
 let writes=Promise.resolve(),closed=false;
 const ready=(async()=>{
  const record=await local?.get(key);
  if(closed||!record)return;
  for(const [tag,route] of record.routes)routes.set(tag,route);
  for(const tag of record.dismissed)dismissed.add(tag);
  for(const tag of record.invites??[])invites.add(tag);
 })().catch(()=>{});
 function save(){
  if(!local)return Promise.resolve();
  const snapshot={routes:[...routes],dismissed:[...dismissed]};
  if(invites.size)snapshot.invites=[...invites];
  writes=writes.then(()=>local.save(key,snapshot)).catch(()=>{});
  return writes;
 }
 function retire(tag){
  routes.delete(tag);
  dismissed.add(tag);
  if(dismissed.size>1024)dismissed.delete(dismissed.values().next().value);
 }
 const deleted=new Set();
 const postKey=(room,id)=>JSON.stringify([room,id]);
 async function withdraw({room,id}){
  if(closed||!live()||typeof room!=='string'||typeof id!=='string')return;
  deleted.add(postKey(room,id));
  if(deleted.size>1024)deleted.delete(deleted.values().next().value);
  await ready;
  await remove([...routes].filter(([,route])=>route.room===room&&route.id===id));
 }
 const readThrough=new Map();
 function covered({room,seq,id}){
  if(deleted.has(postKey(room,id)))return true;
  return seq<=(readThrough.get(room)??0);
 }
 async function read(rows){
  await ready;
  if(closed||!live())return;
  for(const {room,seq} of rows){
   if(typeof room!=='string'||!Number.isSafeInteger(seq)||seq<=0)continue;
   if(seq<=(readThrough.get(room)??0))continue;
   readThrough.delete(room);
   readThrough.set(room,seq);
   if(readThrough.size>1024)readThrough.delete(readThrough.keys().next().value);
  }
  await remove([...routes].filter(([,route])=>covered(route)));
 }
 async function remember(tag,{room,seq,id,epoch,server,since}){
  await ready;
  if(closed||covered({room,seq,id})||dismissed.has(tag)){
   await host?.history?.([tag]).catch(()=>{});
   return;
  }
  routes.set(tag,{room,seq,id,epoch,server,since});
  if(routes.size>512)retire(routes.keys().next().value);
  await save();
 }
 async function remove(entries){
  if(!entries.length)return;
  if(host?.history)await host.history(entries.map(([tag])=>tag));
  for(const [tag,route] of entries)if(routes.get(tag)===route)retire(tag);
  await save();
 }
 async function reconcile(clicked,pending){
  await ready;
  if(!host?.history||!routes.size||closed||!live())return;
  const snapshot=[...routes];
  const visible=new Set(await host.history());
  if(closed||!live())return;
  const check=[];
  let changed=false;
  for(const [tag,route] of snapshot){
   if(routes.get(tag)!==route)continue;
   if(tag===clicked||tag===pending?.())continue;
   if(!visible.has(tag)){retire(tag);changed=true}
   else check.push([tag,route]);
  }
  if(changed)await save();
  for(let i=0;i<check.length;i+=64){
   if(!live()||closed)return;
   const page=check.slice(i,i+64);
   const result=await call('push',{data:{op:'desktopSnapshot',items:page.map(([,r])=>r)}});
   if(!live()||closed||!Array.isArray(result?.keep)||!result.keep.every(n=>Number.isInteger(n)&&n>=0&&n<page.length))return;
   await remove(page.filter(([tag,r],n)=>!result.keep.includes(n)&&routes.get(tag)===r));
  }
 }
 async function rememberInvite(tag,stillPending){
  await ready;
  if(closed||!live()||!stillPending()){
   await host?.history?.([tag]).catch(()=>{});
   return;
  }
  invites.add(tag);
  await save();
 }
 async function pruneInvites(valid){
  await ready;
  const stale=[...invites].filter(tag=>!valid.has(tag));
  if(!stale.length)return;
  for(let i=0;i<stale.length;i+=512)await host?.history?.(stale.slice(i,i+512));
  for(const tag of stale)invites.delete(tag);
  await save();
 }
 async function clear(){
  await ready;
  closed=true;
  await Promise.all([remove([...routes]),pruneInvites(new Set())]);
  dismissed.clear();
  foregroundHandled.clear();
  await save();
 }
 return {ready,routes,invites,deliverOnce,rememberInvite,pruneInvites,remember,reconcile,clear,remove,read,covered,withdraw,
  known:tag=>dismissed.has(tag)||routes.has(tag)};
}
