import type { SecurityStore } from './store';

export type PushCall = (data: object) => Promise<Response>;
export type Schedule = (work: Promise<unknown>) => void;
type Row = { endpoint:string; uid:string; prefs:string; last:number; event:string };
type Sql = { exec<T = Row>(sql:string,...args:(string|number)[]):{toArray():T[]} };
const encoder = new TextEncoder();
const b64 = (data:ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const encode = (data:object) => b64(encoder.encode(JSON.stringify(data)).buffer);
const id = /^[\w-]{1,128}$/;
const allowed = /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm|wp)\/send|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|web\.push\.apple\.com)\/[a-zA-Z0-9_:=-]{16,2000}$/;

export function validPreference(p:any) {
  return p && typeof p.dm==='boolean' && typeof p.group==='boolean' && typeof p.quiet==='boolean'
    && Array.isArray(p.muted) && p.muted.length <= 500 && p.muted.every((s:unknown)=>typeof s==='string' && s.length<=256);
}

// The payload is empty. The service worker displays a fixed, local notification.
export class PushInbox {
  sql:Sql;
  constructor(private state:{storage:{sql:Sql}; waitUntil(work:Promise<unknown>):void}) {
    this.sql=state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS subscribers(endpoint TEXT PRIMARY KEY, uid TEXT, prefs TEXT, last INTEGER, event TEXT, updated INTEGER)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS byUser ON subscribers(uid)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS signing(id INTEGER PRIMARY KEY, jwk TEXT, pub TEXT)');
  }
  async key() {
    const get=()=>this.sql.exec<{jwk:string;pub:string}>('SELECT * FROM signing WHERE id=1').toArray()[0];
    const stored=get();
    if(stored) return stored;
    const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const jwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
    const pub=b64(await crypto.subtle.exportKey('raw',pair.publicKey));
    this.sql.exec('INSERT OR IGNORE INTO signing VALUES (1,?,?)',JSON.stringify(jwk),pub);
    return get();
  }
  async send(endpoint:string) {
    const {jwk,pub}=await this.key();
    const key=await crypto.subtle.importKey('jwk',JSON.parse(jwk),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
    const input=encode({typ:'JWT',alg:'ES256'})+'.'+encode({aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+3600,sub:'https://covo-talk.pages.dev'});
    const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,encoder.encode(input));
    const response=await fetch(endpoint,{method:'POST',body:new Uint8Array(0),redirect:'manual',headers:{
      TTL:'30',Topic:'covo-update',Authorization:'vapid t='+input+'.'+b64(sig)+', k='+pub,
    }});
    if(response.status===410 || response.status===404) this.sql.exec('DELETE FROM subscribers WHERE endpoint=?',endpoint);
    return response.ok;
  }
  // One short, event-driven grace period per recipient. No sleep or alarm when idle.
  private readonly testUntil=new Map<string,number>();
  private readonly seen=new Map<string,number>();
  private readonly pending=new Map<string,Map<string,{server?:string;channel?:string}>>();
  private eligible(uid:string,room:{server?:string;channel?:string}){
    return this.sql.exec('SELECT * FROM subscribers WHERE uid=? ORDER BY updated DESC,rowid DESC',uid).toArray().filter(r=>{
      const p=JSON.parse(r.prefs);
      return !p.quiet && (room.server ? p.group && !p.muted.includes(room.server) && !p.muted.includes(room.channel) : p.dm);
    });
  }
  private async deliver(uid:string, expected:object){
    await new Promise(resolve=>setTimeout(resolve,2200));
    const queue=this.pending.get(uid);
    if(!queue || queue!==expected)return;
    this.pending.delete(uid);
    // One delivery per Web Push subscription even when several tabs share it.
    const chosen=new Map<string,string>();
    for(const [event,room] of [...queue].reverse()){
      if((this.seen.get(uid+'/'+event)??0)>Date.now())continue;
      for(const row of this.eligible(uid,room)){
        if(row.last>Date.now()-30000 || row.event===event || chosen.has(row.endpoint))continue;
        chosen.set(row.endpoint,event);
      }
    }
    for(const [endpoint,event] of chosen){
      this.sql.exec('UPDATE subscribers SET last=?,event=? WHERE uid=? AND endpoint=?',Date.now(),event,uid,endpoint);
    }
    await Promise.allSettled([...chosen.keys()].map(endpoint=>this.send(endpoint)));
  }
  async fetch(request:Request) {
    const body=await request.json() as any;
    const {op,uid,endpoint,prefs}=body;
    const reply=(data:object={},status=200)=>Response.json(data,{status});
    if(op==='key') return reply({key:(await this.key()).pub});
    if(op==='purge'){
      this.testUntil.delete(uid);
      this.pending.delete(uid);
      for(const key of this.seen.keys())if(key.startsWith(uid+'/'))this.seen.delete(key);
      this.sql.exec('DELETE FROM subscribers WHERE uid=?',uid);
      return reply();
    }
    if(op==='read'){
      const now=Date.now();
      for(const [key,until] of this.seen){if(until>now)break;this.seen.delete(key);}
      for(const event of body.events){
        const key=uid+'/'+event;
        this.seen.delete(key);
        this.seen.set(key,now+35000);
        this.pending.get(uid)?.delete(event);
      }
      while(this.seen.size>4096)this.seen.delete(this.seen.keys().next().value!);
      return reply();
    }
    if(op==='deliver'||op==='interested'){
      const now=Date.now();
      let count=0;
      for(const target of new Set<string>(body.targets)) {
        const event=body.event;
        if((this.seen.get(target+'/'+event)??0)>now)continue;
        const queue=this.pending.get(target);
        if(queue?.has(event))continue;
        const rows=this.eligible(target,body);
        if(!rows.length || rows.every(r=>r.last>now-30000 || r.event===event)) continue;
        if(op==='interested') return reply({yes:true});
        const events=queue??new Map();
        events.set(event,{server:body.server,channel:body.channel});
        if(events.size>64)events.delete(events.keys().next().value);
        if(!queue){
          this.pending.set(target,events);
          this.state.waitUntil(this.deliver(target,events).catch(()=>undefined));
          count++;
        }
      }
      return reply({yes:false,count});
    }
    if(typeof endpoint!=='string'||!allowed.test(endpoint)) return reply({},400);
    const row=this.sql.exec('SELECT * FROM subscribers WHERE endpoint=?',endpoint).toArray()[0];
    if(op==='remove') {this.sql.exec('DELETE FROM subscribers WHERE uid=? AND endpoint=?',uid,endpoint);return reply();}
    if(row && row.uid!==uid) return reply({},409);
    if(op==='status') return reply({enabled:Boolean(row)});
    if(op==='test' && row) {
      const now=Date.now();
      if((this.testUntil.get(uid)??0)>now)return reply({},429);
      for(const [user,until] of this.testUntil){if(until>now)break;this.testUntil.delete(user);}
      this.testUntil.set(uid,now+10000);
      if(this.testUntil.size>1024)this.testUntil.delete(this.testUntil.keys().next().value!);
      return reply({},await this.send(endpoint)?200:502);
    }
    if(op==='update' && !row) return reply({},409);
    if((op!=='save'&&op!=='update')||!validPreference(prefs)) return reply({},400);
    if(!row && this.sql.exec('SELECT * FROM subscribers WHERE uid=? LIMIT 4',uid).toArray().length>=4) return reply({},409);
    if(op==='update'){
      this.sql.exec('UPDATE subscribers SET prefs=? WHERE uid=? AND endpoint=?',JSON.stringify(prefs),uid,endpoint);
      return reply();
    }
    this.sql.exec('INSERT INTO subscribers VALUES(?,?,?,0,?,?) ON CONFLICT(endpoint) DO UPDATE SET prefs=excluded.prefs, updated=excluded.updated',
      endpoint,uid,JSON.stringify(prefs),'',Date.now());
    return reply();
  }
}

