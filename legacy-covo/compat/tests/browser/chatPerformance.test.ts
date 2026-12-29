import { sharedSources } from '../../shared-sources.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { Auth } from 'firebase-admin/auth';
import { chromium, type Locator, type Page } from 'playwright';
import tailwindcss from '@tailwindcss/vite';
import { createServer } from 'vite';
import { createSecurityServer } from '../../security-server/nodeServer';
import { restSecurityStore } from '../../security-server/restStore';
import { observeDmTraffic } from './dmTraffic';
import { observeMlsTraffic } from './mlsTraffic';
import type { OlmBundle } from '../../../../src/crypto/olmDm';

declare global {
  interface Window {
    benchmarkDevice: Promise<string>;
    measured: { shown?: number; cleared?: number; dom?: number; saved?: number; bodies: number };
    armBenchmark(operation: Operation, marker: string, composer?: string): void;
    setBenchmarkVisibility(hidden: boolean): number;
    benchmarkBodyRender(text: string): void;
    benchmarkQueueSaved(): void;
    benchmarkLoseDmReceipt?: boolean;
    benchmarkDropDmBeforeSend?: boolean;
    createBenchmarkReplacement(): Promise<OlmBundle>;
    materializeBenchmarkMlsDevice(): Promise<void>;
    setBenchmarkChatOpen(open: boolean): void;
    dmInboxWork: Array<{ snapshot: number; scanned: number; processed: number }>;
    recordDmInboxWork(snapshot: number, scanned: number, processed: number): void;
    mlsSignals: number[];
    beforeMlsPost?: () => Promise<void>;
    releaseMlsPost?: () => void;
    benchmarkLoseMlsReceipt?: boolean;
  }
}

type Operation = 'message' | 'reaction' | 'delete' | 'ready';
type Result = {
  sender: number; recipient: number; composer?: number;
  save?: number; afterSave?: number; frame: number; senderBodies: number; recipientBodies: number;
};
const project = 'demo-covo-perf';
const emulator = /^(?:127\.0\.0\.1|localhost):(\d+)$/.exec(process.env.FIRESTORE_EMULATOR_HOST ?? '');
const environment = '/tests/browser/chatPerformanceEnvironment.ts';
const passphrase = 'benchmark violet meadow quiet brook';
const sampleCount = 12;

