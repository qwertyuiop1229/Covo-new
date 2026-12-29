import type { PresenceAccess } from './presenceAccess';
import {sealRegistration,verifyRegistration} from './registrationReceipt';
import {invitationApproval,invitationId,invitationTag,type InvitationClaim} from '../../../src/crypto/invitation';
import {contactBinding} from '../../../src/crypto/firstContact';
import {issuerId,lifetime,proofLifetimeAllows,verifyContact,type Proof} from '../../../src/crypto/contactProof';
import {contactSigners} from '../../../src/crypto/contactSigners';
import {accountKeyFingerprint,decode,isDeviceId,verifyDevicePublicKeys,type DevicePublicKeys} from '../../../src/crypto/deviceKeys';
import { platformIdPattern, platformRequestIdPattern, requireRecentPlatformAuth } from './platformAdmin';
import { registrationSettingsPath as settingsPath, requireServiceAccess, serviceOperations } from './serviceOperations';
import type { MaintenanceKey, RolloutKey } from '../../../src/types/serviceOperations';
import type { SecurityStore, SecurityTransaction } from './store';
import { accessPermissions, accountModes, isAccountUnavailable, restrictedFeatures,
  type AccessStatus, type AccountMode, type AccountRestrictions, type RestrictedFeature } from '../../../src/types/accountAccess';

export class AccountAccessError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function requireAccess(value: unknown, status: number, code: string): asserts value {
  if (!value) throw new AccountAccessError(status, code);
}
const hour = 3_600_000;
const maxHours = 720;
const empty = (): AccountRestrictions => ({ revision: 0, mode: 'active', until: 0, warning: '', limits: {} });

function enumValue<T extends string>(value: unknown, values: Record<T, string>): value is T {
  return typeof value === 'string' && Object.hasOwn(values, value);
}
function object(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((key) => fields.includes(key));
}
function safeEmail(value: unknown) {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return address.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) ? address : '';
}
const validCode = (code: unknown): code is string => typeof code === 'string' && /^[a-f0-9]{32}$/.test(code);