export async function notifyDm(db:SecurityStore,call:PushCall,uid:string,body:any) {
  const {thread,recipient,message}=body;
  if(typeof thread!=='string'|| !/^[\w-]{3,260}$/.test(thread)||typeof recipient!=='string'|| !id.test(recipient)
    ||recipient===uid||typeof message!=='string'|| !/^[\da-f-]{36}$/i.test(message)) return;
  const signal={targets:[recipient],event:message};
  const check=await call({op:'interested',...signal});
  if(!check.ok || !(await check.json() as {yes:boolean}).yes) return;
  const valid=await db.transaction(async tx=>{
    const item=await tx.read('dmThreads/'+thread+(body.linked===true?'/linkedMessages/':'/encryptedMessages/')+message);
    if(!item || item.sender!==uid || item.recipient!==recipient || item.id!==message) return false;
    const at=item.createdAt?.toMillis?.() ?? Date.parse(item.createdAt?.value);
    if(!Number.isFinite(at) || Math.abs(Date.now()-at)>30000) return false;
    const blocks=await Promise.all([tx.read('users_private/'+uid+'/blocked/'+recipient),tx.read('users_private/'+recipient+'/blocked/'+uid)]);
    return !blocks.some(Boolean);
  });
  if(valid) await call({op:'deliver',...signal});
}
