import {inviteAddressTag} from '../inviteAddress';
import {useState,type FormEvent} from 'react';
import type {User} from 'firebase/auth';
import {firebaseConfig} from '../firebase';
import {encode,accountKeyFingerprint,verifyDevicePublicKeys} from '../crypto/deviceKeys';
import {invitationApproval,invitationEmail,invitationLifetime,inviteTag,type InvitationApplication} from '../crypto/invitation';
import {localSigner} from '../crypto/contactSignerStore';
import {signContact} from '../crypto/contactProof';
import {contactBinding} from '../crypto/firstContact';

const scope=JSON.stringify([location.origin,firebaseConfig.projectId+'-'+(firebaseConfig.firestoreDatabaseId??'(default)')]);
const inviteKey=(uid:string,id:string)=>'covo-invite:'+scope+':'+uid+':'+id;

export async function approveRegistrationDevice(user:User,application:InvitationApplication){
  const keys=application.verifiedDevice;
  if(!keys || keys.uid!==application.uid || !await verifyDevicePublicKeys(keys))throw Error('Registration device mismatch');
  const signer=await localSigner(scope,user.uid);
  if(!signer?.trusted)throw Error('Signer unavailable');
  const binding=await contactBinding(scope,application.uid,await accountKeyFingerprint(keys));
  const inviteProof=await signContact(signer.signer,signer.key,{...binding,issued:application.at,inviteDevice:keys.deviceId});
  return {scope,inviteProof};
}

export async function approveInvitation(user:User,application:InvitationApplication){
  const claim=application.invitation!;
  const record=JSON.parse(localStorage.getItem(inviteKey(user.uid,claim.id))??'null');
  if(!record || Date.now()>=record.expires || invitationEmail(application.email)!==record.email ||
    claim.keys.uid!==application.uid || !await verifyDevicePublicKeys(claim.keys) ||
    claim.tag!==await inviteTag(record.secret,scope,claim.id,application.email,claim.keys)){
    throw Error('Invitation mismatch');
  }
  const signer=await localSigner(scope,user.uid);
  if(!signer?.trusted)throw Error('Signer unavailable');
  const binding=await contactBinding(scope,application.uid,await accountKeyFingerprint(claim.keys));
  const inviteProof=await signContact(signer.signer,signer.key,{...binding,issued:application.at,inviteDevice:claim.keys.deviceId});
  const inviteSignature=encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},signer.key,invitationApproval(scope,application)));
  return {scope,inviteProof,inviteSignature};
}

export function RegistrationInvite({user}:{user:User}){
  const [link,setLink]=useState(''),[error,setError]=useState(''),[copied,setCopied]=useState(false),[busy,setBusy]=useState(false);
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(busy)return;
    const email=invitationEmail(String(new FormData(event.currentTarget).get('email')??''));
    if(!email || email.length>254)return;
    setError('');setLink('');setCopied(false);setBusy(true);
    try{
      if(!(await localSigner(scope,user.uid))?.trusted)throw Error();
      const id=crypto.randomUUID();
      const secret=encode(crypto.getRandomValues(new Uint8Array(32)).buffer);
      localStorage.setItem(inviteKey(user.uid,id),JSON.stringify({email,secret,expires:Date.now()+invitationLifetime}));
      setLink(location.origin+'/#invite='+id+'.'+secret+'.'+await inviteAddressTag(secret,id,email));
    }catch{setError('登録済みの署名端末で招待リンクを作成してください。');}
    finally{setBusy(false);}
  }
  return <details className="covo-section">
    <summary className="cursor-pointer py-2 font-semibold">招待リンクを作る</summary>
    <p className="mb-2 text-sm">通常の新規登録には招待リンクは不要です。</p>
    <form className="space-y-2" onSubmit={event=>void create(event)}>
      <label className="grid gap-1 text-sm">招待する人のメールアドレス
        <input type="email" name="email" autoComplete="off" maxLength={254} required className="covo-field"/>
      </label>
      <button type="submit" className="covo-secondary min-h-11" disabled={busy}>リンクを作成</button>
    </form>
    {link && <div className="space-y-2 pt-2">
      <p className="text-sm">本人だと確認済みの連絡先に送ってください。リンクは2日間有効で、承認に一度だけ使えます。</p>
      <input aria-label="招待リンク" readOnly className="covo-field w-full" value={link} onFocus={event=>event.currentTarget.select()}/>
      <button type="button" className="covo-secondary min-h-11" onClick={()=>void navigator.clipboard.writeText(link)
        .then(()=>setCopied(true),()=>setError('上のリンクを選択してコピーしてください。'))}>{copied?'コピーしました':'招待リンクをコピー'}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
