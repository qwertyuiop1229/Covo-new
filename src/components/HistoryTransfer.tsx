import {ArrowDownToLine,ArrowUpFromLine,CheckCircle2,LoaderCircle,MonitorSmartphone,X} from 'lucide-react';
import {useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {TransferAction} from '../services/historyTransfer';

export function HistoryTransfer({run}:{run:TransferAction}){
  const dialog=useRef<HTMLDialogElement>(null);
  const running=useRef(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [done,setDone]=useState(false);
  async function start(send:boolean){
    if(running.current)return;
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
    <button className="covo-icon" title="履歴を引き継ぐ" aria-label="履歴を引き継ぐ" onClick={()=>{setDone(false);setMessage('');dialog.current?.showModal();}}>
      <MonitorSmartphone size={18}/>
    </button>
    {createPortal(<dialog ref={dialog} aria-label="履歴を引き継ぐ" className="covo-surface m-auto w-[min(92vw,390px)] rounded-2xl p-0 text-inherit shadow-2xl backdrop:bg-black/65" onCancel={e=>{if(busy)e.preventDefault();}}>
      <div className="covo-view grid gap-4 p-5">
        <div className="flex items-center justify-between"><h2 className="font-bold">履歴を引き継ぐ</h2>
          <button className="covo-icon" disabled={busy} aria-label="閉じる" onClick={()=>dialog.current?.close()}><X size={18}/></button></div>
        {!done && <p className="text-sm leading-relaxed">この会話の履歴を、登録したもう一台に暗号化して送ります。元の端末で「送る」、新しい端末で「受け取る」を選んでください。</p>}
        {busy && <div className="flex gap-2" role="status"><LoaderCircle className="animate-spin" size={18}/>履歴を確認しています…</div>}
        {message && <div className="flex gap-2 text-sm leading-relaxed" role={done?'status':'alert'}>{done&&<CheckCircle2 className="shrink-0" size={18}/>}{message}</div>}
        {!done && <><div className="grid grid-cols-2 gap-2">
          <button className="covo-primary flex min-h-11 items-center justify-center gap-2" disabled={busy} onClick={()=>start(true)}><ArrowUpFromLine size={16}/>送る</button>
          <button className="covo-secondary flex min-h-11 items-center justify-center gap-2" disabled={busy} onClick={()=>start(false)}><ArrowDownToLine size={16}/>受け取る</button>
        </div><p className="text-xs leading-relaxed text-[var(--dc-text-muted)]">受け取れるのは最後に送った1会話だけです。送信から5分間有効です。添付ファイルの期限は延長されません。</p></>}
        {done && <button className="covo-primary min-h-11" onClick={()=>dialog.current?.close()}>完了</button>}
      </div>
    </dialog>,document.body)}
  </>;
}
