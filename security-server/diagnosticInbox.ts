import { DIAGNOSTIC_RETENTION_MS, parseDiagnosticSubmission, type DiagnosticSubmission } from '../src/security/diagnosticSchema';
import { summarizeDiagnostics } from '../src/types/platformDiagnostics';
import type { DiagnosticOperation, DiagnosticPosition, DiagnosticQuery, DiagnosticStatus, PlatformDiagnostic, PlatformDiagnosticPage } from '../src/types/platformDiagnostics';

export type DiagnosticResult = { status: 201 | 200; expiresAt: number }
  | { status: 429; retryAfter: number } | { status: 409 };
export type SubmitDiagnostic = (uid: string, submission: DiagnosticSubmission) => Promise<DiagnosticResult>;
export type ManageDiagnostics = (operation: DiagnosticOperation) => Promise<Response>;

const dayMs = 24 * 60 * 60 * 1000;
const dailyLimit = 100;
const pageSize = 20;
type StoredDiagnostic = DiagnosticPosition & { status: DiagnosticStatus; payload: string };

interface DiagnosticSql {
  exec<T extends Record<string, string | number>>(query: string, ...parameters: (string | number)[]): { toArray(): T[] };
}
interface DiagnosticState {
  storage: {
    sql: DiagnosticSql;
    transactionSync<T>(work: () => T): T;
    getAlarm(): Promise<number | null>;
    setAlarm(time: number): Promise<void>;
  };
}

// A single SQLite Durable Object makes the per-account and global limits atomic.
export class DiagnosticInbox {
  private readonly sql: DiagnosticSql;

  constructor(private readonly state: DiagnosticState) {
    this.sql = state.storage.sql;
    this.state.storage.transactionSync(()=>{
      const columns=this.sql.exec<{name:string}>('PRAGMA table_info(reports)').toArray();
      if(columns.some(c=>c.name==='automatic')) return;
      if(columns.length) this.sql.exec('ALTER TABLE reports RENAME TO reports_legacy');
      this.sql.exec(`CREATE TABLE reports (
        uid TEXT NOT NULL, id TEXT NOT NULL, day INTEGER NOT NULL,
        expiresAt INTEGER NOT NULL, payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new', automatic INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (uid,id)
      )`);
      if(columns.length) {
        const status=columns.some(c=>c.name==='status')?'status':"'new'";
        this.sql.exec('INSERT INTO reports(uid,id,day,expiresAt,payload,status) SELECT uid,id,day,expiresAt,payload,'+status+' FROM reports_legacy');
        this.sql.exec('DROP TABLE reports_legacy');
      }
      this.sql.exec('CREATE INDEX reports_by_day ON reports(day,automatic,uid)');
      this.sql.exec('CREATE INDEX reports_by_expiry ON reports(expiresAt)');
    });
  }

