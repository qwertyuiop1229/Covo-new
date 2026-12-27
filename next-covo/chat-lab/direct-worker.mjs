// Only the dedicated development relay can sign these requests. Never accept emulator tokens here.
import {dispatch} from './direct-core.mjs';
import {Store} from './store.mjs';
import {decode} from '../../src/crypto/deviceKeys.ts';
export default {
 async fetch(req,env){
  const deny=()=>new Response(null,{status:403});
  try{
   if(req.method!=='POST'||new URL(req.url).pathname!=='/direct'||!env.RELAY||Number(req.headers.get('content-length'))>128000)return deny();
   const key=await crypto.subtle.importKey('spki',decode(env.RELAY),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
   const data=await req.arrayBuffer();
   if(data.byteLength>128000||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,decode(req.headers.get('x-relay')),data))return deny();
   const {at,s,p,admin}=JSON.parse(new TextDecoder().decode(data));
   if(!Number.isSafeInteger(at)||Math.abs(Date.now()-at)>30000)return deny();
   let reads=0,writes=0;
   const db=env.DIRECT;
   const store=new Store({prepare:q=>db.prepare(q),async batch(ops){
    const results=await db.batch(ops);
    for(const r of results){reads+=r.meta.rows_read;writes+=r.meta.rows_written}
    return results;
   }}),notifications=[];
   let out;
   if(admin==='audit')out=await store.run('SELECT kind,seq,wire FROM events WHERE room=? ORDER BY seq',p.room);
   else if(admin==='block')out=await store.run('INSERT OR IGNORE INTO blocks SELECT recipient,sender FROM friends WHERE room=?',p.room);
   else out=await dispatch(store,(...args)=>notifications.push(args),s,p);
   return Response.json({out,notifications,reads:store.reads+(p?.op==="pull"?0:reads-store.batchedReads),writes:store.writes+writes},{headers:{'Cache-Control':'no-store'}});
  }catch{return deny()}
 }
};
