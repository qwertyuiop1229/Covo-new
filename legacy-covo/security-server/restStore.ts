import type { SecurityStore, SecurityTransaction } from './store';
import { platformAuditFields } from './platformAudit';

type Fields = Record<string, Value>;
type Value =
  | { nullValue: null } | { booleanValue: boolean } | { stringValue: string }
  | { integerValue: string } | { doubleValue: number } | { timestampValue: string }
  | { arrayValue: { values?: Value[] } } | { mapValue: { fields?: Fields } };
type Document = { fields?: Fields };
type BatchGetRow = { transaction?: string; found?: Document & { name: string }; missing?: string };
type Write = { update: Document & { name: string }; currentDocument?: { exists: false } } | { delete: string };

class FirestoreTimestamp {
  constructor(readonly value: string) {}
}

function encode(value: unknown): Value {
  if (value === null) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (value instanceof FirestoreTimestamp) return { timestampValue: value.value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (value && typeof value === 'object') return { mapValue: { fields: encodeFields(value) } };
  throw new Error('Unsupported Firestore field');
}

function encodeFields(value: object): Fields {
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, encode(field)]));
}

function decode(value: Value): unknown {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) {
    const integer = Number(value.integerValue);
    if (!Number.isSafeInteger(integer)) throw new Error('Unsafe Firestore integer');
    return integer;
  }
  if ('doubleValue' in value) return value.doubleValue;
  if ('timestampValue' in value) return new FirestoreTimestamp(value.timestampValue);
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decode);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  throw new Error('Unsupported Firestore field');
}

function decodeFields(fields?: Fields): Record<string, any> {
  return Object.fromEntries(Object.entries(fields ?? {}).map(([key, value]) => [key, decode(value)]));
}

export class FirestoreRequestError extends Error {
  constructor(readonly status: string) { super('Firestore request failed: ' + status); }
}

interface Options {
  project: string;
  database?: string;
  token: () => Promise<string>;
  emulatorOrigin?: string;
}

