import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Check,ChevronRight,Plus,UsersRound,X} from 'lucide-react';
import {accountChanges,accountSlots,savedAccount,selectedAccount,switchAccount} from './account-slots';

function Avatar({account}:{account:{avatar?:string;name:string}}){
 const [invalid,failed]=useState('');
 const image=account.avatar;
 return <span className="covo-switch-avatar" aria-hidden="true">
 {image&&image!==invalid&&/^data:image\/(png|webp|jpeg);base64,/.test(image)?
 <img alt="" src={image} onError={()=>failed(image)}/>:Array.from(account.name)[0]?.toUpperCase()||'C'}</span>;
}
export function AccountSwitcher({login=false,dock=false}:{login?:boolean;dock?:boolean}) {
  const [rows,setRows]=useState(()=>accountSlots.map(savedAccount));
  const dialog=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const [expanded,expand]=useState(false);
  useEffect(()=>{
    const refresh=()=>setRows(accountSlots.map(savedAccount));
    window.addEventListener(accountChanges,refresh);
    window.addEventListener('storage',refresh);
    return ()=>{
      window.removeEventListener(accountChanges,refresh);
      window.removeEventListener('storage',refresh);
    };
  },[]);
  const active=selectedAccount();
  const available=accountSlots.find(slot=>slot!==active&&!rows[slot]);
  const count=rows.filter(Boolean).length;
  if(login&&!rows.some((value,slot)=>value&&slot!==active))return null;
  return <div className={dock?'covo-dock-switch':'covo-account-switch'} onKeyDown={event=>{
   if(event.key==='Escape'&&expanded&&!dialog.current?.open){event.stopPropagation();expand(false);trigger.current?.focus()}
  }}>
   <button ref={trigger} className={dock?'covo-dock-switch-trigger':'covo-secondary covo-account-switch-trigger'} type="button"
    aria-expanded={dock?expanded:undefined} onClick={()=>dock?expand(open=>!open):dialog.current?.showModal()}>
    <UsersRound size={17} aria-hidden="true"/>アカウントを切り替える{dock&&<ChevronRight size={16} aria-hidden="true"/>}
   </button>
   {dock&&expanded&&<div className="covo-dock-switch-panel" role="group" aria-label="保存済みのアカウント">
    {accountSlots.map(slot=>{
     const account=rows[slot];
     if(!account)return null;
     return <button type="button" key={slot} disabled={slot===active} onClick={()=>switchAccount(slot)}>
      <Avatar account={account}/>
      <strong>{account.name}</strong>{slot===active&&<><Check size={15} aria-hidden="true"/><span className="covo-dock-switch-current">使用中</span></>}
     </button>;
    })}
    <button type="button" className="covo-dock-switch-manage" onClick={()=>dialog.current?.showModal()}>アカウントの管理</button>
   </div>}
   <dialog ref={dialog} className="covo-account-switch-dialog" aria-label="アカウントを切り替える"
    onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation()}}>
    <header><div><h2>{dock?'アカウントの管理':'アカウントを切り替える'}</h2><p>{count} / 3 アカウント</p></div>
     <button className="covo-icon" type="button" aria-label="切り替えを閉じる" onClick={()=>dialog.current?.close()}><X size={20}/></button>
    </header>
    <div className="covo-account-switch-list">
     {accountSlots.map(slot=>{
       const account=rows[slot];
       if(!account)return null;
       return <button type="button" key={slot} data-account-slot={slot} disabled={slot===active} onClick={()=>switchAccount(slot)}>
        <Avatar account={account}/>
        <span><strong>{account.name}</strong>{account.handle&&<small>@{account.handle}</small>}{account.email&&<small>{account.email}</small>}</span>
        {slot===active?<><span className="covo-switch-current">使用中</span><Check size={17} aria-hidden="true"/></>:<ArrowRight size={17} aria-hidden="true"/>}
       </button>;
     })}
     {!login&&available!==undefined&&<button type="button" onClick={()=>switchAccount(available)}>
      <span className="covo-switch-avatar" aria-hidden="true"><Plus size={19}/></span><strong>アカウントを追加</strong><ArrowRight size={17} aria-hidden="true"/>
     </button>}
    </div>
    {count===3&&<p className="covo-switch-help">別のアカウントを追加するには、使わないアカウントに切り替えてログアウトしてください。</p>}
   </dialog>
  </div>;
}
