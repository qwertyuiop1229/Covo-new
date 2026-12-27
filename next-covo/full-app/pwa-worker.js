self.addEventListener('push',event=>{
 const raw=event.data?.text?.(),ticket=/^[a-f0-9-]{36}$/.test(raw)?raw:undefined;
 event.waitUntil(self.registration.showNotification('Covo',{body:'新しいお知らせがあります。',tag:'next-covo',renotify:true,data:{received:Date.now(),ticket}}));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const received=event.notification.data?.received;
  const raw=event.notification.data?.ticket;
  const ticket=typeof raw==='string'&&/^[a-f0-9-]{36}$/.test(raw)?raw:undefined;
  const route=Number.isSafeInteger(received)&&received>0;
  const destination=route?'/?notice='+received+'#talk'+(ticket?'&ticket='+ticket:''):'/#talk';
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const tabs=windows.filter(w=>{
   if(!new URL(w.url).hash.startsWith('#talk')&&!new URL(w.url).hash.startsWith('#chat'))return false;
   const u=new URL(w.url);
   return u.origin===self.location.origin&&['/','/index.html','/admission.html'].includes(u.pathname);
  });
  tabs.sort((a,b)=>Number(b.visibilityState==='visible')-Number(a.visibilityState==='visible'));
  for(const tab of tabs)try{
   await tab.focus();
   if(route){
    const message={type:'covo-notice',received,...(ticket?{ticket}:{})};
    if(typeof MessageChannel==='undefined'||typeof tab.navigate!=='function')tab.postMessage(message);
    else if(!await deliverToTab(tab,message)){
     const url=new URL(tab.url);
     url.searchParams.set('notice',String(received));
     url.hash='#talk'+(ticket?'&ticket='+ticket:'');
     if(!await tab.navigate(url.href))continue;
    }
   }
   return;
  }catch{ /* closed while focusing */ }
  return self.clients.openWindow(destination);
 })());
});

self.addEventListener('message',event=>{
 if(event.data?.type==='SKIP_WAITING')event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));

function deliverToTab(tab,message){
 const {port1,port2}=new MessageChannel();
 return new Promise(resolve=>{
  const finish=delivered=>{clearTimeout(timeout);port1.close();resolve(delivered)};
  const timeout=setTimeout(()=>finish(false),650);
  port1.onmessage=event=>finish(event.data===true);
  try{tab.postMessage(message,[port2])}catch{finish(false)}
 });
}
