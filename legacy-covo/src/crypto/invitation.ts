import {decode,encode,type DevicePublicKeys} from './deviceKeys';

export const invitationLifetime = 2 * 86400000;
export const invitationId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
export const invitationTag = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export const invitationEmail = (email: string) => email.trim().toLowerCase();
export type InvitationClaim = {id:string; tag:string; keys:DevicePublicKeys};
export type InvitationApplication = {uid:string; email:string; at:number; invitation?:InvitationClaim; verifiedDevice?:DevicePublicKeys; unverified?:boolean};

export async function inviteTag(secret:string, scope:string, id:string, email:string, keys:DevicePublicKeys){
  const mac=await crypto.subtle.importKey('raw',decode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const data=JSON.stringify(['Covo invitation v1',scope,id,invitationEmail(email),keys.uid,keys.deviceId,keys.accountSigningPublicKey]);
  return encode(await crypto.subtle.sign('HMAC',mac,new TextEncoder().encode(data)));
}

export function invitationApproval(scope:string, applicant:InvitationApplication){
  const claim=applicant.invitation!;
  return new TextEncoder().encode(JSON.stringify(['Covo invitation approval v1',scope,applicant.uid,
    applicant.email,applicant.at,applicant.unverified===true,claim.id,claim.tag,claim.keys.deviceId,claim.keys.accountSigningPublicKey]));
}
