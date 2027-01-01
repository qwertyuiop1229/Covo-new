import {profileColors} from './profile-colors';
import {DEFAULT_MEMBER_PERMISSIONS,OWNER_PERMISSIONS} from '../src/utils/covoModel';
import {covoReducer,INITIAL_STATE,type CovoAction,type CovoState} from '../src/state/covoReducer';
import type {User,Server} from '../src/types/covo';
export type TeamChannel={category?:string;kind?:"text"|"announcement"|"forum"|"voice";parentId?:string|null;id:string;title:string;topic:string;gate:string|null;role:string};
export type Guild={roleOrder?:Record<string,string[]>;manageRoles?:number;ownerId?:string;profiles?:Record<string,{version:number,value:Partial<User>}>;events?:Server["events"];power?:{createArt?:number;manageArt?:number;invites?:number;manageRoles?:number;manageServer?:number;events:number;kick:number};folderId?:string;selected?:string;channels?:TeamChannel[];people?:{joinedAt?:number;uid:string;name:string;role:string;nickname?:string;timeout?:number}[];roles?:{administrator?:number;id:string;name:string;color:string;writable:number;createInvites?:number;position?:number;hoist?:number;moderate?:number;events?:number;kick?:number;manageRoles?:number;manageServer?:number;createArt?:number;manageArt?:number}[];grants?:{uid:string;role:string}[];rev?:number;room:string,title:string,description?:string,role?:string,ticket?:string,sender?:string,senderId?:string,icon?:string,accent?:string};
type Directory={joinedAt?:number;serverOrder?:string[];blocked?:{uid:string;name:string}[];groups?:{id:string;name:string;color:string;servers:string[];collapsed:boolean}[];folds?:Record<string,boolean>;hiddenItems?:{room:string;id:string}[];name:string,rows:{joinedAt?:number;name:string,uid:string,accepted:number,outgoing:number,room:string}[],guilds:Guild[]};
export interface Connection{
 uid:string;
 list:()=>Promise<Directory>;
 create:(room:string,title:string,accent:string)=>Promise<{room?:string,error?:string}>;
}
const joinedDate=new Intl.DateTimeFormat('ja-JP',{dateStyle:'long'});
const user=(id:string,name:string,me=false,joinedAt?:number):User=>({id,username:name,displayName:name,status:me?'online':'offline',...profileColors(id),bio:'',joinedAt:joinedAt?joinedDate.format(joinedAt):''});
const active=(g:Guild)=>g.people?.filter(p=>['owner','member','mod','reader'].includes(p.role));
export function server(uid:string,g:Guild):Server{
 const category=(c:TeamChannel)=>(c.parentId?g.channels?.find(p=>p.id===c.parentId):c)?.category||'';
 const names=[...new Set((g.channels??[]).map(category).filter(Boolean))];
 return {id:g.room,events:g.events,folderId:g.folderId,name:g.title,description:g.description??'',iconUrl:g.icon||undefined,shortName:(()=>{const chars=Array.from(new Intl.Segmenter('ja',{granularity:'grapheme'}).segment(g.title),item=>item.segment);return chars.length<=3&&/^[\x20-\x7e]+$/.test(g.title)?g.title:chars.slice(0,2).join('')})(),accentColor:g.accent??'#5865f2',
  ownerId:g.ownerId??g.people?.find(p=>p.role==='owner')?.uid??(g.role==='owner'?uid:undefined),memberIds:active(g)?.map(p=>p.uid)??[uid],roles:g.roles?.map(r=>({id:r.id,name:r.name,color:r.color,position:r.position??0,hoist:!!r.hoist,serverId:g.room,
   delegation:!!r.manageRoles,permissions:{...DEFAULT_MEMBER_PERMISSIONS,administrator:!!r.administrator,createInvites:r.createInvites!==0,manageRoles:!!r.manageRoles,manageServer:!!r.manageServer,manageChannels:!!r.events,kickMembers:!!r.kick,sendMessages:!!r.writable,manageMessages:!!r.moderate,createExpressions:!!r.createArt,manageExpressions:!!r.manageArt}}))??[],
  memberPermissions:g.role==='owner'?{[uid]:OWNER_PERMISSIONS}:g.power?{[uid]:{...DEFAULT_MEMBER_PERMISSIONS,manageMessages:g.role==='mod',createExpressions:g.role==='mod'||!!g.power.createArt,manageExpressions:g.role==='mod'||!!g.power.manageArt,manageRoles:!!g.power.manageRoles,createInvites:g.power.invites!==0,sendMessages:g.role!=='reader'&&(g.people?.find(p=>p.uid===uid)?.timeout??0)<=Date.now(),manageServer:!!g.power.manageServer,manageChannels:!!g.power.events,kickMembers:!!g.power.kick}}:g.manageRoles?{[uid]:{...DEFAULT_MEMBER_PERMISSIONS,manageRoles:true}}:undefined,
  memberTimeouts:Object.fromEntries((active(g)??[]).map(p=>[p.uid,p.timeout??0])),
  memberRoles:Object.fromEntries((active(g)??[]).map(p=>[p.uid,g.grants?.filter(a=>a.uid===p.uid).map(a=>a.role)??[]])),
  memberRoleOrder:g.roleOrder,
  memberDetailsReady:!!g.people,
  categories:[{id:'text',serverId:g.room,name:'テキストチャンネル',collapsed:false},...names.map(name=>({id:'group/'+name,serverId:g.room,name,collapsed:false}))],
  channels:[{id:g.room,serverId:g.room,name:'一般',type:'text',categoryId:'text'},...(g.channels??[]).map(c=>({id:c.id,serverId:g.room,name:c.title,parentId:c.parentId??undefined,accessRoleId:g.role==="owner"?c.gate??undefined:undefined,topic:c.topic,type:c.kind??'text',categoryId:category(c)?'group/'+category(c):'text'}))]};
}
export function hydrate(uid:string,data:Directory){
 if(!data.name||!data.guilds||!data.rows)throw Error('Incomplete directory');
 const state=covoReducer(INITIAL_STATE,{type:'HYDRATE_FIREBASE_SESSION',uid,publicUser:user(uid,data.name,true,data.joinedAt),
  prefs:{theme:'ash',density:'default',fontSize:15,reduceMotion:false,desktopNotif:false,soundNotif:false}});
 const changes:CovoAction[]=[
  {type:'UPSERT_USERS',users:Object.fromEntries([...data.guilds.flatMap(g=>active(g)??[]),...data.rows,...(data.blocked??[])].filter(p=>p.uid!==uid).map(p=>[p.uid,user(p.uid,p.name,false,'joinedAt' in p&&typeof p.joinedAt==='number'?p.joinedAt:undefined)]))},
  {type:'SET_FRIEND_RELATIONS',relations:[...(data.blocked??[]).map(x=>({userId:x.uid,type:"blocked" as const})),...data.rows.map(p=>({userId:p.uid,type:p.accepted?'friend' as const:p.outgoing?'pending_out' as const:'pending_in' as const}))] },
  {type:'SET_DM_THREADS',dmThreads:data.rows.filter(p=>p.accepted).map(p=>({id:p.room,userId:p.uid,unreadCount:0}))},
  {type:'SET_SERVERS',servers:data.guilds.filter(g=>!g.ticket).map(g=>server(uid,g))}
 ];
 return changes.reduce<CovoState>(covoReducer,state);
}
