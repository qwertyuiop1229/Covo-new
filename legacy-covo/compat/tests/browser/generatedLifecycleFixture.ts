import type { User } from 'firebase/auth';
import { verifyAction, type DeviceLifecycle, type PairApproval, type PairRequest, type SignedAction } from '../../../../src/crypto/deviceLifecycle';
import { openDeviceVaultStore } from '../../../../src/crypto/deviceStore';
import { createDeviceVault, decode, encode, exportAccountMaterial, type DevicePublicKeys } from '../../../../src/crypto/deviceKeys';
import { createRecoveryBackup, type RecoveryBackup } from '../../../../src/crypto/deviceLifecycle';

export const firebaseConfig = { projectId: 'browser-test', firestoreDatabaseId: '(default)' };
export const vaultNamespace = 'browser-test-(default)';
export const managedUser = {
  uid: 'browser-generated-device', email:'test@example.invalid', emailVerified: true, providerData: [{ providerId: location.search.includes('password') ? 'password' : 'google.com' }],
} as User;
export const db = {};
export const googleProvider = {};
let authStateChanged: ((user: User | null) => void) | undefined;
export const auth = {
  currentUser: managedUser as User | null,
  onAuthStateChanged(callback: (user: User | null) => void) {
    authStateChanged = callback;
    return () => { authStateChanged = undefined; };
  },
};
export function setTestAccount(user: User | null) {
  auth.currentUser = user;
  authStateChanged?.(user);
}

let cancelConfirmation = true;
export async function reauthenticateWithPopup() {
  if (cancelConfirmation) {
    cancelConfirmation = false;
    throw new Error('User cancelled confirmation');
  }
}
export async function reauthenticateWithCredential(user:User,credential:string) {
  if (credential!=='example test only' || user !== managedUser) throw new Error('Wrong credential');
}
export const EmailAuthProvider = { credential: (_email:string, password:string) => password };

let saved: DeviceLifecycle['backup'] = null;
const remoteRecoveryState = 'test-only-remote-recovery-state';
const oldVaults = openDeviceVaultStore(vaultNamespace + '-old-test-profile');
const oldPassphrase = 'a test passphrase for the previous device';
let loseRecoveryRead = false;
export async function newRecoveryFixture() {
  const vault = await createDeviceVault(managedUser.uid, oldPassphrase);
  await oldVaults.add(vault);
  const material = await exportAccountMaterial(vault, oldPassphrase);
  const recovery = await createRecoveryBackup(managedUser.uid, material, 'a separate fixture recovery passphrase');
  const keys = vault.publicKeys;
  const state: DeviceLifecycle = { activeDeviceId: keys.deviceId, activeEpoch: 0, revision: 0,
    accountPublicKey: keys.accountSigningPublicKey, devices: { [keys.deviceId]: { keys, revoked: false } }, backup: recovery.backup };
  sessionStorage.setItem(remoteRecoveryState, JSON.stringify(state));
  sessionStorage.setItem('directory-'+managedUser.uid,JSON.stringify(keys));
  return recovery.recoveryCode;
}

export async function previousPairingFixture() {
  const vault = (await oldVaults.read(managedUser.uid))!;
  const serialized=JSON.stringify({ ...vault, registered: true },(_key,value:unknown)=>{
    if(value instanceof Uint8Array)return { bytes:encode(value.buffer as ArrayBuffer) };
    if(value instanceof ArrayBuffer)return { buffer:encode(value) };
    return value;
  });
  return { serialized, state: sessionStorage.getItem(remoteRecoveryState)! };
}

export async function mountPreviousPairingFixture({serialized,state}:Awaited<ReturnType<typeof previousPairingFixture>>) {
  const vault=JSON.parse(serialized,(_key,value)=>{
    if(value?.bytes)return decode(value.bytes);
    if(value?.buffer)return decode(value.buffer).buffer;
    return value;
  });
  await openDeviceVaultStore(vaultNamespace).add(vault);
  sessionStorage.setItem(remoteRecoveryState,state);
}

export function readLoginDeviceRoster(user: User) {
  return createLifecycleClient(user).read();
}