test('measure list and legacy chat subscriptions during navigation and reconnect', { timeout: 65_000 }, async (t) => {
  assert.ok(emulator, 'Start this benchmark with npm run test:chat-performance');
  const firestorePort = emulator[1];
  const database = restSecurityStore({ project, emulatorOrigin: 'http://127.0.0.1:' + firestorePort, token: async () => 'owner' });
  const run = randomBytes(8).toString('hex');
  const uid = 'a' + run;
  const peer = 'b' + run;
  const owner = 'c' + run;
  const thread = uid + '__' + peer;
  const serverId = 'server-' + run;
  const server = 'servers/' + serverId;
  const channel = server + '/channels/general';
  const otherId = serverId + '-other';
  const other = 'servers/' + otherId;
  const createdAt = new Date();
  const event = { title: '定例会', startAt: '2027-01-01T12:00:00Z', createdBy: owner, rsvpIds: [] };
  await database.transaction(async (txn) => {
    txn.set('users_public/' + uid, { uid, displayName: 'Local user' });
    txn.set('users_private/' + uid, {});
    txn.set('users_public/' + peer, { uid: peer, displayName: 'Local peer' });
    txn.set('users_private/' + uid + '/joinedServers/' + serverId, { serverId });
    txn.set(server, { name: '作業サーバー', ownerId: owner });
    txn.set(server + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: ['reader'] });
    txn.set(server + '/members/' + owner, { uid: owner });
    txn.set('users_private/' + uid + '/joinedServers/' + otherId, { serverId: otherId });
    txn.set(other, { name: '別のサーバー', ownerId: owner });
    txn.set(other + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: [] });
    txn.set(other + '/channels/background-general', { name: '別のチャンネル', type: 'text', createdAt });
    txn.set(other + '/channels/background-general/messages/old', { content: '別の履歴', authorId: uid, createdAt });
    txn.set(other + '/channels/restricted/messages/first', { content: '限定履歴', authorId: uid, createdAt });
    txn.set(other + '/channels/restricted', { name: 'ロール限定のチャンネル', type: 'text', accessRoleId: 'reader', createdAt });
    txn.set(channel, { name: '作業チャンネル', type: 'text', createdAt });
    txn.set(channel + '/messages/old', { content: '旧サーバー履歴', authorId: uid, createdAt });
    txn.set(channel + '/reactions/old', { messageId: 'old', emoji: '👍', userId: uid });
    txn.set(server + '/events/event1', event);
    txn.set('dmThreads/' + thread, { participantIds: [uid, peer], updatedAt: createdAt, lastMessageText: '作業DM' });
    txn.set('dmThreads/' + thread + '/messages/old', { content: '旧DM履歴', authorId: uid, createdAt });
    txn.set('dmThreads/' + thread + '/reactions/old', { messageId: 'old', emoji: '👍', userId: uid });
  });

  const cacheDir = await mkdtemp(join(tmpdir(), 'covo-session-traffic-'));
  const vite = await createServer({
    configFile: false, logLevel: 'error', cacheDir,
    optimizeDeps: { entries: ['tests/browser/sessionTrafficApp.tsx'] },
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [sharedSources(), {
      name: 'isolated-session-traffic',
      configureServer(dev) {
        dev.middlewares.use('/session-traffic', (_req, res) => {
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end('<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/tests/browser/sessionTrafficApp.tsx"></script>');
        });
      },
      transform(_code, id) {
        if (id.replace(/\\/g, '/').endsWith('/src/hooks/useCovoSession.ts')) {
          return _code.replace(/\bonSnapshot\(/g,'traceSnapshot(')+`
            function traceSnapshot(target,...rest) {
              const name=target._query?.path?.lastSegment();
              if(name==='messages')console.info('39G:history',target._query.path.firstSegment(),target._query.limit);
              if(name==='dmThreads'||name==='joinedServers'){
                (window.listCalls??=[]).push(name);
              }
              return onSnapshot(target,...rest);
            }`;
        }
        if (!id.replace(/\\/g, '/').endsWith('/src/firebase.ts')) return;
        return `
          import { initializeApp } from 'firebase/app';
          import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
          import { connectFirestoreEmulator as connectLite, getFirestore as getLite } from 'firebase/firestore/lite';
          export const firebaseConfig = { projectId: '${project}', firestoreDatabaseId: '(default)' };
          const app = initializeApp(firebaseConfig);
          export const db = getFirestore(app);
          const currentUser = { uid: '${uid}', emailVerified: true };
          const options = { mockUserToken: { sub: currentUser.uid, email_verified: true } };
          connectFirestoreEmulator(db, '127.0.0.1', ${firestorePort}, options);
          connectLite(getLite(app), '127.0.0.1', ${firestorePort}, options);
          export const auth = { app, currentUser, onAuthStateChanged(callback) { void callback(currentUser); return () => {}; } };
          export const rtdb = null, isRtdbEnabled = false;
          export const OperationType = {};
          export function handleFirestoreError(error) { throw error; }
        `;
      },
    }],
  });
  t.after(async () => { await vite.close(); await rm(cacheDir, { recursive: true, force: true }); });
  await vite.listen();
  const origin = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route(/^(?:https?):\/\/(?!127\.0\.0\.1:)/, (route) => route.abort());
  const tabs = await Promise.all([context.newPage(), context.newPage()]);
  const traces = tabs.map((page) => {
    const events:string[]=[];
    const failed = new WeakSet<object>();
    const requests = new Map<object,object>();
    page.on('requestfailed', req=>failed.add(req));
    page.on('response', res=>{if(res.status()>=400)failed.add(res.request())});
    page.on('console',msg=>{if(msg.text().startsWith('39G:'))events.push(msg.text())});
    page.on('requestfailed',req=>{if(req.url().includes('/Listen/channel'))events.push('failed '+req.failure()?.errorText)});
    page.on('response',res=>{if(res.url().includes('/Listen/channel')&&res.status()>=400)events.push('status '+res.status())});
    const queries: string[] = [];
    const channelParents: string[] = [];
    const restrictionTargets = new Set<number>();
    const history:{id:number,channel:boolean,resume:boolean}[]=[];
    const streams=new Map<string,number>();
    const commands:{stream:number,collection:string,id:number,rid:string|null,offset:string|null,slot:string,resume:boolean}[]=[];
    const initialLists:Record<string,number[]>={dmThreads:[],joinedServers:[]};
    let queryBytes = 0;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.port !== firestorePort || !url.pathname.endsWith('/Listen/channel')) return;
      for (const [key, value] of new URLSearchParams(request.postData() ?? '')) {
        if (!key.endsWith('__data__')) continue;
        const target = JSON.parse(value).addTarget;
        if (target?.documents?.documents?.some((path: string) => path.includes('/handles/'))) queries.push('handles');
        // A WebChannel reconnect can transmit the same logical target again.
        if (target?.documents?.documents?.some((path: string) => path.includes('/accountRestrictions/'))) {
          restrictionTargets.add(target.targetId);
        }
        const query = target?.query;
        const collection = query?.structuredQuery?.from?.[0]?.collectionId;
        if (!collection) continue;
        queries.push(collection);
        if(collection==='messages')history.push({id:target.targetId,channel:query.parent.includes('/channels/'),resume:!!target.resumeToken});
        if(Object.hasOwn(initialLists,collection)){
          initialLists[collection].push(target.targetId);
          const sid=url.searchParams.get('SID');
          if(sid && !streams.has(sid))streams.set(sid,streams.size+1);
          commands.push({stream:sid?streams.get(sid)!:0,collection,id:target.targetId,rid:url.searchParams.get('RID'),offset:new URLSearchParams(request.postData()??'').get('ofs'),slot:key,resume:!!target.resumeToken});
          requests.set(commands.at(-1)!,request);
        }
        if (collection === 'channels') channelParents.push(query.parent);
        if (collection === 'events' || collection === 'reactions') queryBytes += Buffer.byteLength(value);
      }
    });
    return {
      counts: () => Object.fromEntries(['dmThreads', 'joinedServers', 'channels', 'members', 'roles', 'messages', 'reactions', 'events']
        .map((name) => [name, queries.filter((entry) => entry === name).length])),
      inactiveChannelTargets: () => channelParents.filter((parent) => parent.endsWith('/' + other)).length,
      accepted:()=>commands.filter(command=>!failed.has(requests.get(command)!)),
      events,commands, history, listIds:()=>structuredClone(initialLists),
      searches: () => queries.filter((name) => name === 'handles').length,
      directoryLists: () => queries.filter((name) => name === 'users_public').length,
      restrictions: () => restrictionTargets.size,
      bytes: () => queryBytes,
    };
  });
  let ready=0;
  let release!:()=>void;
  const bothReady=new Promise<void>(resolve=>{release=resolve;});
  await Promise.all(tabs.map(async (page, index) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    page.setDefaultTimeout(10_000);
    await page.goto(origin + '/session-traffic?join=' + serverId + '-joined');
    const approve=page.getByText('端末確認を完了');
    await approve.waitFor();
    assert.equal(traces[index].counts().dmThreads,0);
    assert.equal(traces[index].counts().joinedServers,0);
    if (++ready===tabs.length)release();
    await bothReady;
    if (index===1 && process.env.COVO_STAGGER) {
      await tabs[0].getByText('旧サーバー履歴',{exact:true}).waitFor();
    }
    if (process.env.COVO_RECONNECT && index===0) {
      let interrupted=false;
      await page.route(/127\.0\.0\.1:\d+\/.*Listen\/channel/, route=>{
        if (!interrupted && route.request().postData()?.includes('joinedServers')) {
          interrupted=true;
          if(process.env.COVO_RECONNECT==='sid')return route.fulfill({status:400,body:'Unknown SID',headers:{'access-control-allow-origin':origin,'access-control-allow-credentials':'true'}});
          return route.abort('connectionreset');
        }
        return route.continue();
      });
    }
    traces[index].events.push('approve');await approve.click();
    await page.getByRole('button', { name: '作業DM' }).waitFor().catch((cause) => {
      throw new Error('Session could not load its DM list: ' + errors.join(' / '), { cause });
    });
    await page.getByRole('button', { name: '作業サーバー', exact: true }).waitFor();
    traces[index].events.push('dm');await page.getByRole('button', { name: '作業DM' }).click();
    await page.getByText('旧DM履歴', { exact: true }).waitFor();
    traces[index].events.push('channel');await page.getByRole('button', { name: '作業サーバー', exact: true }).click();
    await page.getByText('作業チャンネル', { exact: true }).waitFor();
    await page.getByText('旧サーバー履歴', { exact: true }).waitFor();
    await page.getByText('メンバー 2人', { exact: true }).waitFor();
    await page.getByText('自分のロール reader', { exact: true }).waitFor();
  }));
  for(const trace of traces) {
    assert.deepEqual(trace.events.filter(e=>e.startsWith('39G:history')),['39G:history dmThreads 1','39G:history servers 1']);
  }
  t.diagnostic(JSON.stringify({startup:traces.map(t=>t.events),initialHistory:traces.map(t=>t.history)}));
  const [primary, secondary] = tabs;
  const beforeRoundTrip = traces[0].counts();
  assert.deepEqual(traces.map(trace => trace.restrictions()), [1, 1]);
  await primary.getByRole('button', { name: '作業DM', exact: true }).click();
  await primary.getByText('旧DM履歴', { exact: true }).waitFor();
  await database.transaction(async txn => {
    txn.set(server + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: ['during-dm'] });
  });
  await primary.getByRole('button', { name: '作業サーバー', exact: true }).click();
  await primary.getByText('自分のロール during-dm', { exact: true }).waitFor();
  const afterRoundTrip = traces[0].counts();
  assert.equal(afterRoundTrip.members, beforeRoundTrip.members);
  assert.equal(afterRoundTrip.roles, beforeRoundTrip.roles);
  assert.equal(afterRoundTrip.channels, beforeRoundTrip.channels);
  assert.equal(traces[0].restrictions(), 1);
  t.diagnostic(JSON.stringify({ roundTripTargets: { members: afterRoundTrip.members - beforeRoundTrip.members,
    roles: afterRoundTrip.roles - beforeRoundTrip.roles, channels: afterRoundTrip.channels - beforeRoundTrip.channels } }));
  const lists=traces.map(trace=>trace.listIds());
  const calls=await Promise.all(tabs.map(p=>p.evaluate(()=>(window as Window & {listCalls?:string[]}).listCalls?.slice().sort())));
  t.diagnostic(JSON.stringify({initialTargetIds:lists,calls,history:traces.map(t=>t.history),wire:traces.map(t=>t.commands)}));
  for (const registered of calls) assert.deepEqual(registered,['dmThreads','joinedServers']);
  for(const pair of lists)for(const ids of Object.values(pair)) assert.equal(new Set(ids).size,1);
  // A new Firestore stream must reattach its existing targets. Reject duplicate
  // application listeners, target IDs or commands within a single stream.
  for (const trace of traces) {
    const commands=trace.accepted();
    assert.ok(commands.length>=2);
    if(process.env.COVO_RECONNECT && trace===traces[0])assert.ok(trace.commands.length>commands.length);
    const streams = new Set(commands.map(c=>c.stream));
    if(streams.size>1) {
      assert.ok(!streams.has(0));
      t.diagnostic('Startup Listen streams including reconnects: '+streams.size);
    }
    for(const stream of streams) {
      assert.deepEqual(commands.filter(c=>c.stream===stream).map(c=>c.collection).sort(),['dmThreads','joinedServers']);
    }
  }
  const beforeModal = traces.map((trace) => trace.counts());
  const inactiveBefore = traces.map((trace) => trace.inactiveChannelTargets());
  assert.deepEqual(inactiveBefore, [1, 1]);
  await primary.getByRole('button', { name: 'イベントを開く' }).click();
  await primary.getByText('定例会', { exact: true }).waitFor();
  await database.transaction(async (txn) => {
    txn.set(server + '/events/event1', { ...event, title: '定例会 更新' });
    txn.set(server + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: [] });
    txn.set(channel, { name: '作業チャンネル 更新', type: 'text', createdAt });
    txn.set('dmThreads/' + thread, { participantIds: [uid, peer], updatedAt: new Date(), lastMessageText: '作業DM 更新' });
  });
  await primary.getByText('定例会 更新', { exact: true }).waitFor();
  await Promise.all(tabs.map(async (page) => {
    await page.getByText('自分のロール', { exact: true }).waitFor();
    await page.getByText('作業チャンネル 更新', { exact: true }).waitFor();
    await page.getByRole('button', { name: '作業DM 更新', exact: true }).waitFor();
  }));
  await primary.getByRole('button', { name: '閉じる', exact: true }).click();
  await secondary.getByRole('button', { name: '切断', exact: true }).click();
  await database.transaction(async (txn) => {
    txn.set(server + '/events/event1', { ...event, title: '再接続後の定例会' });
    txn.set(channel + '/messages/another', { content: '再接続後の履歴', authorId: uid, createdAt: new Date() });
  });
  await primary.getByText('再接続後の履歴', { exact: true }).waitFor();
  await secondary.getByRole('button', { name: '再接続', exact: true }).click();
  await secondary.getByText('再接続後の履歴', { exact: true }).waitFor();
  const afterReconnect = traces.map((trace) => trace.counts());
  const inactiveAfterReconnect = traces.map((trace) => trace.inactiveChannelTargets());
  await secondary.getByRole('button', { name: 'イベントを開く' }).click();
  await secondary.getByText('再接続後の定例会', { exact: true }).waitFor();
  const final = traces.map((trace) => trace.counts());
  t.diagnostic(JSON.stringify({ beforeModal, afterReconnect, final,
    inactiveBefore, inactiveAfterReconnect, eventAndReactionCommandBytes: traces.map((trace) => trace.bytes()) }));
  assert.deepEqual(beforeModal.map(trace => [trace.channels, trace.members]), [[2, 1], [2, 1]]);
  // The history streams can resume an SDK target or open a new one independently.
  assert.equal(beforeModal[1].messages, 2);
  assert.ok(afterRoundTrip.messages - beforeRoundTrip.messages <= 2);
  assert.deepEqual(beforeModal.map((trace) => trace.events), [0, 0]);
  assert.deepEqual(afterReconnect.map((trace) => trace.events), [1, 0]);
  assert.deepEqual(final.map((trace) => trace.events), [1, 1]);
  assert.deepEqual(final.map((trace) => trace.reactions), [0, 0]);
  assert.ok(afterReconnect[1].dmThreads > beforeModal[1].dmThreads && afterReconnect[1].channels >= 4 && afterReconnect[1].members >= 2);
  assert.ok(inactiveAfterReconnect[1] >= 2);
  await primary.getByRole('button', { name: 'イベントを開く' }).click();
  await primary.getByText('再接続後の定例会', { exact: true }).waitFor();
  assert.equal(traces[0].counts().events, 2);
  await Promise.all(tabs.map((page) => page.getByRole('button', { name: '閉じる', exact: true }).click()));
  const beforeStop = traces.map((trace) => trace.counts().messages);
  const profile = { name: '作業サーバー', ownerId: owner };
  await database.transaction(async (txn) => txn.set(server, { ...profile, suspended: true }));
  await Promise.all(tabs.map(async (page) => {
    await page.getByRole('status').getByText('サーバーの利用停止中').waitFor();
    assert.equal(await page.getByText('旧サーバー履歴', { exact: true }).count(), 0);
  }));
  assert.deepEqual(traces.map((trace) => trace.counts().messages), beforeStop);
  await database.transaction(async (txn) => {
    txn.set(server, { ...profile, suspended: false });
    txn.set(channel + '/messages/resumed', { content: '解除後に取得する履歴', authorId: uid, createdAt: new Date() });
  });
  await Promise.all(tabs.map(async (page) => {
    await page.getByText('解除後に取得する履歴', { exact: true }).waitFor();
    assert.equal(await page.getByText('旧サーバー履歴', { exact: true }).count(), 0);
  }));
  assert.deepEqual(traces.map((trace) => trace.counts().messages), beforeStop.map((count) => count + 1));
  await Promise.all(tabs.map(async (page) => {
    const archive = page.getByText('暗号化前の履歴', { exact: true });
    await archive.click();
    await page.getByText('旧サーバー履歴', { exact: true }).waitFor();
    await archive.click();
  }));
  const backgroundEntry = primary.getByTestId('traffic-server-rail').locator('.dc-server-item')
    .filter({ has: primary.getByRole('button', { name: '別のサーバー', exact: true }) });
  await primary.getByRole('button', { name: '未読の試験データを表示' }).click();
  await backgroundEntry.getByText('2', { exact: true }).waitFor();
  const openSearch = () => primary.getByRole('button', { name: '移動先を検索' }).click();
  const search = primary.getByRole('dialog', { name: 'クイックスイッチャー' });
  await openSearch();
  await search.getByRole('textbox').fill('別のチャンネル');
  await search.getByRole('button', { name: /別のチャンネル/ }).waitFor();
  await search.getByRole('textbox').press('Escape');
  await primary.getByRole('button', { name: '未表示チャンネルを省く試作' }).click();
  assert.equal(await backgroundEntry.getByText('2', { exact: true }).count(), 0);
  await openSearch();
  await search.getByRole('textbox').fill('別のチャンネル');
  await search.getByText('一致するチャンネルやDMが見つかりませんでした').waitFor();
  await search.getByRole('textbox').press('Escape');
  t.diagnostic(JSON.stringify({ inactiveOnlyProjection: { quickSwitcherMatchLost: true, mentionBadgeLost: true } }));
  await primary.getByRole('button', { name: '未表示チャンネルを省く試作' }).click();
  await database.transaction(async (txn) => txn.set(other + '/channels/background-general',
    { name: '別のチャンネル 改名後', type: 'text', createdAt }));
  await openSearch();
  await search.getByRole('textbox').fill('改名後');
  await search.getByRole('button', { name: /別のチャンネル 改名後/ }).waitFor();
  await search.getByRole('textbox').press('Escape');
  const beforeSwitch = traces[0].counts();
  await primary.getByRole('button', { name: '別のサーバー' }).click();
  await primary.getByText('別のチャンネル 改名後', { exact: true }).waitFor();
  await primary.getByText('別の履歴', { exact: true }).waitFor();
  const afterSwitch = traces[0].counts();
  assert.equal(afterSwitch.channels, beforeSwitch.channels);
  assert.equal(afterSwitch.members - beforeSwitch.members, 1);
  assert.equal(afterSwitch.roles - beforeSwitch.roles, 1);
  assert.equal(afterSwitch.messages - beforeSwitch.messages, 1);
  t.diagnostic(JSON.stringify({ switchedServer: { channels: afterSwitch.channels - beforeSwitch.channels,
    members: afterSwitch.members - beforeSwitch.members, roles: afterSwitch.roles - beforeSwitch.roles,
    messages: afterSwitch.messages - beforeSwitch.messages } }));
  assert.equal(await primary.getByText('ロール限定のチャンネル', { exact: true }).count(), 0);
  await database.transaction(async (txn) => txn.set(other + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: ['reader'] }));
  await primary.getByText('ロール限定のチャンネル', { exact: true }).click();
  await primary.getByText('限定履歴', { exact: true }).waitFor();
  const restrictedStart = traces[0].counts().messages;
  await database.transaction(async (txn) => txn.set(other + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: [] }));
  await primary.getByText('ロール限定のチャンネル', { exact: true }).waitFor({ state: 'detached' });

  const staleHistory = await primary.getByText('限定履歴', { exact: true }).count();
  await database.transaction(async (txn) => {
    txn.set(other + '/channels/restricted/messages/second', { content: '権限復帰後の履歴', authorId: uid, createdAt: new Date() });
    txn.set(other + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: ['reader'] });
  });
  await primary.getByText('ロール限定のチャンネル', { exact: true }).waitFor();
  const restoredHistory = await primary.getByText('権限復帰後の履歴', { exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false);

  await secondary.getByRole('button', { name: '作業DM 更新' }).click();
  await secondary.getByText('旧DM履歴', { exact: true }).waitFor();
  // A cached message can render before the SDK has actually sent its Listen request.
  await database.transaction(async (txn) => txn.set('dmThreads/' + thread + '/messages/barrier',
    { content: 'DM購読開始を確認', authorId: uid, createdAt: new Date() }));
  await secondary.getByText('DM購読開始を確認', { exact: true }).waitFor();
  const beforeBackground = traces[1].counts().messages;
  await database.transaction(async (txn) => {
    txn.delete(channel);
    txn.set(server + '/channels/replacement', { name: '置き換え後', type: 'text', createdAt });
  });
  await secondary.getByRole('button', { name: '移動先を検索' }).click();
  await secondary.getByRole('dialog').getByRole('textbox').fill('置き換え後');
  await secondary.getByRole('button', { name: /置き換え後/ }).waitFor();
  await database.transaction(async (txn) => txn.set('dmThreads/' + thread + '/messages/fresh',
    { content: '更新中のDM履歴', authorId: uid, createdAt: new Date() }));
  await secondary.getByText('更新中のDM履歴', { exact: true }).waitFor();
  const roleCycle = { staleHistory, restoredHistory, resumed: traces[0].counts().messages - restrictedStart,
    unrelatedDmTargets: traces[1].counts().messages - beforeBackground };
  t.diagnostic(JSON.stringify({ roleCycle }));
  assert.deepEqual(roleCycle, { staleHistory: 0, restoredHistory: true, resumed: 1, unrelatedDmTargets: 0 });

  const handle = 'query' + run.slice(0, 6);
  await database.transaction(async (txn) => {
    txn.set('users_public/search' + run, { uid: 'search' + run, username: handle, displayName: '検索対象', updatedAt: new Date() });
    txn.set('handles/' + handle, { uid: 'search' + run });
  });
  await primary.getByRole('button', { name: 'DM相手を検索' }).click();
  const userQuery = primary.getByPlaceholder(/ユーザーIDを入力/);
  await userQuery.fill('lo');
  await primary.getByText('Local peer', { exact: true }).waitFor();
  await primary.waitForTimeout(300);
  assert.equal(traces[0].searches(), 0);
  await userQuery.fill(handle);
  await primary.getByText('検索対象', { exact: true }).waitFor();
  const started = traces[0].searches();
  assert.ok(started > 0);
  await database.transaction(async (txn) => {
    txn.set('users_public/member' + run, { uid: 'member' + run, username: 'member' + run, displayName: '新しい参加者' });
    txn.set(other + '/members/member' + run, { uid: 'member' + run, joinedAt: createdAt });
  });
  await primary.getByText('新しい参加者', { exact: true }).waitFor({ state: 'attached', timeout: 3000 });
  await primary.waitForTimeout(650);
  const profileRefresh = traces[0].searches() - started;
  await userQuery.fill('@' + handle.toUpperCase());
  await primary.waitForTimeout(450);
  const equivalent = traces[0].searches() - started - profileRefresh;
  await userQuery.fill('zzzz');
  await primary.getByText('該当するユーザーが見つかりません').waitFor();
  const changed = traces[0].searches() - started - profileRefresh - equivalent;
  t.diagnostic(JSON.stringify({ userSearch: { profileRefresh, equivalent, changed } }));
  assert.deepEqual([profileRefresh, equivalent, changed], [0, 0, 1]);
  assert.equal(traces[0].directoryLists(), 0);
  await primary.getByRole('dialog').getByRole('button', { name: '閉じる' }).click();

  const legacyPath = other + '/channels/restricted/messages/';
  await database.transaction(async (txn) => {
    for (let i=1; i<=41; i++) txn.set(legacyPath + 'archived' + i, { content: '過去ログ' + i, authorId: uid, createdAt: new Date(1000 + i) });
  });
  const disclosure = primary.getByText('暗号化前の履歴', { exact: true });
  const archiveMark = traces[0].counts().messages;
  await disclosure.click();
  await primary.getByText('過去ログ41', { exact: true }).waitFor({timeout:3000});
  assert.equal(await primary.locator('details p').count(), 20);
  assert.equal(await primary.getByText('過去ログ1', { exact: true }).count(), 0);
  await primary.getByText('以前の20件').click();
  await primary.getByText('過去ログ20', { exact: true }).waitFor({timeout:3000});
  await primary.getByText('以前の20件').click();
  await primary.getByText('過去ログ1', { exact: true }).waitFor({timeout:3000});
  assert.equal(await primary.locator('details p').count(), 3);
  assert.equal(traces[0].counts().messages - archiveMark, 3);
  await disclosure.click();
  const joined = server + '-joined';
  // Exercise the same callback used after accepting an invite. The membership update is seeded by the emulator.
  await primary.getByRole('button', { name: '参加後の移動を待つ' }).click();
  await database.transaction(async (txn) => {
    txn.set(joined, { name: '招待で参加したサーバー', ownerId: owner });
    txn.set(joined + '/members/' + uid, { uid, joinedAt: createdAt, roleIds: [] });
    txn.set('users_private/' + uid + '/joinedServers/' + serverId + '-joined', { serverId: serverId + '-joined' });
  });
  await primary.getByRole('button', { name: '招待で参加したサーバー' }).waitFor();
  assert.equal(await primary.getByRole('button', { name: '招待で参加したサーバー' }).getAttribute('aria-current'), null);
  await database.transaction(async (txn) => txn.set(joined + '/channels/welcome', { name: '招待で開くチャンネル', type: 'text', createdAt }));
  await primary.getByText('招待で開くチャンネル', { exact: true }).waitFor();
  assert.equal(await primary.getByRole('button', { name: '招待で参加したサーバー' }).getAttribute('aria-current'), 'page');
  await database.transaction(async txn => txn.set(joined + '/members/' + uid, { uid, roleIds: ['before-hidden'] }));
  await primary.getByText('自分のロール before-hidden', { exact: true }).waitFor();
  const beforeHiddenTrip = traces[0].counts();
  await primary.getByRole('button', { name: '作業DM 更新' }).click();
  await primary.getByText('更新中のDM履歴', { exact: true }).waitFor();
  await primary.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });
  await primary.getByRole('button', { name: '招待で参加したサーバー' }).click();
  await primary.waitForFunction(() => document.querySelector('[aria-current="page"]') !== null);
  await database.transaction(async txn => txn.set(joined + '/members/' + uid, { uid, roleIds: ['after-hidden'] }));
  await primary.getByText('自分のロール after-hidden', { exact: true }).waitFor();
  assert.equal(traces[0].counts().members, beforeHiddenTrip.members + 1);
  assert.equal(traces[0].counts().roles, beforeHiddenTrip.roles + 1);
  t.diagnostic('Inactive server membership and role subscriptions were recreated once after hiding the tab.');
  const beforeReturn = traces[0].counts().messages;
  await primary.getByRole('button', { name: '作業DM 更新' }).click();
  await primary.getByText('更新中のDM履歴', { exact: true }).waitFor();
  await primary.getByRole('button', { name: '招待で参加したサーバー' }).click();
  await primary.getByText('自分のロール after-hidden', { exact: true }).waitFor();
  await delay(300);
  assert.equal(traces[0].counts().messages - beforeReturn, 1,
    'Recheck the populated DM archive, skip the already confirmed empty channel archive');

  // A reload must still restore the existing destination after device approval.
  const reopen = async (text: string) => {
    const before=traces[0].history.length;
    await primary.reload();
    const gate=primary.getByText('端末確認を完了');
    await gate.waitFor();
    assert.equal(traces[0].history.length,before);
    await gate.click();
    await primary.getByText(text,{exact:true}).waitFor();
  };
  await reopen('招待で開くチャンネル');
  await primary.getByRole('button',{name:'作業DM 更新'}).click();
  await primary.getByText('更新中のDM履歴',{exact:true}).waitFor();
  await reopen('更新中のDM履歴');
});

async function openMessageMenu(row: Locator) {
  await row.locator('[data-menu-ready]').waitFor({ state: 'attached' });
  await row.click({ button: 'right' });
}

async function arm(page: Page, operation: Operation, marker: string, composer?: string) {
  await page.evaluate(({ operation, marker, composer }) => window.armBenchmark(operation, marker, composer),
    { operation, marker, composer });
}

function clickAt(button: Locator) {
  return button.evaluate((element: HTMLElement) => {
    const at = performance.timeOrigin + performance.now();
    element.click();
    return at;
  });
}

