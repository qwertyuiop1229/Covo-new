import { canAccessServerChannel } from './serverAdmin';
import type { SecurityStore, SecurityTransaction } from './store';
import { platformIdPattern } from './platformAdmin';
import { reportPermissions, reportReasons, reportStates, type ReportActivity, type ReportDetail, type ReportInput,
  type ReportMessage, type ReportOperation, type ReportPage, type ReportState, type ReportSummary } from '../../../src/types/reports';

const messageId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const reportId = /^\d{13}-[a-f0-9-]{36}$/;
const pageSize = 20;
const dayMs = 86_400_000;
const dayUserLimit = 3;
const dayTotalLimit = 50;
const keyForTime = (now: number) => String(9_999_999_999_999 - now).padStart(13, '0') + '-' + crypto.randomUUID();

export class ReportError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function requireReport(value: unknown, status: number, code: string): asserts value {
  if (!value) throw new ReportError(status, code);
}

function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key));
}
function id(value: unknown, pattern = platformIdPattern): value is string {
  return typeof value === 'string' && pattern.test(value);
}
function isStatus(value: unknown): value is ReportState {
  return typeof value === 'string' && Object.hasOwn(reportStates, value);
}

function message(value: unknown): value is ReportMessage {
  return object(value, ['id', 'author', 'excerpt']) && id(value.id, messageId) && id(value.author)
    && typeof value.excerpt === 'string' && value.excerpt.length <= 2000;
}

function parseReport(value: unknown): ReportInput {
  requireReport(object(value, ['room', 'reason', 'target', 'context']) && typeof value.reason === 'string'
    && Object.hasOwn(reportReasons, value.reason) && message(value.target) && Array.isArray(value.context)
    && value.context.length <= 2 && value.context.every(message), 400, 'invalid-report');
  const room = value.room;
  requireReport(object(room, ['kind', 'thread', 'server', 'channel']), 400, 'invalid-report');
  const dm = room.kind === 'dm' && object(room, ['kind', 'thread']) && id(room.thread, /^[A-Za-z0-9_-]{3,260}$/);
  const mls = room.kind === 'mls' && object(room, ['kind', 'server', 'channel']) && id(room.server) && id(room.channel);
  requireReport(dm || mls, 400, 'invalid-report');
  const messages = [value.target, ...value.context];
  requireReport(new Set(messages.map((entry) => entry.id)).size === messages.length
    && (dm || messages.every(({ excerpt }) => excerpt.trim())), 400, 'invalid-report');
  return value as ReportInput;
}

function parseOperation(value: unknown): ReportOperation {
  requireReport(object(value, ['op', 'after', 'status', 'id', 'revision']), 400, 'invalid-report-action');
  if (value.op === 'list' && object(value, ['op', 'after', 'status'])
    && (value.after === undefined || id(value.after, reportId)) && (value.status === undefined || isStatus(value.status))) {
    return value as ReportOperation;
  }
  if (value.op === 'open' && object(value, ['op', 'id']) && id(value.id, reportId)) return value as ReportOperation;
  requireReport(value.op === 'update' && object(value, ['op', 'id', 'revision', 'status']) && id(value.id, reportId)
    && typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 0 && isStatus(value.status),
  400, 'invalid-report-action');
  return value as ReportOperation;
}

async function verifyReferences(txn: SecurityTransaction, uid: string, input: ReportInput) {
  const { room, target, context } = input;
  const messages = [target, ...context];
  if (room.kind === 'dm') {
    const root = 'dmThreads/' + room.thread;
    const thread = await txn.read(root);
    const peers = thread?.participantIds;
    requireReport(Array.isArray(peers) && peers.length === 2 && peers.includes(uid), 404, 'report-target-unavailable');
    for (const [index, event] of (await Promise.all(messages.map(async ({ id }) => {
      if(!thread?.linkedDelivery) return txn.read(root+'/encryptedMessages/'+id);
      return await txn.read(root+'/linkedMessages/'+id) ?? txn.read(root+'/encryptedMessages/'+id);
    }))).entries()) {
      const entry = messages[index];
      requireReport(event?.id === entry.id && event.sender === entry.author && peers.includes(event.sender)
        && peers.includes(event.recipient) && event.sender !== event.recipient, 404, 'report-target-unavailable');
    }
    return;
  }
  const root = 'servers/' + room.server;
  const channelPath = root + '/channels/' + room.channel;
  const mlsPath = channelPath + '/mls/state';
  const [server, member, channel, state, ban] = await Promise.all([
    txn.read(root), txn.read(root + '/members/' + uid), txn.read(channelPath), txn.read(mlsPath), txn.read(root + '/bans/' + uid),
  ]);
  requireReport(server && !server.deleting && !server.suspended && member && !ban && channel
    && ['text', 'announcement'].includes(channel.type) && Array.isArray(state?.roster), 404, 'report-target-unavailable');
  const inherited = channel.parentId ? await txn.read(root + '/channels/' + channel.parentId) : channel;
  const rosterMember = state.roster.find((entry: { uid?: string;device?:string }) => entry.uid === uid && !state.removals?.includes(uid+':'+entry.device));
  const joinedAt = typeof member.joinedAt?.toMillis === 'function' ? member.joinedAt.toMillis() : Date.parse(member.joinedAt?.value ?? '');
  requireReport(inherited && !inherited.parentId && canAccessServerChannel(server.ownerId === uid, member, inherited)
    && rosterMember && Number.isSafeInteger(rosterMember.since)
    && (!(member.mlsMembershipVersion === 1 || rosterMember.membershipStarted !== undefined)
      || (Number.isFinite(joinedAt) && joinedAt === rosterMember.membershipStarted)), 404, 'report-target-unavailable');
  for (const [index, event] of (await Promise.all(messages.map(({ id }) => txn.read(mlsPath + '/events/' + id)))).entries()) {
    const entry = messages[index];
    requireReport(event?.id === entry.id && event.kind === 'message' && event.author === entry.author
      && Number.isSafeInteger(event.seq) && event.seq >= rosterMember.since, 404, 'report-target-unavailable');
  }
}

