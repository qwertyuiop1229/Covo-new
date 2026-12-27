self.addEventListener('push',event=>{
 const raw=event.data?.text?.(),ticket=/^[a-f0-9-]{36}$/.test(raw)?raw:undefined;
 event.waitUntil(self.registration.showNotification('Covo',{body:'新しいお知らせがあります。',tag:'next-covo',renotify:true,data:{received:Date.now(),ticket}}));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const received=event.notification.data?.received;
  const ticket=event.notification.data?.ticket;
  const route=Number.isSafeInteger(received)&&received>0;
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const tabs=windows.filter(w=>{
   if(!new URL(w.url).hash.startsWith('#talk')&&!new URL(w.url).hash.startsWith('#chat'))return false;
   const u=new URL(w.url);
   return u.origin===self.location.origin&&['/','/index.html','/admission.html'].includes(u.pathname);
  });
  tabs.sort((a,b)=>Number(b.visibilityState==='visible')-Number(a.visibilityState==='visible'));
  for(const tab of tabs)try{
   await tab.focus();
   if(route)tab.postMessage({type:'covo-notice',received,...(ticket?{ticket}:{})});
   return;
  }catch{ /* closed while focusing */ }
  return self.clients.openWindow(route?'/?notice='+received+'#talk'+(ticket?'&ticket='+ticket:''):'/#talk');
 })());
});

self.addEventListener('message',event=>{
 if(event.data?.type==='SKIP_WAITING')event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
