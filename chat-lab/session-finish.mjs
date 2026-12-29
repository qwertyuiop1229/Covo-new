// Continue after an interrupted response. Do not queue an unbounded retry.
export async function finishSession(signals,admin,uid,cutoff){
 const send=async(service,url,data)=>{
  for(let attempt=0;attempt<2;attempt++){
   try{
    const res=await service.fetch(url,{method:'POST',body:JSON.stringify(data),signal:AbortSignal.timeout(5500)});
    if(res.ok)return true;
    if(res.status<500)return false;
   }catch{}
  }
  return false;
 };
 const results=await Promise.all([
  send(signals,'https://signals.internal/',{disconnect:uid,cutoff}),
  send(admin,'https://auth.internal/revoke',{uid,cutoff})
 ]);
 return results.every(Boolean);
}

// Never revoke a newer Firebase login to catch up on an old failed request.
// The D1 cutoff continues to reject stale sessions even after the Firebase retry window.
export async function settleSession(db,signals,admin,uid,cutoff,now=Date.now()){
 if(!admin)return false;
 const late=now/1000-cutoff>25;
 const ok=late?(await signals.fetch('https://signals.internal/',{method:'POST',body:JSON.stringify({disconnect:uid,cutoff}),signal:AbortSignal.timeout(5500)})).ok:
  await finishSession(signals,admin,uid,cutoff);
 if(ok)await db.prepare('DELETE FROM next_session_pending WHERE uid=? AND cutoff=?').bind(uid,cutoff).run();
 return ok;
}
