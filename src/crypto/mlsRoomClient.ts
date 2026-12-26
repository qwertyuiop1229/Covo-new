import {notifyForMessage} from '../utils/secureMessageActions';
import {transferable,mergeTransferred,type HistoryLine} from './historyTransfer';
import {backupRows,openHistoryBackup,sealHistoryBackup,type BackupKey,type GroupCheckpoint} from './historyBackup';
import { historySender, rememberHistory, type HistoryQueue } from '../utils/historyConsent';
import { expireLocalPosts, trimSecureHistory } from '../utils/secureHistory';
import { signAction } from './deviceLifecycle';
import { openEncryptedStore } from './encryptedStore';
import { removed, acceptMlsWelcome, commitMlsChange, encryptMlsMessage, newMlsGroup, newMlsPackage,
  receiveMlsEvent, type MlsCommand, type MlsEvent, type MlsLine, type MlsMember, type MlsRoom, type MlsSendReceipt, type MlsView,
  type PreparedMlsJoin } from './mlsGroup';
import type { MlsTransport } from '../services/mlsTransport';

interface LocalRoom extends HistoryQueue {
  cursor: number;
  roster: MlsMember[];
  lines: MlsLine[];
  moderationCursor?: number;
  removedIds?: string[];
  state?: string;
  joining?: PreparedMlsJoin;
  requested?: boolean;
  initial?: string;
  waiting?: MlsLine[];
  pending?: { command: Extract<MlsCommand, { op: 'commit' | 'send' }>; state?: string; line?: MlsLine };
}
export type LiveSignal = { seq: number; revision: number; moderationSeq?: number; event?: MlsEvent };
export const MLS_SEND_QUEUE_LIMIT = 20;
const emptyRoom = (): LocalRoom => ({ cursor: 0, roster: [], lines: [] });
const isConflict = (error: unknown) => typeof error === 'object' && error !== null && 'status' in error && error.status === 409;
const isAbsent = (error: unknown) => typeof error === 'object' && error !== null && 'status' in error && error.status === 403;

