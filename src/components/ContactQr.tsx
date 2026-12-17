import {useEffect,useRef,useState} from 'react';
import {QrCode} from 'lucide-react';
import {contactQr} from '../crypto/firstContact';

export function ContactQr({scope,own,peer,from,to,accept,disabled}:{
  scope:string;own:string;peer:string;from:string;to:string;accept?:()=>void;disabled:boolean
}){
  const [open,show]=useState(false);
  const [image,setImage]=useState('');
  const [issue,setIssue]=useState('');
  const [reading,setReading]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const generation=useRef(0);
  useEffect(()=>{
    setImage('');setIssue('');setReading(false);
    if(!open) return;
    const id=++generation.current;
    void Promise.all([import('qrcode'),contactQr(scope,from,to,own)])
      .then(([qr,value])=>qr.default.toDataURL(value,{width:480,margin:4}))
      .then(src=>{if(id===generation.current)setImage(src);})
      .catch(()=>{if(id===generation.current)setIssue('QRを表示できません。指紋で確認してください。');});
    return ()=>{generation.current++;};
  },[scope,from,to,own,peer,open]);
  async function scan(file:File){
    const id=generation.current;
    setReading(true);setIssue('');
    try{
      const {imageQr}=await import('../utils/imageQr');
      const value=await imageQr(file);
      const expected=await contactQr(scope,to,from,peer);
      if(id!==generation.current)return;
      if(value!==expected){setIssue('相手のQRと一致しません。本人の画面でこの会話を開いているか確認してください。');return;}
      accept?.();
    }catch{if(id===generation.current)setIssue('読み取れませんでした。QR全体を明るい場所で撮影してください。');}
    finally{if(id===generation.current)setReading(false);}
  }
  return <div className="space-y-2">
    <button type="button" className={accept && !open?"covo-primary w-full min-h-11":"covo-secondary min-h-11 w-full"} aria-expanded={open}
      disabled={disabled || !own || !peer} onClick={()=>show(!open)}>
      <QrCode size={17}/>{open?'QRを閉じる':accept?'会ってQRで確認':'自分のQRを表示'}
    </button>
    {open && <div className="covo-view flex flex-col items-center gap-3 rounded-xl bg-[var(--dc-bg-elevated)] p-4 text-sm">
      <p>この会話専用のQRを相手に見せてください。</p>
      {image && <img src={image} className="contact-qr" alt="この会話用の自分のQR"/>}
      {accept && <>
        <p>本人の画面を直接撮影してください。送られてきた画像は使わないでください。</p>
        <input ref={input} hidden type="file" accept="image/png,image/jpeg,image/webp" capture="environment"
          aria-label="相手のQRを読み取る" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void scan(file);}}/>
        <button type="button" className="covo-primary min-h-11" disabled={disabled||reading}
          onClick={()=>input.current?.click()}>{reading?'確認中…':'相手のQRを読み取る'}</button>
      </>}
      {issue && <p role="alert">{issue}</p>}
    </div>}
  </div>;
}
