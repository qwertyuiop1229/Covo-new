import {registrationQr,callCode} from '../crypto/adminContact';
import {useRef,useState} from 'react';
import type {User} from 'firebase/auth';
import {auth,firebaseConfig} from '../firebase';
import {accountKeyFingerprint,verifyDevicePublicKeys} from '../crypto/deviceKeys';
import {openDeviceVaultStore} from '../crypto/deviceStore';
import {readChatLock} from '../security/chatLock';

export function PublicContactCard({user}:{user:User}){
  const [data,setData]=useState(''),[error,setError]=useState('');
  const namespace=firebaseConfig.projectId+'-'+(firebaseConfig.firestoreDatabaseId??'(default)');
  const counter=useRef(0);
  const [digits,setDigits]=useState('');
  const [image,setImage]=useState('');
  async function load(){
    const generation=++counter.current;
    setImage('');
    setData('');setError('');
    try{
      const vault=await openDeviceVaultStore(namespace).read(user.uid);
      if(!vault?.registered || vault.publicKeys.uid!==user.uid || !await verifyDevicePublicKeys(vault.publicKeys)) throw Error();
      const fingerprint=await accountKeyFingerprint(vault.publicKeys);
      const code=await registrationQr(JSON.stringify([location.origin,namespace]),user.uid,vault.publicKeys.deviceId,fingerprint);
      const qr=await (await import('qrcode')).default.toDataURL(code,{width:540,margin:4});
      const live=await callCode(code);
      if(generation===counter.current && auth.currentUser===user && !readChatLock(user.uid)){
        setDigits(live);setImage(qr);
        setData(JSON.stringify({origin:location.origin,namespace,uid:user.uid,fingerprint}));
      }
    }catch{if(generation===counter.current)setError('登録済みの端末で開いてください。');}
  }
  return <details className="covo-section contact-check" onToggle={event=>{if(event.target!==event.currentTarget)return;if(event.currentTarget.open)void load();else {counter.current++;setData('');setImage('');}}}>
    <summary className="cursor-pointer py-2 font-semibold">運営者に見せる確認QR</summary>
    <p className="text-sm">初回DMの鍵確認を省くため、本人と確認できた運営者にだけ見せてください。パスワードや回復コードは不要です。</p>
    {image && <div className="flex flex-col items-center gap-2 py-2">
      <img src={image} className="contact-qr" alt="運営者用の公開鍵確認QR"/>
      <p className="text-xs">5分間有効です。画像の転送はしないでください。</p>
      <details><summary>離れているときは</summary>
        <p>以前から本人と確認できている別のビデオ通話で、このQRを見せます。下の番号をすべて読み合わせ、一つでも違えば中止してください。</p>
        <code className="block break-words">{digits}</code>
      </details>
      <button type="button" className="covo-secondary min-h-11" onClick={()=>void load()}>QRを更新</button>
    </div>}
    {data && <details><summary className="cursor-pointer text-sm">手動で確認する場合</summary><code className="mt-3 block select-text break-all rounded-lg bg-[var(--dc-bg-elevated)] p-3 text-xs">{data}</code></details>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
