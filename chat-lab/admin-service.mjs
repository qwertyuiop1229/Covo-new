export function adminService(auth,db){
 return async req=>{
  // The public Worker has verified both the request and the new grant with
  // this session's device key. Recheck the live directory inside the commit.
  if(req.method==='POST'&&req.url==='https://auth.internal/exchangeDevice'){
   const {uid,device,old,grant:g,at,pub}=await req.json();
   if(!/^[\w-]{1,128}$/.test(uid)||!/^[-\w]{22}$/.test(old)||!/^[-\w]{22}$/.test(device)||
      old===device||!Number.isSafeInteger(at)||g?.method!=='device'||g.signature?.length!==86)return new Response(null,{status:400});
   const ref=db.doc('secondDevice/'+uid);
   await db.runTransaction(async t=>{
    const app=(await t.get(db.doc('applications/'+uid))).data();
    const row=(await t.get(ref)).data();
    if(app?.status!=='approved'||row?.status!=='approved'||app.keys.deviceId!==row.parentId||
       row.parentId!==g.parentId||old===row.parentId||row.retired?.includes(device))throw Error('changed');
    const source=device===row.parentId?app:[row,...Object.values(row.extras??{})].find(v=>v.keys.deviceId===device);
    if(source?.status!=='approved'||source.keys.deviceSigningPublicKey!==pub||at<=(source.signedOutAt??0))throw Error('access');
    const slot=g.slot;
    if(slot!==undefined&&!['2','3','4','5'].includes(slot))throw Error('slot');
    const target=slot?row.extras?.[slot]:row;
    if(target?.keys.deviceId===g.keys.deviceId&&target.signature===g.signature&&row.retired?.includes(old))return;
    const s=row.swap;
    if(target?.keys.deviceId!==old||row.retired?.includes(old)||s?.status!=='pending'||s.primary||
       s.method!=='device'||s.parentId!==row.parentId||s.old!==row.keys.deviceId||s.slot!==slot||
       s.old!==g.old||s.prior!==g.prior||(slot?s.prior:s.old)!==old||s.email!==g.email||s.provider!==g.provider||
       s.deviceName!==g.deviceName||Object.keys(s.keys).some(k=>s.keys[k]!==g.keys[k]))throw Error('changed');
    const time=db.timeOf?db.timeOf(s.created):s.created;
    const age=Date.now()-time.seconds*1000-time.nanoseconds/1e6;
    if(time.seconds!==g.created.seconds||time.nanoseconds!==g.created.nanoseconds||age<0||age>=600000)throw Error('expired');
    const next={...s,status:'approved',signature:g.signature,reviewer:uid,reviewed:new Date()};
    if(source!==app){
     const {keys,email,provider,created,status,signature,method,parentId}=source;
     const link={keys,email,provider,created,status,signature,method,parentId};
     for(const k of ['slot','old','prior'])if(source[k])link[k]=source[k];
     next.chain=[...(source.chain??[]),link];
     if(next.chain.length>12)throw Error('chain');
    }
    const {swap,...keep}=row;
    const retired=[...(row.retired??[]),old];
    t.set(ref,slot?{...keep,retired,extras:{...row.extras,[slot]:next}}:
      {...next,retired,...(row.extras?{extras:row.extras}:{})});
    t.set(db.doc('streamControl/generation'),{changed:new Date()});
   });
   return new Response(null,{status:204});
  }
  const logout=req.url==='https://auth.internal/logoutDevice';
  if(req.method==='POST'&&(logout||req.url==='https://auth.internal/stopDevice')){
   const {uid,device,old}=await req.json();
   if(!/^[\w-]{1,128}$/.test(uid)||!/^[-\w]{22}$/.test(old)||!/^[-\w]{22}$/.test(device)||(logout&&old===device))return new Response(null,{status:400});
   const ref=db.doc('secondDevice/'+uid);
   const signedOutAt=Math.floor(Date.now()/1000);
   await db.runTransaction(async t=>{
    const app=(await t.get(db.doc('applications/'+uid))).data();
    const row=(await t.get(ref)).data();
    if(!app||app.status!=='approved'||row?.parentId!==app.keys.deviceId||row.status!=='approved'||old===app.keys.deviceId||
     (app.keys.deviceId!==device&&(logout||old!==device)))throw Error('access');
    if(row.retired?.includes(old)){if(logout)throw Error('changed');return}
    const slot=Object.keys(row.extras??{}).find(key=>row.extras[key].keys.deviceId===old);
    const target=slot?row.extras[slot]:row;
    if(target.keys.deviceId!==old||target.status!=='approved')throw Error('changed');
    if(logout){
     if(slot){
      if(!/^[2-5]$/.test(slot))throw Error('changed');
      t.update(ref,{['extras.'+slot+'.signedOutAt']:signedOutAt});
     }
     else t.update(ref,{signedOutAt});
    }else t.update(ref,{retired:[...(row.retired??[]),old]});
    t.set(db.doc('streamControl/generation'),{changed:new Date()});
   });
   return logout?Response.json({signedOutAt}):new Response(null,{status:204});
  }
  if(req.method==='POST'&&req.url==='https://auth.internal/standby'){
   const {uid,at,mode,backup,previous,active,cutoff}=await req.json();
   if(!/^[\w-]{1,128}$/.test(uid)||!Number.isSafeInteger(at)||!Number.isSafeInteger(cutoff)||Math.abs(Date.now()/1000-cutoff)>30||!backup||JSON.stringify(backup).length>2700)return new Response(null,{status:400});
   const ref=db.doc('reviewers/'+uid);
   await db.runTransaction(async t=>{
    const r=(await t.get(ref)).data();
    if(!r?.active||!r.registrationSigner||!(r.manageGrants||r.registrationAllowed)||at<=(r.recoveredAt??0))throw Error('access');
    const same=r.standby&&['pin','cert','iv','box'].every(k=>r.standby[k]===backup[k]);
    if(mode==='save'&&r.activePin===active&&(same||(!r.standby&&!previous)||(previous&&r.standby?.iv===previous)))t.update(ref,{standby:backup,additionalPin:same?r.additionalPin??'':''});
    else if(mode==='add'&&same&&r.activePin===active){
     // Additional devices can use the same verified standby key without rewriting it.
     if(r.additionalPin!==backup.pin&&active!==backup.pin)t.update(ref,{additionalPin:backup.pin});
    }
    else if(mode==='activate'&&same)t.update(ref,{activePin:backup.pin,additionalPin:'',recoveredAt:cutoff});
    else throw Error('changed');
   });
   return new Response(null,{status:204});
  }
  if(req.method==='POST'&&req.url==='https://auth.internal/signer'){
   const {uid,revision,enabled}=await req.json();
   if(typeof uid!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(uid)||!Number.isSafeInteger(revision)||revision<1||typeof enabled!=='boolean')return new Response(null,{status:400});
   const ref=db.doc('reviewers/'+uid);
   await db.runTransaction(async t=>{
    const r=(await t.get(ref)).data();
    if(r?.active!==true||r.registrationSigner!==true||r.owner||r.manageGrants)throw Error('access');
    if((r.signerRevision??0)<revision)t.update(ref,{signerRevision:revision,registrationAllowed:enabled});
    else if(r.signerRevision!==revision||r.registrationAllowed!==enabled)throw Error('changed');
   });
   return new Response(null,{status:204});
  }
  if(req.method==='POST'&&req.url==='https://auth.internal/backup'){
   const {uid,device,backup,previous}=await req.json();
   if(typeof uid!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(uid)||!backup||backup.version!==1||JSON.stringify(backup).length>5000)return new Response(null,{status:400});
   const ref=db.doc('keyRecovery/'+uid);
   await db.runTransaction(async t=>{
    const parent=(await t.get(db.doc('applications/'+uid))).data();
    if(!parent||parent.status!=='approved'||parent.keys.deviceId!==device)throw Error('access');
    const current=(await t.get(ref)).data()?.backup;
    const fields=[...Object.keys(backup).sort(),'iv','salt','ciphertext'];
    if(current?.id===backup.id&&JSON.stringify(current,fields)===JSON.stringify(backup,fields))return;
    if((current?.id??null)!==previous||current?.id===backup.id)throw Error('changed');
    t.set(ref,{device,backup});
   });
   return new Response(null,{status:204});
  }
  if(req.method==='POST'&&req.url==='https://auth.internal/reviewer'){
   const {uid}=await req.json();
   if(typeof uid!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(uid))return new Response(null,{status:400});
   const data=(await db.doc('reviewers/'+uid).get()).data();
   if(data?.active===false)return new Response(null,{status:403});
   if(!data){
    try{
     const user=await auth.getUser(uid);
     if(user.disabled)return new Response(null,{status:403});
     return Response.json({active:{booleanValue:true}});
    }catch(e){
     if(e.code==='auth/user-not-found')return new Response(null,{status:404});
     throw e;
    }
   }
   return Response.json(Object.fromEntries(Object.entries(data).filter(([,v])=>typeof v==='boolean').map(([k,v])=>[k,{booleanValue:v}])));
  }
  if(req.method==='POST'&&req.url==='https://auth.internal/admission'){
   const {revision,paused,until=null,scope}=await req.json();
   if(!Number.isSafeInteger(revision)||revision<1||typeof paused!=='boolean'||until!==null&&(!paused||!Number.isSafeInteger(until)||until<=0))return new Response(null,{status:400});
   if(scope!==undefined&&(!paused||!['only','except'].includes(scope?.audience)||!Array.isArray(scope.accounts)||!scope.accounts.length||scope.accounts.length>64||scope.accounts.some(id=>typeof id!=='string'||!/^[-\w]{1,128}$/.test(id))))return new Response(null,{status:400});
   const ref=db.doc('serviceState/admission');
   const scopeRef=db.doc('serviceState/admissionScope');
   await db.runTransaction(async t=>{
    const prior=(await t.get(ref)).data();
    if(!prior||prior.revision<revision){
     t.set(ref,{revision,paused,until:until===null?null:new Date(until),scoped:!!scope});
     if(scope)t.set(scopeRef,{revision,audience:scope.audience,accounts:scope.accounts});
     // Remove the old audience in the same transaction using the
     // service account's existing create/update permission.
     else if(prior?.scoped)t.set(scopeRef,{revision});
    }else if(prior.revision===revision){
     const oldScope=prior.scoped?(await t.get(scopeRef)).data():null;
     const oldUntil=prior.until instanceof Date?prior.until.getTime():prior.until?.toMillis?.()??null;
     if(prior.paused!==paused||oldUntil!==until||!!prior.scoped!==!!scope||
      scope&&(oldScope?.audience!==scope.audience||JSON.stringify(oldScope?.accounts)!==JSON.stringify(scope.accounts)))throw Error('conflict');
    }
   });
   return new Response(null,{status:204});
  }
  if(req.method!=='POST'||req.url!=='https://auth.internal/revoke')return new Response(null,{status:403});
  const {uid,cutoff}=await req.json();
  if(typeof uid!=='string'||!/^[-a-zA-Z0-9_]{1,128}$/.test(uid)||!Number.isSafeInteger(cutoff)||Math.abs(Date.now()/1000-cutoff)>30)return new Response(null,{status:400});
  const user=await auth.getUser(uid);
  if(Date.parse(user.tokensValidAfterTime)<cutoff*1000)await auth.revokeRefreshTokens(uid,cutoff);
  return new Response(null,{status:204});
 };
}
