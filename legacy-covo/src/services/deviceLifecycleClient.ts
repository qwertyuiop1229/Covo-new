import {discardUnlock,hasLoginProof} from '../sessionAdmission';
import { deleteApp, getApp, getApps, initializeApp } from 'firebase/app';
import { initializeAuth, inMemoryPersistence, onAuthStateChanged, signInWithCustomToken, signOut, type User } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { auth, db, firebaseConfig } from '../firebase';
import { signAction, usesLegacyDmSession, type DeviceLifecycle, type PairRequest, type PairApproval, type SignedAction } from '../crypto/deviceLifecycle';
import { encode, unlockDeviceVault, type DeviceVault, type UnlockedDeviceKeys } from '../crypto/deviceKeys';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import { readChatLock } from '../security/chatLock';
import { fetchWithWorkerDiagnostics } from '../security/diagnostics';
import { clearEncryptedStoreKeys } from '../crypto/encryptedStore';
import { withRequestDeadline } from './requestDeadline';

const configuredEndpoint = import.meta.env.VITE_COVO_SECURITY_API_URL;
export const lifecycleConfigured = Boolean(configuredEndpoint);

class DeviceOperationError extends Error {
  constructor(readonly status: number) { super('Device operation denied'); }
}

export function securityEndpoint(route = 'lifecycle') {
  const url = new URL(configuredEndpoint || '/', window.location.origin);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Secure security API URL required');
  }
  return url.href.replace(/\/+$/, '') + '/security/v1/' + route;
}

export function createLifecycleClient(user: User) {
  async function call(action?: SignedAction, signal?:AbortSignal): Promise<{ state: DeviceLifecycle; token?: string; linked?:boolean; historyHeads?: { head:string|null;legacy:string|null } }> {
    if (!lifecycleConfigured) throw new Error('Device security unavailable');
    assertChatSession(user);
    const bearer = await user.getIdToken();
    assertChatSession(user);
    const response = await fetchWithWorkerDiagnostics(securityEndpoint(), {
      signal, method: action ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + bearer, ...(action && { 'Content-Type': 'application/json' }) },
      body: action ? JSON.stringify(action) : undefined,
      cache: 'no-store', credentials: 'omit', redirect: 'error',
    });
    if (!response.ok) throw new DeviceOperationError(response.status);
    return response.json();
  }
  function pair(pairing: 'start' | 'lookup' | 'approve' | 'finish', data: PairRequest | PairApproval | string): Promise<{
    request?: PairRequest; approval?: PairApproval; state?: DeviceLifecycle;
  }> {
    return withRequestDeadline(new AbortController().signal, async signal => {
      if (!lifecycleConfigured) throw new Error('Device security unavailable');
      assertChatSession(user);
      const bearer = await user.getIdToken();
      assertChatSession(user);
      const response = await fetchWithWorkerDiagnostics(securityEndpoint(), {
        method: 'POST', signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairing, data }),
      });
      assertChatSession(user);
      if (!response.ok) throw new DeviceOperationError(response.status);
      return response.json();
    });
  }
  return { read: async (signal?:AbortSignal) => (await call(undefined,signal)).state, execute: async (action: SignedAction) => (await call(action)).state, call, pair };
}

let generatedKeys: { owner: User; device: string; verifier: string; ready: Promise<UnlockedDeviceKeys> } | undefined;
let watchingKeyOwner = false;
let lockGeneration = 0;
const loginDmRevisions = new WeakMap<User, { deviceId: string; revision: number; generation: number }>();
type CheckedRoster = { deviceId: string; state: DeviceLifecycle; checkedAt: number };
const startupRosters = new WeakMap<User, { result: Promise<CheckedRoster | undefined>; cancel: () => void }>();

