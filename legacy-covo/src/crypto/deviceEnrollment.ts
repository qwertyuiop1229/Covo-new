import {
  accountKeyFingerprint,
  createDeviceVault,
  deviceKeysEqual,
  unlockDeviceVault,
  verifyDevicePublicKeys,
  type DevicePublicKeys,
} from './deviceKeys';
import type { DeviceVaultStore } from './deviceStore';
import { createGeneratedDeviceVault, openGeneratedDeviceSecret } from './generatedDeviceVault';

export interface DeviceDirectory {
  read(): Promise<DevicePublicKeys | null>;
  registerFirst(keys: DevicePublicKeys): Promise<void>;
}

export type DeviceStatus =
  | { kind: 'setup' | 'recovery' | 'conflict' }
  | { kind: 'pending'; browserManaged?: boolean }
  | { kind: 'registered'; deviceId: string; fingerprint: string; browserManaged?: boolean };

export function createDeviceEnrollment(uid: string, store: DeviceVaultStore, directory: DeviceDirectory, namespace?: string) {
  async function readState() {
    const [vault, publicKeys] = await Promise.all([store.read(uid), directory.read()]);
    let kind: DeviceStatus['kind'];

    if ((vault && (vault.uid !== uid || vault.publicKeys?.uid !== uid))
      || (publicKeys && (publicKeys.uid !== uid || !await verifyDevicePublicKeys(publicKeys)))) {
      kind = 'conflict';
    } else if (!vault) {
      kind = publicKeys ? 'recovery' : 'setup';
    } else if (publicKeys) {
      kind = deviceKeysEqual(vault.publicKeys, publicKeys) ? 'registered' : 'conflict';
    } else {
      kind = vault.registered ? 'conflict' : 'pending';
    }
    return { vault, publicKeys, kind };
  }

  async function registered(publicKeys: DevicePublicKeys, browserManaged?: boolean): Promise<DeviceStatus> {
    await store.markRegistered(uid, publicKeys.deviceId);
    return {
      kind: 'registered',
      deviceId: publicKeys.deviceId,
      fingerprint: await accountKeyFingerprint(publicKeys),
      ...(browserManaged && { browserManaged }),
    };
  }

  async function register(passphrase?: string): Promise<DeviceStatus> {
    const state = await readState();
    if (state.kind === 'recovery' || state.kind === 'conflict') return { kind: state.kind };
    if (state.vault && Boolean(state.vault.localUnlock) !== (passphrase === undefined)) {
      return state.publicKeys ? registered(state.publicKeys, Boolean(state.vault.localUnlock))
        : { kind: 'pending', browserManaged: Boolean(state.vault.localUnlock) };
    }

    let vault = state.vault;
    if (!vault) {
      const newVault = passphrase === undefined
        ? await createGeneratedDeviceVault(requiredNamespace(), uid)
        : await createDeviceVault(uid, passphrase);
      // Commit the only local copy before asking Firestore to publish anything.
      await store.add(passphrase === undefined ? { ...newVault, firstRegistrationPending: true } : newVault);
      vault = await store.read(uid);
      if (!vault || !deviceKeysEqual(vault.publicKeys, newVault.publicKeys)) {
        throw new Error('Device vault unavailable');
      }
    }
    const browserManaged = Boolean(vault.localUnlock);
    const secret = passphrase ?? await openGeneratedDeviceSecret(requiredNamespace(), vault);
    await unlockDeviceVault(vault, secret);
    if (state.kind === 'registered' && state.publicKeys) return registered(state.publicKeys, browserManaged);

    try {
      await directory.registerFirst(vault.publicKeys);
    } catch {
      // A transaction can commit even if its response was lost. Reconcile by reading the server.
    }
    const published = await directory.read();
    if (!published) return browserManaged ? { kind: 'pending', browserManaged } : { kind: 'pending' };
    if (!deviceKeysEqual(vault.publicKeys, published)) return { kind: 'conflict' };
    return registered(published, browserManaged);
  }

  function requiredNamespace() {
    if (!namespace) throw new Error('Browser-managed enrollment unavailable');
    return namespace;
  }

  return {
    async inspect(): Promise<DeviceStatus> {
      const { publicKeys, kind, vault } = await readState();
      if (kind === 'registered') return publicKeys ? registered(publicKeys, Boolean(vault?.localUnlock)) : { kind: 'conflict' };
      if (kind === 'pending' && vault?.localUnlock) return { kind, browserManaged: true };
      return { kind };
    },
    register: (passphrase: string) => register(passphrase),
    registerGenerated: () => register(),

    async verifyLocal(passphrase: string): Promise<DeviceStatus> {
      const { vault, publicKeys, kind } = await readState();
      if (kind !== 'registered' || !vault || !publicKeys) {
        if (kind === 'registered') return { kind: 'conflict' };
        return { kind };
      }
      await unlockDeviceVault(vault, passphrase);
      return registered(publicKeys, Boolean(vault.localUnlock));
    },
  };
}
