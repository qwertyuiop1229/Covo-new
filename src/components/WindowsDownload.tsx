import React, {useRef} from 'react';
import {Bell, Download, PanelsTopLeft, X} from 'lucide-react';
import {Tooltip} from './Tooltip';

// Set only after the public, versioned installer has passed the download check.
export const publishedWindowsVersion: string = '';

export function WindowsDownload({onOpen}:{onOpen:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const version=publishedWindowsVersion;
  if(!/^\d+\.\d+\.\d+$/.test(version))return null;
  return <>
    <Tooltip label="Windows 版をダウンロード" side="bottom">
      <button type="button" aria-label="Windows 版をダウンロード" aria-haspopup="dialog"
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
          <h2>Covo for Windows</h2>
          <small>Windows 11 x64　v{version}</small>
          <small>Windows 10 22H2 x64 は動作未検証です。</small>
          <p><PanelsTopLeft size={20}/>会話を最大9つのタブで切り替え。トレイからすぐに戻れます。</p>
          <p><Bell size={20}/>通知をクリックして会話へ。既読や削除に合わせて通知も消えます。</p>
          <a href={`https://github.com/qwertyuiop1229/Covo-new/releases/download/windows-v${version}/CovoSetup.exe`}
            rel="noreferrer" target="_blank"><Download size={18}/>Windows 版を入手</a>
          <small>WebView2 が必要です。完全終了すると通知は止まります。</small>
        </div>
      </article>
    </dialog>
  </>;
}
