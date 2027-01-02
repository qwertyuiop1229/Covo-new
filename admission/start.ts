import {noticeContent} from './noticeContent';
import {setGoogleUnlock} from './auth-bridge';
import {advanceSplash} from './splash';
import {accountSlots,savedAccount,notificationAccount,selectedAccount,switchAccount} from './account-slots';
import {openDeviceDialog,showDeviceActionNotice} from './device-dialog';
import {retryFinish} from './retry-finish';
import {deviceLabel,deviceNameLimit,registrationDeviceName,uniqueDeviceName,suggestedDeviceName} from './device-name';
import {prepareHistory,rememberHistory} from '../full-app/history-key';
import {prepare,recover,authorizeChange,type Standby} from './standby';
import {installStandby} from './approval';
import {openRecoveryBackup} from '../src/crypto/deviceLifecycle';
import {unsubscribeFromWebPush,savedPush} from '../full-app/push';
import {bindNext} from '../full-app/actions';
import {lockGate} from './auth-bridge';
import {authSession,beginStartup,chatReturnUrl,consoleRequested,consoleUrl,finishStartup,personal,personalConsole,reuseAccount} from './auth-session';
import {showLogin,waitForLoginStyle} from './login-ui';
import {reviewNotice,reviewerPanel,clearUI,settings} from './auth-ui';
import {prove} from './device-proof';
import {signInWithPopup,GoogleAuthProvider,createUserWithEmailAndPassword,
 signInWithEmailAndPassword,sendEmailVerification,signOut,reauthenticateWithPopup,type User} from 'firebase/auth';
import {getFirestore,connectFirestoreEmulator,doc,onSnapshot,getDocFromServer,setDoc,runTransaction,updateDoc,serverTimestamp,
 query,collection,where,limit,getDocsFromServer} from 'firebase/firestore';
import {getFirestore as getReadDatabase,connectFirestoreEmulator as connectReadEmulator,doc as readDoc,getDoc as readServer} from 'firebase/firestore/lite';
import {createGeneratedDeviceVault,openGeneratedDeviceSecret} from '../src/crypto/generatedDeviceVault';
import {openDeviceVaultStore} from '../src/crypto/deviceStore';
import {deviceKeysEqual,unlockDeviceVault} from '../src/crypto/deviceKeys';
import {reviewerKey,sign,valid,validGrant,grantRecord,grantScope,type Grant,type Entry} from './approval';
import {loadUi,type UiPackage} from '../full-app/ui-modules';
import {clearDiagnostics,describeDiagnostic,nameDiagnosticModule,recordDiagnostic,recordFirestoreDiagnostic,startDiagnostics} from '../src/security/diagnostics';
import {watchReports} from '../src/security/autoDiagnostics';
import {withRequestDeadline} from '../src/services/requestDeadline';
import {finishUiRecovery,recoverUiAsset,retryUiAsset} from './release-recovery';
import {releaseAsset} from '../src/utils/appRelease';
import {startupLog} from './startup-log';

declare const LOCAL:boolean, TRUSTED_PIN:string, PROTECTED_UI:boolean;
startDiagnostics();
const {app,auth,projectId}=await authSession();
const noticeKey='next-notice';
function queueNotice(received:number,ticket?:string){
 if(!Number.isSafeInteger(received)||received>Date.now()+5000||Date.now()-received>86400000)return;
 if(ticket&&!/^[a-f0-9-]{36}$/.test(ticket))ticket=undefined;
 const owner=notificationAccount();
 if(owner!==undefined&&owner!==selectedAccount()){switchAccount(owner,{received,ticket});return}
 if(ticket)sessionStorage.setItem('next-ticket',ticket);
 else sessionStorage.removeItem('next-ticket');
 sessionStorage.setItem(noticeKey,String(received));
 window.dispatchEvent(new Event('next-notice'));
}
const entryURL=new URL(location.href);
if(entryURL.searchParams.has('notice')){
 queueNotice(Number(entryURL.searchParams.get('notice')),entryURL.hash.split('&ticket=')[1]);
 if(entryURL.hash.startsWith('#talk&ticket='))entryURL.hash='#talk';
 entryURL.searchParams.delete('notice');history.replaceState(history.state,'',entryURL);
}
navigator.serviceWorker?.addEventListener('message',e=>{
 if(e.source===navigator.serviceWorker.controller&&e.data?.type==='covo-notice'){
  queueNotice(e.data.received,e.data.ticket);
  e.ports[0]?.postMessage(true);
 }
});
const db=getFirestore(app);
const readDb=getReadDatabase(app);
if(LOCAL)connectFirestoreEmulator(db,'127.0.0.1',8793);
if(LOCAL)connectReadEmulator(readDb,'127.0.0.1',8793);
const namespace=projectId+'-(default)',scope=JSON.stringify([location.origin,namespace]);
const store=openDeviceVaultStore(namespace),google=new GoogleAuthProvider();
google.setCustomParameters({prompt:'select_account'});
const box=document.querySelector('section')!,alert=document.querySelector('[role=alert]')!;
function add<K extends keyof HTMLElementTagNameMap>(tag:K,text=''){
 const el=document.createElement(tag);el.textContent=text;box.append(el);return el;
}
let endWait=()=>{};
function followDecision(ref:ReturnType<typeof pairRef>,user:User,ms:number,hint:HTMLElement,device?:{request:Pair;swap?:boolean;approved:(row:Pair)=>Promise<void>}){
 endWait();
 if(ms<=0){if(device)refreshDecision(user,hint);return;}
 const stop=()=>{
  unsubscribe();clearTimeout(timer);
  document.removeEventListener('visibilitychange',visible);
  window.removeEventListener('pagehide',suspend);
  endWait=()=>{};
 };
 const suspend=()=>{
  stop();
  const back=()=>{
   if(document.visibilityState!=='visible')return;
   endWait();
   refreshDecision(user,hint);
  };
  document.addEventListener('visibilitychange',back);
  window.addEventListener('pageshow',back);
  endWait=()=>{
   document.removeEventListener('visibilitychange',back);
   window.removeEventListener('pageshow',back);
   endWait=()=>{};
  };
 };
 const visible=()=>{if(document.visibilityState==='hidden')suspend()};
 const timer=setTimeout(()=>{
  stop();
  if(device)refreshDecision(user,hint);
  else hint.textContent='自動確認を終了しました。下のボタンで最新の状況を確認できます。';
 },ms);
 const unsubscribe=onSnapshot(ref,{includeMetadataChanges:true},snap=>{
  if(auth.currentUser!==user){stop();return}
  if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
  const current=device?.swap?snap.data()?.swap:snap.data();
  if(current?.status==='pending'&&(!device||
   current.keys?.deviceId===device.request.keys.deviceId&&current.created?.isEqual(device.request.created)))return;
  stop();
  const row=snap.data() as Pair|undefined;
  const match=row&&[row,...Object.values(row.extras??{})].some(entry=>entry.status==='approved'&&
   device&&entry.keys?.deviceId===device.request.keys.deviceId&&entry.created.isEqual(device.request.created));
  refreshDecision(user,hint,match&&device&&!device.request.primary?()=>device.approved(row!):refresh);
 },()=>{stop();hint.textContent='下のボタンで最新の状況を確認できます。'});
 document.addEventListener('visibilitychange',visible);
 window.addEventListener('pagehide',suspend);
 endWait=stop;
 visible();
}
type DeviceView='choose'|'code'|'approval'|'waiting'|'complete';
function screen(title:string,hint='',view?:DeviceView){
 clearUI();
 const main=box.closest('main')!;
 delete main.dataset.authView;
 main.dataset.admissionStep='';
 delete main.dataset.deviceView;
 if(view)main.dataset.deviceView=view;
 endWait();
 const nav=document.querySelector('nav')!;
 const stage=view
  ? ({choose:1,code:2,approval:2,waiting:2,complete:3} as const)[view]
  : title.includes('完了')?3:title.includes('待って')||title.includes('番号')?2:title.includes('申請します')||title.includes('使います')?1:0;
 nav.hidden=!stage;nav.replaceChildren();
 if(stage){nav.setAttribute('aria-label','全3段階の'+stage+'段階目');for(let i=0;i<3;i++){const bar=document.createElement('i');if(i<stage)bar.className='on';nav.append(bar)}}
 box.replaceChildren();alert.textContent='';add('h1',title);if(hint)add('p',hint);
}
let busy=false;
let pendingDecision:(()=>void)|undefined;
function refreshDecision(user:User,hint:HTMLElement,proceed=refresh){
 const update=()=>{if(auth.currentUser===user&&box.contains(hint))void run(proceed)};
 if(busy)pendingDecision=update;else update();
}
let displayedUid:string|null=null;
let consoleUid:string|undefined;
async function run(fn:()=>Promise<unknown>){
 if(busy)return;
 busy=true;alert.textContent='';
 const buttons=Array.from(box.querySelectorAll('button'));
 buttons.forEach(b=>b.disabled=true);
 try{await fn()}catch(e:any){
   const code=e.code;
   if(auth.currentUser && !box.querySelector('button')){screen('登録状況を確認できません');button('もう一度確認',refresh);leave()}
   alert.textContent=['auth/user-disabled','auth/email-already-in-use','auth/account-exists-with-different-credential'].includes(code)
    ?'このアドレスは登録済みか、旧版で使われていました。以前のアカウントは自動で引き継げません。'
    :code==='auth/invalid-credential'?'メールアドレスとパスワードを確認してください。'
    :code==='auth/weak-password'?'より長いパスワードを指定してください。'
    :code==='auth/popup-closed-by-user'?'ログインをキャンセルしました。'
    :code==='auth/too-many-requests'?'しばらく待ってからお試しください。'
    :e.message==='changed'?'申請が変わりました。戻ってもう一度確認してください。'
    :e.message==='signer'?'登録した管理者ブラウザーから開いてください。'
    :'確認できませんでした。接続を確認し、もう一度お試しください。';
   if(LOCAL)console.warn('verification',code||e.name);
   if(!box.querySelector('button'))button('もう一度確認',refresh);
 }finally{
   buttons.forEach(b=>b.disabled=false);busy=false;
   window.dispatchEvent(new Event('covo-admission-idle'));
   const decision=pendingDecision;pendingDecision=undefined;
   if((auth.currentUser?.uid??null)!==displayedUid)void refreshSession();
   else decision?.();
 }
}
function button(text:string,fn:()=>Promise<unknown>,primary=false){
 const b=add('button',text);b.type='button';if(primary)b.className='primary';
 b.onclick=()=>void run(fn);return b;
}
function leave(){button('ログアウト',async()=>{
 const user=auth.currentUser;
 if(user&&savedPush(user))await Promise.race([unsubscribeFromWebPush(user).catch(()=>{}),new Promise(resolve=>setTimeout(resolve,1800))]);
 if(auth.currentUser===user){await signOut(auth);login()}
})}
function login(){
 displayedUid=null;
 endWait();
 box.replaceChildren();
 alert.textContent="";
 showLogin(null,refresh);
}
function verification(user:User,apply?:(deviceName:string)=>Promise<void>){
 endWait();
 displayedUid=user.uid;
 showLogin(user,async()=>{
  await user.getIdToken(true);
  if(auth.currentUser!==user)return;
  if(busy)pendingDecision=()=>{if(auth.currentUser===user)void run(refresh)};
  else await run(refresh);
 },apply);
}
type Pair=Entry & {chain?:Grant[],retired?:string[],extras?:Record<string,Pair>,slot?:string,prior?:string,signedOutAt?:number,primary?:boolean,swap?:Pair,old?:string,method:'admin'|'device',parentId:string,reviewer?:string};
function pairScope(p:Pair){
 return grantScope(scope,p);
}
async function numberFor(uid:string,p:Pair){
 const value=JSON.stringify([p.primary?'primary':pairScope(p),uid,p.created.seconds,p.created.nanoseconds,p.keys.deviceId,p.keys.deviceSigningPublicKey]);
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
 return String(new DataView(bytes).getUint32(0)%1000000).padStart(6,'0').replace(/^(...)/,'$1 ');
}
function pairRef(uid:string){return doc(db,'secondDevice',uid)}
function deviceNameField(existing:Entry[]=[]){
 const suggested=uniqueDeviceName(suggestedDeviceName(),existing);
 const label=add('label','この端末の名前（任意）');
 const field=document.createElement('input');
 label.append(field);
 field.type='text';field.name='deviceName';field.maxLength=deviceNameLimit;
 field.autocomplete='off';field.placeholder='例 自宅の端末';field.value=suggested;
 const note=add('p');
 note.hidden=true;
 const preview=()=>{
  const value=field.value.trim();
  const name=uniqueDeviceName(value,existing);
  note.hidden=!value||name===value;
  note.textContent=note.hidden?'':'登録名は「'+name+'」になります。';
 };
 field.addEventListener('input',preview);
 return (id:string)=>registrationDeviceName(field.value,id,existing);
}
function replacesDevice(p:Pair,retired:string[]=[]){
 const previous=p.slot?p.prior:p.old;
 return !!p.primary||!!previous&&!retired.includes(previous);
}

