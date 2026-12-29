import type { PresenceAccess } from './presenceAccess';
import type {createLegacyAccountCleanup} from './legacyServerData';
import type {AttachmentStorage} from './attachments';
import { accountDeletionConfirmation, type AccountDeletionState } from '../../../src/types/accountDeletion';
import { platformIdPattern, requireRecentPlatformAuth } from './platformAdmin';
import type { SecurityStore } from './store';

type Job = { stage: 'data' | 'auth'; revision: number; index: number; directMessagesDone?:boolean; activeThread?:string; attachmentCursor?:string; attachmentsDone?:boolean };
export class AccountDeletionError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function ensure(value: unknown, status: number, code: string): asserts value {
  if (!value) throw new AccountDeletionError(status, code);
}
const batchSize = 20;

export function createAccountDeletion(db: SecurityStore, removeAuth: (uid: string) => Promise<void>, attachments?:AttachmentStorage, legacyCleanup?:ReturnType<typeof createLegacyAccountCleanup>, presence?: PresenceAccess) {
  return async (uid: string, authTime: number, body: unknown): Promise<AccountDeletionState> => {
    ensure(platformIdPattern.test(uid) && body && typeof body === 'object' && !Array.isArray(body), 400, 'invalid-deletion');
    const input = body as Record<string, unknown>;
    const { op } = input;
    const count = Object.keys(input).length;
    ensure((op === 'status' && count === 1)
      || (op === 'start' && count === 2 && input.confirmation === accountDeletionConfirmation)
      || (op === 'advance' && count === 2 && Number.isSafeInteger(input.revision)), 400, 'invalid-deletion');
    if (op !== 'status') requireRecentPlatformAuth(authTime, Date.now());
    const jobPath = 'accountDeletionJobs/' + uid;
    const guardPath = 'accountRestrictions/' + uid;
    const result = await db.transaction(async (txn) => {
      const job = await txn.read(jobPath) as Job | undefined;
      if (op === 'start' && job) await presence?.deleteAccount(uid);
      if (op === 'status' || (op === 'start' && job)) {
        return { stage: job?.stage ?? 'ready', revision: job?.revision ?? 0 } as const;
      }
      if (op === 'start') {
        const [grant, registry, quota, joined, prior] = await Promise.all([
          txn.read('platformAdmins/' + uid), txn.read('platformSecurity/owners'),
          txn.read('serverOwnership/' + uid), txn.list('users_private/' + uid + '/joinedServers', 1, undefined, '', true),
          txn.read(guardPath),
        ]);
        ensure(!grant?.active && !registry?.ownerIds?.includes(uid), 409, 'deletion-operator');
        ensure(!quota?.serverIds?.length && !joined.length, 409, 'deletion-server-membership');
        await presence?.deleteAccount(uid);
        const next: Job = { stage: 'data', revision: 1, index: 0 };
        txn.set(guardPath, { ...prior, mode: 'locked', until: 0, deleting: true, revision: (prior?.revision ?? 0) + 1 });
        txn.create(jobPath, next);
        return { stage: next.stage, revision: next.revision };
      }
      ensure(job, 409, 'deletion-not-started');
      if (input.revision !== job.revision) return { stage: job.stage, revision: job.revision };
      if (job.stage === 'auth') return { stage: 'complete' as const, revision: job.revision };
      const collections = [
        { path: 'users_private/' + uid + '/blocked' },
        { path: 'cryptoIdentities/' + uid + '/devices' },
        { path: 'deviceLifecycle/' + uid + '/previousBundles' },
        { path: 'deviceLifecycle/' + uid + '/exchange' },
        { path: 'deviceLifecycle/' + uid + '/historyTransfer' },
        { path: 'deviceLifecycle/' + uid + '/pairing' },
        { path: 'deviceLifecycle/' + uid + '/linkedKeys' },
        { path: 'olmBundles/' + uid + '/claims' },
        { path: 'friendships', filter: { field: 'users', value: uid, operator: 'contains' as const } },
        { path: 'handles', filter: { field: 'uid', value: uid, operator: 'equal' as const } },
        { path: 'invites', filter: { field: 'createdBy', value: uid, operator: 'equal' as const } },
        { path: 'deviceLifecycle/' + uid + '/peerProofs' },
      ];
      const next: Job = { ...job, revision: job.revision + 1 };
      for (let attempts = 0; attempts < 4 && next.index < collections.length; attempts++) {
        const { path, filter } = collections[next.index];
        const rows = await txn.list(path, batchSize, filter?.operator === 'contains' ? { field: filter.field, value: uid } : filter,
          filter ? undefined : '', true);
        if (rows.length) {
          for (const { id } of rows) txn.delete(path + '/' + id);
          break;
        }
        next.index++;
      }
      if(next.index===collections.length && !next.directMessagesDone){
        const [room]=await txn.list('dmThreads',1,{field:'participantIds',value:uid});
        if(!room)next.directMessagesDone=true;
        else{
          const participants=room.data.participantIds;
          ensure(Array.isArray(participants) && participants.length===2 && participants.includes(uid) &&
            participants.every(id=>typeof id==='string' && platformIdPattern.test(id)) &&
            [...participants].sort().join('__')===room.id,409,'invalid-deletion-thread');
          if(next.activeThread!==room.id){
            next.activeThread=room.id;
            delete next.attachmentCursor;
            delete next.attachmentsDone;
          }
          const path='dmThreads/'+room.id;
          const children=['messages','reactions','linkedMessages','encryptedMessages','olmReservations','retention','readReceipts'];
          const pages=await Promise.all(children.map(field=>txn.list(path+'/'+field,batchSize,undefined,'',true)));
          const other=participants.find(participant=>participant!==uid)!;
          const otherClaims='olmBundles/'+other+'/claims';
          const claims=await txn.list(otherClaims,batchSize,{field:'threadId',value:room.id,operator:'equal'},undefined,true);
          const hasRecords=pages.some(page=>page.length) || claims.length>0;
          if(room.data.deleting!==true){
            txn.set(path,{...room.data,deleting:true});
          }else if(hasRecords){
            pages.forEach((rows,index)=>rows.forEach(row=>txn.delete(path+'/'+children[index]+'/'+row.id)));
            for(const claim of claims)txn.delete(otherClaims+'/'+claim.id);
          }else if(!next.attachmentsDone && attachments?.list && attachments.delete){
            const prefix=room.id+'/';
            const batch=await attachments.list({prefix,limit:batchSize,cursor:next.attachmentCursor});
            ensure(batch.keys.every(key=>key.name.startsWith(prefix)),409,'invalid-deletion-attachment');
            await Promise.all(batch.keys.map(key=>attachments.delete!(key.name)));
            if(batch.list_complete){next.attachmentsDone=true;delete next.attachmentCursor;}
            else {
              ensure(batch.cursor && batch.cursor!==next.attachmentCursor,503,'deletion-attachments-unavailable');
              next.attachmentCursor=batch.cursor;
            }
          }else{
            await legacyCleanup?.room(room.id,participants);
            for(const participant of participants)txn.delete('deviceLifecycle/'+participant+'/peerProofs/'+room.id);
            txn.delete(path);
            delete next.activeThread;
            delete next.attachmentsDone;
            delete next.attachmentCursor;
          }
        }
      }
      const receipts = next.index === collections.length && next.directMessagesDone
        ? await txn.listReadReceipts?.(uid, batchSize) : undefined;
      const authored = receipts && !receipts.length
        ? await txn.listReadReceipts?.(uid, batchSize, true) : undefined;
      for (const receipt of authored ?? []) txn.delete(receipt.path);
      for (const receipt of receipts ?? []) {
        const readers = receipt.readers.filter(reader => reader !== uid);
        if (readers.length) txn.set(receipt.path, { readers });
        else txn.delete(receipt.path);
      }
      if (next.index === collections.length && next.directMessagesDone && !receipts?.length && !authored?.length) {
        for (const collection of ['users_public', 'users_private', 'deviceLifecycle', 'cryptoIdentities', 'olmBundles',
          'serverOwnership', 'contactProofs', 'registrationAdmissions', 'registrationApplications', 'registrationRejections', 'reportQuotas']) txn.delete(collection + '/' + uid);
        // Retain the access lock after Auth removal. Already issued tokens may still be in use.
        txn.set(guardPath, { mode: 'locked', until: 0, deleting: true, revision: 0 });
        next.stage = 'auth';
      }
      txn.set(jobPath, next);
      return { stage: next.stage, revision: next.revision };
    });
    if (result.stage === 'complete') {
      try {
        await presence?.deleteAccount(uid);
        try{await legacyCleanup?.account(uid);}catch{throw new AccountDeletionError(503,'deletion-legacy-unavailable');}
        await removeAuth(uid);
      }
      catch (error) {
        if(error instanceof AccountDeletionError && error.code==='deletion-auth-self-required')return {stage:'self-delete',revision:result.revision};
        if ((error as { code?: string })?.code !== 'auth/user-not-found') throw error;
      }
    }
    return result;
  };
}
