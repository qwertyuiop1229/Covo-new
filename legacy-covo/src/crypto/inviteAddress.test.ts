import test from 'node:test';
import assert from 'node:assert/strict';
import {inviteAddressTag} from '../inviteAddress';

test('invitation address check accepts email case differences and rejects a different address',async()=>{
  const secret='A'.repeat(43);
  const id='8e3ac36f-8763-4454-b88c-44fad2483df3';
  const tag=await inviteAddressTag(secret,id,'user@example.test');
  assert.match(tag,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(tag,await inviteAddressTag(secret,id,' USER@EXAMPLE.TEST '));
  assert.notEqual(tag,await inviteAddressTag(secret,id,'other@example.test'));
  assert.notEqual(tag,await inviteAddressTag(secret,id+'1','user@example.test'));
});
