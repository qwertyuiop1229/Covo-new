import {useEffect,useId,useState} from 'react';
import type {User} from 'firebase/auth';
import {requestPlatform} from '../services/platformControlClient';

export type Person={uid:string;name:string;displayName?:string;avatarUrl?:string};
export function Identity({person:p}:{person:Person}){
 const label=p.displayName||p.name||p.uid;
 return <span className="ops-person">
  {p.avatarUrl&&/^data:image\/(png|jpeg|webp|gif);base64,/.test(p.avatarUrl)
   ?<img alt="" loading="lazy" src={p.avatarUrl}/>:<i>{Array.from(label)[0]}</i>}
  <span><b>{label}</b> {p.name&&<span>@{p.name}</span>}<small>ID　{p.uid}</small></span>
 </span>;
}
export function AccountPicker({user,scope,label,onPick,disabled,multiple=false,required=false,exclude=[]}:{
 user:User;scope:'serverAdmin'|'accounts'|'diagnostics'|'operations'|'recovery'|'grants';label:string;
 onPick:(value?:Person)=>void;disabled?:boolean;multiple?:boolean;required?:boolean;exclude?:string[]
}){
 const [value,type]=useState(''),[selected,select]=useState<Person>(),[matches,set]=useState<Person[]>(),[failed,fail]=useState(false);
 const [index,move]=useState(0),id=useId();
 const prefix=value.trim(),valid=/^@?[A-Za-z0-9_-]{1,128}$/.test(prefix);
 useEffect(()=>{
  if(!valid||disabled||matches)return;
  const c=new AbortController();
  const timer=setTimeout(async()=>{
   try{
    const rows=await requestPlatform<Person[]>(user,'people',c.signal,{prefix,scope});
    if(!c.signal.aborted)set(rows);
   }catch{if(!c.signal.aborted)fail(true)}
  },300);
  return ()=>{clearTimeout(timer);c.abort()};
 },[user,prefix,scope,disabled,valid]);
 function change(text:string){type(text);select(undefined);move(0);set(undefined);fail(false);if(!multiple&&selected)onPick()}
 function pick(p:Person){if(exclude.includes(p.uid))return;type('');set(undefined);if(!multiple)select(p);onPick(p)}
 const rows=matches?.filter(p=>!exclude.includes(p.uid))??[];
 const message=!prefix?'':!valid?'半角英数字と _ または - を使ってください。':failed?'検索できませんでした。入力し直してください。':!matches?'検索中…':rows.length?'':matches.length?'追加済みです。':'一致するアカウントがありません。';
 return <div className="ops-picker">
  <label htmlFor={id}>{label}</label>
  {!multiple&&<input type="hidden" name="uid" value={selected?.uid??''}/>}
  {selected?<button type="button" className="ops-choice" disabled={disabled} onClick={()=>change('')}><Identity person={selected}/>変更</button>:<>
   <input id={id} aria-controls={id+'-results'} aria-expanded={!!rows.length} role="combobox" aria-autocomplete="list" aria-activedescendant={rows[index]?id+'-'+index:undefined}
    className="covo-field w-full" placeholder="@ユーザーID または アカウントID" value={value} autoComplete="off" maxLength={129} disabled={disabled} required={required}
    onChange={e=>change(e.target.value.trim())} ref={node=>node?.setCustomValidity(prefix?'検索結果から選択してください。':'')}
    onKeyDown={e=>{
     if(e.nativeEvent.isComposing)return;
     if(e.key==='Escape'){change('');e.stopPropagation()}
     if(e.key==='Enter'){e.preventDefault();if(rows[index])pick(rows[index])}
     if(rows.length&&['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();const i=(index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length;move(i);document.getElementById(id+'-'+i)?.scrollIntoView({block:'nearest'})}
    }}/>
   <div id={id+'-results'} role="listbox" hidden={!rows.length}>{rows.map((p,i)=><button role="option" type="button" key={p.uid} id={id+'-'+i} aria-selected={index===i} disabled={disabled} onClick={()=>pick(p)}><Identity person={p}/></button>)}</div>
   {message&&<small role="status">{message}</small>}
   {scope==='grants'&&matches&&!rows.length&&prefix&&!prefix.startsWith('@')&&<button type="button" className="covo-secondary" onClick={()=>pick({uid:prefix,name:''})}>未登録の運営者として照合　{prefix}</button>}
  </>}
 </div>;
}
