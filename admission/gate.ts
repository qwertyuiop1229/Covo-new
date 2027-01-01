import {checkDevice} from './device-proof';
import {valid,validGrant,grantScope,type Grant,type Entry} from './approval';
import type {DevicePublicKeys} from '../src/crypto/deviceKeys';

// Only call from the trusted delivery handler. Never take policy or the signed
// application without verifying its signature and the live linked-device grant.
type Policy={apiKey:string,pin:string,active:boolean,allowLinked?:boolean};
const project='covo-talk';
const scope=JSON.stringify(['https://covo-talk.web.app','covo-talk-(default)']);
export async function generation(token:string){
 const r=await fetch('https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/streamControl/generation',
  {headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(5000)});
 const json=await r.json() as any;
 if(r.status===404&&json.error?.status==='NOT_FOUND')return 'initial';
 if(!r.ok||!json.updateTime||!json.fields?.changed?.timestampValue)throw Error('generation');
 return json.updateTime as string;
}
function unpack(fields:any){
 const raw=fields.keys.mapValue.fields;
 const keys=Object.fromEntries(Object.entries(raw).map(([k,v]:[string,any])=>[k,k==='version'?Number(v.integerValue):v.stringValue])) as unknown as DevicePublicKeys;
 const time=fields.created.timestampValue;
 const created={seconds:Math.floor(Date.parse(time)/1000),nanoseconds:Number((time.split('.')[1]||'').replace('Z','').padEnd(9,'0'))};
 return {status:fields.status.stringValue,created,keys,email:fields.email.stringValue,provider:fields.provider.stringValue,signature:fields.signature.stringValue} as Entry;
}
export async function authorize(token:string,proof:string,policy:Policy,transport:typeof fetch=fetch){
 const identity=await session(token,proof,policy,transport);
 return !!identity&&!identity.signedOut;
}
export async function session(token:string,proof:string,policy:Policy,transport:typeof fetch=fetch,body?:string){
 try{
  if(!proof || !policy.active || !policy.pin || !policy.apiKey || !token || token.length>8192)return false;
  const common={redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(8000)} as const;
  const response=await transport('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key='+encodeURIComponent(policy.apiKey),
    {...common,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token})});
  if(!response.ok)return false;
  const account=(await response.json()).users?.[0];
  if(!account || account.disabled || !account.email || !/^[a-zA-Z0-9_-]{1,128}$/.test(account.localId))return false;
  // Auth lookup and Firestore both authenticate the same token. Check the
  // session cutoff as well, since an issued ID token may outlive a logout.
  const claims=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
  const manual=claims.email_verified===false && !account.emailVerified && claims.firebase?.sign_in_provider==='password';
  if(claims.aud!==project || claims.iss!=='https://securetoken.google.com/'+project ||
    claims.sub!==account.localId || claims.email!==account.email || (!manual&&(!account.emailVerified||claims.email_verified!==true)) ||
    !Number.isSafeInteger(claims.auth_time) || !Number.isSafeInteger(claims.exp) ||
    claims.exp<=Date.now()/1000 || !Number.isFinite(Number(account.validSince)) ||
    claims.auth_time<Number(account.validSince))return false;
  const url='https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/applications/'+account.localId;
  const request=body&&policy.allowLinked?JSON.parse(body):null;
  // Only the linked path can use the signed certificate. Rules on secondDevice
  // independently require the current approved parent and active reviewer.
  const certificate=['channel','watch','list','pull','dmAction','send','guild','typing'].includes(request?.op)?request.certificate:null;
  let parent:Entry,replaced:string|undefined;
  if(certificate){
   parent=certificate;
   if(parent.email!==account.email||parent.status!=='approved')return false;
  }else{
   const res=await transport(url,{...common,headers:{Authorization:'Bearer '+token}});
   if(!res.ok)return false;
   const fields=(await res.json()).fields;
   if(fields.status.stringValue!=='approved'||fields.email.stringValue!==account.email)return false;
   parent=unpack(fields);replaced=fields.replaced?.stringValue;
  }
  if(manual&&parent.provider!=='password-manual')return false;
  if(!await valid(policy.pin,scope,account.localId,parent))return false;
  const message=body===undefined?token:JSON.stringify(['friends-v1',token,body]);
  const main=await checkDevice(proof,message,parent.keys.deviceSigningPublicKey);
  if(certificate&&main)return false;
  const joinedAt=Number(account.createdAt);
  const base={uid:account.localId,at:claims.auth_time,...(Number.isSafeInteger(joinedAt)&&joinedAt>0&&joinedAt<=Date.now()?{joinedAt}:{}),parent:parent.keys.deviceId,parentPub:parent.keys.deviceSigningPublicKey};
  const first={...base,signedOut:false,...(replaced?{replaced}:{}),agreement:parent.keys.agreementPublicKey,device:base.parent,pub:base.parentPub};
  // DM membership and pending additions are checked per device in D1.
  // The primary no longer needs the secondary directory on each pull.
  if(main)return first;
  if(policy.allowLinked!==true)return false;
  const linkedUrl=url.replace('/applications/','/secondDevice/');
  const timed=certificate&&request.cmd==='history'&&request.push===true;
  const linked=timed?await transport(linkedUrl.split('/secondDevice/')[0]+':batchGet',{
    ...common,method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({documents:[linkedUrl.split('/v1/')[1]]})
  }):await transport(linkedUrl,{...common,headers:{Authorization:'Bearer '+token}});
  if(!linked.ok)return false;
  const result=await linked.json() as any;
  const snapshot=timed?(Array.isArray(result)?result[0]:result):null;
  const directory=timed?snapshot.found.fields:result.fields;
  let row=directory,approvedSlot=1;
  if(directory.extras?.mapValue?.fields){
   for(const [slot,entry] of Object.entries<any>(directory.extras.mapValue.fields)){
    const candidate=entry.mapValue.fields;
    if(!/^[2-5]$/.test(slot)||candidate.slot?.stringValue!==slot)continue;
    if(await checkDevice(proof,message,candidate.keys.mapValue.fields.deviceSigningPublicKey.stringValue)){
     row=candidate;approvedSlot=Number(slot);break;
    }
   }
  }
  if(row.status.stringValue!=='approved')return false;
  const method=row.method.stringValue,id=row.parentId.stringValue,child=unpack(row);
  if(id!==parent.keys.deviceId||child.email!==account.email||child.keys.deviceId===id||
    !['admin','device'].includes(method))return false;
  if(method==='device'&&row.reviewer.stringValue!==account.localId)return false;
  if(method==='admin'&&row.reviewer.stringValue===account.localId&&
    (parent.provider!=='google.com'||child.provider!=='google.com'||claims.covoReviewer!==true||claims.firebase?.sign_in_provider!=='google.com'))return false;
  const grant=(v:any)=>({...unpack(v),parentId:v.parentId.stringValue,method:v.method.stringValue,
    old:v.old?.stringValue,slot:v.slot?.stringValue,prior:v.prior?.stringValue});
  const old=row.old?.stringValue;
  if(row.old&&(!old||old===id||old===child.keys.deviceId))return false;
  if((row.slot?.stringValue??'1')!==String(approvedSlot))return false;
  const witnesses=row.chain?.arrayValue?.values??[];
  if(witnesses.length>12||!await validGrant(policy.pin,scope,account.localId,parent,
    {...grant(row),chain:witnesses.map((w:any)=>grant(w.mapValue.fields))}))return false;
  const link=child.keys.deviceId;
  if(directory.retired?.arrayValue?.values?.some((x:any)=>x.stringValue===link))return false;
  if(approvedSlot===1&&!await checkDevice(proof,message,child.keys.deviceSigningPublicKey))return false;
  const signedOut=claims.auth_time<=Number(row.signedOutAt?.integerValue??0);
  return {...base,link,signedOut,checked:snapshot?.readTime,approvedSlot,previous:approvedSlot>1?row.prior?.stringValue:old,agreement:child.keys.agreementPublicKey,device:link,pub:child.keys.deviceSigningPublicKey};
 }catch{return false}
}
export async function deliver(request:Request,policy:Policy,asset:()=>Promise<Uint8Array>,transport:typeof fetch=fetch){
 const denied=()=>new Response(null,{status:403,headers:{'Cache-Control':'no-store'}});
 const token=request.headers.get('Authorization')?.match(/^Bearer ([\w.\-]+)$/)?.[1];
 if(request.method!=='GET'||!token||!await authorize(token,request.headers.get('X-Covo-Device')||'',policy,transport))return denied();
 return new Response(new Blob([new Uint8Array(await asset())]),{headers:{'Cache-Control':'private, no-store',
  'Content-Type':'application/octet-stream','X-Content-Type-Options':'nosniff'}});
}

