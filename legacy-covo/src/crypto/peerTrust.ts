import type {DevicePublicKeys} from './deviceKeys';
import type {OlmBundle} from './olmDm';

// Stored inside the existing encrypted room. The account public key is the
// fingerprint input; never infer it from an unverified current directory alone.
export type PeerTrust = {
  version:1; owner:string; ownerKey:string; peer:string; key:string;
  source:'manual'|'legacy-signature'|'legacy-pin'|'sibling'|'release'|'qr';
  roster?:{revision:number; devices:string};
};

export function peerTrust(owner:DevicePublicKeys,peer:DevicePublicKeys,source:PeerTrust['source']):PeerTrust {
  return {version:1,owner:owner.uid,ownerKey:owner.accountSigningPublicKey,
    peer:peer.uid,key:peer.accountSigningPublicKey,source};
}
export function matchesTrust(saved:PeerTrust,owner:DevicePublicKeys,peer:DevicePublicKeys){
  return saved.version===1 && saved.owner===owner.uid && saved.ownerKey===owner.accountSigningPublicKey
    && saved.peer===peer.uid && saved.key===peer.accountSigningPublicKey;
}
export type LegacyPin={peerSignature:string;trust?:PeerTrust};

// The caller verifies the complete bundle and UID before comparing a stored signature.
export function singleStatus(previous:LegacyPin|undefined,owner:DevicePublicKeys,bundle:OlmBundle) {
  if(!previous) return 'new';
  if(previous.peerSignature!==bundle.signature ||
    (previous.trust && !matchesTrust(previous.trust,owner,bundle.device))) return 'changed';
  return 'confirmed';
}

export function legacySignature(value:string){
  return /^[A-Za-z0-9+/]{86}==$/.test(value);
}

export async function migrateTrust(previous:LegacyPin|undefined,owner:DevicePublicKeys,peer:DevicePublicKeys,
  readVerified:()=>Promise<OlmBundle|null>) {
  if(!previous) return undefined;
  if(previous.trust) return previous.trust;
  if(!legacySignature(previous.peerSignature)) return undefined;
  const old=await readVerified();
  if(!old || old.device.uid!==peer.uid || old.signature!==previous.peerSignature) return undefined;
  return peerTrust(owner,old.device,'legacy-signature');
}

// Compare only after verifying all device certificates and signatures.
// Prekey refreshes may change bundle signatures without changing membership.
export function rosterStamp(revision:number,bundles:OlmBundle[]) {
  return {revision,devices:JSON.stringify(bundles.map(({device:d})=>
    [d.deviceId,d.deviceSigningPublicKey,d.agreementPublicKey]).sort((a,b)=>a[0]<b[0]?-1:1))};
}
export function checkRoster(saved:PeerTrust|undefined,next:NonNullable<PeerTrust['roster']>) {
  const prior=saved?.roster;
  if(prior && (prior.revision>next.revision ||
    (prior.revision===next.revision && prior.devices!==next.devices))) throw new Error('Inconsistent device list');
}