export function preloadLoginDeviceRoster(user: User, namespace: string) {
  startupRosters.get(user)?.cancel();
  const controller = new AbortController();
  const generation = lockGeneration;
  const result = withRequestDeadline(controller.signal, async signal => {
    if (!lifecycleConfigured || readChatLock(user.uid)) return;
    const vault = await openDeviceVaultStore(namespace).read(user.uid);
    if (!vault?.registered || !vault.localUnlock || vault.uid !== user.uid) return;
    signal.throwIfAborted();
    assertChatSession(user, generation);
    const state = await createLifecycleClient(user).read(signal);
    const checkedAt = performance.now();
    assertChatSession(user, generation);
    return { deviceId: vault.publicKeys.deviceId, state, checkedAt };
  }).catch(() => undefined);
  const cancel = () => {
    controller.abort();
    if (startupRosters.get(user)?.result === result) startupRosters.delete(user);
  };
  startupRosters.set(user, { result, cancel });
  return cancel;
}

export async function readLoginDeviceRoster(user: User, deviceId: string, signal: AbortSignal) {
  const generation = lockGeneration;
  const prefetched = startupRosters.get(user);
  startupRosters.delete(user);
  try {
    return await withRequestDeadline(signal, async child => {
      const checked = await prefetched?.result;
      child.throwIfAborted();
      assertChatSession(user, generation);
      if (checked?.deviceId === deviceId && performance.now() - checked.checkedAt <= 5000) return checked.state;
      return createLifecycleClient(user).read(child);
    });
  } finally {
    prefetched?.cancel();
  }
}

export function rememberLoginDmRevision(user: User, deviceId: string, revision: number) {
  assertChatSession(user);
  loginDmRevisions.set(user, { deviceId, revision, generation: lockGeneration });
}

export function clearSessionDeviceKeys(user: User) {
  if (generatedKeys?.owner === user) generatedKeys = undefined;
  clearEncryptedStoreKeys();
}

export async function openSessionDeviceKeys(user: User, vault: DeviceVault, secret: string) {
  const generation = lockGeneration;
  const check = () => assertChatSession(user, generation);
  check();
  if (vault.uid !== user.uid) throw new Error('Account changed');
  if (!vault.localUnlock) {
    const keys = await unlockDeviceVault(vault, secret);
    check();
    return keys;
  }
  if (!watchingKeyOwner) {
    watchingKeyOwner = true;
    onAuthStateChanged(auth, (current) => {
      if (generatedKeys && generatedKeys.owner !== current) { generatedKeys = undefined; clearEncryptedStoreKeys(); }
    });
  }
  const bytes = new TextEncoder().encode(secret);
  const verifier = encode(await crypto.subtle.digest('SHA-256', bytes).finally(() => bytes.fill(0)));
  check();
  const device = vault.publicKeys.deviceId;
  if (generatedKeys?.owner !== user || generatedKeys.device !== device || generatedKeys.verifier !== verifier) {
    generatedKeys = { owner: user, device, verifier, ready: unlockDeviceVault(vault, secret) };
  }
  const requesting = generatedKeys;
  try {
    const keys = await requesting.ready;
    check();
    if (requesting !== generatedKeys) throw new Error('Device session changed');
    return keys;
  } catch (error) {
    if (requesting === generatedKeys) generatedKeys = undefined;
    throw error;
  }
}

let secondaryAuth: ReturnType<typeof initializeAuth> | undefined;
let primaryDeviceOwner: User | undefined;
let groupLogin: {
  user:User; deviceId:string; revision:number; generation:number; expires:number;
  app:ReturnType<typeof initializeApp>;
  result:Promise<{database:typeof db;epoch:number;deviceUser:User}>;
}|undefined;

function closeGroupLogin(){
  const previous=groupLogin;
  groupLogin=undefined;
  if(previous)void deleteApp(previous.app).catch(()=>undefined);
}
let watchingGroupOwner=false;
export function forgetGroupConnection(user: User) {
  if (groupLogin?.user === user) closeGroupLogin();
}

function assertChatSession(user: User, generation = lockGeneration) {
  if (auth.currentUser !== user || !hasLoginProof(user) || readChatLock(user.uid) || generation !== lockGeneration) {
    throw new Error('Chat session unavailable');
  }
}

export function closeChatDeviceSession(user: User) {
  startupRosters.get(user)?.cancel();
  discardUnlock(user);
  lockGeneration++;
  if(groupLogin?.user===user)closeGroupLogin();
  clearSessionDeviceKeys(user);
  if (primaryDeviceOwner === user && secondaryAuth) {
    primaryDeviceOwner = undefined;
    void signOut(secondaryAuth).catch(() => undefined);
  }
}

