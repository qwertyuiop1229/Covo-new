import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { securityEndpoint } from './deviceLifecycleClient';
import type { MlsCommand, MlsSendReceipt, MlsView } from '../crypto/mlsGroup';
import type { GroupCheckpoint } from '../crypto/historyBackup';
import { readChatLock } from '../security/chatLock';
import { fetchWithWorkerDiagnostics } from '../security/diagnostics';

export class MlsTransportError extends Error {
  constructor(readonly status: number, readonly code?: string) { super('MLS request denied'); }
}
export interface MlsTransport {
  submitHistory?: (ids: string[]) => Promise<void>;
  checkHistory?: (checkpoint: GroupCheckpoint) => Promise<MlsView>;
  read(cursor: number, moderationAfter?: number): Promise<MlsView>;
  execute(command: MlsCommand): Promise<MlsSendReceipt | void>;
}

export function createMlsTransport(user: User, deviceUser: User, server: string, channel: string): MlsTransport {
  const url = securityEndpoint('mls/' + encodeURIComponent(server) + '/' + encodeURIComponent(channel));
  async function send(cursor: number, command?: MlsCommand | { op: 'retention'; ids: string[] }, moderationAfter?: number, historyMembership?: number) {
    if (auth.currentUser !== user || user.uid !== deviceUser.uid || readChatLock(user.uid)) throw new MlsTransportError(403);
    const token = await deviceUser.getIdToken();
    if (auth.currentUser !== user || readChatLock(user.uid)) throw new MlsTransportError(403);
    const response = await fetchWithWorkerDiagnostics(url + '?after=' + cursor + '&devices=1' + (moderationAfter === undefined ? '' : '&moderationAfter=' + moderationAfter)
      + (historyMembership === undefined ? '' : '&historyMembership=' + historyMembership)
      + (command?.op === 'send' ? '&receipt=1' : ''), {
      method: command ? 'POST' : 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, ...(command && { 'Content-Type': 'application/json' }) },
      body: command ? JSON.stringify(command) : undefined,
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      const result = response.status === 403 || response.status === 503 ? await response.json().catch(() => null) : null;
      throw new MlsTransportError(response.status, typeof result?.error === 'string' ? result.error : undefined);
    }
    return response;
  }
  return {
    async checkHistory({seq,moderation,member}) {
      const result = await (await send(seq,undefined,moderation,member)).json() as MlsView & {historyVerified?:true};
      if (result.historyVerified !== true) throw new MlsTransportError(409);
      return result;
    },
    submitHistory: async ids => { await send(0, { op: 'retention', ids }); },
    read: async (cursor, moderationAfter) => await (await send(cursor, undefined, moderationAfter)).json() as MlsView,
    execute: async (command) => {
      const response = await send(0, command);
      if (command.op === 'send' && response.status === 200) return await response.json().catch(() => undefined) as MlsSendReceipt | undefined;
    },
  };
}
