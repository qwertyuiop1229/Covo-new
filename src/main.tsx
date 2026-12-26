import {DeletionResumeGate} from './components/DeletionResumeGate';
import {VerifyEmailPage} from './components/VerifyEmailPage';
import {inviteAddressTag} from './inviteAddress';
import {setAdmission,hasLoginProof} from './sessionAdmission';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { onIdTokenChanged, type User } from 'firebase/auth';
import { auth, prepareSignup, clearSignup } from './authClient';
import { RegistrationGate } from './components/RegistrationGate';
import { PlatformControlError } from './platformError';
import type { AccessStatus } from './types/accountAccess';
import { AuthScreen } from './components/AuthScreen';
import { DEMO_ONLY } from './buildMode';
import { createRoot } from 'react-dom/client';
const App = lazy(() => import('./App'));
import { ErrorBoundary } from './components/ErrorBoundary';
import { ReleaseUpdate } from './components/ReleaseUpdate';
import { clearDiagnostics, startDiagnostics } from './security/diagnostics';
import { withRequestDeadline } from './services/requestDeadline';
import { startupRecoveryUrl } from './utils/startupRecovery';
import './index.css';

const startupUrl=new URL(location.href);
if(startupUrl.searchParams.has('covo-retry')){
  startupUrl.searchParams.delete('covo-retry');
  history.replaceState(history.state,'',startupUrl);
}
performance.mark('covo:entry');
const initialLaunch=document.getElementById('covo-launch');
const launchTemplate=initialLaunch?.cloneNode(true) as HTMLElement | undefined;

