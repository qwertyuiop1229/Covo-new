import {exerciseBoundary} from './mlsBoundary.fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptMlsWelcome, commitMlsChange, encryptMlsMessage, newMlsGroup, newMlsPackage,
  nextMlsRoster, receiveMlsEvent, validateMlsWire, type MlsEvent, type MlsRoom,
} from './mlsGroup';

const group = 'test-server/project';
const device = 'AAAAAAAAAAAAAAAAAAAAAA';

test('MLS rotates on join, leave and ban, with captured new ciphertext unreadable to former members', async () => {
  const [alice, bob, carol] = await Promise.all(['Alice', 'Bob', 'Carol'].map((uid) => newMlsPackage(uid, device)));
  const { keyPackage: _public, ...founder } = alice.join;
  const room: MlsRoom = { epoch: 0, revision: 0, seq: 0, roster: [founder], joins: [], removals: [], bans: [], closed: false };
  let author = await newMlsGroup(group, alice);
  async function change() {
    const id = crypto.randomUUID();
    const result = await commitMlsChange(group, author, room, id);
    assert.equal(validateMlsWire(group, room.epoch, 'commit', result.wire), true);
    const roster = nextMlsRoster(room);
    const event: MlsEvent = { id, seq: ++room.seq, epoch: ++room.epoch, author: 'Alice', kind: 'commit',
      wire: result.wire, roster, welcome: result.welcome };
    room.roster = roster;
    room.joins = [];
    room.removals = [];
    author = result.state;
    return event;
  }
  room.joins = [bob.join];
  const addedBob = await change();
  let bobState = await acceptMlsWelcome(group, bob, addedBob);
  const bobRoster = [...room.roster];
  room.joins = [carol.join];
  const addedCarol = await change();
  bobState = (await receiveMlsEvent(group, bobState, bobRoster, addedCarol)).state;
  let carolState = await acceptMlsWelcome(group, carol, addedCarol);
  async function message(body: string) {
    const id = crypto.randomUUID();
    const result = await encryptMlsMessage(group, author, room, id, 'Alice', body);
    author = result.state;
    assert.equal(validateMlsWire(group, room.epoch, 'message', result.wire), true);
    assert.equal(result.wire.includes(body), false);
    return { id, seq: ++room.seq, epoch: room.epoch, author: 'Alice', kind: 'message' as const, wire: result.wire };
  }
  const original = await message('three members can read');
  assert.equal((await receiveMlsEvent(group, bobState, room.roster, original)).line?.text, 'three members can read');
  carolState = (await receiveMlsEvent(group, carolState, room.roster, original)).state;
  const beforeLeave = [...room.roster];
  room.removals = ['Bob'];
  await assert.rejects(encryptMlsMessage(group, author, room, crypto.randomUUID(), 'Alice', 'must wait'));
  const exited = await change();
  carolState = (await receiveMlsEvent(group, carolState, beforeLeave, exited)).state;
  const afterLeave = await message('after voluntary exit');
  await assert.rejects(receiveMlsEvent(group, bobState, beforeLeave, afterLeave));
  carolState = (await receiveMlsEvent(group, carolState, room.roster, afterLeave)).state;
  const beforeBan = [...room.roster];
  room.removals = ['Carol'];
  room.bans = ['Carol'];
  await change();
  const afterBan = await message('after ban');
  await assert.rejects(receiveMlsEvent(group, carolState, beforeBan, afterBan));
  assert.equal(room.epoch, 4);
});

test('MLS accepts two devices per participant at the 30 person boundary',async t=>{
  const {room,cryptoMs,largestWire,largestWelcome}=await exerciseBoundary();
  t.diagnostic(JSON.stringify({largestWire,largestWelcome,roomBytes:JSON.stringify(room).length,cryptoMs}));
});
