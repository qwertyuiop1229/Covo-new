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

// Only the desktop registration retains public, immutable build outputs.
// Never intercept HTML, API calls, protected bundles, or private chat data.
if(self.location.search==='?windows=1'&&typeof desktopAssets!=='undefined'){
 const store='covo-desktop-static-v1';
 const key=hash=>self.location.origin+'/.covo-static/'+hash;
 const allowed=new Set(Object.values(desktopAssets).map(key));
 const digest=async response=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer())),n=>n.toString(16).padStart(2,'0')).join('');
 self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const cache=await caches.open(store);
  for(const req of await cache.keys())if(!allowed.has(req.url))await cache.delete(req);
 })().catch(()=>{})));
 self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET'||req.cache!=='default'||req.headers.has('range')||req.headers.has('authorization'))return;
  const url=new URL(req.url);
  const hash=desktopAssets[url.pathname+url.search];
  if(url.origin!==self.location.origin||!hash)return;
  event.respondWith((async()=>{
   const cache=await caches.open(store).catch(()=>null);
   if(!cache)return fetch(req);
   const path=key(hash);
   const hit=await cache.match(path).catch(()=>null);
   if(hit&&await digest(hit).catch(()=>null)===hash)return hit;
   const response=await fetch(req);
   if(response.status===200&&!response.redirected&&response.headers.get('cache-control')?.includes('immutable')&&
      await digest(response).catch(()=>null)===hash)await cache.put(path,response.clone()).catch(()=>{});
   return response;
  })());
 });
}
