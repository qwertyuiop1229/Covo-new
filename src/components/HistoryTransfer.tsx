import {ArrowDownToLine,ArrowUpFromLine,CheckCircle2,LoaderCircle,MonitorSmartphone,X} from 'lucide-react';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {TransferAction} from '../services/historyTransfer';
import type {ChatBackup} from '../crypto/historyBackup';

export function HistoryTransfer({run,backup}:{run?:TransferAction;backup?:ChatBackup}){
  const dialog=useRef<HTMLDialogElement>(null);
  const running=useRef(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [done,setDone]=useState(false);
  const [open,setOpen]=useState(false);
  const [download,setDownload]=useState('');
  useEffect(()=>() => { if(download) URL.revokeObjectURL(download); },[download]);
  async function saveOrRestore(file?: File){
    if (running.current || !backup) return;
    running.current=true;setBusy(true);setMessage('');setDownload('');
    try {
      if (file) {
        const added = await backup.restore(file);
        setMessage(added ? '履歴を復元しました。' : '追加できる履歴はありませんでした。');
      } else {
        const sealed = await backup.save();
        setDownload(URL.createObjectURL(new Blob([sealed],{type:'application/octet-stream'})));
        setMessage('アプリを入れ直したあとも使えるよう、ファイルをダウンロードして保管してください。');
      }
      setDone(true);
    } catch(error) {
      const code = error instanceof Error ? error.message : '';
      setMessage(code === 'history-expired' ? 'このファイルの有効期間が過ぎています。'
        : code === 'history-empty' ? 'バックアップできる最近の履歴がありません。'
        : code === 'history-size' ? 'ファイルが空か、対応サイズを超えています。'
        : code === 'history-file' ? 'この会話のバックアップを開けませんでした。保存した会話とアカウントを確認してください。'
        : '履歴を確認できませんでした。最新の投稿、会話の権限、接続を確認してください。保存後に会話が更新されていると復元できない場合があります。');
    } finally { running.current=false;setBusy(false); }
  }
  async function start(send:boolean){
    if(running.current || !run)return;
    running.current=true;setBusy(true);setMessage('');
    try{
      const count=await run(send);
      setDone(true);
      setMessage(send?'送信しました。5分以内にもう一台で同じ会話を開き、「履歴を引き継ぐ」から「受け取る」を押してください。':
        count?'履歴を引き継ぎました。この画面を閉じると確認できます。':'この端末にはすでに同じ履歴があります。');
    }catch(error){
      const code=error instanceof Error?error.message:'';
      setMessage(code==='history-empty'?'送れる履歴がありません。':code==='history-size'?'履歴が大きいため一度に送れません。':
        '両方の端末で同じ会話を開き、最新の投稿が表示されてから、元の端末で「送る」をやり直してください。');
    }finally{running.current=false;setBusy(false);}
  }
  return <>
    <button className="covo-icon" title="履歴を引き継ぐ" aria-label="履歴を引き継ぐ" onClick={()=>{setDone(false);setMessage('');setDownload('');dialog.current?.showModal();setOpen(true);}}>
      <MonitorSmartphone size={18}/>
    </button>
    {createPortal(<dialog ref={dialog} aria-label="履歴を引き継ぐ" className="covo-surface m-auto w-[min(92vw,390px)] rounded-2xl p-0 text-inherit shadow-2xl backdrop:bg-black/65" onClose={()=>{if(!dialog.current?.open){setOpen(false);setDownload('');}}} onCancel={e=>{if(busy)e.preventDefault();}}>
      <div className="covo-view grid gap-4 p-5">
        <div className="flex items-center justify-between"><h2 className="font-bold">履歴を引き継ぐ</h2>
          <button className="covo-icon" disabled={busy} aria-label="閉じる" onClick={()=>dialog.current?.close()}><X size={18}/></button></div>
        {!done && run && <p className="text-sm leading-relaxed">登録したもう一台に直接移す場合は、元の端末で「送る」、新しい端末で「受け取る」を選んでください。</p>}
        {busy && <div className="flex gap-2" role="status"><LoaderCircle className="animate-spin" size={18}/>履歴を確認しています…</div>}
        {message && <div className="flex gap-2 text-sm leading-relaxed" role={done?'status':'alert'}>{done&&<CheckCircle2 className="shrink-0" size={18}/>}{message}</div>}
        {!done && run && <><div className="grid grid-cols-2 gap-2">
          <button className="covo-primary flex min-h-11 items-center justify-center gap-2" disabled={busy} onClick={()=>start(true)}><ArrowUpFromLine size={16}/>送る</button>
          <button className="covo-secondary flex min-h-11 items-center justify-center gap-2" disabled={busy} onClick={()=>start(false)}><ArrowDownToLine size={16}/>受け取る</button>
        </div><p className="text-xs leading-relaxed text-[var(--dc-text-muted)]">受け取れるのは最後に送った1会話だけです。送信から5分間有効です。添付ファイルの期限は延長されません。</p></>}
        {open && !done && backup && <div className="grid gap-2 border-t border-[var(--dc-border-subtle)] pt-3">
          <p className="text-sm">この会話の最近のテキストを保存します。添付と、同期日時を確認できない履歴は対象外です。ファイルは7日間有効です。端末を入れ直したら、回復コードなどで端末を引き継いでから、同じ会話でファイルを開いてください。</p>
          <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={()=>void saveOrRestore()}>暗号化ファイルを作る</button>
          <label className="grid gap-1 text-sm">履歴バックアップを開く
            <input type="file" className="covo-field" accept=".covohistory,application/octet-stream" disabled={busy} onChange={event=>{
              const file=event.currentTarget.files?.[0];
              event.currentTarget.value='';
              if(file)void saveOrRestore(file);
            }} />
          </label>
        </div>}
        {download && <a className="covo-primary inline-flex min-h-11 items-center justify-center" href={download} download="covo-history.covohistory">ファイルを保存</a>}
        {done && <button className="covo-primary min-h-11" onClick={()=>dialog.current?.close()}>完了</button>}
      </div>
    </dialog>,document.body)}
  </>;
}
