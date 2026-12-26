import { Aes128Gcm, CipherSuite, HkdfSha256 } from '@hpke/core';
import { getCiphersuiteImpl, type CiphersuiteImpl, type Hpke, type PrivateKey, type PublicKey, type Signature } from 'ts-mls';

const suiteName = 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519';
const pkcs8Prefix = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20);
let suite: Promise<CiphersuiteImpl> | undefined;

async function supportsCurve(probe: Promise<unknown>) {
  try {
    await probe;
    return true;
  } catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'NotSupportedError') throw error;
    return false;
  }
}

async function loadSuite(): Promise<CiphersuiteImpl> {
  const [native, ed25519, x25519] = await Promise.all([
    getCiphersuiteImpl(suiteName),
    supportsCurve(crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])),
    supportsCurve(crypto.subtle.generateKey('X25519', false, ['deriveBits'])),
  ]);
  const [signature, hpke] = await Promise.all([
    ed25519 ? native.signature : compatibleSignature(),
    x25519 ? native.hpke : compatibleHpke(native.hpke),
  ]);
  return { ...native, signature, hpke };
}

async function compatibleSignature(): Promise<Signature> {
  // Keep the same MLS ciphersuite and the PKCS#8 key format used by Web Crypto.
  const { ed25519 } = await import('@noble/curves/ed25519.js');
  return {
    async keygen() {
      const { secretKey, publicKey } = ed25519.keygen();
      try {
        const signKey = new Uint8Array(pkcs8Prefix.length + secretKey.length);
        signKey.set(pkcs8Prefix);
        signKey.set(secretKey, pkcs8Prefix.length);
        return { signKey, publicKey };
      } finally {
        secretKey.fill(0);
      }
    },
    async sign(signKey, message) {
      if (signKey.length !== pkcs8Prefix.length + 32 || !pkcs8Prefix.every((byte, index) => signKey[index] === byte)) {
        throw new Error('Invalid Ed25519 PKCS#8 private key');
      }
      return ed25519.sign(message, signKey.subarray(pkcs8Prefix.length));
    },
    async verify(publicKey, message, bytes) {
      return ed25519.verify(bytes, message, publicKey, { zip215: false });
    },
  };
}

// The same HPKE suite, using hpke-js's portable X25519 KEM on older engines.
async function compatibleHpke(native: Hpke): Promise<Hpke> {
  const { DhkemX25519HkdfSha256 } = await import('@hpke/dhkem-x25519');
  const kem = new DhkemX25519HkdfSha256();
  const cipher = new CipherSuite({ kem, kdf: new HkdfSha256(), aead: new Aes128Gcm() });
  const asBuffer = (bytes?: Uint8Array) => new Uint8Array(bytes ?? []).buffer;
  const pair = ({ privateKey, publicKey }: { privateKey: CryptoKey; publicKey: CryptoKey }) =>
    ({ privateKey: privateKey as PrivateKey, publicKey: publicKey as PublicKey });
  return {
    ...native,
    async open(privateKey, enc, ciphertext, info, aad) {
      const plaintext = await cipher.open({ recipientKey: privateKey, enc: asBuffer(enc), info: asBuffer(info) },
        asBuffer(ciphertext), asBuffer(aad));
      return new Uint8Array(plaintext);
    },
    async seal(publicKey, plaintext, info, aad) {
      const { ct, enc } = await cipher.seal({ recipientPublicKey: publicKey, info: asBuffer(info) },
        asBuffer(plaintext), asBuffer(aad));
      return { ct: new Uint8Array(ct), enc: new Uint8Array(enc) };
    },
    async exportSecret(publicKey, exporterContext, length, info) {
      const sender = await cipher.createSenderContext({ recipientPublicKey: publicKey, info: asBuffer(info) });
      return { enc: new Uint8Array(sender.enc), secret: new Uint8Array(await sender.export(asBuffer(exporterContext), length)) };
    },
    async importSecret(privateKey, exporterContext, enc, length, info) {
      const recipient = await cipher.createRecipientContext({
        recipientKey: privateKey, info: asBuffer(info), enc: asBuffer(enc),
      });
      return new Uint8Array(await recipient.export(asBuffer(exporterContext), length));
    },
    async importPrivateKey(bytes) { return await kem.deserializePrivateKey(asBuffer(bytes)) as PrivateKey; },
    async importPublicKey(bytes) { return await kem.deserializePublicKey(asBuffer(bytes)) as PublicKey; },
    async exportPrivateKey(key) { return new Uint8Array(await kem.serializePrivateKey(key)); },
    async exportPublicKey(key) { return new Uint8Array(await kem.serializePublicKey(key)); },
    async generateKeyPair() { return pair(await kem.generateKeyPair()); },
    async deriveKeyPair(ikm) { return pair(await kem.deriveKeyPair(asBuffer(ikm))); },
  };
}

export function getMlsCiphersuite(): Promise<CiphersuiteImpl> {
  return suite ??= loadSuite().catch((error) => {
    suite = undefined;
    throw error;
  });
}
