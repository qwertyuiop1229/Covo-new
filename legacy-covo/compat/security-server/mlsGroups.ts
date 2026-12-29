import { agree, validBatch } from './historyRetention';
import { canRestoreGroupBackup, type GroupCheckpoint } from '../../../src/crypto/historyBackup';
import { canSendAccountMessages } from './accountAccess';
import { canAccessServerChannel, serverRoleLimit } from './serverAdmin';
import type { SecurityStore, SecurityTransaction } from './store';
import { FirestoreRequestError } from './restStore';
import { verifyAction, type SignedAction } from '../../../src/crypto/deviceLifecycle';
import { isDeviceId } from '../../../src/crypto/deviceKeys';
import { MLS_LIMIT, removed, canAddMlsDevice, nextMlsRoster, readMlsPackage, validateMlsWelcome, validateMlsWire,
  type MlsEvent, type MlsRoom, type MlsSendReceipt, type MlsView } from '../../../src/crypto/mlsGroup';

export class GroupAccessError extends Error {
  constructor(readonly status: number) { super('Group operation denied'); }
}
interface Actor { uid: string; device: string; multi?:boolean }
type StoredRoom = MlsRoom & { receiptRosterV1?: boolean; grant?: string; recentPosts?: Record<string, number[]>; latestEventId?: string; delivery?: Record<string, number> };
const postWindowMs = 10_000;
const maxPostsPerWindow = 8;

function membershipStarted(member: Record<string, any>): number | undefined {
  const joined = member.joinedAt;
  const millis = typeof joined?.toMillis === 'function' ? joined.toMillis() : Date.parse(joined?.value ?? '');
  return Number.isFinite(millis) ? Math.floor(millis) : undefined;
}
const uuid = /^[0-9a-f-]{36}$/;
const identifier = /^[A-Za-z0-9_-]{1,128}$/;
function must(value: unknown, status = 403): asserts value {
  if (!value) throw new GroupAccessError(status);
}
function wire(value: unknown, max = 32_000): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}
function hasShape(input: Record<string, unknown>, keys: string[]) {
  return Object.keys(input).length === keys.length && keys.every((key) => Object.hasOwn(input, key));
}

