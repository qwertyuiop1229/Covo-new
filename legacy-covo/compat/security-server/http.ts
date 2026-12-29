import type { PresenceAccess } from './presenceAccess';
import type {createLegacyAccountCleanup} from './legacyServerData';
import { linkedDirectory, LinkedDenied } from './linkedDirectory';
import { notifyDm, type PushCall, type Schedule } from './push';
import { confirmDmHistory, validBatch } from './historyRetention';
import { createRecoverySupportReader } from './recoverySupport';
import { AccountDeletionError, createAccountDeletion } from './accountDeletion';
import { createPlatformStorageReader, StorageListError } from './platformStorage';
import { createServiceOperations, ServiceOperationError } from './serviceOperations';
import { matchesManualAdmission, accountGuard, AccountAccessError, createAccountAccessService, expireAccountSessions, sessionIsCurrent } from './accountAccess';
import { createReportService, ReportError } from './reports';
import { createServerAdminService, ServerAdminError } from './serverAdmin';
import { createPlatformAdminReader, createPlatformGrantReader, createPlatformGrantWriter, PlatformGrantError } from './platformAdmin';
import { createPlatformAuditReader, parsePlatformAuditQuery } from './platformAudit';
import { createPlatformServerWriter } from './platformServer';
import { createPlatformServerDeletion } from './platformServerDeletion';
import { createPlatformServerAdministrationReader } from './platformServerAdministration';
import type { Auth } from 'firebase-admin/auth';
import type { SecurityStore } from './store';
import type { ManageDiagnostics, SubmitDiagnostic } from './diagnosticInbox';
import { canAccessPlatformDiagnostics, parsePlatformDiagnostic } from './platformDiagnostics';
import { DIAGNOSTIC_MAX_BYTES, parseDiagnosticSubmission } from '../../../src/security/diagnosticSchema';
import { createAttachmentHandler, type AttachmentStorage } from './attachments';
import { createRequestLimiter } from './requestLimits';
import { createMlsGroupService, GroupAccessError } from './mlsGroups';
import { createLifecycleService, LifecycleRejected } from './lifecycle';

class InvalidRequest extends Error {
  constructor(readonly status: number) { super('Invalid request'); }
}

async function readJson(request: Request, maxBytes = 96 * 1024): Promise<unknown> {
  if (Number(request.headers.get('Content-Length')) > maxBytes) throw new InvalidRequest(413);
  if (!request.body) throw new InvalidRequest(400);
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new InvalidRequest(413);
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error instanceof InvalidRequest ? error : new InvalidRequest(400);
  } finally {
    reader.releaseLock();
  }
}

