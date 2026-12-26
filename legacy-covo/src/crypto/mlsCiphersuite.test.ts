import assert from 'node:assert/strict';
import test from 'node:test';
import { getCiphersuiteImpl } from 'ts-mls';
import { getMlsCiphersuite } from './mlsCiphersuite';

test('MLS fallback interoperates with keys and messages from the native suite', async (t) => {
  const native = await getCiphersuiteImpl('MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519');
  const generateKey = crypto.subtle.generateKey.bind(crypto.subtle);
  const unsupported = t.mock.method(crypto.subtle, 'generateKey', (...args: Parameters<SubtleCrypto['generateKey']>) => {
    if (args[0] === 'Ed25519' || args[0] === 'X25519') {
      return Promise.reject(new DOMException('Unavailable in this engine', 'NotSupportedError'));
    }
    return generateKey(...args);
  });
  const portable = await getMlsCiphersuite();
  unsupported.mock.restore();
  assert.equal(portable.id, native.id);

  const message = new TextEncoder().encode('MLS implementation interoperability');
  const info = new TextEncoder().encode('MLS test context');
  for (const [writer, reader] of [[portable, native], [native, portable]]) {
    const signingKey = await writer.signature.keygen();
    const signature = await reader.signature.sign(signingKey.signKey, message);
    assert.equal(await writer.signature.verify(signingKey.publicKey, message, signature), true);
    assert.equal(await writer.signature.verify(signingKey.publicKey, info, signature), false);

    const { publicKey, privateKey } = await writer.hpke.generateKeyPair();
    const importedPublic = await reader.hpke.importPublicKey(await writer.hpke.exportPublicKey(publicKey));
    const sealed = await reader.hpke.seal(importedPublic, message, info);
    assert.deepEqual(await writer.hpke.open(privateKey, sealed.enc, sealed.ct, info), message);

    const exported = await reader.hpke.exportSecret(importedPublic, message, 32, info);
    const importedPrivate = await reader.hpke.importPrivateKey(await writer.hpke.exportPrivateKey(privateKey));
    assert.deepEqual(await reader.hpke.importSecret(importedPrivate, message, exported.enc, 32, info), exported.secret);
    assert.deepEqual(await writer.hpke.importSecret(privateKey, message, exported.enc, 32, info), exported.secret);
  }
});
