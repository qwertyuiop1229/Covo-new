import { platformIdPattern } from './platformAdmin';

const serverCollections = ['messages', 'reactions', 'typing', 'roomAccess', 'roomMeta'];

function legacyRemoval(databaseUrl:string,token:()=>Promise<string>,emulator:boolean) {
  const url = new URL(databaseUrl);
  const hosted = url.protocol === 'https:' && !url.port && !url.search
    && /^[a-z0-9-]+(?:\.firebaseio\.com|\.[a-z0-9-]+\.firebasedatabase\.app)$/.test(url.hostname);
  const local = emulator && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port
    && /^demo-[a-z0-9-]+$/.test(url.searchParams.get('ns') ?? '') && [...url.searchParams].length === 1;
  if ((!hosted && !local) || url.pathname !== '/' || url.username || url.password || url.hash) {
    throw new Error('Invalid legacy Realtime Database URL');
  }
  url.pathname = '/.json';
  url.searchParams.set('print', 'silent');
  return async (paths:string[]) => {
    const removals=Object.fromEntries(paths.map(path=>[path,null]));
    const response = await fetch(url, { method: 'PATCH', headers: {
      Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json',
    }, body: JSON.stringify(removals), signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!response.ok) throw new Error('Legacy Realtime Database cleanup failed');
    await response.body?.cancel();
  };
}

export function createLegacyServerCleanup(databaseUrl:string,token:()=>Promise<string>,emulator=false){
  const remove=legacyRemoval(databaseUrl,token,emulator);
  return (server:string)=>{
    if(!platformIdPattern.test(server))throw Error('Invalid server ID');
    return remove(serverCollections.map(collection=>collection+'/servers/'+server));
  };
}

export function createLegacyAccountCleanup(databaseUrl:string,token:()=>Promise<string>,emulator=false){
  const remove=legacyRemoval(databaseUrl,token,emulator);
  return {
    account(uid:string){
      if(!platformIdPattern.test(uid))throw Error('Invalid account ID');
      return remove(['presence/'+uid,'readState/'+uid]);
    },
    room(thread:string,participants:string[]){
      if(participants.length!==2 || participants.some(uid=>!platformIdPattern.test(uid)) ||
        [...participants].sort().join('__')!==thread)throw Error('Invalid DM ID');
      return remove(['messages','reactions','typing','roomAccess'].map(collection=>collection+'/dmThreads/'+thread)
        .concat(participants.map(uid=>'readState/'+uid+'/dms/'+thread)));
    },
  };
}