export function createSecurityHandler(auth: Auth, db: SecurityStore, origin: string, attachmentStorage?: AttachmentStorage,
  cleanupLegacyServer?: (server: string) => Promise<void>, submitDiagnostic?: SubmitDiagnostic, manageDiagnostics?: ManageDiagnostics,
  storageCursorKey?: Promise<CryptoKey>, push?: PushCall, registrationKey?:Promise<CryptoKey>, purgeDiagnostics?:(uid:string)=>Promise<void>,
  legacyAccountCleanup?:ReturnType<typeof createLegacyAccountCleanup>, persistOriginalMlsDevice = false, presence?: PresenceAccess) {
  const readRecoverySupport = createRecoverySupportReader(db);
  const accountAccess = createAccountAccessService(db,undefined,undefined,registrationKey,registrationKey?async uid=>{
    const account=await auth.getUser(uid);
    return account.emailVerified && !account.disabled ? account.email : undefined;
  }:undefined,presence);
  const deleteAccount = createAccountDeletion(db, async uid=>{
    try{
      if(push && !(await push({op:'purge',uid})).ok)throw Error();
    }catch{throw new AccountDeletionError(503,'deletion-notifications-unavailable');}
    try{await purgeDiagnostics?.(uid);}
    catch{throw new AccountDeletionError(503,'deletion-diagnostics-unavailable');}
    try{await auth.deleteUser(uid);}
    catch(error){
      const code=(error as {code?:string}).code;
      if(code!=='auth/user-not-found')throw new AccountDeletionError(403,'deletion-auth-self-required');
    }
  }, attachmentStorage,legacyAccountCleanup,presence);
  const operations = createServiceOperations(db);
  const readStorage = createPlatformStorageReader(db, attachmentStorage, storageCursorKey);
  const admin = createServerAdminService(db);
  const platform = createPlatformAdminReader(db);
  const updatePlatformGrant = createPlatformGrantWriter(db);
  const readPlatformGrant = createPlatformGrantReader(db);
  const readPlatformAudit = createPlatformAuditReader(db);
  const updatePlatformServer = createPlatformServerWriter(db);
  const deletePlatformServer = createPlatformServerDeletion(db, cleanupLegacyServer);
  const readPlatformAdministration = createPlatformServerAdministrationReader(db);
  const reports = createReportService(db);
  const limit = createRequestLimiter();

  return async (request: Request, schedule?: Schedule) => {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const match = /^\/security\/v1\/mls\/([^/]+)\/([^/]+)\/?$/i.exec(pathname);
    const retention = /^\/security\/v1\/retention\/([A-Za-z0-9_-]{3,260})$/.exec(pathname);
    const attachment = /^\/security\/v1\/attachments\/([A-Za-z0-9_-]{3,260})(?:\/([a-f0-9-]+))?$/.exec(pathname);
    const groupAttachment = /^\/security\/v1\/group-attachments\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})(?:\/([a-f0-9-]+))?$/.exec(pathname);
    const adminRoute = /^\/security\/v1\/servers\/([A-Za-z0-9_-]{1,128})\/admin$/.exec(pathname);
    const platformRoute = pathname === '/security/v1/platform/servers';
    const auditRoute = pathname === '/security/v1/platform/audit';
    const platformServerRoute = /^\/security\/v1\/platform\/servers\/([A-Za-z0-9_-]{1,128})$/.exec(pathname);
    const platformAdminRoute = /^\/security\/v1\/platform\/servers\/([A-Za-z0-9_-]{1,128})\/administration$/.exec(pathname);
    const deletionRoute = /^\/security\/v1\/platform\/servers\/([A-Za-z0-9_-]{1,128})\/deletion$/.exec(pathname);
    const grantRoute = /^\/security\/v1\/platform\/grants\/([A-Za-z0-9_-]{1,128})$/.exec(pathname);
    const diagnosticRoute = pathname === '/security/v1/diagnostics';
    const diagnosticManagement = pathname === '/security/v1/platform/diagnostics';
    const reportIntake = pathname === '/security/v1/reports';
    const reportManagement = pathname === '/security/v1/platform/reports';
    const accountDeletion = pathname === '/security/v1/account/deletion';
    const registrationRoute = pathname === '/security/v1/registration';
    const accessAdministration = pathname === '/security/v1/platform/access';
    const operationsStatus = pathname === '/security/v1/operations/status';
    const operationsAdmin = pathname === '/security/v1/platform/operations';
    const recoveryRoute = pathname === '/security/v1/platform/recovery';
    const storageRoute = pathname === '/security/v1/platform/storage';
    const pushRoute = pathname === '/security/v1/push';
    const linkedRoute = pathname === '/security/v1/linked-dm';
    const sessionResume = pathname === '/security/v1/session/resume';
    const sessionCheck = pathname === '/security/v1/session' || sessionResume;
    const sessionRevoke = pathname === '/security/v1/session/revoke';
    const scope = linkedRoute ? 'lifecycle' : pushRoute ? 'push' : accountDeletion ? 'accountDeletion' : operationsStatus ? 'operationsStatus' : registrationRoute ? 'registration' : reportIntake ? 'reports' : diagnosticRoute ? 'diagnostics' : recoveryRoute || storageRoute || operationsAdmin || accessAdministration || reportManagement || diagnosticManagement || platformRoute || auditRoute || grantRoute || platformServerRoute || platformAdminRoute || deletionRoute ? 'platform' : adminRoute ? 'serverAdmin' : attachment || groupAttachment ? 'attachments' : match || retention ? 'mls' : /^\/security\/v1\/lifecycle\/?$/i.test(pathname) ? 'lifecycle' : null;
    const requestOrigin = request.headers.get('Origin');
    const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' });
    const status = (code: number) => new Response(null, { status: code, headers });
    const json = (value: unknown, code = 200) => Response.json(value, { status: code, headers });

    if (requestOrigin !== null && requestOrigin !== origin) return status(403);
    if (requestOrigin === origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      headers.set('Access-Control-Allow-Methods', attachment || groupAttachment ? 'GET, POST, DELETE, OPTIONS' : 'GET, POST, OPTIONS');
      if (sessionCheck && request.method === 'OPTIONS') headers.set('Access-Control-Max-Age', '600');
    }
    if (request.method === 'OPTIONS' && pathname.startsWith('/security/v1')) {
      return status(requestOrigin === origin ? 204 : 403);
    }
    if (!scope && !sessionCheck && !sessionRevoke) return status(404);
    if (sessionCheck && request.method !== 'GET') return status(405);
    if (sessionRevoke && (request.method !== 'POST' || requestOrigin !== origin || url.search)) return status(403);
    if (operationsStatus && request.method !== 'GET') return status(405);
    if ((pushRoute || accountDeletion || recoveryRoute || storageRoute || operationsAdmin || registrationRoute || accessAdministration || reportIntake || reportManagement || diagnosticRoute || diagnosticManagement) && request.method !== 'POST') return status(405);
    if ((linkedRoute || adminRoute || retention) && request.method !== 'POST') return status(405);
    if ((platformRoute || auditRoute) && request.method !== 'GET') return status(405);
    if (platformServerRoute && request.method !== 'POST') return status(405);
    if (request.method !== 'GET' && request.method !== 'POST' && !(request.method === 'DELETE' && (attachment || groupAttachment))) {
      headers.set('Allow', 'GET, POST, OPTIONS');
      return status(405);
    }
    const credential = request.headers.get('Authorization');
    if (!credential?.startsWith('Bearer ')) return status(401);
    let unavailable = false;
    const claims = await auth.verifyIdToken(credential.slice(7), true).catch((error: { code?: string } | undefined) => {
      unavailable = !['auth/id-token-revoked', 'auth/id-token-expired', 'auth/user-disabled', 'auth/user-not-found',
        'auth/argument-error', 'auth/invalid-id-token'].includes(error?.code ?? '');
      return null;
    });
    if ((sessionCheck || sessionRevoke) && unavailable) return status(503);
    if (!claims) return status(401);
    if (claims.uid === 'covo-presence-writer' || claims.covoPresenceWriter === true) return status(403);
    if (sessionCheck) {
      if (typeof claims.covoDevice === 'string') return status(403);
      if (sessionResume) {
        try {
          const path = 'accountRestrictions/' + claims.uid;
          const restriction = await (db.read ? db.read(path) : db.transaction((tx) => tx.read(path)));
          if (!sessionIsCurrent(restriction, claims.auth_time)) return status(401);
        } catch { return status(503); }
      }
      return status(204);
    }
    if (sessionRevoke) {
      const provider = claims.firebase?.sign_in_provider;
      if (claims.covoDevice !== undefined || !['password', 'google.com'].includes(provider ?? '')) return status(403);
      try {
        await expireAccountSessions(db, claims.uid, claims.auth_time);
      } catch (error) {
        return error instanceof AccountAccessError ? json({ error: error.code }, error.status) : status(503);
      }
      try {
        await auth.revokeRefreshTokens(claims.uid);
      } catch (error) {
        // The committed Firestore cutoff is authoritative for Covo, including
        // stored Firebase credentials that can still refresh externally.
        const code = (error as { code?: unknown } | null)?.code;
        console.warn('Firebase refresh-token revocation unavailable', typeof code === 'string' && /^auth\/[a-z-]+$/.test(code)
          ? code : 'transport');
      }
      return status(204);
    }
    if (!scope) return status(404);
    if((scope==='mls' || groupAttachment) && typeof claims.covoDevice!=='string')return status(403);
    const unverified=claims.email_verified!==true;
    // These routes always read admission inside accountGuard. Reuse the transactional read.
    const inlineAdmission=unverified && (scope==='lifecycle' || scope==='mls' || !!groupAttachment);
    if(unverified){
      const provider=claims.firebase?.sign_in_provider;
      const device=provider==='custom' && typeof claims.covoDevice==='string';
      if(!claims.email || (provider!=='password' && provider!=='google.com' && !device))return status(403);
    }
    if ((pushRoute || scope === 'platform' || diagnosticRoute || reportIntake || accountDeletion || registrationRoute || operationsStatus) && typeof claims.covoDevice === 'string') return status(403);
    const retryAfter = scope === 'push' ? 0 : retention ? limit(claims.uid, 'retention:POST') : scope === 'accountDeletion' ? limit(claims.uid, 'accountDeletion:POST')
      : scope === 'operationsStatus' ? limit(claims.uid, 'operationsStatus:GET')
      : recoveryRoute ? limit(claims.uid, 'platformRecovery:POST')
      : storageRoute ? limit(claims.uid, 'platformStorage:POST')
      : operationsAdmin ? limit(claims.uid, 'platformOperations:POST')
      : scope === 'registration' ? limit(claims.uid, 'registration:POST')
      : accessAdministration ? limit(claims.uid, 'platformAccess:POST')
      : scope === 'reports' ? limit(claims.uid, 'reports:POST')
      : reportManagement ? limit(claims.uid, 'platformReports:POST')
      : scope === 'diagnostics' ? limit(claims.uid, 'diagnostics:POST')
      : diagnosticManagement ? limit(claims.uid, 'platformDiagnostics:POST')
      : auditRoute ? limit(claims.uid, 'platformAudit:GET')
      : deletionRoute ? limit(claims.uid, request.method === 'GET' ? 'platformDeletion:GET' : 'platformDeletion:POST')
      : platformAdminRoute && request.method === 'GET' ? limit(claims.uid, 'platformAdministration:GET')
      : grantRoute && request.method === 'GET' ? limit(claims.uid, 'platformGrant:GET')
      : scope === 'serverAdmin' ? limit(claims.uid, 'serverAdmin:POST')
      : request.method === 'DELETE' ? limit(claims.uid, 'attachments:DELETE') : limit(claims.uid, `${scope}:${request.method}`);
    if (retryAfter) {
      headers.set('Retry-After', String(retryAfter));
      return json({ error: 'rate-limit' }, 429);
    }

    if (unverified && !inlineAdmission && (!registrationRoute || claims.firebase?.sign_in_provider!=='password')) {
      try {
        const allowed=await db.transaction(async tx=>{
          const admission=await tx.read('registrationAdmissions/'+claims.uid);
          return matchesManualAdmission(admission,claims.email) ||
            (accountDeletion && !!await tx.read('accountDeletionJobs/'+claims.uid));
        });
        if(!allowed)return status(403);
      } catch {return status(503);}
    }
    const loginAt = typeof claims.covoDevice === 'string' ? claims.covoLoginAt : claims.auth_time;
    const proof={loginAt,...(inlineAdmission && {manualEmail:claims.email!})};
    if (operationsStatus) {
      if (url.search) return status(400);
      try { return json(await operations.status(claims.uid)); }
      catch { return status(503); }
    }

    const guarded = accountGuard(db, claims.uid, { ...proof, feature: match ? 'groups' : reportIntake ? 'reports' : undefined });
    if (groupAttachment) {
      const [, server, channel, id] = groupAttachment;
      const upload = request.method === 'POST';
      const attachmentDb = accountGuard(db, claims.uid, { ...proof, feature: 'attachments', attachmentParent: 'groups',
        ...(upload && { restriction: 'attachment', action: 'attachment' }) });
      return createAttachmentHandler(attachmentDb, attachmentStorage)(request, headers, claims.uid, claims.covoDevice,
        '', id, undefined, { server, channel });
    }
    if (attachment) {
      const upload = request.method === 'POST';
      const attachmentDb = accountGuard(db, claims.uid, { loginAt, feature: 'attachments',
        ...(upload && { restriction: 'attachment', action: 'attachment' }) });
      return createAttachmentHandler(attachmentDb, attachmentStorage)(request, headers, claims.uid, claims.covoDevice, attachment[1], attachment[2], claims.covoRoster);
    }
    if (auditRoute) {
      const query = parsePlatformAuditQuery(url.searchParams);
      if (!query) return json({ error: 'invalid-audit-query' }, 400);
      try {
        const page = await readPlatformAudit(claims.uid, query);
        return page ? json(page) : status(403);
      } catch {
        return json({ error: 'platform-unavailable' }, 503);
      }
    }
    if (platformRoute) {
      const cursors = url.searchParams.getAll('after');
      const mode = url.searchParams.getAll('control');
      const access = url.searchParams.getAll('access');
      if (cursors.length > 1 || (mode.length && (mode.length !== 1 || mode[0] !== '1'))
        || (access.length && (access.length !== 1 || access[0] !== '1' || mode.length !== 1 || cursors.length))) return status(400);
      try {
        const accessOnly = access.length === 1;
        const page = await platform(claims.uid, cursors[0] ?? '', mode.length === 1, accessOnly);
        if (accessOnly) return page ? status(204) : json({ allowed: false });
        return page ? json(page) : status(403);
      } catch {
        return json({ error: 'platform-unavailable' }, 503);
      }
    }

    if (grantRoute && request.method === 'GET') {
      try {
        return json(await readPlatformGrant(claims.uid, grantRoute[1]));
      } catch (error) {
        return error instanceof PlatformGrantError ? json({ error: error.code }, error.status)
          : json({ error: 'platform-unavailable' }, 503);
      }
    }
    if (platformAdminRoute && request.method === 'GET') {
      try {
        return json(await readPlatformAdministration(claims.uid, platformAdminRoute[1], url.searchParams.get('member')));
      } catch (error) {
        return error instanceof PlatformGrantError ? json({ error: error.code }, error.status) : status(503);
      }
    }
    let body: unknown;
    if (request.method === 'POST') {
      if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return status(415);
      try { body = await readJson(request, pushRoute ? 24576 : retention ? 2048 : accountDeletion ? 512 : recoveryRoute ? 2048 : storageRoute ? 8192 : operationsAdmin ? 16 * 1024 : reportIntake ? 40 * 1024 : reportManagement || registrationRoute || accessAdministration ? 2048 : diagnosticRoute ? DIAGNOSTIC_MAX_BYTES : diagnosticManagement ? 8192 : undefined); }
      catch (error) { return json({ error: 'invalid-request' }, error instanceof InvalidRequest ? error.status : 400); }
    }

    if (linkedRoute) {
      const reserve=(body as {op?:unknown}|null)?.op==='reserve';
      const access=accountGuard(db,claims.uid,{...proof,feature:'dm',...(reserve && {action:'send',restriction:'send'})});
      try {return json(await linkedDirectory(access,claims.uid,claims.covoDevice,claims.covoRoster,body));}
      catch(error){return status(error instanceof LinkedDenied || error instanceof ServiceOperationError || error instanceof AccountAccessError ? 403 : 503);}
    }
    if (pushRoute) {
      if (!push || !schedule) return status(503);
      if (!body || typeof body !== 'object' || url.search) return status(400);
      const {op, endpoint, prefs} = body as Record<string,unknown>;
      const wait=limit(claims.uid,op==='read'?'pushRead:POST':'push:POST');
      if(wait){
        headers.set('Retry-After',String(wait));
        return json({error:'rate-limit'},429);
      }
      if(op==='read'){
        const events=(body as {events?:unknown}).events;
        if(!Array.isArray(events)||!events.length||events.length>32||
          !events.every(e=>typeof e==='string' && /^[a-f0-9-]{36}$/i.test(e)))return status(400);
        try{return status((await push({op,uid:claims.uid,events})).ok?204:503);}catch{return status(503);}
      }
      if (op === 'dm') {
        schedule(notifyDm(guarded,push,claims.uid,body).catch(()=>undefined));
        return status(202);
      }
      if (!['save','remove','key','test','status','update'].includes(String(op)) || typeof op !== 'string') return status(400);
      try {
        if (op === 'save' || op === 'test') await guarded.transaction(async () => undefined);
        const result = await push({uid:claims.uid,op,endpoint,prefs});
        return json(await result.json(),result.status);
      } catch { return status(503); }
    }

    if (accountDeletion) {
      if (url.search) return status(400);
      try {
        const deleted = await deleteAccount(claims.uid, claims.auth_time, body);
        return json(deleted);
      }
      catch (error) {
        return error instanceof AccountDeletionError || error instanceof PlatformGrantError
          ? json({ error: error.code }, error.status) : status(503);
      }
    }

    if (recoveryRoute) {
      if (url.search) return status(400);
      try { return json(await readRecoverySupport(claims.uid, claims.auth_time, body)); }
      catch (error) { return error instanceof PlatformGrantError ? json({ error: error.code }, error.status) : status(503); }
    }

    if (storageRoute) {
      if (url.search) return status(400);
      try { return json(await readStorage(claims.uid, body)); }
      catch (error) {
        return error instanceof StorageListError ? json({ error: error.code }, error.status) : status(503);
      }
    }

    if (operationsAdmin || registrationRoute || accessAdministration) {
      if (url.search) return status(400);
      try {
        const result = registrationRoute ? await accountAccess.enter(claims.uid, claims.email, body,!unverified,loginAt)
          : operationsAdmin ? await operations.manage(claims.uid, claims.auth_time, body)
        : await accountAccess.manage(claims.uid, claims.auth_time, body);
        return result ? json(result) : status(204);
      } catch (error) {
        return error instanceof ServiceOperationError || error instanceof AccountAccessError || error instanceof PlatformGrantError ? json({ error: error.code }, error.status) : status(503);
      }
    }

    if (reportIntake || reportManagement) {
      if (url.search) return status(400);
      try {
        if (reportIntake) {
          const report = await createReportService(guarded).submit(claims.uid, body);
          return json(report, report.duplicate ? 200 : 201);
        }
        const result = await reports.manage(claims.uid, body);
        return result ? json(result) : status(204);
      } catch (error) {
        return error instanceof ReportError || error instanceof ServiceOperationError || error instanceof AccountAccessError ? json({ error: error.code }, error.status) : status(503);
      }
    }

    if (diagnosticManagement) {
      const operation = parsePlatformDiagnostic(body);
      if (!operation || url.search) return status(400);
      try {
        if (!await canAccessPlatformDiagnostics(db, claims.uid, operation.op)) return status(403);
        if (!manageDiagnostics) return status(503);
        const response = await manageDiagnostics(operation);
        if (!response.ok || response.status === 204) return status(response.status);
        return json(await response.json());
      } catch {
        return status(503);
      }
    }

    if (diagnosticRoute) {
      const submission = parseDiagnosticSubmission(body);
      if (!submission) return json({ error: 'invalid-diagnostic' }, 400);
      if (!submitDiagnostic) return status(503);
      try {
        const result = await submitDiagnostic(claims.uid, submission);
        if (result.status === 409) return status(409);
        return json({ expiresAt: result.expiresAt }, result.status);
      } catch {
        return status(503);
      }
    }

    if (deletionRoute) {
      if (request.method !== 'GET' && request.method !== 'POST') return status(405);
      try {
        return json(await deletePlatformServer(claims.uid, deletionRoute[1], request.method, body, claims.auth_time));
      } catch (error) {
        return error instanceof PlatformGrantError ? json({ error: error.code }, error.status) : status(503);
      }
    }
    if (grantRoute || platformServerRoute) {
      try {
        if (grantRoute) await updatePlatformGrant(claims.uid, grantRoute[1], body, claims.auth_time);
        else await updatePlatformServer(claims.uid, platformServerRoute![1], body, claims.auth_time);
        return status(204);
      } catch (error) {
        return error instanceof PlatformGrantError ? json({ error: error.code }, error.status)
          : json({ error: 'platform-unavailable' }, 503);
      }
    }
    if (platformAdminRoute) {
      const value = body as { requestId?: unknown; reason?: unknown; operation?: unknown } | null;
      if (!value || typeof value.requestId !== 'string' || typeof value.reason !== 'string'
        || Object.keys(value).length !== 3) return status(400);
      try {
        await admin(claims.uid, platformAdminRoute[1], value.operation, { authTime: claims.auth_time, isDeviceToken: false },
          { requestId: value.requestId, reason: value.reason.trim() });
        return status(204);
      } catch (error) {
        if (error instanceof PlatformGrantError) return json({ error: error.code }, error.status);
        return error instanceof ServiceOperationError || error instanceof AccountAccessError ? json({ error: error.code }, error.status)
          : json({ error: 'server-operation-unavailable' }, error instanceof ServerAdminError ? error.status : 503);
      }
    }
    if (adminRoute) {
      try {
        await createServerAdminService(guarded)(claims.uid, adminRoute[1], body, { authTime: claims.auth_time, isDeviceToken: typeof claims.covoDevice === 'string' });
        return status(204);
      } catch (error) {
        return error instanceof ServiceOperationError || error instanceof AccountAccessError ? json({ error: error.code }, error.status)
          : json({ error: 'server-operation-unavailable' }, error instanceof ServerAdminError ? error.status : 503);
      }
    }

    if (retention) {
      if (!validBatch(body)) return status(400);
      try {
        const result = await confirmDmHistory(guarded, retention[1], claims.uid, claims.covoDevice as string, body,claims.covoRoster);
        if (result === 'deferred') return status(202);
        return status(result ? 204 : 403);
      } catch { return status(503); }
    }
    if (!match) {
      const lifecycle = createLifecycleService(guarded, (uid, deviceId, roster) => auth.createCustomToken(uid, {
        covoDevice: deviceId, covoLoginAt: loginAt ?? 0, ...(roster !== undefined && { covoRoster: roster }),
      }), persistOriginalMlsDevice);
      try {
        if (request.method === 'GET') return json({state:await lifecycle.read(claims.uid)});
        const login = claims.firebase?.sign_in_provider;
        const freshLogin = claims.covoDevice === undefined && (login === 'google.com' || login === 'password')
          ? claims.auth_time : undefined;
        if (body && typeof body === 'object' && 'pairing' in body) {
          if (claims.covoDevice !== undefined) return status(403);
          return json(await lifecycle.pair(claims.uid, body));
        }
        const result = await lifecycle.execute(claims.uid, body, freshLogin);
        const operation = (body as {operation:string}).operation;
        if (push && schedule && (operation==='recover'||operation==='restart'||operation==='revoke'||operation==='replace-with-backup')) {
          schedule(push({op:'purge',uid:claims.uid}).catch(()=>undefined));
        }
        return json(result);
      } catch (error) {
        if (error instanceof ServiceOperationError || error instanceof AccountAccessError) return json({ error: error.code }, error.status);
        return error instanceof LifecycleRejected ? json({ error: 'operation-denied' }, 403)
          : json({ error: 'lifecycle-unavailable' }, 503);
      }
    }

    const groups = createMlsGroupService(guarded);
    try {
      const [, server, channel] = match.map(decodeURIComponent);
      const actor = { uid: claims.uid, device: claims.covoDevice as string, multi:url.searchParams.get('devices')==='1' };
      if (request.method === 'POST') {
        const receipt = await groups.execute(actor, server, channel, body, (targets,event) => {
          if (targets.length && push && schedule) schedule(push({op:'deliver',targets,event,server,channel}).catch(()=>undefined));
        });
        return receipt && url.searchParams.get('receipt') === '1' ? json(receipt) : status(204);
      }
      const after = url.searchParams.getAll('after');
      const cursor = after.length === 0 ? 0 : after.length === 1 && /^\d+$/.test(after[0]) ? Number(after[0]) : NaN;
      const moderation = url.searchParams.getAll('moderationAfter');
      const moderationAfter = moderation.length === 0 ? undefined : moderation.length === 1 && /^\d+$/.test(moderation[0]) ? Number(moderation[0]) : NaN;
      if (!Number.isSafeInteger(cursor) || (moderationAfter !== undefined && !Number.isSafeInteger(moderationAfter))) return status(400);
      const history = url.searchParams.getAll('historyMembership');
      if (history.length) {
        const member = history.length === 1 && /^[1-9]\d*$/.test(history[0]) ? Number(history[0]) : NaN;
        if (!Number.isSafeInteger(member) || after.length !== 1 || moderationAfter === undefined) return status(400);
        const checked = await groups.checkHistory(actor,server,channel,{seq:cursor,moderation:moderationAfter,member});
        return json({ ...checked, historyVerified:true });
      }
      return json(await groups.read(actor, server, channel, cursor, moderationAfter));
    } catch (error) {
      if (error instanceof ServiceOperationError || error instanceof AccountAccessError) return json({ error: error.code }, error.status);
      if (error instanceof URIError) return status(400);
      return json({ error: 'group-operation-unavailable' }, error instanceof GroupAccessError ? error.status : 503);
    }
  };
}
