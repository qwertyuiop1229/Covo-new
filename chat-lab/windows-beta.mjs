export const version='0.1.10';
const digest='8d58c14065181a2a2ab077878e4ebd51acd7c9741de34ead63c82f20a25f2084';
const internal='https://signals.internal/beta/';
const valid=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const hex=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
export function betaAdmin(fields){
 return ['owner','active','manageGrants','registrationSigner'].every(k=>fields?.[k]?.booleanValue===true);
}
export async function authorization(storage,req){
 const approve=req.url===internal+'approve';
 if(!approve&&req.url!==internal+'redeem')return new Response(null,{status:403});
 const id=await req.text();
 if(!valid(id))return new Response(null,{status:403});
 const key='windows-beta';
 const ok=await storage.transaction(async tx=>{
  if(approve){
   await tx.put(key,{version,id,until:Date.now()+120000});
   return true;
  }
  const record=await tx.get(key);
  if(record?.version!==version||record.id!==id||Date.now()>=record.until)return false;
  await tx.delete(key);
  return true;
 });
 return new Response(null,{status:ok?204:403});
}
export async function confirmBeta(req,signals){
 if(req.method!=='POST'||req.headers.has('Origin')||req.headers.get('Content-Length')!=='32')return new Response(null,{status:403});
 const nonce=await req.arrayBuffer();
 if(nonce.byteLength!==32)return new Response(null,{status:403});
 return signals.fetch(internal+'redeem',{method:'POST',body:await hex(nonce)});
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
 if(p.action==='status')return Response.json({version},{headers});
 if(p.version===version){
  if(p.action==='approve'&&valid(p.challenge)){
   const r=await signals.fetch(internal+'approve',{method:'POST',body:p.challenge});
   return new Response(null,{headers,status:r.status});
  }
  if(p.action==='download')return new Response(await installer(store),{headers:{...headers,
    'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="CovoSetup-beta-'+version+'.exe"'}});
 }
 throw Error('access');
}
