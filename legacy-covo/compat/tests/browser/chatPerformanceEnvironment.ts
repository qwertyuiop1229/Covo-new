import { initializeApp } from 'firebase/app';
import type { User } from 'firebase/auth';
import { collection, connectFirestoreEmulator, getDocsFromServer, getFirestore, limit, query } from 'firebase/firestore';
import { createDeviceVault, unlockDeviceVault, type DeviceVault } from '../../../../src/crypto/deviceKeys';
import { openDeviceVaultStore } from '../../../../src/crypto/deviceStore';
import { createFirestoreDeviceDirectory } from '../../../../src/services/firestoreDeviceDirectory';
import { createOlmIdentity, openOlmStore } from '../../../../src/crypto/olmDm';
import { createOlmDmDirectory } from '../../../../src/services/firestoreOlmDm';

const params = new URLSearchParams(location.search);
const run = params.get('run');
const role = params.get('role');
const fixtureRevision = Number(params.get('fixtureRevision') ?? '2');
const firestorePort = Number(params.get('firestore'));
const apiPort = Number(params.get('api'));
if (location.hostname !== '127.0.0.1' || !run || !/^[0-9a-f]{16}$/.test(run)
  || (!role || !(params.has('crowd') ? /^[a-t]$/ : /^[ab]$/).test(role)) || !firestorePort || !apiPort) throw new Error('Use the isolated benchmark runner');

export const mode = params.get('mode') === 'mls' ? 'mls' : 'dm';
export const uid = role + run;
export const peer = (role === 'a' ? 'b' : 'a') + run;
export const serverId = 'benchmark-' + run;
export const thread = 'a' + run + '__b' + run;
export const passphrase = 'benchmark violet meadow quiet brook';
export const firebaseConfig = { projectId: 'demo-covo-perf', firestoreDatabaseId: '(default)' };
const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
connectFirestoreEmulator(db, '127.0.0.1', firestorePort, { mockUserToken: { sub: uid, email_verified: true } });
export const user = { uid, emailVerified: true, getIdToken:async()=>'login-'+params.get('credential') } as User;
export const auth = { currentUser: user };
export const lifecycleConfigured = true;
export const securityEndpoint = (path = 'lifecycle') => `http://127.0.0.1:${apiPort}/security/v1/${path}`;
export function createLifecycleClient(actor: User) {
  async function call(action?: object, signal?:AbortSignal) {
    const token = await actor.getIdToken();
    const response = await fetch(securityEndpoint(), {signal, method:action?'POST':'GET',
      headers:{Authorization:'Bearer '+token,...(action && {'Content-Type':'application/json'})},
      ...(action && {body:JSON.stringify(action)})});
    if (!response.ok) throw Error('History authorization denied');
    return response.json();
  }
  return {call,read: async (signal?:AbortSignal)=>(await call(undefined,signal)).state};
}
const namespace = firebaseConfig.projectId + '-' + firebaseConfig.firestoreDatabaseId;
let activeDatabase = db;
let deviceUser: User | undefined;

