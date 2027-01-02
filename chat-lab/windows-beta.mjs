export const version='0.1.22';
const digest='1497209489e88a306bc86eec51a332023e9590974dc9e7c460a000c2b2e334c6';
const internal='https://signals.internal/beta/';
const valid=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const hex=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
export function betaAdmin(fields){
 return ['owner','active','manageGrants','registrationSigner'].every(k=>fields?.[k]?.booleanValue===true);
}
export async function authorization(storage,req){
 const approve=req.url===internal+'approve';
 const checking=req.url===internal+'status';
 if(!approve&&!checking&&req.url!==internal+'redeem')return new Response(null,{status:403});
 const id=await req.text();
 if(!valid(id))return new Response(null,{status:403});
 const key='windows-beta';
 const status=await storage.transaction(async tx=>{
  if(approve){
   await tx.put(key,{version,id,until:Date.now()+120000});
   return 204;
  }
  const record=await tx.get(key);
  if(record?.version!==version||record.id!==id)return checking?202:403;
  if(Date.now()>=record.until)return 410;
  if(!checking)await tx.delete(key);
  return 204;
 });
 return new Response(null,{status,headers:{'Cache-Control':'no-store'}});
}
export async function confirmBeta(req,signals){
 const path=new URL(req.url).pathname;
 const checking=path==='/windows/beta/status';
 if((!checking&&path!=='/windows/beta/confirm')||req.method!=='POST'||req.headers.has('Origin')||req.headers.get('Content-Length')!=='64')return new Response(null,{status:403});
 const data=new Uint8Array(await req.arrayBuffer());
 if(data.length!==64)return new Response(null,{status:403});
 // Check the complete installer before reading or consuming an approval.
 if(Array.from(data.subarray(32),n=>n.toString(16).padStart(2,'0')).join('')!==digest)return new Response(null,{status:409});
 return signals.fetch(internal+(checking?'status':'redeem'),{method:'POST',body:await hex(data.subarray(0,32))});
}
export async function installer(store){
 const raw=await store.get('windows-beta:'+version,'arrayBuffer');
 if(raw?.byteLength!==32)throw Error('access');
 const url='https://github.com/qwertyuiop1229/Covo-new/releases/download/windows-beta-v'+version+'/CovoSetup.exe.enc';
 const file=await fetch(url,{headers:{'User-Agent':'Covo-Windows'},signal:AbortSignal.timeout(20000)});
 if(!file.ok||Number(file.headers.get('Content-Length'))>8388608)throw Error('access');
 const packed=await file.arrayBuffer();
 if(packed.byteLength>8388608)throw Error('access');
 const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
 const result=await crypto.subtle.decrypt({name:'AES-GCM',iv:packed.slice(0,12)},key,packed.slice(12));
 if(await hex(result)!==digest)throw Error('access');
 return result;
}
export async function betaAction(p,signals,store,headers){
 if(p.action==='stage'&&p.version===version){
  const key=await store.get('windows-stage:'+version,'arrayBuffer');
  if(!key||key.byteLength!==32)throw Error('unavailable');
  return Response.json({key:btoa(String.fromCharCode(...new Uint8Array(key)))},{headers:{...headers,'Cache-Control':'no-store'}});
 }
 if(p.action==='status')return Response.json({version},{headers});
 if(p.version===version){
  if(p.action==='approve'&&valid(p.challenge)){
   const r=await signals.fetch(internal+'approve',{method:'POST',body:p.challenge});
   return new Response(null,{headers,status:r.status});
  }
  if(p.action==='download')return new Response(await installer(store),{headers:{...headers,
    'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="CovoBetaSetup-'+version+'.exe"'}});
 }
 throw Error('access');
}
