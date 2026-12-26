import {deliver} from './gate';
const allowed='https://covo-talk.web.app';
export default {
 async fetch(request:Request,env:{PUBLIC_KEY:string,FIREBASE_WEB_KEY:string}){
  const headers={'Access-Control-Allow-Origin':allowed,'Access-Control-Allow-Methods':'GET',
   'Access-Control-Allow-Headers':'Authorization,X-Covo-Device','Access-Control-Max-Age':'600','Cache-Control':'no-store','Vary':'Origin'};
  if(request.headers.get('Origin')!==allowed || new URL(request.url).pathname!=='/ready')
   return new Response(null,{status:403,headers:{'Cache-Control':'no-store'}});
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  const response=await deliver(request,{active:true,apiKey:env.FIREBASE_WEB_KEY,pin:env.PUBLIC_KEY},
    async()=>new TextEncoder().encode(JSON.stringify({version:1,state:'admitted'})));
  for(const [name,value] of Object.entries(headers))response.headers.set(name,value);
  return response;
 }
};