async function result(page: Page, stage: string, needsComposer = false) {
  try {
    await page.waitForFunction((needs) => window.measured.shown !== undefined && (!needs || window.measured.cleared !== undefined),
      needsComposer, { timeout: 10_000 });
  } catch (cause) {
    const notices = await page.locator('[role="alert"], [role="status"]').allTextContents();
    throw new Error(`${stage} timed out: ${notices.join(' / ')}`, { cause });
  }
  return page.evaluate(() => window.measured);
}

async function measure(sender: Page, recipient: Page, button: Locator, operation: Operation, marker: string, composer?: string): Promise<Result> {
  const visible = await Promise.all([sender, recipient].map((page) => page.evaluate(() => !document.hidden)));
  assert.ok(visible.every(Boolean), 'Warm benchmark pages must both be visible');
  await Promise.all([arm(sender, operation, marker, composer), arm(recipient, operation, marker)]);
  const start = await clickAt(button);
  const [own, others] = await Promise.all([result(sender, operation + ' sender', Boolean(composer)), result(recipient, operation + ' recipient')]);
  assert.ok(own.dom !== undefined && own.shown! >= own.dom && own.dom >= start && others.shown! >= start
    && (own.cleared ?? start) >= start, 'Invalid timestamps');
  if (composer) assert.ok(own.saved !== undefined && own.saved >= start && own.saved <= own.dom, 'Missing local save measurement');
  return { sender: own.shown! - start, recipient: others.shown! - start, composer: own.cleared === undefined ? undefined : own.cleared - start,
    save: own.saved === undefined ? undefined : own.saved - start, afterSave: own.saved === undefined ? undefined : own.dom - own.saved,
    frame: own.shown! - own.dom, senderBodies: own.bodies, recipientBodies: others.bodies };
}

function summary(results: Result[]) {
  function percentiles(values: number[]) {
    values.sort((a, b) => a - b);
    return [0.5, 0.95].map((quantile) => Math.round(values[Math.ceil(values.length * quantile) - 1]));
  }
  const composer = results.flatMap((result) => result.composer === undefined ? [] : [result.composer]);
  const save = results.flatMap((result) => result.save === undefined ? [] : [result.save]);
  const afterSave = results.flatMap((result) => result.afterSave === undefined ? [] : [result.afterSave]);
  return {
    n: results.length, sender: percentiles(results.map((result) => result.sender)),
    recipient: percentiles(results.map((result) => result.recipient)), ...(composer.length && { composer: percentiles(composer) }),
    ...(save.length && { save: percentiles(save), afterSave: percentiles(afterSave) }), frame: percentiles(results.map((result) => result.frame)),
    bodyRenders: [results.reduce((total, result) => total + result.senderBodies, 0),
      results.reduce((total, result) => total + result.recipientBodies, 0)],
  };
}

