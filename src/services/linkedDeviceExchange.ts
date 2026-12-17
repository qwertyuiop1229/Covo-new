import { doc, getDocFromServer, serverTimestamp, setDoc, type Firestore } from 'firebase/firestore';
import { deviceKeysEqual, type DevicePublicKeys } from '../crypto/deviceKeys';
import type { DeviceLifecycle } from '../crypto/deviceLifecycle';
import { decryptOlm, encryptOlm, prekeysOf, verifyOlmBundle, type OlmBundle } from '../crypto/olmDm';

// A single bidirectional pairing check, not a durable inbox. Use fresh dedicated
// Olm identities for each check. Never pass an active DM pickle to this helper.
export async function exchangeDeviceProbe(database: Firestore, roster: DeviceLifecycle,
    local: {bundle: OlmBundle; account:string}, remote: OlmBundle, isCurrent:()=>boolean) {
  const sender=local.bundle.device.deviceId, receiver=remote.device.deviceId;
  const uid=local.bundle.device.uid;
  const valid=(device:DevicePublicKeys)=>{
    const entry=roster.devices[device.deviceId];
    return entry?.revoked===false && roster.accountPublicKey===device.accountSigningPublicKey
      && device.uid===uid && deviceKeysEqual(entry.keys,device);
  };
  if (!isCurrent() || sender===receiver || !valid(local.bundle.device) || !valid(remote.device)
    || Object.values(roster.devices).filter(d=>!d.revoked).length!==2) throw new Error('Device roster changed');
  await Promise.all([verifyOlmBundle(local.bundle,uid),verifyOlmBundle(remote,uid)]);
  const revision=roster.revision;
  const ref=(id:string)=>doc(database,'deviceLifecycle',uid,'exchange',id);
  const context=(a:OlmBundle,b:OlmBundle)=>JSON.stringify(['Covo paired device check v1',uid,revision,
    a.device.deviceId,a.identity,b.device.deviceId,b.identity]);
  let sent=false, received=false;
  return {
    async send() {
      if(sent || !isCurrent()) throw new Error('Inactive probe');
      sent=true;
      const {message}=encryptOlm(local.account,undefined,remote,prekeysOf(remote)[0],context(local.bundle,remote),
        {version:1,id:crypto.randomUUID(),sender:uid,recipient:uid},'ready');
      const wire=btoa(JSON.stringify(message)).replace(/=+$/,'');
      await setDoc(ref(sender),{receiver,revision,wire,sent:serverTimestamp()});
    },
    async receive() {
      if(received || !isCurrent()) throw new Error('Inactive probe');
      received=true;
      const row=(await getDocFromServer(ref(receiver))).data();
      if(!isCurrent() || row?.receiver!==sender || row.revision!==revision || typeof row.wire!=='string'
        || row.wire.length>8192) throw new Error('Unexpected device probe');
      const envelope=JSON.parse(atob(row.wire));
      if(envelope.recipient!==uid || decryptOlm(local.account,undefined,remote,context(remote,local.bundle),envelope).text!=='ready')
        throw new Error('Invalid device probe');
      return true;
    }
  };
}
