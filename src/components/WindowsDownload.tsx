import {auth} from '../../admission/auth-bridge';
import React, {useEffect,useState,useRef} from 'react';
import {Bell, Download, PanelsTopLeft, X} from 'lucide-react';
import {Tooltip} from './Tooltip';

// Set only after the public, versioned installer has passed the download check.
export const publishedWindowsVersion: string = '';

type Props={uid:string,onOpen:()=>void};
async function betaRequest(uid:string,action:string,version='',challenge=''){
  const user=auth?.currentUser;
  if(!user||user.uid!==uid)throw Error();
  const token=await user.getIdTokenResult();
  if(token.claims.covoReviewer!==true||token.signInProvider!=='google.com'||user!==auth.currentUser)throw Error();
  const response=await fetch('https://covo-next-chat.astro-fray-server.workers.dev/direct',{
    method:'POST',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{Authorization:'Bearer '+token.token,'Content-Type':'application/json'},
    body:JSON.stringify({op:'control',cmd:'windowsBeta',action,version,challenge})
  });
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
    url.searchParams.delete('approveBeta');
    history.replaceState(history.state,'',url);
    setChallenge(code);
    dialog.current?.showModal();
  },[beta]);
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
        link.download='CovoSetup-beta-'+version+'.exe';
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
          <h2>Covo for Windows{beta?' ベータ版':''}</h2>
          <small>Windows 11 x64　v{version}</small>
          <small>Windows 10 22H2 x64 は動作未検証です。</small>
          {beta?<>{challenge?<p>今ご自身で開始したインストールですか？ 画面の確認番号が {challenge.slice(0,8).toUpperCase()} と一致する場合のみ許可してください。</p>:<p>運営管理者専用です。旧版はトレイから終了し、セットアップ中にこのブラウザーで確認番号を照合してください。</p>}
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