export async function openMlsRoom(namespace: string, key: string, uid: string, device: string, passphrase: string, transport: MlsTransport, signer: CryptoKey) {
  const group = await openEncryptedStore<LocalRoom>('MLS', namespace, uid + ':' + device + ':' + key, passphrase, signer);
  const networkLock = JSON.stringify(['covo-mls-network', namespace, uid, device, key]);
  let disposed = false;
  const submit = historySender(transport.submitHistory, ids => group.update(async value => {
    if (!value || disposed) throw Error('MLS session closed');
    return { state: { ...value, historyCandidates: value.historyCandidates?.filter(([id]) => !ids.includes(id)) ?? [] },
      result: undefined };
  }));
  let lastView: MlsView | undefined;
  function network<T>(run: () => Promise<T>) {
    return navigator.locks.request(networkLock, () => {
      if (disposed) throw new Error('MLS session closed');
      return run();
    });
  }
  function me(room: MlsRoom | null) {
    return !room?.closed && room?.roster.find((member) => member.uid === uid && member.device === device && !removed(room,member));
  }

  async function apply(local: LocalRoom, view: MlsView) {
    const room = view.room;
    const member = me(room);
    const previous = local.roster.find(entry=>entry.uid===uid && entry.device===device);
    if (local.state && (!member || previous?.packageId!==member.packageId || previous.membershipStarted!==member.membershipStarted)) {
      // Plaintext display history is authorized for the membership that read it.
      local = {...emptyRoom(),joining:local.joining,initial:local.initial,requested:local.requested,
        removedIds:local.removedIds,moderationCursor:local.moderationCursor};
    }
    if (!member) {
      const joinedQueue = room?.joins.some((entry) => entry.uid === uid && entry.packageId === local.joining?.join.packageId);
      if (joinedQueue && !local.requested) return { ...local, requested: true };
      if (local.requested && !joinedQueue) return { ...emptyRoom(), removedIds: local.removedIds, moderationCursor: local.moderationCursor };
      return local.lines.length || local.cursor || local.pending || local.waiting?.length
        ? { ...local, lines:[], roster: [], cursor: 0, pending: undefined, waiting: undefined, historyCandidates:undefined }
        : local;
    }
    if (local.state && !view.events.some((entry) => entry.seq > local.cursor)) return local;
    const working = { ...local, lines: [...local.lines] };
    if (!working.state && working.initial && working.joining?.join.packageId === member.packageId && (member.since === 0 || member.initializesRoom)) {
      working.state = working.initial;
      working.cursor = Math.max(0, member.since - 1);
      working.roster = [{ ...member }];
      delete working.initial;
      delete working.joining;
      delete working.requested;
    }
    for (const entry of view.events) {
      if (entry.seq <= working.cursor) continue;
      if (!working.state) {
        if (!working.joining || member.packageId !== working.joining.join.packageId || entry.seq !== member.since) {
          throw new Error('Local MLS enrollment missing');
        }
        working.state = await acceptMlsWelcome(key, working.joining, entry);
        working.roster = entry.roster!;
        delete working.joining;
        delete working.requested;
      } else {
        if (entry.seq !== working.cursor + 1) throw new Error('MLS delivery sequence has a gap');
        if (working.pending?.command.id === entry.id) {
          if (entry.wire !== working.pending.command.wire || entry.author !== uid || (entry.authorDevice!==undefined && entry.authorDevice!==device)) throw new Error('MLS delivery receipt mismatch');
          working.state = working.pending.state ?? working.state;
          working.roster = entry.roster ?? working.roster;
          if (working.pending.line) {
            working.lines.push({ ...working.pending.line, confirmedAt: entry.confirmedAt });
            working.waiting = working.waiting?.filter((line) => line.id !== entry.id);
          }
          delete working.pending;
        } else {
          const received = await receiveMlsEvent(key, working.state, working.roster, entry);
          working.state = received.state;
          working.roster = received.roster;
          if ('line' in received && received.line) working.lines.push({ ...received.line, confirmedAt: entry.confirmedAt });
        }
      }
      working.cursor = entry.seq;
    }
    if (working.lines.length > local.lines.length) {
      const prior = working.lines;
      working.lines = trimSecureHistory(working.lines, (line) => line.author, {
        hidden: working.removedIds, queued: working.waiting,
      });
      if (transport.submitHistory && prior !== working.lines) rememberHistory(working, prior, working.lines, line => line.author, working.removedIds);
    }
    return working;
  }

  async function sync(signal?: LiveSignal) {
    const cursor = await group.update(async (value) => {
      const state = value ?? emptyRoom();
      return { state, result: { after: state.cursor, moderationAfter: state.moderationCursor ?? 0 } };
    }, () => ({ after: 0, moderationAfter: 0 }));
    if (disposed) throw new Error('MLS session closed');
    const room = lastView?.room;
    const event = signal?.event;
    if (lastView && room && !room.closed && me(room) && !room.joins.length && !room.removals.length
      && signal && event?.kind === 'message' && event.epoch === room.epoch
      && event.seq === signal.seq && event.seq === cursor.after + 1 && room.seq === cursor.after
      && signal.revision === room.revision && signal.moderationSeq === (room.moderationSeq ?? 0)
      && signal.moderationSeq === cursor.moderationAfter) {
      return applyView({ ...lastView, room: { ...room, seq: event.seq }, events: [event], moderated: [] });
    }
    return applyView(await transport.read(cursor.after, cursor.moderationAfter));
  }

  async function applyView(view: MlsView) {
    const result = await group.update(async (stored) => {
      if (disposed) throw new Error('MLS session closed');
      let local = stored ?? emptyRoom();
      // Migrate a previously prepared application packet to the same consumed ratchet state.
      if (local.pending?.command.op === 'send' && local.pending.state) {
        local = { ...local, state: local.pending.state, pending: { ...local.pending, state: undefined } };
      }
      local = await apply(local, view);
      const removals = view.moderated?.filter((event) => event.seq > (local.moderationCursor ?? 0));
      if (removals?.length) {
        local = { ...local, moderationCursor: Math.max(...removals.map((event) => event.seq)),
          removedIds: [...new Set([...(local.removedIds ?? []), ...removals.map((event) => event.id)])] };
      }
      if (view.room && local.state && local.cursor === view.room.seq && !local.pending && !local.waiting?.length
        && (local.moderationCursor ?? 0) === (view.room.moderationSeq ?? 0)) {
        const lines = expireLocalPosts(local.lines, line => line.author, local.removedIds);
        const candidate = { ...local, lines };
        if ((transport.submitHistory && rememberHistory(candidate, local.lines, lines, line => line.author, local.removedIds))
          || lines !== local.lines) local = candidate;
      }
      let conflict = false;
      if (local.pending && view.room) {
        // A pending event could only have been accepted at its original sequence.
        const { command } = local.pending;
        if (local.cursor > command.seq || (local.cursor === view.room.seq && (
          view.room.epoch !== command.epoch || (command.op === 'send' && (view.room.joins.length || view.room.removals.length))
        ))) {
          const { pending: _superseded, ...remaining } = local;
          local = remaining;
          conflict = true;
        }
      }
      return { state: local, result: { view, local, conflict } };
    });
    const { local } = result;
    if (!disposed && view.room && local.state && local.cursor === view.room.seq && !local.pending && !local.waiting?.length
      && !view.room.joins.length && !view.room.removals.length
      && (local.moderationCursor ?? 0) === (view.room.moderationSeq ?? 0)) submit(local);
    lastView = view;
    return result;
  }

  async function transmit(command: Extract<MlsCommand, {op:'send'|'commit'}>, active = () => true, view?: MlsView) {
    if (disposed || !active()) throw new Error('MLS operation was closed');
    let receipt: MlsSendReceipt | undefined;
    try {
      receipt = (await transport.execute(command)) || undefined;
    } catch (error) {
      lastView = undefined;
      // A rate limit or temporary permission change can be retried with the same packet.
      const rejected = typeof error === 'object' && error !== null && 'status' in error && error.status === 400;
      if (!isConflict(error) && !rejected) throw error;
      const result = isConflict(error) ? await sync() : undefined;
      if (result?.local.lines.some((line) => line.id === command.id && line.author === uid)) return result;
      // A known refusal with no receipt must not publish the provisional state.
      if (rejected || result?.local.pending?.command.id === command.id) {
        await group.update(async (value) => {
          const stored = value ?? emptyRoom();
          if (stored.pending?.command.id !== command.id) return { state: stored, result: undefined };
          const { pending: _failed, ...previous } = stored;
          return { state: previous, result: undefined };
        });
      }
      throw error;
    }
    const room = view?.room;
    const accepted = receipt;
    const event = accepted?.event;
    const matches = command.op === 'send' && room && accepted && event && event.kind === 'message'
      && event.id === command.id && event.author === uid && (!event.authorDevice || event.authorDevice===device) && event.wire === command.wire
      && event.seq === command.seq + 1 && event.epoch === command.epoch
      && accepted.revision === room.revision && accepted.moderationSeq === (room.moderationSeq ?? 0)
      && typeof accepted.canBan === 'boolean' && typeof accepted.canModerate === 'boolean';
    const confirmed = matches ? await applyView({ room: { ...room, seq: event.seq }, events: [event], canSend: true,
      canBan: accepted.canBan, canModerate: accepted.canModerate }) : await sync();
    if (confirmed.conflict) throw new Error('MLS send was superseded');
    if (command.op === 'send' && !confirmed.local.lines.some((line) => line.id === command.id && line.author === uid)) {
      throw new Error('MLS receipt missing');
    }
    return confirmed;
  }

  async function sendCurrent(current: Awaited<ReturnType<typeof sync>>, body: string, id: string, active = () => true) {
    const { view, local } = current;
    const existing = local.lines.find((line) => line.id === id);
    if (existing) {
      if (existing.author !== uid || existing.text !== body) throw new Error('MLS operation conflict');
      return current;
    }
    const room = view.room;
    if (!room || !me(room) || !view.canSend || room.joins.length || room.removals.length || !active()) throw new Error('MLS send permission required');
    if (local.pending?.line?.id === id && local.pending.line.text === body) return transmit(local.pending.command, active);
    const command = await group.update(async (value) => {
      if (!value?.state || value.pending || value.cursor !== room.seq || (value.waiting?.length && value.waiting[0].id !== id) || !active()) {
        throw new Error('MLS message state is busy');
      }
      const result = await encryptMlsMessage(key, value.state, room, id, uid, body);
      const command = { op: 'send' as const, ...(!notifyForMessage(body) && {silent:true as const}), id, seq: room.seq, epoch: room.epoch, wire: result.wire };
      // Keep the used generation consumed even when this packet is definitively refused.
      return { state: { ...value, state: result.state, pending: { command, line: { id, author: uid, text: body } } }, result: command };
    });
    return transmit(command, active, view);
  }

  function outgoing(local: LocalRoom) {
    return { waiting: local.waiting ?? [], uncertain: local.pending?.line?.id };
  }

  return {
    backup(keyForFile: BackupKey, scope: string, current: () => boolean, changed: (lines: MlsLine[]) => void) {
      function check() { if (disposed || !current()) throw Error('history-changed'); }
      function localMatches(local: LocalRoom | undefined, room: MlsRoom) {
        return local?.state && !local.pending && !local.waiting?.length && local.cursor === room.seq
          && (local.moderationCursor ?? 0) === (room.moderationSeq ?? 0)
          && local.roster.some(entry => entry.packageId === (me(room) || undefined)?.packageId);
      }
      return {
        save: () => network(async () => {
          check();
          const {view, local} = await sync();
          check();
          const room = view.room;
          const currentMember = room && me(room);
          if (!room || !currentMember || !currentMember.membershipStarted || room.joins.length || room.removals.length
            || !localMatches(local, room)) throw Error('history-changed');
          const checkpoint: GroupCheckpoint = {seq:room.seq, moderation:room.moderationSeq??0, member:currentMember.membershipStarted};
          const sealed = await sealHistoryBackup(keyForFile,scope,checkpoint,
            backupRows(transferable(local.lines,local.removedIds), Date.now(), checkpoint.member));
          check();
          return sealed;
        }),
        restore: (file: File) => network(async () => {
          check();
          const {checkpoint, lines} = await openHistoryBackup(keyForFile,scope,file);
          const candidate = checkpoint as Partial<GroupCheckpoint> | null;
          if (!candidate || !Number.isSafeInteger(candidate.seq) || candidate.seq! < 0
            || !Number.isSafeInteger(candidate.moderation) || candidate.moderation! < 0
            || !Number.isSafeInteger(candidate.member) || candidate.member! <= 0) throw Error('history-file');
          if (!transport.checkHistory) throw Error('history-changed');
          const view = await transport.checkHistory(candidate as GroupCheckpoint);
          check();
          const currentMember = view.room && me(view.room);
          if (!view.room || !currentMember || currentMember.membershipStarted !== candidate.member) throw Error('history-changed');
          const room = view.room;
          const {merged, added} = await group.update(async local => {
            check();
            if (!local || !localMatches(local,room)) throw Error('history-changed');
            const visible = backupRows(lines,Date.now(),candidate.member);
            const merged = mergeTransferred(local.lines,visible,local.removedIds,local.historyCandidates?.map(([id])=>id));
            const ids = new Set(local.lines.map(line => line.id));
            const added = merged.filter(line => !ids.has(line.id)).length;
            return {state: added ? {...local,lines:merged} : local,result:{merged,added}};
          });
          check();
          changed(merged);
          return added;
        }),
      };
    },
    history(room:MlsRoom,incoming?:HistoryLine[]){
      return network(()=>group.update<MlsLine[]>(async stored=>{
        if(!stored?.state || stored.pending || stored.waiting?.length || stored.cursor!==room.seq ||
          (stored.moderationCursor??0)!==(room.moderationSeq??0) || !me(room) || room.joins.length || room.removals.length ||
          (me(room)||undefined)?.packageId!==stored.roster.find(m=>m.uid===uid && m.device===device)?.packageId)
          throw Error('history-changed');
        if(!incoming) return {state:stored,result:transferable(stored.lines,stored.removedIds)};
        const lines=mergeTransferred(stored.lines,incoming,stored.removedIds,stored.historyCandidates?.map(([id])=>id));
        return {state:lines===stored.lines?stored:{...stored,lines},result:lines};
      }));
    },
    close() { disposed = true; group.close(); },
    sync(commitAutomatically = true, signal?: LiveSignal) { return network(async () => {
      const current = await sync(signal);
      const { view, local } = current;
      if (local.pending?.command.op === 'commit') return transmit(local.pending.command);
      if (commitAutomatically && !local.pending && view.room && me(view.room) && local.state && local.cursor === view.room.seq
        && (view.room.removals.length || view.room.joins.length)) {
        const room = view.room;
        const command = await group.update(async (latest) => {
          if (!latest?.state || latest.pending || latest.cursor !== room.seq) throw new Error('MLS state changed in another tab');
          const id = crypto.randomUUID();
          const result = await commitMlsChange(key, latest.state, room, id);
          const command = { op: 'commit' as const, id, seq: room.seq, epoch: room.epoch,
            revision: room.revision, wire: result.wire, ...(result.welcome && { welcome: result.welcome }) };
          return { state: { ...latest, pending: { command, state: result.state } }, result: command };
        });
        return transmit(command);
      }
      return current;
    }); },
    join() { return network(async () => {
      const latest = await sync();
      const init = !latest.view.room || latest.view.room.closed;
      const command = await group.update(async (value) => {
        const stored = value ?? emptyRoom();
        const joining = (init && !stored.initial ? undefined : stored.joining) ?? await newMlsPackage(uid, device);
        const initial = init ? stored.initial ?? await newMlsGroup(key, joining) : undefined;
        const { packageId, keyPackage } = joining.join;
        const proof = await signAction(uid, device, 0, 'mls-package', [key, packageId, keyPackage], signer);
        return { state: { ...stored, joining, initial },
          result: { op: init ? 'init' as const : 'join' as const, id: packageId, keyPackage, proof } };
      });
      await transport.execute(command);
      return sync();
    }); },
    send(body: string, id: string = crypto.randomUUID()) {
      return network(async () => sendCurrent(await sync(), body, id));
    },
    enqueue(body: string, id: string) {
      return this.enqueueMany([{ text: body, id }]);
    },
    enqueueMany(posts: {text: string; id: string}[]) {
      if (posts.some(({ text, id }) => !text.trim() || text.length > 2000 || !/^[0-9a-f-]{36}$/.test(id))) throw new Error('Invalid queued MLS message');
      return group.update(async (local) => {
        if (!local?.state) throw new Error('MLS membership required');
        const waiting = local.waiting ?? [];
        const existing = new Map([...local.lines, ...waiting, ...local.pending?.line ? [local.pending.line] : []].map(line => [line.id, line]));
        const queued = posts.flatMap(({ id, text }) => {
          const previous = existing.get(id);
          if (previous && (previous.author !== uid || previous.text !== text)) throw new Error('Message conflict');
          if (previous) return [];
          const item = { id, author: uid, text };
          existing.set(id, item);
          return [item];
        });
        if (waiting.length + queued.length > MLS_SEND_QUEUE_LIMIT) throw new Error('MLS send queue full');
        const state = queued.length ? { ...local, waiting: [...waiting, ...queued] } : local;
        return { state, result: outgoing(state) };
      });
    },
    outgoing() {
      return group.update(async (value) => {
        const state = value ?? emptyRoom();
        return { state, result: outgoing(state) };
      });
    },
    deliverNext(active: () => boolean) { return network(async () => {
      const local = await group.update(async (value) => {
        const state = value ?? emptyRoom();
        return { state, result: state };
      });
      const item = local.pending?.line ?? local.waiting?.[0];
      if (!item || !active()) return undefined;
      const cached = lastView;
      const previous = cached?.room;
      // The append transaction still verifies live permissions, membership and sequence.
      const current = cached?.canSend && previous && local.state && !local.pending && me(previous)
        && local.cursor === previous.seq && (local.moderationCursor ?? 0) === (previous.moderationSeq ?? 0)
        && !previous.joins.length && !previous.removals.length
        ? { view: cached, local, conflict: false } : await sync();
      const room = current.view.room;
      if (!room || !me(room) || !current.view.canSend || room.joins.length || room.removals.length || !active()) {
        return { ...current, held: true };
      }
      try {
        return { ...await sendCurrent(current, item.text, item.id, active), held: false };
      } catch(error) {
        // A sibling device may have won the sequence. Only retry once after
        // authoritative conflict resolution, using a fresh MLS generation.
        if (!isConflict(error) || !active() || !room.roster.some(p=>p.uid===uid && p.device!==device)) throw error;
        const refreshed=lastView;
        const next=refreshed?.room;
        if (!refreshed?.canSend || !next || !me(next) || next.joins.length || next.removals.length) throw error;
        const stored=await group.update(async value=>({state:value??emptyRoom(),result:value}));
        if (!stored || stored.cursor!==next.seq || stored.pending || stored.waiting?.[0]?.id!==item.id) throw error;
        return {...await sendCurrent({view:refreshed,local:stored,conflict:false},item.text,item.id,active),held:false};
      }
    }); },
    leave() { return network(async () => {
      await transport.execute({ op: 'leave' });
      return sync().catch((error) => { if (!isAbsent(error)) throw error; return undefined; });
    }); },
    ban(target: string) { return network(async () => {
      await transport.execute({ op: 'ban', target });
      return sync();
    }); },
  };
}