async function opaque(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
const accountPath = (uid: string) => 'accountRestrictions/' + uid;
const admissionPath = (uid: string) => 'registrationAdmissions/' + uid;

function registration(raw: Record<string, unknown> | undefined) {
  return { mode: 'approval' as const,
    revision: Number.isSafeInteger(raw?.revision) ? raw!.revision as number : 0 };
}

function restrictions(raw: Record<string, unknown> | undefined): AccountRestrictions {
  if (!raw) return empty();
  return {
    ...(raw.deleting === true && { deleting: true }),
    ...(typeof raw.sessionsRevokedThrough === 'number' && { sessionsRevokedThrough: raw.sessionsRevokedThrough }),
    revision: Number.isSafeInteger(raw.revision) ? raw.revision as number : 0,
    mode: enumValue(raw.mode, accountModes) ? raw.mode : 'locked',
    until: typeof raw.until === 'number' ? raw.until : 0,
    warning: typeof raw.warning === 'string' ? raw.warning : '',
    limits: object(raw.limits, Object.keys(restrictedFeatures)) ? raw.limits as AccountRestrictions['limits'] : {},
  };
}

export function sessionIsCurrent(record: Record<string, unknown> | undefined, loginAt: unknown) {
  const cutoff = restrictions(record).sessionsRevokedThrough ?? 0;
  return !cutoff || (typeof loginAt === 'number' && Number.isSafeInteger(loginAt) && loginAt > cutoff);
}

export async function expireAccountSessions(db: SecurityStore, uid: string, loginAt: number, now = Date.now()) {
  const cutoff = Math.floor(now / 1000);
  requireAccess(platformIdPattern.test(uid) && Number.isSafeInteger(loginAt)
    && loginAt >= cutoff - 300 && loginAt <= cutoff + 5, 403, 'reauthentication-required');
  await db.transaction(async (txn) => {
    const path = accountPath(uid);
    const prior = await txn.read(path);
    requireAccess(!isAccountUnavailable(restrictions(prior), now), 403, 'account-unavailable');
    requireAccess(sessionIsCurrent(prior, loginAt), 401, 'session-revoked');
    txn.set(path, { ...(prior ?? empty()), sessionsRevokedThrough: Math.max(cutoff, loginAt) });
  });
}

export function matchesManualAdmission(record:Record<string,unknown>|undefined,email:unknown){
  return !!safeEmail(email) && record?.passwordAddress===safeEmail(email);
}

async function accessStatus(txn: SecurityTransaction, uid: string, settings: Record<string, unknown> | undefined,
  limits: Record<string, unknown> | undefined, admitted:boolean, verified:boolean, address:string): Promise<AccessStatus> {
  const mode = serviceOperations(settings).maintenance.registration ? 'closed' : registration(settings).mode;
  const current = restrictions(limits);
  if (admitted || (verified && await txn.read('users_public/' + uid))) {
    // Existing profiles get a small receipt once. Never fetch avatar data on each chat request.
    if(!admitted && !isAccountUnavailable(current, Date.now()))txn.create(admissionPath(uid),{at:Date.now()});
    return { mode, admitted:true, restrictions:current, requested:false };
  }
  const [application,rejection]=await Promise.all([txn.read('registrationApplications/'+uid), txn.read('registrationRejections/'+uid)]);
  if(application && (application.email!==address || (application.unverified===true)!==!verified)){
    // Invalidate a stale decision if the address or verification state changed.
    txn.set('registrationApplications/'+uid,{email:address,at:Math.max(Date.now(),application.at+1),unverified:!verified,...(application.invitation && {invitation:application.invitation})});
  }
  return { mode, admitted:false, restrictions:current, requested:!!application, rejected:!!rejection,
    ...(application?.email===address && (application.invitation || (verified && application.verifiedEnrollment && !application.unverified)) && {devicePrepared:true}) };

}

// Start the policy reads alongside the operation's initial reads so REST can batch them.
// Both must finish before the transaction is allowed to commit.
export function accountGuard(db: SecurityStore, uid: string,
  scope: { loginAt?: number; manualEmail?: string; restriction?: RestrictedFeature; feature?: RolloutKey; action?: MaintenanceKey; attachmentParent?: 'groups' } = {}): SecurityStore {
  return {
    transaction: (work) => db.transaction(async (txn) => {
      const at = Date.now();
      const guard = async () => {
        requireAccess(platformIdPattern.test(uid), 403, 'account-unavailable');
        const [settings, raw, admission] = await Promise.all([txn.read(settingsPath), txn.read(accountPath(uid)), txn.read(admissionPath(uid))]);
        requireAccess(sessionIsCurrent(raw, scope.loginAt), 401, 'session-revoked');
        if(scope.manualEmail!==undefined)requireAccess(matchesManualAdmission(admission,scope.manualEmail),403,'verification-required');
        const current = restrictions(raw);
        requireAccess(!isAccountUnavailable(current, at), 403, 'account-unavailable');
        requireAccess(!scope.restriction || (current.limits[scope.restriction] ?? 0) <= at, 403, 'account-feature-restricted');
        requireServiceAccess(settings, uid, scope.feature, scope.action, scope.attachmentParent);
        requireAccess(admission || await txn.read('users_public/'+uid),403,'registration-required');
      };
      const [checked, result] = await Promise.allSettled([guard(), (async () => work(txn))()]);
      if (checked.status === 'rejected') throw checked.reason;
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    }),
  };
}

export async function canSendAccountMessages(txn: SecurityTransaction, uid: string, at = Date.now()) {
  const [record, settings] = await Promise.all([txn.read(accountPath(uid)), txn.read(settingsPath)]);
  return !serviceOperations(settings).maintenance.send && (restrictions(record).limits.send ?? 0) <= at;
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maxHours;
}

async function activeSigner(tx:SecurityTransaction,uid:string,anchor:typeof contactSigners[number]|undefined){
  if(!anchor || !isDeviceId(anchor.device))return false;
  const roster=await tx.read('deviceLifecycle/'+uid);
  if(!roster)return (await tx.read('cryptoIdentities/'+uid))?.firstDeviceId===anchor.device;
  return roster.devices?.[anchor.device]?.revoked===false &&
    (roster.deliveryDevices??[roster.activeDeviceId]).includes(anchor.device);
}

async function activeInvitedContact(tx:SecurityTransaction,uid:string,scope:string,proof:Proof,at:number,anchors:typeof contactSigners){
  const device=proof.inviteDevice;
  if(!isDeviceId(device))return false;
  const [admission,roster,limits]=await Promise.all([
    tx.read(admissionPath(uid)),tx.read('deviceLifecycle/'+uid),tx.read(accountPath(uid)),
  ]);
  if(!admission || admission.approvedDevice!==device || admission.inviteSignature!==proof.signature ||
    typeof admission.approvedAccountKey!=='string' || isAccountUnavailable(restrictions(limits),at))return false;
  const published=roster ?? await tx.read('cryptoIdentities/'+uid);
  if(!published)return false;
  if(roster){
    if(roster.accountPublicKey!==admission.approvedAccountKey || roster.devices?.[device]?.revoked!==false ||
      !(roster.deliveryDevices??[roster.activeDeviceId]).includes(device) ||
      roster.devices[device].keys?.accountSigningPublicKey!==admission.approvedAccountKey)return false;
  }else if(published.uid!==uid || published.firstDeviceId!==device ||
    published.accountSigningPublicKey!==admission.approvedAccountKey)return false;
  return await verifyContact(scope,uid,await accountKeyFingerprint({accountSigningPublicKey:admission.approvedAccountKey}),proof,at,anchors)==='verified';
}

export function createAccountAccessService(db: SecurityStore, now = Date.now, anchors=contactSigners, registrationKey?:Promise<CryptoKey>,
  currentVerifiedEmail?:(uid:string)=>Promise<string|undefined>, presence?: PresenceAccess) {
  return {
    async enter(uid: string, emailClaim: unknown, value: unknown, verified=true, loginAt?: number) {
      requireAccess(platformIdPattern.test(uid) && object(value, ['op', 'code', 'invitation', 'keys', 'sessionProtocol'])
        && ['status', 'admit', 'apply','prepareInvite','applyInvite','prepareRegistration','applyRegistrationDevice'].includes(String(value.op))
        && (value.code === undefined || (value.op === 'admit' && validCode(value.code))), 400, 'invalid-registration');
      const address = safeEmail(emailClaim);
      const at = now();
      let presenceOperation = '';
      const result = await db.transaction(async (txn) => {
        const [settings, limits, admission] = await Promise.all([txn.read(settingsPath), txn.read(accountPath(uid)), txn.read(admissionPath(uid))]);
        requireAccess(sessionIsCurrent(limits, loginAt), 401, 'session-revoked');
        requireAccess(!limits?.sessionsRevokedThrough || value.sessionProtocol === 1, 409, 'session-upgrade-required');
        presenceOperation = typeof limits?.presenceOperation === 'string' ? limits.presenceOperation : '';
        if(!verified){
          requireAccess(address && (!admission || matchesManualAdmission(admission,address)),403,'verification-required');
          if(!admission)requireAccess(!await txn.read('users_public/'+uid),403,'verification-required');
        }
        if(value.op==='prepareInvite' && !admission){
          requireAccess(address && !isAccountUnavailable(restrictions(limits),at),403,'registration-closed');
          requireServiceAccess(settings,uid,undefined,'registration');
          return {...await accessStatus(txn,uid,settings,limits,false,verified,address),invitationReady:true};
        }
        const status = await accessStatus(txn, uid, settings, limits,!!admission,verified,address);
        if(registrationKey && value.op==='prepareRegistration' && verified && !status.admitted && !status.rejected &&
          status.mode!=='closed' && !isAccountUnavailable(status.restrictions,at)){
          const application=status.requested?await txn.read('registrationApplications/'+uid):undefined;
          return {...status,registrationDeviceReady:!application?.invitation && !application?.verifiedEnrollment};
        }
        if(value.op==='applyRegistrationDevice'){
          const keys=value.keys as DevicePublicKeys;
          requireAccess(verified && address && registrationKey && !status.admitted && !status.rejected &&
            status.mode!=='closed' && !isAccountUnavailable(status.restrictions,at),403,'verification-required');
          requireServiceAccess(settings,uid,undefined,'registration');
          requireAccess(object(keys,['uid','deviceId','version','deviceSigningPublicKey','accountSigningPublicKey','agreementPublicKey','accountSignature','deviceSignature']) &&
            keys.uid===uid && await verifyDevicePublicKeys(keys),400,'invalid-registration-device');
          const path='registrationApplications/'+uid;
          const prior=status.requested?await txn.read(path):undefined;
          if(prior?.invitation || prior?.verifiedEnrollment)return status;
          const issued=Math.max(at,(prior?.at??0)+1);
          const receipt=await sealRegistration(await registrationKey,uid,address,issued,keys);
          txn.set(path,{email:address,at:issued,unverified:false,verifiedEnrollment:{keys,receipt}});
          return {...status,requested:true,rejected:false,devicePrepared:true};
        }
        if(value.op==='applyInvite' && !status.admitted && !isAccountUnavailable(status.restrictions,at) && status.mode!=='closed'){
          requireServiceAccess(settings,uid,undefined,'registration');
          const claim=value.invitation as InvitationClaim;
          requireAccess(address && object(claim,['id','tag','keys']) && invitationId(claim.id) && invitationTag(claim.tag) &&
            object(claim.keys,['uid','deviceId','version','deviceSigningPublicKey','accountSigningPublicKey','agreementPublicKey','accountSignature','deviceSignature']) &&
            claim.keys.uid===uid && await verifyDevicePublicKeys(claim.keys),400,'invalid-invitation');
          const path='registrationApplications/'+uid;
          const prior=status.requested?await txn.read(path):undefined;
          if(prior?.email===address && prior.invitation?.tag===claim.tag)return status;
          requireAccess(!await txn.read('usedContactInvites/'+claim.id),409,'invitation-used');
          if(status.rejected)txn.delete('registrationRejections/'+uid);
          txn.set(path,{email:address,at:Math.max(at,(prior?.at??0)+1),unverified:!verified,invitation:claim});
          return {...status,requested:true,rejected:false};
        }
        if(!verified && value.op!=='apply')return status;
        if (status.admitted || isAccountUnavailable(status.restrictions, at) || status.mode==='closed' || status.requested) return status;
        if(status.rejected && value.op!=='apply')return status;
        requireServiceAccess(settings, uid, undefined, 'registration');
        requireAccess(address,403,'registration-closed');
        if(status.rejected)txn.delete('registrationRejections/'+uid);
        txn.create('registrationApplications/'+uid,{email:address,at,unverified:!verified});
        return {...status,requested:true,rejected:false};
      });
      if (presence && result.admitted && (['status', 'admit', 'prepareRegistration', 'prepareInvite'].includes(String(value.op)))) {
        // A presence outage must not block chat login. A later authorized
        // registration status request can retry the idempotent projection.
        await presence.sync(uid, result.restrictions, presenceOperation).catch(() => undefined);
      }
      return result;
    },

    async manage(uid: string, authTime: number, value: unknown) {
      requireAccess(platformIdPattern.test(uid) && value && typeof value === 'object' && !Array.isArray(value), 400, 'invalid-access-operation');
      const input = value as Record<string, unknown>;
      const op = input.op;
      const account = op === 'account' || op === 'users' || op === 'restrict';
      const target = typeof input.uid === 'string' && platformIdPattern.test(input.uid) ? input.uid : '';
      const at = now();
      const address = safeEmail(input.email);
      const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
      const id = typeof input.requestId === 'string' && platformRequestIdPattern.test(input.requestId) ? input.requestId : '';
      const path='contactProofs/'+target;
      if(op==='peerConfirmation'){
        requireAccess(target && uid!==target,400,'invalid-contact');
        return accountGuard(db,uid,{feature:'dm',restriction:'send',action:'send'}).transaction(async txn=>{
          const row=await txn.read(path);
          if(!row || !platformIdPattern.test(row.actor) || !proofLifetimeAllows(row.proof,at))return {proof:null};
          const anchor=anchors.find(a=>a.scope===row.scope && a.issuer===row.proof?.issuer);
          if(!anchor)return {proof:null};
          const [dm,blocked,reverse,issuer,limits,active,invitedActive]=await Promise.all([
            txn.read('dmThreads/'+[uid,target].sort().join('__')),txn.read('users_private/'+uid+'/blocked/'+target),
            txn.read('users_private/'+target+'/blocked/'+uid),txn.read('platformAdmins/'+row.actor),txn.read(accountPath(row.actor)),activeSigner(txn,row.actor,anchor),
            row.proof.inviteDevice===undefined || activeInvitedContact(txn,target,row.scope,row.proof,at,anchors)]);
          if(blocked || reverse || dm?.participantIds?.length!==2 || !dm.participantIds.includes(uid) ||
            !dm.participantIds.includes(target) || issuer?.active!==true || issuer.permissions?.[accessPermissions.registration]!==true ||
            isAccountUnavailable(restrictions(limits),at) || !active || !invitedActive ||
            await issuerId(row.scope,row.actor)!==row.proof.issuer)return {proof:null};
          return {proof:row.proof};
        });
      }
      const read = op === 'checkContact' || op === 'settings' || op === 'account' || op === 'users';
      requireAccess(read || op==='publishContact' || ['restrict', 'resolveApplication'].includes(String(op)), 400, 'invalid-access-operation');
      requireAccess(read || op==='publishContact' || (id && reason.length > 0 && reason.length <= 200), 400, 'invalid-access-operation');
      if (!read) requireRecentPlatformAuth(authTime, at);

      let projection: { restrictions: AccountRestrictions; operation: string } | undefined;
      const result = await db.transaction(async (txn) => {
        projection = undefined;
        const grant = await txn.read('platformAdmins/' + uid);
        requireAccess(grant?.active === true && grant.permissions?.[account ? accessPermissions.accounts : accessPermissions.registration] === true,
          403, 'access-administration-denied');
        if(op==='checkContact'||op==='publishContact'){
          const device=input.device;
          requireAccess(target && target!==uid && isDeviceId(device) && typeof input.fingerprint==='string'
            && /^[A-F0-9]{64}$/.test(input.fingerprint),400,'invalid-contact');
          const [admission,identity,roster]=await Promise.all([
            txn.read(admissionPath(target)),txn.read('cryptoIdentities/'+target),txn.read('deviceLifecycle/'+target)
          ]);
          requireAccess(admission && identity?.uid===target,404,'contact-not-ready');
          let keys:DevicePublicKeys;
          if(roster){
            const entry=roster.devices?.[device];
            requireAccess(entry?.revoked===false && (roster.deliveryDevices??[roster.activeDeviceId]).includes(device)
              && roster.accountPublicKey===identity.accountSigningPublicKey,409,'inactive-contact');
            keys=entry.keys;
          }else{
            requireAccess(identity.firstDeviceId===device,409,'inactive-contact');
            const first=await txn.read('cryptoIdentities/'+target+'/devices/'+device);
            requireAccess(first?.uid===target && first.deviceId===device,409,'inactive-contact');
            keys={...first,version:1,accountSigningPublicKey:identity.accountSigningPublicKey} as DevicePublicKeys;
          }
          requireAccess(keys?.uid===target && keys.deviceId===device &&
            keys.accountSigningPublicKey===identity.accountSigningPublicKey && await verifyDevicePublicKeys(keys) &&
            (await accountKeyFingerprint(keys)).replaceAll(' ','')===input.fingerprint,409,'contact-mismatch');
          if(op==='publishContact'){
            const scope=input.scope, p=input.proof as Proof;
            requireAccess(typeof scope==='string' && object(p,['id','binding','issued','issuer','signature']) &&
              p.issuer===await issuerId(scope,uid) && at-p.issued<300000 &&
              await verifyContact(scope,target,input.fingerprint,p,at,anchors)==='verified',409,'invalid-proof');
            const [old,limits,active]=await Promise.all([txn.read(path),txn.read(accountPath(uid)),
              activeSigner(txn,uid,anchors.find(a=>a.scope===scope && a.issuer===p.issuer))]);
            requireAccess(active && !isAccountUnavailable(restrictions(limits),at),403,'access-administration-denied');
            requireAccess(!old || (old.proof.binding===p.binding && old.proof.issued<=p.issued),409,'contact-conflict');
            if(!old || old.proof.issued!==p.issued)txn.set(path,{actor:uid,scope,proof:p});
            return {published:true};
          }
          return {checked:true,at};
        }
        if (op === 'settings') {
          const [settings, applications] = await Promise.all([txn.read(settingsPath), txn.list('registrationApplications', 20, undefined, '')]);
          return { ...registration(settings), applications: applications.map(({ id, data }) => ({ uid: id, email: data.email, at: data.at,unverified:data.unverified===true,...(data.invitation && {invitation:data.invitation}),...(data.verifiedEnrollment?.keys && {verifiedDevice:data.verifiedEnrollment.keys}) })) };
        }
        if (op === 'users') {
          const after = input.after === undefined ? '' : input.after;
          requireAccess(typeof after === 'string' && (!after || platformIdPattern.test(after)), 400, 'invalid-account-cursor');
          const rows = await txn.list('users_public', 13, undefined, after);
          const users = rows.slice(0, 12).map(({id, data}) => ({
            uid: id,
            displayName: typeof data.displayName === 'string' ? data.displayName : id,
            username: typeof data.username === 'string' ? data.username : '',
            avatarUrl: typeof data.avatarUrl === 'string' && data.avatarUrl.length <= 8192 &&
              /^data:image\/(webp|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/.test(data.avatarUrl) ? data.avatarUrl : undefined,
          }));
          return {users, next: rows.length > 12 ? users.at(-1)?.uid : undefined};
        }
        if (op === 'account') {
          requireAccess(target, 400, 'invalid-access-operation');
          const [profile, current] = await Promise.all([txn.read('users_public/' + target), txn.read(accountPath(target))]);
          requireAccess(profile, 404, 'account-not-found');
          return { uid: target, displayName: typeof profile.displayName === 'string' ? profile.displayName : target, ...restrictions(current) };
        }

        const audit = 'platformAudit/' + id;
        const prior = await txn.read(audit);
        const action = account ? 'accountAccessChanged' : 'registrationChanged';
        const signature = await opaque(JSON.stringify([op, input.uid, input.mode, input.revision, input.feature, input.hours,
          input.warning, address, input.at, input.enabled, reason,...(input.inviteProof ? [input.scope,(input.inviteProof as Proof).id,(input.inviteProof as Proof).binding,(input.inviteProof as Proof).issuer,(input.inviteProof as Proof).issued,(input.inviteProof as Proof).inviteDevice] : [])]));
        if (prior) {
          requireAccess(prior.actorId === uid && prior.action === action && prior.operationHash === signature, 409, 'access-changed');
          if (presence && (op === 'resolveApplication' && input.enabled || op === 'restrict' && input.mode !== undefined)) {
            const raw = await txn.read(accountPath(target));
            const state = restrictions(raw);
            if (!isAccountUnavailable(state, at)) projection = { restrictions: state, operation: raw?.presenceOperation ?? '' };
          }
          return;
        }
        if (op === 'resolveApplication') {
          requireAccess(target && typeof input.enabled === 'boolean', 400, 'invalid-access-operation');
          const path = 'registrationApplications/' + target;
          const application = await txn.read(path);
          requireAccess(application && safeEmail(application.email), 404, 'application-not-found');
          requireAccess(input.at===application.at,409,'access-changed');
          if(input.enabled){
            if (presence) {
              const raw = await txn.read(accountPath(target));
              projection = { restrictions: restrictions(raw), operation: raw?.presenceOperation ?? '' };
            }
            const invitation=application.invitation as InvitationClaim|undefined;
            const verifiedEnrollment=application.verifiedEnrollment;
            const admission={at,...(application.unverified===true && {passwordAddress:application.email})};
            if(invitation || verifiedEnrollment){
              const scope=input.scope;
              const proof=input.inviteProof as Proof;
              const keys=(invitation?.keys??verifiedEnrollment?.keys) as DevicePublicKeys;
              requireAccess(uid!==target && typeof scope==='string' && object(proof,['id','binding','issued','issuer','signature','inviteDevice']) &&
                proof.inviteDevice===keys?.deviceId && isDeviceId(proof.inviteDevice) && keys?.uid===target && await verifyDevicePublicKeys(keys) && proof.issuer===await issuerId(scope,uid) &&
                (proof.issued===application.at && (!invitation || at-proof.issued<lifetime)) && await verifyContact(scope,target,await accountKeyFingerprint(keys),proof,at,anchors)==='verified',
                409,'invitation-check-required');
              const anchor=anchors.find(item=>item.scope===scope && item.issuer===proof.issuer)!;
              if(invitation){
                requireAccess(typeof input.inviteSignature==='string' && /^[A-Za-z0-9_-]{86}$/.test(input.inviteSignature),409,'invitation-check-required');
                const signer=await crypto.subtle.importKey('spki',decode(anchor.key),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
                requireAccess(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},signer,decode(input.inviteSignature),
                invitationApproval(scope,{uid:target,email:application.email,at:application.at,unverified:application.unverified,invitation})),
                409,'invitation-check-required');
              }else{
                requireAccess(registrationKey && application.unverified===false &&
                  await verifyRegistration(await registrationKey,verifiedEnrollment.receipt,target,application.email,application.at,keys) &&
                  currentVerifiedEmail && safeEmail(await currentVerifiedEmail(target))===application.email,
                  409,'registration-device-changed');
              }
              const [used,identity,existing,active,limits]=await Promise.all([
                invitation?txn.read('usedContactInvites/'+invitation.id):undefined,txn.read('cryptoIdentities/'+target),txn.read('contactProofs/'+target),
                activeSigner(txn,uid,anchors.find(anchor=>anchor.scope===scope && anchor.issuer===proof.issuer)),txn.read(accountPath(uid))]);
              requireAccess(!used && !identity && !existing && active && !isAccountUnavailable(restrictions(limits),at),409,'invitation-changed');
              if(invitation)txn.create('usedContactInvites/'+invitation.id,{at});
              else {
                // Publish the exact confirmed device in the same commit as access.
                const {version,deviceId,accountSigningPublicKey,...publicDevice}=keys;
                const createdAt=new Date(at);
                const identityPath='cryptoIdentities/'+target;
                txn.create(identityPath,{version,uid:target,firstDeviceId:deviceId,accountSigningPublicKey,createdAt});
                txn.create(identityPath+'/devices/'+deviceId,{...publicDevice,version,deviceId,createdAt});
              }
              txn.create('contactProofs/'+target,{actor:uid,scope,proof});
              txn.create(admissionPath(target),{...admission,approvedAccountKey:keys.accountSigningPublicKey,approvedDevice:keys.deviceId,inviteSignature:proof.signature});
            }else{
              requireAccess(!input.inviteProof,409,'access-changed');
              requireAccess(application.unverified!==true || input.identityChecked===true,400,'identity-check-required');
              txn.create(admissionPath(target),admission);
            }
          }
          else txn.set('registrationRejections/'+target,{at});
          txn.delete(path);
        } else {
          requireAccess(target && uid !== target, 400, 'invalid-access-operation');
          const [profile, targetGrant, raw] = await Promise.all([
            txn.read('users_public/' + target), txn.read('platformAdmins/' + target), txn.read(accountPath(target)),
          ]);
          requireAccess(profile && targetGrant?.active !== true && raw?.deleting !== true, 403, 'account-restriction-denied');
          const current = restrictions(raw);
          requireAccess(current.revision === input.revision, 409, 'access-changed');
          const hours = input.hours;
          const modeChanged = enumValue(input.mode, accountModes) && duration(hours) && (input.mode !== 'suspended' || hours > 0);
          if (modeChanged) {
            current.mode = input.mode as AccountMode;
            current.until = input.mode === 'suspended' ? at + hours * hour : 0;
          } else if (enumValue(input.feature, restrictedFeatures) && duration(input.hours)) {
            current.limits[input.feature] = input.hours ? at + input.hours * hour : 0;
          } else if (typeof input.warning === 'string' && input.warning.trim().length <= 200) {
            current.warning = input.warning.trim();
          } else {
            throw new AccountAccessError(400, 'invalid-access-operation');
          }
          current.revision++;
          if (presence && modeChanged) {
            if (isAccountUnavailable(current, at)) {
              // Revoke before committing the canonical restriction. A failed
              // transaction can leave access closed, never incorrectly open.
              await presence.fence(target, current.revision, id);
            } else projection = { restrictions: current, operation: id };
          }
          const presenceOperation = modeChanged ? id : raw?.presenceOperation;
          txn.set(accountPath(target), { ...current, ...(presenceOperation && { presenceOperation }) });
        }
        txn.create(audit, { action, actorId: uid, targetId: target || null, reason, at, operation: op, operationHash: signature,
          ...(typeof input.mode === 'string' && { mode: input.mode }),
          ...(typeof input.feature === 'string' && { feature: input.feature }),
          ...(typeof input.hours === 'number' && { hours: input.hours }) });
      });
      if (presence && projection) await presence.sync(target, projection.restrictions, projection.operation);
      return result;
    },
  };
}