test('measure both chat screens with real encryption, local services and independent browser contexts', { timeout: process.env.COVO_TWENTY?2200000:180_000 }, async (t) => {
  assert.ok(emulator, 'Start this benchmark with npm run test:chat-performance');
  const database = restSecurityStore({ project, emulatorOrigin: 'http://127.0.0.1:' + emulator[1], token: async () => 'owner' });
  const archive = process.env.COVO_ARCHIVED_CLIENT ? resolve(process.env.COVO_ARCHIVED_CLIENT).replace(/\\/g, '/') : undefined;
  const cacheDir = await mkdtemp(join(tmpdir(), 'covo-chat-performance-'));
  const vite = await createServer({
    configFile: false, logLevel: 'error', cacheDir,
    optimizeDeps: { entries: ['tests/browser/chatPerformance.html'], exclude: ['@kinsh/vodozemac-wasm'] },
    server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [process.cwd(), ...(archive ? [archive] : [])] } },
    resolve: { dedupe: ['react', 'react-dom', 'firebase', 'idb'] },
    plugins: [sharedSources(), tailwindcss(), {
      name: 'local-performance-environment',
      enforce: 'pre',
      transform(code, id) {
        const path = id.replace(/\\/g, '/');
        if (archive && path.endsWith('/tests/browser/chatPerformanceApp.tsx')) {
          return code.replace("import { SecureDm } from '../../../../src/components/SecureDm';",
            'import { SecureDm as CurrentDm } from "../../../../src/components/SecureDm";\n'
            + 'import { SecureDm as ArchivedDm } from ' + JSON.stringify(archive + '/src/components/SecureDm.tsx') + ';\n'
            + 'const SecureDm = new URLSearchParams(location.search).has("archive") ? ArchivedDm : CurrentDm;');
        }
        if (/\/src\/(?:firebase|services\/deviceLifecycleClient)\.ts$/.test(path)) return "export * from '" + environment + "';";
        if (path.endsWith('/src/components/ChatEmojiPicker.tsx')) {
          return code.replace('text: string; inline?: boolean }) {', '$&\n  window.benchmarkBodyRender(text);');
        }
        if (['SecureDm', 'SecureGroupChat'].some((name) => path.endsWith('/src/components/' + name + '.tsx'))) {
          return code.replace(/enqueue\(payload, [^\n]+?\)\.then\(\(next\) => \{/, '$&\n      window.benchmarkQueueSaved();')
            .replace('const signal = snapshot.data();', '$&\n        if (signal && !snapshot.metadata.fromCache) window.mlsSignals.push(signal.seq);'
              + '\n        if (signal && window.benchmarkCountersOnly) delete signal.event;');
        }
        // This local server has no push binding. Keep the same DM-only benchmark scope.
        if(!process.env.COVO_TEST_PUSH_FAILURE && path.endsWith('/src/services/pushService.ts'))return code.replaceAll('import.meta.env.VITE_COVO_SECURITY_API_URL','undefined');
        if(['invite','registration'].includes(process.env.COVO_QR_CHAIN??'') && path.endsWith('/src/crypto/contactProof.ts')){
          // Advance the proof verifier only. Device challenges continue to use synchronized clocks.
          return code.replace('await fetchProof(),Date.now(),anchors','await fetchProof(),Date.now()+8*86400000,anchors');
        }
        if(path.endsWith('/src/crypto/contactSigners.ts')) return 'export const contactSigners=window.testSigners=[];';
        if(path.endsWith('/src/crypto/verifiedPeers.ts')) return 'export const verifiedPeers=window.benchContacts=[];';
        if(path.endsWith('/src/services/firestoreOlmDm.ts')) return code.replace('const snap = await getDocFromServer(bundleRef(userId));',
          'window.fixtureBundleReads=(window.fixtureBundleReads??0)+1; $&');
        if (path.endsWith('/src/services/linkedDmClient.ts')) return code.replace('update(data.lines,ready);','window.linkedFixtureHistory=data.lines.map(line=>line.text); update(data.lines,ready);')
          .replace('tx.set(proofRef,','window.proofWrites=(window.proofWrites??0)+1; $&')
          .replace('const stop=onSnapshot(proofRef','window.proofReads=(window.proofReads??0)+1; $&');
        if (path.endsWith('/src/crypto/olmDm.ts')) {
          return code.replace('await transport.send(envelope, firstAttempt, pending.notify);',
            'if (window.benchmarkDropDmBeforeSend) { window.benchmarkDropDmBeforeSend = false; throw new Error("Test-only dropped send"); }\n    $&'
            + '\n    if (window.benchmarkLoseDmReceipt) { window.benchmarkLoseDmReceipt = false; throw new Error("Test-only lost receipt"); }');
        }
        if (path.endsWith('/src/services/olmDmInbox.ts')) {
          return code.replace('if (migrationCursor) records.unshift',
            'window.recordDmInboxWork(snapshot.size, documents.length, records.length);\n          $&');
        }
        if (path.endsWith('/src/services/mlsTransport.ts')) {
          return code.replace('const response = await fetchWithWorkerDiagnostics(', 'if (command && window.beforeMlsPost) await window.beforeMlsPost();\n    $&')
            .replace('if (!response.ok)', 'if (command?.op === "send" && response.ok && window.benchmarkLoseMlsReceipt) {\n'
              + '      window.benchmarkLoseMlsReceipt = false; throw new Error("Test-only lost receipt");\n    }\n    $&');
        }
      },
    }],
  });
  t.after(async () => { await vite.close(); await rm(cacheDir, { recursive: true, force: true }); });
  await vite.listen();
  const origin = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
  const claims = new Map<string, { uid: string; email_verified: true; covoDevice?: string; auth_time?: number }>();
  const accountEmails=new Map<string,string>();
  const auth = {
    async getUser(uid:string){return {email:accountEmails.get(uid),emailVerified:accountEmails.has(uid),disabled:false};},
    async createCustomToken(_uid:string,data:{covoDevice:string;covoRoster:number}){return data.covoDevice+'-'+data.covoRoster;},
    async verifyIdToken(token: string) {
      const identity = claims.get(token);
      if (!identity) throw new Error('Unknown benchmark credential');
      mlsTraffic.identify(process.env.COVO_LINKED_BENCH?.startsWith('replace') && identity.covoDevice ? identity.covoDevice : identity.uid[0]);
      return identity;
    },
  } as unknown as Auth;
  const files=new Map<string,ArrayBuffer>();
  let writes=0,downloads=0;
  const {createRegistrationReceiptKey}=await import('../../security-server/registrationReceipt');
  const regularRegistration=process.env.COVO_QR_CHAIN==='registration';
  const receiptKey=regularRegistration?createRegistrationReceiptKey('local benchmark only',origin):undefined;
  const security = createSecurityServer(auth, database, origin,process.env.COVO_LINKED_BENCH?{
    async put(path,value,options){
      writes++;
      assert.equal(options.expiration*1000-options.metadata.storedAt,259200000);
      files.set(path,value instanceof ArrayBuffer?value:await new Response(value).arrayBuffer());
    },
    async get(path){
      downloads++;
      const file=files.get(path);
      return file?new Blob([file]).stream():null;
    }
  }:undefined,undefined,undefined,undefined,undefined,undefined,receiptKey,undefined,undefined,true);
  const mlsTraffic = observeMlsTraffic(security, 'http://127.0.0.1:' + emulator[1],regularRegistration);
  t.after(() => mlsTraffic.stop());
  await new Promise<void>((resolve, reject) => {
    security.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => security.close((error) => error ? reject(error) : resolve())));
  const api = String((security.address() as AddressInfo).port);
  const browser = await chromium.launch({ args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  t.after(() => browser.close());

  if(process.env.COVO_TWENTY){
    const pairs:Page[][]=[];
    const traffic={up:0,down:0,requests:0,security:0,listen:0,resume:0,clientGets:0,clientWrites:0};
    let mark=0,previous={...traffic};
    function sample(label:string){
      const log=mlsTraffic.since(mark);
      mark=mlsTraffic.mark();
      const delta=Object.fromEntries(Object.keys(traffic).map(k=>[k,traffic[k as keyof typeof traffic]-previous[k as keyof typeof traffic]]));
      previous={...traffic};
      t.diagnostic(label+' '+JSON.stringify(delta));
      console.log('phase',label,JSON.stringify({...delta,mls:log.length,
        docs:log.reduce((n,r)=>n+r.documents,0),queries:log.reduce((n,r)=>n+(r.firestore.runQuery??0),0),
        writes:log.reduce((n,r)=>n+r.writes,0)}));
    }
    const crowd=process.env.COVO_TWENTY==='crowd';
    const large=process.env.COVO_ROOM==='20';
    for(let i=0;i<(crowd?(large?1:2):10);i++){
      const run=randomBytes(8).toString('hex'),ids=Array.from(crowd?(large?'abcdefghijklmnopqrst':'abcdefghij'):'ab',letter=>letter+run),root='servers/benchmark-'+run;
      const group=crowd||i>=5;
      await database.transaction(async tx=>{
        for(const id of ids)tx.set('registrationAdmissions/'+id,{at:1});
        if(!crowd)tx.set('dmThreads/'+ids.join('__'),{id:ids.join('__'),participantIds:ids,lastMessageText:'',lastMessageSenderId:'',createdAt:new Date(),updatedAt:new Date()});
        tx.set(root,{ownerId:ids[0]});tx.set(root+'/channels/general',{type:'text'});
        for(const uid of ids)tx.set(root+'/members/'+uid,crowd ? {uid,joinedAt:new Date()} : {uid});
      });
      const pair=await Promise.all(ids.map(async(uid,j)=>{
        const p=await browser.newPage({viewport:{width:j?390:1240,height:900}});
        p.setDefaultTimeout(22000);
        await p.addInitScript(()=>{window.mlsSignals=[]});
        const cdp=await p.context().newCDPSession(p);
        const observed=new Set<string>();
        await cdp.send('Network.enable');
        cdp.on('Network.requestWillBeSent',({requestId,request})=>{
          if(![api,emulator![1]].includes(new URL(request.url).port))return;
          observed.add(requestId);traffic.requests++;
          traffic.up+=Buffer.byteLength(request.postData??'');
          if(request.url.includes('/security/v1/'))traffic.security++;
          else if(request.postData){
            const path=new URL(request.url).pathname;
            if(path.endsWith('/Listen/channel')){
              for(const [key,value] of new URLSearchParams(request.postData)){
                if(!key.endsWith('__data__'))continue;
                const target=JSON.parse(value).addTarget;
                if(target){
                  traffic.listen+=target.documents?.documents?.length??1;
                  if(target.resumeToken)traffic.resume++;
                }
              }
            }else if(path.endsWith(':batchGet'))traffic.clientGets+=JSON.parse(request.postData).documents.length;
            else if(path.endsWith(':commit'))traffic.clientWrites+=JSON.parse(request.postData).writes.filter((w:{verify?:string})=>!w.verify).length;
          }
        });
        cdp.on('Network.dataReceived',e=>{if(observed.has(e.requestId))traffic.down+=e.dataLength;});
        const credential=randomBytes(20).toString('hex');
        await p.goto(origin+'/tests/browser/chatPerformance.html?'+new URLSearchParams({role:uid[0],run,...(crowd?{crowd:large?'20':'10'}:{}),mode:group?'mls':'dm',api,credential,firestore:emulator![1]}));
        await p.waitForFunction(()=>!!window.benchmarkDevice);
        const device=await p.evaluate(()=>window.benchmarkDevice);
        claims.set('login-' + credential, { uid, email_verified: true, auth_time: Math.floor(Date.now() / 1000) });
        claims.set(credential,{uid,email_verified:true,covoDevice:device});
        return p;
      }));
      await Promise.all(pair.map(async p=>{
        await p.getByLabel('端末用パスフレーズ').fill(passphrase);
        await p.getByRole('button',{name:group?'鍵を開く':'DM の鍵を開く',exact:true}).click();
      }));
      if(group){
        await pair[0].getByRole('button',{name:'暗号化チャンネルを開始'}).click();
        for(const p of pair.slice(1)){
          await p.getByRole('button',{name:'暗号化チャンネルに参加'}).click();
          if(crowd){await p.getByRole('button',{name:'ピン留め一覧'}).waitFor();await delay(Number(process.env.COVO_JOIN_DELAY ?? 1300));}
        }
      }else await Promise.all(pair.map(p=>p.getByRole('button',{name:'照合した鍵を使用'}).click()));
      await Promise.all(pair.map(p=>p.getByRole('button',{name:'ピン留め一覧'}).waitFor()));
      pairs.push(pair);
      console.log('ready',pairs.length*ids.length);
      if(crowd){
        await Promise.all(pair.map(p=>p.locator('textarea:enabled').waitFor()));
        await delay(1800);
        sample('join-'+pairs.length);
        if(large && process.env.COVO_STAY){
          await delay(19000);
          sample('watch');
        }
        const sendToAll=async(pages:Page[],text:string,readers:number)=>{
          const sender=pages[0];
          await sender.locator('textarea').fill(text);
          await sender.getByRole('button',{name:'グループメッセージを送信'}).click();
          await delay(1200);
          await Promise.all(pages.slice(0,readers+1).map(p=>p.locator('article').getByText(text,{exact:true}).waitFor()));
          const row=sender.locator('article').filter({hasText:text});
          await row.getByRole('button',{name:'既読 '+readers,exact:true}).waitFor();
        };
        if(large){
          await pair[19].evaluate(()=>window.setBenchmarkVisibility(true));
          await sendToAll(pair,'partial',18);
          sample('20-partial');
          await delay(3000);sample('20-unread-idle');
          await pair[19].evaluate(()=>window.setBenchmarkVisibility(false));
          await pair[0].locator('article').filter({hasText:'partial'}).getByRole('button',{name:'既読 19',exact:true}).waitFor();
          await delay(1000);sample('20-back');
          await sendToAll(pair,'twenty',19);
          sample('20');
          return;
        }
        if(!i){
          await sendToAll(pair,'ten members',9);
          await delay(900);sample('10');
        }else{
          await Promise.all(pairs.map(ps=>ps[9].evaluate(()=>window.setBenchmarkVisibility(true))));
          await Promise.all(pairs.map((ps,n)=>sendToAll(ps,'partial '+n,8)));
          await delay(1500);sample('20-partial');
          await delay(3000);sample('20-unread-idle');
          await Promise.all(pairs.map(async(ps,n)=>{
            await ps[9].evaluate(()=>window.setBenchmarkVisibility(false));
            await ps[0].locator('article').filter({hasText:'partial '+n}).getByRole('button',{name:'既読 9',exact:true}).waitFor();
          }));
          sample('20-back');
          await Promise.all(pairs.map((ps,n)=>sendToAll(ps,'all '+n,9)));
          await delay(900);sample('20');
          await sendToAll(pair,'長文'.repeat(900),9);
          await delay(900);sample('long');
          return;
        }
      }
    }
    const start=Date.now(),minute=process.env.COVO_TWENTY==='full'?60000:3000;
    const until=async(n:number)=>delay(Math.max(0,start+minute*n-Date.now()));
    sample('startup');
    await until(10);sample('idle');
    for(let turn=0;turn<10;turn++){
      const j=turn%2;
      await Promise.all(pairs.map(async(pair,i)=>{
        const text='負荷確認 '+i+' '+turn;
        await pair[j].locator('textarea').fill(text);
        await pair[j].getByRole('button',{name:i>=5?'グループメッセージを送信':'暗号化して送信'}).click();
        await Promise.all(pair.map(p=>p.getByText(text,{exact:true}).waitFor()));
      }));
      await until(11+turn);
    }
    sample('100-posts');
    await Promise.all(pairs.flat().map(p=>p.context().setOffline(true)));
    await delay(2000);
    await Promise.all(pairs.flat().map(p=>p.context().setOffline(false)));
    await until(22);sample('reconnect');
    await until(30);sample('idle-after');
    console.log('elapsed',Date.now()-start,JSON.stringify(traffic));
    return;
  }
  const groupTest=!!process.env.COVO_MLS_LINKED;
  const verifyRosterReplacement=process.env.COVO_LINKED_BENCH?.startsWith('replace');
  const archivedReceiver=Boolean(archive && process.env.COVO_LINKED_BENCH==='replace-archived-receiver');
  const liveQr=!!process.env.COVO_QR_CHAIN && !groupTest;
  const inviteChat=liveQr && (process.env.COVO_QR_CHAIN==='invite' || regularRegistration);
  const ownerChat=liveQr && process.env.COVO_QR_CHAIN==='owner';
  if(process.env.COVO_LINKED_BENCH || groupTest){
    for(const size of groupTest||verifyRosterReplacement?[4]:liveQr?[3]:[3,4]){
      const run=randomBytes(8).toString('hex');
      const ids=['a'+run,'b'+run];
      const pages:Page[]=[];
      let requests=0;
      let sessionChecks=0;
      for(let i=0;i<size;i++){
        const uid=ids[i%2];
        const page=await browser.newPage({viewport:i>=2?{width:390,height:844}:{width:1280,height:960}});
        page.setDefaultTimeout(14000);await page.addInitScript(()=>{window.mlsSignals=[]});
        page.on('pageerror',e=>console.log('fixture error',e.message));
        page.on('response',r=>{
          if(r.url().endsWith('/security/v1/session')){sessionChecks++;return;}
          if(r.url().endsWith('/security/v1/push')){console.log('push failure fixture',r.status());return;}
          if(r.url().includes('/security/v1/')){requests++;console.log(i,r.url().includes('/attachments/')?'file':r.request().postDataJSON()?.op,r.status());}
        });
        if(i>=2) await page.addInitScript(value=>Reflect.set(window,'fixtureMaterial',value),await pages[i-2].evaluate(()=>Reflect.get(window,'fixtureMaterial')));
        const credential=randomBytes(20).toString('hex');
        await page.goto(origin+'/tests/browser/chatPerformance.html?'+new URLSearchParams({role:uid[0],run,linked:'1',...(archivedReceiver && i===0 ?{archive:'1'}:{}),...(!groupTest && i===2 && size===4?{archiveFixture:'1'}:{}),mode:groupTest?'mls':'dm',firestore:emulator[1],api,credential}));
        await page.waitForFunction(()=>Boolean(window.benchmarkDevice));
        const device=await page.evaluate(()=>window.benchmarkDevice);
        claims.set('login-'+credential,{uid,email_verified:true} as any);
        claims.set(credential,{uid,email_verified:true,covoDevice:device,covoRoster:2} as any);
        pages.push(page);
      }
      let initialLookups=0;
      const keys=await Promise.all(pages.map(p=>p.evaluate(()=>Reflect.get(window,'fixturePublic'))));
      if(!groupTest && !liveQr){
        const {contactBinding}=await import('../../../../src/crypto/firstContact');
        const {accountKeyFingerprint}=await import('../../../../src/crypto/deviceKeys');
        const scope=JSON.stringify([new URL(origin).origin,'demo-covo-perf-(default)']);
        const pin={...await contactBinding(scope,ids[0],await accountKeyFingerprint(keys[0])),issued:Date.now()};
        if(size===3){
          const {descriptor,generateSigner,signContact}=await import('../../../../src/crypto/contactProof');
          const {contactSigners}=await import('../../../../src/crypto/contactSigners');
          const {accessPermissions}=await import('../../../../src/types/accountAccess');
          const actor='TestAdmin'+run,pair=await generateSigner();
          const anchor=await descriptor(scope,actor,'X'.repeat(22),pair.publicKey);
          const proof=await signContact(anchor,pair.privateKey,pin);
          (contactSigners as typeof anchor[]).push(anchor);
          await database.transaction(async tx=>{
            tx.set('platformAdmins/'+actor,{active:true,permissions:{[accessPermissions.registration]:true}});
            tx.set('cryptoIdentities/'+actor,{firstDeviceId:anchor.device});
            tx.set('contactProofs/'+ids[0],{scope,proof,actor});
          });
          await pages[1].evaluate(value=>Reflect.get(window,'testSigners').push(value),anchor);
          pages[1].on('request',req=>{if(req.method()==='POST' && req.url().endsWith('/platform/access'))initialLookups++;});
        }else await pages[3].evaluate(value=>Reflect.get(window,'benchContacts').push(value),pin);
        const old=await pages[1].evaluate(()=>Reflect.get(window,'fixtureOldBundle')());
        await pages[0].evaluate(({old,legacy})=>Reflect.get(window,'fixturePin')(old,legacy),{old,legacy:size===3});
        if(size===3) await database.transaction(async tx=>tx.set('olmBundles/'+ids[1],old));
        else {
          const prior=await pages[0].evaluate(()=>Reflect.get(window,'fixturePreviousAccount')());
          await pages[3].evaluate(bundle=>Reflect.get(window,'fixturePin')(bundle,false),prior);
        }
      }
      await database.transaction(async tx=>{
        if(groupTest){
          const root='servers/benchmark-'+run;
          tx.set(root,{ownerId:ids[0]});
          tx.set(root+'/channels/general',{type:'text'});
          for(const uid of ids) tx.set(root+'/members/'+uid,{uid, joinedAt: new Date(Date.now()-60_000)});
        }
        if(!inviteChat)for(const id of ids)tx.set('registrationAdmissions/'+id,{at:1});
        tx.set('dmThreads/'+ids.join('__'),{participantIds:ids});
        for(const uid of ids){
          const own=keys.filter(k=>k.uid===uid);
          tx.set('deviceLifecycle/'+uid,{revision:2,activeDeviceId:own[0].deviceId,accountPublicKey:own[0].accountSigningPublicKey,
            devices:Object.fromEntries(own.map(k=>[k.deviceId,{keys:k,revoked:false}])),deliveryDevices:own.map(k=>k.deviceId)});
        }
      });
      if(liveQr){
        // Only fake Firebase identities in the isolated emulator. No pre-seeded peer trust.
        const {registrationQr,parseRegistrationQr,callCode}=await import('../../../../src/crypto/adminContact');
        const {accountKeyFingerprint}=await import('../../../../src/crypto/deviceKeys');
        const {descriptor,generateSigner,signContact}=await import('../../../../src/crypto/contactProof');
        const {contactSigners}=await import('../../../../src/crypto/contactSigners');
        const {accessPermissions}=await import('../../../../src/types/accountAccess');
        const qr=await import('qrcode');
        const scope=JSON.stringify([new URL(origin).origin,'demo-covo-perf-(default)']);
        const actor=ownerChat?ids[0]:'Operator'+run, pair=await generateSigner();
        const anchor=await descriptor(scope,actor,ownerChat?keys[0].deviceId:'X'.repeat(22),pair.publicKey);
        const admin=randomBytes(20).toString('hex');
        claims.set(admin,{uid:actor,email_verified:true,auth_time:Math.floor(Date.now()/1000)} as any);
        (contactSigners as typeof anchor[]).push(anchor);
        await database.transaction(async tx=>{
          tx.set('platformAdmins/'+actor,{active:true,permissions:{[accessPermissions.registration]:true}});
          if(!ownerChat)tx.set('cryptoIdentities/'+actor,{firstDeviceId:anchor.device});
          if(!inviteChat)for(const k of keys.slice(0,2)) {
            tx.set('cryptoIdentities/'+k.uid,{uid:k.uid,accountSigningPublicKey:k.accountSigningPublicKey,firstDeviceId:k.deviceId});
            const own=keys.filter(v=>v.uid===k.uid);
            tx.set('deviceLifecycle/'+k.uid,{revision:2,accountPublicKey:k.accountSigningPublicKey,activeDeviceId:k.deviceId,
              devices:Object.fromEntries(own.map(v=>[v.deviceId,{keys:v,revoked:false}])),deliveryDevices:own.map(v=>v.deviceId)});
          }
        });
        const operation=async(data:object,expected=200)=>{
          const response=await fetch('http://127.0.0.1:'+api+'/security/v1/platform/access',{method:'POST',
            headers:{Origin:origin,Authorization:'Bearer '+admin,'Content-Type':'application/json'},body:JSON.stringify(data)});
          assert.equal(response.status,expected);
          return (response.status===204 ? {} : await response.json()) as {checked?:boolean;at:number;published?:boolean};
        };
        for(const [index,key] of keys.slice(0,2).entries()){
          if(regularRegistration){
            const {contactBinding}=await import('../../../../src/crypto/firstContact');
            const {createDeviceVault}=await import('../../../../src/crypto/deviceKeys');
            const provider=index===0?'google.com':'password';
            const email='ordinary-'+index+'@example.test';
            const login=randomBytes(20).toString('hex');
            const identity={uid:key.uid,email,email_verified:index===0,firebase:{sign_in_provider:provider}};
            claims.set(login,identity as any);
            const register=async(data:object)=>fetch('http://127.0.0.1:'+api+'/security/v1/registration',{method:'POST',
              headers:{Origin:origin,Authorization:'Bearer '+login,'Content-Type':'application/json'},body:JSON.stringify(data)});
            if(index===1){
              assert.equal((await register({op:'applyRegistrationDevice',keys:key})).status,403);
              identity.email_verified=true;
            }
            accountEmails.set(key.uid,email);
            const prepare=await register({op:'prepareRegistration'});
            assert.equal((await prepare.json()).registrationDeviceReady,true);
            const request={op:'applyRegistrationDevice',keys:key};
            const submitMark=mlsTraffic.mark();
            assert.equal((await register(request)).status,200);
            const [applicationTraffic]=mlsTraffic.since(submitMark);
            const status=await register({op:'prepareRegistration'});
            assert.equal((await status.json()).registrationDeviceReady,false);
            const path='registrationApplications/'+key.uid;
            const row=await database.transaction(tx=>tx.read(path));
            assert.ok(row);
            const approve=async(device:typeof key,expected:number)=>{
              const binding=await contactBinding(scope,key.uid,await accountKeyFingerprint(device));
              await operation({op:'resolveApplication',uid:key.uid,enabled:true,at:row.at,requestId:crypto.randomUUID(),reason:'Registration fixture',scope,
                inviteProof:await signContact(anchor,pair.privateKey,{...binding,issued:row.at,inviteDevice:device.deviceId})},expected);
            };
            const substituted=(await createDeviceVault(key.uid,passphrase)).publicKeys;
            await database.transaction(async tx=>tx.set(path,{...row,verifiedEnrollment:{...row.verifiedEnrollment,keys:substituted}}));
            await approve(substituted,409);
            await database.transaction(async tx=>tx.set(path,row));
            accountEmails.set(key.uid,'changed@example.test');
            await approve(key,409);
            accountEmails.set(key.uid,email);
            const approveMark=mlsTraffic.mark();
            await approve(key,204);
            const [approvalTraffic]=mlsTraffic.since(approveMark);
            const admitted=await register({op:'prepareRegistration'});
            assert.equal((await admitted.json()).admitted,true);
            const directory=await database.transaction(tx=>tx.read('cryptoIdentities/'+key.uid));
            assert.equal(directory?.firstDeviceId,key.deviceId);
            assert.equal(directory?.accountSigningPublicKey,key.accountSigningPublicKey);
            console.log('28 ordinary registration',provider,'application JSON bytes',JSON.stringify(request).length,
              'application reads/writes',applicationTraffic.documents,applicationTraffic.writes,
              'approval reads/writes',approvalTraffic.documents,approvalTraffic.writes);
            continue;
          }
          if(inviteChat){
            const {inviteTag,invitationApproval}=await import('../../../../src/crypto/invitation');
            const {encode}=await import('../../../../src/crypto/deviceKeys');
            const {contactBinding}=await import('../../../../src/crypto/firstContact');
            const secret=encode(crypto.getRandomValues(new Uint8Array(32)).buffer), id=crypto.randomUUID();
            const email='invite-'+index+'@example.test';
            const login=randomBytes(20).toString('hex');
            claims.set(login,{uid:key.uid,email,email_verified:true} as any);
            const invitation={id,keys:key,tag:await inviteTag(secret,scope,id,email,key)};
            const submit=await fetch('http://127.0.0.1:'+api+'/security/v1/registration',{method:'POST',
              headers:{Origin:origin,Authorization:'Bearer '+login,'Content-Type':'application/json'},
              body:JSON.stringify({op:'applyInvite',invitation})});
            assert.equal(submit.status,200);
            const {applications}=await operation({op:'settings'}) as unknown as {applications:{uid:string;email:string;at:number;invitation:typeof invitation}[]};
            const application=applications.find(item=>item.uid===key.uid)!;
            assert.deepEqual(application.invitation,invitation);
            const binding=await contactBinding(scope,key.uid,await accountKeyFingerprint(key));
            const approval={op:'resolveApplication',uid:key.uid,enabled:true,at:application.at,requestId:crypto.randomUUID(),reason:'Invite fixture',scope,
              inviteProof:await signContact(anchor,pair.privateKey,{...binding,issued:application.at,inviteDevice:key.deviceId}),
              inviteSignature:encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,invitationApproval(scope,application)))};
            const accepted=await fetch('http://127.0.0.1:'+api+'/security/v1/platform/access',{method:'POST',
              headers:{Origin:origin,Authorization:'Bearer '+admin,'Content-Type':'application/json'},body:JSON.stringify(approval)});
            assert.equal(accepted.status,204);
            console.log('26B invite accepted',index,'application JSON bytes',JSON.stringify({op:'applyInvite',invitation}).length,
              'approval JSON bytes',JSON.stringify(approval).length);
            continue;
          }
          const raw=await registrationQr(scope,key.uid,key.deviceId,await accountKeyFingerprint(key));
          const image=await qr.default.toDataURL(raw,{width:540,margin:4});
          const scanned=await pages[0].evaluate(async url=>{
            const path='/src/utils/imageQr.ts';
            const {imageQr}=await import(path);
            return imageQr(new File([await (await fetch(url)).blob()],'qr.png',{type:'image/png'}));
          },image);
          assert.equal(await callCode(scanned),await callCode(raw));
          const {request,binding}=await parseRegistrationQr(scanned,scope,key.uid);
          if(key.uid===actor){await operation(request,400);continue;}
          const result=await operation(request);
          assert.equal(result.checked,true);
          const proof=await signContact(anchor,pair.privateKey,{...binding,issued:result.at});
          assert.equal((await operation({...request,op:'publishContact',scope,proof})).published,true);
        }
        for(const p of pages){
          await p.evaluate(value=>Reflect.get(window,'testSigners').push(value),anchor);
          p.on('request',req=>{if(req.method()==='POST' && req.url().endsWith('/platform/access'))initialLookups++;});
        }
        // The phone cannot fetch the initial approval. It must independently verify the PC's sealed proof.
        await pages[2].route('**/security/v1/platform/access',route=>route.fulfill({status:503,json:{error:'fixture-unavailable'}}));
        console.log(inviteChat?'26B invite approvals persisted':ownerChat?'25C self check denied, peer publication accepted':'25C two QR scans, two checks and two signed publications');
      }
      const unlock=async(p:Page)=>{
        await p.getByLabel('端末用パスフレーズ').fill(passphrase);
        await p.getByRole('button',{name:groupTest?'鍵を開く':'DM の鍵を開く'}).click();
      };
      if(!groupTest) await Promise.all(pages.map(unlock));
      const transferHistory=async(source:Page,target:Page)=>{
        for(const [page,label] of [[source,'送る'],[target,'受け取る']] as const){
          await page.getByRole('button',{name:'履歴を引き継ぐ'}).click();
          const dialog=page.getByRole('dialog',{name:'履歴を引き継ぐ'});
          assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
          await dialog.getByRole('button',{name:label,exact:true}).click();
          await dialog.getByRole('button',{name:'完了'}).or(dialog.getByRole('alert')).waitFor();
          assert.equal(await dialog.getByRole('alert').count(),0,await dialog.innerText());
          await dialog.getByRole('button',{name:'完了'}).click();
        }
      };
      if(groupTest){
        const button=(p:Page,name:string)=>p.getByRole('button',{name,exact:true});
        const box=(p:Page)=>p.getByRole('textbox',{name:'グループメッセージ',exact:true});
        const ready=async(p:Page)=>p.waitForFunction(()=>!!document.querySelector('textarea[aria-label="グループメッセージ"]:enabled'));
        const check=async(p:Page,value:string)=>{
          const line=p.locator('article').filter({has:p.getByText(value,{exact:true})});
          await line.waitFor(); assert.equal(await line.count(),1);
        };
        const send=async(p:Page,value:string)=>{
          await box(p).fill(value);await button(p,'グループメッセージを送信').click();
        };
        for(const [i,p] of pages.entries()){
          if(i===2) await pages[0].context().setOffline(true);
          await unlock(p);
          if(i<2) await button(p,['暗号化チャンネルを開始','暗号化チャンネルに参加'][i]).click();
          await ready(p);
          if(i===2) await pages[0].context().setOffline(false);
          if(i===0){await send(p,'before-phone');await check(p,'before-phone');}
        }
        await Promise.all(pages.map(ready));
        assert.equal(await pages[2].getByText('before-phone').count(),0);
        await transferHistory(pages[0],pages[2]);
        await check(pages[2],'before-phone');
        await transferHistory(pages[0],pages[2]);
        await check(pages[2],'before-phone');
        assert.equal(await pages[3].getByText('before-phone').count(),0);
        for(const [i,p] of pages.entries()){
          const value='multi-'+i;
          const mark=mlsTraffic.mark();
          await send(p,value);
          await Promise.all(pages.map(page=>check(page,value)));
          const traffic=mlsTraffic.since(mark).filter(r=>r.method!=='OPTIONS');
          assert.equal(traffic.filter(r=>r.method==='POST').length,1);
          assert.equal(traffic.filter(r=>r.method==='GET').length, 0, 'Live recipients should use encrypted signals');
          t.diagnostic(JSON.stringify(traffic));
        }
        for(const reader of [pages[1], pages[3]]) {
          await reader.bringToFront();
          await reader.locator('article').filter({ hasText: 'multi-0' }).scrollIntoViewIfNeeded();
          await reader.evaluate(() => window.dispatchEvent(new Event('focus')));
        }
        for(const author of [pages[0], pages[2]]) {
          await author.bringToFront();
          const row = author.locator('article').filter({ hasText: 'multi-0' });
          await row.getByRole('button', { name: '既読 1', exact: true }).click();
          const receipt = author.getByRole('dialog', { name: /読んだ人/ });
          assert.equal(await receipt.getByRole('listitem').count(), 1);
          const viewport = author.viewportSize()!;
          await author.waitForFunction(() => {
            const dialog = document.querySelector<HTMLDialogElement>('dialog.covo-read-dialog[open]');
            const bounds = dialog?.getBoundingClientRect();
            return !!bounds && bounds.left >= 0 && bounds.right <= innerWidth
              && (innerWidth >= 480 || Math.abs(bounds.bottom - innerHeight) < 2);
          });
          assert.ok((await receipt.boundingBox())!.width <= viewport.width);
          await receipt.getByRole('button', { name: '閉じる', exact: true }).click();
        }
        const credential=new URL(pages[0].url()).searchParams.get('credential');
        const legacy=await fetch('http://127.0.0.1:'+api+'/security/v1/mls/benchmark-'+run+'/general?after=0',{
          headers:{Authorization:'Bearer '+credential,Origin:origin}
        });
        assert.equal(legacy.status,409);
        assert.equal('events' in await legacy.json(),false);
        const control=pages[0].waitForRequest(request=>request.url().includes('/security/v1/mls/') &&
          request.method()==='POST' && request.postDataJSON()?.op==='send');
        await openMessageMenu(pages[0].locator('article').filter({hasText:'multi-0'}));
        await button(pages[0],'👍 でリアクション').click();
        assert.equal((await control).postDataJSON().silent,true);
        await pages[3].locator('article').filter({hasText:'multi-0'}).getByText('1',{exact:true}).waitFor();
        await pages[3].context().setOffline(true);
        await send(pages[0],'missed');
        await Promise.all(pages.slice(0,3).map(p=>check(p,'missed')));
        await pages[3].context().setOffline(false);
        await check(pages[3],'missed');
        await Promise.all([send(pages[0],'same-pc'),send(pages[2],'same-phone')]);
        for(const value of ['same-pc','same-phone']) await Promise.all(pages.map(p=>check(p,value)));
        await pages[0].waitForTimeout(17000);
        const before=requests;
        await pages[0].waitForTimeout(16000);
        assert.equal(requests,before);
        await database.transaction(async tx=>{
          const path='deviceLifecycle/'+ids[1];
          const state=(await tx.read(path))!;
          state.devices[keys[3].deviceId].revoked=true;
          tx.set(path,{...state,deliveryDevices:[keys[1].deviceId],revision:3});
        });
        await pages[3].waitForFunction(()=>!document.querySelector('textarea[aria-label="グループメッセージ"]:enabled'));
        await pages[1].waitForTimeout(1200);
        await send(pages[1],'after-revoke');
        await Promise.all(pages.slice(0,3).map(p=>check(p,'after-revoke')));
        assert.equal(await pages[3].getByText('after-revoke').count(),0);
        await Promise.all(pages.map(p=>p.close()));
        continue;
      }
      await Promise.all(pages.map(p=>p.getByRole('button',{name:/照合した鍵を使用|照合した新しい鍵に切り替える|準備ができたら続ける|ピン留め一覧/}).first().waitFor()));
      await Promise.all(pages.map(async p=>{
        const changed=p===pages[3];
        const confirm=p.getByRole('button',{name:changed?'照合した新しい鍵に切り替える':'照合した鍵を使用'});
        const retry=p.getByRole('button',{name:'準備ができたら続ける'});
        const ready=p.getByRole('button',{name:'ピン留め一覧'});
        await confirm.or(retry).or(ready).first().waitFor();
        if(await retry.isVisible()) await retry.click();
        if(ownerChat && p===pages[1]){
          await confirm.waitFor();
          assert.equal(await ready.count(),0);
          const {accountKeyFingerprint}=await import('../../../../src/crypto/deviceKeys');
          const expected=await accountKeyFingerprint(keys[0]);
          assert.equal((await p.locator('.contact-keys dd').first().textContent())?.replaceAll(' ',''),expected.replaceAll(' ',''));
          await confirm.click();
          console.log('25C owner fingerprint verified on peer before manual approval');
        }
        if(size===4 && p!==pages[0] && p!==pages[2]){
          await confirm.waitFor();
          assert.equal(await ready.count(),0);
          if(changed){
            await pages[1].getByRole('button',{name:'ピン留め一覧'}).waitFor();
            await pages[1].waitForFunction(()=>Reflect.get(window,'proofWrites')===1);
            await p.getByText(/以前の確認記録と一致しません/).waitFor();
          }
          await confirm.click();
        }
        await ready.waitFor();
        assert.equal(await confirm.count(),0);
      }));
      const send=async(p:Page,text:string)=>{
        await p.locator('textarea').fill(text);
        await p.getByRole('button',{name:'暗号化して送信'}).click();
      };
      const once=async(p:Page,text:string)=>{
        await p.getByText(text,{exact:true}).first().waitFor();
        assert.equal(await p.getByText(text,{exact:true}).count(),1);
      };
      await Promise.all(pages.map((p,i)=>send(p,'parallel-'+i)));
      for(const p of pages)for(let i=0;i<size;i++)try{await once(p,'parallel-'+i);}catch(e){
        console.log('parallel failure',pages.indexOf(p),i,await p.evaluate(()=>[Reflect.get(window,'linkedFixtureHistory'),document.body.innerText.slice(-500)]));
        throw e;
      }
      if(verifyRosterReplacement){
        const viewing=pages[0], revoked=pages[3];
        const replacement=await browser.newPage({viewport:{width:390,height:844}});
        replacement.setDefaultTimeout(14000);
        replacement.on('pageerror',error=>console.log('38F replacement fixture error',error.message));
        await replacement.addInitScript(value=>Reflect.set(window,'fixtureMaterial',value),
          await pages[1].evaluate(()=>Reflect.get(window,'fixtureMaterial')));
        const credential=randomBytes(20).toString('hex');
        await replacement.goto(origin+'/tests/browser/chatPerformance.html?'+new URLSearchParams({
          role:'b',run,linked:'1',mode:'dm',firestore:emulator[1],api,credential,fixtureRevision:'3',...(archive && !archivedReceiver ? {archive:'1'} : {}),
        }));
        await replacement.waitForFunction(()=>Boolean(window.benchmarkDevice));
        const key=await replacement.evaluate(()=>Reflect.get(window,'fixturePublic'));
        claims.set('login-'+credential,{uid:ids[1],email_verified:true} as any);
        claims.set(credential,{uid:ids[1],email_verified:true,covoDevice:key.deviceId,covoRoster:3} as any);
        await database.transaction(async tx=>{
          const path='deviceLifecycle/'+ids[1];
          const state=(await tx.read(path))!;
          state.devices[keys[3].deviceId].revoked=true;
          state.devices[key.deviceId]={keys:key,revoked:false};
          tx.set(path,{...state,deliveryDevices:[keys[1].deviceId,key.deviceId],revision:3});
        });
        let refreshes=0;
        let directoryBytes=0;
        viewing.on('request',req=>{
          if(req.url().endsWith('/linked-dm') && req.postDataJSON()?.op==='directory'){
            refreshes++;
            directoryBytes+=req.postDataBuffer()?.length??0;
          }
        });
        const oldCredential=new URL(revoked.url()).searchParams.get('credential');
        const denied=await fetch('http://127.0.0.1:'+api+'/security/v1/linked-dm',{method:'POST',
          headers:{Origin:origin,Authorization:'Bearer '+oldCredential,'Content-Type':'application/json'},
          body:JSON.stringify({op:'directory',peer:ids[0]})});
        assert.equal(denied.status,403);
        assert.equal(await revoked.evaluate(()=>Reflect.get(window,'fixtureLinkedInbox')()),'permission-denied');
        await replacement.bringToFront();
        await unlock(replacement);
        await replacement.getByRole('button',{name:'照合した鍵を使用',exact:true}).click();
        await replacement.getByText('暗号化履歴を同期しています…',{exact:true}).waitFor({state:'hidden'});
        const rosterRequests=mlsTraffic.mark();
        await send(replacement,'from-replacement');
        await once(replacement,'from-replacement');
        const root='dmThreads/'+ids.join('__')+'/linkedMessages';
        for(let i=0;i<25;i++){
          const committed=await database.transaction(tx=>tx.list(root,20,{field:'device',value:key.deviceId,operator:'equal'}));
          if(committed.length)break;
          if(i===24)assert.fail('Replacement did not commit: '+(await replacement.getByRole('alert').allTextContents()).join(' / '));
          await delay(150);
        }
        await viewing.bringToFront();
        if(archivedReceiver){
          await viewing.getByText(/暗号化履歴の同期が中断されました/).waitFor();
          assert.equal(await viewing.getByText('from-replacement',{exact:true}).count(),0);
          assert.equal(refreshes,0);
          console.log('38F archived receiver reproduces interrupted inbox after replacement');
          await Promise.all([...pages,replacement].map(p=>p.close()));
          continue;
        }
        try { await once(viewing,'from-replacement'); }
        catch(error) {
          console.log('38F DM view states',await viewing.getByRole('alert').allTextContents(),await replacement.getByRole('alert').allTextContents());
          throw error;
        }
        const rosterReads=mlsTraffic.since(rosterRequests).filter(r=>r.role===keys[0].deviceId);
        assert.equal(rosterReads.length,1);
        assert.equal(rosterReads[0].writes,0);
        assert.equal(rosterReads[0].status,200);
        await send(viewing,'from-open-tab');
        await replacement.bringToFront();
        await once(replacement,'from-open-tab');
        assert.equal(await revoked.getByText('from-open-tab',{exact:true}).count(),0);
        assert.equal(await viewing.getByRole('button',{name:'照合した新しい鍵に切り替える'}).count(),0);
        assert.equal(refreshes,1);
        console.log('38F replacement round trip, directory refreshes',refreshes,'JSON bytes',directoryBytes,'server document lookups',rosterReads[0].documents,'revoked directory',denied.status,'archived sender',Boolean(archive));
        await Promise.all([...pages,replacement].map(p=>p.close()));
        continue;
      }
      await pages[1].bringToFront();
      await pages[1].locator('article').filter({ hasText: 'parallel-0' }).scrollIntoViewIfNeeded();
      await pages[1].evaluate(() => window.dispatchEvent(new Event('focus')));
      await pages[0].bringToFront();
      const firstPost = pages[0].locator('article').filter({ hasText: 'parallel-0' });
      const read = firstPost.getByRole('button', { name: '既読', exact: true });
      await read.click();
      const receipt = pages[0].getByRole('dialog', { name: /読んだ人/ });
      await receipt.waitFor();
      assert.equal(await receipt.getByRole('listitem').count(), 1);
      await receipt.getByText('Benchmark DM', { exact: true }).waitFor();
      await receipt.getByRole('button', { name: '閉じる', exact: true }).click();
      const phone=pages[2];
      await phone.context().setOffline(true);
      await send(phone,'queued');
      await send(pages[1],'missed');
      await once(pages[0],'missed');
      await phone.context().setOffline(false);
      for(const p of pages){await once(p,'queued');await once(p,'missed');}
      await phone.evaluate(()=>window.setBenchmarkChatOpen(false));
      await phone.locator('textarea').waitFor({state:'detached'});
      if(size===4) await phone.evaluate(key=>Reflect.get(window,'fixtureOldLinkedPin')(key),keys[1].accountSigningPublicKey);
      if(size===3){
        for(let i=0;i<82;i++){
          await send(pages[0],'catchup-'+i);
          await once(pages[1],'catchup-'+i);
        }
      }
      await send(pages[0],'closed');
      await once(pages[1],'closed');
      await phone.evaluate(()=>window.setBenchmarkChatOpen(true));
      await unlock(phone);
      await once(phone,'closed');
      if(size===3){
        const ids=await phone.evaluate(()=>Reflect.get(window,'linkedFixtureHistory') as string[]);
        assert.equal(ids.length,88);
        assert.equal(new Set(ids).size,88);
        assert.deepEqual(ids.filter(id=>id.startsWith('catchup-')),Array.from({length:82},(_,i)=>'catchup-'+i));
      }else for(const text of ['parallel-0','queued','missed']) await once(phone,text);
      if(size===4){
        await once(phone,'legacy-received');
        await once(phone,'legacy-waiting');
        assert.equal(await phone.getByText('legacy-hidden',{exact:true}).count(),0);
        for(const p of pages.filter(p=>p!==phone)){
          assert.equal(await p.getByText('legacy-received',{exact:true}).count(),0);
          assert.equal(await p.getByText('legacy-waiting',{exact:true}).count(),0);
        }
        await transferHistory(phone,pages[0]);
        await once(pages[0],'legacy-received');
        await transferHistory(phone,pages[0]);
        await once(pages[0],'legacy-received');
        await pages[0].getByRole('button',{name:'ピン留め一覧'}).click();
        await pages[0].getByRole('region',{name:'ピン留め済みのメッセージ'}).getByRole('button',{name:/legacy-received/}).click();
        await once(pages[0],'legacy-received');
        for(const label of ['legacy-hidden','legacy-waiting','legacy-retracted']) assert.equal(await pages[0].getByText(label,{exact:true}).count(),0);
      }
      await pages[0].context().setOffline(true);
      await send(phone,'main-away');
      await once(pages[1],'main-away');
      await pages[0].context().setOffline(false);
      await once(pages[0],'main-away');
      await send(pages[0],'main-back');
      await Promise.all(pages.map(p=>once(p,'main-back')));
      await pages[0].evaluate(()=>window.setBenchmarkChatOpen(false));
      await pages[0].locator('textarea').waitFor({state:'detached'});
      await pages[0].evaluate(()=>window.setBenchmarkChatOpen(true));
      await unlock(pages[0]);
      await pages[0].getByRole('button',{name:'ピン留め一覧'}).waitFor();
      const reads=await Promise.all(pages.map(page=>page.evaluate(()=>Reflect.get(window,'fixtureBundleReads')??0)));
      console.log('25A initial lookups after reconnect',size,initialLookups);
      assert.equal(initialLookups,liveQr?3:size===3?1:0);
      console.log('24B cumulative legacy reads after reopen',size,reads);
      assert.deepEqual(reads,liveQr?[0,0,0]:size===3?[1,0,0]:[0,0,0,0]);
      const stats=await Promise.all(pages.map(p=>p.evaluate(()=>[Reflect.get(window,'proofWrites')??0,Reflect.get(window,'proofReads')??0])));
      console.log('24C proof write/listener starts',size,JSON.stringify(stats));
      assert.deepEqual(stats[0],[1,0]);
      assert.deepEqual(stats[2],[size===4?1:0,1]);
      if(size===3) assert.deepEqual(stats[1],[0,0]);
      if(size===4) assert.deepEqual(stats[3],[1,0]);
      const before=requests, checksBefore=sessionChecks;
      await phone.evaluate(()=>window.setBenchmarkVisibility(true));
      await send(pages[1],'hidden-message');
      await once(pages[0],'hidden-message');
      await delay(300);
      assert.equal(await phone.getByText('hidden-message',{exact:true}).count(),0);
      await phone.evaluate(()=>window.setBenchmarkVisibility(false));
      await once(phone,'hidden-message');
      await delay(1500);
      assert.equal(requests,before);
      assert.equal(sessionChecks-checksBefore,1);
      console.log('Linked UI devices',size,'API calls',requests,'idle',requests-before);
      await phone.context().setOffline(true);
      await send(phone,'held-after-reopen');
      // The composer also renders the draft text. Wait for the persisted queue row.
      await phone.locator('article').getByText('held-after-reopen',{exact:true}).waitFor();
      await phone.evaluate(()=>window.setBenchmarkChatOpen(false));
      await phone.locator('textarea').waitFor({state:'detached'});
      await phone.context().setOffline(false);
      await phone.evaluate(()=>window.setBenchmarkChatOpen(true));
      await unlock(phone);
      await phone.getByRole('button',{name:'ピン留め一覧'}).waitFor();
      await phone.locator('article').getByText('held-after-reopen',{exact:true}).waitFor();
      await delay(500);
      assert.equal(await pages[1].getByText('held-after-reopen',{exact:true}).count(),0);
      await phone.getByRole('button',{name:'送信を再確認'}).click();
      await Promise.all(pages.map(p=>once(p,'held-after-reopen')));
      const imageReads=downloads;
      await phone.locator('input[type=file]').setInputFiles({name:'upload.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
      await phone.getByRole('button',{name:'暗号化して送信',exact:true}).click();
      await Promise.all(pages.map(async p=>{
        const img=p.locator('article .covo-inline-image').last();
        await img.scrollIntoViewIfNeeded();
        await p.locator('article .covo-inline-image[data-ready=true]').last().waitFor();
      }));
      assert.equal(downloads-imageReads,size-1);
      console.log('Linked image downloads',size,downloads-imageReads);
      const initialWrites=writes, initialReads=downloads;
      await phone.locator('input[type=file]').setInputFiles({name:'sample.txt',mimeType:'text/plain',buffer:Buffer.from('private text example')});
      await phone.getByRole('button',{name:'暗号化して送信',exact:true}).click();
      for(const p of pages) await p.getByRole('button',{name:'sample.txt をプレビュー'}).waitFor();
      assert.equal(writes-initialWrites,1);
      assert.equal(downloads-initialReads,0);
      for(const bytes of files.values())assert.equal(Buffer.from(bytes).includes('private text example'),false);
      for(const p of pages){
        await p.getByRole('button',{name:'sample.txt をプレビュー'}).click();
        await p.getByText('private text example',{exact:true}).waitFor();
      }
      assert.equal(downloads-initialReads,size);
      console.log('Linked attachment',size,writes-initialWrites,downloads-initialReads);
      await Promise.all(pages.map(p=>p.close()));
    }
    return;
  }
  for (const protocol of ['dm', 'mls', ...(archive ? ['mixed'] : [])]) {
    const run = randomBytes(8).toString('hex');
    const uid = 'a' + run;
    const peer = 'b' + run;
    const server = 'servers/benchmark-' + run;
    await database.transaction(async (txn) => {
      for(const id of [uid,peer])txn.set('registrationAdmissions/'+id,{at:1});
      txn.set('dmThreads/' + uid + '__' + peer, { id: uid + '__' + peer, participantIds: [uid, peer],
        lastMessageText: '', lastMessageSenderId: '', createdAt: new Date(), updatedAt: new Date() });
      txn.set(server, { ownerId: uid });
      txn.set(server + '/channels/general', { type: 'text' });
      const joinedAt = new Date(Date.now() - 60_000);
      txn.set(server + '/members/' + uid, { uid, joinedAt });
      txn.set(server + '/members/' + peer, { uid: peer, joinedAt });
    });
    const pages = await Promise.all([uid, peer].map(async (identity) => {
      const context = await browser.newContext({ viewport: { width: 900, height: 1440 }, reducedMotion: 'reduce' });
      await context.route(/^(?:https?):\/\/(?!127\.0\.0\.1:)/, (route) => route.abort());
      const page = await context.newPage();
      await page.addInitScript(() => { window.mlsSignals = []; });
      page.setDefaultTimeout(12_000);
      const credential = randomBytes(20).toString('hex');
      const params = new URLSearchParams({ role: identity[0], run, mode: protocol, firestore: emulator[1], api, credential });
      if (protocol === 'mixed' && identity === peer) params.set('archive', '');
      await page.goto(origin + '/tests/browser/chatPerformance.html?' + params);
      await page.waitForFunction(() => Boolean(window.benchmarkDevice));
      const device = await page.evaluate(async () => window.benchmarkDevice);
      assert.ok(device);
      claims.set('login-' + credential, { uid: identity, email_verified: true, auth_time: Math.floor(Date.now() / 1000) });
      claims.set(credential, { uid: identity, email_verified: true, covoDevice: device });
      return page;
    }));
    const [sender, recipient] = pages;
    const dm = protocol !== 'mls';
    try {
      const label = dm ? 'メッセージ' : 'グループメッセージ';
      const composer = `textarea[aria-label="${label}"]`;
      const textbox = sender.getByRole('textbox', { name: label, exact: true });
      const send = sender.getByRole('button', { name: dm ? '暗号化して送信' : 'グループメッセージを送信' });
      const row = (page: Page, marker: string) => page.locator('article').filter({ has: page.getByText(marker, { exact: true }) });
      async function postWithoutRecipient(marker: string) {
        const mark = mlsTraffic.mark();
        await textbox.fill(marker);
        await send.click();
        try {
          await row(sender, marker).locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
        } catch (cause) {
          const alerts = await sender.getByRole('alert').allTextContents();
          throw new Error(`Post ${marker} did not settle: ${alerts.join(' / ')}; ${JSON.stringify(mlsTraffic.since(mark))}`, { cause });
        }
      }
      const paced = [] as number[];
      async function pace() {
        if (dm) return;
        if (paced.length >= 7) await delay(Math.max(0, paced.shift()! + 10_100 - Date.now()));
        paced.push(Date.now());
      }
      let joinMs: number | undefined;
      await Promise.all(pages.map(async (page) => {
        await page.getByLabel('端末用パスフレーズ').fill(passphrase);
        if (!dm) await page.getByRole('checkbox', { name: '次回からこのブラウザーで自動的に開く' }).check();
        await page.getByRole('button', { name: dm ? 'DM の鍵を開く' : '鍵を開く', exact: true }).click();
      }));
      if (protocol==='dm'){
        const images=await Promise.all(pages.map(async page=>{
          if(process.env.COVO_UI_CAPTURE){
            const original=page.viewportSize()!;
            if(page===recipient)await page.setViewportSize({width:360,height:800});
            await page.locator('.contact-dm').screenshot({path:join(process.env.COVO_UI_CAPTURE,page===recipient?'phone.png':'desktop.png')});
            if(page===recipient)await page.setViewportSize(original);
          }
          await page.getByRole('button',{name:'会ってQRで確認'}).click();
          const src=await page.getByAltText('この会話用の自分のQR').getAttribute('src');
          assert.ok(src);
          return {name:'contact.png',mimeType:'image/png',buffer:Buffer.from(src.split(',')[1],'base64')};
        }));
        const scan=(i:number,j:number)=>pages[i].locator('input[aria-label="相手のQRを読み取る"]').setInputFiles(images[j]);
        await scan(0,0);
        await sender.getByText(/相手のQRと一致しません/).waitFor();
        assert.equal(await sender.getByRole('button',{name:'ピン留め一覧'}).count(),0);
        await Promise.all([scan(0,1),scan(1,0)]);
        await Promise.all(pages.map(p=>p.getByRole('button',{name:'ピン留め一覧'}).waitFor()));
        console.log('24D wrong QR rejected and mutual QR accepted');
      }else if (dm) {
        await Promise.all(pages.map(async (page) => {
          await page.getByRole('button', { name: '照合した鍵を使用' }).click();
          await page.getByRole('button', { name: 'ピン留め一覧' }).waitFor();
        }));
      }
      if (protocol === 'mixed') {
        const removed = 'benchmark-mixed-retracted';
        const recovered = 'benchmark-mixed-reconnected';
        await postWithoutRecipient(removed);
        await row(recipient, removed).waitFor();
        await openMessageMenu(row(sender, removed));
        await sender.getByRole('button', { name: '送信を取り消す', exact: true }).click();
        const confirmation = sender.getByRole('dialog');
        await confirmation.getByText(/相手が旧版を開いている間/).waitFor();
        await confirmation.getByRole('button', { name: '送信を取り消す', exact: true }).click();
        await row(sender, removed).waitFor({ state: 'detached' });
        await recipient.getByText(/COVO-MESSAGE\/1/).waitFor();
        assert.equal(await row(recipient, removed).count(), 1, 'Archived UI retains the retracted text');
        const reply = recipient.getByRole('textbox', { name: label, exact: true });
        const oldSend = recipient.getByRole('button', { name: '暗号化して送信' });
        await reply.fill('benchmark-mixed-old-to-new');
        await oldSend.click();
        await row(sender, 'benchmark-mixed-old-to-new').waitFor();
        await database.transaction(async (txn) => txn.set('users_private/' + uid + '/blocked/' + peer, { uid: peer }));
        await reply.fill('benchmark-mixed-blocked');
        await oldSend.click();
        await recipient.getByRole('alert').waitFor();
        assert.equal(await row(sender, 'benchmark-mixed-blocked').count(), 0);
        await database.transaction(async (txn) => txn.delete('users_private/' + uid + '/blocked/' + peer));
        await recipient.context().setOffline(true);
        await postWithoutRecipient(recovered);
        await recipient.context().setOffline(false);
        await row(recipient, recovered).waitFor();
        const archivedUrl = recipient.url();
        const updatedUrl = new URL(archivedUrl);
        updatedUrl.searchParams.delete('archive');
        async function reopen(url: string) {
          await recipient.goto(url);
          assert.equal(await recipient.evaluate(async () => window.benchmarkDevice), claims.get(new URL(archivedUrl).searchParams.get('credential')!)?.covoDevice);
          await recipient.getByLabel('端末用パスフレーズ').fill(passphrase);
          await recipient.getByRole('button', { name: 'DM の鍵を開く', exact: true }).click();
          await row(recipient, recovered).waitFor();
        }
        await reopen(updatedUrl.href);
        assert.equal(await row(recipient, removed).count(), 0);
        assert.equal(await recipient.getByText(/COVO-MESSAGE\/1/).count(), 0);
        const afterUpdate = 'benchmark-mixed-after-update';
        await postWithoutRecipient(afterUpdate);
        await row(recipient, afterUpdate).waitFor();
        await reopen(archivedUrl);
        await row(recipient, removed).waitFor();
        await recipient.getByText(/COVO-MESSAGE\/1/).waitFor();
        await reopen(updatedUrl.href);
        await row(recipient, afterUpdate).waitFor();
        assert.equal(await row(recipient, removed).count(), 0);
        t.diagnostic('Archived DM: blocked send refused; same device upgrade hides retained retraction; unsafe old UI rollback reveals it; returning to current UI hides it again.');
        continue;
      }
      if (!dm) {
        await sender.getByRole('button', { name: '暗号化チャンネルを開始' }).click();
        const join = recipient.getByRole('button', { name: '暗号化チャンネルに参加' });
        await join.waitFor();
        await pace();
        await postWithoutRecipient('benchmark-solo-warmup');
        await pace();
        const mark = mlsTraffic.mark();
        await postWithoutRecipient('benchmark-solo');
        const solo = mlsTraffic.since(mark).filter(({ role }) => role === 'a');
        assert.deepEqual(solo.map(({ method, status }) => [method, status]), [['POST', 200]]);
        t.diagnostic(JSON.stringify({ mlsSolo: solo }));
        await arm(recipient, 'ready', composer);
        const start = await clickAt(join);
        joinMs = Math.round((await result(recipient, 'MLS join and rekey')).shown! - start);
      }
      await Promise.all(pages.map((page) => page.waitForFunction((selector) =>
        document.querySelector<HTMLTextAreaElement>(selector)?.disabled === false, composer)));
      if (!dm) {
        for (const [index, page] of pages.entries()) {
          const originalViewport=page.viewportSize()!;
          await page.setViewportSize(index ? { width: 390, height: 844 } : { width: 1280, height: 900 });
          await page.evaluate(() => window.setBenchmarkChatOpen(false));
          await page.locator(composer).waitFor({ state: 'detached' });
          const mark = mlsTraffic.mark();
          await arm(page, 'ready', composer);
          const started = await page.evaluate(() => {
            const now = performance.timeOrigin + performance.now();
            window.setBenchmarkChatOpen(true);
            return now;
          });
          const resumed = await result(page, 'MLS reopen');
          const readyMs = Math.round(resumed.shown! - started);
          t.diagnostic(JSON.stringify({ groupReopen: index ? 'phone-width' : 'desktop-width', readyMs,
            firestore: mlsTraffic.since(mark) }));
          await page.setViewportSize(originalViewport);
        }
      }
      async function sendMessage(marker: string) {
        await pace();
        await textbox.fill(marker);
        return measure(sender, recipient, send, 'message', marker, composer);
      }
      const traffic: ReturnType<typeof observeDmTraffic> | undefined = dm ? observeDmTraffic(sender, emulator[1]) : undefined;
      const firstMarker = 'benchmark-first';
      const first = await sendMessage(firstMarker);
      const confirmed = (marker: string) => row(sender, marker).locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
      let initialTraffic: ReturnType<ReturnType<typeof observeDmTraffic>['totals']> | undefined;
      if (traffic) {
        await confirmed(firstMarker);
        initialTraffic = traffic.totals();
        traffic.stop();
      }
      if (process.env.COVO_HISTORY_BENCH) {
        await confirmed(firstMarker);
        const dialog=sender.getByRole('dialog',{name:'履歴を引き継ぐ'});
        const open=()=>sender.getByRole('button',{name:'履歴を引き継ぐ'}).click();
        const done=()=>dialog.getByRole('button',{name:'完了',exact:true}).click();
        await open();
        const backupTraffic=mlsTraffic.mark();
        await dialog.getByRole('button',{name:'暗号化ファイルを作る'}).click();
        const download=sender.waitForEvent('download');
        await dialog.getByRole('link',{name:'ファイルを保存'}).click();
        const file=(await (await download).path())!;
        const saved=mlsTraffic.since(backupTraffic).filter(trace=>trace.role==='a');
        const restoreTraffic=mlsTraffic.mark();
        await done();
        await open();
        await dialog.getByLabel('履歴バックアップを開く').setInputFiles(file);
        await dialog.getByText('追加できる履歴はありませんでした。').waitFor();
        const restored=mlsTraffic.since(restoreTraffic).filter(trace=>trace.role==='a');
        assert.ok(saved.length <= (dm ? 2 : 1) && saved.length > 0);
        assert.ok(restored.length <= (dm ? 2 : 1) && restored.length > 0);
        assert.ok([...saved,...restored].every(trace=>trace.writes===0));
        t.diagnostic(JSON.stringify({protocol,backupTraffic:{saved,restored}}));
        await done();
        await openMessageMenu(row(sender,firstMarker));
        await sender.getByRole('button',{name:dm?'送信を取り消す':'メッセージを削除',exact:true}).click();
        await sender.getByRole('dialog').getByRole('button',{name:dm?'送信を取り消す':'削除する',exact:true}).click();
        await row(recipient,firstMarker).waitFor({state:'detached'});
        await open();
        await dialog.getByLabel('履歴バックアップを開く').setInputFiles(file);
        await dialog.getByRole('alert').getByText(/保存後に会話が更新/).waitFor();
        assert.equal(await row(sender,firstMarker).count(),0);
        t.diagnostic(JSON.stringify({protocol,exported:true,duplicateImportRejected:true,retractionStayedRemoved:true}));
        if (!dm) {
          await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
          const prior='benchmark-before-leave';
          await postWithoutRecipient(prior);
          await row(recipient,prior).waitFor();
          await recipient.getByRole('button',{name:'参加者一覧'}).click();
          await recipient.getByRole('button',{name:'チャンネルから退出'}).click();
          await recipient.getByRole('button',{name:'確定',exact:true}).click();
          const rejoin=recipient.getByRole('button',{name:'暗号化チャンネルに参加',exact:true});
          await rejoin.click();
          await recipient.waitForFunction(selector=>document.querySelector<HTMLTextAreaElement>(selector)?.disabled===false,composer);
          assert.equal(await row(recipient,prior).count(),0);
          t.diagnostic('A new MLS membership does not show text stored before leaving.');
        }
        continue;
      }
      if (!dm) {
        await confirmed(firstMarker);
        await pace();
        const signalOffset = await recipient.evaluate(() => window.mlsSignals.length);
        const mark = mlsTraffic.mark();
        await postWithoutRecipient('benchmark-mls-warm');
        await row(recipient, 'benchmark-mls-warm').waitFor({ state: 'attached' });
        // Include queued signal notifications that would otherwise run just after the send.
        await delay(350);
        const signals = await recipient.evaluate((offset) => window.mlsSignals.slice(offset), signalOffset);
        const warm = mlsTraffic.since(mark);
        assert.deepEqual(warm.filter(({ role }) => role === 'a').map(({ method, status }) => [method, status]), [['POST', 200]]);
        assert.deepEqual(warm.filter(({ role }) => role === 'b'), []);
        assert.ok(warm.every(({ firestore }) => !firestore.beginTransaction));
        const freshSend=warm.find(({ role, method }) => role === 'a' && method === 'POST')!;
        assert.ok(mlsTraffic.paths(freshSend).every(path=>!path.includes('/events/')));
        assert.ok(signals.length > 0, 'The recipient must observe a server signal');
        t.diagnostic(JSON.stringify({ mlsWarm: warm, recipientSignals: new Set(signals).size }));

        await recipient.evaluate(() => window.setBenchmarkVisibility(true));
        const idleMark = mlsTraffic.mark();
        const idleResponse = recipient.waitForResponse((response) => response.url().includes('/security/v1/mls/')
          && response.request().method() === 'GET' && response.status() === 200);
        await recipient.evaluate(() => window.setBenchmarkVisibility(false));
        await (await idleResponse).finished();
        const idle = mlsTraffic.since(idleMark).find(({ role, method }) => role === 'b' && method === 'GET');
        assert.ok(idle);
        assert.deepEqual(idle.firestore, { batchGet: 4, commit: 1 });
        const paths=mlsTraffic.paths(idle);
        assert.equal(new Set(paths).size,idle.documents,'Do not read an authorization or device document twice');
        assert.deepEqual(paths.filter(path=>path.startsWith('registrationAdmissions/')),['registrationAdmissions/'+peer]);
        assert.equal(idle.documents,12,'Three policy documents, four room documents, two legacy device lookups per account and one peer membership');
        assert.equal(idle.readBatchSizes.reduce((sum, size) => sum + size, 0), idle.documents);
        assert.equal(idle.writes, 0);
        t.diagnostic(JSON.stringify({ mlsIdle: idle }));
        for (const page of pages) await page.evaluate(() => window.setBenchmarkChatOpen(false));
        await Promise.all(pages.map(page => page.locator(composer).waitFor({ state: 'detached' })));
        for (const [index, page] of pages.entries()) {
          const identity = index === 0 ? uid : peer;
          await page.evaluate(() => window.materializeBenchmarkMlsDevice());
          const state = await database.transaction(txn => txn.read('deviceLifecycle/' + identity));
          assert.equal(state?.revision, 0);
          assert.equal(state?.activeDeviceId, await page.evaluate(() => window.benchmarkDevice));
        }
        for (const [index, page] of pages.entries()) {
          const mark = mlsTraffic.mark();
          const viewport = page.viewportSize()!;
          await page.setViewportSize(index ? { width: 390, height: 844 } : { width: 1280, height: 900 });
          await page.evaluate(() => window.setBenchmarkChatOpen(true));
          await page.locator(composer + ':enabled').waitFor();
          const reads = mlsTraffic.since(mark).filter(r => r.method === 'GET' && r.role === (index ? 'b' : 'a'));
          assert.equal(reads.length, 1);
          assert.equal(reads[0].documents, 10);
          assert.equal(reads[0].writes, 0);
          assert.equal(reads[0].firestore.runQuery, undefined);
          assert.ok(mlsTraffic.paths(reads[0]).every(path => !path.startsWith('cryptoIdentities/')));
          t.diagnostic(JSON.stringify({ materializedReopen: index ? 'phone-width' : 'desktop-width', firestore: reads[0] }));
          await page.setViewportSize(viewport);
        }
      }
      if (!dm) {
        // Same registered accounts, room and payload with a counter-only notification.
        await recipient.evaluate(() => Reflect.set(window, 'benchmarkCountersOnly', true));
        const mark = mlsTraffic.mark();
        await sendMessage('benchmark-control');
        await confirmed('benchmark-control');
        const control = mlsTraffic.since(mark).filter(request => request.method !== 'OPTIONS');
        t.diagnostic(JSON.stringify({ registeredControl: control }));
        assert.ok(control.some(request => request.role === 'b' && request.method === 'GET'
          && mlsTraffic.paths(request).some(path => path.includes('/events/'))));
        await recipient.evaluate(() => Reflect.deleteProperty(window, 'benchmarkCountersOnly'));
      }
      const liveMark = mlsTraffic.mark();
      const messages: Result[] = [], reactions: Result[] = [], deletions: Result[] = [];
      for (let index = 0; index < sampleCount; index++) messages.push(await sendMessage('benchmark-' + index));
      await row(sender, 'benchmark-' + (sampleCount - 1)).locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
      if (!dm) {
        const traffic = mlsTraffic.since(liveMark).filter(request => request.method !== 'OPTIONS');
        const posts = traffic.filter(request => request.method === 'POST');
        assert.equal(posts.length, sampleCount);
        assert.ok(posts.every(request => request.status === 200 && request.documents <= 10));
        const reads = traffic.filter(request => request.method === 'GET');
        t.diagnostic(JSON.stringify({ registeredLive: { posts: posts.length,
          lookups: posts.reduce((sum, request) => sum + request.documents, 0), reads } }));
        assert.equal(reads.filter(request => request.firestore.runQuery).length, 0);
      }
      assert.ok(messages.every(({ senderBodies, recipientBodies }) => senderBodies > 0 && recipientBodies > 0),
        'Message body render probe did not run');
      async function showSample(marker: string) {
        await Promise.all([sender, recipient].map(page =>
          row(page, marker).evaluate(element => element.scrollIntoView({ block: 'center' }))));
      }
      for (let index = 0; index < sampleCount; index++) {
        const marker = 'benchmark-' + index;
        await pace();
        await showSample(marker);
        await openMessageMenu(row(sender, marker));
        reactions.push(await measure(sender, recipient, sender.getByRole('button', { name: '👍 でリアクション' }), 'reaction', marker));
      }
      assert.ok(reactions.every(({ senderBodies, recipientBodies }) => senderBodies === 0 && recipientBodies === 0),
        'Reaction changes must not render unchanged message text');
      for (let index = 0; index < 4; index++) {
        const marker = 'benchmark-' + index;
        await pace();
        await showSample(marker);
        await openMessageMenu(row(sender, marker));
        await sender.getByRole('button', { name: dm ? '送信を取り消す' : 'メッセージを削除', exact: true }).click();
        const button = sender.getByRole('dialog').getByRole('button', { name: dm ? '送信を取り消す' : '削除する', exact: true });
        deletions.push(await measure(sender, recipient, button, 'delete', marker));
      }
      t.diagnostic(JSON.stringify({ protocol, first: summary([first]), messages: summary(messages),
        reactions: summary(reactions), deletions: summary(deletions) }));
      await pace();
      const recipientReconnectTrace = dm ? observeDmTraffic(recipient, emulator[1]) : undefined;
      await recipient.context().setOffline(true);
      await recipient.waitForFunction(() => !navigator.onLine);
      const offlineMarker = 'benchmark-offline';
      await postWithoutRecipient(offlineMarker);
      const secondOfflineMarker = 'benchmark-offline-second';
      if (!dm) await postWithoutRecipient(secondOfflineMarker);
      assert.equal(await row(recipient, offlineMarker).count(), 0, 'The disconnected page received the new message');
      await arm(recipient, 'message', offlineMarker);
      const onlineStart = await recipient.evaluate(() => performance.timeOrigin + performance.now());
      const reconnectMark = mlsTraffic.mark();
      await recipient.context().setOffline(false);
      const reconnectMs = Math.round((await result(recipient, 'reconnect')).shown! - onlineStart);
      const mlsReconnect = mlsTraffic.since(reconnectMark).filter(({ role }) => role === 'b');
      if (!dm) {
        await row(recipient, secondOfflineMarker).waitFor({ state: 'attached' });
        assert.equal(await row(recipient, secondOfflineMarker).count(), 1);
        assert.ok(mlsReconnect.some(request=>request.method === 'GET' && request.firestore.runQuery === 1));
      }
      const reconnectTraffic = recipientReconnectTrace?.totals();
      recipientReconnectTrace?.stop();

      await pace();
      await recipient.evaluate(() => window.setBenchmarkVisibility(true));
      const hiddenMarker = 'benchmark-hidden';
      await postWithoutRecipient(hiddenMarker);
      if (!dm) assert.equal(await row(recipient, hiddenMarker).count(), 0, 'Hidden MLS view received the queued message');
      await arm(recipient, 'message', hiddenMarker);
      const foregroundMark = mlsTraffic.mark();
      const visibleStart = await recipient.evaluate(() => window.setBenchmarkVisibility(false));
      const foregroundMs = Math.round((await result(recipient, 'foreground return')).shown! - visibleStart);
      if (!dm) {
        const mlsForeground = mlsTraffic.since(foregroundMark).filter(({ role }) => role === 'b');
        assert.ok(mlsReconnect.some(({ method, status }) => method === 'GET' && status === 200));
        assert.ok(mlsForeground.some(({ method, status }) => method === 'GET' && status === 200));
        t.diagnostic(JSON.stringify({ mlsReconnect, mlsForeground }));

        await pace();
        await sender.evaluate(() => {
          window.beforeMlsPost = () => new Promise<void>((resolve) => {
            delete window.beforeMlsPost;
            window.releaseMlsPost = resolve;
          });
        });
        const conflictedMessage = 'benchmark-mls-conflicted';
        const winningMessage = 'benchmark-mls-winning';
        const mark = mlsTraffic.mark();
        try {
          await textbox.fill(conflictedMessage);
          await send.click();
          await sender.waitForFunction(() => Boolean(window.releaseMlsPost));
          await recipient.getByRole('textbox', { name: label, exact: true }).fill(winningMessage);
          await recipient.getByRole('button', { name: 'グループメッセージを送信' }).click();
          await row(recipient, winningMessage).locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
        } finally {
          await sender.evaluate(() => {
            delete window.beforeMlsPost;
            window.releaseMlsPost?.();
            delete window.releaseMlsPost;
          });
        }
        await sender.getByText('投稿を確定できませんでした。鍵の更新と接続を確認してください。').waitFor();
        await row(sender, winningMessage).waitFor({ state: 'attached' });
        assert.equal(await row(recipient, conflictedMessage).count(), 0);
        const conflict = mlsTraffic.since(mark);
        const refused = conflict.findIndex(({ role, method, status }) => role === 'a' && method === 'POST' && status === 409);
        assert.ok(refused >= 0);
        assert.equal(conflict[refused].writes, 0);
        assert.ok(conflict.slice(refused + 1).some(({ role, method, status }) => role === 'a' && method === 'GET' && status === 200));
        await pace();
        const retryMark = mlsTraffic.mark();
        await sender.getByRole('button', { name: '送信を再確認' }).click();
        await confirmed(conflictedMessage);
        await row(recipient, conflictedMessage).waitFor({ state: 'attached' });
        assert.equal(await row(recipient, conflictedMessage).count(), 1);
        t.diagnostic(JSON.stringify({ mlsConflict: conflict, mlsConflictRetry: mlsTraffic.since(retryMark) }));

        await pace();
        const lostMark = mlsTraffic.mark();
        const lostMessage = 'benchmark-mls-lost-receipt';
        await sender.evaluate(() => { window.benchmarkLoseMlsReceipt = true; });
        await textbox.fill(lostMessage);
        await send.click();
        await confirmed(lostMessage);
        await sender.getByText('投稿を確定できませんでした。鍵の更新と接続を確認してください。').waitFor({ state: 'hidden' });
        await row(recipient, lostMessage).waitFor({ state: 'attached' });
        assert.equal(await row(recipient, lostMessage).count(), 1);
        const lost = mlsTraffic.since(lostMark).filter(({ role }) => role === 'a');
        assert.deepEqual(lost.filter(({ method }) => method === 'POST').map(({ status }) => status), [200]);
        assert.ok(lost.some(({ method, status }) => method === 'GET' && status === 200));
        t.diagnostic(JSON.stringify({ mlsLostReceipt: lost }));

        const deniedMessage = 'benchmark-mls-revoked-post-permission';
        const deniedMark = mlsTraffic.mark();
        await recipient.evaluate(() => {
          window.beforeMlsPost = () => new Promise<void>((resolve) => {
            delete window.beforeMlsPost;
            window.releaseMlsPost = resolve;
          });
        });
        try {
          await recipient.getByRole('textbox', { name: label, exact: true }).fill(deniedMessage);
          await recipient.getByRole('button', { name: 'グループメッセージを送信' }).click();
          await recipient.waitForFunction(() => Boolean(window.releaseMlsPost));
          await database.transaction(async (txn) => {
            const path = server + '/members/' + peer;
            txn.set(path, { ...await txn.read(path), permissions: { sendMessages: false } });
          });
        } finally {
          await recipient.evaluate(() => {
            delete window.beforeMlsPost;
            window.releaseMlsPost?.();
            delete window.releaseMlsPost;
          });
        }
        await recipient.getByText('投稿を確定できませんでした。鍵の更新と接続を確認してください。').waitFor();
        assert.equal(await row(sender, deniedMessage).count(), 0);
        const denied = mlsTraffic.since(deniedMark).filter(({ method, role }) => method === 'POST' && role === 'b');
        assert.deepEqual(denied.map(({ status, writes }) => [status, writes]), [[403, 0]]);
        t.diagnostic(JSON.stringify({ mlsPostPermissionDenied: denied }));

        await recipient.setViewportSize({ width: 390, height: 844 });
        const recipientInput = recipient.getByRole('textbox', { name: label, exact: true });
        await recipient.waitForFunction((selector) => document.querySelector<HTMLTextAreaElement>(selector)?.disabled === true, composer);
        // Let the previous scenario's sliding posting window expire before adding the backlog.
        await delay(10_200);
        paced.length = 0;
        await recipient.context().setOffline(true);
        await recipient.waitForFunction(() => !navigator.onLine);
        const backlog = ['benchmark-mls-denied-catchup-first', 'benchmark-mls-denied-catchup-second'];
        for (const marker of backlog) { await pace(); await postWithoutRecipient(marker); }
        const deniedReconnectMark = mlsTraffic.mark();
        await recipient.context().setOffline(false);
        await row(recipient, backlog[1]).waitFor({ state: 'attached' });
        const deliveredOrder = await recipient.locator('article .covo-message-body').allTextContents();
        assert.deepEqual(deliveredOrder.filter((text) => backlog.includes(text)), backlog);
        assert.equal(await recipientInput.isDisabled(), true);
        assert.equal(await row(recipient, deniedMessage).count(), 1);
        assert.equal(await row(sender, deniedMessage).count(), 0);
        const deniedReconnect = mlsTraffic.since(deniedReconnectMark).filter(({ role, method }) => role === 'b' && method !== 'OPTIONS');
        assert.ok(deniedReconnect.some(({ method, status }) => method === 'GET' && status === 200));
        assert.ok(deniedReconnect.every(({ method }) => method === 'GET'));

        await recipient.evaluate(() => window.setBenchmarkVisibility(true));
        await database.transaction(async (txn) => {
          const path = server + '/members/' + peer;
          txn.set(path, { ...await txn.read(path), permissions: { sendMessages: true } });
        });
        const grantedMark = mlsTraffic.mark();
        await recipient.evaluate(() => window.setBenchmarkVisibility(false));
        await row(sender, deniedMessage).waitFor({ state: 'attached' });
        await row(recipient, deniedMessage).locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
        assert.equal(await row(sender, deniedMessage).count(), 1);
        const granted = mlsTraffic.since(grantedMark).filter(({ role, method }) => role === 'b' && method === 'POST');
        assert.deepEqual(granted.map(({ status, writes }) => [status, writes]), [[200, 3]]);

        // Keep the room visible across two former 15s intervals. A single
        // authoritative read covers the transition to event-driven sync.
        await sender.evaluate(() => window.setBenchmarkVisibility(true));
        await sender.evaluate(() => window.setBenchmarkVisibility(false));
        await sender.waitForTimeout(2000);
        const quietMark = mlsTraffic.mark();
        await sender.waitForTimeout(31600);
        const quiet = mlsTraffic.since(quietMark).filter(({ role }) => role === 'a');
        t.diagnostic(JSON.stringify({ quietGroup: quiet }));
        assert.equal(quiet.length, 1);
        assert.equal(quiet[0].method, 'GET');
        assert.equal(quiet[0].writes, 0);
        await recipient.context().setOffline(true);
        await recipient.waitForFunction(() => !navigator.onLine);
        const recipientDevice = await recipient.evaluate(() => window.benchmarkDevice);
        const roomPath = server + '/channels/general/mls/state';
        const previousRoom = await database.transaction((txn) => txn.read(roomPath));
        const rotation = sender.waitForResponse((response) => response.url().includes('/security/v1/mls/')
          && response.request().method() === 'POST' && response.status() === 204);
        const rotationMark = mlsTraffic.mark();
        await database.transaction(async (txn) => {
          txn.set('olmBundles/' + peer, { device: { deviceId: 'benchmark-replacement' }, epoch: 2 });
          txn.set('deviceLifecycle/' + peer, { activeDeviceId: 'benchmark-replacement', devices: { [recipientDevice]: { revoked: true } } });
        });
        await rotation;
        const rotatedRoom = await database.transaction((txn) => txn.read(roomPath));
        assert.equal(rotatedRoom?.epoch, previousRoom!.epoch + 1);
        assert.deepEqual(rotatedRoom?.roster.map((entry: { uid: string }) => entry.uid), [uid]);
        await pace();
        const protectedMessage = 'benchmark-mls-after-device-revocation';
        await postWithoutRecipient(protectedMessage);
        const rotationTraffic = mlsTraffic.since(rotationMark);
        const revokedReconnectMark = mlsTraffic.mark();
        await recipient.context().setOffline(false);
        await recipient.getByText('この端末からチャンネルにアクセスできません。').waitFor();
        assert.equal(await row(recipient, protectedMessage).count(), 0);
        assert.equal(await row(recipient, backlog[0]).count(), 0);
        const revokedReconnect = mlsTraffic.since(revokedReconnectMark).filter(({ role }) => role === 'b');
        assert.ok(revokedReconnect.some(({ method, status }) => method === 'GET' && status === 403));
        assert.ok(revokedReconnect.every(({ status }) => status !== 200));
        // The remaining device explicitly leaves and creates a fresh group in the same channel.
        const beforeRestart = await database.transaction((txn) => txn.read(roomPath));
        await sender.setViewportSize({ width: 390, height: 844 });
        await sender.getByRole('button', { name: '参加者一覧' }).click();
        await sender.getByRole('button', { name: 'チャンネルから退出' }).click();
        await sender.getByRole('button', { name: '確定', exact: true }).click({ timeout: 5000 });
        const restart = sender.getByRole('button', { name: '新しい暗号鍵で再開' });
        await restart.waitFor({ timeout: 5000 });
        assert.equal((await database.transaction((txn) => txn.read(roomPath)))?.closed, true);
        assert.equal(await row(sender, protectedMessage).count(), 0);
        await restart.click();
        await sender.getByText('暗号化済み', { exact: true }).waitFor({ timeout: 5000 });
        const reopenedRoom = await database.transaction((txn) => txn.read(roomPath));
        assert.equal(reopenedRoom?.closed, false);
        assert.equal(reopenedRoom?.seq, beforeRestart?.seq);
        assert.notEqual(reopenedRoom?.roster[0].packageId, beforeRestart?.roster[0].packageId);
        await postWithoutRecipient('benchmark-mls-after-restart');
        // Remove the acknowledged single-member post while preserving the room sequence.
        const lastPost = (await row(sender, 'benchmark-mls-after-restart').getAttribute('id'))?.slice(-36);
        assert.ok(lastPost);
        {
          await database.transaction(async txn => {
            const path = roomPath + '/events/' + lastPost;
            assert.equal((await txn.read(path))?.kind, 'message');
            txn.delete(path);
          });
        }
        assert.equal((await database.transaction((txn) => txn.read(roomPath)))?.seq, beforeRestart!.seq + 1);
        await pace();
        await postWithoutRecipient('benchmark-mls-after-cleanup');
        assert.equal((await database.transaction((txn) => txn.read(roomPath)))?.seq, beforeRestart!.seq + 2);
        assert.equal(await row(recipient, 'benchmark-mls-after-restart').count(), 0);
        t.diagnostic(JSON.stringify({ mlsDeniedReconnect: deniedReconnect, mlsGrantedRetry: granted,
          mlsRotation: rotationTraffic, mlsRevokedReconnect: revokedReconnect }));
      }
      assert.ok(reconnectMs >= 0 && foregroundMs >= 0 && (joinMs ?? 0) >= 0);
      t.diagnostic(JSON.stringify({ protocol, reconnectMs, foregroundMs, joinMs }));
      if (initialTraffic) {
        const trace = observeDmTraffic(sender, emulator[1]);
        try {
          await recipient.evaluate(() => { window.dmInboxWork = []; });
          await postWithoutRecipient('benchmark-warm-trace');
          await row(recipient, 'benchmark-warm-trace').waitFor({ state: 'attached' });
          const warm = trace.totals();
          const liveDelta = await recipient.evaluate(() => window.dmInboxWork.filter(({ scanned }) => scanned > 0));
          assert.equal(liveDelta.length, 1);
          assert.ok(liveDelta[0].snapshot > 1);
          assert.equal(liveDelta[0].scanned, 1);
          trace.reset();
          const lost = 'benchmark-lost-receipt';
          await sender.evaluate(() => { window.benchmarkLoseDmReceipt = true; });
          await textbox.fill(lost);
          await send.click();
          await row(sender, lost).getByText('送信未確認', { exact: true }).waitFor();
          await row(recipient, lost).waitFor({ state: 'attached' });
          const original = trace.totals();
          trace.reset();
          await sender.getByRole('button', { name: '送信を再確認' }).click();
          await confirmed(lost);
          const retry = trace.totals();
          t.diagnostic('Read receipt feeds before reconnect ' + trace.readerFeeds());
          assert.ok(trace.readerFeeds() <= 1, 'Reuse the receipt query while the DM is open');
          const counts = ({ payloadBytes: _bytes, ...rest }: typeof retry) => rest;
          assert.deepEqual(counts(initialTraffic), { bundleLookups: 0, inboxTargets: 0, inboxCursorTargets: 0, inboxResumeTargets: 0,
            receiptLookups: 0, batchGets: 1, reservationReads: 1,
            messageReads: 0, commits: 2, verifyOnlyCommits: 0, reservationWrites: 1, claimWrites: 1, messageWrites: 1 });
          assert.deepEqual(counts(warm), { bundleLookups: 0, inboxTargets: 0, inboxCursorTargets: 0, inboxResumeTargets: 0,
            receiptLookups: 0, batchGets: 0, reservationReads: 0,
            messageReads: 0, commits: 1, verifyOnlyCommits: 0, reservationWrites: 0, claimWrites: 0, messageWrites: 1 });
          assert.deepEqual(counts(original), counts(warm));
          assert.deepEqual(counts(retry), { ...counts(warm), commits: 0, messageWrites: 0, receiptLookups: 1 });
          assert.equal(await row(recipient, lost).count(), 1);

          trace.reset();
          const dropped = 'benchmark-dropped-before-send';
          await sender.evaluate(() => { window.benchmarkDropDmBeforeSend = true; });
          await textbox.fill(dropped);
          await send.click();
          await row(sender, dropped).getByText('送信未確認', { exact: true }).waitFor();
          assert.equal(trace.totals().commits, 0);
          assert.equal(await row(recipient, dropped).count(), 0);
          await sender.getByRole('button', { name: '送信を再確認' }).click();
          await confirmed(dropped);
          await row(recipient, dropped).waitFor({ state: 'attached' });
          const retryMissing = trace.totals();
          assert.deepEqual(counts(retryMissing), { ...counts(warm), receiptLookups: 1 });

          trace.reset();
          await sender.context().setOffline(true);
          await sender.waitForFunction(() => !navigator.onLine);
          await sender.context().setOffline(false);
          await sender.waitForFunction(() => navigator.onLine);
          assert.equal(trace.totals().bundleLookups, 0);
          await postWithoutRecipient('benchmark-sender-reconnected');
          const afterReconnect = trace.totals();
          assert.equal(afterReconnect.bundleLookups, 1);
          assert.equal(afterReconnect.batchGets, 1);
          assert.equal(afterReconnect.messageReads, 0);

          await row(recipient, 'benchmark-sender-reconnected').waitFor({ state: 'attached' });
          await recipient.evaluate(() => window.setBenchmarkChatOpen(false));
          await recipient.getByRole('textbox', { name: label, exact: true }).waitFor({ state: 'detached' });
          const closedMarker = 'benchmark-arrived-while-closed';
          await postWithoutRecipient(closedMarker);
          const reopenTrace = observeDmTraffic(recipient, emulator[1]);
          await recipient.evaluate(() => { window.dmInboxWork = []; window.setBenchmarkChatOpen(true); });
          try {
            await recipient.getByLabel('端末用パスフレーズ').fill(passphrase);
            await recipient.getByRole('button', { name: 'DM の鍵を開く', exact: true }).click();
            await row(recipient, closedMarker).waitFor({ state: 'attached' });
            assert.equal(await row(recipient, firstMarker).count(), 1);
            const reopened = reopenTrace.totals();
            assert.equal(reopened.inboxTargets, 1);
            assert.equal(reopened.inboxCursorTargets, 1);
            assert.equal(reopened.receiptLookups, 0);
            assert.equal(reopened.bundleLookups, 2);
            assert.equal(reopened.batchGets, 0);
            assert.equal(reopened.commits, 0);
            const reopenedDelta = await recipient.evaluate(() => window.dmInboxWork.filter(({ scanned }) => scanned > 0));
            assert.deepEqual(reopenedDelta, [{ snapshot: 2, scanned: 2, processed: 1 }]);
            t.diagnostic(JSON.stringify({ dmInbox: { liveDelta, reconnectTraffic, reopened, reopenedDelta } }));
          } finally { reopenTrace.stop(); }
          trace.reset();

          const lostBeforeRotation = 'benchmark-receipt-before-rotation';
          await sender.evaluate(() => { window.benchmarkLoseDmReceipt = true; });
          await textbox.fill(lostBeforeRotation);
          await send.click();
          await row(sender, lostBeforeRotation).getByText('送信未確認', { exact: true }).waitFor();
          await row(recipient, lostBeforeRotation).waitFor({ state: 'attached' });
          assert.deepEqual(counts(trace.totals()), counts(warm));
          const replacement = await recipient.evaluate(() => window.createBenchmarkReplacement());
          await database.transaction(async (txn) => {
            txn.set('olmBundles/' + peer, { ...replacement, epoch: 1, createdAt: new Date() });
          });
          trace.reset();
          await sender.getByRole('button', { name: '送信を再確認' }).click();
          await confirmed(lostBeforeRotation);
          assert.deepEqual(counts(trace.totals()), counts(retry));

          trace.reset();
          const rejected = 'benchmark-new-send-after-peer-rotation';
          await textbox.fill(rejected);
          await send.click();
          await sender.getByRole('alert').getByText(/相手の端末鍵が変更されました/).waitFor();
          assert.equal(await row(recipient, rejected).count(), 0);
          const rotated = trace.totals();
          assert.equal(rotated.bundleLookups, 1);
          await sender.getByRole('button', { name: '照合した新しい鍵に切り替える' }).click();
          await row(sender, rejected).getByText(/送信停止・未送信の内容を確認してください/).waitFor();
          await recipient.evaluate(() => window.setBenchmarkChatOpen(false));
          await recipient.getByRole('textbox', { name: label, exact: true }).waitFor({ state: 'detached' });
          const changedOwnTrace = observeDmTraffic(recipient, emulator[1]);
          try {
            await recipient.evaluate(() => window.setBenchmarkChatOpen(true));
            await recipient.getByLabel('端末用パスフレーズ').fill(passphrase);
            await recipient.getByRole('button', { name: 'DM の鍵を開く', exact: true }).click();
            await recipient.getByRole('alert').getByText(/DM の鍵を開けません/).waitFor();
            assert.equal(await row(recipient, firstMarker).count(), 0);
            const changedOwn = changedOwnTrace.totals();
            // The two identity reads start together; a failed own identity must stop all history and writes.
            assert.equal(changedOwn.bundleLookups, 2);
            assert.equal(changedOwn.inboxTargets, 0);
            assert.equal(changedOwn.commits, 0);
            t.diagnostic(JSON.stringify({ changedOwn }));
          } finally { changedOwnTrace.stop(); }

          t.diagnostic(JSON.stringify({ dmTraffic: { initial: initialTraffic, warm, original, retry, retryMissing, afterReconnect, rotated } }));
        } finally { trace.stop(); }
      }
    } finally { await Promise.all(pages.map((page) => page.context().close())); }
  }
});
