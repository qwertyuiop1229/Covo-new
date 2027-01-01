import {importPKCS8,SignJWT} from 'jose';
import {adminService} from './admin-service.mjs';
const project='covo-talk',oauth='https://oauth2.googleapis.com/token';
const prefix='projects/'+project+'/databases/(default)/documents';
const root='https://firestore.googleapis.com/v1/'+prefix;
const accounts='https://identitytoolkit.googleapis.com/v1/projects/'+project+'/accounts:';
let token='',expires=0;
async function access(env,mark){
 const now=Math.floor(Date.now()/1000);
 if(token&&now+90<expires)return token;
 mark("secret");const key=JSON.parse(env.COVO_NEXT_ADMIN_JSON);
 if(key.project_id!==project||key.client_email!=='covo-next-auth-admin@covo-talk.iam.gserviceaccount.com')throw Error();
 mark("sign");const assertion=await new SignJWT({scope:'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit'})
  .setProtectedHeader({alg:'RS256'}).setIssuer(key.client_email).setAudience(oauth).setIssuedAt(now).setExpirationTime(now+600)
  .sign(await importPKCS8(key.private_key,'RS256'));
 // Workers supports manual redirects. Never forward the assertion or bearer to another host.
 mark("exchange");const r=await fetch(oauth,{method:'POST',redirect:'manual',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
 mark("exchange-"+r.status);if(!r.ok)throw Error();
 const t=await r.json();
 if(!t.access_token)throw Error();
 expires=now+Math.min(3600,Number(t.expires_in));return token=t.access_token;
}
const map=(obj,fn)=>Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,fn(v)]));
// Preserve Firestore microseconds when writing signed device grants back.
const timestamp=Symbol('firestoreTimestamp');
function decode(v){
 if(v.arrayValue)return (v.arrayValue.values??[]).map(decode);
 if(v.mapValue)return map(v.mapValue.fields??{},decode);
 if(v.integerValue!=null)return Number(v.integerValue);
 if(v.timestampValue){
  const date=new Date(v.timestampValue);
  Object.defineProperty(date,timestamp,{value:v.timestampValue});
  return date;
 }
 if(Object.hasOwn(v,'nullValue'))return null;
 return v.booleanValue??v.stringValue;
}
function encode(v){
 if(v===null)return {nullValue:null};
 if(Array.isArray(v))return {arrayValue:{values:v.map(encode)}};
 if(v instanceof Date)return {timestampValue:v[timestamp]??v.toISOString()};
 if(typeof v==='string')return {stringValue:v};
 if(typeof v==='boolean')return {booleanValue:v};
 if(Number.isSafeInteger(v))return {integerValue:String(v)};
 if(v&&typeof v==='object'&&!Array.isArray(v))return {mapValue:{fields:map(v,encode)}};
 throw Error();
}
export function adapter(call){
 const doc=path=>{
  const get=async transaction=>{
   const name=prefix+'/'+path;
   let x;
   if(transaction){
    const [result]=await call(root+':batchGet',{transaction,documents:[name]});
    if(result?.found?.name!==name&&result?.missing!==name)throw Error();
    x=result.found;
   }else x=await call(root+'/'+path,undefined,true);
   return {data:()=>x?map(x.fields??{},decode):undefined};
  };
  return {path,get};
 };
 async function runTransaction(fn){
  const {transaction}=await call(root+':beginTransaction',{options:{readWrite:{}}});
  if(!transaction)throw Error();
  const writes=[];
  const set=(ref,data,merge=false)=>{
   const fields={};
   for(const [key,value] of Object.entries(data)){
    const path=merge?key.split('.').map(part=>part.replace(/^`|`$/g,'')):[key];
    let target=fields;
    for(const segment of path.slice(0,-1))target=(target[segment]??={mapValue:{fields:{}}}).mapValue.fields;
    target[path.at(-1)]=encode(value);
   }
   writes.push({update:{name:prefix+'/'+ref.path,fields},
    ...(merge?{updateMask:{fieldPaths:Object.keys(data).map(key=>key.split('.').map(part=>/^[0-9]+$/.test(part)?String.fromCharCode(96)+part+String.fromCharCode(96):part).join('.'))},currentDocument:{exists:true}}:{})});
  };
  try{
   await fn({get:ref=>ref.get(transaction),set,update:(ref,data)=>set(ref,data,true),
    delete:ref=>writes.push({delete:prefix+'/'+ref.path})});
   await call(root+':commit',{transaction,writes});
  }catch(e){await call(root+':rollback',{transaction}).catch(()=>{});throw e}
 }
 return adminService({
  async getUser(uid){
   const u=(await call(accounts+'lookup',{localId:[uid]})).users?.[0];
   if(!u)throw Object.assign(new Error('No account'),{code:'auth/user-not-found'});
   if(u.localId!==uid||!Number.isSafeInteger(Number(u.validSince??0)))throw Error();
   return {disabled:u.disabled===true,tokensValidAfterTime:new Date(Number(u.validSince??0)*1000).toISOString()};
  },
  async revokeRefreshTokens(uid,cutoff){
   if(Math.abs(Date.now()/1000-cutoff)>30)throw Error();
   const result=await call(accounts+'update',{localId:uid,validSince:String(cutoff)});
   if(result.localId!==uid)throw Error();
  }
 },{doc,runTransaction,timeOf(date){
  const iso=date[timestamp]??date.toISOString();
  return {seconds:Math.floor(date.getTime()/1000),nanoseconds:Number((iso.split('.')[1]??'').replace('Z','').padEnd(9,'0'))};
 }});
}
export default {async fetch(req,env){
 if(req.method!=='POST'||new URL(req.url).origin!=='https://auth.internal')return new Response(null,{status:403});
 let stage="request";
 try{
  const run=adapter(async(url,body,missing)=>{
   if(!url.startsWith(root+'/')&&!url.startsWith(root+':')&&!url.startsWith(accounts))throw Error();
   stage='oauth';const bearer=await access(env,x=>stage=x);
   stage=url.startsWith(accounts)?url.slice(accounts.length):'database';
   const r=await fetch(url,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},redirect:'manual',body:JSON.stringify(body)});
   if(r.status===404&&missing)return null;
   stage+='-'+r.status;
   if(!r.ok){if(r.status===401)expires=0;throw Error()}
   return r.json();
  });
  return await run(req);
 }catch{return new Response(null,{status:503,headers:{'X-Auth-Stage':stage}})}
}};