function approvalClock(created:Pair['created'],label:HTMLElement,number?:HTMLElement,expire?:()=>void){
 const deadline=created.toMillis()+600000;
 let timer:number|undefined;
 label.setAttribute('role','timer');
 label.style.fontVariantNumeric='tabular-nums';
 const update=()=>{
  clearTimeout(timer);
  if(!label.isConnected){stop();return}
  const left=Math.max(0,Math.min(600000,deadline-Date.now()));
  const seconds=Math.ceil(left/1000);
  label.textContent=seconds?'有効期限まで '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'申請の有効期限が切れました。もう一度申請してください。';
  if(!seconds){if(number)number.remove();expire?.();stop();return}
  if(!document.hidden)timer=window.setTimeout(update,left%1000||1000);
 };
 const cleanup=new MutationObserver(()=>{if(!label.isConnected)stop()});
 function stop(){
  clearTimeout(timer);
  cleanup.disconnect();
  document.removeEventListener('visibilitychange',update);
 }
 cleanup.observe(box,{childList:true});
 if(label.parentElement!==box&&label.parentElement)cleanup.observe(label.parentElement,{childList:true});
 document.addEventListener('visibilitychange',update);
 update();
}

async function review(user:User,key:CryptoKey,uid:string,p:Pair,dialog?:HTMLDialogElement,stillCurrent=()=>true,retired:string[]=[],issuer?:Pair){
 const draw:typeof screen=dialog?((heading,text)=>{
  const title=document.createElement('h2'),detail=document.createElement('p');
  title.textContent=heading;detail.textContent=text??'';dialog.replaceChildren(title,detail);
 }):screen;
 const append=dialog?((tag:'p'|'output',text:string)=>{const el=document.createElement(tag);el.textContent=text;dialog.append(el);return el}):add;
 const code=await numberFor(uid,p);
 if(auth.currentUser!==user||dialog&&(!dialog.open||!dialog.isConnected)||!stillCurrent())return;
 const compare=uid===user.uid?'新しく使う端末に表示された6桁の番号と、下の番号が同じなら許可してください。':'申請した本人に6桁の番号を聞き、下の番号と同じなら許可してください。';
 const applicant=p.email+' の申請です。';
 if(p.primary)draw('最初の端末を交換しますか？',applicant+'交換すると、以前の最初の端末では利用できなくなります。'+compare,'approval');
 else if(replacesDevice(p,retired))draw('端末を交換しますか？',applicant+'交換すると、選んだ端末では利用できなくなります。'+compare,'approval');
 else draw('端末を追加しますか？',applicant+compare,'approval');
 append('p','新しく使う端末 '+deviceLabel(p));
 const number=append('output',code);
 number.setAttribute('aria-label','6桁の確認番号');
 const timerLabel=append('p','');
 const decisions:HTMLButtonElement[]=[];
 async function answer(ok:boolean){
  if(Date.now()>=p.created.toMillis()+600000)throw Error('expired');
  if(p.method==='admin')await confirmReviewer(user);
  const signature=await sign(key,ok&&p.primary?scope:ok?pairScope(p):'decline:'+pairScope(p),uid,p);
  if(auth.currentUser!==user)return;
  const exchange=p.method==='device'&&p.old&&replacesDevice(p,retired);
  if(ok&&exchange){
   if(p.primary||uid!==user.uid)throw Error('changed');
   const old=p.slot?p.prior:p.old;
   if(!old||issuer?.keys.deviceId===old)throw Error('changed');
   const grant={...grantRecord({...p,status:'approved',signature}),deviceName:p.deviceName,
    created:{seconds:p.created.seconds,nanoseconds:p.created.nanoseconds}};
   const body=JSON.stringify({op:'exchangeDevice',old,grant});
   // The same signed grant is idempotent even if the first response was lost.
   await retryFinish(()=>auth.currentUser===user&&!locked(user),async()=>{
    const token=await user.getIdToken();
    const proof=await prove(key,JSON.stringify(['friends-v1',token,body]));
    if(auth.currentUser!==user||locked(user))throw Error('changed');
    const response=await fetch(reportsEndpoint,{method:'POST',body,headers:{Authorization:'Bearer '+token,'X-Device':proof},
      signal:AbortSignal.timeout(15000),cache:'no-store',redirect:'error'});
    if(response.status>=500)throw Error('temporary');
    if(!response.ok||!(await response.json()).ok)throw Error('changed');
   });
  }else await runTransaction(db,async tx=>{
   const ref=pairRef(uid),row=(await tx.get(ref)).data() as Pair|undefined;
   const now=p.old?row?.swap:row;
   if(p.old&&(row?.keys.deviceId!==p.old||now?.slot!==p.slot||now?.prior!==p.prior))throw Error("changed");
   if(auth.currentUser!==user||!now||now.status!=='pending'||!now.created.isEqual(p.created)||
      now.primary!==p.primary||now.method!==p.method||now.parentId!==p.parentId||now.provider!==p.provider||
      now.email!==p.email||now.deviceName!==p.deviceName||!deviceKeysEqual(now.keys,p.keys))throw Error('changed');
   let witness:{chain?:Grant[]}={};
   if(ok&&p.method==='device'&&p.old){
    if(!row||p.primary||replacesDevice(p,row.retired)||user.uid!==uid)throw Error('changed');
    if(issuer){
     const active=issuer.slot?row.extras?.[issuer.slot]:row;
     if(!active||!deviceKeysEqual(active.keys,issuer.keys)||active.status!=='approved'||row.retired?.includes(active.keys.deviceId))throw Error('changed');
     if((active.chain?.length??0)>=12)throw Error('別の登録済み端末で承認してください。');
     witness={chain:[...(active.chain??[]),grantRecord(active)]};
    }
   }
   if(ok&&p.primary){
    const app=doc(db,'applications',uid),prior=(await tx.get(app)).data() as (Entry & {retired?:string[]})|undefined;
    if(prior?.keys.deviceId!==p.parentId||prior.keys.accountSigningPublicKey!==p.keys.accountSigningPublicKey||p.method!=='admin')throw Error('changed');
    tx.update(doc(db,'keyRecovery',uid),{device:p.keys.deviceId});
    tx.set(app,{keys:p.keys,...(p.deviceName?{deviceName:p.deviceName}:{}),email:p.email,provider:p.provider,created:p.created,status:'approved',signature,reviewer:user.uid,reviewed:serverTimestamp(),replaced:p.parentId,retired:[...(prior.retired??[]),p.parentId]});
    tx.set(doc(db,'streamControl','generation'),{changed:serverTimestamp()});
    if(p.old&&row){
     if(row.status!=='approved'||row.parentId!==prior.keys.deviceId||row.email!==prior.email||
       !await validGrant(TRUSTED_PIN,scope,uid,prior,row))throw Error('changed');
     const retained:Pair={keys:row.keys,...(row.deviceName?{deviceName:row.deviceName}:{}),...(row.signedOutAt?{signedOutAt:row.signedOutAt}:{}),email:row.email,provider:row.provider,created:row.created,status:'approved',method:'admin',parentId:p.keys.deviceId};
     const extras:Record<string,Pair>={};
     for(const [slot,old] of Object.entries(row.extras??{})){
      if(old.slot!==slot||old.parentId!==prior.keys.deviceId||!await validGrant(TRUSTED_PIN,scope,uid,prior,old))throw Error('changed');
      const updated:Pair={...old,method:'admin',parentId:p.keys.deviceId,reviewer:user.uid};
      delete updated.chain;
      extras[slot]={...updated,signature:await sign(key,pairScope(updated),uid,updated)};
     }
     tx.set(ref,{...retained,retired:row.retired??[],...(row.extras?{extras}:{}),reviewer:user.uid,reviewed:serverTimestamp(),signature:await sign(key,pairScope(retained),uid,retained)});
    }else tx.delete(ref);
    return;
   }
   if(p.old){
    const retired=p.method==='device'?row!.retired??[]:[...(row?.retired??[]),...(p.slot?(p.prior?[p.prior]:[]):[p.old])];
    if(ok&&p.method==='admin'&&(!p.slot||p.prior))tx.set(doc(db,'streamControl','generation'),{changed:serverTimestamp()});
    if(ok&&p.slot&&row){
     if(row.extras?.[p.slot]?.keys.deviceId!==p.prior)throw Error('changed');
     const {swap,...keep}=row;
     tx.set(ref,{...keep,retired,extras:{...row.extras,[p.slot]:{...now,...witness,status:'approved',signature,reviewer:user.uid,reviewed:serverTimestamp()}}});
    }
    else if(ok)tx.set(ref,{...now,...witness,retired,...(row?.extras?{extras:row.extras}:{}),status:'approved',signature,reviewer:user.uid,reviewed:serverTimestamp()});
    else tx.update(ref,{'swap.status':'denied'});
    return;
   }
   tx.update(ref,{signature,status:ok?'approved':'denied',reviewer:user.uid,reviewed:serverTimestamp()});
  });
  if(ok&&p.method==='admin'&&(p.primary||(p.slot?p.prior:p.old))){
   dialog?.close();
   const finish=async()=>{
    screen(replacesDevice(p,retired)?'交換の完了を確認しています':'追加の完了を確認しています','接続が戻ると自動で続けます。','waiting');
    const title=box.querySelector('h1');
    const active=()=>auth.currentUser===user&&title!==null&&title===box.querySelector('h1');
    try{
     const response=await retryFinish(active,async()=>{
     const token=await user.getIdToken();
     if(!active())throw Error('cancelled');
     const r=await fetch('https://covo-next-chat.astro-fray-server.workers.dev/direct',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify(p.primary?{op:'finishPrimary',uid,old:p.parentId}:{op:'finishLinked',uid,old:p.slot?p.prior:p.old,slot:p.slot??'1'}),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
     if(r.status>=500)throw Error('temporary');
     return r;
     });
     if(!active())return;
     if(!response.ok)throw Error('retry');
     screen('許可しました',replacesDevice(p,retired)?'以前の端末の利用を停止しました。新しい端末でチャットを開いてください。':'新しい端末でチャットを開いてください。');
     reviewNotice(replacesDevice(p,retired)?'端末の交換を許可しました。':'新しい端末を許可しました。');
     button('戻る',refresh,true);
    }catch{
     if(!active())return;
     screen(replacesDevice(p,retired)?'交換の完了を確認しています':'追加の完了を確認しています','承認は済んでいます。接続を確認し、もう一度試すか、新しい端末でチャットを開いてください。','waiting');
     button('もう一度試す',finish,true);leave();
    }
   };
   await finish();return;
  }
  if(dialog){
   dialog.close();
   window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid:user.uid,message:ok?(exchange?'端末を交換しました。':'新しい端末を許可しました。'):'端末の申請を断りました。'}}));
   return;
  }
  if(ok&&uid===user.uid&&!p.primary&&(!LOCAL||location.pathname==='/friends')){
   if(location.pathname==='/admission.html'&&!personal){location.assign('/?view=chat#talk');return}
   if(!personal)location.hash='talk';
   await refresh();
   return;
  }
  screen(ok?'許可しました':'申請を断りました',ok?(uid===user.uid?'新しい端末に戻ってください。画面が変わらないときは「結果を確認」を押してください。':'申請した端末に結果が自動で届きます。'):'端末は追加されていません。');
  reviewNotice(ok?'新しい端末を許可しました。':'端末の申請を断りました。');
  button('戻る',refresh,true);
 }
 if(dialog){
  const controls=document.createElement('div'),status=document.createElement('p');
  controls.className='covo-device-dialog-actions';status.setAttribute('role','status');
  const choice=(label:string,run:()=>Promise<void>,primary=false)=>{
   const action=document.createElement('button');action.type='button';action.textContent=label;
   if(primary)action.className='primary';
   action.onclick=async()=>{
    const buttons=controls.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);
    try{await run()}catch{status.textContent='申請を反映できませんでした。接続と申請状況を確認してください。'}
    finally{buttons.forEach(b=>b.disabled=false)}
   };
   controls.append(action);
   return action;
  };
  decisions.push(choice('許可する',()=>answer(true),true),choice('心当たりがない・断る',()=>answer(false)));
  choice('戻る',async()=>{dialog.close()});
  dialog.append(controls,status);
 }else{
  decisions.push(button('許可する',()=>answer(true),true),button('心当たりがない・断る',()=>answer(false)));
  button('戻る',refresh);leave();
 }
 approvalClock(p.created,timerLabel,number,()=>decisions.forEach(action=>action.remove()));
}
function retiredLinkedDevice(u:User,initial:NonNullable<Awaited<ReturnType<typeof store.read>>>){
  screen('この端末の利用は終了しました','チャットを使うには、この端末をもう一度登録してください。');
  button('この端末を登録し直す',async()=>{
   if(auth.currentUser!==u||!store.replaceRevoked)return;
   const next=await createGeneratedDeviceVault(namespace,u.uid);
   await store.markRegistered(u.uid,initial.publicKeys.deviceId);
   await store.replaceRevoked(initial,next);
   await refresh();
  },true);leave();
}
// An approval can arrive long after the original sign-in splash was dismissed.
// Only release the flag we acquired. The workspace keeps its own flag until paint.
function beginApprovedChat(){
 const ownsStartup=!document.documentElement.hasAttribute('data-covo-starting');
 if(ownsStartup)beginStartup();
 advanceSplash(30);
 return ownsStartup?finishStartup:()=>{};
}
async function link(u:User,parent:Entry,provider:string,initial:Awaited<ReturnType<typeof store.read>>,approved?:Pair){
 const ref=pairRef(u.uid);
 const latest=async()=> (await withRequestDeadline(new AbortController().signal,()=>readServer(readDoc(readDb,'secondDevice',u.uid)),8000)).data() as Pair|undefined;
 const directory=approved??await latest();
 if(initial&&directory?.retired?.includes(initial.publicKeys.deviceId))return retiredLinkedDevice(u,initial);
 const request=Object.values(directory?.extras??{}).find(x=>x.keys.deviceId===initial?.publicKeys.deviceId)??directory;
 const own=box.dataset.reviewer===u.uid&&(parent as Entry&{reviewer?:string}).reviewer===u.uid;
 const lostApprovalDevice=()=>{if(own)button('承認に使っていた端末が手元にない場合',async()=>{location.hash='manage';await refresh()})};
 const instructions='承認に使う端末で同じアカウントのCovoを開き、表示された6桁の番号がこの画面と一致したら「許可する」を押してください。';
 let local=initial;
 if(auth.currentUser!==u)return;
 const existing=[parent,...(directory?.status==='approved'?[directory,...Object.values(directory.extras??{})].filter(entry=>!directory.retired?.includes(entry.keys.deviceId)):[])];
 let nameFor=(id:string)=>registrationDeviceName(suggestedDeviceName(),id,existing);
 async function showPending(request:Pair,swap=false){
  const thisDevice=!!local&&deviceKeysEqual(local.publicKeys,request.keys);
  const code=thisDevice?await numberFor(u.uid,request):'';
  if(auth.currentUser!==u)return;
  const title=swap?(replacesDevice(request,directory?.retired)?'入れ替えの確認中です':'端末を追加しています'):'番号を確認してください';
  const self=request.method==='device'||own;
  const reason=swap&&!replacesDevice(request,directory?.retired)
   ?'追加端末を登録済みです。'
   :swap||request.primary?'端末交換の本人確認です。':'元の端末に代わる本人確認です。';
  const guide=self?instructions:reason+'この6桁はCovo運営だけに伝えてください。';
  const draw=(showNumber:boolean)=>{
   if(showNumber){
    screen(title,(request.primary?'最初の端末を交換する申請です。':'')+guide,'approval');
    add('output',code).setAttribute('aria-label','6桁の確認番号');
    if(self){
     add('p','番号が自動で出ない場合は「ユーザー設定」→「マイアカウント」→「この端末」の「端末の操作を開く」→「端末の申請を確認」と進んでください。');
     if(request.method==='admin')add('p','運営コンソールでは「端末の申請・署名端末の管理」→「端末の申請を確認」からも開けます。');
    }
   }else if(thisDevice)screen('端末の承認を待っています','申請はそのままです。承認待ちの間は番号をもう一度表示できます。','waiting');
   else screen('別の端末の申請が残っています',request.method==='admin'
    ?'端末を追加する申請が承認待ちです。心当たりがなければCovo運営に連絡してください。'
    :'端末を追加する申請が承認待ちです。心当たりがなければ、登録済みの端末で申請を断ってください。','waiting');
   const countdown=add('p');
   if(showNumber)box.querySelector('output')?.after(countdown);
   approvalClock(request.created,countdown,box.querySelector('output')??undefined);
   const hint=add('p',thisDevice?'結果が出ると自動で切り替わります。':'新しく申請する場合は、先の申請の期限が切れるまでお待ちください。');
   followDecision(ref,u,Math.min(600000,request.created.toMillis()+600000-Date.now()),hint,{request,swap,approved:row=>link(u,parent,provider,local,row)});
   if(thisDevice&&!showNumber)button('確認番号を表示',async()=>draw(true),true);
   button('結果を確認',async()=>{
    const row=await latest();
    if(auth.currentUser!==u||!box.contains(hint))return;
    const decision=row&&[row,...Object.values(row.extras??{})].find(entry=>entry.keys?.deviceId===request.keys.deviceId&&entry.created.isEqual(request.created));
    if(decision?.status==='approved'&&!request.primary)await link(u,parent,provider,local,row);
    else if(decision?.status!=='pending'||swap)await refresh();
   },showNumber);
   if(showNumber)button('戻る',async()=>draw(false));
   leave();
  };
  draw(thisDevice);
 }
 function recovery(){
  if(local)return;
  button('バックアップから再開',async()=>{
   const back=Array.from(box.childNodes);
   const nav=document.querySelector('nav')!,bars=Array.from(nav.childNodes),hidden=nav.hidden;
   const main=box.closest('main')!,previousDeviceView=main.dataset.deviceView;
   const label=nav.getAttribute('aria-label');
   screen('バックアップから再開','保存した回復コードを貼り付けてください。次に、普段の端末かCovo運営に承認を頼みます。','code');
   const hint=box.querySelector('p')!;
   let mode:'code'|'passphrase'='code';
   const input=add('input');input.type='password';input.maxLength=512;input.autocomplete='off';input.setAttribute('aria-label','復旧情報');
   input.placeholder='COVO1. から始まるコード';
   input.spellcheck=false;input.autocapitalize='none';
   input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)box.querySelector<HTMLButtonElement>('button.primary')?.click()};
   button('次へ',async()=>{
    if(auth.currentUser!==u)return;
    if(!input.value.trim()){alert.textContent='入力してください。';input.focus();return}

    if(mode==='code'&&!/^COVO1\.[A-Za-z0-9_-]{43}$/.test(input.value.trim())){
     alert.textContent='回復コードを最初から最後まで貼り付けてください。';input.focus();return
    }
    const data=(await getDocFromServer(doc(db,'keyRecovery',u.uid))).data();
    if(auth.currentUser!==u||!box.contains(input))return;
    if(!data||data.device!==parent.keys.deviceId){alert.textContent='この端末で使えるバックアップがありません。';return}

    const result=await openRecoveryBackup(u.uid,parent.keys.accountSigningPublicKey,data.backup,mode,mode==='code'?input.value.trim():input.value).catch(()=>null);
    input.value='';
    if(!result){alert.textContent='回復コードか合言葉を確認してください。';return}
    const restored=await createGeneratedDeviceVault(namespace,u.uid,result.material);
    if(auth.currentUser!==u||restored.publicKeys.accountSigningPublicKey!==parent.keys.accountSigningPublicKey)throw Error('changed');
    await rememberHistory(u.uid,restored.publicKeys.deviceId,await prepareHistory(u.uid,result.material.root));
    await store.add({...restored,firstRegistrationPending:true});
    await refresh();
   },true);
   const other=add('button','以前の合言葉を使う');
   other.onclick=()=>{
    mode=mode==='code'?'passphrase':'code';
    input.value='';alert.textContent='';
    hint.textContent=mode==='code'?'保存した回復コードを貼り付けてください。次に端末の承認を頼みます。':'回復コードを作ったときの合言葉を入力してください。ログイン用のパスワードとは別です。';
    input.placeholder=mode==='code'?'回復コード':'合言葉（復旧用パスフレーズ）';
    other.textContent=mode==='code'?'以前の合言葉を使う':'回復コードを使う';
    input.focus();
   };
   button('戻る',async()=>{
    if(auth.currentUser!==u||!box.contains(input))return;
    input.value='';alert.textContent='';box.replaceChildren(...back);
    if(previousDeviceView)main.dataset.deviceView=previousDeviceView;else delete main.dataset.deviceView;
    nav.replaceChildren(...bars);nav.hidden=hidden;
    if(label)nav.setAttribute('aria-label',label);
    box.querySelectorAll('button').forEach(b=>b.disabled=false);
    box.querySelector<HTMLButtonElement>('button.primary')?.focus();
   });
  });
 }
 if(request?.status==='approved'){
  if(!local||!deviceKeysEqual(local.publicKeys,request.keys)){
   const swap=request.swap;
   if(swap?.status==='pending'&&Date.now()-swap.created.toMillis()<600000)return showPending(swap,true);
   const recovered=local&&local.publicKeys.accountSigningPublicKey===parent.keys.accountSigningPublicKey&&parent.provider===provider;
   if(recovered){
    screen('端末をどう使いますか？','交換後は選んだ端末が使えなくなります。最初の端末の復旧はCovo運営が確認します。','choose');
    nameFor=deviceNameField(existing);
    button(deviceLabel(parent,existing)+'を交換する',async()=>{
     if(!local||auth.currentUser!==u)return;
     await updateDoc(ref,{swap:{primary:true,email:u.email,keys:local.publicKeys,deviceName:nameFor(local.publicKeys.deviceId),created:serverTimestamp(),provider,method:'admin',status:'pending',parentId:parent.keys.deviceId,old:request.keys.deviceId}});
     await refresh();
    },true).dataset.replaceDeviceSlot='primary';
   }
   const slots=['2','3','4','5'];
   const available=request.retired?.includes(request.keys.deviceId)?'1':slots.find(k=>!request.extras?.[k]||request.retired?.includes(request.extras[k].keys.deviceId));
   async function extra(slot:string,method:'device'|'admin'){
    if(!local){local=await createGeneratedDeviceVault(namespace,u.uid);await store.add({...local,firstRegistrationPending:true})}
    if(auth.currentUser!==u||!request)return;
    const prior=request.extras?.[slot]?.keys.deviceId;
    await updateDoc(ref,{swap:{...(slot==='1'?{}:{slot}),...(prior?{prior}:{}),email:u.email,keys:local.publicKeys,deviceName:nameFor(local.publicKeys.deviceId),created:serverTimestamp(),provider,method,status:'pending',parentId:parent.keys.deviceId,old:request.keys.deviceId}});
    await refresh();
   }
   if(!recovered){
    screen(available?'この端末を追加しますか？':'交換する端末を選んでください',
     available?'登録済み '+(1+[request,...Object.values(request.extras??{})].filter(r=>!request.retired?.includes(r.keys.deviceId)).length)+' / 6台。ログアウトした端末も登録数に含まれます。':'登録が上限に達しています。ログアウトした端末も登録数に含まれます。使わなくなった端末を選んでください。','choose');
   }
   if(!recovered)nameFor=deviceNameField(existing);
   if(available){
    button('この端末を追加する',()=>extra(available,'device'),!recovered);
    add('p','同じアカウントでログイン中の登録済み端末で、6桁の番号を確認して許可してください。');
    button('登録済み端末が使えないのでCovo運営に頼む',()=>extra(available,'admin'));
   }
   const exchangeMethod=async(slot:string,old:Pair)=>{
    screen('交換を承認する方法','「'+deviceLabel(old,existing)+'」を交換します。許可すると、この端末ではログインできなくなります。','choose');
    add('p','交換する端末以外で、同じアカウントにログイン中の端末を使ってください。');
    button('別の登録済み端末で承認する',()=>extra(slot,'device'),true);
    button('交換をCovo運営に頼む',()=>extra(slot,'admin'));
    button('戻る',refresh);
   };
   const choose=add('details','');choose.className='device-replace-list';const heading=document.createElement('summary');heading.textContent='登録済みの端末を交換する';choose.append(heading);
   choose.open=!available;
   for(const [k,v] of Object.entries(request.extras??{})){
    if(request.retired?.includes(v.keys.deviceId))continue;
    button(deviceLabel(v,existing)+'を交換する',()=>exchangeMethod(k,v)).dataset.replaceDeviceSlot=k;
    choose.append(box.lastElementChild!);
   }
   if(available!=='1'){
   button(deviceLabel(request,existing)+'を交換する',()=>exchangeMethod('1',request)).dataset.replaceDeviceSlot='1';choose.append(box.lastElementChild!);
   }
   if(!choose.querySelector('button'))choose.remove();
   lostApprovalDevice();recovery();leave();return;
  }

  const release=beginApprovedChat();
  try{
   if(request.parentId!==parent.keys.deviceId||request.email!==u.email||!local||!deviceKeysEqual(local.publicKeys,request.keys)
      ||!await validGrant(TRUSTED_PIN,scope,u.uid,parent,request)){
    screen('この端末の登録を確認できません','登録済みの端末で設定を確認してください。手元にない場合は、Covo運営にお問い合わせください。');
    button('もう一度確認',refresh,true);leave();return;
   }
   // Match the self-approved secondary device rule in gate.ts before requesting the app.
   if(auth.currentUser!==u)return;
   if(request.method==='admin'&&request.reviewer===u.uid){
    setGoogleUnlock(u,true);
    if(provider!=='google.com'){
     screen('Googleでチャットを再開','この端末は運営権限で承認したため、ログイン中のアカウントで Google の本人確認が必要です。端末を登録し直す必要はありません。','choose');
     button('Googleで本人確認して開く',async()=>{
      if(auth.currentUser!==u)return;
      await reauthenticateWithPopup(u,google);
      if(auth.currentUser!==u)return;
      const verified=await u.getIdTokenResult(true);
      if(auth.currentUser!==u)return;
      if(verified.signInProvider!=='google.com'){alert.textContent='Google の本人確認を完了できませんでした。';return}
      await refresh();
     },true);
     leave();return;
    }
   }else setGoogleUnlock(u,false);
   advanceSplash(44);
   const unlocked=await unlockDeviceVault(local,await openGeneratedDeviceSecret(namespace,local));
   if(auth.currentUser!==u)return;
   screen('端末の確認が完了しました','開ける個チャを自動で準備します。この端末では次回から番号の確認は不要です。','complete');leave();

   if(!LOCAL||location.pathname==='/friends'){
    const title=box.querySelector('h1');
    const signedInAt=Number((await u.getIdTokenResult()).claims.auth_time);
    if(auth.currentUser!==u||title!==box.querySelector('h1'))return;
    const receive=bindApprovals(u,parent,unlocked.deviceSigningKey,false,request);
    const stop=onSnapshot(ref,{includeMetadataChanges:true},snap=>{
     if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
     const pair=request.slot?snap.data()?.extras?.[request.slot]:snap.data();
     if(Number(pair?.signedOutAt??0)>=signedInAt&&auth.currentUser===u&&box.querySelector('h1')===title){void signOut(auth);return}
     if(snap.data()?.retired?.includes(local?.publicKeys.deviceId)&&local&&auth.currentUser===u&&box.querySelector('h1')===title){
      retiredLinkedDevice(u,local);return;
     }
     if(pair?.status!=='approved'||pair.keys?.deviceId!==local?.publicKeys.deviceId)return revoke();
     receive(snap.data() as Pair);
    },()=>revoke());
    function revoke(){
     if(auth.currentUser!==u||box.querySelector('h1')!==title)return;
     screen('この端末の利用は終了しました','別の端末に入れ替えられたか、利用許可を確認できません。');
     button('登録状況を確認',refresh);leave();
    }
    const observer=new MutationObserver(()=>{if(box.querySelector('h1')!==title){stop();observer.disconnect()}});
    observer.observe(box,{childList:true});
   }
   await chat(u,local.publicKeys,unlocked.deviceSigningKey,unlocked.agreementKey,parent);return;
  }finally{release()}
 }
 if(request?.status==='pending'&&Date.now()-request.created.toMillis()<600000)return showPending(request);
 async function ask(method:'admin'|'device',primary=false){
  if(!local){local=await createGeneratedDeviceVault(namespace,u.uid);await store.add({...local,firstRegistrationPending:true})}
  if(auth.currentUser!==u)return;
  await setDoc(ref,{...(primary?{primary:true}:{}),email:u.email,keys:local.publicKeys,deviceName:nameFor(local.publicKeys.deviceId),created:serverTimestamp(),provider,method,status:'pending',parentId:parent.keys.deviceId});
  await link(u,parent,provider,local);
 }
 if(local&&local.publicKeys.accountSigningPublicKey===parent.keys.accountSigningPublicKey&&local.publicKeys.deviceId!==parent.keys.deviceId&&parent.provider===provider){
  screen('端末をどう使いますか？','今の端末を残すなら追加、使わなくなった端末があるなら交換を選んでください。どちらも承認が必要です。','choose');
  nameFor=deviceNameField(existing);
  button(deviceLabel(parent,existing)+'を交換する',()=>ask('admin',true),true).dataset.replaceDeviceSlot='primary';
  button(own?'運営コンソールに申請する':'手元にないのでCovo運営に頼む',()=>ask('admin'));
  button('普段の端末に申請する',()=>ask('device'));
  lostApprovalDevice();leave();return;
 }
 if(own){
  screen('この端末でも使いますか？','登録済み端末のチャット画面で番号を確認してください。運営コンソールでの承認も選べます。','choose');
  nameFor=deviceNameField(existing);
  button('普段の端末に申請する',()=>ask('device'),true);
  button('運営コンソールに申請する',()=>ask('admin'));lostApprovalDevice();recovery();leave();return;
 }
 let draft:string|undefined;
 const backToMethods=async()=>{
  draft=box.querySelector<HTMLInputElement>('input[name="deviceName"]')?.value;
  chooseMethod();
 };
 function chooseMethod(){
  screen('この端末でも使いますか？','新しい端末の登録には承認が必要です。使える方法を選んでください。','choose');
  button('元の端末で承認する',async()=>showMethod('device'),true);
  button('元の端末が使えない',async()=>showMethod('admin'));
  leave();
 }
 function showMethod(method:'device'|'admin'){
  const hasOriginal=method==='device';
  screen(hasOriginal?'元の端末で承認する':'元の端末が使えない',
   hasOriginal?'元の端末でCovoを開いてください。ログアウトしている場合は、同じアカウントでログインし直してください。申請を送ると、元の端末を前面にしたときに確認画面が開きます。'
    :'Covo運営に承認を依頼できます。回復コードを保存している場合は、バックアップから再開する方法もあります。','choose');
  nameFor=deviceNameField(existing);
  const name=box.querySelector<HTMLInputElement>('input[name="deviceName"]');
  if(name&&draft!==undefined)name.value=draft;
  button(hasOriginal?'普段の端末に申請する':'Covo運営に申請する',()=>ask(method),true);
  if(!hasOriginal)recovery();
  button('戻る',backToMethods);
  leave();
 }
 chooseMethod();
}