export function createLifecycleClient(user: User) {
  async function read(): Promise<DeviceLifecycle> {
    if (loseRecoveryRead) { loseRecoveryRead = false; throw new Error('Recovery connection lost'); }
    const recovery = sessionStorage.getItem(remoteRecoveryState);
    if (recovery) return JSON.parse(recovery) as DeviceLifecycle;
    const device = await openDeviceVaultStore(vaultNamespace).read(user.uid);
    if (!device?.registered) throw new Error('No registered device');
    const keys = device.publicKeys;
    return { activeDeviceId: keys.deviceId, activeEpoch: 0, revision: saved ? 1 : 0, accountPublicKey: keys.accountSigningPublicKey,
      devices: { [keys.deviceId]: { keys, revoked: false } }, backup: saved };
  }
  return {
    read,
    async pair(pairing: string, data: unknown) {
      const response=await fetch('/fixture-device-pair',{method:'POST',body:JSON.stringify({pairing,data})});
      if(!response.ok) throw new Error('Fixture pairing unavailable');
      return response.json();
    },
    async execute(action: SignedAction) {
      const state = await read();
      if(action.operation==='add-with-backup' || action.operation==='replace-with-backup') {
        const {device,claim,target}=action.payload as {device:DevicePublicKeys;claim:SignedAction;target?:string};
        if (!state.backup || !await verifyAction(action,state.backup.proofPublicKey)
          || !await verifyAction(claim,device.deviceSigningPublicKey)) throw new Error('Invalid proof');
        if (target) {
          if (!state.devices[target] || state.devices[target].revoked || state.activeDeviceId === target) throw new Error('Expected a live secondary device');
          state.devices[target].revoked = true;
        }
        state.devices[device.deviceId]={keys:device,revoked:false};
        state.revision++;
        sessionStorage.setItem(remoteRecoveryState,JSON.stringify(state));
        throw new Error('lost after commit');
      }
      if (action.operation === 'restart') {
        const {device,previousKey}=action.payload as {device:DevicePublicKeys;previousKey:string};
        if (state.backup || previousKey!==state.accountPublicKey || action.revision!==state.revision || !await verifyAction(action,device.deviceSigningPublicKey)) throw new Error('invalid');
        state.devices[state.activeDeviceId].revoked=true;
        state.devices[device.deviceId]={keys:device,revoked:false};
        state.activeDeviceId=device.deviceId;
        state.accountPublicKey=device.accountSigningPublicKey;
        state.activeEpoch=++state.revision;
        sessionStorage.setItem(remoteRecoveryState,JSON.stringify(state));
        throw new Error('response lost after commit');
      }
      if (action.operation === 'add') {
        const { device, grant, claim } = action.payload as { device: DevicePublicKeys; grant: PairApproval['grant']; claim: SignedAction };
        const approver = state.devices[grant.deviceId];
        const request = grant.payload as PairRequest;
        if (!approver || approver.revoked || device.deviceId !== action.deviceId || state.devices[device.deviceId] ||
          !await verifyAction(grant, approver.keys.deviceSigningPublicKey)
          || !await verifyAction(claim, request.claimKey) || !await verifyAction(action, device.deviceSigningPublicKey)) {
          throw new Error('Invalid pairing proof');
        }
        state.devices[device.deviceId] = { keys: device, revoked: false };
        state.revision++;
        sessionStorage.setItem(remoteRecoveryState, JSON.stringify(state));
        throw new Error('Pairing response lost after commit');
      }
      if (action.operation === 'recover' && state.backup && await verifyAction(action, state.backup.proofPublicKey)) {
        const payload = action.payload as { device: DevicePublicKeys; backupId: string; replacementBackup: RecoveryBackup };
        if (payload.backupId !== state.backup.id || payload.device.accountSigningPublicKey !== state.accountPublicKey) {
          throw new Error('Recovery state changed');
        }
        for (const entry of Object.values(state.devices)) entry.revoked = true;
        state.devices[payload.device.deviceId] = { keys: payload.device, revoked: false };
        state.activeDeviceId = payload.device.deviceId;
        state.activeEpoch = ++state.revision;
        state.backup = payload.replacementBackup;
        sessionStorage.setItem(remoteRecoveryState, JSON.stringify(state));
        loseRecoveryRead = true;
        throw new Error('Response lost after commit');
      }
      const keys = state.devices[action.deviceId]?.keys;
      if (keys && (action.operation === 'activate' || action.operation === 'revoke')) {
        if (state.devices[action.deviceId].revoked || state.revision !== action.revision ||
          !await verifyAction(action, keys.deviceSigningPublicKey)) throw new Error('Device unavailable');
        if (action.operation === 'activate') {
          state.activeDeviceId = action.deviceId;
          state.activeEpoch = state.revision + 1;
        } else {
          const { target } = action.payload as { target: string };
          if (target === action.deviceId || target === state.activeDeviceId || state.devices[target].revoked) {
            throw new Error('Expected an inactive peer');
          }
          state.devices[target].revoked = true;
        }
        state.revision++;
        sessionStorage.setItem(remoteRecoveryState, JSON.stringify(state));
        return state;
      }
      if (!keys || action.operation !== 'backup' || !await verifyAction(action, keys.deviceSigningPublicKey)) {
        throw new Error('Expected a signed backup from the registered device');
      }
      saved = action.payload as DeviceLifecycle['backup'];
      if (sessionStorage.getItem('qa-backup-loss') === 'both') loseRecoveryRead = true;
      if (sessionStorage.getItem('qa-backup-loss')) throw new Error('Backup response lost');
      return read();
    },
  };
}

export function createFirestoreDeviceDirectory(_db: unknown, uid: string, current: () => boolean) {
  const id = 'directory-' + uid;
  return {
    async read() {
      if (!current()) throw new Error('Changed user');
      sessionStorage.reads = String(Number(sessionStorage.reads || 0) + 1);
      if (sessionStorage.offline) throw new Error('Offline');
      return JSON.parse(sessionStorage.getItem(id) || 'null');
    },
    async registerFirst(keys: DevicePublicKeys) {
      if (!current() || sessionStorage.getItem(id)) throw new Error('Denied');
      sessionStorage.writes = String(Number(sessionStorage.writes || 0) + 1);
      sessionStorage.setItem(id, JSON.stringify(keys));
    },
  };
}
