import { createDeviceVault, deviceKeysEqual, unlockDeviceVault, type AccountMaterial, type DevicePublicKeys } from './deviceKeys';
import type { DeviceVaultStore } from './deviceStore';
import { createGeneratedDeviceVault, openGeneratedDeviceSecret } from './generatedDeviceVault';

export async function stageDeviceVault(
  namespace: string, uid: string, store: DeviceVaultStore, material: AccountMaterial,
  passphrase: string | undefined, alreadyRegistered: (deviceId: string) => boolean,
  revokedKeys?: DevicePublicKeys,
) {
  let vault = await store.read(uid);
  // The caller has authenticated the QR grant or recovery material against the live account.
  const losingCandidate = vault?.uid === uid && vault.firstRegistrationPending && vault.localUnlock
    && !vault.registered && !alreadyRegistered(vault.publicKeys.deviceId)
    && vault.publicKeys.accountSigningPublicKey !== material.publicKey;
  const replacingRevoked = vault?.registered && revokedKeys && deviceKeysEqual(vault.publicKeys, revokedKeys);
  if (!vault || losingCandidate || replacingRevoked) {
    const fresh = passphrase === undefined
      ? await createGeneratedDeviceVault(namespace, uid, material)
      : await createDeviceVault(uid, passphrase, material);
    if (vault && replacingRevoked) {
      if (!store.replaceRevoked) throw new Error('Cannot replace revoked device');
      await store.replaceRevoked(vault, fresh);
    } else if (vault) {
      if (!store.replacePendingFirst) throw new Error('Cannot replace pending device');
      await store.replacePendingFirst(vault, fresh);
    } else await store.add(fresh);
    vault = await store.read(uid);
    if (vault?.publicKeys.deviceId !== fresh.publicKeys.deviceId) throw new Error('New device vault unavailable');
  }
  if (vault.uid !== uid || vault.registered || alreadyRegistered(vault.publicKeys.deviceId)
    || vault.publicKeys.accountSigningPublicKey !== material.publicKey) throw new Error('Use a new device');
  const secret = vault.localUnlock ? await openGeneratedDeviceSecret(namespace, vault) : passphrase;
  if (secret === undefined) throw new Error('Existing candidate requires its passphrase');
  const keys = await unlockDeviceVault(vault, secret);
  return { vault, secret, keys };
}
