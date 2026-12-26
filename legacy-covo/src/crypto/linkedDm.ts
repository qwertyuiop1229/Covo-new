import {checkRoster,matchesTrust,rosterStamp,type PeerTrust} from './peerTrust';
import { DM_SEND_QUEUE_LIMIT,type DmLine, decryptOlm, encryptOlm, prekeysOf, verifyOlmBundle, type DmEnvelope, type OlmBundle } from './olmDm';
import { openEncryptedStore } from './encryptedStore';
import { deviceKeysEqual } from './deviceKeys';

type Copy=Pick<DmEnvelope,'sessionId'|'messageType'|'ciphertext'>;
export type LinkedPost={
  id:string; sender:string; recipient:string; device:string;
  senderRevision:number; recipientRevision:number; copies:Record<string,Copy>;
};
export type Directory={uid:string; revision:number; bundles:OlmBundle[]};
export class LinkedRosterUpdateRequired extends Error {
  constructor(readonly ownRevision: number, readonly peerRevision: number) {
    super('Linked DM device list needs refresh');
  }
}
type Line=DmLine;
export type LinkedCursor={seconds:number;nanoseconds:number;id:string};
type Room=import('../utils/historyConsent').HistoryQueue & {imported?:boolean;lines:Line[];pending?:LinkedPost;waiting?:Line[];hidden?:string[];pin?:string;trust?:PeerTrust;shared?:string;review?:boolean;trustChecked?:boolean;cursor?:LinkedCursor};

export type LinkedState={
  bundle:OlmBundle; account:string; published?:boolean; previousSignature?:string;
  sessions:Record<string,string>;
  conversations:Record<string,Room>;
};
export function openLinkedStore(namespace:string,uid:string,passphrase:string) {
  return openEncryptedStore<LinkedState>('LinkedDm',namespace,uid,passphrase);
}
type Store=Pick<Awaited<ReturnType<typeof openLinkedStore>>,'update'>;
type Reserve=(devices:OlmBundle[])=>Promise<Record<string,string>>;

