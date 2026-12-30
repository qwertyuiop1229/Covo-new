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

export function desktopDelivery({uid,host,live,current,resolve,report,remember}){
 const sent=new Set();
 return async event=>{
  const {room,seq,id,epoch,actor,server}=event;
  if(!live()||!room||!id||actor===uid||!Number.isSafeInteger(seq)||seq<=0||!Number.isSafeInteger(epoch))return;
  const tag=await noticeTag(uid,event);
  if(!live()||sent.has(tag))return;
  sent.add(tag);
  if(sent.size>512)sent.delete(sent.values().next().value);
  const finish=status=>report({tag,seq,status});
  const allowed=p=>(room.startsWith('dm/')?p.dm:p.group)&&!p.muted.includes(room)&&!p.muted.includes(server);
  const initial=desktopPrefs(uid);
  if(!allowed(initial))return finish('muted');
  let data={};
  if(initial.preview!=='hidden'){
   try{data=await resolve(event,initial.preview==='detail')}
   catch{data={}} // An unavailable decryption key must not expose unverified text.
   if(!data)return finish('stale');
  }
  if(!live())return finish('expired');
  const prefs=desktopPrefs(uid);
  if(!allowed(prefs))return finish('muted');
  const {preview,notifyOther}=prefs;
  const clip=(value,n)=>Array.from(value??'').slice(0,n).join('');
  try{
   const status=await host.notify({tag,preview,notifyOther,current:current(room,server),
    sender:preview==='hidden'?'':clip(data.sender,64),room:preview==='hidden'?'':clip(data.title,80),
    text:preview==='detail'?clip(data.text,240):''});
   if(status==='submitted'&&live())remember?.(tag,event);
   finish(status);
  }catch{sent.delete(tag);finish('os-error')}
 };
}

export function desktopRouting({uid,live,call}){
 const routes=new Map();
 const remember=(tag,{room,seq,id,epoch,server,since})=>{
  routes.set(tag,{room,seq,id,epoch,server,since});
  if(routes.size>512)routes.delete(routes.keys().next().value);
 };
 let generation=0;
 const activate=async({detail:tag})=>{
  const route=routes.get(tag);
  if(!live()||!route)return;
  const ticket=++generation;
  const valid=()=>ticket===generation&&live()&&routes.get(tag)===route;
  const check=async()=>{
   if(!valid())return false;
   try{
    const answer=await call('push',{data:{op:'desktopDestination',...route}});
    return valid()&&answer?.ok===true;
   }catch{return false}
  };
  if(!await check())return;
  const key=(route.room.startsWith('dm/')?'dm:':'c:')+route.room;
  window.dispatchEvent(new CustomEvent('covo-desktop-destination',{detail:{
   uid,key,server:route.server,newTab:desktopPrefs(uid).newTab,check,valid
  }}));
 };
 window.addEventListener('covo-native-activation',activate);
 return {remember,dispose(){
  window.removeEventListener('covo-native-activation',activate);
  routes.clear();
 }};
}
