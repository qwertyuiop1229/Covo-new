import {useLayoutEffect,useState,useRef} from 'react';
import type {Message,Server} from '../src/types/covo';
import {nextAction} from './actions';
type Summary={channels:{room:string;server:string;title:string;unread:number;unreadSeq?:number}[];dms:{room:string;unread:number;unreadSeq?:number}[]};
type View=Summary&{messages:Record<string,Message[]>};
const blank:View={channels:[],dms:[],messages:{}};
export function hasRole(text:string,name:string){
 const token='@'+name.toLowerCase(),body=text.toLowerCase();
 for(let pos=body.indexOf(token);pos>=0;pos=body.indexOf(token,pos+1)){
  // Read up to two UTF-16 units so a supplementary letter stays intact.
  const before=body.slice(Math.max(0,pos-2),pos),end=pos+token.length;
  if(!/[\p{L}\p{M}\p{N}_@]$/u.test(before)&&!/^[\p{L}\p{M}\p{N}_]/u.test(body.slice(end,end+2)))return true;
 }
 return false;
}
type RoleName={server:string;name:string;timeline:[string,number,string][]};
export function atPost(role:RoleName,room:string,seq:number){
 let name=role.name,start=0;
 for(const [channel,from,value] of role.timeline??[]){
  if(channel!==room)continue;
  if(!start)name='';
  if(from<=seq&&from>start){start=from;name=value}
 }
 return name;
}
export function useUnread(uid:string,handle:string,active?:string){
 const selected=useRef(active);
 const reconcile=useRef<(()=>void)|undefined>(undefined);
 useLayoutEffect(()=>{
  if(selected.current===active)return;
  selected.current=active;
  reconcile.current?.();
 },[active]);
 const [view,set]=useState(blank);
 useLayoutEffect(()=>{
  let generation=0,timer=0,opened=false,history=false;
  let firstPage:ReturnType<typeof nextAction>|undefined;
  let pendingFirstPage:typeof firstPage;
  let reopenedWithPending=false;
  let scrollBox:HTMLElement|null=null;
  let previous:Map<string,number>|undefined;
  const pending=new Set<string>();
  // Keep confirmed positions while an inbox request may still have an older snapshot.
  const dmRead=new Map<string,number>();
  let dmHeads=new Map<string,number|undefined>();
  const visibleDms=(rows:Summary['dms'])=>rows.filter(({room,unreadSeq})=>
   !unreadSeq||unreadSeq>(dmRead.get(room)??0));
  const confirmDm=(e:Event)=>{
   const {account,room,seq,sibling}=(e as CustomEvent<{account:string;room:string;seq:number;sibling?:boolean}>).detail;
   if(account!==uid||!Number.isSafeInteger(seq)||seq<=(dmRead.get(room)??0))return;
   dmRead.delete(room);
   dmRead.set(room,seq);
   if(dmRead.size>256)dmRead.delete(dmRead.keys().next().value!);
   set(old=>({...old,dms:visibleDms(old.dms)}));
   const head=dmHeads.get(room);
   // A receipt covering the inbox's known unread head can clear the badge locally.
   // A partial read still needs the server's count of what remains.
   if(sibling&&(opened||selected.current!==room&&(head===undefined||seq<head)))refresh();
  };
  let resume:(()=>void)|undefined;
  function nextPage(){resume?.()}
  function readFirstPage(){
   const request=nextAction('inbox',{details:true}).finally(()=>{
    if(pendingFirstPage!==request)return;
    pendingFirstPage=undefined;
    if(!opened&&firstPage===request)firstPage=undefined;
   });
   pendingFirstPage=request;
   return request;
  }
  function refresh(event?:Event){
   const switching=event?.type==='next-inbox-open'&&!!firstPage;
   if(!switching){
    firstPage=pendingFirstPage=undefined;
    reopenedWithPending=false;
   }
   nextPage();
   const id=++generation;
   clearTimeout(timer);
   if(!switching)set(old=>({...old,messages:{}}));
   if(document.hidden)return;
   timer=window.setTimeout(async()=>{
    let receivedFirstPage=false;
    try{
     const first=await (opened?(firstPage??=readFirstPage()):nextAction('inbox',{details:false}));
     receivedFirstPage=true;
     const {channels,dms,roles=[]}=first;
     let page=first;
     if(generation!==id||!channels||!dms)return;
     dmHeads=new Map((dms as Summary['dms']).map(({room,unreadSeq})=>[room,unreadSeq]));
     const totals=[...(dms as Summary['dms']).map(item=>({...item,marker:item.unread,server:undefined,title:undefined})),
      ...(channels as Summary['channels']).map(item=>({...item,marker:item.unreadSeq??item.unread}))];
     const arrivals=previous?totals.flatMap(item=>{
      const increase=item.marker-(previous?.get(item.room)??0);
      return increase>0&&pending.has(item.room)?[{room:item.room,seq:item.unreadSeq,server:item.server,title:item.title,count:item.server?undefined:increase}]:[];
     }):[];
     previous=new Map(totals.map(item=>[item.room,item.marker]));
     pending.clear();
     if(arrivals.length)window.dispatchEvent(new CustomEvent('covo-foreground-message',{detail:{account:uid,arrivals}}));
     const messages:View['messages']={};
     const seen=new Set<string>();
     for(;;){
     for(const p of page.rows??[]){
      if(seen.has(p.room+p.id))continue;
      seen.add(p.room+p.id);
      if(!p.text)continue;
      const tags=Array.from(String(p.text).matchAll(/(?:^|[^a-z0-9_@])@([a-z0-9_]+)/gi),x=>x[1].toLowerCase());
      const server=channels.find((c:Summary['channels'][number])=>c.room===p.room)?.server??p.room;
      const role=roles.some((r:RoleName)=>{const name=atPost(r,p.room,p.seq);return r.server===server&&!!name&&hasRole(p.text,name)});
      if(messages[p.room]?.length&&!role&&!tags.some(t=>[handle,'everyone','here'].includes(t)))continue;
      (messages[p.room]??=[]).unshift({id:p.id,channelId:p.room,authorId:p.uid,content:p.text,
       timestamp:new Date(p.posted*1000).toISOString(),reactions:[],mentionMe:tags.includes(handle),
       mentionRoleOrEveryone:role||tags.includes('everyone')||tags.includes('here')});
     }
     set({channels,dms:visibleDms(dms),messages:Object.fromEntries(Object.entries(messages).map(([k,v])=>[k,v.slice()]))});
     if(!history||!page.before||generation!==id)break;
     // Pause if the user already has a full page of matches.
     await new Promise<void>(resolve=>{
      resume=()=>{resume=undefined;resolve()};
      requestAnimationFrame(()=>{
       const el=scrollBox;
       if(id!==generation||!el||el.scrollHeight-el.scrollTop<=el.clientHeight+120)resolve();
      });
     });
     if(id!==generation)return;
     resume=undefined;
     page=await nextAction('inbox',{details:true,before:page.before});
     if(generation!==id)return;
     }
    }catch{
     if(id!==generation)return;
     firstPage=undefined;
     if(reopenedWithPending&&!receivedFirstPage){refresh();return}
     set(blank);
    }
   },opened?40:260);
  }
  const open=(e:Event)=>{
   if(!opened)reopenedWithPending=!!pendingFirstPage;
   opened=true;
   const {el,tab}=(e as CustomEvent).detail;
   scrollBox=el;history=tab==='mentions';refresh(e);
  };
  const close=()=>{
   clearTimeout(timer);
   // A quick reopen can reuse only the request that is still in flight.
   // Invalidations and foreground changes clear it through refresh.
   if(firstPage!==pendingFirstPage)firstPage=undefined;
   nextPage();scrollBox=null;opened=history=false;generation++;set(v=>({...v,messages:{}}));
  };
  const invalidate=(e:Event)=>{
   const rooms=(e as CustomEvent<Array<string|null|{room?:string;row?:unknown;change?:unknown;resync?:boolean}>>).detail;
   if(!rooms||rooms.includes('guild'))set(blank);
   if(!document.hidden&&document.hasFocus())for(const entry of rooms??[]){
    const room=typeof entry==='string'?entry:entry?.row||entry?.resync?entry.room:undefined;
    if(room&&room!==selected.current&&(/^(srv|chn)\//.test(room)))pending.add(room);
   }
   // A live channel delta is an object. The visible thread already handles it.
   // Inactive rooms, permission changes and resync still invalidate immediately.
   if(opened||!rooms||!selected.current||rooms.some(r=>{
    if(!r||typeof r==='string')return r!==selected.current;
    return r.room!==selected.current||r.resync||!(r.row||r.change);
   })){refresh();return}
   if(rooms.some(r=>r&&typeof r==='object'&&r.row)){
    // The user might leave before the message scrolls into view.
    reconcile.current=()=>{reconcile.current=undefined;refresh()};
   }
  };
  const bindings:[string,(e:Event)=>void][]=[['next-inbox-more',nextPage],['next-inbox-open',open],['next-inbox-close',close],['next-dm-read',confirmDm]];
  for(const [event,fn] of bindings)window.addEventListener(event,fn);
  window.addEventListener('next-invalid',invalidate);
  const visibility=()=>{pending.clear();previous=undefined;refresh()};
  document.addEventListener('visibilitychange',visibility);
  refresh();
  return ()=>{
   reconcile.current=undefined;nextPage();++generation;clearTimeout(timer);
   for(const [event,fn] of bindings)window.removeEventListener(event,fn);
   window.removeEventListener('next-invalid',invalidate);
   document.removeEventListener('visibilitychange',visibility);
  };
 },[uid,handle]);
 return view;
}
export function withUnread(g:Server,view:View,active?:string):Server{
 const channels=g.channels.slice();
 for(const x of view.channels){
  if(x.server!==g.id)continue;
  const index=channels.findIndex(c=>c.id===x.room);
  if(index<0&&g.memberDetailsReady)continue;
  const channel=channels[index]??{id:x.room,serverId:g.id,name:x.title,type:'text' as const,categoryId:'text'};
  channels[index<0?channels.length:index]={...channel,unread:!!x.unread&&active!==x.room};
 }
 return {...g,channels};
}
