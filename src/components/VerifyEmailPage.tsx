import {useState} from 'react';
import {applyActionCode} from 'firebase/auth';
import {auth} from '../authClient';

export function VerifyEmailPage({code, returning = false}:{code:string; returning?: boolean}){
  const [state,setState]=useState<'ready'|'busy'|'done'|'failed'>(code?'ready':'failed');
  async function verify(){
    if(state!=='ready')return;
    setNetworkIssue(false);
    setState('busy');
    try{
      await applyActionCode(auth,code);
      setState('done');
      void auth.authStateReady().then(async()=>{
        const user=auth.currentUser;
        if(!user)return;
        await user.reload();
        if(auth.currentUser===user)await user.getIdToken(true);
      }).catch(()=>undefined);
    }catch(error){
      setState((error as {code?:string}).code==='auth/network-request-failed'?'ready':'failed');
      setNetworkIssue((error as {code?:string}).code==='auth/network-request-failed');
    }
  }
  const [networkIssue,setNetworkIssue]=useState(false);
  return <main className="grid min-h-[100dvh] place-items-center bg-[var(--dc-bg-frame)] p-5 text-[var(--dc-text-primary)]">
    <section className="covo-section w-full max-w-sm space-y-4 text-center" aria-labelledby="verify-title">
      <img className="mx-auto size-12 object-contain" src="/covo-splash-mark.png" alt=""/>
      <h1 id="verify-title" className="text-xl font-semibold">メールアドレスの確認</h1>
      {returning?<p>メールの確認手続きが済んだら、Covoの登録画面へ戻ってください。</p>:state==='done'?<p role="status">確認が完了しました。登録したブラウザーでCovoを開いてください。</p>:
       state==='failed'?<p role="alert">リンクが無効か期限切れです。登録した画面に戻り、確認メールを送り直してください。</p>:
       <p>このメールアドレスをCovoの登録に使用することを確認します。</p>}
      {networkIssue && state==='ready' && <p role="alert">接続を確認して、もう一度お試しください。</p>}
      {!returning && (state==='ready'||state==='busy')?<button type="button" className="covo-primary min-h-11 w-full" disabled={state==='busy'}
        onClick={()=>void verify()}>{state==='busy'?'確認中…':'メールアドレスを確認する'}</button>:
        <a className="covo-secondary inline-flex min-h-11 w-full items-center justify-center" href="/">Covoに戻る</a>}
    </section>
  </main>;
}