export async function reviewerIdentity(token:string,cmd:string,op?:string,authorize?:(uid:string,at:number,fields:any)=>Promise<any>,requireRecent=true){
 // Firestore verifies the ID token, reviewer claim and active status.
 const claims=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
 const uid=claims.sub;
 if(typeof uid!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(uid))throw Error('access');
 const response=await fetch('https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/reviewers/'+uid,{
  headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(5000)});
 if(!response.ok)throw Error('access');
 const fields=(await response.json() as any).fields;
 if(fields?.active?.booleanValue!==true)throw Error('access');
 const result=authorize?await authorize(uid,claims.auth_time,fields):undefined;
 if(requireRecent&&(!Number.isSafeInteger(claims.auth_time)||Date.now()-claims.auth_time*1000>=300000))throw Error('reauth');
 if(authorize)return result;
 const permission=cmd==='storage'?'readStorage':cmd==='diagnostics'?(op==='export'?'exportDiagnostics':['status','delete'].includes(op??'')?'manageDiagnostics':'readDiagnostics'):'manageAccounts';
 if(fields?.active?.booleanValue!==true||fields[permission]?.booleanValue!==true)throw Error('access');
 return uid;
}

export async function targetReviewer(token:string,uid:string){
 if(!/^[a-zA-Z0-9_-]{1,128}$/.test(uid))throw Error('access');
 const r=await fetch('https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/reviewers/'+uid,{
 headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error('access');
 return (await r.json() as any).fields;
}

export async function confirmedReplacement(token:string,pin:string,uid:string,old:string,reviewer:string){
 if(typeof uid!=='string'||!/^[-\w]{1,128}$/.test(uid)||typeof old!=='string'||!/^[-\w]{22}$/.test(old))throw Error('device');
 const r=await fetch('https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/applications/'+uid,
  {headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error('access');
 const fields=(await r.json()).fields,entry=unpack(fields);
 if(fields.reviewer?.stringValue!==reviewer||fields.replaced?.stringValue!==old||!await valid(pin,scope,uid,entry))throw Error('changed');
 return entry.keys;
}

export async function verifyExchange(uid:string,pub:string,parent:string,old:string,g:Grant){
 if(!g||g.method!=='device'||g.parentId!==parent||!g.old||!old||old===parent||
    (g.slot?g.prior:g.old)!==old||g.signature?.length!==86||g.keys.deviceId===old)return false;
 return valid(pub,grantScope(scope,g),uid,g);
}

export async function confirmedLinked(token:string,pin:string,uid:string,old:string,reviewer:string,slot:string){
 if(typeof uid!=='string'||!/^[-\w]{1,128}$/.test(uid)||typeof old!=='string'||!/^[-\w]{22}$/.test(old)||typeof slot!=='string'||!/[1-5]/.test(slot)||slot.length!==1)throw Error('device');
 const r=await fetch('https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/secondDevice/'+uid,
  {headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error('access');
 const directory=(await r.json() as any).fields;
 const row=slot==='1'?directory:directory.extras.mapValue.fields[slot].mapValue.fields;
 const parent=row.parentId.stringValue,anchor=row.old.stringValue,entry=unpack(row);
 const purpose=JSON.stringify(['Covo link v1',scope,'admin',parent,anchor,...(slot==='1'?[]:[slot,old])]);
 if(row.reviewer.stringValue!==reviewer||row.method.stringValue!=='admin'||row.status.stringValue!=='approved'||parent===old||
   (slot==='1'?anchor!==old:row.slot.stringValue!==slot||row.prior.stringValue!==old)||
   [directory,...Object.values<any>(directory.extras?.mapValue.fields??{}).map(v=>v.mapValue.fields)].some(x=>x.keys.mapValue.fields.deviceId.stringValue===old)||
   !await valid(pin,purpose,uid,entry))throw Error('changed');
}
