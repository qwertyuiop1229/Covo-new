import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { DiagnosticResult } from '../../security-server/diagnosticInbox';
import type { DiagnosticExport, DiagnosticOperation, PlatformDiagnosticPage } from '../../../../src/types/platformDiagnostics';
import { DIAGNOSTIC_RETENTION_MS, type DiagnosticReport } from '../../../../src/security/diagnosticSchema';

const report: DiagnosticReport = {
  schema: 1, appVersion: '0.0.0',
  environment: {
    os: 'windows', browser: 'chrome', display: 'browser', network: 'online',
    indexedDbAvailable: true, serviceWorkerControlled: false,
  },
  errors: [{ source: 'react', code: 'render-failed', firstMinute: '2026-12-13T00:03Z', lastMinute: '2026-12-13T00:06Z', count: 2 }],
};

test('SQLite inbox accepts repeated manual reports across devices, retries safely and expires via alarm', { timeout: 30_000 }, async (t) => {
  const workerRequire = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url));
  const { Miniflare, convertV4MiniflareOptions } = workerRequire('miniflare');
  const { build } = workerRequire('esbuild');
  const bundle = await build({
    bundle: true, write: false, format: 'esm', stdin: {
      resolveDir: process.cwd(), contents: `
        import { DiagnosticInbox } from './security-server/diagnosticInbox.ts';
        export class TestInbox extends DiagnosticInbox {
          constructor(state) {
            const sqlBefore=state.storage.sql;
            if(!sqlBefore.exec("PRAGMA table_info(reports)").toArray().length){
              sqlBefore.exec("CREATE TABLE reports (uid TEXT NOT NULL,id TEXT NOT NULL,day INTEGER NOT NULL,expiresAt INTEGER NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'new',PRIMARY KEY(uid,id),UNIQUE(uid,day))");
              sqlBefore.exec("CREATE INDEX reports_by_day ON reports(day)");
              sqlBefore.exec("INSERT INTO reports VALUES ('legacy','fixture',0,1,'{}','reviewed')");
            }
            super(state);
            const migrated=state.storage.sql.exec("SELECT status FROM reports WHERE uid='legacy'").toArray()[0];
            if(migrated && migrated.status!=='reviewed') throw new Error('Migration lost status');
            state.storage.sql.exec("DELETE FROM reports WHERE uid='legacy'");
            this.testStorage = state.storage;
            this.selects = 0;
            const sql = this.sql;
            this.sql = { exec: (query, ...args) => {
              if (query.startsWith('SELECT')) this.selects++;
              return sql.exec(query, ...args);
            }};
          }
          async fetch(request) {
            const path = new URL(request.url).pathname;
            if (path === '/expire-test') {
              this.testStorage.sql.exec("UPDATE reports SET expiresAt = ? WHERE uid = 'same-account'", Date.now() - 1000);
              return new Response(null, { status: 204 });
            }
            if (path === '/alarm-test') {
              await this.testStorage.setAlarm(Date.now() + 25);
              return new Response(null, { status: 204 });
            }
            if (path === '/counts') {
              const rows = this.testStorage.sql.exec('SELECT uid FROM reports').toArray();
              return Response.json({ total: rows.length, target: rows.some((row) => row.uid === 'same-account') });
            }
            const before = this.selects;
            const response = await super.fetch(request);
            response.headers.set('x-test-selects', String(this.selects - before));
            return response;
          }
        }
        export default {
          fetch(request, env) {
            return env.INBOX.get(env.INBOX.idFromName('inbox-v1')).fetch(request);
          }
        };
      `,
    },
  });
  const runtime = new Miniflare(convertV4MiniflareOptions({
    name: 'diagnostics', host: '127.0.0.1', cf: false, modules: true, script: bundle.outputFiles[0].text,
    durableObjects: { INBOX: { className: 'TestInbox', useSQLite: true } },
  }));
  t.after(() => runtime.dispose());
  const submit = (uid: string, id = crypto.randomUUID(), payload = report): Promise<DiagnosticResult> =>
    runtime.dispatchFetch('https://inbox.local/submit', {
      method: 'POST', body: JSON.stringify({ uid, submission: { id, report: payload } }),
    }).then((response: Response) => response.json());
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const concurrent = await Promise.all(ids.map((id) => submit('same-account', id)));
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [201, 201]);
  const acceptedIndex = concurrent.findIndex((result) => result.status === 201);
  const accepted = concurrent[acceptedIndex];
  assert.ok(accepted.status === 201);
  assert.ok(Math.abs(accepted.expiresAt - Date.now() - DIAGNOSTIC_RETENTION_MS) < 5000);
  const acceptedId = ids[acceptedIndex];
  assert.deepEqual(await submit('same-account', acceptedId), { ...accepted, status: 200 });
  assert.equal((await submit('same-account', acceptedId, { ...report, errors: [] })).status, 409);
  const batch = await Promise.all(Array.from({ length: 99 }, (_, index) => submit('test-' + index)));
  assert.ok(batch.every((result) => result.status === 201));
  assert.equal((await submit('global-overflow')).status, 201);
  const manage = (operation: DiagnosticOperation): Promise<Response> => runtime.dispatchFetch('https://inbox.local/manage', {
    method: 'POST', body: JSON.stringify(operation),
  });
  const onePage = await manage({ op: 'list', filters: { uid: 'same-account', source: 'react' } });
  assert.equal(onePage.headers.get('x-test-selects'), '1');
  const single = await onePage.json() as PlatformDiagnosticPage;
  assert.deepEqual(single.versions, [{ version: '0.0.0', reports: 2, occurrences: 4, firstExpiry: Math.min(...concurrent.map(r=>r.status===201?r.expiresAt:Infinity)) }]);
  const multiple = await manage({ op: 'list', filters: { source: 'react', version: '0.0.0' } });
  assert.equal(multiple.headers.get('x-test-selects'), '2');
  const first = await multiple.json() as PlatformDiagnosticPage;
  assert.equal(first.entries.length, 20);
  assert.ok(first.next);
  assert.equal(first.versions[0].reports, 102);
  assert.equal(first.versions[0].occurrences, 204);
  const next = await (await manage({ op: 'list', filters: { source: 'react', version: '0.0.0' }, after: first.next })).json() as PlatformDiagnosticPage;
  assert.equal(next.entries.length, 20);
  assert.ok(next.entries.every(({ id }) => first.entries.every((entry) => entry.id !== id)));
  const filter = { uid: 'same-account', source: 'react' as const };
  const target = { uid: filter.uid, id: acceptedId, expiresAt: accepted.expiresAt };
  const update = { op: 'status' as const, target, status: 'reviewed' as const, expected: 'new' as const };
  const revisions = await Promise.all([manage(update), manage(update)]);
  assert.deepEqual(revisions.map(({ status }) => status).sort(), [204, 409]);
  const exported = await (await manage({ op: 'export', targets: [target] })).json() as DiagnosticExport;
  assert.deepEqual(exported.entries, [{ expiresAt: target.expiresAt, report, status: 'reviewed' }]);
  assert.equal((await runtime.dispatchFetch('https://inbox.local/expire-test')).status, 204);
  const expiredList = await (await manage({ op: 'list', filters: filter })).json() as PlatformDiagnosticPage;
  assert.deepEqual(expiredList.entries, []);
  assert.deepEqual(expiredList.versions, []);
  assert.deepEqual(((await (await manage({ op: 'export', targets: [target] })).json()) as DiagnosticExport).entries, []);
  assert.equal((await manage(update)).status, 404);
  assert.equal((await runtime.dispatchFetch('https://inbox.local/alarm-test')).status, 204);
  const counts = async (): Promise<{ total: number; target: boolean }> =>
    (await runtime.dispatchFetch('https://inbox.local/counts')).json();
  for (let i = 0; i < 50 && (await counts()).target; i++) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.deepEqual(await counts(), { total: 100, target: false });
  const automatic=async(id:string)=>await (await runtime.dispatchFetch('https://inbox.local/submit',{
    method:'POST',body:JSON.stringify({uid:'auto-user',submission:{automatic:true,id,report}})
  })).json() as DiagnosticResult;
  const firstAuto=crypto.randomUUID();
  assert.equal((await automatic(firstAuto)).status,201);
  assert.equal((await automatic(firstAuto)).status,200);
  for(let i=1;i<12;i++) assert.equal((await automatic(crypto.randomUUID())).status,201);
  assert.equal((await automatic(crypto.randomUUID())).status,201);
});
