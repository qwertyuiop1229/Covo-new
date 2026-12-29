/** Phase 24A: offline design experiment. Never imported by the application. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeviceVault, unlockDeviceVault, exportAccountMaterial, accountKeyFingerprint} from '../../../src/crypto/deviceKeys';
import {createOlmIdentity,verifyOlmBundle,type OlmBundle} from '../../../src/crypto/olmDm';
import {linkedDirectory} from '../security-server/linkedDirectory';
import type {SecurityStore, SecurityTransaction} from '../security-server/store';

const secret='local synthetic fixture used only for this test';
async function device(uid:string,material?:Awaited<ReturnType<typeof exportAccountMaterial>>) {
  const vault=await createDeviceVault(uid,secret,material);
  const keys=await unlockDeviceVault(vault,secret);
  const {bundle}=await createOlmIdentity(vault.publicKeys,keys.deviceSigningKey);
  return {bundle,vault};
}
type Evidence={owner:string;peer:string;fingerprint:string;generation:number};
const subject=(b:OlmBundle)=>accountKeyFingerprint(b.device);
const signed=(e:Evidence)=>new TextEncoder().encode(JSON.stringify(['24A-test-only',e.owner,e.peer,e.fingerprint,e.generation]));
const algo={name:'ECDSA',hash:'SHA-256'};
const bytes=(data:unknown)=>Buffer.byteLength(JSON.stringify(data));

test('24A: distinguish a valid key chain from independently verified peer identity',async t=>{
  const me='owner', peer='contact';
  const main=await device(me), first=await device(peer);
  const phone=await device(peer,await exportAccountMaterial(first.vault,secret));
  const other=await device(peer);
  const fp=await subject(first.bundle);
  assert.equal(await subject(phone.bundle),fp);
  assert.notEqual(await subject(other.bundle),fp);
  await verifyOlmBundle(other.bundle,peer); // A different, internally consistent account can also pass.
  const trusted:Evidence={owner:me,peer,fingerprint:fp,generation:2};
  const witness=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const sign=async (e:Evidence)=>({e,sig:Buffer.from(await crypto.subtle.sign(algo,witness.privateKey,signed(e))).toString('base64url')});
  const receipt=await sign(trusted);
  // Precondition: witness is independently pinned, freshness/authorization checked outside this model.
  async function decide(bundles:OlmBundle[],pin?:Evidence,proof?:typeof receipt,live=true) {
    if(!live || ![1,2].includes(bundles.length) || new Set(bundles.map(b=>b.device.deviceId)).size!==bundles.length)return 'stop';
    for(const b of bundles) {
      try {await verifyOlmBundle(b,peer);}catch{return 'stop';}
      if(b.device.accountSigningPublicKey!==bundles[0].device.accountSigningPublicKey)return 'stop';
    }
    const key=await subject(bundles[0]);
    if(pin && (pin.owner!==me || pin.peer!==peer || pin.fingerprint!==key))return 'stop';
    if(proof) {
      const {e,sig}=proof;
      if(e.owner!==me || e.peer!==peer || e.fingerprint!==key || e.generation<(pin?.generation??1)
        || !await crypto.subtle.verify(algo,witness.publicKey,Buffer.from(sig,'base64url'),signed(e)))return 'stop';
    }
    return pin || proof ? 'continue':'compare';
  }
  const a=[first.bundle], b=[other.bundle];
  assert.equal(await decide(a),'compare');
  assert.equal(await decide(b),'compare');
  assert.equal(await decide(a,undefined,receipt),'continue');
  assert.equal(await decide(b,undefined,receipt),'stop');
  assert.equal(await decide(b,trusted),'stop');
  assert.equal(await decide([phone.bundle],trusted),'continue');
  assert.equal(await decide([...a,phone.bundle],trusted),'continue');
  assert.equal(await decide([...a,...b],trusted),'stop');
  assert.equal(await decide([...a,...a],trusted),'stop');
  assert.equal(await decide([main.bundle],trusted),'stop');
  assert.equal(await decide(a,trusted,undefined,false),'stop');
  assert.equal(await decide(a,trusted,await sign({...trusted,generation:1})),'stop');
  assert.equal(await decide(a,undefined,await sign({...trusted,owner:'elsewhere'})),'stop');
  assert.equal(await decide(a,undefined,await sign({...trusted,peer:'different'})),'stop');
  assert.equal(await decide(a,undefined,{...receipt,e:{...trusted,generation:3}}),'stop');
  assert.equal(await decide(b,trusted,await sign({...trusted,fingerprint:await subject(other.bundle),generation:3})),'stop');
  await t.test('actual directory handler with in-memory records: count reads and JSON bytes', async()=>{
    const second=await device(me,await exportAccountMaterial(main.vault,secret));
    for(const [own,peers] of [[[main.bundle],a],[[main.bundle],[...a,phone.bundle]],[[main.bundle,second.bundle],[...a,phone.bundle]]]) {
      const rows=new Map<string,Record<string,any>>();
      const thread=[me,peer].sort().join('__');
      rows.set('dmThreads/'+thread,{participantIds:[me,peer]});
      for(const group of [own,peers]){
        const uid=group[0].device.uid;
        const path='deviceLifecycle/'+uid;
        rows.set(path,{revision:2,devices:Object.fromEntries(group.map(x=>[x.device.deviceId,{keys:x.device,revoked:false}])),
          deliveryDevices:group.map(x=>x.device.deviceId)});
        for(const x of group)rows.set(path+'/linkedKeys/'+x.device.deviceId,{bundle:x,claims:[]});
      }
      let reads=0;
      const db:SecurityStore={transaction:async work=>work({read:async(path:string)=>{reads++;return rows.get(path);}} as SecurityTransaction)};
      const result=await linkedDirectory(db,me,main.bundle.device.deviceId,2,{op:'directory',peer});
      assert.ok('peer' in result && result.peer);
      const initial=reads;
      assert.equal(await decide(result.peer.bundles,trusted),'continue');
      assert.equal(reads,initial);
      assert.equal(reads,6+own.length+peers.length);
      if(own.length===2){
        const round=(checkPin:boolean)=>Promise.all(Array.from({length:20},async()=>{
          const dir=await linkedDirectory(db,me,main.bundle.device.deviceId,2,{op:'directory',peer});
          if(!dir.peer)throw Error('missing peer');
          if(checkPin) assert.equal(await decide(dir.peer.bundles,trusted),'continue');
          return bytes(dir);
        }));
        const measure=async(checkPin:boolean)=>{
          const start=reads;
          const sizes=[...await round(checkPin),...await round(checkPin)];
          return {calls:sizes.length,reads:reads-start,bytes:sizes.reduce((a,b)=>a+b,0)};
        };
        const baseline=await measure(false);
        const proposed=await measure(true);
        assert.deepEqual(proposed,baseline);
        console.log({baseline,proposed});
        assert.equal(reads,initial*81);

      }
      console.log(JSON.stringify({devices:own.length+peers.length,reads:initial,body:bytes(result),localExtraReads:reads-initial*(own.length===2?81:1),
        optionalReceiptExtraBytes:bytes({...result,receipt})-bytes(result),pinBytes:bytes(trusted)}));
    }
  });
});