  async fetch(request: Request): Promise<Response> {
    // This class is accessible only through the Worker binding. The Worker authenticates
    // and validates the report before calling it.
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if(new URL(request.url).pathname==='/purge-account'){
      const {uid}=await request.json() as {uid?:string};
      if(typeof uid!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid))return new Response(null,{status:400});
      this.sql.exec('DELETE FROM reports WHERE uid = ?',uid);
      return new Response(null,{status:204});
    }
    if (new URL(request.url).pathname === '/manage') {
      const operation = await request.json() as DiagnosticOperation;
      if (operation.op === 'status') return this.updateStatus(operation);
      return operation.op === 'export' ? this.export(operation.targets) : this.read(operation);
    }
    const { uid, submission } = await request.json() as { uid: string; submission: DiagnosticSubmission };
    const result = await this.submit(uid, submission);
    return Response.json(result);
  }

  private async submit(uid: string, submission: DiagnosticSubmission): Promise<DiagnosticResult> {
    const now = Date.now();
    const day = Math.floor(now / dayMs);
    const auto=submission.automatic?1:0;
    const expiresAt = now + DIAGNOSTIC_RETENTION_MS;
    const payload = JSON.stringify(submission.report);
    // Ensure there is a durable expiration wake-up before accepting a report.
    await this.schedule(expired => Math.min(expired, expiresAt));
    return this.state.storage.transactionSync(() => {
      const prior = this.sql.exec<{ payload: string; expiresAt: number }>(
        'SELECT payload, expiresAt FROM reports WHERE uid = ? AND id = ? AND expiresAt > ?', uid, submission.id, now,
      ).toArray()[0];
      if (prior) return prior.payload === payload ? { status: 200, expiresAt: prior.expiresAt } : { status: 409 };
      if (!auto) {
        const today = this.sql.exec<{ count: number }>('SELECT COUNT(*) AS count FROM reports WHERE day = ? AND automatic = ?', day,auto).toArray()[0];
        const submitted = this.sql.exec<{count:number}>('SELECT COUNT(*) AS count FROM reports WHERE uid=? AND day=? AND automatic=?',uid,day,auto).toArray()[0];
        if (today.count >= dailyLimit || submitted.count >= 1) {
          return { status: 429, retryAfter: Math.max(1, Math.ceil(((day + 1) * dayMs - now) / 1000)) };
        }
      }
      this.sql.exec('DELETE FROM reports WHERE uid = ? AND id = ? AND expiresAt <= ?', uid, submission.id, now);
      this.sql.exec('INSERT INTO reports (uid, id, day, expiresAt, payload, automatic) VALUES (?, ?, ?, ?, ?, ?)',
        uid, submission.id, day, expiresAt, payload,auto);
      return { status: 201, expiresAt };
    });
  }

  private read(query: DiagnosticQuery): Response {
    const now = Date.now();
    const { uid, status, version, source } = query.filters;
    const where = ['expiresAt > ?'];
    const parameters: (number | string)[] = [now];
    if (uid) { where.push('uid = ?'); parameters.push(uid); }
    if (status) { where.push('status = ?'); parameters.push(status); }
    if (version) { where.push("json_extract(payload, '$.appVersion') = ?"); parameters.push(version); }
    if (source) {
      where.push("EXISTS (SELECT 1 FROM json_each(payload, '$.errors') WHERE json_extract(value, '$.source') = ?)");
      parameters.push(source);
    }
    const filter = where.join(' AND ');
    const pageParameters = [...parameters];
    if (query.after) {
      where.push('(expiresAt, uid, id) < (?, ?, ?)');
      pageParameters.push(query.after.expiresAt, query.after.uid, query.after.id);
    }
    const rows = this.sql.exec<StoredDiagnostic>(
      'SELECT uid, id, expiresAt, status, payload FROM reports WHERE ' + where.join(' AND ')
      + ' ORDER BY expiresAt DESC, uid DESC, id DESC LIMIT ?', ...pageParameters, pageSize + 1,
    ).toArray();
    const entries = this.project(rows.slice(0, pageSize));
    const last = rows.length > pageSize ? rows[pageSize - 1] : undefined;
    const countSource = source ? " WHERE json_extract(value, '$.source') = ?" : '';
    const versions = !query.after && !last ? summarizeDiagnostics(entries, source) : this.sql.exec<PlatformDiagnosticPage['versions'][number]>(
      `SELECT json_extract(payload, '$.appVersion') AS version, COUNT(*) AS reports,
        SUM((SELECT COALESCE(SUM(json_extract(value, '$.count')), 0)
             FROM json_each(payload, '$.errors')${countSource})) AS occurrences, MIN(expiresAt) AS firstExpiry
        FROM reports WHERE ${filter} GROUP BY version ORDER BY reports DESC, version ASC`,
      ...(source ? [source, ...parameters] : parameters),
    ).toArray();
    return Response.json({ asOf: now, entries, versions, next: last ? { expiresAt: last.expiresAt, uid: last.uid, id: last.id } : null });
  }

  private project(rows: StoredDiagnostic[]): PlatformDiagnostic[] {
    return rows.flatMap(({ payload, ...row }) => {
      const safe = parseDiagnosticSubmission({ id: row.id, report: JSON.parse(payload) });
      if (!safe || (row.status !== 'new' && row.status !== 'reviewed')) return [];
      return [{ ...row, report: safe.report }];
    });
  }

  private export(targets: DiagnosticPosition[]): Response {
    const now = Date.now();
    const rows = this.sql.exec<StoredDiagnostic>(
      `SELECT reports.uid, reports.id, reports.expiresAt, reports.status, reports.payload
       FROM json_each(?) AS target JOIN reports
       ON reports.uid = json_extract(target.value, '$.uid') AND reports.id = json_extract(target.value, '$.id')
       WHERE reports.expiresAt = json_extract(target.value, '$.expiresAt') AND reports.expiresAt > ?
       ORDER BY target.key`, JSON.stringify(targets), now,
    ).toArray();
    const entries = this.project(rows).map(({ expiresAt, status, report }) => ({ expiresAt, status, report }));
    return Response.json({ asOf: now, entries });
  }

  private updateStatus(operation: Extract<DiagnosticOperation, { op: 'status' }>): Response {
    const { uid, id, expiresAt } = operation.target;
    const now = Date.now();
    return this.state.storage.transactionSync(() => {
      const row = this.sql.exec<{ status: string }>(
        'SELECT status FROM reports WHERE uid = ? AND id = ? AND expiresAt = ? AND expiresAt > ?', uid, id, expiresAt, now,
      ).toArray()[0];
      if (!row) return new Response(null, { status: 404 });
      if (row.status !== operation.expected) return new Response(null, { status: 409 });
      this.sql.exec('UPDATE reports SET status = ? WHERE uid = ? AND id = ?', operation.status, uid, id);
      return new Response(null, { status: 204 });
    });
  }

  private async schedule(earliest: (current: number) => number) {
    const alarm = await this.state.storage.getAlarm();
    const next = earliest(alarm ?? Infinity);
    if (Number.isFinite(next) && next !== alarm) await this.state.storage.setAlarm(next);
  }

  async alarm() {
    const now = Date.now();
    this.sql.exec('DELETE FROM reports WHERE expiresAt <= ?', now);
    const next = this.sql.exec<{ expiresAt: number }>('SELECT expiresAt FROM reports ORDER BY expiresAt LIMIT 1').toArray()[0];
    if (next) await this.schedule(current => Math.min(current, next.expiresAt));
  }
}