// Kept separate from the original chat session until per-device delivery is enabled.
export async function withLinkedDeviceSession<T>(user:User, deviceId:string, key:CryptoKey, roster:DeviceLifecycle,
    work:(database:typeof db,current:()=>boolean,sessionUser:User)=>Promise<T>) {
  const generation=lockGeneration;
  assertChatSession(user,generation);
  if(roster.devices[deviceId]?.revoked!==false) throw new Error('Device not approved');
  const action=await signAction(user.uid,deviceId,roster.revision,'linked-session',null,key);
  const {token,state}=await createLifecycleClient(user).call(action);
  assertChatSession(user,generation);
  if(!token || state.revision!==roster.revision) throw new Error('Roster changed');
  const app=initializeApp(firebaseConfig,'covo-pair-'+crypto.randomUUID());
  try {
    const session=initializeAuth(app,{persistence:inMemoryPersistence});
    const credential=await signInWithCustomToken(session,token);
    assertChatSession(user,generation);
    const current=()=>session.currentUser===credential.user && auth.currentUser===user
      && generation===lockGeneration && !readChatLock(user.uid);
    if(!current() || credential.user.uid!==user.uid) throw new Error('Account changed');
    const result=await work(getFirestore(app,firebaseConfig.firestoreDatabaseId),current,credential.user);
    assertChatSession(user,generation);
    return result;
  } finally {await deleteApp(app);}
}