async function updateStandby(user:User,key:CryptoKey,mode:'save'|'activate'|'add',backup:Standby,previous?:string){
 const token=await user.getIdToken();
 const proof=await authorizeChange(key,user.uid,token,mode,backup,previous);
 if(auth.currentUser!==user||locked(user))throw Error('changed');
 const response=await fetch('https://covo-next-chat.astro-fray-server.workers.dev/direct',{
  method:'POST',body:JSON.stringify({op:'standby',mode,backup,proof,previous}),
  headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(25000)});
 if(!response.ok||!(await response.json()).ok)throw Error('changed');
}
const defaultStandby={screen,box,add,button,alert,refresh,leave};
async function createStandby(user:User,key:CryptoKey,chain:string,previous?:string,ui=defaultStandby){
 const {screen,box,add,button,alert,refresh}=ui;
 if(chain.length>1470){alert.textContent='署名端末の再登録が必要です。';return}
 const {backup,code}=await prepare(key,user.uid,chain);
 if(auth.currentUser!==user||locked(user))return;
 screen('管理者用コードを保存',(previous?'再発行すると、前のコードで追加した端末は承認できなくなります。新しいコードで追加し直してください。チャットのログインは維持されます。':'')+'ほかの端末で承認を行うときや、端末を紛失したときに必要です。チャット用の回復コードとは別に、パスワード管理アプリなどへ保存してください。','code');
 const field=add('input');field.readOnly=true;field.value=code;field.setAttribute('aria-label','管理者用コード');field.onclick=()=>field.select();
 button('コピー',async()=>{await navigator.clipboard.writeText(code);reviewNotice('コピーしました。')});
 button('保存したので有効にする',async()=>{
  if(!box.contains(field))return;
  try{await updateStandby(user,key,'save',backup,previous)}
  catch{alert.textContent='保存を確認できません。同じコードを保管したまま再試行してください。';return}
  field.value='';screen('復旧の準備ができました','新しい端末で運営コンソールを開き、同じGoogleアカウントと管理者用コードを使います。','complete');
  button('戻る',refresh,true);
 },true);
 button('キャンセル',refresh);
}
function restoreStandby(user:User,b:Standby,ui=defaultStandby,lost=false){
 const {screen,box,add,button,alert,refresh,leave}=ui;
 if(lost)screen('紛失した端末からのアクセスを止める','この端末に承認権限を移し、この端末を含む全端末のチャットと運営コンソールからログアウトします。再ログインには Google の本人確認が必要です。続ける場合のみ管理者用コードを入力してください。','code');
 else screen('承認できる端末を追加','管理者用コードを入力してください。既存の端末でも引き続き承認でき、チャットのログインも維持されます。','code');
 const field=add('input');field.type='password';field.autocomplete='off';field.placeholder='管理者用コード';field.setAttribute('aria-label','管理者用コード');
 const current=()=>box.contains(field)&&field.isConnected&&auth.currentUser===user&&!locked(user);
 button(lost?'承認権限を移して全端末からログアウト':'承認端末に追加する',async()=>{
  const code=field.value.trim();
  field.value='';
  const pair=await recover(TRUSTED_PIN,user.uid,b,code).catch(()=>null);
  if(!current())return;
  if(!pair){alert.textContent='管理者用コードを確認してください。';return}
  try{
   await confirmReviewer(user);
   if(!current())return;
   await updateStandby(user,pair.privateKey,lost?'activate':'add',b);
   if(auth.currentUser!==user||(!lost&&!current()))return;
   await installStandby(scope,user.uid,pair);
  }catch{
   if(!current())return;
   if(!lost){alert.textContent='端末を追加できませんでした。接続と最新の管理者用コードを確認してください。';return}
   screen('引き継ぎの完了を確認できません','運営コンソールで再度ログインし、同じコードでやり直してください。','waiting');
   leave();return;
  }
  if(auth.currentUser!==user)return;
  if(!lost){if(current())await refresh();return}
  await signOut(auth);
  login();
 },!lost);
 if(!lost)button('端末を紛失した場合',async()=>restoreStandby(user,b,ui,true));
 button(lost?'端末の追加に戻る':'キャンセル',lost?async()=>restoreStandby(user,b,ui):refresh);
}
async function confirmReviewer(user:User){
 const token=await user.getIdTokenResult();
 if(auth.currentUser!==user)throw Error('changed');
 if(Date.now()-Date.parse(token.authTime)>=285000){
  await reauthenticateWithPopup(user,google);
  await user.getIdToken(true);
 }
 if(auth.currentUser!==user)throw Error('changed');
}
const returnToChat=async()=>{location.assign(chatReturnUrl().href)};
const defaultReview={screen,add,box,alert,leave,button,refresh,returnToChat,review,createStandby,restoreStandby};
async function admin(user:User,explicitConsole:boolean,ui=defaultReview){
 const {screen,add,box,alert,leave,button,refresh,returnToChat,review,createStandby,restoreStandby}=ui;
 const tab=ui!==defaultReview;
 screen('登録申請');
 const reviewerDoc=await getDocFromServer(doc(db,'reviewers',user.uid)).catch((error:unknown)=>{
  if(auth.currentUser!==user)return;
  const denied=(error as {code?:string}|null)?.code==='permission-denied';
  screen('運営コンソールを開けません',denied
   ?'このアカウントの運営権限を確認できませんでした。'
   :'運営権限の確認に失敗しました。接続を確認して、もう一度お試しください。');
  if(!denied)button('もう一度確認',refresh,true);
  if(explicitConsole)button('チャットに戻る',returnToChat,denied);
  leave();
 });
 if(!reviewerDoc||auth.currentUser!==user)return;
 const adminDoc=reviewerDoc.data();
 leave();
 const restricted=()=>{add('p','登録申請の承認には登録済みの署名端末と承認権限が必要です。');return reviewerPanel(box,alert,false,tab)};
 if(adminDoc?.registrationSigner!==true||!(adminDoc.manageGrants===true||adminDoc.registrationAllowed===true))return restricted();
 if(!TRUSTED_PIN){
  button('このブラウザーで署名鍵を準備',async()=>{
   const {pin}=await reviewerKey(scope,user.uid,true);
   screen('管理者の公開鍵','公開鍵が登録されるまで承認できません。');add('code',pin);leave();
  },true);return;
 }
 const signer=await reviewerKey(scope,user.uid).catch(()=>null);
 if(!signer||(signer.pin!==(adminDoc.activePin??TRUSTED_PIN)&&signer.pin!==adminDoc.additionalPin)){
  if(adminDoc.standby){
   screen('承認できる端末を追加しますか？','管理者用コードを使うと、これまでの端末とこの端末の両方で承認できます。','choose');
   button('管理者用コードで端末を追加',async()=>restoreStandby(user,adminDoc.standby),true);
   button('チャットを開く',returnToChat);leave();return reviewerPanel(box,alert,false,tab);
  }
  if(explicitConsole){
   screen('この端末では申請を承認できません','管理者用コードの準備がまだです。承認に使っている端末が手元にある場合は、運営コンソールで「管理者用コードを作成」を選んでください。使えない場合は署名端末の再登録が必要です。','choose');
   button('チャットに戻る',returnToChat,true);leave();return;
  }
  return restricted();
 }
 if(signer.pin===(adminDoc.activePin??TRUSTED_PIN))button(adminDoc.standby?'管理者用コードを再発行':'管理者用コードを作成',async()=>{await confirmReviewer(user);await createStandby(user,signer.key,signer.chain,adminDoc.standby?.iv)});
 const pending=await getDocsFromServer(query(collection(db,'applications'),where('status','==','pending'),limit(30)));
 if(auth.currentUser!==user)return;

 for(const d of pending.docs){
  if(d.id===user.uid)continue;
  const entry=d.data() as Entry;
  const row=add('div');
  row.dataset.reviewAddress=entry.email;
  row.dataset.requestTime=entry.created.toDate().toLocaleString('ja-JP');
  row.dataset.reviewStatus=entry.provider==='password-manual'?'メール未確認・本人を確認してから承認してください':entry.provider==='password'?'メール確認済み · 鍵の準備完了':'Google · 鍵の準備完了';
  row.append(button('承認',async()=>{
   await confirmReviewer(user);
   const signature=await sign(signer.key,scope,d.id,entry);
   if(!await valid(TRUSTED_PIN,scope,d.id,{...entry,status:'approved',signature}))throw Error('signer');
   if(auth.currentUser!==user)return;
   await runTransaction(db,async tx=>{
    const latest=(await tx.get(d.ref)).data();
    if(auth.currentUser!==user||latest?.status!=='pending'||!latest.created.isEqual(entry.created)||latest.email!==entry.email||latest.provider!==entry.provider||latest.keys?.deviceId!==entry.keys.deviceId)throw Error('changed');
    tx.update(d.ref,{reviewer:user.uid,signature,status:'approved',reviewed:serverTimestamp()});
   });
   reviewNotice('登録申請を承認しました。');
   row.replaceChildren();row.dispatchEvent(new Event('review-complete',{bubbles:true}));
  },true));
  row.append(button('却下',async()=>{
   if(!confirm(entry.email+' の登録申請を却下しますか？ 申請が取り消され、本人は再申請できます。'))return;
   await confirmReviewer(user);
   await runTransaction(db,async tx=>{
    const latest=(await tx.get(d.ref)).data();
    if(auth.currentUser!==user||latest?.status!=='pending'||!latest.created.isEqual(entry.created)||latest.email!==entry.email||latest.provider!==entry.provider||latest.keys?.deviceId!==entry.keys.deviceId)throw Error('changed');
    tx.delete(d.ref);
   });
   reviewNotice('登録申請を却下しました。');
   row.replaceChildren();row.dispatchEvent(new Event('review-complete',{bubbles:true}));
  }));
 }
 button('端末の申請を確認',async()=>{
  const results=await getDocsFromServer(query(collection(db,'secondDevice'),where('status','==','pending'),where('method','==','admin'),where('created','>',new Date(Date.now()-600000)),limit(30)));
  const d=results.docs.find(d=>d.id===user.uid)??results.docs.find(d=>d.data().method==='admin'&&Date.now()-d.data().created.toMillis()<600000);
  if(!d){
   const swaps=await getDocsFromServer(query(collection(db,'secondDevice'),where('swap.status','==','pending'),where('swap.created','>',new Date(Date.now()-600000)),limit(30)));
   const adminRequests=swaps.docs.filter(d=>d.data().swap?.method==='admin');
   const next=adminRequests.find(d=>d.id===user.uid)??adminRequests[0];
   if(next)return review(user,signer.key,next.id,next.data().swap,undefined,undefined,next.data().retired);
   reviewNotice('確認が必要な端末はありません。');return;
  }
  await review(user,signer.key,d.id,d.data() as Pair);
 });
 button('申請一覧を更新',refresh).slot='reload-review';
 return reviewerPanel(box,alert,true,tab);
}
// Use a separate rendering root. The chat keeps its connection and its scroll state.
window.addEventListener('covo-console-mount',event=>{
 const container=(event as CustomEvent<HTMLElement>).detail;
 const user=auth.currentUser;
 if(!user||!('__COVO_DESKTOP__' in window)||!container?.isConnected)return;
 const status=document.createElement('p');status.setAttribute('role','alert');
 let current:HTMLElement|undefined;
 const dispose=()=>{current?.dispatchEvent(new Event('dispose'));current?.remove()};
 container.addEventListener('dispose',dispose,{once:true});
 async function open(){
  dispose();
  const panel=current=document.createElement('section');
  container.replaceChildren(panel,status);
  const valid=()=>panel.isConnected&&user===auth.currentUser;
  const add:typeof defaultReview.add=(tag,text='')=>{
   const node=document.createElement(tag);node.textContent=text;panel.append(node);return node;
  };
  const screen:typeof defaultReview.screen=(title,hint)=>{
   panel.dispatchEvent(new Event('dispose'));
   panel.replaceChildren();container.append(status);status.textContent='';add('h1',title);if(hint)add('p',hint);
  };
  const back=async()=>{window.dispatchEvent(new Event('covo-console-back'))};
  const button:typeof defaultReview.button=(label,action,primary)=>{
   const node=add('button',label);node.type='button';node.className=primary?'primary':'covo-secondary';
   node.onclick=async()=>{
    if(!valid()||node.disabled)return;
    node.disabled=true;
    try{await action()}catch{if(valid())status.textContent='操作を完了できませんでした。権限と接続を確認してください。'}
    finally{node.disabled=false}
   };
   return node;
  };
  const standby={screen,box:panel,add,button,alert:status,refresh:open,leave:()=>{button('戻る',open)}};
  const showRequest:typeof review=async(u,key,uid,p,_dialog,_check,retired)=>{
   if(!valid())return;
   const dialog=document.createElement('dialog');dialog.className='covo-device-dialog';
   panel.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
   try{await review(u,key,uid,p,dialog,valid,retired)}catch(error){dialog.close();throw error}
  };
  screen('運営権限を確認しています…');
  try{
   const token=await user!.getIdTokenResult(true);
   if(!valid())return;
   if(!user!.emailVerified||token.claims.covoReviewer!==true){screen('運営権限を確認できませんでした');return}
   if(token.signInProvider!=='google.com'){
    screen('Google で本人確認してください');
    button('Google で確認して開く',async()=>{await reauthenticateWithPopup(user!,google);if(valid())await open()},true);
    return;
   }
   await admin(user!,true,{box:panel,alert:status,add,button,screen,leave:()=>{},refresh:open,returnToChat:back,
    review:showRequest,createStandby:(u,k,c,p)=>createStandby(u,k,c,p,standby),restoreStandby:(u,b)=>restoreStandby(u,b,standby)});
  }catch{if(valid()){screen('運営コンソールを開けませんでした');button('再試行',open)}}
 }
 void open();
});
function locked(u:User){
 return lockGate?.(u,()=>{screen('チャットをロックしました');document.querySelectorAll('dialog[open]').forEach(d=>(d as HTMLDialogElement).close())},()=>{if(auth.currentUser===u)void run(refresh)});
}
async function refresh(){
 const u=auth.currentUser;
 selectDiagnosticUser(u);
 displayedUid=u?.uid??null;
 if(!u)return login();
 if(locked(u))return;
 const token=await u.getIdTokenResult();
 if(auth.currentUser!==u||locked(u))return;
 if(localStorage.getItem('next-removal/'+u.uid)){
  screen('アカウント削除の確認','削除を中断した場合は本人確認して続けてください。');
  const event=new CustomEvent('next-removal-panel',{detail:box,cancelable:true});
  if(window.dispatchEvent(event))leave();
  return;
 }
 const manual=!u.emailVerified;
 const route=new URL(location.href);
 const challenge=route.searchParams.get('approveBeta');
 const version=route.searchParams.get('setupBeta');
 if(challenge&&/^[a-f0-9]{64}$/.test(challenge)&&version&&/^\d+\.\d+\.\d+$/.test(version)){
  const done=async()=>{
   route.searchParams.delete('approveBeta');route.searchParams.delete('setupBeta');
   location.replace(route.href);
  };
  if(manual||token.claims.covoReviewer!==true||token.signInProvider!=='google.com'){
   screen('管理者のログインが必要です','ベータ版のインストールには、運営管理者の Google アカウントを使用してください。');
   button('アカウントを選び直す',async()=>{await signOut(auth);login()},true);
   button('キャンセル',done);return;
  }
  screen('インストールの確認','Covo Beta  '+version,'approval');
  const output=add('output',challenge.slice(0,8).toUpperCase().replace(/^(.{4})/,'$1  '));
  output.setAttribute('aria-label','インストーラーの確認コード');
  add('p','この PC で開始したセットアップとコードが一致する場合だけ、許可してください。');
  button('インストールを許可',async()=>{
   if(auth.currentUser!==u||locked(u))return;
   const res=await fetch('https://covo-next-chat.astro-fray-server.workers.dev/direct',{
    method:'POST',headers:{Authorization:'Bearer '+await u.getIdToken(),'Content-Type':'application/json'},
    body:JSON.stringify({op:'control',cmd:'windowsBeta',action:'approve',version,challenge}),
    redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)
   }).catch(()=>null);
   if(auth.currentUser!==u||locked(u))return;
   if(res?.status!==204){alert.textContent=res?.status===403?'管理者権限とベータ版のバージョンを確認してください。':'接続できませんでした。もう一度お試しください。';return}
   route.searchParams.delete('approveBeta');route.searchParams.delete('setupBeta');
   history.replaceState(history.state,'',route);
   screen('確認できました','Covo Beta のセットアップに戻り、2分以内に「インストール」を押してください。前面に出ない場合はタスクバーから開けます。');
   button('Covo を開く',refresh,true);
  },true);
  button('キャンセル',done);
  return;
 }
 const wantsConsole=consoleRequested(route);
 if(wantsConsole&&(manual||token.claims.covoReviewer!==true||token.signInProvider!=='google.com')){
  const eligible=!manual&&token.claims.covoReviewer===true;
  screen(eligible?'Googleで本人確認してください':'運営コンソールを開けません',
   eligible?'このアカウントに連携したGoogleアカウントを選ぶと、運営コンソールを開けます。':'運営権限のあるGoogleアカウントでログインしてください。','choose');
  if(eligible)button('Googleで確認して開く',async()=>{
   await reauthenticateWithPopup(u,google);
   if(auth.currentUser!==u)return;
   const verified=await u.getIdTokenResult(true);
   if(verified.signInProvider!=='google.com'){
    alert.textContent='Googleでのログインを確認できませんでした。「アカウントを選び直す」からGoogleで続けてください。';
    return;
   }
   await refresh();
  },true);
  button('アカウントを選び直す',async()=>{if(auth.currentUser===u){await signOut(auth);login()}});
  button('チャットに戻る',returnToChat);
  return;
 }
 if(manual&&token.signInProvider!=='password')return verification(u);
 const reviewer=!manual&&token.claims.covoReviewer===true&&token.signInProvider==='google.com';
 const preferChat=consoleUid!==u.uid&&location.pathname!=='/admission.html'&&location.hash!=='#manage'&&
  (localStorage.getItem('next-use-chat/'+u.uid)==='1'||(reviewer&&!personal&&TRUSTED_PIN&&!(await reviewerKey(scope,u.uid).catch(()=>null))));
 if(auth.currentUser!==u||locked(u))return;
 if(reviewer&&(!personal||personalConsole)&&(wantsConsole||(!preferChat&&location.hash!=='#talk'))){
  consoleUid=u.uid;
  await admin(u,wantsConsole);
  if(auth.currentUser===u)advanceSplash(96);
  return;
 }
 if(reviewer&&!personal)box.dataset.reviewer=u.uid;else delete box.dataset.reviewer;
 advanceSplash(25);
 const ref=doc(db,'applications',u.uid);
 // A one-shot server read after waking the tab must not wait for the old
 // Firestore watch stream to recover.
 const snapshot=await withRequestDeadline(new AbortController().signal,
  ()=>readServer(readDoc(readDb,'applications',u.uid)),10000).catch(error=>{
  // Earlier deployed rules require email verification even for an own-document read.
  if(manual&&error?.code==='permission-denied')return null;
   recordFirestoreDiagnostic(error?.name==='TimeoutError'?'deadline-exceeded':error?.code,describeDiagnostic(error));
   if(u.emailVerified)void bindReportsFromVault(u);
  throw error;
 });
 if(auth.currentUser!==u||locked(u))return;
 if(!snapshot)return verification(u);
 if(personal&&reviewer&&(!snapshot.exists()||snapshot.data()?.status==="pending")){
  screen("管理者のチャットを有効にする","管理者アカウントの初回設定を行うと、この画面からもチャットを利用できます。","choose");
  button("管理者のチャットを開く",async()=>{location.replace((location.pathname==="/admission.html"?"/":"/admission.html")+"#talk")},true);
  button("アカウントを選び直す",async()=>{await signOut(auth);login()});
  return;
 }
 if(reviewer&&!personal&&(!snapshot.exists()||snapshot.data()?.status==='pending')){
  if(Date.now()-Date.parse(token.authTime)>=300000){
   screen('最初の端末を確認します','初回だけGoogleで本人確認をしてください。','choose');
   button('Googleで確認',async()=>{await reauthenticateWithPopup(u,google);await refresh()},true);leave();return;
  }
  const signer=await reviewerKey(scope,u.uid).catch(()=>null);
  const r=signer?(await getDocFromServer(doc(db,'reviewers',u.uid))).data():null;
  if(auth.currentUser!==u||locked(u))return;
  if(!signer||(signer.pin!==(r?.activePin??TRUSTED_PIN)&&signer.pin!==r?.additionalPin)||!r?.registrationSigner||!(r.manageGrants||r.registrationAllowed)){
   screen('最初は管理者登録をしたブラウザーで開いてください','そこでチャットを始めると、この端末も追加できます。');button('もう一度確認',refresh);leave();return;
  }
  screen('このアカウントでチャットを始めますか？',u.email+' を使います。次回からこの端末の登録は不要です。');
  const nameFor=snapshot.exists()?null:deviceNameField();
  button('チャットを始める',async()=>{
   let v=await store.read(u.uid);
   if(!v&&!snapshot.exists()){
    v=await createGeneratedDeviceVault(namespace,u.uid);
    await store.add({...v,firstRegistrationPending:true});
   }
   if(!v||!v.localUnlock||auth.currentUser!==u||locked(u))throw Error('vault');
   const keys=v.publicKeys;
   if(nameFor)await setDoc(ref,{keys,email:u.email,deviceName:nameFor(keys.deviceId),created:serverTimestamp(),status:'pending',provider:'google.com'});
   await runTransaction(db,async tx=>{
    const a=(await tx.get(ref)).data() as Entry;
    if(!a||a.provider!=='google.com'||a.email!==u.email||!deviceKeysEqual(keys,a.keys))throw Error('changed');
    if(a.status==='approved')return;
    const signature=await sign(signer.key,scope,u.uid,a);
    if(!await valid(TRUSTED_PIN,scope,u.uid,{...a,status:'approved',signature})||auth.currentUser!==u||locked(u))throw Error('signer');
    tx.update(ref,{reviewer:u.uid,signature,status:'approved',reviewed:serverTimestamp()});
   });
   await refresh();
  },true);leave();return;
 }
 if(!snapshot.exists()){
  const apply=async(nameFor:(id:string)=>string)=>{
   let vault=await store.read(u.uid);
   if(!vault){
    vault=await createGeneratedDeviceVault(namespace,u.uid);
    await store.add({...vault,firstRegistrationPending:true});
   }
   if(auth.currentUser!==u) return;
   if(vault.registered || !vault.localUnlock)throw Error('vault');
   try{   await setDoc(ref,{keys:vault.publicKeys,email:u.email,deviceName:nameFor(vault.publicKeys.deviceId),created:serverTimestamp(),status:'pending',provider:manual?'password-manual':token.signInProvider});}
   catch(error){
    if((error as {code?:string}).code==='permission-denied'&&(await getDocFromServer(doc(db,'serviceState','admission'))).data()?.paused){
     screen('現在、新規申請の受付を停止しています','しばらくしてからもう一度お試しください。');leave();return;
    }
    throw error;
   }
   waiting();
  };
  if(manual)return verification(u,(name)=>run(()=>apply(id=>registrationDeviceName(name,id))));
  screen('利用を申請しますか？',u.email+(personal?' で申請します。元の管理画面で「申請一覧を更新」を押して承認してください。':' で申請します。許可されたら、この画面に戻ってください。'));
  const nameFor=deviceNameField();
  button('Covo運営に申請する',()=>apply(nameFor),true);leave();return;
 }
 advanceSplash(39);
 const entry=snapshot.data() as Entry;
 if(manual&&entry.provider!=='password-manual')return verification(u);
 if(entry.email!==u.email){screen('登録情報が変わっています','以前の申請内容を確認してください。');leave();return}
 if(entry.status==='pending')return waiting();
 if(!await valid(TRUSTED_PIN,scope,u.uid,entry)){
  screen('承認を確認できません','Covo運営に確認してください。この端末ではまだチャットを開けません。');
  button('もう一度確認',refresh);leave();return;
 }
 advanceSplash(44);
 const vault=await store.read(u.uid);
 if(vault&&(entry as Entry&{retired?:string[]}).retired?.includes(vault.publicKeys.deviceId)){
  screen('この端末の利用は終了しました','最初の端末を交換したため、この登録ではチャットを開けません。新しい端末から利用してください。');leave();return;
 }
 if(!vault || !deviceKeysEqual(vault.publicKeys,entry.keys)){
  return link(u,entry,token.signInProvider!,vault);
 }
 setGoogleUnlock(u,false);
 const release=beginApprovedChat();
 try{
  const unlocked=await unlockDeviceVault(vault,await openGeneratedDeviceSecret(namespace,vault));
  if(auth.currentUser!==u)return;
  screen('承認と端末の確認が完了しました','この端末では次回から確認は不要です。');
  bindApprovals(u,entry,unlocked.deviceSigningKey,reviewer);
  leave();
  {
   const controls=Array.from(box.querySelectorAll('button'));
   controls.forEach(b=>b.disabled=true);
   try{await chat(u,vault.publicKeys,unlocked.deviceSigningKey,unlocked.agreementKey)}
   finally{controls.forEach(b=>b.disabled=false)}
  }
 }finally{release()}
}
function bindApprovals(u:User,entry:Entry,deviceKey:CryptoKey,reviewer:boolean,issuer?:Pair){
 const refPair=pairRef(u.uid);
 let retired:string[]=[],targetLabel='';
 const pending=(row?:Pair)=>{
  retired=row?.retired??[];
  const p=row?.status==='approved'?row.swap:row;
  const target=p?.slot?row?.extras?.[p.slot]:row;
  targetLabel=target&&p?.old&&replacesDevice(p,retired)?deviceLabel(target):'';
  if(p?.method==='device'&&issuer&&(p.slot?p.prior:p.old)===issuer.keys.deviceId)return;
  return p?.status==='pending'&&p.parentId===entry.keys.deviceId&&Date.now()-p.created.toMillis()<600000?p:undefined;
 };
 const present=async(p:Pair,allowed=()=>true)=>{
  const signer=p.method==='admin'&&reviewer?await reviewerKey(scope,u.uid).catch(()=>null):null;
  if(auth.currentUser!==u||locked(u)||!allowed())return false;
  const key=p.method==='device'?deviceKey:signer?.key;
  if(!key)return false;
  if(issuer&&(issuer.chain?.length??0)>=12){
   window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid:u.uid,message:'この端末では追加の承認ができません。最初の端末を開いてください。'}}));
   return true;
  }
  const dialog=openDeviceDialog(box,'端末の申請');
  if(!dialog)return false;
  dialog.dataset.requestId=requestId(p);
  try{
   await review(u,key,u.uid,p,dialog,allowed,retired,issuer);
   if(dialog.querySelector('output')&&dialog.open){
    if(targetLabel){
     const label=document.createElement('p');label.textContent='利用を停止する端末 '+targetLabel;
     dialog.querySelector('output')?.before(label);
    }
    return true;
   }
  }catch{
   // A request that could not be rendered is still eligible on the next focus.
  }
  if(dialog.open)dialog.close();
  return false;
 };
 button('端末の申請を確認',async()=>{
  const row=(await withRequestDeadline(new AbortController().signal,()=>readServer(readDoc(readDb,'secondDevice',u.uid)),8000)).data() as Pair|undefined;
  const p=pending(row);
  if(!p||p.method==='admin'&&!reviewer){
   const message='確認が必要な端末はありません。';
   const dialog=box.querySelector<HTMLDialogElement>('dialog[open][data-device-tools]');
   if(dialog){
    showDeviceActionNotice(dialog,message);
    window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid:u.uid,message}}));
   }else alert.textContent=message;
   return;
  }
  await present(p);
 },true);
 const heading=box.querySelector('h1');
 let shown='',opening=false,candidate:Pair|undefined,unsubscribe:(()=>void)|undefined;
 const stop=new AbortController();
 const active=()=>!stop.signal.aborted&&auth.currentUser===u&&box.querySelector('h1')===heading;
 const observer=new MutationObserver(()=>{if(!active())stop.abort()});
 const requestId=(p:Pair)=>p.keys.deviceId+':'+p.created.seconds+':'+p.created.nanoseconds;
 const maybeOpen=()=>{
  if(!candidate||!active()||document.hidden||!document.hasFocus()||busy||opening||Date.now()-candidate.created.toMillis()>=600000)return;
  if(candidate.method!=='device'&&!reviewer)return;
  const p=candidate,id=requestId(p);
  if(id===shown)return;
  const allowed=()=>active()&&!!candidate&&requestId(candidate)===id&&Date.now()-p.created.toMillis()<600000&&!document.hidden&&document.hasFocus();
  opening=true;
  void present(p,allowed).then(opened=>{if(opened)shown=id},()=>{}).finally(()=>{
   opening=false;
   if(candidate&&requestId(candidate)!==id)maybeOpen();
  });
 };
 const receive=(row?:Pair)=>{
   if(!active())return;
   candidate=pending(row);
   const open=box.querySelector<HTMLDialogElement>('dialog[data-device-approval][open]');
   if(open&&(!candidate||open.dataset.requestId!==requestId(candidate))){
    open.addEventListener('close',maybeOpen,{once:true});
    open.close();
   }else maybeOpen();
 };
 const watch=()=>{
  if(issuer||!active()||unsubscribe||!navigator.onLine)return;
  unsubscribe=onSnapshot(refPair,{includeMetadataChanges:true},snap=>{
   if(!snap.metadata.fromCache&&!snap.metadata.hasPendingWrites)receive(snap.data() as Pair|undefined);
  },error=>{
   unsubscribe=undefined;
   candidate=undefined;
   if(!['unavailable','deadline-exceeded','cancelled'].includes(error.code))stop.abort();
  });
 };
 const resume=()=>{if(!document.hidden){watch();maybeOpen()}};
 stop.signal.addEventListener('abort',()=>{unsubscribe?.();observer.disconnect()},{once:true});
 observer.observe(box,{childList:true});
 window.addEventListener('focus',resume,{signal:stop.signal});
 window.addEventListener('online',resume,{signal:stop.signal});
 window.addEventListener('covo-admission-idle',maybeOpen,{signal:stop.signal});
 document.addEventListener('visibilitychange',resume,{signal:stop.signal});
 watch();
 return receive;
}
const chatEndpoint='https://covo-next-chat.astro-fray-server.workers.dev/direct';
const pagesStartup='https://covo-talk.pages.dev/_chat/startup';
let reportsEndpoint=chatEndpoint;
function maintenanceScreen(user:User,service: {serverNow:number; maintenanceUntil?:number|null; notice?:{title:string;text:string;start:number;end:number}|null}){
 screen('ただいまメンテナンス中です','サービスを一時停止しています。');
 const main=box.closest('main')!;
 main.dataset.authView='maintenance';
 if(service.maintenanceUntil) add('p','解除予定 '+new Date(service.maintenanceUntil).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})+'（日本時間）');
 const announcement=document.createElement('section');
 announcement.className='admission-maintenance-notice';
 announcement.setAttribute('aria-label','運営のお知らせ');
 announcement.hidden=true;box.append(announcement);
 button('状態を再確認',refresh,true);
 const picker=document.createElement('details');
 const toggle=document.createElement('summary');
 toggle.textContent='アカウントを切り替える';
 picker.append(toggle);
 for(const slot of accountSlots){
  if(slot===selectedAccount())continue;
  const saved=savedAccount(slot);
  const choice=document.createElement('button');
  choice.type='button';
  choice.textContent=saved?.name||saved?.email||('アカウント '+(slot+1)+' でログイン');
  if(saved?.avatar&&/^data:image\/(png|webp|jpeg);base64,/.test(saved.avatar)){
   const icon=document.createElement('img');
   icon.alt='';icon.width=icon.height=28;
   icon.style.cssText='display:inline-block;border-radius:50%;object-fit:cover;margin-right:8px;vertical-align:middle';
   icon.onerror=()=>icon.remove();icon.src=saved.avatar;choice.prepend(icon);
  }
  choice.onclick=()=>switchAccount(slot);
  picker.append(choice);
 }
 box.append(picker);
 const manage=document.createElement('a');
 manage.textContent='運営コンソールを開く';
 manage.href=consoleUrl().href;manage.target='_blank';manage.rel='noopener';
 manage.className='admission-console-link';
 manage.hidden=true;
 box.append(manage);
 leave();
 let timer:number|undefined,retried=false;
 const initial=performance.now();
 const update=()=>{
  clearTimeout(timer);
  if(document.hidden)return;
  const now=service.serverNow+Math.max(0,performance.now()-initial);
  const notice=service.notice;
  if(notice&&now>=notice.start&&now<notice.end){
   if(announcement.hidden){
    noticeContent(announcement,notice);announcement.hidden=false;
   }
  }else if(!announcement.hidden){announcement.hidden=true;announcement.replaceChildren()}
  if(service.maintenanceUntil&&now>=service.maintenanceUntil&&!retried){
   if(busy){timer=window.setTimeout(update,250);return}
   retried=true;void run(refresh);return;
  }
  const next=Math.min(...[notice?.start,notice?.end,service.maintenanceUntil].filter((at):at is number=>typeof at==='number'&&at>now));
  if(Number.isFinite(next))timer=window.setTimeout(update,Math.min(next-now+25,2_147_483_647));
 };
 document.addEventListener('visibilitychange',update);
 const access=new AbortController();
 endWait=()=>{access.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',update)};
 void (async()=>{
  const info=await user.getIdTokenResult();
  if(access.signal.aborted||auth.currentUser!==user||info.claims.covoReviewer!==true||info.signInProvider!=='google.com')return;
  const response=await fetch(chatEndpoint,{method:'POST',body:JSON.stringify({op:'control',cmd:'rights'}),
   headers:{Authorization:'Bearer '+info.token},cache:'no-store',redirect:'error',signal:AbortSignal.any([access.signal,AbortSignal.timeout(6500)])});
  if(response.ok&&(await response.json()).canOpenConsole===true&&!access.signal.aborted&&auth.currentUser===user)manage.hidden=false;
 })().catch(()=>{});
 update();
}
let maintenanceListener:AbortController|undefined;
let stopStartupReports:(()=>void)|undefined;
let diagnosticBinding:{user:User;device:string}|undefined;
let diagnosticUser:User|null=null;
function selectDiagnosticUser(user:User|null){
 if(diagnosticUser===user)return;
 diagnosticUser=user;
 stopStartupReports?.();
 stopStartupReports=undefined;
 diagnosticBinding=undefined;
 clearDiagnostics();
}
async function bindReportsFromVault(user:User){
 try{
  const vault=await store.read(user.uid);
  if(!vault?.localUnlock||auth.currentUser!==user||diagnosticBinding?.user===user)return;
  const unlocked=await unlockDeviceVault(vault,await openGeneratedDeviceSecret(namespace,vault));
  if(auth.currentUser===user)bindStartupReports(user,vault.publicKeys.deviceId,unlocked.deviceSigningKey);
 }catch{ /* A diagnostic cannot open a device vault that this browser lost. */ }
}
function bindStartupReports(user:User,device:string,key:CryptoKey){
 if(diagnosticBinding?.user===user&&diagnosticBinding.device===device)return;
 stopStartupReports?.();
 diagnosticBinding={user,device};
 stopStartupReports=watchReports(user.uid,async(data,signal)=>{
  if(auth.currentUser!==user)throw Error('changed');
  const body=JSON.stringify({op:'diagnostic',data});
  const token=await user.getIdToken();
  const proof=await prove(key,JSON.stringify(['friends-v1',token,body]));
  signal.throwIfAborted();
  if(auth.currentUser!==user)throw Error('changed');
  const response=await fetch(reportsEndpoint,{method:'POST',body,headers:{Authorization:'Bearer '+token,'X-Device':proof},signal,cache:'no-store',redirect:'error'});
  if(!response.ok)throw Object.assign(new Error('diagnostic response'),{status:response.status});
  const result=await response.json();
  if(result.ok!==true||!Number.isFinite(result.expires))throw Error('diagnostic response');
 },device);
}

