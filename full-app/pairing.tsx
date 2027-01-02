import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {nextAction} from './actions';
import {auth} from '../admission/auth-bridge';
import {loadDeviceDirectory} from './device-directory';
import {Monitor,Smartphone,Globe,BellRing} from 'lucide-react';

type Props={uid:string};
type Device={key:string;enabled:boolean;pause:boolean};
type Route={version:number;lead:string;dm:boolean;group:boolean;devices:Device[]};
type Row=Awaited<ReturnType<typeof loadDeviceDirectory>>[number];
type Model={rows:Row[];route:Route;web:string[];here:string};
const host=()=> (window as any).__COVO_DESKTOP__;
const request=(uid:string,route?:Route)=>nextAction('push',route?{op:'saveRoutes',...route}:{op:'routes'},undefined,uid);

export function PairPrompt({uid}:Props){
 const [show,setShow]=useState(false);
 const ref=useRef<HTMLDialogElement>(null);
 const key='covo.routes.intro/'+uid+'/'+(document.querySelector<HTMLElement>('section[data-notification-device]')?.dataset.notificationDevice??'');
 useEffect(()=>{
  if(!host()||(window as any).__COVO_REMOVING__)return;
  try{if(!localStorage.getItem(key))setShow(true)}catch{}
 },[key]);
 useLayoutEffect(()=>{
  const box=ref.current;
  if(!box||!show)return;
  box.showModal();
  return ()=>box.close();
 },[show]);
 function close(){try{localStorage.setItem(key,'1')}catch{}setShow(false)}
 return show?<dialog ref={ref} className="covo-pair-sheet covo-section" aria-label="通知の受け取り方" onCancel={e=>{e.preventDefault();close()}}>
   <Routes uid={uid} close={close}/>
 </dialog>:null;
}

export function PairPage({uid,theme}:Props&{theme:string}){
 return <div className="covo-app-shell covo-pair-page" data-theme={theme}><main className="covo-section"><Routes uid={uid}/></main></div>;
}

