import {auth} from '../../admission/auth-bridge';
import React, {useEffect,useState,useRef} from 'react';
import {Bell, CheckCircle2, Download, PanelsTopLeft, X} from 'lucide-react';
import {Tooltip} from './Tooltip';

// Set only after the public, versioned installer has passed the download check.
export const publishedWindowsVersion: string = '';

const valid=(v:unknown):v is string=>typeof v==='string'&&/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v);
type Props={uid:string,onOpen:()=>void};
class NotEligible extends Error {}
async function betaRequest(uid:string,action:string,version='',challenge=''){
  const user=auth?.currentUser;
  if(!user||user.uid!==uid)throw Error();
  const token=await user.getIdTokenResult();
  if(token.claims.covoReviewer!==true||token.signInProvider!=='google.com'||user!==auth.currentUser)throw new NotEligible();
  const response=await fetch('https://covo-next-chat.astro-fray-server.workers.dev/direct',{
    method:'POST',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Authorization:'Bearer '+token.token,'Content-Type':'application/json'},
    body:JSON.stringify({op:'control',cmd:'windowsBeta',action,version,challenge})
  });
  if(response.status===403)throw new NotEligible();
  if(!response.ok||user!==auth.currentUser)throw Error();
  return response;
}
export function WindowsDownload(props:Props){
  const [beta,setBeta]=useState('');
  useEffect(()=>{
    if(!auth?.currentUser)return;
    let active=true;
    betaRequest(props.uid,'status').then(r=>r.json()).then(data=>{
      if(active&&typeof data.version==='string')setBeta(data.version);
    }).catch(()=>{});
    return ()=>{active=false};
  },[props.uid]);
  return <>
    {beta&&<DownloadButton {...props} beta version={beta}/>}
    <DownloadButton {...props} version={publishedWindowsVersion}/>
  </>;
}
function DownloadButton({uid,onOpen,version,beta=false}:Props&{version:string,beta?:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [challenge,setChallenge]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const label=beta?'Windows ベータ版をダウンロード':'Windows 版をダウンロード';
  useEffect(()=>{
    if(!beta)return;
    const url=new URL(location.href);
    const code=url.searchParams.get('approveBeta');
    if(code===null&&url.searchParams.get('windowsBeta')==='1'){
      url.searchParams.delete('windowsBeta');
      history.replaceState(history.state,'',url);
      dialog.current?.showModal();
      return;
    }
    if(!code||!/^[a-f0-9]{64}$/.test(code))return;
    if(url.searchParams.has('setupBeta')&&url.searchParams.get('setupBeta')!==version)return;
    url.searchParams.delete('approveBeta');
    history.replaceState(history.state,'',url);
    setChallenge(code);
    dialog.current?.showModal();
  },[beta,version]);
  async function run(){
    if(busy)return;
    setBusy(true);
    setMessage('');
    try{
      const result=await betaRequest(uid,challenge?'approve':'download',version,challenge);
      if(challenge){
        if(result.status!==204)throw Error();
        setMessage('許可しました。インストーラーが自動で切り替わります。');
        setChallenge('');
      }else{
        const blob=await result.blob();
        if(blob.type!=='application/octet-stream'||auth.currentUser?.uid!==uid||!dialog.current)return;
        const link=document.createElement('a');
        link.href=URL.createObjectURL(blob);
        link.download='CovoBetaSetup-'+version+'.exe';
        link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      }
    }catch{setMessage('処理できませんでした。管理者アカウントと通信を確認して再試行してください。')}
    finally{setBusy(false)}
  }
  if(!/^\d+\.\d+\.\d+$/.test(version))return null;
  return <>
    <Tooltip label={label} side="bottom">
      <button type="button" aria-label={label} style={beta?{color:"var(--covo-beta-blue,#3685f6)"}:undefined} aria-haspopup="dialog"
        className="p-1.5 rounded-md transition-colors cursor-pointer active:scale-95 text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]"
        onClick={()=>{onOpen();dialog.current?.showModal()}}><Download size={16}/></button>
    </Tooltip>
    <dialog ref={dialog} className="covo-win-download" aria-label="Covo for Windows"
      onClick={e=>{if(e.target===e.currentTarget)dialog.current?.close()}}>
      <article>
        <div className="covo-win-sky">
          <img loading="lazy" alt="" width="84" height="84" src="/covo-splash-mark.png"/>
          <svg aria-hidden="true" viewBox="0 0 480 50" preserveAspectRatio="none">
            <path fill="#7488ec" opacity=".6" d="M0 20 Q90 45 240 18 T480 20 V50 H0Z"/>
            <path fill="var(--dc-bg-elevated,#202124)" d="M0 34 Q115 7 240 30 T480 26 V50 H0Z"/>
          </svg>
          <button type="button" aria-label="紹介画面を閉じる" onClick={()=>dialog.current?.close()}><X size={20}/></button>
        </div>
        <div className="covo-win-info">
          <h2>{beta?'Covo Beta':'Covo for Windows'}</h2>
          <small>Windows 11 x64　v{version}</small>
          <small>Windows 10 22H2 x64 は動作未検証です。</small>
          {beta?<>{challenge?<p>今ご自身で開始したインストールですか？ 画面の確認番号が {challenge.slice(0,8).toUpperCase()} と一致する場合のみ許可してください。</p>:<p>Covo運営専用です。一般版と別にインストールできます。セットアップで表示されるコードをこのブラウザーで確認してください。</p>}
          <button className="covo-beta-action" type="button" disabled={busy} onClick={run}>
            {busy?'処理中…':challenge?'番号が一致したのでインストールを許可':'ベータ版を入手'}
          </button>
          <small role="status">{message}</small></>:<>
          <p><PanelsTopLeft size={20}/>会話を最大9つのタブで切り替え。トレイからすぐに戻れます。</p>
          <p><Bell size={20}/>通知をクリックして会話へ。既読や削除に合わせて通知も消えます。</p>
          <a href={`https://github.com/qwertyuiop1229/Covo-new/releases/download/windows-v${version}/CovoSetup.exe`}
            rel="noreferrer" target="_blank"><Download size={18}/>Windows 版を入手</a></>}
          <small>WebView2 が必要です。完全終了すると通知は止まります。</small>
        </div>
      </article>
    </dialog>
  </>;
}

import {version as webVersion} from '../../package.json';
import {hasNewRelease,readRelease,reloadRelease} from '../utils/appRelease';

type WebCheck={state:'checking'|'latest'|'error'}|{state:'update';version:string;revision:string};
// Never persist a beta entitlement.
export function BetaUpdates({uid,host}:{uid:string,host:{stageBeta?:boolean,betaVersion?:string,appVersion?:string,checkUpdate?:()=>Promise<boolean>,window:(op:string)=>Promise<boolean>}}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [result,setResult]=useState({title:'',detail:'',available:false});
  const installed=host.betaVersion;
  const target=useRef('');
  async function stage(manual:boolean){
    const version=target.current;
    const {key}=await (await betaRequest(uid,'stage',version)).json();
    if(auth.currentUser?.uid!==uid||!valid(version)||typeof key!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(key))throw Error();
    return host.window('beta-stage:'+(manual?'manual':'auto')+':'+version+':'+key);
  }
  const [web,setWeb]=useState<WebCheck>();
  const webRequest=useRef<AbortController|null>(null);
  const checkWeb=()=>{
    webRequest.current?.abort();
    const request=new AbortController();
    webRequest.current=request;
    setWeb({state:'checking'});
    void readRelease(AbortSignal.any([request.signal,AbortSignal.timeout(10000)])).then(release=>{
      if(!request.signal.aborted)setWeb(hasNewRelease(release,webVersion)?{state:'update',...release}:{state:'latest'});
    }).catch(()=>{if(!request.signal.aborted)setWeb({state:'error'})});
  };
  useEffect(()=>{
    const user=auth?.currentUser;
    if(!user||user.uid!==uid)return;
    const key='covo.beta.checked/'+uid+'/'+installed;
    let disposed=false,checking=false,requested=false;
    const box=dialog.current;
    const dismiss=()=>{if(!box?.open)requested=false};
    box?.addEventListener("close",dismiss);
    const active=()=>!disposed&&auth.currentUser===user;
    const show=(title:string,detail:string,available=false)=>{
      if(!active())return;
      setResult({title,detail,available});
      if(!dialog.current?.open)dialog.current?.showModal();
    };
    async function check(manual:boolean){
      if(!active())return;
      if(manual){
        requested=true;
        checkWeb();
        show('更新を確認中','Covo for Windows');
      }
      if(checking)return;
      checking=true;
      try{
        if(!installed){
          const opened=await (host.checkUpdate?.()??host.window('update'));
          if(requested)show('更新の確認',opened?'Windows 版の結果は更新ウィンドウに表示されます。':'Windows 版の更新画面を開けませんでした。');
          return;
        }
        if(!valid(installed))throw Error();
        const {version}=await (await betaRequest(uid,'status')).json();
        if(!active()||!valid(version))throw Error();
        try{localStorage.setItem(key,String(Date.now()))}catch{}
        const parts=installed!.split('.').map(Number);
        const diff=version.split('.').map((n,i)=>Number(n)-parts[i]).find(n=>n!==0)??0;
        if(manual&&!requested)return;
        if(diff>0){
          target.current=version;
          if(!manual&&!requested&&host.stageBeta){await stage(false);return}
          show('新しいベータ版があります','バージョン '+version+(host.stageBeta?' に更新できます。':' は初回のみセットアップが必要です。'),true);
        }
        else if(requested)show('ベータ版は最新です','Covo for Windows  '+installed);
      }catch(error){
        if(requested){
          if(error instanceof NotEligible)show('更新の確認','このアカウントで確認できる更新はありません。');
          else show('更新を確認できませんでした','時間をおいてもう一度お試しください。');
        }
      }finally{checking=false;requested=false}
    }
    const run=(event:Event)=>{event.preventDefault();void check(true)};
    window.addEventListener('covo-desktop-manual',run);
    if(installed)window.addEventListener('covo-beta-manual',run);
    const stop=auth.onAuthStateChanged(next=>{
      if(next?.uid!==uid){disposed=true;dialog.current?.close()}
    });
    const timer=setTimeout(async()=>{
      try{
        if(!installed)return;
        const age=Date.now()-Number(localStorage.getItem(key));
        if(age>=0&&age<43200000)return;
        if(active()&&await host.window('beta-auto'))void check(false);
      }catch{}
    },2000+Math.random()*28000);
    return ()=>{disposed=true;webRequest.current?.abort();window.removeEventListener('covo-desktop-manual',run);box?.removeEventListener("close",dismiss);stop();clearTimeout(timer);window.removeEventListener('covo-beta-manual',run)};
  },[uid,installed,host]);
  const [opening,setOpening]=useState(false);
  const [failure,setFailure]=useState('');
  const available=result.available||web?.state==='update';
  async function install(both=false){
    if(opening)return;
    setFailure('');setOpening(true);
    try{
      if(auth.currentUser?.uid!==uid||!await (installed?(host.stageBeta?stage(true):host.window('beta-download')):host.window('update')))throw Error();
      if(both&&web?.state==='update')reloadRelease(web.revision);
      else if(web?.state!=='update')dialog.current?.close();
    }catch{setFailure('Windows 版の更新画面を開けませんでした。')}
    finally{setOpening(false)}
  }
  function dismiss(){
    const el=dialog.current;
    if(!el?.open||el.dataset.closing)return;
    if(matchMedia('(prefers-reduced-motion: reduce)').matches){el.close();return}
    el.dataset.closing='true';
    const animation=el.animate([{opacity:1},{opacity:0,scale:'.98'}],{duration:140,easing:'ease-in'});
    animation.onfinish=()=>{delete el.dataset.closing;el.close()};
  }
  return <dialog ref={dialog} onCancel={e=>{e.preventDefault();dismiss()}} className="covo-win-download covo-updates" aria-label="Windows 版の更新" onClose={()=>setFailure('')}>
    <article><div className="covo-win-info">
      {!available?<span className="covo-watermark covo-smile" aria-hidden="true"/>:<svg className="covo-watermark" aria-hidden="true" viewBox="0 0 110 100" fill="currentColor">
       <path d="M30 39A27 27 0 0 0 9 81L5 94 20 89Q38 98 55 82A44 44 0 0 1 30 39"/>
       <path fillRule="evenodd" d="M34 42a34 34 0 1 1 62 19l6 17-17-6A34 34 0 0 1 34 42 M51 39a5 5 0 1 0 10 0a5 5 0 1 0-10 0 M75 39a5 5 0 1 0 10 0a5 5 0 1 0-10 0"/>
       <path d="M94 14l4-8m3 16 7-5" stroke="currentColor" strokeWidth="5" strokeLinecap="round"/>
       <g fill="var(--dc-bg-elevated)"><ellipse cx="68" cy="55" rx="7" ry="9"/></g>
      </svg>}
      <h2>{available?<Download size={22}/>:web?.state==='latest'&&result.title==='ベータ版は最新です'?<CheckCircle2 size={22}/>:null}{web?'更新の確認':result.title}</h2>
      {web&&<div className="covo-update-parts">
        <section>
          <strong>Web 版 <span>{webVersion}</span></strong>
          <div role="status">{web.state==='checking'?'確認しています…':web.state==='latest'?'Web 版は最新です':web.state==='update'?'更新できます　'+web.version:'Web 版の更新を確認できませんでした'}</div>
          {web.state==='update'&&<button className="covo-beta-action" onClick={()=>reloadRelease(web.revision)}>Web 版を更新して再読み込み</button>}
          {web.state==='error'&&<button className="covo-secondary" onClick={checkWeb}>Web 版を再確認</button>}
        </section>
        <section><strong>Windows 版{installed?' Beta':''} <span>{host.appVersion||installed||'バージョン不明'}</span></strong>
         <div role="status">{result.title==='更新の確認'?result.detail:result.title}</div>
         {result.available&&<><small>{result.detail}</small><button className="covo-beta-action" disabled={opening} onClick={()=>void install()}>Windows 版を更新</button></>}
        </section>
      </div>}
      {!web&&<p style={{justifyContent:"center"}}>{result.detail}</p>}
      {!web&&result.available&&<button className="covo-beta-action" disabled={opening} onClick={()=>void install()}>Windows 版を更新</button>}
      {failure&&<p role="alert">{failure}</p>}
      <footer><button className="covo-secondary" onClick={dismiss}>{available?'あとで':'閉じる'}</button>
       {result.available&&web?.state==='update'&&<button disabled={opening} className="covo-beta-action" onClick={()=>void install(true)}>両方を更新</button>}</footer>
    </div></article>
  </dialog>;
}
