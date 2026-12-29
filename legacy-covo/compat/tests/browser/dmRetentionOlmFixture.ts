import { createDeviceVault, exportAccountMaterial, unlockDeviceVault } from '../../../../src/crypto/deviceKeys';
import { openEncryptedStore } from '../../../../src/crypto/encryptedStore';
import { createOlmConversation, createOlmIdentity, prekeysOf, type DmInboxRecord, type LocalState } from '../../../../src/crypto/olmDm';
import { decodeSecureMessageAction, encodeSecureMessageAction, readSecureMessageActions } from '../../../../src/utils/secureMessageActions';

type Relations = Record<string, { kind: 'pin' | 'reply' | 'retract'; target: string; on?: boolean }>;
type Stored = LocalState & { relations?: Relations };
const owner = 'OlmRetentionBob';
const peer = 'OlmRetentionAlice';
const thread = peer + '__' + owner;
const passphrase = 'browser retention Olm fixture phrase';
const id = (n: number) => 'aa000000-0000-4000-8000-' + String(n).padStart(12, '0');
const transport = {
  async reserve(): Promise<never> { throw new Error('Unexpected receiver send'); },
  async send(): Promise<never> { throw new Error('Unexpected receiver send'); },
};

export async function retentionOlmCheck() {
  const [senderVault, receiverVault] = await Promise.all([peer, owner].map((uid) => createDeviceVault(uid, passphrase)));
  const [sender, receiver] = await Promise.all([senderVault, receiverVault].map(async (vault) =>
    createOlmIdentity(vault.publicKeys, (await unlockDeviceVault(vault, passphrase)).deviceSigningKey)));
  const records: DmInboxRecord[] = [];
  let senderState = sender;
  const send = createOlmConversation({
    async update(change) {
      const next = await change(senderState);
      senderState = next.state;
      return next.result;
    },
  }, {
    async reserve(bundle) { return prekeysOf(bundle)[0]; },
    async send(envelope) {
      records.push({ cursor: { seconds: 1 + records.length, nanoseconds: records.length, id: envelope.id }, envelope });
    },
  }, thread, receiver.bundle);
  await send.confirm();
  await send.send('Original', id(1));
  await send.send(encodeSecureMessageAction({ type: 'pin', target: id(1), on: true }), id(2));
  await send.send(encodeSecureMessageAction({ type: 'reply', target: id(1), text: 'Private reply' }), id(3));
  for (let n = 4; n <= 204; n++) await send.send('Message ' + n, id(n));
  await send.send(encodeSecureMessageAction({ type: 'retract', target: id(3) }), id(205));

  // Simulate an unused thread where only the first four prekey packets
  // were removed before this device synchronized. The fifth still opens.
  let lagged = structuredClone(receiver);
  const missed = createOlmConversation({ async update(change) {
    const next = await change(lagged);
    lagged = next.state;
    return next.result;
  } }, transport, thread, sender.bundle);
  await missed.confirm();
  const resumed = await missed.receiveInbox(records.slice(4, 5), () => true);
  if (resumed[0]?.text !== 'Message 5') throw Error('DM after reset failed');

  const namespace = crypto.randomUUID();
  const open = () => openEncryptedStore<Stored>('OlmRetentionIntegration', namespace, owner, passphrase);
  let vault = await open();
  let writes = 0;
  let failWrite = false;
  const confirmations: string[][] = [];
  const room = createOlmConversation({
    async update(change) {
      const saved = await vault.update(async (previous) => {
        const seen = new Set(previous?.rooms[thread]?.lines.map((line) => line.id));
        const next = await change(previous);
        if (next.state === previous) return { state: next.state, result: { value: next.result, wrote: false } };
        const relations = { ...previous?.relations };
        for (const line of next.state.rooms[thread]?.lines ?? []) {
          if (seen.has(line.id)) continue;
          const action = decodeSecureMessageAction(line.text);
          if (action?.type === 'pin') relations[line.id] = { kind: action.type, target: action.target, on: action.on };
          if (action?.type === 'reply' || action?.type === 'retract') relations[line.id] = { kind: action.type, target: action.target };
        }
        if (failWrite) throw new Error('Interrupted before shared write');
        return { state: { ...next.state, relations }, result: { value: next.result, wrote: true } };
      });
      if (saved.wrote) writes++;
      return saved.value;
    },
  }, { ...transport, async submitHistory(ids) {
    confirmations.push(ids);
    throw Error('Simulated offline cleanup');
  } }, thread, sender.bundle);

  const inspect = () => vault.update(async (state) => {
    if (!state) throw new Error('Missing test vault');
    const { relations, ...withoutRelations } = state;
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
    const projection = readSecureMessageActions(state.rooms[thread].lines, (line) => line.sender);
    return { state, result: { relations, pin: projection.pins.has(id(1)),
      original: projection.messages.find((line) => line.id === id(1))?.text, lines: state.rooms[thread]?.lines.length,
      cursor: state.rooms[thread]?.inboxCursor, deltaBytes: bytes(state) - bytes(withoutRelations) } };
  });
  try {
    await vault.update(async () => ({ state: receiver, result: undefined }));
    await room.confirm();
    writes = 0;
    for (let start = 0; start < 204; start += 100) {
      await room.receiveInbox(records.slice(start, Math.min(start + 100, 204)), () => true);
    }
    const before = await inspect();
    vault.close();
    vault = await open();
    failWrite = true;
    let interrupted = false;
    try {
      await room.receiveInbox(records.slice(204), () => true);
    } catch (error) { interrupted = (error as Error).message === 'Interrupted before shared write'; }
    const afterFailure = await inspect();
    failWrite = false;
    await room.receiveInbox(records.slice(204), () => true);
    await room.receiveInbox(records.slice(204), () => true);
    const after = await inspect();
    const syncWrites = writes;
    await room.receiveInbox([], () => true, true);
    vault.close();
    vault = await open();
    const visibleAfterReopen = readSecureMessageActions(await room.lines(), item => item.sender);
    await room.receiveInbox([], () => true, true);
    const compact = await inspect();

    if (confirmations.length !== 1 || confirmations[0].length !== 24
      || confirmations[0].some(key => [id(1), id(2), id(3)].includes(key))) throw Error('Incorrect DM consent');
    const compactWrites = writes - syncWrites;
    await send.send('After cleanup', id(206));
    const reopened = await room.receiveInbox(records.slice(205), () => true, true);
    if (reopened.at(-1)?.text !== 'After cleanup') throw Error('Post-cleanup ratchet failed');
    const recoveredVault = await createDeviceVault(owner, passphrase, await exportAccountMaterial(receiverVault, passphrase));
    const recovered = await createOlmIdentity(recoveredVault.publicKeys, (await unlockDeviceVault(recoveredVault, passphrase)).deviceSigningKey);
    let freshState = recovered;
    const freshRoom = createOlmConversation({
      async update(change) {
        const next = await change(freshState);
        freshState = next.state;
        return next.result;
      },
    }, transport, thread, sender.bundle);
    await freshRoom.confirm();
    // The current inbox may advance past an opaque record that belongs to another key epoch.
    await freshRoom.receiveInbox([{ cursor: records[204].cursor }], () => true);
    return { before, afterFailure, after, interrupted, writes: syncWrites, compact, compactWrites,
      visibleCount: visibleAfterReopen.messages.length,
      recoveredCursor: (await freshRoom.inboxStart()).cursor, recoveredVisible: (await freshRoom.lines()).length,
      sameAccount: recoveredVault.publicKeys.accountSigningPublicKey === receiverVault.publicKeys.accountSigningPublicKey };
  } finally { vault.close(); }
}
