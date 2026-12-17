import { Aes128Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { decode, encode, validateDevicePassphrase, type AccountMaterial, type DevicePublicKeys } from './deviceKeys';

const text = new TextEncoder();
const decoder = new TextDecoder();
const algorithm = { name: 'ECDSA', hash: 'SHA-256' };
const curve = { name: 'ECDSA', namedCurve: 'P-256' };
const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes128Gcm() });
const pairWindow = 5 * 60_000;

export interface DeviceLifecycle {
  revision: number;
  activeDeviceId: string;
  activeEpoch: number;
  deliveryDevices?: string[];
  mlsOriginalDevice?: true;
  lastRestartAuth?: number;
  accountPublicKey: string;
  devices: Record<string, { keys: DevicePublicKeys; revoked: boolean; revokedAt?: number }>;
  backup: RecoveryBackup | null;
}
// MLS may persist the first device before DM adopts a device-bound session.
export function usesLegacyDmSession(state: Partial<DeviceLifecycle>) {
  return state.mlsOriginalDevice === true && state.revision === 0 && state.activeEpoch === 0
    && typeof state.activeDeviceId === 'string' && state.devices?.[state.activeDeviceId]?.revoked === false;
}
interface Sealed { iv: string; ciphertext: string }
export interface RecoveryBackup {
  version: 1;
  id: string;
  proofPublicKey: string;
  code: Sealed;
  passphrase: Sealed & { salt: string };
}
export interface SignedAction {
  uid: string;
  deviceId: string;
  revision: number;
  expires: number;
  operation: string;
  payload: unknown;
  signature: string;
}
export interface PairRequest {
  version: 1;
  uid: string;
  id: string;
  expires: number;
  recipientKey: string;
  claimKey: string;
}
export interface PairApproval {
  grant: SignedAction;
  encapsulation: string;
  ciphertext: string;
}

function bytes(value: unknown) { return text.encode(JSON.stringify(value)); }
function actionBody(action: Omit<SignedAction, 'signature'>) {
  return bytes(['Covo lifecycle v1', action.uid, action.deviceId, action.revision, action.expires, action.operation, action.payload]);
}
export async function signAction(uid: string, deviceId: string, revision: number, operation: string,
  payload: unknown, signer: CryptoKey, expires = Date.now() + 120_000): Promise<SignedAction> {
  const action = { uid, deviceId, revision, operation, payload, expires };
  return { ...action, signature: encode(await crypto.subtle.sign(algorithm, signer, actionBody(action))) };
}
export async function verifyAction(action: SignedAction, publicKey: string, now = Date.now()): Promise<boolean> {
  try {
    if (!Number.isSafeInteger(action.revision) || !Number.isSafeInteger(action.expires)
      || action.expires <= now || action.expires > now + pairWindow || !/^[A-Za-z0-9_-]{86}$/.test(action.signature)) return false;
    const key = await crypto.subtle.importKey('spki', decode(publicKey), curve, false, ['verify']);
    return crypto.subtle.verify(algorithm, key, decode(action.signature), actionBody(action));
  } catch { return false; }
}

async function passKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const input = text.encode(validateDevicePassphrase(passphrase));
  const value = await argon2idAsync(input, salt, { version: 0x13, m: 65_536, t: 3, p: 1, dkLen: 32 }).finally(() => input.fill(0));
  try { return await importProtectionKey(value as Uint8Array<ArrayBuffer>); } finally { value.fill(0); }
}
function importProtectionKey(key: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
function backupAad(uid: string, publicKey: string, backup: Pick<RecoveryBackup, 'id' | 'proofPublicKey'>, method: 'code' | 'passphrase') {
  return bytes(['Covo recovery v1', uid, publicKey, backup.id, backup.proofPublicKey, method]);
}
async function seal(key: CryptoKey, aad: Uint8Array<ArrayBuffer>, payload: Uint8Array<ArrayBuffer>): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, payload);
  return { iv: encode(iv.buffer), ciphertext: encode(ciphertext) };
}
export async function createRecoveryBackup(uid: string, material: AccountMaterial, passphrase: string) {
  const rawCode = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const proof = await crypto.subtle.generateKey(curve, true, ['sign', 'verify']);
  const proofPrivate = await crypto.subtle.exportKey('pkcs8', proof.privateKey);
  const fields = {
    version: 1 as const, id: crypto.randomUUID(),
    proofPublicKey: encode(await crypto.subtle.exportKey('spki', proof.publicKey)),
  };
  const payload = bytes({ material, proofKey: encode(proofPrivate) });
  new Uint8Array(proofPrivate).fill(0);
  try {
    const [codeKey, passphraseKey] = await Promise.all([importProtectionKey(rawCode), passKey(passphrase, salt)]);
    const [code, wrappedPassphrase] = await Promise.all([
      seal(codeKey, backupAad(uid, material.publicKey, fields, 'code'), payload),
      seal(passphraseKey, backupAad(uid, material.publicKey, fields, 'passphrase'), payload),
    ]);
    return {
      recoveryCode: 'COVO1.' + encode(rawCode.buffer),
      backup: { ...fields, code, passphrase: { ...wrappedPassphrase, salt: encode(salt.buffer) } },
    };
  } finally { rawCode.fill(0); payload.fill(0); }
}