async function chat(u:User,keys:Entry['keys'],key:CryptoKey,agreement:CryptoKey,parent?:Entry){
 if(auth.currentUser!==u||locked(u))return;
 box.dataset.notificationDevice=keys.deviceId;
 if(box.dataset.reviewer===u.uid)localStorage.setItem('next-use-chat/'+u.uid,'1');
 settings(u,box);
 if(!LOCAL){
  const title=box.querySelector('h1');
  bindStartupReports(u,keys.deviceId,key);
  const live=()=>auth.currentUser===u&&box.querySelector('h1')===title&&!locked(u);
  maintenanceListener?.abort();
  const listener=maintenanceListener=new AbortController();
  window.addEventListener('next-maintenance',event=>{
   const {uid,service}=(event as CustomEvent).detail;
   if(live()&&uid===u.uid&&service?.maintenance?.all){listener.abort();maintenanceScreen(u,service)}
  },{signal:listener.signal});
  let stage:'startup-request'|'startup-response'|'startup-modules'|'startup-workspace'='startup-request';
  let status:number|undefined;
  const log=startupLog();
  try{
   const bundled=typeof PROTECTED_UI!=='undefined'&&PROTECTED_UI;
   // Only public, versioned styles. Keep both stylesheet load gates in
   // place and never preload authenticated JS, messages or device data.
   if(bundled){
    const styles=['/shell.css'];
    try{
     const last=JSON.parse(localStorage.getItem('next-last/'+JSON.stringify([u.uid,keys.deviceId]))??'null');
     if(last?.kind==='dm'||last?.kind==='channel')styles.push('/account.css');
    }catch{}
    for(const path of styles){
     const href=releaseAsset(path);
     if(document.head.querySelector('link[rel="preload"][href="'+href+'"]'))continue;
     const link=document.createElement('link');
     link.rel='preload';link.as='style';link.href=href;
     link.onerror=()=>link.remove();
     document.head.append(link);
    }
   }
   advanceSplash(50);
   const body=JSON.stringify({op:'app',...(bundled?{ui:true}:{})});
   let alternate=false;
   const request=async(forceRefresh=false)=>withRequestDeadline(listener.signal,async signal=>{
    const token=await log.run('token',()=>u.getIdToken(forceRefresh));
    const proof=await log.run('proof',()=>prove(key,JSON.stringify(['friends-v1',token,body])));
    if(!live())throw Error('changed');
    signal.throwIfAborted();
    const directSignal=bundled?AbortSignal.any([signal,AbortSignal.timeout(4500)]):signal;
    const standard=()=>fetch(chatEndpoint,{method:'POST',body,headers:{Accept:'application/vnd.covo.status+json, */*',Authorization:'Bearer '+token,'X-Device':proof},
     cache:'no-store',redirect:'error',signal:directSignal});
    const fallback=()=>fetch(pagesStartup,{method:'POST',headers:{Accept:'application/vnd.covo.status+json, */*'},
     body:JSON.stringify({token,proof}),credentials:'omit',redirect:'error',signal});
    if(alternate)return log.run('fallback',fallback);
    try{return await log.run('request',standard)}
    catch(error){
     if(!bundled||!live()||signal.aborted||!navigator.onLine||!(error instanceof TypeError||directSignal.aborted))throw error;
     alternate=true;
     return log.run('fallback',fallback);
    }
   },18000);
   let response=await request();
   log.note('response',response.ok?'完了':'失敗','HTTP '+response.status);
   if(response.status===403&&live()){
    recordDiagnostic('javascript','startup-request',Date.now(),{status:403});
    log.note('token','再試行');
    response=await request(true);
    log.note('response',response.ok?'完了':'失敗','HTTP '+response.status);
   }
   status=response.status;
   stage='startup-response';
   if(response.status===401&&auth.currentUser===u){await auth.signOut();return}
   if(response.status===503||response.headers.get('content-type')?.startsWith('application/vnd.covo.status+json')){
    const value=await response.json().catch(()=>null);
    if(live()&&value?.error==='maintenance'&&value.service?.maintenance?.all){listener.abort();maintenanceScreen(u,value.service);return}
   }
   if(!response.ok)throw Error('access');
   advanceSplash(63);
   const transportEndpoint=alternate?pagesStartup.replace(/\/startup$/,'/direct'):chatEndpoint;
   if(live())reportsEndpoint=transportEndpoint;
   const payload=bundled?await log.run('response',async()=>{
    const value=await response.json() as {transport?:string;workspace?:UiPackage}|null;
    if(typeof value?.transport!=='string'||!value.transport||!value.workspace?.entry||!value.workspace.modules)throw new SyntaxError();
    return {transport:value.transport,workspace:value.workspace};
   }):null;
   const url=URL.createObjectURL(new Blob([payload?payload.transport:await response.arrayBuffer()],{type:'text/javascript'}));
   nameDiagnosticModule(url,'transport.js');
   try{
    if(!live())return;
    advanceSplash(72);
    stage='startup-modules';
    const [{enter},workspace]=await Promise.all([log.run('transport',()=>import(url)),
     log.run<Pick<typeof import('../full-app/bridge'),'directory'>>('interface',()=>typeof PROTECTED_UI!=='undefined'&&PROTECTED_UI
      ?loadUi<typeof import('../full-app/bridge')>(payload!.workspace,'workspace'):import('./workspace'))]);
    if(live()){
     advanceSplash(79);
     finishUiRecovery();
     stage='startup-workspace';
     delete box.closest('main')!.dataset.admissionStep;
     const {directory}=workspace;
     await log.run('workspace',async()=>{
      if(!navigator.locks?.request)throw new Error('Web Locks unavailable');
      await enter(u,keys,key,box,live,agreement,parent,directory,bindNext,transportEndpoint);
     });
    }
   }finally{URL.revokeObjectURL(url)}
  }catch(error){
   if(live()){
    recordDiagnostic('javascript',stage,Date.now(),describeDiagnostic(error,status));
    if(stage==='startup-modules'&&await recoverUiAsset(error,live))return;
    if(!live())return;
    screen('Covoを開けませんでした',
     stage==='startup-workspace'&&!navigator.locks?.request
      ?'この環境では端末内のデータを安全に開く機能を利用できません。iPadOS・Safariの更新状況を確認してください。'
      :'もう一度開いても進めない場合は、起動ログを開いて失敗した処理を確認できます。');
    box.closest('main')!.dataset.authView='connection';
    button('もう一度開く',stage==='startup-modules'?retryUiAsset:refresh,true);
    const connectionCheck=stage==='startup-request'&&error instanceof TypeError&&!status
      ?new URL(pagesStartup.replace(/\/startup$/,'/release')):undefined;
    box.append(log.panel(error,connectionCheck));
    leave();
   }
  }
  return;
 }else{
 if(location.pathname==='/friends'){
  const title=box.querySelector('h1');
  const live=()=>auth.currentUser===u&&box.querySelector('h1')===title;
  const [{enter},{directory}]=await Promise.all([import('../chat-lab/friends.mjs'),import('./workspace')]);
  if(live())await enter(u,keys,key,box,live,agreement,undefined,directory);
  return;
 }
 if(!(window as any).enterLab)return;
 const title=box.querySelector('h1');
 const live=()=>auth.currentUser===u&&box.querySelector('h1')===title;
 const {enter}=await import('../chat-lab/admitted.mjs');
 if(live())await enter(u,keys,key,box,live);
 }
}
function waiting(){
 screen('承認を待っています');
 box.closest('main')!.dataset.authView='waiting';
 const status=document.createElement('span');
 status.className='admission-status';
 status.textContent='申請済み';
 box.prepend(status);
 const hint=add('p',personal?'元の管理画面で「申請一覧を更新」を押し、この申請を承認してください。承認後にここへ戻ると利用を開始できます。':'申請を送りました。許可されると自動で切り替わります。');
 if(auth.currentUser)followDecision(doc(db,'applications',auth.currentUser.uid),auth.currentUser,600000,hint);
 button('承認状況を確認',refresh,true);leave();
}
async function refreshSession(){
 if(auth.currentUser)beginStartup();
 screen('ログインを確認しています');
 let redirecting=false;
 try{redirecting=await reuseAccount(auth);if(!redirecting){await run(refresh);await waitForLoginStyle()}}
 finally{if(!redirecting)finishStartup()}
}
try{
 await auth.authStateReady();
 auth.onAuthStateChanged(u=>{
  selectDiagnosticUser(u);
  if(!busy && (u?.uid??null)!==displayedUid){
   void refreshSession();
  }
 });
 await run(refresh);
 await waitForLoginStyle();
}finally{
 finishStartup();
}
