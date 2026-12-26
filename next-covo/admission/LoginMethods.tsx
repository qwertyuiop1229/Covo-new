// UI from src/components/LoginMethods.tsx. Keep Firebase scoped to this deployment.
import {useRef,useState,type FormEvent} from 'react';
import {CheckCircle2,KeyRound,LoaderCircle} from 'lucide-react';
import {EmailAuthProvider, GoogleAuthProvider, updatePassword, linkWithPopup, reauthenticateWithCredential, reauthenticateWithPopup, type User} from 'firebase/auth';
import {auth,googleProvider} from './auth-bridge';

function explanation(error:unknown){
  const code=(error as {code?:string})?.code;
  switch(code){
    case 'auth/email-already-in-use':
    case 'auth/credential-already-in-use':
    case 'auth/account-exists-with-different-credential':return '別のアカウントで使用されています。アカウントの統合は行いません。';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':return '現在のパスワードを確認してください。';
    case 'auth/user-mismatch':return '現在ログイン中のGoogleアカウントで本人確認してください。';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':return '連携をキャンセルしました。';
    case 'auth/popup-blocked':return 'このサイトでポップアップを許可してから、もう一度お試しください。';
    case 'auth/weak-password':
    case 'auth/password-does-not-meet-requirements':return 'より長く推測されにくいパスワードを入力してください。';
    case 'auth/too-many-requests':return '操作が続いたため、少し待ってからもう一度お試しください。';
    default:return '連携状態を確認できませんでした。再読み込みしてから確認してください。';
  }
}

export function LoginMethods({user,onLinked}:{user:User;onLinked?:()=>void}){
  const [step,setStep]=useState<'idle'|'input'|'google'>('idle');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [success,setSuccess]=useState('');
  const confirmedAt=useRef(0);
  const flight=useRef(false);
  const password=user.providerData.some(p=>p.providerId==='password');
  const google=user.providerData.find(p=>p.providerId==='google.com');
  const email=user.email;
  if(!email || (!password && !google))return null;
  const both=password && google;
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!email || both || flight.current || auth.currentUser!==user)return;
    const form=event.currentTarget;
    const fields=new FormData(form);
    const secret=String(fields.get('password')??'');
    if(!password && secret!==fields.get('confirm')){
      setError('2つのパスワードが一致していません。');return;
    }
    const current=()=>auth.currentUser===user && user.email===email && form.isConnected;
    flight.current=true;setBusy(true);setError('');
    try{
      if(!password){
        await reauthenticateWithPopup(user,googleProvider);
        if(!current())return;
        if(user.providerData.some(p=>p.providerId==='password')){
          setStep('idle');setError('パスワードはすでに設定されています。');return;
        }
        await updatePassword(user,secret);
      }else if(step==='input'){
        await reauthenticateWithCredential(user,EmailAuthProvider.credential(email,secret));
        if(current()){confirmedAt.current=Date.now();form.reset();setStep('google');}
        return;
      }else{
        if(Date.now()-confirmedAt.current>300000){setStep('input');setError('時間が経ちました。もう一度パスワードを入力してください。');return;}
        const provider=new GoogleAuthProvider();
        provider.setCustomParameters({login_hint:email,prompt:'select_account'});
        await linkWithPopup(user,provider);
      }
      if(auth.currentUser!==user)return;
      form.reset();setStep('idle');
      onLinked?.();
      setSuccess('連携しました。次回からどちらの方法でもログインできます。');
    }catch(e){
      if(auth.currentUser===user){setError(explanation(e));if(step==='google')setStep('input');}
    }finally{flight.current=false;setBusy(false);}
  }
  return <section className="covo-login-methods" aria-label="ログイン方法">
    <div className="covo-login-methods-header">
      <h4><KeyRound size={16} aria-hidden="true"/>ログイン方法</h4>
      <p>{email}</p>
    </div>
    <ul className="covo-login-providers" aria-label="設定済みのログイン方法">
      {password && <li><span>メールとパスワード</span><small>設定済み</small></li>}
      {google && <li><span>Google{google.email && google.email!==email && <small>{google.email}</small>}</span><small>連携済み</small></li>}
    </ul>
    {success && <p role="status" className="flex gap-2"><CheckCircle2 size={18} className="shrink-0"/>{success}</p>}
    {!both && (step==='idle'?<button className="covo-secondary covo-login-add min-h-11" type="button" onClick={()=>setStep('input')}>{password?'Googleを連携':'パスワードを追加'}</button>:
    <form onSubmit={submit} className="grid gap-3 animate-dc-pop" aria-busy={busy}>
      <p className="text-[var(--dc-text-secondary)]">{!password?'上のメールアドレスで使うCovo専用のパスワードを設定します。保存時にGoogleで本人確認します。':step==='input'?'現在のパスワードで本人確認してから、Googleアカウントを選びます。':'自分のGoogleアカウントを選んでください。選んだアカウントからこのCovoにログインできるようになります。'}</p>
      {step==='input' && <>
        <input type="hidden" name="username" autoComplete="username" value={email}/>
        <label className="grid gap-1">{password?'現在のパスワード':'新しいパスワード（8文字以上）'}
          <input className="covo-field w-full min-w-0" disabled={busy} name="password" autoComplete={password?'current-password':'new-password'} type="password" minLength={password?1:8} required/>
        </label>
        {!password && <label className="grid gap-1">もう一度入力<input className="covo-field w-full min-w-0" disabled={busy} type="password" name="confirm" autoComplete="new-password" required/></label>}
      </>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="covo-primary min-h-11" disabled={busy}>{busy?<><LoaderCircle className="animate-spin" size={16}/>確認中…</>:!password?'Googleで確認して保存':step==='input'?'本人確認して次へ':'Googleアカウントを選択'}</button>
        <button type="button" disabled={busy} className="covo-secondary min-h-11" onClick={()=>{setStep('idle');setError('');}}>キャンセル</button>
      </div>
    </form>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}