// Capture the invite before auth navigation or diagnostics. Keep it in this tab only.
const inviteFragment=location.hash.match(/^#invite=([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})(?:\.([A-Za-z0-9_-]{43}))?$/);
let enrollmentInvite=inviteFragment ? inviteFragment.slice(1).filter(Boolean).join('.') : '';
if(inviteFragment){
  history.replaceState(history.state,'',location.pathname+location.search);
  try{sessionStorage.setItem('covo-enrollment-invite',enrollmentInvite);}catch{}
}
const recoveryLink=initialLaunch?.querySelector('a');
if(recoveryLink) recoveryLink.href=startupRecoveryUrl();
function currentInvite(){
  try{return enrollmentInvite || sessionStorage.getItem('covo-enrollment-invite');}
  catch{return enrollmentInvite;}
}
function clearInvite(){
  enrollmentInvite='';
  try{sessionStorage.removeItem('covo-enrollment-invite');}catch{}
}
const returningFromEmail=location.pathname==='/auth/email-return';
const emailActionUrl=location.pathname==='/auth/verify-email'?new URL(location.href):undefined;
const emailActionMode=emailActionUrl?.searchParams.get('mode');
const firebaseActionModes=new Set(['resetPassword','recoverEmail','verifyAndChangeEmail','revertSecondFactorAddition','signIn']);
if(emailActionUrl && emailActionMode && firebaseActionModes.has(emailActionMode) &&
   emailActionUrl.searchParams.get('apiKey')===auth.app.options.apiKey){
  const hostedAction=new URL('https://'+auth.app.options.projectId+'.firebaseapp.com/__/auth/action');
  hostedAction.search=emailActionUrl.search;
  location.replace(hostedAction);
}
const emailActionCode=emailActionUrl && emailActionMode==='verifyEmail' &&
  emailActionUrl.searchParams.get('apiKey')===auth.app.options.apiKey
  ? emailActionUrl.searchParams.get('oobCode')?.match(/^[A-Za-z0-9_-]{10,1024}$/)?.[0]??'' : '';
if(emailActionUrl || returningFromEmail){
  history.replaceState(history.state,'',location.pathname);
  document.getElementById('covo-launch')?.remove();
}else startDiagnostics();

function showLaunch() {
  let launch=document.getElementById('covo-launch');
  if (launch && !launch.hasAttribute('data-dismissed')) return;
  launch?.remove();
  launch=launchTemplate ? launchTemplate.cloneNode(true) as HTMLElement : document.createElement('div');
  launch.id='covo-launch';
  launch.className='covo-launch';
  launch.setAttribute('role','status');
  launch.setAttribute('aria-label','読み込み中');
  const recovery=launch.querySelector('a');
  if(recovery) recovery.href=startupRecoveryUrl();
  if(!launch.querySelector('img')){
    const mark=new Image(384,328);
    mark.alt='';
    mark.src='/covo-splash-mark.png';
    launch.append(mark);
  }
  document.body.append(launch);
}
function Entry() {
  const [account, setAccount] = useState<User | null>();
  const [verified, setVerified] = useState(DEMO_ONLY);
  const [gate, setGate] = useState<{ status?: AccessStatus; wrongInviteAccount?:boolean; offline?: boolean }>();
  const request = useRef<AbortController | null>(null);
  const owner = useRef<string | undefined>(undefined);
  const pendingReconnect = useRef<User | undefined>(undefined);
  async function authorize(user: User, op: 'status'|'admit'|'apply'='status', code?: string) {
    if (auth.currentUser !== user) return;
    request.current?.abort();
    pendingReconnect.current = undefined;
    const canResume = op === 'status' && owner.current !== user.uid && !currentInvite();
    const waitForConnection = () => {
      setAdmission();
      pendingReconnect.current = user;
      setGate(previous => ({ ...previous, offline: true }));
    };
    if (canResume && !navigator.onLine) {
      waitForConnection();
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    try {
      let credentials = await withRequestDeadline(controller.signal, () => user.getIdTokenResult());
      if (controller.signal.aborted || user !== auth.currentUser) return;
      // Firebase can notify after reload() before the ID token includes the
      // email verification. A stale claim must not reach the registration API.
      if (user.emailVerified && credentials.claims.email_verified !== true) {
        credentials = await withRequestDeadline(controller.signal, () => user.getIdTokenResult(true));
        if (credentials.claims.email_verified !== true) throw new PlatformControlError(403, 'verification-required');
      }
      if (controller.signal.aborted || user !== auth.currentUser) return;
      const {token,signInProvider} = credentials;
      const invite=user.email && currentInvite();
      const [inviteId,inviteSecret,expectedAddress]=invite?invite.split('.'):[];
      if(expectedAddress && expectedAddress!==await inviteAddressTag(inviteSecret,inviteId,user.email!)){
        if(controller.signal.aborted || auth.currentUser!==user)return;
        setAdmission();
        owner.current=undefined;
        setVerified(false);
        setGate({wrongInviteAccount:true});
        return;
      }
      const submit=(operation:string,invitation?:object,keys?:object)=>fetch('/_session/start', {
        method:'POST', credentials:'same-origin', redirect:'error', cache:'no-store',
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(18000)]),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
        body:JSON.stringify({op:operation,code,invitation,keys,sessionProtocol:1}),
      });
      const prepare=op==='status' && user.emailVerified && !invite;
      let response=await submit(invite && op!=='admit'?'prepareInvite':prepare?'prepareRegistration':op);
      if(prepare && response.status===200){
        const preparation=await response.clone().json().catch(()=>null);
        if(preparation?.registrationDeviceReady && !preparation.admitted){
          const {prepareRegistrationDevice}=await import('./crypto/inviteEnrollment');
          const keys=await prepareRegistrationDevice(user.uid);
          if(controller.signal.aborted || user!==auth.currentUser)return;
          response=await submit('applyRegistrationDevice',undefined,keys);
        }
      }
      if(invite && response.status===200){
        const preparation=await response.clone().json().catch(()=>null);
        if(preparation?.invitationReady && !preparation.admitted){
          const [id,secret]=invite.split('.');
          const {prepareInvitation}=await import('./crypto/inviteEnrollment');
          const claim=await prepareInvitation(user.uid,user.email!,id,secret);
          if(controller.signal.aborted || user!==auth.currentUser)return;
          response=await submit('applyInvite',claim);
          if(response.status===204 || (response.status===200 && (await response.clone().json()).requested))clearInvite();
        }
      }
      if(response.status===204 && invite)clearInvite();
      if (response.status === 401 && !controller.signal.aborted && auth.currentUser === user) {
        // A revoked session can still be present in Firebase's local storage
        // when a sleeping tab starts the new service-worker release.
        await auth.signOut();
        return;
      }
      const body = await response.json().catch(()=>null);
      if (controller.signal.aborted || user !== auth.currentUser) return;
      if (response.status === 204) {
        performance.mark('covo:access-granted');
        if (owner.current !== user.uid) showLaunch();
        setAdmission(user,signInProvider);
        owner.current=user.uid;
        setGate(undefined);
        setVerified(true);
        return;
      }
      if (response.status !== 200 || typeof body?.admitted !== 'boolean') {
        throw new PlatformControlError(response.status,body?.error);
      }
      setAdmission();
      owner.current=undefined;
      setVerified(false);
      setGate({status:body});
    } catch(error) {
      if (controller.signal.aborted || user !== auth.currentUser) return;
      if (canResume && !navigator.onLine && !(error instanceof PlatformControlError)) {
        waitForConnection();
        return;
      }
      if (owner.current !== user.uid || (error instanceof PlatformControlError && [401,403].includes(error.status))) {
        setAdmission();
        owner.current=undefined;
        setVerified(false);
        setGate(prev=>prev ?? {});
      }
      throw error;
    }
  }
  useEffect(() => {
    if (DEMO_ONLY) return;
    let previousUid: string | undefined;
    let initialAuthChecked = false;
    const unsubscribe = onIdTokenChanged(auth, user => {
      if (!initialAuthChecked) {
        performance.mark('covo:auth-ready');
        initialAuthChecked = true;
      }
      const changed=previousUid!==user?.uid;
      if (previousUid && changed) clearDiagnostics();
      previousUid = user?.uid;
      request.current?.abort();
      pendingReconnect.current = undefined;
      if (!user) clearSignup();
      setAccount(user);
      if (!hasLoginProof(user) || owner.current !== user.uid) {
        setAdmission();
        owner.current=undefined;
        setVerified(false);
        if(changed || !user) setGate(undefined);
      }
      if (user) void authorize(user).catch(()=>{});
      else if (document.cookie.includes('__Host-covo-present=')) {
        // Invalidate the cookie pair locally even if logout happens offline.
        document.cookie='__Host-covo-present=; Max-Age=0; Path=/; Secure; SameSite=Strict';
      }
    });
    const reconnect = () => {
      const user = pendingReconnect.current;
      if (!user || auth.currentUser !== user || !navigator.onLine) return;
      setGate(previous => previous?.offline ? undefined : previous);
      void authorize(user).catch(() => {});
    };
    window.addEventListener('online', reconnect);
    return () => {
      unsubscribe();
      window.removeEventListener('online', reconnect);
      request.current?.abort();
      pendingReconnect.current = undefined;
    };
  }, []);
  const checking = Boolean(account && !gate);
  useLayoutEffect(() => {
    if (account === undefined || verified) return;
    if (checking) { showLaunch(); return; }
    const launch = document.getElementById('covo-launch');
    if (!launch) return;
    launch.dataset.dismissed = '';
    launch.addEventListener('animationend', () => launch.remove(), {once:true});
    const timer = window.setTimeout(() => launch.remove(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 420);
    return () => { clearTimeout(timer); launch.remove(); };
  }, [verified, account, checking]);
  if (verified) return <Suspense fallback={null}><App key={account?.uid} preview={DEMO_ONLY || new URLSearchParams(location.search).get('preview') === 'ui'}/></Suspense>;
  if (account === undefined) return null;
  if(account && gate?.status?.restrictions.deleting)return <DeletionResumeGate key={account.uid} user={account}/>;
  if(account && gate?.offline)return <main className="grid min-h-[100dvh] place-items-center bg-[var(--dc-bg-frame)] p-4 text-[var(--dc-text-primary)]">
    <section className="covo-section w-full max-w-md space-y-3" role="status">
      <h1 className="text-xl font-semibold">接続を待っています</h1>
      <p className="text-sm">インターネットに接続すると、ログインの確認を再開します。</p>
    </section>
  </main>;
  if (account) return gate
    ? <RegistrationGate key={account.uid} user={account} status={gate.status} wrongInviteAccount={gate.wrongInviteAccount} continueWithoutInvite={()=>{clearInvite();void authorize(account).catch(()=>{});}} update={(op,code)=>authorize(account,op,code)}/>
    : null;
  return <AuthScreen pendingVerificationUser={null} onPrepareSignupHandle={prepareSignup} onVerificationConfirmed={async()=>{}} />;
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    {emailActionUrl || returningFromEmail?<VerifyEmailPage code={emailActionCode} returning={returningFromEmail}/>:<><Entry /><ReleaseUpdate /></>}
  </ErrorBoundary>,
);
