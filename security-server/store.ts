import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { platformAuditFields, type PlatformAuditQuery } from './platformAudit';

export interface SecurityTransaction {
  read(path: string): Promise<Record<string, any> | undefined>;
  list(path: string, limit: number, contains?: { field: string; value: string; operator?: 'equal' },
    afterId?: string, idsOnly?: boolean): Promise<Array<{ id: string; data: Record<string, any> }>>;
  delete(path: string): void;
  hasNewerDm?(root: string, after: Date, linked?:boolean): Promise<boolean>;
  latestDmMessageId?(path: string): Promise<string | null>;
  readEvents(path: string, after: number): Promise<Record<string, any>[]>;
  readPlatformAudit(query: PlatformAuditQuery): Promise<Array<{ id: string; data: Record<string, any> }>>;
  listDeletionChannels(path: string): Promise<string[]>;
  listServerReferences(server: string, limit: number): Promise<string[]>;
  listReadReceipts?(uid: string, limit: number, authored?: boolean): Promise<Array<{ path: string; readers: string[] }>>;
  set(path: string, value: object): void;
  create(path: string, value: object): void;
}

export interface SecurityStore {
  read?(path: string): Promise<Record<string, any> | undefined>;
  transaction<T>(work: (txn: SecurityTransaction) => Promise<T>): Promise<T>;
}

export function firestoreSecurityStore(db: Firestore): SecurityStore {
  return {
    read: async (path) => (await db.doc(path).get()).data(),
    transaction: (work) => db.runTransaction((txn) => work({
      read: async (path) => (await txn.get(db.doc(path))).data(),
      list: async (path, limit, contains, afterId, idsOnly) => {
        const collection = db.collection(path);
        let query = contains ? collection.where(contains.field, contains.operator === 'equal' ? '==' : 'array-contains', contains.value) : collection;
        if (afterId !== undefined) query = query.orderBy(FieldPath.documentId());
        if (afterId) query = query.startAfter(afterId);
        if (idsOnly) query = query.select();
        return (await txn.get(query.limit(limit))).docs.map((doc) => ({ id: doc.id, data: doc.data() }));
      },
      delete: (path) => { txn.delete(db.doc(path)); },
      hasNewerDm: async (root, after, linked) => (await txn.get(db.collection(root + (linked?'/linkedMessages':'/encryptedMessages'))
        .where('createdAt', '>', after).limit(100).count())).data().count >= 100,
      latestDmMessageId: async path => (await txn.get(db.collection(path).orderBy('createdAt','desc')
        .orderBy(FieldPath.documentId(),'desc').select().limit(1))).docs[0]?.id ?? null,
      readEvents: async (path, after) => {
        const page = await txn.get(db.collection(path).where('seq', '>', after).orderBy('seq').limit(40));
        return page.docs.map((doc) => doc.data());
      },
      readPlatformAudit: async ({ action, after, limit }) => {
        let query = db.collection('platformAudit').select(...platformAuditFields)
          .orderBy('at', 'desc').orderBy(FieldPath.documentId(), 'desc').limit(limit);
        if (action) query = query.where('action', '==', action);
        if (after) query = query.startAfter(after.at, after.id);
        return (await txn.get(query)).docs.map((doc) => ({ id: doc.id, data: doc.data() }));
      },
      listDeletionChannels: async (path) => (await db.collection(path).listDocuments()).slice(0, 1).map((ref) => ref.id),
      listServerReferences: async (server, limit) => (await txn.get(db.collectionGroup('joinedServers')
        .where('serverId', '==', server).select().limit(limit))).docs.map((doc) => doc.ref.path),
      listReadReceipts: async (uid, limit, authored) => (await txn.get(db.collectionGroup('readReceipts')
        .where(authored ? 'author' : 'readers', authored ? '==' : 'array-contains', uid).select('readers').limit(limit))).docs
        .map((doc) => ({ path: doc.ref.path, readers: doc.get('readers') as string[] })),
      set: (path, value) => { txn.set(db.doc(path), value); },
      create: (path, value) => { txn.create(db.doc(path), value); },
    })),
  };
}
