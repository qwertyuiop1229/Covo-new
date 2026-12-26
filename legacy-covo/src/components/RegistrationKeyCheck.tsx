import {useEffect,useRef,useState} from 'react';
import {QrCode,CheckCircle2,Copy} from 'lucide-react';
import type {User} from 'firebase/auth';
import {auth,firebaseConfig} from '../firebase';
import {localSigner} from '../crypto/contactSignerStore';
import {signContact} from '../crypto/contactProof';
import {confirmPlatformUser,platformReauthentication} from '../services/platformControlClient';
import {parseRegistrationQr,callCode} from '../crypto/adminContact';
import {firstContact} from '../crypto/firstContact';
import {requestPlatformWithTimeout,PlatformControlError} from '../services/platformControlClient';
import {LoadingStatus} from './LoadingStatus';

const scope=JSON.stringify([location.origin,firebaseConfig.projectId+'-'+(firebaseConfig.firestoreDatabaseId??'(default)')]);
export function RegistrationKeyCheck({user,target,label}:{user:User;target:string;label:string}){

  const [pending,setPending]=useState<{raw:string;digits:string;at:number}>();
  const password=useRef<HTMLInputElement>(null);
  async function publish(){
    if(!pending || flight.current || auth.currentUser!==user)return;
    const controller=new AbortController();
    flight.current=controller;
    setBusy(true);setIssue('');
    try{
      await parseRegistrationQr(pending.raw,scope,target).catch(()=>{throw new PlatformControlError(409);});
      const credential=password.current?.value??'';
      if(password.current)password.current.value='';
      await confirmPlatformUser(user,credential);
      controller.signal.throwIfAborted();
      const local=await localSigner(scope,user.uid);
      if(!local?.trusted)throw Error();
      const {binding,request}=await parseRegistrationQr(pending.raw,scope,target)
        .catch(()=>{throw new PlatformControlError(409);});
      const proof=await signContact(local.signer,local.key,{...binding,issued:pending.at});
      const response=await requestPlatformWithTimeout<{published:boolean}>(user,'access',controller.signal,
        {...request,op:'publishContact',scope,proof});
      if(!response.published)throw Error();
      setResult('published');setPending(undefined);
    }catch(e){
      if(controller.signal.aborted)return;
      if(e instanceof PlatformControlError && e.status===409){
        setResult('');setPending(undefined);setIssue('鍵の変更または期限切れです。本人と変更の有無を確認してから、新しいQRを読み取ってください。');
      }else setIssue('反映を確認できませんでした。本人確認と通信状態を確認して再試行してください。');
    }finally{flight.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  const input=useRef<HTMLInputElement>(null);
  const flight=useRef<AbortController|null>(null);
  const [busy,setBusy]=useState(false),[issue,setIssue]=useState('');
  const [result,setResult]=useState(''),[copied,setCopied]=useState(false);
  useEffect(()=>()=>{flight.current?.abort();},[]);
  async function check(file:File){
    if(flight.current || auth.currentUser!==user)return;
    const controller=new AbortController();
    flight.current=controller;
    setBusy(true);setIssue('');setResult('');setCopied(false);
    try{
      const {imageQr}=await import('../utils/imageQr');
      const raw=await imageQr(file);
      const {binding,request}=await parseRegistrationQr(raw,scope,target);
      if(controller.signal.aborted || auth.currentUser!==user)return;
      const response=await requestPlatformWithTimeout<{checked:boolean;at:number}>(user,'access',controller.signal,request);
      if(controller.signal.aborted || auth.currentUser!==user)return;
      if(!response.checked || !Number.isSafeInteger(response.at))throw Error();
      const status=await firstContact(scope,target,request.fingerprint);
      if(controller.signal.aborted || auth.currentUser!==user)return;
      if(status==='conflict'){setIssue('配布済みの鍵と異なります。登録を止め、本人と変更理由を確認してください。');return;}
      const local=await localSigner(scope,user.uid);
      if(status!=='verified' && local?.trusted){
        setPending({raw,digits:await callCode(raw),at:response.at});setResult('pending');return;
      }
      setResult(status==='verified'?'active':JSON.stringify({...binding,issued:response.at}));
    }catch(e){
      if(!controller.signal.aborted)setIssue(e instanceof PlatformControlError ?
        e.status===429?'操作が続いたため、少し待ってからもう一度お試しください。':
        e.status===404?'まだ端末が登録されていません。本人のログイン後に再試行してください。':
        e.status===409?'登録中の鍵と一致しないか、無効な端末です。更新したQRで再確認してください。':
        '権限と接続を確認して、もう一度お試しください。':
        '対象の方の新しいQRを読み取ってください。別のアカウントや期限切れのQRは使えません。');
    }finally{flight.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  return <section className="covo-view contact-check contact-admin">
    <header>{result?<CheckCircle2 size={22}/>:<QrCode size={22}/>}<div>
      <h3>{result?'公開鍵が一致しました':'本人の公開鍵を確認'}</h3>
      <p className="contact-caption">{label}</p></div></header>
    <details><summary>アカウントID</summary><code>{target}</code></details>
    {!result && <p className="contact-caption">本人に設定の「セキュリティセンター」で「運営者に見せる確認QR」を開いてもらい、本人の画面を撮影してください。遠隔では以前から本人と確認済みの別のビデオ通話で、照合番号もすべて確認してください。</p>}
    <input ref={input} hidden type="file" accept="image/png,image/jpeg,image/webp" capture="environment" aria-label="登録者のQR画像"
      onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void check(file);}}/>
    {!result && (busy?<LoadingStatus>登録済みの鍵と照合中…</LoadingStatus>:
      <button type="button" className="covo-primary" onClick={()=>input.current?.click()}>本人のQRを読み取る</button>)}
    {issue && <p role="alert">{issue}</p>}
    {result && <div role="status" className="space-y-2">
      {result==='published'?<p>反映しました。7日間、相手が初めてDMを開くときに自動で照合します。開いているDMは一度開き直してください。</p>:pending?<div className="space-y-3">
        <p>本人の画面を直接確認しましたか？ 通話では次の番号をすべて読み合わせてください。違う場合や、本人か判断できない場合は中止してください。</p>
        <code className="block break-words">{pending.digits}</code>
        {platformReauthentication(user)==='password' && <input type="password" ref={password} className="covo-input w-full" placeholder="管理者本人のパスワード" autoComplete="current-password"/>}
        <button type="button" className="covo-primary w-full min-h-11" disabled={busy} onClick={publish}>{busy?'確認しています…':'本人と照合したので反映する'}</button>
      </div>:<p>{result==='active'?'現在の配布版に登録済みです。':'まだ未公開です。5分以内に配布用データを取り込み、次の更新で反映してください。'}</p>}
      {result.startsWith('{') && <><button type="button" className="covo-primary w-full min-h-11" onClick={async()=>{
        try{await navigator.clipboard.writeText(result);setCopied(true);}catch{setIssue('下のデータを選択してコピーしてください。');}
      }}><Copy size={16}/>{copied?'コピーしました':'配布用データをコピー'}</button>
      <details open={!!issue}><summary>配布用データを表示</summary><code>{result}</code></details></>}
      <button type="button" className="covo-secondary w-full min-h-11" disabled={busy} onClick={()=>{setPending(undefined);setIssue('');setResult('');}}>もう一度確認する</button>
    </div>}

  </section>;
}

export function SignerSetup({user}:{user:User}){
  const [code,setCode]=useState(''),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[trusted,setTrusted]=useState(false);
  async function prepare(){
    if(busy || auth.currentUser!==user)return;
    setBusy(true);setError('');setCode('');
    try{
      const local=await localSigner(scope,user.uid,true);
      if(!local || auth.currentUser!==user)throw Error();
      if(local.trusted){setTrusted(true);return;}
      const raw=JSON.stringify(local.signer);
      const check=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw)),0,8),
        b=>b.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{4}/g)!.join('-');
      if(auth.currentUser!==user)return;
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
      link.download='covo-signer-'+check+'.json';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1000);
      setCode(check);
    }catch{setError('登録済みの端末で開いてください。ブラウザーの保存設定もご確認ください。');}
    finally{setBusy(false);}
  }
  return <details className="covo-section contact-check">
    <summary className="cursor-pointer py-2 font-semibold">署名端末の設定</summary>
    {trusted?<p role="status">このブラウザーは登録済みです。署名テストに成功しました。本人のQRを確認した後、その場で反映できます。</p>:<>
      <p className="contact-caption">利用者の公開鍵を確認する管理者専用です。自分のPCの通常ウィンドウで操作してください。秘密鍵はこのブラウザーに残ります。</p>
      <button className="covo-primary min-h-11" type="button" disabled={busy} onClick={prepare}>
        {busy?'確認中…':code?'もう一度保存':'署名端末を確認・登録用ファイルを保存'}
      </button>
      {code && <div role="status" className="space-y-2">
        <p>ダウンロード先にファイルがあることを確認してください。登録はまだ完了していません。</p>
        <p>照合番号　<code className="select-all">{code}</code></p>
        <p className="contact-caption">配信担当者にこの番号を伝えてください。登録後にページを更新し、同じボタンで登録状態を確認できます。</p>
      </div>}
      {error && <p role="alert">{error}</p>}
    </>}
  </details>;
}
