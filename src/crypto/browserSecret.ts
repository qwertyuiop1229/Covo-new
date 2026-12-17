const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export interface SealedBrowserSecret {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
}

export async function sealBrowserSecret(secret: string, context: readonly string[]): Promise<SealedBrowserSecret> {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = encoder.encode(secret);
  try {
    const ciphertext = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify(context)),
    }, key, bytes);
    return { key, iv, ciphertext };
  } finally { bytes.fill(0); }
}

export async function openBrowserSecret(record: SealedBrowserSecret, context: readonly string[]) {
  if (record.key.extractable || record.key.type !== 'secret' || record.key.algorithm.name !== 'AES-GCM') {
    throw new Error('Invalid trusted browser key');
  }
  const opened = new Uint8Array(await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: record.iv, additionalData: encoder.encode(JSON.stringify(context)),
  }, record.key, record.ciphertext));
  try { return decoder.decode(opened); }
  finally { opened.fill(0); }
}
