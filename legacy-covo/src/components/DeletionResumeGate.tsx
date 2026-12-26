import {deleteLocalAccountData} from '../security/deleteLocalAccountData';
import {useRef,useState,type FormEvent} from 'react';
import {deleteUser,EmailAuthProvider,reauthenticateWithCredential,reauthenticateWithPopup,signOut,type User} from 'firebase/auth';
import {auth,googleProvider} from '../authClient';
import type {AccountDeletionState} from '../types/accountDeletion';

declare const __COVO_DB_SCOPE__: [string,string];

export function DeletionResumeGate({user}:{user:User}){
  const [busy,setBusy]=useState(false);
  const [done,setDone]=useState(false);
  const [error,setError]=useState('');
  const running=useRef(false);
  const usesPassword=user.providerData.some(provider=>provider.providerId==='password');
  async function resume(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(running.current || auth.currentUser!==user)return;
    const password=event.currentTarget.elements.namedItem('password');
    running.current=true;
    setBusy(true);
    setError('');
    try{
      if(usesPassword && user.email){
        await reauthenticateWithCredential(user,EmailAuthProvider.credential(user.email,password instanceof HTMLInputElement?password.value:''));
      }else await reauthenticateWithPopup(user,googleProvider);
      const send=async(body:object)=>{
        if(auth.currentUser!==user)throw Error('Account changed');
        const token=await user.getIdToken();
        if(auth.currentUser!==user)throw Error('Account changed');
        const result=await fetch('/_session/deletion',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
          headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});
        if(!result.ok)throw Error('Deletion unavailable');
        return result.json() as Promise<AccountDeletionState>;
      };
      let state=await send({op:'status'});
      if(state.stage==='ready')throw Error('Deletion not started');
      for(let step=0;step<8 && state.stage!=='complete';step++){
        state=await send({op:'advance',revision:state.revision});
        if(state.stage==='self-delete'){await deleteUser(user);state={...state,stage:'complete'};}
      }
      if(state.stage==='complete'){
        const cleared=await deleteLocalAccountData(...__COVO_DB_SCOPE__,user.uid).catch(()=>false);
        if(!cleared){
          setDone(true);
          setError('サーバーの削除は完了しました。このブラウザーの履歴を消去できなかったため、必要ならCovoのサイトデータを消してください。');
        }else await signOut(auth);
      }
      else setError('まだ削除中です。時間をおいて続けてください。');
    }catch{setError('削除状況を確認できませんでした。再度お試しください。');}
    finally{
      if(password instanceof HTMLInputElement)password.value='';
      running.current=false;
      setBusy(false);
    }
  }

  return <main className="grid min-h-[100dvh] place-items-center bg-[var(--dc-bg-frame)] p-4 text-[var(--dc-text-primary)]">
    <form className="covo-section w-full max-w-md space-y-4" onSubmit={event=>void resume(event)}>
      <h1 className="text-xl font-semibold">アカウントの削除を続ける</h1>
      <p className="text-sm">本人を確認して、前回の続きから削除します。</p>
      {usesPassword && !done && <label className="grid gap-1">現在のパスワード
        <input className="covo-field" disabled={busy} type="password" name="password" required autoComplete="current-password"/>
      </label>}
      {error && <p role="alert">{error}</p>}
      {!done && <button type="submit" disabled={busy} className="covo-primary min-h-11 w-full">{busy?'削除中…':'本人確認して削除を続ける'}</button>}
      <button type="button" disabled={busy} className="covo-secondary min-h-11 w-full" onClick={()=>void signOut(auth)}>ログアウト</button>
    </form>
  </main>;
}