export function createMlsGroupService(db: SecurityStore) {
  function refs(server: string, channel: string) {
    must(identifier.test(server) && identifier.test(channel), 400);
    const root = 'servers/' + server;
    const channelRef = root + '/channels/' + channel;
    return { root, channelRef, signalRef: channelRef + '/mls/signal', roomRef: channelRef + '/mls/state', group: server + '/' + channel };
  }
  async function readRoomEvents(txn: SecurityTransaction, roomRef: string, room: StoredRoom, after: number) {
    if (after >= room.seq) return [];
    const path = roomRef + '/events';
    // The room and its head are written atomically. Larger gaps and older
    // rooms still use the ordered cursor query.
    if (after === room.seq - 1 && room.latestEventId && uuid.test(room.latestEventId)) {
      const event = await txn.read(path + '/' + room.latestEventId);
      if (event?.seq === room.seq && event.id === room.latestEventId) return [event];
    }
    return txn.readEvents(path, after);
  }
  function saveRoom(txn: SecurityTransaction, references: ReturnType<typeof refs>, room: StoredRoom, event?: MlsEvent) {
    // Cover a full 2,000-character UTF-8 post or attachment metadata, never the file,
    // a welcome or a commit. Oversized packets still use authenticated delta sync.
    const inline = event?.kind === 'message' && event.wire.length <= 12_000
      && room.roster.every(member => member.membershipStarted !== undefined);
    delete room.delivery;
    delete room.receiptRosterV1;
    // Keep the author feed independent of the message counter. Every membership
    // mutation (including a ban) updates this allowlist in the same transaction.
    if (!room.grant || event?.kind !== 'message') {
      room.grant = crypto.randomUUID();
      const devices = room.closed ? [] : room.roster.filter(p =>
        !removed(room, p) && !room.bans.includes(p.uid));
      txn.set(references.channelRef + '/mls/receiptAccess', {
        grant: room.grant,
        epoch: room.epoch,
        delivery: Object.fromEntries(devices.map(p => [p.uid + ':' + p.device, p.membershipStarted ?? -1])),
      });
    }
    txn.set(references.roomRef, room);
    txn.set(references.signalRef, { seq: room.seq, revision: room.revision,
      ...(!room.closed && (room.joins.length || event?.kind === 'commit') && !room.removals.length &&
        new Set([...room.roster, ...room.joins].map(p=>p.uid)).size < MLS_LIMIT && { accepting: true }),
      ...(inline && { grant: room.grant, event, moderationSeq: room.moderationSeq ?? 0 }) });
  }
  async function currentDevice(txn: SecurityTransaction, uid: string) {
    const lifecycle = await txn.read('deviceLifecycle/' + uid);
    if (lifecycle) {
      const ids:string[]=lifecycle.deliveryDevices ?? [lifecycle.activeDeviceId];
      return ids.length<=2 ? ids.filter(id=>lifecycle.devices?.[id]?.revoked===false) : [];
    }
    const legacy = await txn.read('cryptoIdentities/' + uid);
    return legacy?.firstDeviceId ? [legacy.firstDeviceId] : [];
  }
  async function deviceSignatureKey(txn: SecurityTransaction, actor: Actor) {
    const lifecycle = await txn.read('deviceLifecycle/' + actor.uid);
    if (lifecycle) return lifecycle.devices?.[actor.device]?.keys?.deviceSigningPublicKey;
    const registered = await txn.read('cryptoIdentities/' + actor.uid + '/devices/' + actor.device);
    return registered?.deviceSigningPublicKey;
  }
  async function readContext(txn: SecurityTransaction, actor: Actor, server: string, channel: string, cursor?:number, attachmentRead = false) {
    must(identifier.test(actor.uid) && isDeviceId(actor.device));
    const reference = refs(server, channel);
    const { root, channelRef, roomRef } = reference;
    const [guild, channelDoc, membership, saved, device, maySendAccount] = await Promise.all([
      txn.read(root), txn.read(channelRef), txn.read(root + '/members/' + actor.uid),
      txn.read(roomRef), currentDevice(txn, actor.uid), attachmentRead ? false : canSendAccountMessages(txn, actor.uid),
    ]);
    must(guild && guild.deleting !== true && guild.suspended !== true && membership && channelDoc && device.includes(actor.device)
      && ['text', 'announcement'].includes(channelDoc.type));
    const owner = typeof guild.ownerId === 'string' ? guild.ownerId : undefined;
    const inherited = channelDoc.parentId ? await txn.read(root + '/channels/' + channelDoc.parentId) : channelDoc;
    must(inherited && !inherited.parentId && canAccessServerChannel(owner === actor.uid, membership, inherited));
    const memberData = membership;
    const permissions = memberData.permissions;
    const canAdminister = owner === actor.uid || permissions?.administrator === true;
    const timedOut = Number(memberData.timeoutUntil) > Date.now();
    const canBan = !timedOut && (canAdminister || permissions?.kickMembers === true);
    const canSend = maySendAccount && !timedOut && (canAdminister || !Object.hasOwn(memberData, 'permissions') || permissions?.sendMessages === true);
    const canModerate = owner === actor.uid || (!timedOut && (canAdminister || permissions?.manageMessages === true));
    const room = saved as StoredRoom | undefined;
    let reconciled = false;
    if (room && !room.closed) {
      // A catch-up for an already admitted device can read committed events
      // after checking its own current membership. Every write and idle
      // reconciliation still checks all participants in the transaction.
      const self = room.roster.find(p=>p.uid===actor.uid && p.device===actor.device);
      if (attachmentRead) {
        must(self && !removed(room, self) &&
          ((self.membershipStarted === undefined && membership.mlsMembershipVersion !== 1) ||
            (self.membershipStarted !== undefined && self.membershipStarted === membershipStarted(membership))));
        return { ...reference, room, canBan, canSend, canModerate, owner, membership, reconciled };
      }
      if (actor.multi && cursor!==undefined && cursor>0 && cursor<room.seq &&
          !room.joins.length && !room.removals.length && self &&
          ((self.membershipStarted===undefined && membership.mlsMembershipVersion!==1) ||
           (self.membershipStarted!==undefined && self.membershipStarted===membershipStarted(membership)))) {
        return {...reference,room,canBan,canSend,canModerate,owner,membership,reconciled};
      }
      const rows = [...room.roster, ...room.joins];
      const accounts = new Map(await Promise.all([...new Set(rows.map(p=>p.uid))].map(async uid=>{
        const [member,active]=uid===actor.uid ? [membership,device] : await Promise.all([
          txn.read(root+'/members/'+uid), currentDevice(txn,uid),
        ]);
        return [uid,{member,active}] as const;
      })));
      const invalid = (person:typeof rows[number])=>{
        const {member,active}=accounts.get(person.uid)!;
        const membershipChanged = member && (member.mlsMembershipVersion === 1 || person.membershipStarted !== undefined)
          && (person.membershipStarted === undefined || membershipStarted(member) !== person.membershipStarted);
        return !member || !active.includes(person.device) || room.bans.includes(person.uid) || membershipChanged
          || !canAccessServerChannel(owner === person.uid, member, inherited);
      };
      const removals = [...new Set([...room.removals,...room.roster.filter(invalid).map(entry=>
        room.roster.some(other=>other.uid===entry.uid && !invalid(other)) ? entry.uid+':'+entry.device : entry.uid)])];
      must(actor.multi!==false || (accounts.size===rows.length && !removals.some(key=>key.includes(':'))),409);
      const joins = room.joins.filter(entry=>!invalid(entry) && (entry.expiresAt ?? Infinity) > Date.now());
      if (removals.length !== room.removals.length || joins.length !== room.joins.length) {
        room.removals = removals;
        room.joins = joins;
        room.revision++;
        reconciled = true;
      }
      if (room.roster.every((entry) => removed(room,entry))) {
        room.closed = true;
        room.revision++;
        reconciled = true;
      }
    }
    return { ...reference, room, canBan, canSend, canModerate, owner, membership, reconciled };
  }
  return {
    async authorizeAttachment(actor: Actor, server: string, channel: string, upload: boolean) {
      return db.transaction(async (txn) => {
        const { room, canSend } = await readContext(txn, actor, server, channel, undefined, !upload);
        must(room && !room.closed && !room.bans.includes(actor.uid));
        const member = room.roster.find(entry => entry.uid === actor.uid && entry.device === actor.device);
        must(member && !removed(room, member));
        if (upload) must(canSend && !room.joins.length && !room.removals.length);
      });
    },
    async checkHistory(actor: Actor, server: string, channel: string, checkpoint: GroupCheckpoint): Promise<MlsView> {
      return db.transaction(async txn => {
        const ctx = await readContext(txn,actor,server,channel,undefined,true);
        const room = ctx.room;
        must(room && checkpoint.seq <= room.seq && room.seq - checkpoint.seq <= 40
          && (room.moderationSeq ?? 0) === checkpoint.moderation,409);
        const events = checkpoint.seq === room.seq ? [] : await txn.readEvents(ctx.roomRef+'/events',checkpoint.seq) as MlsEvent[];
        const {recentPosts: _recentPosts, latestEventId: _latestEventId, delivery: _delivery, receiptRosterV1: _receiptRoster, grant: _grant, ...publicRoom} = room;
        const view = {room:publicRoom,events,canBan:ctx.canBan,canSend:ctx.canSend,canModerate:ctx.canModerate};
        must(canRestoreGroupBackup(checkpoint,view,actor.uid,actor.device),409);
        return {...view,events:[]};
      });
    },
    async read(actor: Actor, server: string, channel: string, cursor: number, moderationAfter?: number): Promise<MlsView> {
      return db.transaction(async (txn) => {
        const ctx = await readContext(txn, actor, server, channel,cursor);
        const room = ctx.room;
        must(!room?.bans.includes(actor.uid));
        const member = room?.roster.find((entry) => entry.uid === actor.uid && entry.device === actor.device);
        const events: MlsEvent[] = [];
        let moderated: MlsView['moderated'];
        if (room && !room.closed && member && !removed(room,member)) {
          const after = Math.max(cursor, member.since - 1);
          const [eventRows, moderationRows] = await Promise.all([
            readRoomEvents(txn, ctx.roomRef, room, after),
            moderationAfter !== undefined && moderationAfter < (room.moderationSeq ?? 0)
              ? txn.readEvents(ctx.roomRef + '/moderation', moderationAfter) : undefined,
          ]);
          for (const row of eventRows) {
            const event = row as MlsEvent;
            const { welcome, ...publicEvent } = event;
            events.push(event.seq===member.since && event.joins?.includes(actor.uid) && welcome ? { ...publicEvent, welcome } : publicEvent);
          }
          moderated = moderationRows?.map(({ id, seq }) => ({ id, seq }));
        }
        if (ctx.reconciled && room) saveRoom(txn, ctx, room);
        const { recentPosts: _recentPosts, latestEventId: _latestEventId, delivery: _delivery, receiptRosterV1: _receiptRoster, grant: _grant, ...publicRoom } = room ?? {};
        return { room: room ? publicRoom as MlsRoom : null, events, canBan: ctx.canBan, canSend: ctx.canSend,
          canModerate: ctx.canModerate, ...(moderated && { moderated }) };
      });
    },
    async execute(actor: Actor, server: string, channel: string, raw: unknown, notify?: (targets:string[],event:string)=>void): Promise<MlsSendReceipt | void> {
      must(raw && typeof raw === 'object' && !Array.isArray(raw), 400);
      const body = raw as Record<string, unknown>;
      let targets:string[] = [];
      const write = (checkExisting: boolean) => db.transaction(async (txn) => {
        const ctx = await readContext(txn, actor, server, channel);
        const { roomRef, group, canBan } = ctx;
        const room = ctx.room;
        must(!room?.bans.includes(actor.uid));
        if (body.op === 'init' || body.op === 'join') {
          must(hasShape(body, ['op', 'id', 'keyPackage', 'proof']) && typeof body.id === 'string' && uuid.test(body.id) && wire(body.keyPackage, 4096), 400);
          const id = body.id;
          const packet = readMlsPackage(body.keyPackage, { uid: actor.uid, device: actor.device, packageId: id });
          const joined = membershipStarted(ctx.membership);
          const joining = { ...packet, ...(joined !== undefined && { membershipStarted: joined }) };
          const claimed = roomRef + '/packages/' + id;
          const prior = await txn.read(claimed);
          if (prior) {
            must(prior.uid === actor.uid && prior.device === actor.device && prior.keyPackage === joining.keyPackage);
            return;
          }
          const proof = body.proof as SignedAction;
          const signingKey = await deviceSignatureKey(txn, actor);
          must(proof?.operation === 'mls-package' && proof.uid === actor.uid && proof.deviceId === actor.device
            && proof.revision === 0 && JSON.stringify(proof.payload) === JSON.stringify([group, id, body.keyPackage])
            && typeof signingKey === 'string' && await verifyAction(proof, signingKey));
          if (body.op === 'init') {
            must(ctx.canSend);
            must(!room || room.closed, 409);
            const { keyPackage: _key, ...member } = joining;
            const seq = room?.seq ?? 0;
            saveRoom(txn, ctx, { roster: [{ ...member, ...(room && { since: seq + 1, initializesRoom: true }) }],
              joins: [], removals: [], bans: room?.bans ?? [], epoch: 0, revision: room ? room.revision + 1 : 0, seq, closed: false,
              ...(room?.moderationSeq && { moderationSeq: room.moderationSeq }) } satisfies MlsRoom);
          } else {
            must(room && !room.closed && canAddMlsDevice(room,actor.uid,actor.device) && (actor.multi!==false || !room.roster.some(m=>m.uid===actor.uid)), 409);
            saveRoom(txn, ctx, { ...room, joins: [...room.joins, { ...joining, expiresAt: Date.now() + 60 * 60_000 }], revision: room.revision + 1 });
          }
          txn.create(claimed, { uid: actor.uid, device: actor.device, keyPackage: joining.keyPackage });
          return;
        }
        must(room && !room.closed, 409);
        const member = room.roster.find((entry) => entry.uid === actor.uid && entry.device === actor.device);
        if (body.op === 'retention') {
          must(member && !ctx.reconciled && !room.joins.length && !room.removals.length);
          must(hasShape(body, ['op','ids']) && validBatch(body.ids), 400);
          await agree(txn, roomRef, room.roster.map(m => [m.uid, m.device, m.packageId]), actor.uid, body.ids, room.seq,undefined,actor.device);
          return;
        }
        if (body.op === 'leave' || body.op === 'ban') {
          const isBan = body.op === 'ban';
          must(isBan ? hasShape(body, ['op', 'target']) && canBan : hasShape(body, ['op']), isBan ? 403 : 400);
          const target = isBan ? body.target : actor.uid;
          must(typeof target === 'string' && identifier.test(target) && (!isBan || (target !== actor.uid && target !== ctx.owner)), 400);
          const included = room.roster.some((entry) => entry.uid === target);
          const queued = room.joins.some((entry) => entry.uid === target);
          must(included || queued, 409);
          if (isBan && actor.uid !== ctx.owner) {
            const targetMember = await txn.read(ctx.root + '/members/' + target);
            must(targetMember && targetMember.role !== 'owner' && targetMember.permissions?.administrator !== true, 403);
            const roles = await txn.list(ctx.root + '/roles', serverRoleLimit + 1);
            must(roles.length <= serverRoleLimit, 409);
            const rank = (ids: unknown) => Math.max(-1, ...roles.filter((role) => Array.isArray(ids) && ids.includes(role.id))
              .map((role) => Number(role.data.position)));
            must(rank(ctx.membership.roleIds) > rank(targetMember.roleIds));
          }
          if (included && !room.removals.includes(target)) room.removals.push(target);
          if (isBan) {
            must(!room.bans.includes(target), 409);
            room.bans.push(target);
            txn.create(ctx.root + '/audit/' + crypto.randomUUID(), {
              action: 'channelBan', channelId: channel, actorId: actor.uid, targetId: target, at: Date.now(),
            });
          }
          room.joins = room.joins.filter((entry) => entry.uid !== target);
          room.revision++;
          room.closed = room.roster.every((entry) => removed(room,entry));
          saveRoom(txn, ctx, room);
          return;
        }
        must(member && !removed(room,member));
        must((body.op === 'send' || body.op === 'commit') && typeof body.id === 'string' && uuid.test(body.id) && wire(body.wire), 400);
        const eventRef = roomRef + '/events/' + body.id;
        const current = body.epoch === room.epoch && body.seq === room.seq;
        // Fresh posts use the atomic create precondition. Looking up an event
        // first is needed for a replay, a commit, or an ID collision.
        if (checkExisting || !current || body.op === 'commit') {
          const previous = await txn.read(eventRef);
          if (previous) {
            must(previous.author === actor.uid && (!previous.authorDevice || previous.authorDevice===actor.device) && previous.wire === body.wire, 409);
            return;
          }
        }
        must(current, 409);
        const kind = body.op === 'send' ? 'message' : 'commit';
        must(validateMlsWire(group, room.epoch, kind, body.wire), 400);
        const event: MlsEvent = { id: body.id, kind, seq: room.seq + 1, epoch: room.epoch, author: actor.uid, authorDevice:actor.device, wire: body.wire };
        if (kind === 'message') {
          must(ctx.canSend);
          must(hasShape(body, ['op', 'id', 'seq', 'epoch', 'wire', ...(body.silent===true?['silent']:[])]), 400);
          must(!room.removals.length && !room.joins.length, 409);
          const now = Date.now();
          event.confirmedAt = now;
          const recent = Object.entries(room.recentPosts ?? {}).flatMap(([uid, timestamps]) => {
            const current = timestamps.filter((sent) => sent > now - postWindowMs);
            return current.length && room.roster.some((entry) => entry.uid === uid) ? [[uid, current] as const] : [];
          });
          const actorPosts = recent.find(([uid]) => uid === actor.uid)?.[1] ?? [];
          must(actorPosts.length < maxPostsPerWindow, 429);
          room.recentPosts = Object.fromEntries([...recent, [actor.uid, [...actorPosts, now]]]);
        } else {
          const add = !room.removals.length && room.joins.length > 0;
          must(hasShape(body, ['op', 'id', 'seq', 'epoch', 'revision', 'wire', ...(add ? ['welcome'] : [])]), 400);
          must(body.revision === room.revision && (add || room.removals.length > 0), 409);
          const roster = nextMlsRoster(room);
          if (add) {
            must(wire(body.welcome, 64_000) && validateMlsWelcome(body.welcome), 400);
            event.welcome = body.welcome;
            event.joins = [room.joins[0].uid];
            room.joins = room.joins.slice(1);
          } else room.removals = [];
          event.roster = roster;
          room.roster = roster;
          event.epoch = ++room.epoch;
          room.revision++;
        }
        room.seq = event.seq;
        room.latestEventId = event.id;
        saveRoom(txn, ctx, room, event);
        txn.create(eventRef, event);
        if (kind === 'message' && !body.silent) targets = [...new Set(room.roster.map(m=>m.uid))].filter(uid=>uid!==actor.uid);
        if (kind === 'message') return { event, revision: room.revision, moderationSeq: room.moderationSeq ?? 0,
          canBan: ctx.canBan, canModerate: ctx.canModerate };
      });
      const receipt = await write(false).catch(error => {
        const duplicate = error instanceof FirestoreRequestError ? error.status === 'ALREADY_EXISTS'
          : (error as { code?: unknown } | null)?.code === 6;
        if (body.op !== 'send' || !duplicate) throw error;
        return write(true);
      });
      if (receipt) notify?.(targets, receipt.event.id);
      return receipt;
    },
  };
}
