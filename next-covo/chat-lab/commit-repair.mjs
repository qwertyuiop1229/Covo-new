// Only public MLS commits are retained. A client must validate them from
// its own saved state. Neither a Welcome nor another device's secret is a repair.
import {validateMlsWire} from '../../src/crypto/mlsGroup.ts';
import {catchUp} from './offline-rekey.mjs';
import {expiring} from './expiry-scope.mjs';

export function validateChanges(step){
 if(!step.changes)return;
 const {room,before,changes}=step;
 if(!expiring(room)||!Array.isArray(changes)||changes.length!==2)throw Error('commit scope');
 for(const [i,c] of changes.entries()){
  // MLS signs a transition using the prior epoch.
  if(c.kind!=='commit'||c.epoch!==before+i+1||!Number.isSafeInteger(c.seq)||
    !Array.isArray(c.roster)||c.roster.length>60||c.roster.some(m=>Object.keys(m).some(k=>
     !['uid','device','packageId','signatureKey','since','membershipStarted','initializesRoom'].includes(k)))||
    Object.keys(c).some(k=>!['kind','epoch','seq','author','authorDevice','wire','id','roster'].includes(k))||
    !validateMlsWire(room,c.epoch-1,'commit',c.wire))throw Error('invalid public commit');
 }
}
export async function installRepair(store){
 await store.db.batch([
  store.db.prepare('CREATE TABLE commit_index(room TEXT, epoch INTEGER, rotation TEXT, step INTEGER, PRIMARY KEY(room,epoch)) WITHOUT ROWID'),
  store.db.prepare(`CREATE TRIGGER index_rotation AFTER UPDATE OF done ON rotations WHEN OLD.done=0 AND NEW.done=1 BEGIN
   INSERT INTO commit_index SELECT json_extract(j.value,'$.room'), json_extract(j.value,'$.before')+2, NEW.id,j.key
   FROM json_each(NEW.plan,'$.rooms') j WHERE json_array_length(j.value,'$.changes')=2;
  END`)
 ]);
}
export async function recover(store,s,room,saved,partial=[],clock=Date.now()){
 const [access]=await store.run(`SELECT epoch,since FROM access WHERE room=? AND device=? AND uid=? AND pub=? AND cutoff<? AND frozen=0`,
 room,s.device,s.uid,s.pub,s.at);
 if(!access||saved.group.epoch<access.since)throw Error('denied');
 const byEpoch=new Map(partial.map(c=>[c.epoch,c]));
 if(byEpoch.size!==partial.length||partial.some(c=>!Number.isInteger(c.epoch)||c.epoch<=saved.group.epoch||c.epoch>access.epoch))
  throw Error('ambiguous history');
 const missing=[];
 for(let epoch=saved.group.epoch+1;epoch<=access.epoch;epoch++)if(!byEpoch.has(epoch))missing.push(epoch);
 // Limit the amount returned per query. Recheck the device at every boundary.
 for(let i=0;i<missing.length;i+=8){
  const rows=await store.run(`SELECT j.value AS epoch,
    json_extract(r.plan,'$.rooms['||ci.step||'].changes['||(1+j.value-ci.epoch)||']') AS data
    FROM access a CROSS JOIN json_each(?) j
    CROSS JOIN commit_index ci CROSS JOIN rotations r
    WHERE a.room=? AND a.device=? AND a.uid=? AND a.pub=? AND a.cutoff<? AND a.frozen=0 AND a.epoch=?
    AND j.value>a.since AND ci.room=a.room AND ci.epoch IN (j.value,j.value+1)
    AND r.id=ci.rotation AND r.done=1`,JSON.stringify(missing.slice(i,i+8)),room,s.device,s.uid,s.pub,s.at,access.epoch);
  for(const row of rows){
   const c=JSON.parse(row.data);
   if(c?.epoch!==row.epoch||byEpoch.has(c.epoch)||!c.roster.some(m=>m.device===s.device&&m.uid===s.uid))
    throw Error('key history');
   byEpoch.set(c.epoch,c);
  }
 }
 if(byEpoch.size!==access.epoch-saved.group.epoch)throw Error('trusted rejoin needed');
 return catchUp(store,s,room,saved,[...byEpoch.values()].sort((a,b)=>a.epoch-b.epoch),clock);
}