function Toggle({label,value,change,disabled=false}:{label:string;value:boolean;change:(value:boolean)=>void;disabled?:boolean}){
 return <label><span>{label}</span><input type="checkbox" role="switch" checked={value} disabled={disabled} onChange={e=>change(e.target.checked)}/></label>
}
export function NotificationDevices({uid}:Props){
 const [open,setOpen]=useState(false);
 return <div className="grid gap-2">
  <button type="button" className="covo-secondary" aria-expanded={open} onClick={()=>setOpen(!open)}>端末ごとの通知を管理</button>
  {open&&<Routes uid={uid}/>}
 </div>
}
export function Routes({uid,close}:Props&{close?:()=>void}){
 const [model,setModel]=useState<Model>();
 const [note,setNote]=useState('');
 const [refresh,reload]=useState(0);
 const [busy,setBusy]=useState(false);
 const [dirty,setDirty]=useState(false);
 useEffect(()=>{
  let active=true;
  setModel(undefined);setNote('');setDirty(false);
  const user=auth.currentUser;
  if(!user||user.uid!==uid)return;
  void Promise.all([loadDeviceDirectory(user),request(uid)]).then(([rows,result])=>{
   if(!active||auth.currentUser!==user)return;
   const here=rows.find(r=>r.current)?.id;
   if(!here||here!==result.device)throw Error();
   const saved=result.route as Route|undefined;
   const lead=rows.some(r=>r.id===saved?.lead)?saved!.lead:!saved&&host()?here:'';
   const devices=rows.map(({id:key})=>saved?.devices.find(d=>d.key===key)??{key,enabled:true,pause:key!==here});
   setModel({rows,here,web:result.web,route:{version:saved?.version??0,lead,dm:saved?.dm??true,group:saved?.group??true,devices}});
  }).catch(()=>{if(active)setNote('端末を取得できませんでした。')});
  return ()=>{active=false};
 },[uid,refresh]);
 const route=model?.route;
 const update=(values:Partial<Route>)=>{
  if(!model||busy)return;
  setModel({...model,route:{...model.route,...values}});setNote('');setDirty(true);
 };
 async function save(){
  if(!model||busy)return;
  setBusy(true);
  try{
   const result=await request(uid,model.route);
   if(result.conflict){setNote('別の端末で変更されました。再取得してください。');return}
   if(!result.route||auth.currentUser?.uid!==uid)throw Error();
   setModel({...model,route:result.route,web:result.web});setDirty(false);
   setNote('通知設定を保存しました');close?.();
  }catch{setNote('保存できませんでした。もう一度お試しください。')}
  finally{setBusy(false)}
 }
 const win=!!host();
 const lead=win?model?.here:route?.lead;
 const active=!!lead&&route?.lead===lead;
 return <section className="covo-route covo-route-panel grid gap-3 text-sm" aria-label="端末ごとの通知">
  <header><BellRing size={18}/><strong>{close?'通知の受け取り方':'端末ごとの通知'}</strong></header>
  {route&&model?<fieldset disabled={busy}>
   {(win||route.lead)&&<>
    <Toggle label={win?'この Windows 版を優先する':'Windows 版を優先する'} value={active} change={on=>update({lead:on?lead:'',devices:route.devices.map(d=>on&&d.key===lead?{...d,enabled:true}:d)})}/>
    {active&&<div className="covo-route-priority">
     <p>{model.rows.find(r=>r.id===lead)?.label} が受け取ったときだけ、下で選んだ端末の通知を止めます。</p>
     <Toggle label="個チャ" value={route.dm} change={dm=>update({dm})}/>
     <Toggle label="サーバー" value={route.group} change={group=>update({group})}/>
    </div>}
   </>}
   {!win&&!route.lead&&<p>Windows 版の「設定 → 通知」から、優先する PC を指定できます。</p>}
   {!active&&route.lead&&<p>現在は {model.rows.find(r=>r.id===route.lead)?.label} を優先しています。</p>}
   {model.rows.map((row,i)=>{
    const d=route.devices[i];
    const change=(v:Partial<Device>)=>update({devices:route.devices.map(x=>x.key===d.key?{...x,...v}:x)});
    const Icon=row.current&&win||row.id===route.lead?Monitor:/iPhone|iPad|Android/i.test(row.label)?Smartphone:Globe;
    return <div key={row.id} className="covo-route-device">
     <strong><Icon size={16}/>{row.label}{row.current?'（この端末）':''}</strong>
     <small>{row.id===route.lead?'優先する PC':model.web.includes(row.id)?'Web 通知を登録済み':row.current&&win?'Windows 版':'Web 通知の登録なし'}</small>
     <Toggle label="通知を受け取る" value={d.enabled} change={enabled=>update({lead:!enabled&&row.id===route.lead?'':route.lead,devices:route.devices.map(x=>x.key===d.key?{...x,enabled}:x)})}/>
     {active&&row.id!==lead&&<Toggle label="優先する PC が受け取ったら止める" value={d.pause} disabled={!d.enabled||!route.dm&&!route.group} change={pause=>change({pause})}/>}
    </div>
   })}
   <small>個チャとサーバーの新着通知が対象です。OS やブラウザーの通知許可は各端末で設定してください。</small>
  </fieldset>:!note&&<p>登録端末を確認中…</p>}
  {note&&<p role="status">{note}</p>}
  <footer>
   {close&&<button type="button" disabled={busy} onClick={close}>スキップ</button>}
   {(!close||note)&&<button type="button" disabled={busy} onClick={()=>reload(refresh+1)}>再取得</button>}
   <button type="button" className="covo-primary" disabled={busy||!model||!dirty&&!close} onClick={()=>void save()}>{busy?'保存中…':'通知設定を保存'}</button>
  </footer>
 </section>
}
