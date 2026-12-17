import {openDeviceVaultStore} from './deviceStore';
import {createGeneratedDeviceVault,openGeneratedDeviceSecret} from './generatedDeviceVault';
import {unlockDeviceVault} from './deviceKeys';
import {inviteTag} from './invitation';

declare const __COVO_NAMESPACE__:string;

export async function prepareRegistrationDevice(uid:string){
  const namespace=__COVO_NAMESPACE__;
  const store=openDeviceVaultStore(namespace);
  return navigator.locks.request('covo-invitation-vault:'+uid,async()=>{
    let vault=await store.read(uid);
    if(!vault){
      await store.add({...await createGeneratedDeviceVault(namespace,uid),firstRegistrationPending:true});
      vault=await store.read(uid);
    }
    if(!vault || vault.uid!==uid || vault.registered || !vault.localUnlock)throw Error('Invitation device unavailable');
    await unlockDeviceVault(vault,await openGeneratedDeviceSecret(namespace,vault));
    return vault.publicKeys;
  });
}

export async function prepareInvitation(uid:string,email:string,id:string,secret:string){
  const keys=await prepareRegistrationDevice(uid);
  const tag=await inviteTag(secret,JSON.stringify([location.origin,__COVO_NAMESPACE__]),id,email,keys);
  return {id,tag,keys};
}