// Check that every signed bundle belongs to the same account. The client gates use on the local pin.
export async function linkedConversation(thread:string, store:Store, local:OlmBundle,
    own:Directory, peer:Directory, pins:{own:string;peer:string}, current:()=>boolean) {
  const me=local.device.deviceId;
  if(!current() || own.uid===peer.uid || own.uid!==local.device.uid ||
    thread!==[own.uid,peer.uid].sort().join('__')) throw new Error('Invalid thread');
  const all=new Map<string,OlmBundle>();
  for(const dir of [own,peer]){
    if(!Number.isSafeInteger(dir.revision) || dir.revision<0 || ![1,2].includes(dir.bundles.length)) throw new Error('Incomplete directory');
    for(const bundle of dir.bundles){
      await verifyOlmBundle(bundle,dir.uid);
      if(bundle.device.accountSigningPublicKey!==(dir===own?pins.own:pins.peer) ||
        all.has(bundle.device.deviceId)) throw new Error('Device key changed');
      all.set(bundle.device.deviceId,bundle);
    }
  }
  if(all.get(me)?.signature!==local.signature || new Set([...all.values()].map(b=>b.identity)).size!==all.size)
    throw new Error('Invalid local bundle');
  const targets=[...all.values()].filter(b=>b.device.deviceId!==me);
  const route=(from:OlmBundle,to:OlmBundle)=>JSON.stringify([thread,from.identity,to.identity]);
  const context=(p:Omit<LinkedPost,'copies'>,target:string)=>JSON.stringify([
    'Covo DM delivery v2',thread,p.sender,p.recipient,p.device,target,p.senderRevision,p.recipientRevision]);
  let enforce=false;
  const stamp=rosterStamp(peer.revision,peer.bundles);
  function check(s:LinkedState|undefined):asserts s is LinkedState {
    if(!current() || !s || s.bundle.identity!==local.identity || !deviceKeysEqual(s.bundle.device,local.device)) throw new Error('Inactive device');
    if(enforce) {
      const r=s.conversations[thread];
      if(!r?.trust || r.review || r.pin!==pins.peer || !matchesTrust(r.trust,local.device,peer.bundles[0].device))
        throw new Error('Peer confirmation changed');
      const savedRevision=r.trust.roster?.revision;
      if(savedRevision!==undefined && savedRevision>peer.revision) {
        throw new LinkedRosterUpdateRequired(own.revision,savedRevision);
      }
      checkRoster(r.trust,stamp);
    }
  }
  function matches(p:LinkedPost){
    return (p.sender===own.uid && p.recipient===peer.uid && p.senderRevision===own.revision && p.recipientRevision===peer.revision)
      || (p.sender===peer.uid && p.recipient===own.uid && p.senderRevision===peer.revision && p.recipientRevision===own.revision);
  }
  return {
    enforceTrust(){ enforce=true; },
    async snapshot(){
      return store.update(async s=>{
        check(s);
        const room:Room=s.conversations[thread]??{lines:[]};
        const lines=room.lines.filter(l=>!room.hidden?.includes(l.id)).map(l=>room.pending?.id===l.id?{...l,delivery:'pending' as const}:l);
        return {state:s,result:{lines:[...lines,...(room.waiting??[])],cursor:room.cursor,shared:room.shared,pin:room.pin,trust:room.trust,review:room.review,trustChecked:room.trustChecked,waiting:room.waiting?.[0],imported:room.imported,historyCandidates:room.historyCandidates}};
      });
    },
    async edit(change:(room:Room)=>Room){
      await store.update(async s=>{
        check(s);
        const previous=s.conversations[thread];
        const room=change(previous??{lines:[]});
        if(previous===room) return {state:s,result:undefined};
        return {state:{...s,conversations:{...s.conversations,[thread]:room}},result:undefined};
      });
    },
    async enqueue(text:string,id:string){
      return this.enqueueMany([{text,id}]);
    },
    async enqueueMany(posts:{text:string;id:string}[]){
      await this.edit(room=>{
        const waiting=room.waiting??[];
        const existing=new Map([...waiting,...room.lines].map(line=>[line.id,line]));
        const queued=posts.flatMap(({id,text})=>{
          if(!text.trim() || text.length>2000 || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Queue unavailable');
          const previous=existing.get(id);
          if(previous && (previous.sender!==own.uid || previous.text!==text)) throw new Error('Message conflict');
          if(previous)return [];
          const item={id,text,sender:own.uid,delivery:'queued' as const};
          existing.set(id,item);
          return [item];
        });
        if(waiting.length+Number(!!room.pending)+queued.length>DM_SEND_QUEUE_LIMIT)throw new Error('Queue unavailable');
        return queued.length ? {...room,waiting:[...waiting,...queued]} : room;
      });
      return (await this.snapshot()).lines;
    },
    async compact(change:(room:Room)=>Room){
      await this.edit(room=>{
        const post=room.pending;
        if(!post || matches(post))return change(room);
        // Run only after the server snapshot has been drained through the cursor.
        const lines=room.lines.map(line=>line.id!==post.id || line.confirmedAt ? line : {...line,delivery:'stopped' as const});
        return change({...room,lines,pending:undefined});
      });
    },
    async pending(){
      return store.update(async s=>{
        check(s);
        const value=s.conversations[thread]?.pending;
        if(value && !matches(value)) throw new Error('Roster changed during delivery');
        return {state:s,result:value};
      });
    },
    // All target ratchets and the exact retry packet are committed under the same local lock.
    async prepare(text:string,id:string,reserve:Reserve) {
      if(!text.trim() || text.length>2000 || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid message');
      return store.update<LinkedPost>(async s=>{
        check(s);
        const room=s.conversations[thread]??{lines:[]};
        const old=room.lines.find(line=>line.id===id);
        if(room.pending?.id===id && old?.text===text && matches(room.pending)) return {state:s,result:room.pending};
        if(room.pending || old) throw new Error('Pending or duplicate message');
        const need=targets.filter(b=>!s.sessions[route(local,b)]);
        const keys=need.length ? await reserve(need) : {};
        check(s);
        const post:LinkedPost={sender:own.uid,recipient:peer.uid,id,device:me,senderRevision:own.revision,recipientRevision:peer.revision,copies:{}};
        const sessions={...s.sessions};
        for(const b of targets){
          const target=b.device.deviceId;
          const key=route(local,b);
          if(!sessions[key] && !prekeysOf(b).includes(keys[target])) throw new Error('Missing reserved key');
          const {message,session}=encryptOlm(s.account,sessions[key],b,keys[target],context(post,target),
            {version:1,id,sender:own.uid,recipient:peer.uid},text);
          sessions[key]=session;
          post.copies[target]={sessionId:message.sessionId,messageType:message.messageType,ciphertext:message.ciphertext};
        }
        const lines=[...room.lines,{id,text,sender:own.uid}];
        const waiting=(room.waiting??[]).filter(line=>line.id!==id);
        return {state:{...s,sessions,conversations:{...s.conversations,[thread]:{...room,waiting,lines,pending:post}}},result:post};
      });
    },
    async confirm(id:string) {
      await store.update(async s=>{
        check(s);
        const room=s.conversations[thread];
        if(room?.pending?.id!==id) throw new Error('Wrong confirmation');
        return {state:{...s,conversations:{...s.conversations,[thread]:{...room,pending:undefined}}},result:undefined};
      });
    },
    // Only committed inbox records may have been written under an earlier roster.
    // A newly added device never had a copy of messages sent before it joined.
    async receive(post:LinkedPost,committed=false){
      const source=all.get(post.device);
      if(!matches(post)){
        const from=post.sender===own.uid?own:peer;
        const to=from===own?peer:own;
        if(!committed || post.sender!==from.uid || post.recipient!==to.uid)
          throw new Error('Roster changed');
        if(post.senderRevision>from.revision || post.recipientRevision>to.revision) {
          throw new LinkedRosterUpdateRequired(
            from===own ? post.senderRevision : post.recipientRevision,
            from===peer ? post.senderRevision : post.recipientRevision);
        }
        if(!Object.hasOwn(post.copies,me)) return;
      }else if(Object.keys(post.copies).length!==targets.length ||
          [...all.keys()].some(id=>id!==post.device && !Object.hasOwn(post.copies,id))){
        throw new Error('Incomplete delivery');
      }
      if(!source || source.device.uid!==post.sender || post.device===me) throw new Error('Untrusted device');
      return store.update<Line|undefined>(async s=>{
        check(s);
        const room=s.conversations[thread]??{lines:[]};
        if(room.lines.some(line=>line.id===post.id)) return {state:s,result:undefined};
        const key=route(source,local);
        const {ciphertext,sessionId,messageType}=post.copies[me];
        const result=decryptOlm(s.account,s.sessions[key],source,context(post,me),
          {version:1,id:post.id,sender:post.sender,recipient:post.recipient,ciphertext,sessionId,messageType});
        const line={id:post.id,sender:post.sender,text:result.text};
        return {state:{...s,account:result.account,sessions:{...s.sessions,[key]:result.session},
          conversations:{...s.conversations,[thread]:{...room,lines:[...room.lines,line]}}},result:line};
      });
    }
  };
}
