export async function inviteAddressTag(secret:string,id:string,email:string){
  const raw=Uint8Array.from(atob(secret.replaceAll('-','+').replaceAll('_','/')+'='),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const message=new TextEncoder().encode(JSON.stringify(['Covo invitation address v1',id,email.trim().toLowerCase()]));
  const signature=new Uint8Array(await crypto.subtle.sign('HMAC',key,message));
  return btoa(String.fromCharCode(...signature)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
