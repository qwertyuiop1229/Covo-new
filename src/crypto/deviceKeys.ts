import { argon2idAsync } from '@noble/hashes/argon2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { SealedBrowserSecret } from './browserSecret';

export const DEVICE_KEY_VERSION = 1 as const;
export const MIN_DEVICE_PASSPHRASE_LENGTH = 16;

const curve = 'P-256';
const signing = { name: 'ECDSA', namedCurve: curve };
const agreement = { name: 'ECDH', namedCurve: curve };
const signatureAlgorithm = { name: 'ECDSA', hash: 'SHA-256' };
const encoder = new TextEncoder();
const kdf = { version: 0x13, m: 65_536, t: 3, p: 1, dkLen: 32, asyncTick: 8 };

export interface DevicePublicKeys {
  version: typeof DEVICE_KEY_VERSION;
  uid: string;
  deviceId: string;
  accountSigningPublicKey: string;
  deviceSigningPublicKey: string;
  agreementPublicKey: string;
  accountSignature: string;
  deviceSignature: string;
}

type VaultKeyPurpose = keyof UnlockedDeviceKeys | 'accountRootKey';

interface WrappedKey {
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
}

export interface DeviceVault {
  version: typeof DEVICE_KEY_VERSION;
  uid: string;
  publicKeys: DevicePublicKeys;
  salt: Uint8Array<ArrayBuffer>;
  accountRootKey: WrappedKey;
  accountSigningKey: WrappedKey;
  deviceSigningKey: WrappedKey;
  agreementKey: WrappedKey;
  registered: boolean;
  localUnlock?: SealedBrowserSecret;
  firstRegistrationPending?: true;
}

export interface UnlockedDeviceKeys {
  accountSigningKey: CryptoKey;
  deviceSigningKey: CryptoKey;
  agreementKey: CryptoKey;
}

export class DeviceKeyError extends Error {
  constructor(readonly reason: 'passphrase' | 'unlock' | 'integrity' | 'unsupported') {
    super(reason);
  }
}

