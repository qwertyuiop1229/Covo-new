import type { SecurityStore, SecurityTransaction } from './store';
import { requireServiceAccess } from './serviceOperations';
import { deviceKeysEqual, verifyDevicePublicKeys, isDeviceId, type DevicePublicKeys } from '../../../src/crypto/deviceKeys';
import { pairingCode, validatePairRequest, verifyAction, type DeviceLifecycle, type RecoveryBackup, type SignedAction, type PairRequest, type PairApproval } from '../../../src/crypto/deviceLifecycle';
import { verifyOlmBundle, type OlmBundle } from '../../../src/crypto/olmDm';

export class LifecycleRejected extends Error {}

function requireValid(value: unknown): asserts value {
  if (!value) throw new LifecycleRejected('Invalid, expired, or unauthorized device operation');
}
function hasFields(value: unknown, names: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === names.length && names.every((name) => Object.hasOwn(value, name));
}
const uuid = /^[0-9a-f-]{36}$/;
const b64url = /^[A-Za-z0-9_-]+$/;
function encoded(value: unknown, min: number, max = min) {
  return typeof value === 'string' && value.length >= min && value.length <= max && b64url.test(value);
}
function validSeal(value: unknown, passphrase: boolean) {
  return hasFields(value, passphrase ? ['iv', 'ciphertext', 'salt'] : ['iv', 'ciphertext'])
    && encoded(value.iv, 16) && encoded(value.ciphertext, 128, 4096)
    && (!passphrase || encoded(value.salt, 22));
}
function validBackup(value: unknown): value is RecoveryBackup {
  return hasFields(value, ['version', 'id', 'proofPublicKey', 'code', 'passphrase']) && value.version === 1
    && typeof value.id === 'string' && uuid.test(value.id) && encoded(value.proofPublicKey, 122)
    && validSeal(value.code, false) && validSeal(value.passphrase, true);
}
function isAction(value: unknown): value is SignedAction {
  return hasFields(value, ['uid', 'deviceId', 'revision', 'operation', 'payload', 'expires', 'signature'])
    && typeof value.uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.uid)
    && isDeviceId(value.deviceId) && typeof value.operation === 'string' && encoded(value.signature, 86)
    && Number.isSafeInteger(value.revision) && Number.isSafeInteger(value.expires);
}

