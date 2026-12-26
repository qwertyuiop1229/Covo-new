export function convertLegacyInvite(raw,origin){
 let link;
 try{link=new URL(raw)}catch{return null}
 if(link.origin!=='https://covo-talk.pages.dev'||link.username||link.password)return null;
 const code=link.pathname==='/'?link.searchParams.get('invite'):link.pathname.match(/^\/invite\/([a-zA-Z0-9_-]{4,32})\/?$/)?.[1];
 if(!code||!/^[a-zA-Z0-9_-]{4,32}$/.test(code))return null;
 const next=new URL('/',origin);
 next.searchParams.set('invite',code);next.hash='talk';
 return next.href;
}
