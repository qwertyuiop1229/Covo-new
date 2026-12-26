import {convertLegacyInvite} from '../next-covo/full-app/legacy-invite.mjs';
// Invoked exclusively by Pages. Private payloads are never published as static JS.
const enc = new TextEncoder();
const cookie = '__Host-covo-access';
const marker = '__Host-covo-present';
const privateHeaders = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'};
const deny = (status=403) => new Response(null,{status,headers:privateHeaders});
function setCookie(headers,name,value,ttl,hidden=true) {
  headers.append('Set-Cookie',name+'='+value+'; Path=/; Secure; SameSite=Strict; Max-Age='+ttl+(hidden?'; HttpOnly':''));
}
function decode64(s) {
  return Uint8Array.from(atob(s), c=>c.charCodeAt(0));
}
export function createGate({origin,backend,files,enrollment=[],signingKey,cipherKey,legacyInviteDestination}) {
  let signing, cipher;
  function mac() {
    return signing ??= crypto.subtle.importKey('raw',decode64(signingKey),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  }
  async function verified(request) {
    const cookies = (request.headers.get('Cookie')||'').split(/; */);
    const nonce = cookies.find(v=>v.startsWith(marker+'='))?.slice(marker.length+1);
    if(!nonce || !/^[a-f0-9-]{36}$/.test(nonce))return false;
    const value = cookies.find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
    if (!value || !/^\d{10}\.[a-zA-Z0-9+/]{43}=$/.test(value)) return false;
    const [exp,signature]=value.split('.');
    return Number(exp)*1000>Date.now() && crypto.subtle.verify('HMAC',await mac(),decode64(signature),enc.encode(exp+'.'+nonce));
  }
  async function verifiedEnrollment(request){
    const value=(request.headers.get('Cookie')||'').split(/; */).find(v=>v.startsWith('__Host-covo-enroll='))?.slice(19);
    if(!value || !/^\d{10}\.[A-Za-z0-9+/]{43}=$/.test(value))return false;
    const [exp,sig]=value.split('.');
    return Number(exp)*1000>Date.now() && crypto.subtle.verify('HMAC',await mac(),decode64(sig),enc.encode('enroll.'+exp));
  }
  async function session(request,env) {
    if (request.method!=='POST' || request.headers.get('Origin')!==origin) return deny();
    const headers=new Headers(privateHeaders);
    const clear=()=>{
      setCookie(headers,cookie,'',0);
      setCookie(headers,marker,'',0,false);
    };
    const token=request.headers.get('Authorization');
    if(!token?.startsWith('Bearer ') || token.length>8192 || !request.headers.get('Content-Type')?.startsWith('application/json')) return deny(401);
    if(Number(request.headers.get('Content-Length')||0)>2048) return deny(413);
    const input=await request.json().catch(()=>null);
    if(!['status','apply','admit','prepareInvite','applyInvite','prepareRegistration','applyRegistrationDevice'].includes(input?.op) || (input.code!==undefined && !/^[a-f0-9]{32}$/.test(input.code))) return deny(400);
    // The trusted service checks Firebase signature, expiry, revocation, verified email and account restrictions.
    if (!env.COVO_AUTH) return deny(502);
    const result=await env.COVO_AUTH.fetch(backend+'/security/v1/registration',{
      method:'POST',redirect:'manual',headers:{Authorization:token,'Content-Type':'application/json',Origin:origin},
      body:JSON.stringify({op:input.op,code:input.code,sessionProtocol:input.sessionProtocol===1?1:undefined,
        ...(input.op==='applyInvite' && {invitation:input.invitation}),...(input.op==='applyRegistrationDevice' && {keys:input.keys})})
    });
    if (result.status===401 || result.status===403) {
      clear();
      return new Response(null,{headers,status:result.status});
    }
    const text=await result.text();
    const body=text ? JSON.parse(text) : null;
    if (result.status===409 && body?.error==='session-upgrade-required') clear();
    if (result.status>=300 && result.status<400) return deny(502);
    if(result.status!==200 || typeof body?.admitted!=='boolean') {

      return Response.json({error:body?.error},{status:result.ok?503:result.status,headers});
    }
    const limits=body.restrictions;
    if(!body.admitted || !limits || limits.deleting || !(limits.mode==='active' ||
      (limits.mode==='suspended' && typeof limits.until==='number' && limits.until<=Date.now()))) {
      clear();
      if((input.op==='prepareInvite' && body.invitationReady===true) || (input.op==='prepareRegistration' && body.registrationDeviceReady===true)){
        const exp=String(Math.floor(Date.now()/1000)+120);
        const sig=await crypto.subtle.sign('HMAC',await mac(),enc.encode('enroll.'+exp));
        setCookie(headers,'__Host-covo-enroll',exp+'.'+btoa(String.fromCharCode(...new Uint8Array(sig))),120);
      }
      return Response.json(body,{headers});
    }
    const payload=token.split('.')[1].replaceAll('-','+').replaceAll('_','/');
    const expiry=JSON.parse(atob(payload)).exp;
    const now=Math.floor(Date.now()/1000);
    if(!Number.isSafeInteger(expiry)||expiry<=now) return deny(401);
    const exp=String(Math.min(expiry,now+3600));
    const nonce=crypto.randomUUID();
    const signature=await crypto.subtle.sign('HMAC',await mac(),enc.encode(exp+'.'+nonce));
    setCookie(headers,cookie,exp+'.'+btoa(String.fromCharCode(...new Uint8Array(signature))),Number(exp)-now);
    setCookie(headers,marker,nonce,Number(exp)-now,false);
    return new Response(null,{status:204,headers});
  }
  return { async fetch(request,env) {
    try {
      const url=new URL(request.url);
      const path=url.pathname;
      if(url.origin!==origin) return deny();
      if(legacyInviteDestination && (path==='/'||path.startsWith('/invite/'))){
        if(!['GET','HEAD'].includes(request.method)) return deny(405);
        const location=convertLegacyInvite(url.href,legacyInviteDestination);
        if(location) return new Response(null,{status:302,headers:{...privateHeaders,Location:location}});
        if(path==='/') return env.ASSETS.fetch(request);
        return deny(404);
      }
      if(path==='/_session/deletion'){
        if(request.method!=='POST' || request.headers.get('Origin')!==origin)return deny();
        const token=request.headers.get('Authorization');
        if(!token?.startsWith('Bearer ') || token.length>8192)return deny(401);
        if(Number(request.headers.get('Content-Length')||0)>256)return deny(413);
        const raw=await request.text();
        if(raw.length>256)return deny(413);
        let input;
        try{input=JSON.parse(raw);}catch{return deny(400);}
        if(!input || !(input.op==='status' || input.op==='advance' && Number.isSafeInteger(input.revision)))return deny(400);
        const response=await env.COVO_AUTH.fetch(backend+'/security/v1/account/deletion',{
          method:'POST',redirect:'manual',headers:{Authorization:token,'Content-Type':'application/json',Origin:origin},
          body:JSON.stringify(input.op==='status'?{op:'status'}:{op:'advance',revision:input.revision}),
        });
        return new Response(response.body,{status:response.status,headers:{...privateHeaders,'Content-Type':'application/json'}});
      }
      if(path==='/_session/start') return await session(request,env);
      if(!Object.hasOwn(files,path) || !['GET','HEAD'].includes(request.method) ||
        request.headers.get('Sec-Fetch-Mode')==='navigate' || request.headers.get('Sec-Fetch-Site')==='cross-site' || !(await verified(request)) && !(enrollment.includes(path) && await verifiedEnrollment(request))) return deny();
      const [file,type]=files[path];
      const headers={...privateHeaders,'Content-Type':type};
      if(request.method==='HEAD')return new Response(null,{headers});
      const asset=await env.ASSETS.fetch(new Request(origin+file));
      if(!asset.ok) return deny(503);
      const data=new Uint8Array(await asset.arrayBuffer());
      cipher ??= crypto.subtle.importKey('raw',decode64(cipherKey),'AES-GCM',false,['decrypt']);
      const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:enc.encode(path)},await cipher,data.subarray(12));
      return new Response(bytes,{headers});
    } catch { return deny(502); }
  }};
}
