import type {Message} from '../../src/types/covo';
type Post={name:string;actor?:string;id:string;seq:number;mine:boolean;body:string;posted?:number;open?:unknown};
type Snapshot={uid:string;room:string;messages:Message[]};
let snapshot:Snapshot|undefined;
const listeners=new Set<()=>void>();
export function subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn)}}
export const current=()=>snapshot;
export function showMentions(uid:string,room:string,handle:string,posts:Post[]){
 const messages:Message[]=[];
 for(const p of posts){
  if(p.mine||p.open||!p.seq||!p.actor||!p.posted)continue;
  const tags=Array.from(p.body.matchAll(/(?:^|[^a-z0-9_@])@([a-z0-9_]+)/gi),x=>x[1].toLowerCase());
  const mentionMe=tags.includes(handle),mentionRoleOrEveryone=tags.includes('everyone')||tags.includes('here');
  if(mentionMe||mentionRoleOrEveryone)messages.push({id:p.id,channelId:room,authorId:p.actor,content:p.body,
    timestamp:new Date(p.posted*1000).toISOString(),reactions:[],mentionMe,mentionRoleOrEveryone});
 }
 const value=snapshot={uid,room,messages};
 listeners.forEach(fn=>fn());
 return ()=>{if(snapshot===value){snapshot=undefined;listeners.forEach(fn=>fn())}};
}