export function encode(bytes: ArrayBuffer): string {
  const values = new Uint8Array(bytes);
  let encoded = '';
  for (let start = 0; start < values.length; start += 8192) encoded += String.fromCharCode(...values.subarray(start, start + 8192));
  return btoa(encoded)
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decode(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

function signedFields(keys: Pick<DevicePublicKeys, 'uid' | 'deviceId' | 'accountSigningPublicKey' | 'deviceSigningPublicKey' | 'agreementPublicKey'>) {
  return [DEVICE_KEY_VERSION, keys.uid, keys.deviceId, keys.accountSigningPublicKey, keys.deviceSigningPublicKey, keys.agreementPublicKey];
}

function certificate(keys: Parameters<typeof signedFields>[0]) {
  return encoder.encode(JSON.stringify(['Covo device certificate', ...signedFields(keys)]));
}

function deviceProof(keys: Parameters<typeof signedFields>[0], accountSignature: string) {
  return encoder.encode(JSON.stringify(['Covo device proof', ...signedFields(keys), accountSignature]));
}

function additionalData(keys: DevicePublicKeys, purpose: VaultKeyPurpose) {
  return encoder.encode(JSON.stringify(['Covo device vault', ...signedFields(keys), keys.accountSignature, keys.deviceSignature, purpose]));
}

export function validateDevicePassphrase(value: string): string {
  if (value.length > 512) throw new DeviceKeyError('passphrase');
  const normalized = value.normalize('NFC');
  const count = Array.from(normalized.trim()).length;
  if (count < MIN_DEVICE_PASSPHRASE_LENGTH || count > 256) throw new DeviceKeyError('passphrase');
  return normalized;
}

export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

function isEncoded(value: unknown, length: number): boolean {
  return typeof value === 'string' && value.length === length && /^[A-Za-z0-9_-]+$/.test(value);
}

export function deviceKeysEqual(a: DevicePublicKeys, b: DevicePublicKeys): boolean {
  return a.version === b.version && a.uid === b.uid && a.deviceId === b.deviceId
    && a.accountSigningPublicKey === b.accountSigningPublicKey
    && a.deviceSigningPublicKey === b.deviceSigningPublicKey
    && a.agreementPublicKey === b.agreementPublicKey
    && a.accountSignature === b.accountSignature && a.deviceSignature === b.deviceSignature;
}

export async function verifyDevicePublicKeys(keys: DevicePublicKeys): Promise<boolean> {
  if (keys.version !== DEVICE_KEY_VERSION || !/^[A-Za-z0-9_-]{1,128}$/.test(keys.uid) || !isDeviceId(keys.deviceId)) {
    return false;
  }
  const publicKeys = [keys.accountSigningPublicKey, keys.deviceSigningPublicKey, keys.agreementPublicKey];
  if (new Set(publicKeys).size !== 3 || !publicKeys.every((key) => isEncoded(key, 122))
    || !isEncoded(keys.accountSignature, 86) || !isEncoded(keys.deviceSignature, 86)) {
    return false;
  }

  try {
    const [accountPublicKey, devicePublicKey] = await Promise.all([
      crypto.subtle.importKey('spki', decode(keys.accountSigningPublicKey), signing, false, ['verify']),
      crypto.subtle.importKey('spki', decode(keys.deviceSigningPublicKey), signing, false, ['verify']),
      crypto.subtle.importKey('spki', decode(keys.agreementPublicKey), agreement, false, []),
    ]);
    const [validCertificate, validProof] = await Promise.all([
      crypto.subtle.verify(signatureAlgorithm, accountPublicKey, decode(keys.accountSignature), certificate(keys)),
      crypto.subtle.verify(signatureAlgorithm, devicePublicKey, decode(keys.deviceSignature), deviceProof(keys, keys.accountSignature)),
    ]);
    return validCertificate && validProof;
  } catch {
    return false;
  }
}

export async function accountKeyFingerprint(keys: Pick<DevicePublicKeys,'accountSigningPublicKey'>): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', decode(keys.accountSigningPublicKey));
  return bytesToHex(new Uint8Array(hash)).toUpperCase().match(/.{8}/g)!.join(' ');
}

async function deriveVaultKey(passphrase: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const password = encoder.encode(validateDevicePassphrase(passphrase));
  try {
    const derived = await argon2idAsync(password, salt, kdf);
    try {
      // Noble returns a newly allocated Uint8Array backed by an ArrayBuffer.
      return await crypto.subtle.importKey('raw', derived as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['wrapKey', 'unwrapKey']);
    } finally {
      derived.fill(0);
    }
  } finally {
    password.fill(0);
  }
}

function assertWebCrypto(): void {
  if (!globalThis.crypto?.subtle) throw new DeviceKeyError('unsupported');
}

export interface AccountMaterial { root: string; signingKey: string; publicKey: string }

export async function createDeviceVault(uid: string, passphrase: string, material?: AccountMaterial): Promise<DeviceVault> {
  assertWebCrypto();
  validateDevicePassphrase(passphrase);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new DeviceKeyError('integrity');

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const wrappingKey = await deriveVaultKey(passphrase, salt);
  const account = await accountPair(material);
  const [accountRoot, accountPrivate, accountPublic, device, exchange] = await Promise.all([
    material ? importAccountRoot(material.root)
      : crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['wrapKey']),
    ...account,
    crypto.subtle.generateKey(signing, true, ['sign', 'verify']),
    crypto.subtle.generateKey(agreement, true, ['deriveBits']),
  ]);
  const [accountPublicKey, devicePublicKey, exchangePublicKey] = await Promise.all([
    crypto.subtle.exportKey('spki', accountPublic),
    crypto.subtle.exportKey('spki', device.publicKey),
    crypto.subtle.exportKey('spki', exchange.publicKey),
  ]);
  const unsigned = {
    version: DEVICE_KEY_VERSION,
    uid,
    deviceId: encode(crypto.getRandomValues(new Uint8Array(16)).buffer),
    accountSigningPublicKey: encode(accountPublicKey),
    deviceSigningPublicKey: encode(devicePublicKey),
    agreementPublicKey: encode(exchangePublicKey),
  };
  const accountSignature = encode(await crypto.subtle.sign(signatureAlgorithm, accountPrivate, certificate(unsigned)));
  const deviceSignature = encode(await crypto.subtle.sign(signatureAlgorithm, device.privateKey, deviceProof(unsigned, accountSignature)));
  const publicKeys = { ...unsigned, accountSignature, deviceSignature };

  if (material && !await verifyDevicePublicKeys(publicKeys)) throw new DeviceKeyError('integrity');

  async function wrap(
    format: 'raw' | 'pkcs8', key: CryptoKey, keyEncryptionKey: CryptoKey, purpose: VaultKeyPurpose,
  ): Promise<WrappedKey> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.wrapKey(format, key, keyEncryptionKey, {
      name: 'AES-GCM', iv, additionalData: additionalData(publicKeys, purpose), tagLength: 128,
    });
    return { iv, ciphertext };
  }
  const [accountRootKey, accountSigningKey, deviceSigningKey, agreementKey] = await Promise.all([
    wrap('raw', accountRoot, wrappingKey, 'accountRootKey'),
    wrap('pkcs8', accountPrivate, accountRoot, 'accountSigningKey'),
    wrap('pkcs8', device.privateKey, wrappingKey, 'deviceSigningKey'),
    wrap('pkcs8', exchange.privateKey, wrappingKey, 'agreementKey'),
  ]);
  return { version: DEVICE_KEY_VERSION, uid, publicKeys, salt, accountRootKey, accountSigningKey, deviceSigningKey, agreementKey, registered: false };
}