export async function openActiveDmConnection(user: User, deviceId: string, signingKey?: CryptoKey, requireDeviceClaim = false, peer?:string) {
  const generation = lockGeneration;
  assertChatSession(user, generation);
  const groupSession=requireDeviceClaim && !peer;
  const warm = groupSession && groupLogin;
  if (warm && warm.user === user && warm.deviceId === deviceId && warm.generation === generation && warm.expires > Date.now()) {
    // The channel's initial MLS request independently reads live device and
    // membership state before any history is displayed or sending enabled.
    const result = await warm.result;
    assertChatSession(user, generation);
    if (groupLogin === warm) return result;
  }
  if(peer && signingKey && lifecycleConfigured){
    const client = createLifecycleClient(user);
    const route = async (revision: number) => {
      const action = await signAction(user.uid, deviceId, revision, 'dm-route', peer, signingKey);
      assertChatSession(user, generation);
      return client.call(action);
    };
    const hint = loginDmRevisions.get(user);
    let routed: Awaited<ReturnType<typeof route>> | undefined;
    let originalDevice: boolean;
    if (hint?.deviceId === deviceId && hint.generation === generation) {
      loginDmRevisions.delete(user);
      // This only supplies the signed revision. The Worker still checks the
      // current roster and both participants before opening the conversation.
      try { routed = await route(hint.revision); }
      catch (error) {
        if (!(error instanceof DeviceOperationError) || error.status !== 403) throw error;
      }
    }
    if (routed) {
      const { state } = routed;
      originalDevice = state.revision === 0 && state.activeEpoch === 0 && !state.deliveryDevices
        && state.activeDeviceId === deviceId && state.devices[deviceId]?.revoked === false;
    } else {
      const snap = await getDocFromServer(doc(db, 'deviceLifecycle', user.uid));
      assertChatSession(user, generation);
      routed = await route(snap.data()?.revision ?? 0);
      originalDevice = !snap.exists();
    }
    assertChatSession(user,generation);
    if(routed.linked && routed.token){
      const app=initializeApp(firebaseConfig,'covo-dm-'+crypto.randomUUID());
      try {
        const session=initializeAuth(app,{persistence:inMemoryPersistence});
        const credential=await signInWithCustomToken(session,routed.token);
        assertChatSession(user,generation);
        if(credential.user.uid!==user.uid) throw new Error('Account changed');
        return {database:getFirestore(app,firebaseConfig.firestoreDatabaseId),epoch:routed.state.activeEpoch??0,deviceUser:credential.user,
          linked:{close:()=>deleteApp(app),current:()=>session.currentUser===credential.user && generation===lockGeneration}};
      } catch(error){await deleteApp(app);throw error;}
    }
    if (usesLegacyDmSession(routed.state) && routed.state.activeDeviceId === deviceId) {
      return {database:db,epoch:0,deviceUser:undefined};
    }
    if(!routed.token && originalDevice) return {database:db,epoch:0,deviceUser:undefined};
    if(!routed.token) throw new Error('Device session unavailable');
    return activeLogin(user,generation,routed.token,routed.state);
  }
  const snap = await getDocFromServer(doc(db, 'deviceLifecycle', user.uid));
  assertChatSession(user, generation);
  if (!snap.exists() && !requireDeviceClaim) return { database: db, epoch: 0, deviceUser: undefined };
  const state = snap.exists() ? snap.data() as DeviceLifecycle : await createLifecycleClient(user).read();
  if (!signingKey || (state.activeDeviceId !== deviceId && !groupSession) || state.devices[deviceId]?.revoked !== false) {
    clearSessionDeviceKeys(user);
    throw new Error(state.devices[deviceId]?.revoked === false ? 'Inactive device' : 'Revoked device');
  }
  if(groupSession){
    if(!watchingGroupOwner){
      watchingGroupOwner=true;
      onAuthStateChanged(auth,current=>{
        if(groupLogin && groupLogin.user!==current)closeGroupLogin();
      });
    }
    const cached=groupLogin;
    if(cached?.user===user && cached.deviceId===deviceId && cached.revision===state.revision &&
      cached.generation===generation && cached.expires>Date.now()){
      const result=await cached.result;
      assertChatSession(user,generation);
      return result;
    }
    closeGroupLogin();
    const app=initializeApp(firebaseConfig,'covo-mls-'+crypto.randomUUID());
    const result=(async()=>{
      const action=await signAction(user.uid,deviceId,state.revision,'mls-session',null,signingKey);
      const issued=await createLifecycleClient(user).call(action);
      assertChatSession(user,generation);
      if(!issued.token || !Number.isSafeInteger(issued.state.revision) || issued.state.devices[deviceId]?.revoked!==false)
        throw Error('Device session unavailable');
      const claims=initializeAuth(app,{persistence:inMemoryPersistence});
      const credential=await signInWithCustomToken(claims,issued.token);
      assertChatSession(user,generation);
      if(groupLogin?.app!==app || credential.user.uid!==user.uid)throw Error('Device session changed');
      groupLogin.revision=issued.state.revision;
      return {database:getFirestore(app,firebaseConfig.firestoreDatabaseId),epoch:issued.state.activeEpoch??0,deviceUser:credential.user};
    })();
    groupLogin={user,deviceId,revision:state.revision,generation,app,result,expires:Date.now()+300000};
    try{return await result;}
    catch(error){if(groupLogin?.app===app)closeGroupLogin();throw error;}
  }
  const action = await signAction(user.uid, deviceId, state.revision, 'session', null, signingKey);
  const result = await createLifecycleClient(user).call(action);
  assertChatSession(user, generation);
  if (!result.token) throw new Error('Device session unavailable');
  return activeLogin(user,generation,result.token,state);
}
async function activeLogin(user:User,generation:number,token:string,state:DeviceLifecycle){
  const name = 'covo-active-device';
  const app = getApps().some((entry) => entry.name === name) ? getApp(name) : initializeApp(firebaseConfig, name);
  if (!secondaryAuth) {
    secondaryAuth = initializeAuth(app, { persistence: inMemoryPersistence });
    onAuthStateChanged(auth, (current) => {
      if (primaryDeviceOwner && primaryDeviceOwner !== current) {
        primaryDeviceOwner = undefined;
        void signOut(secondaryAuth!).catch(() => undefined);
      }
    });
  }
  const credential = await signInWithCustomToken(secondaryAuth, token);
  if (auth.currentUser !== user || readChatLock(user.uid) || generation !== lockGeneration) {
    if (secondaryAuth.currentUser === credential.user) await signOut(secondaryAuth);
    throw new Error('Session changed');
  }
  primaryDeviceOwner = user;
  return { database: getFirestore(app, firebaseConfig.firestoreDatabaseId), epoch: state.activeEpoch ?? 0, deviceUser: credential.user };
}
