// Store only opaque room IDs and already received post times, never text or names.
type Entry = [string, number];
const key = (uid:string) => 'next-recent-dms/'+uid;
function read(uid:string):Entry[] {
  try {
    const data=JSON.parse(localStorage.getItem(key(uid))??'[]');
    return Array.isArray(data)?data.filter(e=>Array.isArray(e)&&typeof e[0]==='string'&&Number.isSafeInteger(e[1])).slice(0,12):[];
  } catch { return []; }
}
export function recordDmPost(uid:string,room:string,posted:number) {
  if (!Number.isSafeInteger(posted)||posted<=0) return;
  const entries=read(uid);
  if (entries.some(([id,time])=>id===room&&time>=posted)) return;
  const next:Entry[]=[[room,posted],...entries.filter(([id])=>id!==room)];
  next.sort((a,b)=>b[1]-a[1]);
  if (next.findIndex(([id])=>id===room)>=12) return;
  try { localStorage.setItem(key(uid),JSON.stringify(next.slice(0,12))); } catch { /* private browsing */ }
}
export function recentDmUsers(uid:string,threads:readonly {id:string;userId:string}[]) {
  const times=new Map(read(uid));
  return [...threads].sort((a,b)=>(times.get(b.id)??0)-(times.get(a.id)??0)).slice(0,3).map(t=>t.userId);
}