export function restSecurityStore({ project, database = '(default)', token, emulatorOrigin }: Options): SecurityStore {
  if (!/^[a-z0-9-]+$/.test(project) || !/^(?:[a-z0-9-]+|\(default\))$/.test(database)) {
    throw new Error('Invalid Firestore configuration');
  }
  const origin = emulatorOrigin ?? 'https://firestore.googleapis.com';
  const collection = 'projects/' + project + '/databases/' + database + '/documents';
  const url = origin + '/v1/' + collection;

  return {
    async read(path) {
      const parts = path.split('/');
      if (parts.length % 2 !== 0 || parts.some(part => !part || part === '.' || part === '..')) {
        throw new Error('Invalid Firestore document path');
      }
      const response = await fetch(url + '/' + parts.map(encodeURIComponent).join('/'), {
        headers: { Authorization: 'Bearer ' + await token() }, redirect: 'manual', signal: AbortSignal.timeout(8000),
      });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new FirestoreRequestError(String(response.status));
      return decodeFields((await response.json() as Document).fields);
    },
    async transaction(work) {
      const headers = { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' };
        async function request<T>(route: string, body?: object): Promise<T> {
        const response = await fetch(url + route, {
            ...(body && { method: 'POST', body: JSON.stringify(body) }), headers, redirect: 'manual', signal: AbortSignal.timeout(8000),
        });
        if (response.ok) return await response.json() as T;
        const detail = await response.json().catch(() => null) as { error?: { status?: string } } | null;
        throw new FirestoreRequestError(detail?.error?.status ?? String(response.status));
      }

      let retryTransaction: string | undefined;
      for (let attempt = 0; ; attempt++) {
        const options = { readWrite: retryTransaction ? { retryTransaction } : {} };
        let transaction: Promise<string> | undefined;
        function transactionId(value: { transaction?: string } | undefined) {
          if (!value?.transaction) throw new FirestoreRequestError('INCOMPLETE_TRANSACTION');
          return value.transaction;
        }
        const post = request;
        function ensureTransaction() {
          return transaction ??= post<{ transaction: string }>(':beginTransaction', { options }).then(transactionId);
        }
        async function readBatch(documents: string[]) {
          if (transaction) return post<BatchGetRow[]>(':batchGet', { documents, transaction: await transaction });
          // Start the transaction with its first read, using the same read-write consistency for later operations.
          const rows = post<BatchGetRow[]>(':batchGet', { documents, newTransaction: options });
          transaction = rows.then((result) => transactionId(result[0]));
          await transaction;
          return rows;
        }
        const writes: Write[] = [];
        function addWrite(path: string, value: object, create = false) {
          writes.push({
            update: { name: collection + '/' + path, fields: encodeFields(value) },
            ...(create && { currentDocument: { exists: false } }),
          });
        }
        type Data = Awaited<ReturnType<SecurityTransaction['read']>>;
        const reads = new Map<string, Promise<Data>>();
        let waiting = new Map<string, { resolve: (value: Data) => void; reject: (error: unknown) => void }>();
        async function batchReads() {
          const batch = waiting;
          waiting = new Map();
          try {
            const rows = await readBatch([...batch.keys()]);
            for (const row of rows) {
              const entry = batch.get(row.found?.name ?? row.missing ?? '');
              if (!entry) continue;
              entry.resolve(row.found ? decodeFields(row.found.fields) : undefined);
              batch.delete(row.found?.name ?? row.missing ?? '');
            }
            for (const entry of batch.values()) entry.reject(new Error('Firestore document read was incomplete'));
          } catch (error) {
            for (const entry of batch.values()) entry.reject(error);
          }
        }
        const txn: SecurityTransaction = {
          read(path) {
            const name = collection + '/' + path;
            const previous = reads.get(name);
            if (previous) return previous;
            const promise = new Promise<Data>((resolve, reject) => {
              if (waiting.size === 0) queueMicrotask(batchReads);
              waiting.set(name, { resolve, reject });
            });
            reads.set(name, promise);
            return promise;
          },
          async list(path, limit, contains, afterId, idsOnly) {
            const slash = path.lastIndexOf('/');
            const parent = slash < 0 ? '' : '/' + path.slice(0, slash);
            const rows = await post<Array<{ document?: Document & { name: string } }>>(parent + ':runQuery', {
              transaction: await ensureTransaction(),
              structuredQuery: {
                from: [{ collectionId: path.slice(slash + 1) }], limit,
                ...(idsOnly && { select: { fields: [{ fieldPath: '__name__' }] } }),
                ...(afterId !== undefined && { orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }] }),
                ...(afterId && { startAt: { values: [{ referenceValue: collection + '/' + path + '/' + afterId }], before: false } }),
                ...(contains && { where: { fieldFilter: { field: { fieldPath: contains.field }, op: contains.operator === 'equal' ? 'EQUAL' : 'ARRAY_CONTAINS', value: encode(contains.value) } } }),
              },
            });
            return rows.flatMap(({ document }) => document ? [{ id: document.name.slice(document.name.lastIndexOf('/') + 1), data: decodeFields(document.fields) }] : []);
          },
          delete: (path) => { writes.push({ delete: collection + '/' + path }); },
          async hasNewerDm(root, after, linked) {
            const rows = await post<Array<{ result?: { aggregateFields?: { total?: { integerValue?: string } } } }>>(
              '/' + root + ':runAggregationQuery', {
                transaction: await ensureTransaction(),
                structuredAggregationQuery: {
                  structuredQuery: { from: [{ collectionId: linked?'linkedMessages':'encryptedMessages' }], limit: 100,
                    where: { fieldFilter: { field: { fieldPath: 'createdAt' }, op: 'GREATER_THAN', value: encode(after) } } },
                  aggregations: [{ alias: 'total', count: {} }],
                },
              });
            return rows.some(row => Number(row.result?.aggregateFields?.total?.integerValue) >= 100);
          },
          async latestDmMessageId(path) {
            const slash = path.lastIndexOf('/');
            const rows = await post<Array<{document?: Document & {name: string}}>>('/' + path.slice(0, slash) + ':runQuery', {
              transaction: await ensureTransaction(),
              structuredQuery: {
                from: [{ collectionId: path.slice(slash + 1) }], limit: 1,
                select: { fields: [{ fieldPath: '__name__' }] },
                orderBy: ['createdAt','__name__'].map(fieldPath => ({ field: { fieldPath }, direction: 'DESCENDING' })),
              },
            });
            return rows.find(row => row.document)?.document?.name.split('/').at(-1) ?? null;
          },
          async readEvents(path, after) {
            const slash = path.lastIndexOf('/');
            const rows = await post<Array<{ document?: Document }>>('/' + path.slice(0, slash) + ':runQuery', {
              transaction: await ensureTransaction(),
              structuredQuery: {
                from: [{ collectionId: path.slice(slash + 1) }],
                where: { fieldFilter: { field: { fieldPath: 'seq' }, op: 'GREATER_THAN', value: encode(after) } },
                orderBy: [{ field: { fieldPath: 'seq' }, direction: 'ASCENDING' }],
                limit: 40,
              },
            });
            return rows.flatMap(({ document }) => document ? [decodeFields(document.fields)] : []);
          },
          async readPlatformAudit({ action, after, limit }) {
            const rows = await post<Array<{ document?: Document & { name: string } }>>(':runQuery', {
              transaction: await ensureTransaction(),
              structuredQuery: {
                from: [{ collectionId: 'platformAudit' }], limit,
                select: { fields: platformAuditFields.map((fieldPath) => ({ fieldPath })) },
                orderBy: ['at', '__name__'].map((fieldPath) => ({ field: { fieldPath }, direction: 'DESCENDING' })),
                ...(action && { where: { fieldFilter: { field: { fieldPath: 'action' }, op: 'EQUAL', value: encode(action) } } }),
                ...(after && { startAt: { before: false, values: [
                  encode(after.at), { referenceValue: collection + '/platformAudit/' + after.id },
                ] } }),
              },
            });
            return rows.flatMap(({ document }) => document ? [{ id: document.name.slice(document.name.lastIndexOf('/') + 1),
              data: decodeFields(document.fields) }] : []);
          },
          async listDeletionChannels(path) {
            // The server is already frozen. Concurrent deletion steps contend on the job document.
            const params = new URLSearchParams({ showMissing: 'true', pageSize: '1', 'mask.fieldPaths': 'id' });
            const list = await request<{ documents?: { name: string }[]; nextPageToken?: string }>('/' + path + '?' + params);
            if (!list.documents?.length && list.nextPageToken) throw new Error('Incomplete channel listing');
            return (list.documents ?? []).map(({ name }) => name.slice(name.lastIndexOf('/') + 1));
          },
          async listServerReferences(server, limit) {
            const list = await post<Array<{ document?: { name: string } }>>(':runQuery', {
              transaction: await ensureTransaction(),
              structuredQuery: { from: [{ collectionId: 'joinedServers', allDescendants: true }], limit,
                select: { fields: [{ fieldPath: '__name__' }] },
                where: { fieldFilter: { field: { fieldPath: 'serverId' }, op: 'EQUAL', value: encode(server) } } },
            });
            return list.flatMap(({ document }) => document ? [document.name.slice(collection.length + 1)] : []);
          },
          async listReadReceipts(uid, limit, authored) {
            const rows = await post<Array<{ document?: Document & { name: string } }>>(':runQuery', {
              transaction: await ensureTransaction(),
              structuredQuery: {
                from: [{ collectionId: 'readReceipts', allDescendants: true }], limit,
                select: { fields: [{ fieldPath: 'readers' }] },
                where: { fieldFilter: { field: { fieldPath: authored ? 'author' : 'readers' }, op: authored ? 'EQUAL' : 'ARRAY_CONTAINS', value: encode(uid) } },
              },
            });
            return rows.flatMap(({ document }) => document ? [{
              path: document.name.slice(collection.length + 1),
              readers: decodeFields(document.fields).readers as string[],
            }] : []);
          },
          set: addWrite,
          create: (path, value) => addWrite(path, value, true),
        };
        try {
          const result = await work(txn);
          await post(':commit', { transaction: await ensureTransaction(), writes });
          return result;
        } catch (error) {
          const id = await transaction?.catch(() => undefined);
          if (id) await post(':rollback', { transaction: id }).catch(() => undefined);
          if (!(error instanceof FirestoreRequestError && error.status === 'ABORTED') || attempt >= 4) throw error;
          retryTransaction = id;
          await new Promise((resolve) => setTimeout(resolve, (120 << attempt) * (1 + Math.random())));
        }
      }
    },
  };
}
