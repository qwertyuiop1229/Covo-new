import assert from 'node:assert/strict';
import test from 'node:test';
import { attachmentParts, decryptAttachment, encryptAttachment, parseAttachment, parseAttachments, serializeAttachment, serializeAttachments } from './dmAttachment';
import { CHAT_ATTACHMENT_MAX_BYTES, DM_ATTACHMENT_MAX_BYTES } from '../security/attachmentLimits';

test('attachment metadata round-trips and ciphertext only opens for its conversation', async () => {
  const thread = 'Alice__Bob';
  const file = new File(['暗号化テスト'], '../unsafe:name.txt');
  const { metadata, ciphertext } = await encryptAttachment(thread, file);
  assert.equal(metadata.name, '_unsafe_name.txt');
  assert.equal(new TextDecoder().decode(ciphertext).includes('暗号化テスト'), false);
  const message = serializeAttachment({ ...metadata, id: crypto.randomUUID() });
  const descriptor = parseAttachment(message)!;
  assert.equal(descriptor.bytes, file.size);
  assert.equal(descriptor.expiresAt, undefined);
  const expiresAt = Date.now() + 259_200_000;
  assert.equal(parseAttachment(serializeAttachment({ ...descriptor, expiresAt }))?.expiresAt, expiresAt);
  assert.equal(new TextDecoder().decode(await decryptAttachment(thread, descriptor, ciphertext)), '暗号化テスト');
  await assert.rejects(decryptAttachment('Alice__Carol', descriptor, ciphertext));
  const bad = new Uint8Array(ciphertext.slice(0));
  bad[0] ^= 1;
  await assert.rejects(decryptAttachment(thread, descriptor, bad.buffer));
  assert.equal(parseAttachment(message.replace(descriptor.id, '../file')), undefined);
  assert.equal(parseAttachment(message.replace(descriptor.key, 'x')), undefined);
  assert.equal(parseAttachment('普通のメッセージ'), undefined);
});

test('empty and oversized files are refused before encryption', async () => {
  await assert.rejects(encryptAttachment('thread', new File([], 'empty')));
  await assert.rejects(encryptAttachment('thread', new File([new Uint8Array(DM_ATTACHMENT_MAX_BYTES + 1)], 'big')));
});

test('albums preserve a 48 MiB file and validate its two independently encrypted part references', () => {
  const id = crypto.randomUUID(), tail = crypto.randomUUID();
  const file = { id, name: 'original.mp4', bytes: CHAT_ATTACHMENT_MAX_BYTES, key: 'A'.repeat(43), iv: 'B'.repeat(16),
    continuation: { id: tail, key: 'C'.repeat(43), iv: 'D'.repeat(16) }, erasable: true };
  const small = { id: crypto.randomUUID(), name: 'p.jpg', bytes: 200, key: 'E'.repeat(43), iv: 'F'.repeat(16) };
  const message = serializeAttachments([file, small]);
  assert.equal(parseAttachment(message)?.name, 'p (+1件・要更新).jpg');
  assert.equal(parseAttachment(message)?.id, small.id);
  assert.deepEqual(parseAttachments(message), [file, small]);
  assert.deepEqual(attachmentParts(file).map(part => [part.id, part.bytes]), [
    [id, DM_ATTACHMENT_MAX_BYTES], [tail, CHAT_ATTACHMENT_MAX_BYTES - DM_ATTACHMENT_MAX_BYTES],
  ]);
  assert.deepEqual(parseAttachments(message.replace(tail, id)), []);
  const notice = { ...small, name: '更新してください.txt' };
  const legacyFallback = serializeAttachments([file], notice);
  assert.deepEqual(parseAttachment(legacyFallback), notice);
  assert.deepEqual(parseAttachments(legacyFallback), [{ ...file, compatibilityNotice: notice }]);
  assert.deepEqual(parseAttachments(serializeAttachments([{ ...file, bytes: CHAT_ATTACHMENT_MAX_BYTES + 1 }], notice)), []);
});
