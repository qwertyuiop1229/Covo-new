import assert from 'node:assert/strict';
import test from 'node:test';
import {createLegacyAccountCleanup} from './legacyServerData';

test('account cleanup touches only the selected legacy account and its exact DM room',async t=>{
  const bodies:Record<string,null>[]=[];
  t.mock.method(globalThis,'fetch',async (_url:string,options:RequestInit)=>{
    assert.equal(options.method,'PATCH');
    bodies.push(JSON.parse(String(options.body)));
    return new Response(null,{status:204});
  });
  const cleanup=createLegacyAccountCleanup('https://fixture.asia-southeast1.firebasedatabase.app',async()=>'fixture');
  await assert.rejects(async()=>cleanup.room('Other__Peer',['Owner','Peer']));
  await cleanup.room('Owner__Peer',['Peer','Owner']);
  await cleanup.account('Owner');
  assert.deepEqual(bodies,[{
    'messages/dmThreads/Owner__Peer':null,'reactions/dmThreads/Owner__Peer':null,'typing/dmThreads/Owner__Peer':null,
    'roomAccess/dmThreads/Owner__Peer':null,'readState/Peer/dms/Owner__Peer':null,'readState/Owner/dms/Owner__Peer':null,
  },{'presence/Owner':null,'readState/Owner':null}]);
});
