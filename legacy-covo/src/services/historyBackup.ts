import type { User } from 'firebase/auth';
import { sealHistoryBackup, openHistoryBackup, canRestoreDmBackup, type BackupKey, type ChatBackup } from '../crypto/historyBackup';
import type { HistoryLine } from '../crypto/historyTransfer';
import { signAction } from '../crypto/deviceLifecycle';
import { createLifecycleClient } from './deviceLifecycleClient';

type HistoryInput = { head: string | null; lines: HistoryLine[]; current: () => boolean };
type DmHistory = (input?: HistoryInput) => Promise<{ head: string | null; lines: HistoryLine[]; added: number }>;

export function dmHistoryBackup({ user, namespace, thread, peer, peerKey, deviceId, signer, linked, current, history, key, changed }: {
  user: User; namespace:string; thread: string; peer: string; peerKey: string; deviceId: string; signer: CryptoKey;
  linked: boolean; current: () => boolean; history: DmHistory; key: BackupKey; changed: () => Promise<void>;
}): ChatBackup {
  const scope = JSON.stringify([namespace, user.uid, 'dm', thread, peerKey]);
  const client = createLifecycleClient(user);
  function check() { if (!current()) throw Error('history-changed'); }
  async function verify() {
    check();
    const roster = await client.read(AbortSignal.timeout(12_000));
    check();
    const action = await signAction(user.uid, deviceId, roster.revision, 'history-access', {peer,peerKey,linked}, signer);
    const {historyHeads} = await client.call(action,AbortSignal.timeout(12_000));
    check();
    if (!historyHeads) throw Error('history-changed');
    return {...historyHeads, linked};
  }
  return {
    async save() {
      check();
      const local = await history();
      const checkpoint = await verify();
      if (checkpoint.head !== local.head) throw Error('history-changed');
      const wire = await sealHistoryBackup(key,scope,checkpoint,local.lines);
      check();
      return wire;
    },
    async restore(file) {
      check();
      const data = await openHistoryBackup(key,scope,file);
      if (data.lines.some(line => ![user.uid, peer].includes(line.author))) throw Error('history-file');
      const checkpoint = await verify();
      if (!canRestoreDmBackup(data.checkpoint,checkpoint)) throw Error('history-changed');
      const {added} = await history({head:checkpoint.head,lines:data.lines,current});
      check();
      await changed();
      return added;
    },
  };
}
