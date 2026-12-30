import {useThreadPolicy} from '../admission/useThreadPolicy';
import {Pencil} from 'lucide-react';
import {useEffect,useRef,useState} from 'react';
import {saveProfilePreference,useProfilePreference} from '../src/utils/profilePreferences';
import {nextAction} from './actions';

type Note = {body:string;revision:number};
function isNote(value:unknown):value is Note {
 return !!value&&typeof value==='object'&&'body' in value&&typeof value.body==='string'&&
  'revision' in value&&typeof value.revision==='number'&&Number.isSafeInteger(value.revision)&&value.revision>=0;
}

export function ProfileNote({account,peer}:{account:string;peer:string}) {
 const paused=useThreadPolicy(account)?.profileNote;
 const legacy=useProfilePreference(account,peer,'note');
 const request=useRef<AbortController|null>(null);
 const [saved,setSaved]=useState<Note>();
 const [draft,setDraft]=useState('');
 const [busy,setBusy]=useState(false);
 const [status,setStatus]=useState<'load'|'save'|'changed'|'unavailable'|'saved'>();
 useEffect(()=>()=>request.current?.abort(),[]);

 async function perform(save:boolean) {
  if(request.current||save&&(!saved||paused))return;
  const controller=new AbortController();
  request.current=controller;
  setBusy(true);
  setStatus(undefined);
  try {
   const result=await nextAction('profileNote',save?{peer,body:draft,revision:saved?.revision}:{peer},controller.signal,account);
   if(controller.signal.aborted)return;
   if(!isNote(result)){
    setStatus(result?.error==='changed'?'changed':result?.error==='unavailable'?'unavailable':save?'save':'load');
    return;
   }
   setSaved(result);
   setDraft(result.revision===0?legacy:result.body);
   if(save){
    if(legacy&&(saved?.revision===0||result.body===legacy.trim()))saveProfilePreference(account,peer,'note','',legacy);
    setStatus('saved');
   }
  } catch {
   if(!controller.signal.aborted)setStatus(save?'save':'load');
  } finally {
   if(request.current===controller)request.current=null;
   if(!controller.signal.aborted)setBusy(false);
  }
 }

 const description=status==='changed'?'別の端末でメモが更新されました。最新のメモを開くと、編集中の内容が置き換わります。'
  :status==='load'?'メモを読み込めませんでした。'
  :status==='save'?'メモを保存できませんでした。'
  :status==='unavailable'?'このプロフィールのメモは現在保存できません。'
  :status==='saved'?'メモを保存しました。':undefined;

 return <details className="covo-profile-note" onToggle={event=>{
  if(event.currentTarget.open&&!saved&&!status)void perform(false);
 }}>
  <summary><Pencil size={14}/>メモ<span>自分だけに表示</span></summary>
  {paused&&<p role="status">メモの保存はメンテナンス中です。</p>}
  {busy&&!saved&&<p role="status">メモを読み込み中…</p>}
  {saved&&<form onSubmit={event=>{event.preventDefault();if(status!=='changed'&&status!=='unavailable')void perform(true)}}>
   <textarea className="covo-field" aria-label="メモ（自分だけに表示）" maxLength={500} rows={3}
    disabled={busy} value={draft} onChange={event=>{setDraft(event.target.value);if(status==='saved')setStatus(undefined)}}/>
   {saved.revision===0&&legacy&&<p>この端末のメモは、保存するとアカウントに引き継がれます。</p>}
   {saved.revision>0&&legacy&&legacy!==saved.body&&draft!==legacy&&<button className="covo-secondary" type="button" disabled={busy}
    onClick={()=>setDraft(legacy)}>端末の旧メモを入力欄に入れる</button>}
   <button className="covo-secondary" type="submit"
    disabled={paused||busy||status==='changed'||status==='unavailable'||draft.trim()===saved.body&&!(saved.revision===0&&legacy)}>メモを保存</button>
  </form>}
  {description&&<p role="status">{description}</p>}
  {(status==='load'||status==='changed')&&<button className="covo-secondary" type="button" disabled={busy}
   onClick={()=>void perform(false)}>{status==='changed'?'最新のメモを開く':'再試行'}</button>}
 </details>;
}