function summary(id: string, raw: Record<string, any>): ReportSummary {
  return { id, kind: raw.kind, reason: raw.reason, createdAt: raw.createdAt, status: raw.status, revision: raw.revision };
}

export function createReportService(db: SecurityStore, now = Date.now) {
  return {
    async submit(uid: string, body: unknown) {
      const input = parseReport(body);
      requireReport(id(uid) && input.target.author !== uid, 400, 'invalid-report');
      const keyData = JSON.stringify([uid, input.room.kind,
        input.room.kind === 'dm' ? input.room.thread : [input.room.server, input.room.channel], input.target.id]);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(keyData));
      const key = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const receiptPath = 'reportReceipts/' + key;
      const at = now();
      const day = Math.floor(at / dayMs);
      const caseId = keyForTime(at);
      const quotaPath = 'reportQuotas/' + uid;
      return db.transaction(async (txn) => {
        const [receipt, userQuota, globalQuota] = await Promise.all([
          txn.read(receiptPath), txn.read(quotaPath), txn.read('reportLimits/intake'),
        ]);
        if (receipt && id(receipt.id, reportId)) return { id: receipt.id, duplicate: true };
        const personal = userQuota?.day === day ? userQuota.count : 0;
        const total = globalQuota?.day === day ? globalQuota.count : 0;
        requireReport(personal < dayUserLimit && total < dayTotalLimit, 429, 'report-daily-limit');
        await verifyReferences(txn, uid, input);
        txn.create('reports/' + caseId, { kind: input.room.kind, reason: input.reason, status: 'open', createdAt: at, revision: 0 });
        txn.create('reports/' + caseId + '/evidence/submission', { ...input, reporter: uid });
        txn.create(receiptPath, { id: caseId });
        txn.set(quotaPath, { day, count: personal + 1 });
        txn.set('reportLimits/intake', { day, count: total + 1 });
        return { id: caseId, duplicate: false };
      });
    },
    async manage(uid: string, body: unknown): Promise<ReportPage | ReportDetail | undefined> {
      const op = parseOperation(body);
      requireReport(id(uid), 403, 'report-access-denied');
      const at = now();
      const auditKey = keyForTime(at);
      return db.transaction(async (txn) => {
        const grant = await txn.read('platformAdmins/' + uid);
        requireReport(grant?.active === true && grant.permissions?.[reportPermissions.read] === true
          && (op.op !== 'update' || grant.permissions?.[reportPermissions.manage] === true), 403, 'report-access-denied');
        if (op.op === 'list') {
          const rows = await txn.list('reports', pageSize + 1,
            op.status ? { field: 'status', operator: 'equal', value: op.status } : undefined, op.after ?? '');
          const entries = rows.slice(0, pageSize).map(({ id, data }) => summary(id, data));
          return { entries, next: rows.length > pageSize ? entries.at(-1)!.id : null };
        }
        const root = 'reports/' + op.id;
        const record = await txn.read(root);
        requireReport(record, 404, 'report-not-found');
        const current = summary(op.id, record);
        if (op.op === 'update') {
          requireReport(current.revision === op.revision, 409, 'report-changed');
          if (current.status === op.status) return;
          txn.set(root, { ...record, status: op.status, revision: current.revision + 1 });
          txn.create(root + '/history/' + auditKey, { at, actor: uid, action: 'updated', status: op.status } satisfies ReportActivity);
          return;
        }
        const [data, history] = await Promise.all([
          txn.read(root + '/evidence/submission'), txn.list(root + '/history', 9, undefined, ''),
        ]);
        requireReport(data && id(data.reporter), 404, 'report-not-found');
        const input = parseReport({ room: data.room, reason: data.reason, target: data.target, context: data.context });
        const opened = { at, actor: uid, action: 'opened' } satisfies ReportActivity;
        txn.create(root + '/history/' + auditKey, opened);
        return { ...current, ...input, reporter: data.reporter, history: [opened, ...history.map(({ data }) => data as ReportActivity)] };
      });
    },
  };
}
