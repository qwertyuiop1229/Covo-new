import {arrival,draftSignal,carry,receiptInterval,typingFallback,observeTyping,fullIndicator,receiptOffset} from './channel-traffic.mjs';
import {prepareChannel} from './channel-auto.mjs';
import {sender,downloadFor,attachmentPicker,attachmentView,upload,attachmentPending,uploadingAttachment} from './channel-file-ui.mjs';
import {fileInfo,label} from './media-file.mjs';
import {changes} from './channel-window.mjs';
import {sealPost,openPost,postKeyCache} from './channel-crypto.mjs';
// History pages can carry per-row proof without a cursor (older pages,
 // incremental publishes). Propagate that proof only inside one roster.
export function mergeReaderProof(lines){
 const byEpoch=new Map();
 for(let i=lines.length-1;i>=0;i--){
  const line=lines[i];
  if(!line.mine||!line.valid||!line.epoch)continue;
  let readers=byEpoch.get(line.epoch);
  if(!readers)byEpoch.set(line.epoch,readers=new Set());
  for(const name of line.read)readers.add(name);
  for(const name of readers)line.read.add(name);
 }
}
export function applyReceipt(lines,c,epoch){
 for(const line of lines){
  // Cross a roster change only with proof for this exact reading device.
  const covered=line.epoch===epoch||(line.mine&&line.valid&&line.epoch<epoch&&c.readerDevice&&line.readableBy?.has(c.readerDevice));
  if(line.seq<=c.seen&&covered&&(c.actorUid?line.actor!==c.actorUid:line.name!==c.actor))line.read.add(c.actor);
 }
}
// Missing half-open sequence ranges, newest first. A targeted window can
// split a range without moving the live tail or hiding intervening posts.
export function coverHistory(gaps,start,end){
 return gaps.flatMap(([lo,hi])=>end<=lo||start>=hi?[[lo,hi]]:[
  ...(hi>end?[[end,hi]]:[]),...(start>lo?[[lo,start]]:[])
 ]);
}
export function channelUI({desktop=false,receiptPaused=()=>false,secondary,profiles,nickname=()=>undefined,nameColors=()=>({}),notify=message=>{hint.textContent=message},local,leave,call:request,client,keys,agreement,sign,live,run,chat,hint,form,action}){
 let state;
 const call=(op,p,...args)=>request(op,op==="channel"?carry(state,p,Date.now()):p,...args);
 const queue=changes(run,()=>state&&live()&&!document.hidden?load(state.room):undefined);
 function close(){clearTimeout(state?.tail);clearTimeout(state?.typingTimer);clearTimeout(state?.timeoutEnd);clearTimeout(state?.recheck);clearTimeout(state?.flush);state?.observer?.disconnect();if(state)leave();queue.reset();state=null;chat.replaceChildren()}
 function resumeReceipts(){
  const s=state,viewport=s?.log?.viewport?.()??s?.log;
  if(!s?.observer||!viewport?.isConnected||document.hidden||!document.hasFocus())return;
  // A delayed acknowledgement can fire while the tab is hidden. Its
  // position is already in s.seen, so re-observing alone will skip it.
  if(s.refreshOnFocus){
   s.refreshOnFocus=false;
   void run(async()=>{if(state===s&&live())await load(s.room,{catchUp:true})});
  }
  if(pending(s))scheduleReceipt(s);
  for(const row of viewport.querySelectorAll('[data-seq]')){
   if(row.closest('[data-mine=true]')||Number(row.dataset.seq)<=Math.max(s.sent,s.seen))continue;
   s.observer.unobserve(row);
   s.observer.observe(row);
  }
 }
 function starting(){
  const s=state;
  if(!s||s.ready===s.epoch)return;
  clearTimeout(s.recheck);
  s.recheck=setTimeout(()=>{if(state===s)prepare()},121000);
 }
 function prepare(){
  const s=state;
  if(!s||document.hidden||!live())return;
  if(s.running){s.again=true;return}
  const epoch=s.epoch;
  void prepareChannel(s,keys,sign,call,()=>state===s&&live()&&!document.hidden,
   reload=>{if(state===s&&live()&&!document.hidden)void run(()=>reload?load(s.room):prepare())})
   .catch(error=>{
    if(state!==s||!live()||document.hidden||s.epoch!==epoch)return;
    if(error.message==='changed'){
     if(s.prepareRefreshEpoch===epoch)return;
     s.prepareRefreshEpoch=epoch;
     void run(()=>state===s&&s.epoch===epoch?load(s.room,{catchUp:true}):undefined,false);
    }else if(error.message!=='membership'&&s.prepareNoticeEpoch!==epoch){
     s.prepareNoticeEpoch=epoch;
     notify('鍵の準備を再開できませんでした。');
    }
   })
   .finally(()=>{if(s.again){s.again=false;if(state===s)prepare()}});
 }
 function notice(s,c){
  const target=s.lines.find(l=>l.seq===c.seq&&(!c.id||c.id===l.id));
  if(c.likes&&target&&c.version>=target.version){
   target.version=c.version;
   target.masks=c.masks;target.likes=new Set(c.likes);
   if(target.toggle?.isConnected&&target.account){
    target.toggle.textContent=target.likes.has(target.account)?'いいねを取り消す':'♡ いいね';
   }
  }
  if(c.seen&&c.actor){
   if(c.actorUid===keys.uid)s.hasOwnCursor=true;
   if(c.actorUid===keys.uid&&c.seen>s.sent){
    s.sent=c.seen;
    if(!c.snapshot){
     s.nextAck=Date.now()+receiptInterval(s,Date.now());
     clearTimeout(s.flush);s.flush=null;
     if(s.seen>s.sent)scheduleReceipt(s);
    }
   }
   const anchor=s.lines.find(l=>l.seq===c.seen);
   const epoch=c.epoch??anchor?.epoch;
   if(epoch===undefined)return;
   let readers=s.readCursors.get(epoch);
   if(!readers)s.readCursors.set(epoch,readers=new Map());
   const key=(c.actorUid??c.actor)+':'+(c.readerDevice??'');
   if((readers.get(key)?.seen??0)<=c.seen)readers.set(key,c);
   applyReceipt(s.lines,c,epoch);
  }
 }
 function badges(s){
  if(s.repaint&&s.log?.isConnected){s.repaint();return}
  for(const l of s.lines){
   if(!l.badge)continue;
   const v=[l.mine&&l.read.size?'既読 '+l.read.size:'',l.likes.size?'♥ '+l.likes.size:''].filter(Boolean).join('　');
   if(l.badge.textContent!==v)l.badge.textContent=v;
   if(l.info?.isConnected)l.info.textContent='既読 '+l.read.size+'　'+[...l.read].map(n=>'@'+n).join('、')+'\nいいね '+l.likes.size+'　'+[...l.likes].map(n=>'@'+n).join('、');
  }
 }
 async function push(delta){
  const s=state;
  if(!live()||s?.room!==delta.room)return;
  if(delta.change){
   if(delta.epoch===s.epoch&&s.revision===delta.revision){if(delta.ackDevice&&delta.change.seen>s.sent)s.lastAckDevice=delta.ackDevice;notice(s,delta.change);badges(s)}
   return;
  }
  // Briefly hidden tabs keep the socket. Apply authorized receipt changes
  // above even in that interval, without marking any new message as seen.
  if(document.hidden){
   if(delta.resync||delta.row)s.refreshOnFocus=true;
   // A hidden tray window must not advance the timeline or its read cursor.
   // Keep only recent recipient ciphertext until the authorized notice arrives.
   if(desktop&&delta.row&&delta.revision===s.revision&&delta.row.epoch===s.epoch){
    const cache=s.previewRows??=new Map();
    cache.set(delta.row.id,{row:delta.row,revision:s.revision,at:Date.now()});
    if(cache.size>8)cache.delete(cache.keys().next().value);
   }
   return;
  }
  if(delta.row&&delta.revision===s.revision&&delta.row.epoch===s.epoch){
   if(delta.row.seen){notice(s,{actorUid:delta.row.uid,actor:delta.row.name,seen:delta.row.seen,readerDevice:delta.row.device,epoch:delta.row.seenEpoch});badges(s)}
   if(delta.row.seq<=s.after)return;
   if(delta.row.seq===s.after+1){arrival(s,Date.now());return load(s.room,{delta})}
  }
  // An unbound socket can receive a notice while the initial HTTP history
  // is in flight. Its committed cursor may already be in that history.
  if(delta.resync&&Number.isSafeInteger(delta.after)&&delta.after>0&&delta.after<=s.after&&
   delta.epoch===s.epoch&&delta.revision===s.revision)return;
  return load(s.room,{catchUp:true});
 }
 // Record a committed sibling receipt as it arrives, even if the render
 // queue is busy. Only the exact active room and permission epoch qualify.
 function confirmSibling(delta){
  const s=state,c=delta.change;
  if(!s||s.room!==delta.room||s.epoch!==delta.epoch||s.revision!==delta.revision||
     c?.actorUid!==keys.uid||c.epoch!==s.epoch||!Number.isSafeInteger(c.seen)||c.seen<=s.sent)return;
  s.siblingSeen=Math.max(s.siblingSeen??0,c.seen);
 }
 function pending(s){
  if(receiptPaused())return;
  if(s.seen<=s.sent)return;
  if(s.seen<=(s.siblingSeen??0)&&s.lines.some(line=>line.seq===s.seen&&line.epoch===s.epoch))return;
  return s.seen;
 }
 // Trailing acknowledgement only for visible activity. Continuous traffic
 // already carries the cursor on the next history or publish request.
 function mark(s,seq){
  if(seq<=s.seen)return;
  s.seen=seq;
  clearTimeout(s.tail);
  // Only after a sustained burst: let the last visible message catch up
  // without waiting for the next two-minute window. No idle polling.
  if(s.roster?.length>=60&&s.burst>=3&&s.nextAck>Date.now()+6000){
   s.tail=setTimeout(()=>{
    if(s!==state||!live()||document.hidden||!pending(s))return;
    clearTimeout(s.flush);s.flush=null;s.nextAck=0;
    scheduleReceipt(s);
   },4200);
  }
  scheduleReceipt(s);
 }
 // Keep the cursor for the first authorized history request on reconnect.
 // An old timer must not send a standalone receipt as the network returns.
 function pauseReceipts(){
  if(!state)return;
  clearTimeout(state.flush);state.flush=null;
  clearTimeout(state.tail);state.tail=null;
 }
 function scheduleReceipt(s){
  if(s.flush||!pending(s)||navigator.onLine===false)return;
  const own=s.roster.filter(x=>x.uid===keys.uid);
  const rank=own.findIndex(x=>x.device===keys.deviceId);
  const previous=own.findIndex(x=>x.device===s.lastAckDevice);
  const wait=Math.max(s.roster.length<=4?900:1800,(s.nextAck??0)-Date.now())+receiptOffset(s,rank,previous,own.length,secondary,Date.now());
  const ticket=s.flush=setTimeout(()=>void run(async()=>{
   if(ticket!==s.flush)return;
   s.flush=null;
   const seen=pending(s);
   if(!seen||!live()||s!==state||document.hidden||navigator.onLine===false)return;
   let r;
   try{r=await call('channel',{room:s.room,cmd:'seen',push:true,seen,epoch:s.epoch,client})}
   catch(error){
    // Keep the pending cursor for the reconnect history request. A failed
    // background acknowledgement must not clear the open channel.
    if(error instanceof TypeError)return;
    throw error;
   }
   if(!live()||s!==state)return;
   if(r.error)return load(s.room);
   if(seen>=s.sent)s.lastAckDevice=keys.deviceId;
   s.sent=Math.max(s.sent,seen);s.nextAck=Date.now()+receiptInterval(s,Date.now());
  }),wait);
 }
 async function details(s,l,options,on){
  const seen=pending(s);
  const r=await call('channel',{room:s.room,cmd:on===undefined?'activity':'like',epoch:s.epoch,client,seq:l.seq,seen,on});
  if(!live()||state!==s||!options.isConnected)return;
  if(r.error||r.id!==l.id){options.remove();return load(s.room)}
  if(seen)s.sent=Math.max(s.sent,seen);
  options.replaceChildren();
  const info=document.createElement('small');
  info.style.cssText='display:block;color:var(--muted);padding:8px 0';
  info.textContent='既読 '+r.seen.length+'　'+r.seen.map(n=>'@'+n).join('、')+'\nいいね '+r.likes.length+'　'+r.likes.map(n=>'@'+n).join('、');
  options.append(info);l.info=info;for(const reader of r.seen??[])l.read.add(reader);mergeReaderProof(s.lines);l.account=r.account;notice(s,{...r,seq:l.seq});badges(s);
  if(s.role!=='reader'){
   action(options,l.likes.has(l.account)?'いいねを取り消す':'♡ いいね',()=>details(s,l,options,!l.likes.has(l.account)));
   l.toggle=options.lastElementChild;
  }
 }
 async function readPins(s,before){
  const epoch=s.epoch,revision=s.revision;
  const result=await call('channel',{room:s.room,client,cmd:'pins',before,since:s.since,epoch,revision});
  if(!live()||state!==s||result.error||result.epoch!==epoch||s.epoch!==epoch||before&&(result.reset||s.revision!==revision))throw Error('changed');
  return result;
 }
 async function pins(s,before){
  const r=await readPins(s,before);
  if(!live()||state!==s)return;
  if(r.error||r.reset||r.epoch!==s.epoch)return load(s.room);
  if(!before)s.panel.replaceChildren();
  s.panel.hidden=false;
  for(const row of r.page.reverse()){
   const line=document.createElement('p');
   try{line.textContent='@'+row.name+'　'+label(await openPost(s.room,row,keys,agreement))}
   catch{line.textContent='この投稿を確認できませんでした。'}
   if(!live()||state!==s)return;
   s.panel.append(line);
   if(['owner','mod'].includes(s.role))action(line,'解除',()=>load(s.room,{edit:{cmd:'pin',id:row.id,on:false}}));
  }
  if(!r.page.length&&!before)s.panel.textContent='ピン留めされた投稿はありません。';
  if(r.more){const older=action(s.panel,'さらに表示',async()=>{older.remove();await pins(s,r.first)})}
 }
 async function load(room,options){
  if(!state?.log||state.room!==room)chat.dataset.nextLoading='';
  try{return await loadThread(room,options)}
  finally{delete chat.dataset.nextLoading}
 }
 function catchUpFields(s){
  return s?.after?{...(s.lines.some(l=>l.readableBy)?{cross:true}:{}),compactKeys:true,emptyDelta:true,receiptDelta:true,receiptVersion:s.receiptVersion??null,receiptSize:s.receiptSize??null}:{};
 }
 function historyRequest(room){
  const s=state?.room===room?state:undefined;
  return {room,push:true,epoch:s?.epoch,since:s?.since,revision:s?.revision,after:s?.after??0,
   seen:s?pending(s):undefined,...catchUpFields(s),cursors:Date.now()>=(s?.nextCursors??0)};
 }
 async function loadThread(room,{restored,post,before,around,floor,scan,forward,edit,delta,catchUp,initialHistory,initialSeen}={}){
  if(state?.room!==room){close();state={room,local,lines:[],readCursors:new Map(),after:0,seen:0,sent:0}}
  const s=state;
  const seen=initialHistory?initialSeen:(!edit&&!before&&!delta)?pending(s):undefined;
  let result=initialHistory??(delta?{revision:s.revision,epoch:s.epoch,since:s.since,role:s.role,page:[delta.row],last:delta.row.seq}:await call('channel',{room,push:true,seen,cursors:before?'page':Date.now()>=(s.nextCursors??0),cmd:post?'publish':'history',client,post,...edit,...(s.lines.some(l=>l.readableBy)?{cross:true}:{}),revision:restored?-1:s.revision,epoch:s.epoch,since:s.since,after:before||restored?0:s.after,before,around,floor,scan,compactKeys:!!before||undefined,forward,...(catchUp?catchUpFields(s):{})}));
  if(!live()||state!==s)return;
  if(!delta&&!before&&!post&&!edit)s.refreshOnFocus=false;
  if(!delta){
   clearTimeout(s.timeoutEnd);
   if(result.remaining>0)s.timeoutEnd=setTimeout(()=>{
    if(state===s&&live()&&!document.hidden)void run(()=>load(room));
   },result.remaining*1000+100);
  }
  if(result.error){
   if(result.error==='changed'){
    if(post||edit){
     await load(room,{catchUp:true});
     return false;
    }
   }
   close();throw Error('membership');
  }
  if(!s.after&&!s.log&&!before&&!post&&!edit&&!delta&&result.more){
   const cursor=Math.max(0,...(result.cursors??[]).filter(c=>c.uid===keys.uid).map(c=>c.seq));
   // New unread history may start before the latest page. Load the retained
   // recent window only when the current page cannot contain the boundary.
   for(let pages=1;pages<4&&cursor>0&&result.more&&result.first>cursor+1;pages++){
    const older=await call('channel',{room,cmd:'history',client,push:true,cursors:'page',
     revision:result.revision,epoch:result.epoch,since:result.since,before:result.first});
    if(!live()||state!==s)return;
    if(older.error||older.reset||older.since!==result.since||older.epoch!==result.epoch||older.role!==result.role||older.revision!==result.revision){
     if(older.error==='membership'){close();throw Error('membership')}
     break;
    }
    if(!older.first||older.first>=result.first)break;
    result={...result,page:[...older.page,...result.page],first:older.first,more:older.more};
   }
  }
  if(seen)s.sent=Math.max(s.sent,seen);
  if(around&&!result.reset&&!result.contextEnd)return false;
  if(s.since!==result.since||s.epoch!==result.epoch){clearTimeout(s.flush);s.flush=null;clearTimeout(s.tail);s.sent=s.seen=s.nextAck=s.burst=s.typingUntil=0;s.hasOwnCursor=false;s.lastAckDevice=null;s.typists?.clear()}
  if(result.reset||s.epoch!==result.epoch){
   if(s.epoch!==result.epoch&&s.files?.length){s.files=[];await s.checkpoint().catch(()=>{});s.draw();notify("参加状況が変わったため添付を選び直してください。")}
   if(s.panel){s.panel.replaceChildren();s.panel.hidden=true}
   if(s.reply&&s.since!==result.since){
    s.reply=null;s.quote?.replaceChildren();s.replyExpired=true;
    if(s.quote)s.quote.textContent='投稿や参加状況が変わりました。もう一度返信元を選んでください。';
   }
  }
  if(result.rights!==undefined)s.rights=result.rights;
  if(s.revision!==result.revision||s.epoch!==result.epoch||s.since!==result.since){s.siblingSeen=0;s.previewRows?.clear()}
  s.revision=result.revision;
  if(result.reset)before=undefined;
  if(result.reset||s.since!==result.since){
   s.receiptVersion=undefined;
   s.receiptSize=undefined;
   s.lines=[];s.readCursors.clear();s.first=s.after=0;
   if(s.since!==result.since){chat.replaceChildren();s.log=null;}else if(s.log)s.log.replaceChildren();
  }
  s.epoch=result.epoch;s.since=result.since;
  if(result.roster){s.roster=result.roster;s.poolJoin=result.poolJoin===true;}
  if(!before&&!delta){
   if(post||s.after>0)queue.marked(s.roster.length);
   else queue.reset();
  }
  const eligibility=new Map();
  for(const row of result.page)if(row.readableBy){
   eligibility.set(row.epoch,new Set(row.readableBy.map(i=>s.roster[i]?.device).filter(Boolean)));
  }
  const known=before?new Set(s.lines.map(line=>line.id)):null;
  const pendingRows=result.page.filter(row=>!known?.has(row.id));
  const lines=[];
  const keyCache=postKeyCache();
  // Bound simultaneous ciphertext and decompression buffers per page.
  for(let start=0;start<pendingRows.length;start+=8){
   if(!live()||state!==s)return;
   const batch=await Promise.all(pendingRows.slice(start,start+8).map(async row=>{
    let body,valid=true;
    try{body=await openPost(room,result.scanKeys?{...row,pub:result.scanKeys[row.device]}:row,keys,agreement,keyCache)}
    catch{valid=false;body='この投稿を確認できませんでした。'}
    return {valid,readableBy:eligibility.get(row.epoch),actor:row.uid,posted:row.posted,batch:fileInfo(body)?.batch,epoch:row.epoch,read:new Set(row.readers),version:row.likes_version??0,masks:JSON.parse(row.likes||'[]'),likes:new Set(JSON.parse(row.likes||'[]').filter(([,mask])=>mask&2).map(([name])=>name)),reply:row.reply,seq:row.seq,id:row.id,pinned:!!row.pinned,name:row.name,mine:row.uid===keys.uid,body:label(body),payload:fileInfo(body)?body:null};
   }));
   lines.push(...batch);
  }
  if(!live()||state!==s)return;
  const append=!before&&s.after>0;
  if(!append){
   if(before){
    const start=result.more&&!forward?result.first:floor||0;
    const end=result.more&&forward?result.last+1:result.contextEnd||before;
    s.gaps=coverHistory(s.gaps,start,end);
   }else s.gaps=result.more&&result.first?[[0,result.first]]:[];
   const oldest=s.gaps.at(-1);
   s.first=oldest?.[0]===0?oldest[1]:undefined;s.older=!!s.first;
  }
  s.after=Math.max(s.after,result.last||0);
  for(const [epoch,readers] of s.readCursors)for(const cursor of readers.values())applyReceipt(lines,cursor,epoch);
  s.lines=before?[...lines,...s.lines].sort((a,b)=>a.seq-b.seq):[...s.lines,...lines];
  if(lines.length)mergeReaderProof(s.lines);
  if(result.cursors||result.receiptVersion!==undefined)s.receiptVersion=result.receiptVersion;
  if(result.cursors&&!result.receiptDelta)s.receiptSize=result.receiptSize;
  if(result.cursors){s.nextCursors=Date.now()+120000;for(const c of result.cursors)notice(s,{seen:c.seq,readerDevice:c.readerDevice,actor:c.name,actorUid:c.uid,snapshot:true,epoch:c.epoch})}
  const viewport=s.log?.viewport?s.log.viewport():s.log;
  if(append&&lines.length&&!s.scanning&&s.lines.length>150&&(!s.log||viewport&&viewport.scrollHeight-viewport.clientHeight-viewport.scrollTop<36)){
   s.lines=s.lines.slice(-120);
   const cut=s.lines[0].seq;
   s.gaps=[...s.gaps.filter(([lo])=>lo>=cut),[0,cut]];
   s.first=cut;s.older=true;
  }
  if(append&&result.more)return load(room,{catchUp});
  if(!s.log?.isConnected||(s.role==='reader')!==(result.role==='reader')){
   s.role=result.role;chat.replaceChildren();
   if(!chat.parentElement.renderThread){
    s.panel=document.createElement('section');s.panel.hidden=true;
    s.panel.style.cssText='overflow:auto;max-height:23dvh;overflow-wrap:anywhere';
    action(chat,'ピン留め一覧',()=>s.panel.hidden?pins(s):s.panel.hidden=true);
    chat.append(s.panel);
   }
   s.observer?.disconnect();
   s.observer=new IntersectionObserver(entries=>{
    if(!live()||state!==s||document.hidden||!document.hasFocus())return;
    for(const e of entries)if(e.isIntersecting&&e.intersectionRatio>=0.75&&e.target.isConnected)mark(s,Number(e.target.dataset.seq));
   },{threshold:0.75});
   s.log=document.createElement('div');s.log.setAttribute('role','log');
   if(!chat.parentElement.renderThread){
    const log=s.log;
    let lastTop=0,loading=false;
    function nearStart(){
     if(loading||state!==s||s.log!==log||document.hidden||!navigator.onLine||!s.older||!s.first||log.scrollTop>log.clientHeight)return;
     loading=true;
     const before=s.first;
     void run(async()=>{
      if(state===s&&s.log===log&&s.first===before)await load(room,{before});
     }).finally(()=>{loading=false});
    }
    log.addEventListener('scroll',()=>{
     if(log.scrollTop<lastTop)nearStart();
     lastTop=log.scrollTop;
    },{passive:true});
    log.addEventListener('wheel',e=>{if(e.deltaY<0)nearStart()},{passive:true});
   }
   const note=document.createElement('small');note.style.display='block';note.style.color='var(--muted)';
   note.textContent='投稿をタップすると操作できます。最新100件・ピン留め・返信元を除き、7日後から自動で削除します。';
   if(!chat.parentElement.renderThread)chat.append(note);
   s.log.style.cssText='max-height:42dvh;overflow:auto;overflow-wrap:anywhere;margin:12px 0';
   s.quote=document.createElement('small');chat.append(s.log,s.quote);
   if(s.role==='reader'){const note=document.createElement('p');note.textContent='このチャンネルは閲覧のみです。';chat.append(note)}
   else s.input=form(chat,'一般のメッセージ','一般にメッセージを送る','送信',async (body,id)=>{
    if(state!==s||s.role==='reader')return;
    if(s.replyExpired){
     s.replyExpired=false;
     s.quote.textContent='返信先が解除されました。通常の投稿として送るには、もう一度送信してください。';
     throw Error('channelChanged');
    }
    if(s.files.length){
     try{
      await upload(s,call,async (text,f)=>{
       const post=f.attempt??=await sealPost(room,s.epoch,s.roster,keys,sign,text);
       await s.checkpoint();
       if(await load(room,{post})===false){f.attempt=null;throw Error('changed')}
       f.post=post;
      },()=>state===s&&live());
     }catch(e){
      s.warn(e.message==='media-limit'?'今日の添付の上限に達しました。日本時間の午前9時以降に再開できます。':'添付の送信が完了していません。送信を押すと再試行します。');
      throw Error('channelChanged');
     }
    }
    if(!body){s.lastFile=null;return}
    const epoch=s.epoch,since=s.since,reply=s.lastFile||s.reply;
    const postId=id??crypto.randomUUID();
    const linkedAttachment=!!s.lastFile;
    const publish=async()=>load(room,{post:await sealPost(room,s.epoch,s.roster,keys,sign,body,reply,postId)});
    if(await publish()===false){
     if(state===s&&s.lines.some(line=>line.id===postId&&line.mine&&line.valid))return;
     // Retry only after an explicit conflict and a newly authorized roster.
     if(linkedAttachment||state!==s||!live()||s.role==='reader'||s.since!==since||s.epoch===epoch||
      !s.roster.some(member=>member.device===keys.deviceId)||await publish()===false)throw Error('channelChanged');
    }
    s.lastFile=null;s.reply=null;s.quote.replaceChildren();
   });
   if(s.role!=='reader')await attachmentPicker(s,hint,action);
  }else s.role=result.role;
  const panel=chat.parentElement;
  if(panel.renderThread){
   const valid=()=>state===s&&live()&&s.log?.isConnected;
   const epoch=s.epoch;
   const canSend=s.role!=='reader',manage=['owner','mod'].includes(s.role);
   const act=fn=>async()=>{
    let ok=false;
    await run(async()=>{if(valid()){try{ok=(await fn())!==false}catch{}}});
    return ok;
   };
   s.repaint=()=>{
    if(!valid())return;
    const me=panel.closest('[data-handle]')?.dataset.handle;
    const edge=s.first;
    const revision=s.revision;
    const page=([floor,before],scan=false,forward=false,signal)=>act(()=>{
     if(signal?.aborted)return true;
     if(s.revision!==revision||s.epoch!==epoch)return false;
     if(!s.gaps.some(([lo,hi])=>lo===floor&&hi===before))return true;
     return load(room,{before,floor,scan,forward});
    });
    const gaps=new Map();
    for(const gap of s.gaps)if(gap[0]){
     const next=s.lines.find(line=>line.seq>=gap[1]);
     if(next)gaps.set(next.id,{cursor:gap.join("/"),load:page(gap),forward:page(gap,false,true)});
    }
    const searchGap=s.gaps[0];
    const history=searchGap?{
     cursor:searchGap.join('/'),scan:signal=>page(searchGap,true,false,signal)(),
     seek:id=>act(async()=>{
      if(s.revision!==revision||s.epoch!==epoch)return false;
      if(!s.lines.some(line=>line.id===id)&&s.gaps.length)
       await load(room,{before:s.gaps[0][1],around:id});
      return valid()&&s.lines.some(line=>line.id===id&&line.valid);
     })(),
     searching:on=>{if(valid())s.scanning=on}
    }:undefined;
    panel.renderThread(s.log,{linkCard:(url,signal)=>call("linkCard",{url},signal),uid:keys.uid,me,selfName:me,profiles:profiles?.(),nameColors:nameColors(),room,viewScope:s.since,title:chat.dataset.channelName,direct:false,readThrough:s.hasOwnCursor?s.sent:undefined,history,older:s.older&&edge?{cursor:edge,load:page([0,edge])}:undefined,manage:!!s.rights,rights:s.rights,epoch,art:async data=>{if(!valid()||epoch!==s.epoch)throw Error("changed");const r=await call("channel",{...data,room,epoch,cmd:"art",client});if(!valid()||epoch!==s.epoch||r.error)throw Error("changed");return r},observer:s.observer,locked:false,
     loadPins:async before=>{
      let result;
      // Share the operation queue with pin/unpin so the list never reads ahead of a local edit.
      await run(async()=>{if(valid())result=await readPins(s,before)},false);
      if(!result)throw Error('changed');
      const entries=await Promise.all(result.page.map(async row=>{
       let body;
       try{body=label(await openPost(room,row,keys,agreement))}
       catch{body='この投稿を確認できませんでした。'}
       return {id:row.id,label:'@'+(nickname(row.uid)||row.name)+' · '+body,
        unpin:manage?act(()=>load(room,{edit:{cmd:'pin',id:row.id,on:false}})):undefined};
      }));
      if(!valid()||result.epoch!==s.epoch)throw Error('changed');
      return {entries,next:result.more?result.first:undefined};
     },
     decryptFailed:s.lines.some(l=>!l.valid),...attachmentPending(s,valid,run),send:canSend?sender(s,valid,run,()=>s.repaint()):undefined,
     rows:s.lines.map(l=>({...l,gap:gaps.get(l.id),name:nickname(l.actor)||l.name,read:[...l.read],likes:[...l.likes],seq:l.valid?l.seq:0,
      uploading:uploadingAttachment(s,l.id),
      open:l.payload?downloadFor(s,l,call,valid):undefined,
      thumbnail:l.payload?downloadFor(s,l,call,valid,true):undefined,
      pin:l.valid&&manage?()=>run(async()=>{if(valid())await load(room,{edit:{cmd:'pin',id:l.id,on:!l.pinned}})}):undefined,
      remove:l.valid&&(manage||l.mine&&canSend)?act(()=>load(room,{edit:{cmd:'remove',id:l.id}})):undefined,
      react:l.valid&&canSend?(bit,on)=>act(async()=>{
       const seen=pending(s);
       const r=await call('channel',{room,cmd:'like',epoch:s.epoch,client,seq:l.seq,seen,bit,on});
       if(!valid())return false;
       if(r.error||r.id!==l.id){await load(room);return false}
       if(seen)s.sent=Math.max(s.sent,seen);
       for(const reader of r.seen??[])l.read.add(reader);mergeReaderProof(s.lines);notice(s,{...r,seq:l.seq});badges(s);
      })():undefined
     }))
    })
   };
   s.repaint();if(!delta&&!post&&!before&&!edit)prepare();return true;
  }
  const log=s.log,prev=log.scrollHeight,top=log.scrollTop;
  const bottom=!prev||prev-top-log.clientHeight<36;
  if(!append||lines.length||log.childElementCount!==s.lines.length){
   const extend=delta&&append&&log.childElementCount>0&&log.childElementCount+lines.length===s.lines.length;
   if(!extend){s.observer.disconnect();log.replaceChildren()}
   if(!s.lines.length)log.textContent='まだこの端末で読める投稿はありません。';
   for(const l of extend?lines:s.lines){
    const item=document.createElement('p'),author=document.createElement('strong');
    item.style.cssText='white-space:pre-wrap;margin:0 0 12px;line-height:1.55';
    author.textContent=(l.pinned?'📌 ':'')+'@'+l.name;author.style.color=nameColors()[l.actor]??sameColor(l.mine);
    if(l.reply){
     const parent=s.lines.find(x=>x.id===l.reply);
     const quote=document.createElement('small');
     quote.textContent=parent?'↳ @'+parent.name+'　'+parent.body.slice(0,50):'↳ 返信元は表示されていません';
     item.append(quote,document.createElement('br'));
    }
    const body=document.createElement('span');body.textContent=l.body;item.append(author,document.createElement('br'),body);log.append(item);
    l.badge=document.createElement('small');l.badge.style.cssText='display:block;color:var(--muted)';item.append(l.badge);
    if(l.payload)attachmentView(item,l,s,call,()=>state===s&&live());
    const manage=['owner','mod'].includes(s.role);
    if(l.valid&&!l.mine){body.dataset.seq=l.seq;s.observer.observe(body)}
    if(l.valid){
     item.tabIndex=0;item.title='投稿の操作を表示';
     const menu=()=>{
      const old=log.querySelector('[data-menu]'),same=old&&old.parentElement===item;
      old?.remove();if(same)return;
      const options=document.createElement('span');options.dataset.menu='';options.style.display='block';
      options.onclick=e=>e.stopPropagation();item.append(options);
      action(options,'既読・いいね',()=>details(s,l,options));
      if(s.role!=='reader')action(options,'返信',()=>{
       options.remove();s.replyExpired=false;s.reply=l.id;s.quote.textContent='@'+l.name+' に返信　'+l.body.slice(0,40);
       action(s.quote,'返信をやめる',()=>{s.reply=null;s.quote.replaceChildren()});s.input.focus();
      });
      if(manage)action(options,l.pinned?'ピン留めを解除':'ピン留め',()=>load(room,{edit:{cmd:'pin',id:l.id,on:!l.pinned}}));
      if(manage||(l.mine&&s.role!=='reader'))action(options,l.payload?'添付ファイルを削除':'投稿を取り消す',async()=>{
       if(confirm('この投稿を全員の画面から取り消しますか？'))await load(room,{edit:{cmd:'remove',id:l.id}});
      });
      options.scrollIntoView({block:'nearest'});
     };
     item.onclick=menu;item.oncontextmenu=e=>{e.preventDefault();menu()};
     item.onkeydown=e=>{if(e.target===item&&e.key==='Enter')menu()};
    }
   }
   if(before)log.scrollTop=top+log.scrollHeight-prev;
   else if(bottom||post)log.scrollTop=log.scrollHeight;
   else log.scrollTop=top;
  }
  badges(s);if(!delta&&!post&&!before&&!edit)prepare();return true;
 }
 return {repaint:room=>{
  if(state?.room!==room||!state.log?.isConnected||!state.repaint)return false;
  state.repaint();return true;
 },observeTyping:(room,id)=>observeTyping(state,room,id,Date.now()),typing:room=>{
  const s=state;
  if(!draftSignal(s,room,Date.now()))return false;
  const until=s.typingUntil;
  clearTimeout(s.typingTimer);
  s.typingTimer=setTimeout(()=>{
   if(live()&&!document.hidden&&state===s&&typingFallback(s,room,until)&&Date.now()<until){
    s.typingUntil=0;
    if(fullIndicator(s,Date.now()))return;
    void request('typing',{client,data:{room}}).catch(()=>{});
   }
  },1250);
  return true;
 },cancelTyping:room=>{if(state?.room===room){clearTimeout(state.typingTimer);state.typingUntil=0}},confirmSibling,pauseReceipts,resumeReceipts,starting,prepare,push,load,close,historyRequest,changed:queue.changed,
 async desktopPost({room,id,seq,epoch,actor,since}){
  const existing=state?.room===room&&state.lines.find(l=>l.id===id&&l.seq===seq&&l.actor===actor&&l.epoch===epoch&&l.valid);
  if(existing)return existing;
  const s=state;
  const match=s?.room===room&&s.previewRows?.get(id);
  if(match){
   s.previewRows.delete(id);
   const {row,revision,at}=match;
   if(Date.now()-at<15000&&s.since===since&&s.revision===revision&&s.epoch===epoch&&row.seq===seq&&row.uid===actor&&row.epoch===epoch){
    const body=await openPost(room,row,keys,agreement);
    if(live()&&state===s&&s.revision===revision&&s.epoch===epoch)return {name:row.name,body:label(body)};
    return null;
   }
  }
  // Keep this lookup independent of the visible room, receipt queue and push binding.
  const result=await request('channel',{cmd:'history',client,room,since,before:seq+1,floor:seq,scan:true});
  const row=result.page?.find(r=>r.id===id&&r.seq===seq&&r.epoch===epoch&&r.uid===actor);
  if(!live()||!row||result.since!==since)return null;
  const body=await openPost(room,row,keys,agreement);
  return {name:row.name,body:label(body)};
 }};

}
function sameColor(mine){return mine?'color-mix(in srgb,#8692ff 65%,currentColor)':'var(--muted)'}