export async function openRecoveryBackup(uid: string, publicKey: string, backup: RecoveryBackup,
  method: 'code' | 'passphrase', secret: string) {
  if (backup.version !== 1) throw new Error('Unknown backup format');
  let key: CryptoKey;
  if (method === 'code') {
    if (!/^COVO1\.[A-Za-z0-9_-]{43}$/.test(secret)) throw new Error('Invalid recovery code');
    const raw = decode(secret.slice(6));
    try { key = await importProtectionKey(raw); } finally { raw.fill(0); }
  } else {
    key = await passKey(secret, decode(backup.passphrase.salt));
  }
  const wrapped = backup[method];
  const decrypted = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(wrapped.iv), additionalData: backupAad(uid, publicKey, backup, method) },
    key, decode(wrapped.ciphertext),
  ));
  try {
    const { material, proofKey } = JSON.parse(decoder.decode(decrypted)) as { material: AccountMaterial; proofKey: string };
    if (material.publicKey !== publicKey) throw new Error('Backup identity mismatch');
    const pkcs = decode(proofKey);
    try {
      const proof = await crypto.subtle.importKey('pkcs8', pkcs, curve, false, ['sign']);
      return { material, proof };
    } finally { pkcs.fill(0); }
  } finally { decrypted.fill(0); }
}

export function validatePairRequest(value: PairRequest, uid: string, now = Date.now()) {
  if (value?.version !== 1 || value.uid !== uid || !/^[0-9a-f-]{36}$/.test(value.id)
    || !/^[A-Za-z0-9_-]{87}$/.test(value.recipientKey) || !/^[A-Za-z0-9_-]{122}$/.test(value.claimKey)
    || !Number.isSafeInteger(value.expires) || value.expires <= now || value.expires > now + pairWindow) {
    throw new Error('Pairing request expired or invalid');
  }
}
function pairingBytes(request: PairRequest) {
  return bytes(['Covo HPKE pairing v1', request.uid, request.id, request.expires, request.recipientKey, request.claimKey]);
}
export async function pairingCode(request: PairRequest) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', pairingBytes(request)));
  return [...digest.slice(0, 6)].map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase();
}
export async function newPairRequest(uid: string) {
  const [pair, claimant] = await Promise.all([suite.kem.generateKeyPair(), crypto.subtle.generateKey(curve, false, ['sign', 'verify'])]);
  const request: PairRequest = { version: 1, uid, id: crypto.randomUUID(), expires: Date.now() + pairWindow,
    recipientKey: encode(await suite.kem.serializePublicKey(pair.publicKey)),
    claimKey: encode(await crypto.subtle.exportKey('spki', claimant.publicKey)) };
  return { request, privateKey: pair.privateKey, claimSigner: claimant.privateKey };
}
export async function approvePairing(request: PairRequest, uid: string, deviceId: string, revision: number,
  privateKey: CryptoKey, material: AccountMaterial, enteredCode: string): Promise<PairApproval> {
  validatePairRequest(request, uid);
  if (await pairingCode(request) !== enteredCode.trim().toUpperCase()) throw new Error('Pairing code mismatch');
  const grant = await signAction(uid, deviceId, revision, 'grant', request, privateKey, request.expires);
  const info = pairingBytes(request);
  const sender = await suite.createSenderContext({ recipientPublicKey: await suite.kem.deserializePublicKey(decode(request.recipientKey)), info });
  const payload = bytes(material);
  try {
    return { grant, encapsulation: encode(sender.enc), ciphertext: encode(await sender.seal(payload, actionBody(grant))) };
  } finally { payload.fill(0); }
}
export async function finishPairing(pending: Awaited<ReturnType<typeof newPairRequest>>, approval: PairApproval,
  lifecycle: DeviceLifecycle): Promise<AccountMaterial> {
  validatePairRequest(pending.request, pending.request.uid);
  const grant = approval.grant;
  const approver = lifecycle.devices[grant.deviceId];
  if (!approver || approver.revoked || grant.uid !== pending.request.uid || grant.operation !== 'grant'
    || grant.revision !== lifecycle.revision || grant.expires !== pending.request.expires
    || JSON.stringify(grant.payload) !== JSON.stringify(pending.request)
    || !await verifyAction(grant, approver.keys.deviceSigningPublicKey)) throw new Error('Invalid pairing approval');
  const recipient = await suite.createRecipientContext({
    recipientKey: pending.privateKey, enc: decode(approval.encapsulation), info: pairingBytes(pending.request),
  });
  const result = new Uint8Array(await recipient.open(decode(approval.ciphertext), actionBody(grant)));
  try {
    const material = JSON.parse(decoder.decode(result)) as AccountMaterial;
    if (material.publicKey !== lifecycle.accountPublicKey) throw new Error('Pairing identity mismatch');
    return material;
  } finally { result.fill(0); }
}
