import {publicCard} from '../src/security/linkCard.ts';

const cdns=['githubassets.com','githubusercontent.com','wikimedia.org','tiktokcdn.com','tiktokcdn-us.com','tiktokcdn-eu.com','tiktokcdn-jp.com','tiktokv.com','qiita-image-store.s3.ap-northeast-1.amazonaws.com','qiita.com','zenn.dev','ctfassets.net','assets.st-note.com','steamstatic.com','apple.com','scdn.co','cdninstagram.com','redd.it','bbc.co.uk','bbci.co.uk','yimg.jp','oaistatic.com','media-amazon.com','nimg.jp','pximg.net'];
function imageSource(src,base){
 if(!src||src.length>2048)return;
 const url=new URL(src,base);
 if(url.protocol!=='https:'||url.port||url.username||url.password)return;
 if(url.origin===new URL(base).origin||cdns.some(host=>url.hostname===host||url.hostname.endsWith('.'+host)))return url.href;
}
async function read(url,max,type,signal,send,redirect=true){
 const host=new URL(url).hostname;
 const headers=host.endsWith('.wikipedia.org')||host.endsWith('.wikimedia.org')
  ?{'User-Agent':'CovoLinkPreview/1.0 (+https://covo-talk.web.app/)'}:undefined;
 const response=await send(url,{signal,headers,redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer'});
 // Short links such as TikTok can resolve once within their own site.
 if(redirect&&[301,302,303,307,308].includes(response.status)&&response.headers.get('location')){
  await response.body?.cancel();
  const next=new URL(response.headers.get('location'),url);
  const sameSite=next.origin===new URL(url).origin||new URL(url).hostname.endsWith('.tiktok.com')&&next.hostname==='www.tiktok.com';
  const checked=sameSite&&publicCard(next.href);
  if(!checked)return;
  return read(checked.url,max,type,signal,send,false);
 }
 const mime=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
 if(response.status!==200||!type.test(mime)||!response.body){
  await response.body?.cancel();
  return;
 }
 const stream=response.body.getReader(),buffer=new Uint8Array(max+1);
 let used=0;
 try{
  while(used<=max){
   const {done,value}=await stream.read();
   if(done)break;
   const length=Math.min(value.length,buffer.length-used);
   buffer.set(value.subarray(0,length),used);used+=length;
  }
 }finally{await stream.cancel().catch(()=>{})}
 if(used>max&&mime!=='text/html')return;
 return {url,mime,bytes:buffer.subarray(0,used)};
}
const clean=(text,max)=>typeof text==='string'?text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,' ').replace(/\s+/g,' ').trim().slice(0,max):'';
export async function linkCard(input,send=fetch){
 const source=typeof input==='string'&&publicCard(input);
 if(!source||input!==source.url)return {};
 const result={},signal=AbortSignal.timeout(5500);
 const get=(url,type,max=160*1024)=>read(url,max,type,signal,send);
 async function thumbnail(url){
  if(!url)return;
  const image=await get(url,/^image\/(?:jpeg|png|webp)$/);
  if(!image)return;
  let data='';
  for(let i=0;i<image.bytes.length;i+=8192)data+=String.fromCharCode(...image.bytes.subarray(i,i+8192));
  result.image='data:'+image.mime+';base64,'+btoa(data);
 }
 if(source.id){
  await Promise.allSettled([thumbnail('https://i.ytimg.com/vi/'+source.id+'/mqdefault.jpg'),(async()=>{
   const info=await get('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(input),/^application\/json$/,16384);
   if(!info)return;
   const data=JSON.parse(new TextDecoder().decode(info.bytes));
   result.title=clean(data.title,120);result.description=clean(data.author_name,72);
  })()]);
 }else try{
  const page=await get(input,/^text\/html$/,128*1024);
  if(!page)return {};
  let src,title='';
  const parser=new HTMLRewriter().on('title',{text(t){if(title.length<140)title+=t.text}})
   .on('meta',{element(el){
    const key=(el.getAttribute('property')||el.getAttribute('name')||'').toLowerCase();
    const value=el.getAttribute('content');
    if(key==='og:title'||key==='twitter:title')result.title ||= clean(value,120);
    if(key==='og:description'||key==='description')result.description ||= clean(value,180);
    if(key==='og:image'||key==='twitter:image')src ||= value;
   }});
  await parser.transform(new Response(page.bytes, {headers:{'Content-Type':'text/html;charset=utf-8'}})).arrayBuffer();
  result.title ||= clean(title,120);
  await thumbnail(imageSource(src,page.url));
 }catch{/* A failed or oversized preview leaves the original link usable. */}
 return result;
}