export async function provisionBenchmarkDevice() {
  const existing = mode === 'dm' ? await openDeviceVaultStore(namespace).read(uid) : undefined;
  if (existing?.registered) return existing.publicKeys.deviceId;
  const vault = await createDeviceVault(uid, passphrase,Reflect.get(window,'fixtureMaterial'));
  if(params.has('linked')){
    await openDeviceVaultStore(namespace).add({...vault,registered:true});
    if(mode==='dm') {
      Object.assign(window,{
        fixtureOldLinkedPin:async(key:string)=>{
          const {openLinkedStore}=await import('../../../../src/crypto/linkedDm');
          const store=await openLinkedStore(namespace+'-'+vault.publicKeys.deviceId,uid,passphrase);
          try {
            await store.update(async state=>{
              if(!state) throw new Error('Expected a linked DM');
              const room=state.conversations[thread];
              if(room.pin!==key || !room.trust) throw new Error('Missing expected account pin');
              delete room.trust;
              delete room.trustChecked;
              return {state:{...state},result:undefined};
            });
          }finally{store.close();}
        },
        fixturePreviousAccount:async()=>{
          const previous=await createDeviceVault(uid,passphrase);
          return (await createOlmIdentity(previous.publicKeys,(await unlockDeviceVault(previous,passphrase)).deviceSigningKey)).bundle;
        },
        fixtureOldBundle:async()=> (await createOlmIdentity(vault.publicKeys,(await unlockDeviceVault(vault,passphrase)).deviceSigningKey)).bundle,
        fixturePin:async(bundle:import('../../../../src/crypto/olmDm').OlmBundle,legacy:boolean)=>{
          const {createOlmConversation,verifyOlmBundle}=await import('../../../../src/crypto/olmDm');
          await verifyOlmBundle(bundle,peer);
          const old=await createOlmIdentity(vault.publicKeys,(await unlockDeviceVault(vault,passphrase)).deviceSigningKey);
          const archive=await openOlmStore(namespace,uid,passphrase);
          try{
            await archive.update(async()=>({state:old,result:undefined}));
            await createOlmConversation(archive,createOlmDmDirectory(db,uid,()=>true).conversation(thread,bundle),thread,bundle).confirm();
            if(legacy) await archive.update(async state=>{
              delete state!.rooms[thread].trust;
              return {state:{...state!},result:undefined};
            });
          }finally{archive.close();}
        }
      });
    }
    if(params.has('archiveFixture')){
      const material=await unlockDeviceVault(vault,passphrase);
      const old=await createOlmIdentity(vault.publicKeys,material.deviceSigningKey);
      const hidden=crypto.randomUUID(),gone=crypto.randomUUID(),pinned=crypto.randomUUID();
      const {encodeSecureMessageAction:action}=await import('../../../../src/utils/secureMessageActions');
      old.rooms[thread]={peerSignature:'fixture',sessions:{},hiddenIds:[hidden],lines:[
        {id:pinned,sender:peer,text:'legacy-received'},
        {id:gone,sender:peer,text:'legacy-retracted'},
        {id:crypto.randomUUID(),sender:peer,text:action({type:'retract',target:gone})},
        {id:crypto.randomUUID(),sender:uid,text:action({type:'pin',target:pinned,on:true})},
        {id:hidden,sender:peer,text:'legacy-hidden'}],
        waiting:[{id:crypto.randomUUID(),sender:uid,text:'legacy-waiting'}]};
      const archive=await openOlmStore(namespace,uid,passphrase);
      try{await archive.update(async()=>({state:old,result:undefined}));}finally{archive.close();}
    }
    const {exportAccountMaterial}=await import('../../../../src/crypto/deviceKeys');
    Object.assign(window,{fixtureMaterial:await exportAccountMaterial(vault,passphrase),fixturePublic:vault.publicKeys});
    activeDatabase=getFirestore(initializeApp(firebaseConfig,'fixture-linked'));
    connectFirestoreEmulator(activeDatabase,'127.0.0.1',firestorePort,{mockUserToken:{
      sub:uid,email_verified:true,covoRoster:fixtureRevision,covoDevice:vault.publicKeys.deviceId}});
    if(params.has('linked')) Reflect.set(window,'fixtureLinkedInbox',async()=>{
      try {
        await getDocsFromServer(query(collection(activeDatabase,'dmThreads',thread,'linkedMessages'),limit(40)));
        return 'ok';
      } catch (error) {
        return (error as { code?: string }).code;
      }
    });
    deviceUser={...user,getIdToken:async()=>params.get('credential')!} as User;
    return vault.publicKeys.deviceId;
  }
  await createFirestoreDeviceDirectory(db, uid, () => true).registerFirst(vault.publicKeys);
  await openDeviceVaultStore(namespace).add({ ...vault, registered: true });
  if (mode === 'mls') {
    const deviceId = vault.publicKeys.deviceId;
    activeDatabase = getFirestore(initializeApp(firebaseConfig, 'benchmark-device'));
    connectFirestoreEmulator(activeDatabase, '127.0.0.1', firestorePort, {
      mockUserToken: { sub: uid, email_verified: true, covoDevice: deviceId },
    });
    deviceUser = { ...user, getIdToken: async () => params.get('credential')! } as User;
  } else {
    const keys = await unlockDeviceVault(vault, passphrase);
    const identity = await createOlmIdentity(vault.publicKeys, keys.deviceSigningKey);
    const store = await openOlmStore(namespace, uid, passphrase);
    try { await store.update(async () => ({ state: identity, result: undefined })); }
    finally { store.close(); }
    await createOlmDmDirectory(db, uid, () => true).publish(identity.bundle);
  }
  return vault.publicKeys.deviceId;
}

export async function openActiveDmConnection(_user:User,deviceId:string,signer:CryptoKey) {
  if(params.has('linked')){
    const {signAction}=await import('../../../../src/crypto/deviceLifecycle');
    const route=await signAction(uid,deviceId,fixtureRevision,mode==='mls'?'mls-session':'dm-route',mode==='mls'?null:peer,signer);
    const result=await fetch(securityEndpoint('lifecycle'),{method:'POST',headers:{Authorization:'Bearer '+params.get('credential'),'Content-Type':'application/json'},body:JSON.stringify(route)});
    const payload=await result.json();
    if(mode==='mls' ? !payload.token : !payload.linked || payload.token!==deviceId+'-'+fixtureRevision) throw new Error('Linked route failed');
  }
  return { database: activeDatabase, epoch: 0, deviceUser,
  ...(params.has('linked') && {linked:{current:()=>true,close:async()=>{}}}) }; }
export async function materializeBenchmarkMlsDevice() {
  const vault = await openDeviceVaultStore(namespace).read(uid);
  if (!vault || !deviceUser) throw new Error('Benchmark device unavailable');
  const keys = await unlockDeviceVault(vault, passphrase);
  const { signAction } = await import('../../../../src/crypto/deviceLifecycle');
  const action = await signAction(uid, vault.publicKeys.deviceId, 0, 'mls-session', null, keys.deviceSigningKey);
  const response = await fetch(securityEndpoint('lifecycle'), {
    method: 'POST', headers: { Authorization: 'Bearer ' + params.get('credential'), 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  });
  if (!response.ok || !(await response.json()).token) throw new Error('Benchmark MLS session failed: ' + response.status);
}
export function openSessionDeviceKeys(_user: User, vault: DeviceVault, password: string) { return unlockDeviceVault(vault, password); }
export function clearSessionDeviceKeys() {}
export function forgetGroupConnection() {}

export async function createBenchmarkReplacement() {
  const vault = await openDeviceVaultStore(namespace).read(uid);
  if (!vault) throw new Error('Benchmark device missing');
  const keys = await unlockDeviceVault(vault, passphrase);
  return (await createOlmIdentity(vault.publicKeys, keys.deviceSigningKey)).bundle;
}