async function importAccountRoot(value: string): Promise<CryptoKey> {
  const raw = decode(value);
  try { return await crypto.subtle.importKey('raw', raw, 'AES-GCM', true, ['wrapKey']); }
  finally { raw.fill(0); }
}

async function accountPair(material?: AccountMaterial): Promise<[CryptoKey, CryptoKey]> {
  if (!material) {
    const pair = await crypto.subtle.generateKey(signing, true, ['sign', 'verify']);
    return [pair.privateKey, pair.publicKey];
  }
  const pkcs = decode(material.signingKey);
  try {
    return await Promise.all([
      crypto.subtle.importKey('pkcs8', pkcs, signing, true, ['sign']),
      crypto.subtle.importKey('spki', decode(material.publicKey), signing, true, ['verify']),
    ]);
  } finally { pkcs.fill(0); }
}

export async function exportAccountMaterial(vault: DeviceVault, passphrase: string): Promise<AccountMaterial> {
  if (!await verifyDevicePublicKeys(vault.publicKeys)) throw new DeviceKeyError('integrity');
  const wrappingKey = await deriveVaultKey(passphrase, vault.salt);
  const unwrapParameters = (purpose: VaultKeyPurpose) => ({
    name: 'AES-GCM', iv: vault[purpose].iv,
    additionalData: additionalData(vault.publicKeys, purpose), tagLength: 128,
  });
  const root = await crypto.subtle.unwrapKey('raw', vault.accountRootKey.ciphertext, wrappingKey,
    unwrapParameters('accountRootKey'), 'AES-GCM', true, ['unwrapKey']);
  const signer = await crypto.subtle.unwrapKey('pkcs8', vault.accountSigningKey.ciphertext, root,
    unwrapParameters('accountSigningKey'), signing, true, ['sign']);
  const [rootBytes, signerBytes] = await Promise.all([crypto.subtle.exportKey('raw', root), crypto.subtle.exportKey('pkcs8', signer)]);
  try {
    return { root: encode(rootBytes), signingKey: encode(signerBytes), publicKey: vault.publicKeys.accountSigningPublicKey };
  } finally { new Uint8Array(rootBytes).fill(0); new Uint8Array(signerBytes).fill(0); }
}

export async function deriveHistoryBackupKey(vault: DeviceVault, passphrase: string,
  salt: Uint8Array<ArrayBuffer>, context: Uint8Array<ArrayBuffer>) {
  const wrappingKey = await deriveVaultKey(passphrase, vault.salt);
  const root = await crypto.subtle.unwrapKey('raw', vault.accountRootKey.ciphertext, wrappingKey,
    { name: 'AES-GCM', iv: vault.accountRootKey.iv, additionalData: additionalData(vault.publicKeys, 'accountRootKey') },
    'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: context },
    root, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function unlockDeviceVault(vault: DeviceVault, passphrase: string): Promise<UnlockedDeviceKeys> {
  assertWebCrypto();
  validateDevicePassphrase(passphrase);
  if (vault.version !== DEVICE_KEY_VERSION || vault.uid !== vault.publicKeys.uid
    || !(vault.salt instanceof Uint8Array) || vault.salt.byteLength !== 16
    || !await verifyDevicePublicKeys(vault.publicKeys)) {
    throw new DeviceKeyError('integrity');
  }

  const wrappingKey = await deriveVaultKey(passphrase, vault.salt);
  try {
    function unwrap(
      format: 'raw' | 'pkcs8',
      purpose: VaultKeyPurpose,
      keyEncryptionKey: CryptoKey,
      algorithm: AlgorithmIdentifier | EcKeyImportParams,
      usages: KeyUsage[],
    ) {
      const { ciphertext, iv } = vault[purpose];
      if (!(iv instanceof Uint8Array) || iv.byteLength !== 12 || !(ciphertext instanceof ArrayBuffer)) {
        throw new DeviceKeyError('integrity');
      }
      const size = ciphertext.byteLength;
      if (format === 'raw' ? size !== 48 : size < 100 || size > 256) throw new DeviceKeyError('integrity');
      return crypto.subtle.unwrapKey(format, ciphertext, keyEncryptionKey, {
        name: 'AES-GCM', iv, additionalData: additionalData(vault.publicKeys, purpose), tagLength: 128,
      }, algorithm, false, usages);
    }
    const accountRoot = await unwrap('raw', 'accountRootKey', wrappingKey, 'AES-GCM', ['unwrapKey']);
    const [accountSigningKey, deviceSigningKey, agreementKey] = await Promise.all([
      unwrap('pkcs8', 'accountSigningKey', accountRoot, signing, ['sign']),
      unwrap('pkcs8', 'deviceSigningKey', wrappingKey, signing, ['sign']),
      unwrap('pkcs8', 'agreementKey', wrappingKey, agreement, ['deriveBits']),
    ]);
    return { accountSigningKey, deviceSigningKey, agreementKey };
  } catch {
    throw new DeviceKeyError('unlock');
  }
}
