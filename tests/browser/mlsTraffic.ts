import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestListener, Server } from 'node:http';

type RequestTrace = {
  role?: string;
  method: string;
  status?: number;
  firestore: Record<string, number>;
  documents: number;
  readBatchSizes: number[];
  writes: number;
  requestBodyBytes: number;
};

export function observeMlsTraffic(server: Server, firestoreOrigin: string, includeRegistration=false) {
  const context = new AsyncLocalStorage<RequestTrace>();
  const records: RequestTrace[] = [];
  const paths=new WeakMap<RequestTrace,string[]>();
  const originalFetch = globalThis.fetch;
  const handle = server.listeners('request')[0] as RequestListener;
  const observe: RequestListener = (request, response) => {
    const registration=includeRegistration && (request.url==='/security/v1/registration' || request.url==='/security/v1/platform/access');
    const lifecycle=process.env.COVO_HISTORY_BENCH && request.url==='/security/v1/lifecycle';
    const linked=process.env.COVO_LINKED_BENCH?.startsWith('replace') && request.url==='/security/v1/linked-dm';
    if (!registration && !lifecycle && !linked && !request.url?.startsWith('/security/v1/mls/')) return handle.call(server, request, response);
    const record: RequestTrace = { method: request.method ?? '', firestore: {}, documents: 0, readBatchSizes: [], writes: 0, requestBodyBytes: 0 };
    response.once('finish', () => { record.status = response.statusCode; });
    records.push(record);
    context.run(record, () => handle.call(server, request, response));
  };
  server.removeListener('request', handle).on('request', observe);
  globalThis.fetch = (input, init) => {
    const record = context.getStore();
    if (record && typeof input === 'string' && input.startsWith(firestoreOrigin + '/v1/') && typeof init?.body === 'string') {
      const operation = input.slice(input.lastIndexOf(':') + 1);
      record.firestore[operation] = (record.firestore[operation] ?? 0) + 1;
      record.requestBodyBytes += Buffer.byteLength(init.body);
      if (operation === 'batchGet' || operation === 'commit') {
        const body = JSON.parse(init.body) as { documents?: unknown[]; writes?: unknown[] };
        if (operation === 'batchGet') {
          record.readBatchSizes.push(body.documents?.length ?? 0);
          const names=paths.get(record)??[];
          for(const name of body.documents??[])names.push(String(name).split('/documents/').pop()!);
          paths.set(record,names);
        }
        record.documents += body.documents?.length ?? 0;
        record.writes += body.writes?.length ?? 0;
      }
    }
    return originalFetch(input, init);
  };
  return {
    identify(role: string) { const record = context.getStore(); if (record) record.role = role; },
    mark: () => records.length,
    paths:(record:RequestTrace)=>paths.get(record)??[],
    since(mark: number) { return records.slice(mark); },
    stop() {
      globalThis.fetch = originalFetch;
      server.removeListener('request', observe).on('request', handle);
    },
  };
}