export function createLifecycleService(db: SecurityStore, mintToken: (uid: string, deviceId: string, roster?: number) => Promise<string>, persistOriginalMlsDevice = false) {
  const stateRef = (uid: string) => 'deviceLifecycle/' + uid;
  const pairingRef = (uid: string) => stateRef(uid) + '/pairing/current';

  async function readState(txn: SecurityTransaction, uid: string): Promise<{ state: DeviceLifecycle; stored: boolean }> {
    const existing = await txn.read(stateRef(uid));
    if (existing) return { state: existing as unknown as DeviceLifecycle, stored: true };
    const identityPath = 'cryptoIdentities/' + uid;
    const identity = await txn.read(identityPath);
    requireValid(identity?.uid === uid && isDeviceId(identity.firstDeviceId));
    const device = await txn.read(identityPath + '/devices/' + identity.firstDeviceId);
    requireValid(device?.uid === uid && device.deviceId === identity.firstDeviceId);
    const keys: DevicePublicKeys = {
      version: 1, uid, deviceId: identity.firstDeviceId, accountSigningPublicKey: identity.accountSigningPublicKey,
      deviceSigningPublicKey: device.deviceSigningPublicKey, agreementPublicKey: device.agreementPublicKey,
      accountSignature: device.accountSignature, deviceSignature: device.deviceSignature,
    };
    requireValid(await verifyDevicePublicKeys(keys));
    return { stored: false, state: { revision: 0, activeEpoch: 0, activeDeviceId: keys.deviceId,
      accountPublicKey: keys.accountSigningPublicKey, devices: { [keys.deviceId]: { keys, revoked: false } }, backup: null } };
  }

  async function validDevice(value: unknown, uid: string, publicKey: string): Promise<DevicePublicKeys> {
    requireValid(hasFields(value, ['version', 'uid', 'deviceId', 'accountSigningPublicKey', 'accountSignature',
      'deviceSigningPublicKey', 'deviceSignature', 'agreementPublicKey']));
    const device = value as unknown as DevicePublicKeys;
    requireValid(device.uid === uid && device.accountSigningPublicKey === publicKey && await verifyDevicePublicKeys(device));
    return device;
  }

  async function activate(txn: SecurityTransaction, state: DeviceLifecycle, device: DevicePublicKeys, value: unknown) {
    requireValid(hasFields(value, ['version', 'identity', 'prekeys', 'signature', 'device']));
    const bundle = value as unknown as OlmBundle;
    await validDevice(bundle.device, device.uid, state.accountPublicKey);
    requireValid(bundle.device.deviceId === device.deviceId && bundle.device.deviceSigningPublicKey === device.deviceSigningPublicKey);
    try { await verifyOlmBundle(bundle, device.uid); } catch { throw new LifecycleRejected('Invalid DM keys'); }
    const ref = 'olmBundles/' + device.uid;
    const previous = await txn.read(ref);
    requireValid(previous?.signature !== bundle.signature);
    if (previous) txn.set(stateRef(device.uid) + '/previousBundles/' + state.revision, previous);
    const { version, identity, prekeys, signature } = bundle;
    txn.set(ref, { version, identity, prekeys, signature, device, epoch: state.revision + 1, createdAt: new Date() });
    state.activeDeviceId = device.deviceId;
    state.activeEpoch = state.revision + 1;
  }

  return {
    read: (uid: string) => db.transaction(async (txn) => (await readState(txn, uid)).state),
    async pair(uid: string, value: unknown) {
      requireValid(hasFields(value, ['pairing', 'data']));
      const path = pairingRef(uid);
      return db.transaction(async txn => {
        const entry = await txn.read(path);
        if (value.pairing === 'start') {
          requireValid(hasFields(value.data, ['version', 'uid', 'id', 'expires', 'recipientKey', 'claimKey']));
          const request = value.data as unknown as PairRequest;
          try { validatePairRequest(request, uid); } catch { throw new LifecycleRejected(); }
          const { state } = await readState(txn, uid);
          requireValid(Object.values(state.devices).filter(device => !device.revoked).length === 1);
          const requestJson = JSON.stringify(request);
          if (entry && entry.expires > Date.now()) {
            requireValid(entry.requestJson === requestJson);
          } else {
            txn.set(path, { requestJson, id: request.id, expires: request.expires, code: await pairingCode(request) });
          }
          return {};
        }
        requireValid(entry && entry.expires > Date.now());
        if (value.pairing === 'lookup') {
          requireValid(typeof value.data === 'string' && /^[0-9A-F]{12}$/.test(value.data) && entry.code === value.data);
          return { request: JSON.parse(entry.requestJson) as PairRequest };
        }
        if (value.pairing === 'finish') {
          requireValid(entry.id === value.data);
          if (!entry.approvalJson) return {};
          const { state } = await readState(txn, uid);
          const approval = JSON.parse(entry.approvalJson) as PairApproval;
          requireValid(state.revision === approval.grant.revision && state.devices[approval.grant.deviceId]?.revoked === false);
          return { approval, state };
        }
        requireValid(value.pairing === 'approve' && hasFields(value.data, ['grant', 'encapsulation', 'ciphertext'])
          && isAction(value.data.grant) && encoded(value.data.encapsulation, 87) && encoded(value.data.ciphertext, 64, 4096));
        const grant = value.data.grant;
        const { state } = await readState(txn, uid);
        const approver = state.devices[grant.deviceId];
        requireValid(grant.uid === uid && grant.operation === 'grant' && grant.expires === entry.expires &&
          grant.revision === state.revision && JSON.stringify(grant.payload) === entry.requestJson &&
          approver && !approver.revoked && await verifyAction(grant, approver.keys.deviceSigningPublicKey));
        if (!entry.approvalJson) txn.set(path, { ...entry, approvalJson: JSON.stringify(value.data) });
        return {};
      });
    },
    async execute(uid: string, request: unknown, loginAt?: number) {
      requireValid(isAction(request) && request.uid === uid);
      const result = await db.transaction(async (txn) => {
        const { state, stored } = await readState(txn, uid);
        requireValid(state.revision === request.revision);
        const current = state.devices[request.deviceId];
        const body = request.payload;
        if (request.operation === 'add' || request.operation === 'add-with-backup') {
          requireValid(Object.values(state.devices).filter(d => !d.revoked).length === 1);
        }
        if (request.operation === 'add-with-backup' || request.operation === 'replace-with-backup') {
          const now = Math.floor(Date.now()/1000);
          requireValid(typeof loginAt === 'number' && Number.isSafeInteger(loginAt)
            && loginAt <= now + 5 && loginAt >= now - 120 && !current && Object.keys(state.devices).length < 64);
          const replacing = request.operation === 'replace-with-backup';
          const replacesActive = replacing && (body as {target?:unknown} | null)?.target === state.activeDeviceId;
          const fields = ['device', 'backupId', 'claim'];
          if (replacing) fields.push('target');
          if (replacesActive) fields.push('bundle');
          requireValid(state.backup && hasFields(body, fields)
            && body.backupId === state.backup.id && isAction(body.claim)
            && await verifyAction(request,state.backup.proofPublicKey));
          const device = await validDevice(body.device,uid,state.accountPublicKey);
          const claim = body.claim;
          requireValid(device.deviceId === request.deviceId && claim.uid === uid && claim.deviceId === request.deviceId
            && claim.operation === 'claim-backup' && claim.payload === body.backupId && claim.revision === state.revision
            && await verifyAction(claim,device.deviceSigningPublicKey));
          if (replacing) {
            requireValid(typeof body.target === 'string' && Object.hasOwn(state.devices, body.target)
              && Object.values(state.devices).filter(entry => !entry.revoked).length <= 2);
            const replaced = state.devices[body.target];
            requireValid(!replaced.revoked);
            if (replacesActive) await activate(txn, state, device, body.bundle);
            replaced.revoked = true;
            replaced.revokedAt = Date.now();
          }
          state.devices[device.deviceId] = {keys:device,revoked:false};
        } else if (request.operation === 'restart') {
          const now = Math.floor(Date.now() / 1000);
          requireValid(typeof loginAt === 'number' && Number.isSafeInteger(loginAt)
            && loginAt <= now + 5 && loginAt >= now - 120 && loginAt > (state.lastRestartAuth ?? 0));
          requireValid(state.backup === null && !current && Object.keys(state.devices).length < 64
            && hasFields(body, ['device','bundle','previousKey']) && body.previousKey === state.accountPublicKey);
          const nextKey = (body.device as DevicePublicKeys | null)?.accountSigningPublicKey;
          requireValid(encoded(nextKey, 122) && nextKey !== state.accountPublicKey
            && Object.values(state.devices).every(entry => entry.keys.accountSigningPublicKey !== nextKey));
          const device = await validDevice(body.device, uid, nextKey!);
          requireValid(device.deviceId === request.deviceId && await verifyAction(request, device.deviceSigningPublicKey));
          state.accountPublicKey = device.accountSigningPublicKey;
          await activate(txn, state, device, body.bundle);
          for (const entry of Object.values(state.devices)) if (!entry.revoked) { entry.revoked = true; entry.revokedAt = Date.now(); }
          state.devices[device.deviceId] = { keys: device, revoked: false };
          state.lastRestartAuth = loginAt;
          // Keep the public directory and active device in the same atomic commit.
          const { version, deviceId, accountSigningPublicKey, ...fields } = device;
          const createdAt = new Date();
          const path = 'cryptoIdentities/' + uid;
          txn.set(path, {version, uid, firstDeviceId:deviceId, accountSigningPublicKey, createdAt});
          txn.create(path + '/devices/' + deviceId, {version, deviceId, ...fields, createdAt});
        } else if (request.operation === 'add') {
          requireValid(hasFields(body, ['device', 'grant', 'claim']) && isAction(body.grant) && isAction(body.claim));
          const device = await validDevice(body.device, uid, state.accountPublicKey);
          const grant = body.grant;
          const approver = state.devices[grant.deviceId];
          requireValid(approver && !approver.revoked && grant.uid === uid && grant.operation === 'grant'
            && grant.revision === state.revision && device.deviceId === request.deviceId && !current
            && Object.keys(state.devices).length < 64 && await verifyAction(grant, approver.keys.deviceSigningPublicKey)
            && await verifyAction(request, device.deviceSigningPublicKey));
          const pair = grant.payload as PairRequest;
          try { validatePairRequest(pair, uid); } catch { throw new LifecycleRejected('Invalid QR approval'); }
          const claim = body.claim;
          requireValid(grant.expires === pair.expires && claim.uid === uid && claim.revision === state.revision
            && claim.deviceId === device.deviceId && (claim.operation === 'pair-device' || claim.operation === 'pair-device-relay') && claim.payload === pair.id
            && await verifyAction(claim, pair.claimKey));
          if (claim.operation === 'pair-device-relay') {
            const relay = await txn.read(pairingRef(uid));
            requireValid(relay?.id === pair.id && relay.expires === pair.expires && relay.approvalJson &&
              JSON.stringify((JSON.parse(relay.approvalJson) as PairApproval).grant) === JSON.stringify(grant));
            txn.delete(pairingRef(uid));
          }
          state.devices[device.deviceId] = { keys: device, revoked: false };
        } else if (request.operation === 'recover') {
          requireValid(hasFields(body, ['device', 'bundle', 'backupId', 'replacementBackup']) && state.backup
            && state.backup.id === body.backupId && validBackup(body.replacementBackup)
            && body.replacementBackup.id !== state.backup.id && await verifyAction(request, state.backup.proofPublicKey));
          const device = await validDevice(body.device, uid, state.accountPublicKey);
          requireValid(!current && device.deviceId === request.deviceId && Object.keys(state.devices).length < 64);
          await activate(txn, state, device, body.bundle);
          for (const entry of Object.values(state.devices)) if (!entry.revoked) { entry.revoked = true; entry.revokedAt = Date.now(); }
          state.devices[device.deviceId] = { keys: device, revoked: false };
          state.backup = body.replacementBackup;
        } else {
          requireValid(current && !current.revoked && await verifyAction(request, current.keys.deviceSigningPublicKey));
          switch (request.operation) {
            case 'prepare-linked': {
              // Publish once, without changing the roster or disturbing live sessions.
              requireValid(hasFields(body,['version','identity','prekeys','signature','device']));
              const bundle=body as unknown as OlmBundle;
              const device=await validDevice(bundle.device,uid,state.accountPublicKey);
              requireValid(deviceKeysEqual(device,current.keys) && typeof bundle.prekeys==='string' && bundle.prekeys.length<2048);
              try {await verifyOlmBundle(bundle,uid);} catch {throw new LifecycleRejected('Invalid DM keys');}
              const path=stateRef(uid)+'/linkedKeys/'+request.deviceId;
              const previous=await txn.read(path);
              if(previous) requireValid(previous.bundle.signature===bundle.signature);
              else txn.create(path,{bundle,claims:[]});
              return {state,session:false};
            }
            case 'history-access': {
              requireValid(hasFields(body, ['peer','peerKey','linked']) && typeof body.peer === 'string'
                && /^[A-Za-z0-9_-]{1,128}$/.test(body.peer) && body.peer !== uid
                && typeof body.linked === 'boolean' && encoded(body.peerKey, 122));
              requireValid(body.linked ? state.deliveryDevices?.includes(request.deviceId) : state.activeDeviceId === request.deviceId);
              const peer = body.peer;
              const path = 'dmThreads/' + [uid, peer].sort().join('__');
              const [thread, blocked, reverse, settings, peerRoster] = await Promise.all([
                txn.read(path),
                txn.read('users_private/' + uid + '/blocked/' + peer),
                txn.read('users_private/' + peer + '/blocked/' + uid),
                txn.read('registrationSettings/current'),
                txn.read(stateRef(peer)),
              ]);
              requireValid(!blocked && !reverse && thread?.participantIds?.length === 2
                && thread.participantIds.includes(uid) && thread.participantIds.includes(peer)
                && Boolean(thread.linkedDelivery) === body.linked);
              requireServiceAccess(settings, uid, 'dm');
              requireServiceAccess(settings, peer, 'dm');
              const peerKey = peerRoster?.accountPublicKey ?? (await txn.read('cryptoIdentities/' + peer))?.accountSigningPublicKey;
              requireValid(peerKey === body.peerKey && txn.latestDmMessageId);
              const stream = body.linked ? 'linkedMessages' : 'encryptedMessages';
              const [head, legacy] = await Promise.all([
                txn.latestDmMessageId(path + '/' + stream),
                body.linked ? txn.latestDmMessageId(path + '/encryptedMessages') : null,
              ]);
              return { state, session:false, historyHeads:{head,legacy} };
            }
            case 'dm-route': {
              requireValid(typeof body==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(body) && body!==uid);
              const thread=await txn.read('dmThreads/'+[uid,body].sort().join('__'));
              requireValid(thread?.participantIds?.length===2 && thread.participantIds.includes(uid) && thread.participantIds.includes(body));
              const other=await txn.read(stateRef(body));
              const ids=Object.keys(state.devices).filter(id=>!state.devices[id].revoked).sort();
              const peerCount=other ? Object.values((other as unknown as DeviceLifecycle).devices).filter(d=>!d.revoked).length : 1;
              if(ids.length===1 && peerCount===1 && !thread.linkedDelivery)
                return {state,session:state.revision!==0 || !!state.deliveryDevices};
              requireValid(ids.length<=2 && peerCount>0 && peerCount<=2);
              if(!thread.linkedDelivery) txn.set('dmThreads/'+[uid,body].sort().join('__'),{...thread,linkedDelivery:true});
              if(!state.deliveryDevices) {
                state.deliveryDevices=ids;
                txn.set(stateRef(uid),state);
              }
              return {state,session:true,roster:state.revision};
            }
            case 'linked-session':
              requireValid(body === null && Object.values(state.devices).filter(d => !d.revoked).length === 2);
              return { state, session: true, roster: state.revision };
            case 'mls-session': {
              requireValid(body===null);
              const ids=state.deliveryDevices ?? Object.keys(state.devices).filter(id=>!state.devices[id].revoked).sort();
              requireValid(ids.length<=2 && ids.includes(request.deviceId));
              if (!state.deliveryDevices && ids.length===2) {
                state.deliveryDevices=ids;
                txn.set(stateRef(uid),state);
              } else if (persistOriginalMlsDevice && !stored) {
                // The signed MLS session has verified the original device.
                // Persist that record once, leaving the legacy DM epoch intact.
                state.deliveryDevices = ids;
                state.mlsOriginalDevice = true;
                txn.create(stateRef(uid),state);
              }
              return {state,session:true};
            }
            case 'session':
              requireValid(state.activeDeviceId === request.deviceId && body === null);
              return { state, session: true };
            case 'backup':
              requireValid(validBackup(body));
              state.backup = body;
              break;
            case 'activate':
              requireValid(request.deviceId !== state.activeDeviceId);
              await activate(txn, state, current.keys, body);
              break;
            case 'revoke': {
              requireValid(body && typeof body === 'object' && 'target' in body && isDeviceId(body.target)
                && body.target !== request.deviceId && state.devices[body.target] && !state.devices[body.target].revoked);
              if (body.target === state.activeDeviceId) {
                requireValid(hasFields(body, ['target', 'bundle']));
                await activate(txn, state, current.keys, (body as Record<string, unknown>).bundle);
              } else requireValid(hasFields(body, ['target']));
              state.devices[body.target as string].revoked = true;
              state.devices[body.target as string].revokedAt = Date.now();
              break;
            }
            default:
              throw new LifecycleRejected('Unknown operation');
          }
        }
        if (['restart','recover','revoke','replace-with-backup'].includes(request.operation)) txn.delete(stateRef(uid)+'/historyTransfer/current');
        state.deliveryDevices = Object.keys(state.devices).filter(id=>!state.devices[id].revoked).sort();
        delete state.mlsOriginalDevice;
        state.revision++;
        txn.set(stateRef(uid), state);
        return { state, session: false };
      });
      return { state: result.state, ...(result.historyHeads && {historyHeads:result.historyHeads}), ...(result.roster!==undefined && {linked:true}), ...(result.session ? { token: await mintToken(uid, request.deviceId, result.roster) } : {}) };
    },
  };
}
