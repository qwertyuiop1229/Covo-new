import { openBrowserSecret, sealBrowserSecret } from './browserSecret';
import { createDeviceVault, encode, type AccountMaterial, type DeviceVault } from './deviceKeys';

function browserContext(namespace: string, vault: DeviceVault) {
  return ['Covo generated device v1', namespace, vault.uid, vault.publicKeys.deviceId];
}

export async function createGeneratedDeviceVault(namespace: string, uid: string, material?: AccountMaterial): Promise<DeviceVault> {
  const random = crypto.getRandomValues(new Uint8Array(32));
  const secret = encode(random.buffer);
  random.fill(0);
  const vault = await createDeviceVault(uid, secret, material);
  const localUnlock = await sealBrowserSecret(secret, browserContext(namespace, vault));
  return { ...vault, localUnlock };
}

export async function openGeneratedDeviceSecret(namespace: string, vault: DeviceVault) {
  if (!vault.localUnlock) throw new Error('Browser-generated key unavailable');
  return openBrowserSecret(vault.localUnlock, browserContext(namespace, vault));
}
