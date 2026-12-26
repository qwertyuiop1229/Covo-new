import type { SecurityTransaction, SecurityStore } from './store';

const key = /^[A-Za-z0-9_-]{1,128}$/;
const post = /^[a-f0-9-]{36}$/;
const week = 7 * 86400000;
type Vote = { at: number; mask: number };

export function validBatch(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 24 && new Set(value).size === value.length
    && value.every(id => typeof id === 'string' && post.test(id));
}

// The private sidecar is bounded, never returned to clients and scoped to the
// exact active devices. A change of membership invalidates all previous votes.
export async function agree(txn: SecurityTransaction, root: string, devices: string[][], actor: string,
  ids: string[], sequence?: number, linkedDevice?:string,groupDevice?:string) {
  const member = devices.findIndex(([uid,id]) => uid === actor && (groupDevice===undefined || id===groupDevice) && (linkedDevice===undefined || id===linkedDevice));
  if (member < 0 || devices.length > (sequence===undefined?12:24) || !validBatch(ids)) throw Error('Invalid retention scope');
  const group = sequence !== undefined;
  const prefix = root + (group ? '/events/' : linkedDevice?'/linkedMessages/':'/encryptedMessages/');
  const path = root + (linkedDevice?'/retention/linked':'/retention/v1');
  const scope = JSON.stringify(devices);
  const [saved, rows] = await Promise.all([txn.read(path), Promise.all(ids.map(id => txn.read(prefix + id)))]);
  const votes = new Map<string, Vote>(saved?.scope === scope ? Object.entries(saved!.votes) : []);
  const approved: string[] = [];
  let latest = 0;
  let changed = false;
  const cutoff = Date.now() - week;
  for (const [i, item] of rows.entries()) {
    const id = ids[i];
    if (!item || item.id !== id) continue;
    const at = group ? item.confirmedAt : item.createdAt?.toMillis?.() ?? Date.parse(item.createdAt?.value ?? '');
    if (!Number.isFinite(at) || at <= 0 || at > cutoff) continue;
    if (group ? item.kind !== 'message' || !Number.isSafeInteger(item.seq) || item.seq <= 0 || item.seq > sequence! - 100
      : (!linkedDevice && item.messageType !== 1) || item.sender === item.recipient || !devices.every(([uid]) => uid === item.sender || uid === item.recipient)) continue;
    if(linkedDevice && (!devices.some(([uid,id])=>uid===item.sender && id===item.device) ||
      !devices.every(([,id])=>id===item.device || item.copies?.[id]) ||
      Object.keys(item.copies??{}).length!==devices.length-1)) continue;
    const old = votes.get(id);
    const mask = (old && old.at === at ? old.mask : 0) | (1 << member);
    if (old && old.at === at && old.mask === mask) continue;
    changed = true;
    if (mask === (1 << devices.length) - 1) {
      approved.push(id);
      latest = Math.max(latest, at);
      votes.delete(id);
    } else votes.set(id, { at, mask });
  }
  if (!changed) return true;
  // This counts envelopes, including controls. Both devices independently
  // enforce the stricter floor of 100 visible posts before submitting.
  if (!group && approved.length && !await txn.hasNewerDm?.(root, new Date(latest + 1),!!linkedDevice)) return false;
  for (const id of approved) {
    txn.delete(prefix + id);
    txn.delete(root + '/readReceipts/' + id);
  }
  if (votes.size) txn.set(path, { scope, votes: Object.fromEntries([...votes].slice(-1024)) });
  else if (saved) txn.delete(path);
  return true;
}

export async function confirmDmHistory(db: SecurityStore, thread: string, uid: string, device: string, ids: string[],revision?:unknown) {
  if (!validBatch(ids) || !key.test(uid) || !/^[A-Za-z0-9_-]{3,260}$/.test(thread)) return false;
  return db.transaction(async txn => {
    const root = 'dmThreads/' + thread;
    const dm=await txn.read(root);
    const pair=dm?.participantIds;
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.includes(uid) || new Set(pair).size !== 2
      || !pair.every(part => typeof part === 'string' && key.test(part))) return false;
    const peer = pair.find(part => part !== uid);
    const [a,b,x,y] = await Promise.all([txn.read('deviceLifecycle/' + pair[0]), txn.read('deviceLifecycle/' + pair[1]),
      txn.read('users_private/' + uid + '/blocked/' + peer), txn.read('users_private/' + peer + '/blocked/' + uid)]);
    if (x || y || !a || !b) return false;
    const states = [a,b];
    if(revision!==undefined){
      if(!dm?.linkedDelivery || !device || !Number.isSafeInteger(revision) || states[pair.indexOf(uid)].revision!==revision) return false;
      const devices:string[][]=[];
      for(const [i,state] of states.entries()){
        const live=Object.keys(state.devices??{}).filter(id=>state.devices[id].revoked===false).sort();
        if(!live.length || live.length>2 || live.length!==state.deliveryDevices?.length ||
          !live.every(id=>state.deliveryDevices.includes(id))) return false;
        for(const id of live) devices.push([pair[i],id]);
      }
      if(!devices.some(([owner,id])=>owner===uid && id===device))return false;
      return await agree(txn,root,devices,uid,ids,undefined,device)?true:'deferred';
    }
    if (states.some(s => !s.activeDeviceId || s.devices?.[s.activeDeviceId]?.revoked !== false)
      || states[pair.indexOf(uid)].activeDeviceId !== device) return false;
    const accepted = await agree(txn, root, states.map((s,i) => [pair[i], s.activeDeviceId, String(s.activeEpoch ?? 0)]), uid, ids);
    return accepted ? true : 'deferred' as const;
  });
}
