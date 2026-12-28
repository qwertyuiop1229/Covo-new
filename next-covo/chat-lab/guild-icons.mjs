const encoder=new TextEncoder();
export async function guildIconTag(icon){
 const digest=await crypto.subtle.digest('SHA-256',encoder.encode(icon));
 return btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll('+','-').replaceAll('/','_').replace(/=$/,'');
}
