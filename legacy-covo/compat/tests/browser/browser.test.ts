import { sharedSources } from '../../shared-sources.mjs';
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit, type Route } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import tailwindcss from '@tailwindcss/vite';

const engines = { chromium, firefox, webkit };
const selected = process.env.COVO_TEST_BROWSER;
if (selected && !(selected in engines)) throw new Error('Unsupported COVO_TEST_BROWSER');
let server: ViteDevServer;
let cacheDir: string | undefined;
let browserTestUrl: string;
const passphrase = 'violet harbor green pebble orchard';

before(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'covo-browser-test-'));
  server = await createServer({
    configFile: false,
    define: { __COVO_AUTH__: JSON.stringify({ projectId: 'browser-test', apiKey: 'fixture-only' }) },
    cacheDir,
    logLevel: 'error',
    plugins: [sharedSources(), tailwindcss(), {
      name: 'generated-device-auth-fixtures',
      enforce: 'pre',
      transform(code, id) {
        const path = id.replace(/\\/g, '/');
        if(path.endsWith('/src/components/LoginDeviceCheck.tsx')) {
          return code.replace("import {openSessionDeviceKeys,readLoginDeviceRoster,rememberLoginDmRevision}", "import {readLoginDeviceRoster} from '/tests/browser/generatedLifecycleFixture.ts';import {openSessionDeviceKeys,rememberLoginDmRevision}").replace("from '../firebase';","from '/tests/browser/generatedLifecycleFixture.ts';");
        }
        if (path.endsWith('/src/components/ChatDeviceGate.tsx')) {
          return code.replace(/from '(?:\.\.\/firebase|\.\.\/services\/firestoreDeviceDirectory)';/g, "from '/tests/browser/generatedLifecycleFixture.ts';")
            .replace("import { getFirestore as getLiteFirestore } from 'firebase/firestore/lite';", "const getLiteFirestore = () => undefined;");
        }
        if (path.endsWith('/src/security/chatLock.ts') || path.endsWith('/src/services/deviceLifecycleClient.ts')) {
          return code.replace(/from '\.\.\/firebase';/, "from '/tests/browser/generatedLifecycleFixture.ts';");
        }
        if (path.endsWith('/src/components/DeviceLifecyclePanel.tsx')) {
          return code.replace(/from '(?:firebase\/auth|\.\.\/firebase|\.\.\/services\/deviceLifecycleClient)';/g,
            "from '/tests/browser/generatedLifecycleFixture.ts';");
        }
      },
    }],
    optimizeDeps: {
      entries: ['tests/browser/crypto.html'],
      include: ['@hpke/dhkem-x25519', '@noble/curves/ed25519.js'],
      exclude: ['@kinsh/vodozemac-wasm'],
    },
    server: { host: '127.0.0.1', port: 0, hmr: false },
  });
  await server.listen();
  const { port } = server.httpServer!.address() as AddressInfo;
  browserTestUrl = `http://127.0.0.1:${port}/tests/browser/crypto.html`;
});

after(async () => { await server?.close(); if (cacheDir) await rm(cacheDir, { recursive: true, force: true }); });

test('device registration check offers a retry when the directory stays pending', { timeout: 30_000 }, async () => {
  const engine = selected === 'webkit' ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.addInitScript(() => sessionStorage.setItem('covo-test-hold-directory', 'true'));
    await page.goto(browserTestUrl);
    await page.getByText('端末と登録情報を確認中…', { exact: true }).waitFor();
    const retry = page.getByRole('button', { name: '登録状態を再確認' });
    await retry.waitFor({ timeout: 15_000 });
    await page.locator('body[data-directory-known=true]').waitFor();
    await retry.click();
    await page.getByRole('button', { name: 'この端末で暗号化を設定' }).waitFor();
  } finally { await browser.close(); }
});

test('measure encrypted DM and MLS storage as history grows', { timeout: 45_000 }, async (t) => {
  const engine = selected ? engines[selected as keyof typeof engines] : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.COVO_CHROMIUM_PATH : undefined });
  try {
    const page = await browser.newPage();
    await page.goto(browserTestUrl);
    await page.waitForFunction(() => Boolean(window.covoBrowserCheck));
    t.diagnostic(JSON.stringify(await page.evaluate(() => window.covoBrowserCheck.encryptedStoreBudgetCheck())));
  } finally { await browser.close(); }
});

test('encrypted DM retention metadata survives reload and detects missing history', { timeout: 45_000 }, async (t) => {
  const engine = selected ? engines[selected as keyof typeof engines] : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.COVO_CHROMIUM_PATH : undefined });
  try {
    const page = await browser.newPage();
    const origin = new URL(browserTestUrl).origin;
    await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(browserTestUrl);
    const run = (namespace: string, phase: 'seed' | 'resume' | 'empty') => page.evaluate(async (args) => {
      const path = '/tests/browser/dmRetentionStoreFixture.ts';
      const { runRetentionStore, fixtureIds } = await import(/* @vite-ignore */ path) as typeof import('./dmRetentionStoreFixture');
      return { ...await runRetentionStore(args.namespace, args.phase), oldPost: fixtureIds.oldPost,
        replyId: fixtureIds.replyId, pinId: fixtureIds.eventId(2) };
    }, { namespace, phase });
    const seed = await run('original', 'seed');
    assert.equal(seed.after.complete, true);
    assert.equal(seed.after.pins[seed.oldPost], seed.pinId);
    assert.equal(seed.after.replies[0]?.target, seed.oldPost);
    assert.equal(seed.leaks, false);
    assert.equal(seed.bodyInState, false);
    await page.reload();
    const resumed = await run('original', 'resume');
    assert.equal(resumed.before?.complete, false);
    assert.equal(resumed.before?.position, 204);
    assert.deepEqual(resumed.before?.pins, seed.after.pins);
    assert.deepEqual(resumed.before?.replies, seed.after.replies);
    assert.equal(resumed.gap, 'Missing history');
    assert.equal(resumed.interrupted, 'Interrupted before commit');
    assert.deepEqual(resumed.afterFailure, resumed.before);
    assert.equal(resumed.after.complete, true);
    assert.equal(resumed.after.retractions.length, 1);
    assert.equal(resumed.after.retractions[0]?.target, resumed.replyId);
    const replacement = await run('fresh-device', 'empty');
    assert.equal(replacement.after.complete, false);
    await page.evaluate(() => new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase('covo-dmretentionfixture-original');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Fixture store still open'));
    }));
    await page.reload();
    const restored = await run('original', 'empty');
    assert.equal(restored.after.complete, false);
    assert.equal(restored.after.position, 0);
    t.diagnostic(JSON.stringify({ records: resumed.after.position, sampleSealedBytes: seed.sealedBytes,
      networkWrites: 0 }));
  } finally { await browser.close(); }
});

test('MLS waits for moderation before compacting encrypted history and preserves cursor on reopen', async () => {
  const engine = selected ? engines[selected as keyof typeof engines] : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.COVO_CHROMIUM_PATH : undefined });
  try {
    const page = await browser.newPage();
    await page.goto(browserTestUrl);
    const result = await page.evaluate(async () => {
      const vaultPath = '/src/crypto/encryptedStore.ts';
      const clientPath = '/src/crypto/mlsRoomClient.ts';
      const { openEncryptedStore } = await import(/* @vite-ignore */ vaultPath) as typeof import('../../../../src/crypto/encryptedStore');
      const { openMlsRoom } = await import(/* @vite-ignore */ clientPath) as typeof import('../../../../src/crypto/mlsRoomClient');
      const namespace = crypto.randomUUID();
      const uid = 'tester', device = 'local', key = 'room', password = 'secure test storage phrase';
      const store = await openEncryptedStore<object>('MLS', namespace, uid + ':' + device + ':' + key, password);
      const roster = [{ uid, device, packageId: 'p', signatureKey: 's', since: 0 }];
      const lines = Array.from({ length: 102 }, (_, i) => ({ id: crypto.randomUUID(), author: uid, text: 'old', confirmedAt: i + 1 }));
      const approvals: string[][] = [];
      await store.update(async () => ({ state: { state: 'unchanged', cursor: 102, lines, roster }, result: null }));
      store.close();
      const signer = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      let delivered = false;
      const transport = {
        async submitHistory(ids: string[]) { approvals.push(ids); },
        async read() { return { room: { seq: 102, epoch: 1, revision: 2, moderationSeq: 1, closed: false,
          roster, joins: [], removals: [], bans: [] }, events: [], canBan: false, canSend: true,
          moderated: delivered ? [{ seq: 1, id: lines[101].id }] : [] }; },
        async execute() { throw Error('unexpected write'); },
      };
      const first = await openMlsRoom(namespace, key, uid, device, password, transport, signer.privateKey);
      const pending = await first.sync(false);
      if (approvals.length) throw Error('Premature approval');
      delivered = true;
      await first.sync(false);
      if (JSON.stringify(approvals) !== JSON.stringify([[lines[0].id]])) throw Error('Unexpected retained history');
      first.close();
      const second = await openMlsRoom(namespace, key, uid, device, password, transport, signer.privateKey);
      const current = (await second.sync(false)).local;
      second.close();
      return [pending.local.lines.length, current.lines.length, current.lines[0].id === lines[1].id,
        current.cursor, current.moderationCursor, current.state];
    });
    assert.deepEqual(result, [102, 101, true, 102, 1, 'unchanged']);
  } finally { await browser.close(); }
});

test('Olm inbox stores retention relations and cursor together', { timeout: 60_000 }, async (t) => {
  const engine = selected ? engines[selected as keyof typeof engines] : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.COVO_CHROMIUM_PATH : undefined });
  try {
    const page = await browser.newPage();
    const origin = new URL(browserTestUrl).origin;
    await page.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(browserTestUrl);
    const check = await page.evaluate(async () => {
      const path = '/tests/browser/dmRetentionOlmFixture.ts';
      const { retentionOlmCheck } = await import(/* @vite-ignore */ path) as typeof import('./dmRetentionOlmFixture');
      return retentionOlmCheck();
    });
    assert.equal(check.before.lines, 202);
    assert.equal(check.before.pin, true);
    assert.equal(check.after.pin, true);
    assert.equal(check.after.original, 'Original');
    assert.equal(check.before.cursor?.nanoseconds, 203);
    assert.deepEqual(Object.values(check.before.relations ?? {}).map(({ kind }) => kind), ['pin', 'reply']);
    assert.equal(check.interrupted, true);
    assert.deepEqual(check.afterFailure, check.before);
    assert.equal(check.after.cursor?.nanoseconds, 204);
    assert.deepEqual(Object.values(check.after.relations ?? {}).map(({ kind }) => kind), ['pin', 'reply', 'retract']);
    assert.equal(check.writes, 4);
    assert.equal(check.compactWrites, 1);
    assert.equal(check.visibleCount, 101);
    assert.equal(check.compact.pin, true);
    assert.equal(check.compact.original, 'Original');
    assert.deepEqual(check.compact.cursor, check.after.cursor);
    assert.equal(check.sameAccount, true);
    assert.deepEqual(check.recoveredCursor, check.after.cursor);
    assert.equal(check.recoveredVisible, 0);
    t.diagnostic(JSON.stringify({ extraStoredBytes: check.after.deltaBytes, durableInboxUpdates: check.writes }));
  } finally { await browser.close(); }
});

if (!selected || selected === 'chromium' || selected === 'webkit') test('device approval by code uses one request per user action', {timeout:50_000}, async()=>{
  const browser=selected==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.COVO_CHROMIUM_PATH});
  try {
    const next=await browser.newPage({viewport:{width:390,height:780}});
    const previous=await browser.newPage({viewport:{width:1000,height:820}});
    await next.goto(browserTestUrl);
    const fixture=await next.evaluate(async()=>{
      const path='/tests/browser/generatedLifecycleFixture.ts';
      const lifecycle=await import(/* @vite-ignore */ path);
      await lifecycle.newRecoveryFixture();
      return lifecycle.previousPairingFixture();
    });
    await previous.goto(browserTestUrl);
    await previous.evaluate(async value=>{
      const path='/tests/browser/generatedLifecycleFixture.ts';
      await (await import(/* @vite-ignore */ path)).mountPreviousPairingFixture(value);
    },fixture);
    const calls:string[]=[];
    let request:unknown;
    let approval:unknown;
    const relay=async (route:Route)=>{
      const {pairing,data}=route.request().postDataJSON();
      calls.push(pairing);
      if(pairing==='start')request=data;
      if(pairing==='approve')approval=data;
      await route.fulfill({json:pairing==='lookup'?{request}:pairing==='finish' && approval?{approval,state:JSON.parse(fixture.state)}:{}});
    };
    await next.route('**/fixture-device-pair',relay);
    await previous.route('**/fixture-device-pair',relay);
    await next.goto(browserTestUrl+'?restore');
    await previous.goto(browserTestUrl+'?restore');
    await next.getByRole('button',{name:'以前の端末で開ける',exact:true}).click();
    const code=(await next.getByLabel('端末確認コード',{exact:true}).innerText()).trim();
    assert.match(code,/^[0-9A-F]{4}( [0-9A-F]{4}){2}$/);
    assert.deepEqual(calls,['start']);
    assert.equal(await next.locator('input[type=file]').count(),0);
    assert.equal(await next.evaluate(()=>document.documentElement.scrollHeight>innerHeight),false);
    await previous.getByRole('button',{name:'端末を承認',exact:true}).click();
    await previous.getByLabel('端末確認コード',{exact:true}).fill(code);
    await previous.getByRole('button',{name:'コードを確認する',exact:true}).click();
    await previous.getByLabel('現在の端末用パスフレーズ').fill('a test passphrase for the previous device');
    await previous.getByRole('button',{name:'この端末を承認する',exact:true}).click();
    await previous.getByRole('status').filter({hasText:'承認しました'}).waitFor();
    assert.deepEqual(calls,['start','lookup','approve']);
    await next.getByRole('button',{name:'承認を確認する',exact:true}).click();
    await next.getByText('この端末は登録済みです',{exact:true}).waitFor();
    assert.deepEqual(calls,['start','lookup','approve','finish']);
  }finally{await browser.close();}
});

if (!selected || selected === 'chromium' || selected === 'webkit') test('camera-free pairing exchanges files and recovers a lost registration response', { timeout: 65_000 }, async () => {
  const browser = selected==='webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.COVO_CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(browserTestUrl);
    const fixture = await page.evaluate(async () => {
      const path = '/tests/browser/generatedLifecycleFixture.ts';
      const lifecycle=await import(/* @vite-ignore */ path);
      await lifecycle.newRecoveryFixture();
      return lifecycle.previousPairingFixture();
    });
    const previous=await browser.newPage({viewport:{width:1280,height:850}});
    await previous.goto(browserTestUrl);
    await previous.evaluate(async value=>{
      const path='/tests/browser/generatedLifecycleFixture.ts';
      await (await import(/* @vite-ignore */ path)).mountPreviousPairingFixture(value);
    },fixture);
    await previous.goto(browserTestUrl+'?restore');
    await page.goto(browserTestUrl + '?restore');
    await page.getByRole('button', { name: '以前の端末で開ける', exact: true }).click();
    await page.getByRole('button',{name:'ファイル・QRで進む',exact:true}).click();
    assert.equal(await page.getByAltText('端末追加の QR コード').count(),0);
    await page.getByText('QRコード・テキストで渡す',{exact:true}).click();
    await page.getByRole('button',{name:'QRコードを表示',exact:true}).click();
    await page.getByAltText('端末追加の QR コード').waitFor();
    await page.getByText('QRコード・テキストで渡す',{exact:true}).click();
    const requestDownload=page.waitForEvent('download');
    await page.getByRole('link',{name:'依頼ファイルを保存'}).click();
    const request=await requestDownload;
    const code=(await page.getByText(/^照合コード /).innerText()).slice('照合コード '.length);
    await previous.getByRole('button',{name:'端末を承認',exact:true}).click();
    await previous.getByRole('button',{name:'ファイル・QRで進む',exact:true}).click();
    await previous.getByLabel('依頼ファイルを選ぶ').setInputFiles({
      name:'wrong.txt',mimeType:'text/plain',buffer:Buffer.from('{}'),
    });
    await previous.getByRole('alert').filter({hasText:'このファイルを読み込めません'}).waitFor();
    await previous.getByLabel('依頼ファイルを選ぶ').setInputFiles({
      name:request.suggestedFilename(),mimeType:'text/plain',buffer:await readFile(await request.path()),
    });
    await previous.getByLabel('新しい端末に表示された照合コード').fill(code);
    await previous.getByLabel('現在の端末用パスフレーズ').fill('a test passphrase for the previous device');
    await previous.getByRole('button',{name:'承認ファイルを作る'}).click();
    const saveApproval=previous.getByRole('link',{name:'承認ファイルを保存'});
    const approvalError=previous.getByRole('alert');
    await saveApproval.or(approvalError).first().waitFor();
    assert.equal(await approvalError.count(),0,(await approvalError.allTextContents()).join(' / '));
    const [approved]=await Promise.all([previous.waitForEvent('download'),saveApproval.click()]);
    assert.equal(await page.getByLabel('この端末の新しいパスフレーズ', { exact: true }).count(), 0);
    await page.getByLabel('承認ファイルを選ぶ').setInputFiles({
      name:approved.suggestedFilename(),mimeType:'text/plain',buffer:await readFile(await approved.path()),
    });
    await page.getByRole('button', { name: '承認を使って登録' }).click();
    await page.getByRole('status').getByText(/新しい端末を登録しました/).waitFor();
    await page.getByText('登録した端末を確認').click();
    const local = page.getByRole('listitem').filter({ hasText: 'この端末' });
    await local.waitFor();
    assert.match(await local.innerText(), /承認済み/);
    assert.doesNotMatch(await local.innerText(), /メイン端末/);
    const activate = page.getByRole('button', { name: 'この端末をメインにする' });
    const lost = page.getByLabel('紛失端末を選択');
    await lost.selectOption({ index: 1 });
    const confirmation = page.getByLabel('確認欄に「失効」と入力');
    await confirmation.fill('未確認');
    await confirmation.press('Enter');
    await page.getByRole('alert').waitFor({ timeout: 3000 });
    assert.doesNotMatch(await local.innerText(), /メイン端末/);
    await lost.selectOption('');
    await activate.click();
    await page.getByRole('alert').waitFor({ timeout: 3000 });
    assert.doesNotMatch(await local.innerText(), /メイン端末/);
    await activate.click();
    await page.getByRole('listitem').filter({hasText:'メイン端末 ・ この端末'}).waitFor({ timeout: 10000 });
    await lost.selectOption({ index: 1 });
    await confirmation.fill('失効');
    await page.getByRole('button', { name: '紛失端末を失効' }).click();
    await page.getByText(/失効済み/).waitFor({ timeout: 4000 });
    assert.equal(await lost.count(), 0);
    await page.reload();
    await page.getByText('登録した端末を確認').click();
    await page.getByText(/失効済み/).waitFor();
    await page.getByRole('listitem').filter({hasText:'メイン端末 ・ この端末'}).waitFor();
    assert.equal(await lost.count(), 0);
  } finally { await browser.close(); }
});

if (!selected || selected === 'chromium' || selected === 'webkit') test('recovery without a device passphrase restores the new code after a lost response and reload', { timeout: selected === 'webkit' ? 90_000 : 35_000 }, async () => {
  const engine = selected === 'webkit' ? webkit : chromium;
  const browser = await engine.launch({ executablePath: engine === chromium ? process.env.COVO_CHROMIUM_PATH : undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(browserTestUrl);
    const previousCode = await page.evaluate(async () => {
      const module = '/tests/browser/generatedLifecycleFixture.ts';
      return (await import(/* @vite-ignore */ module)).newRecoveryFixture() as Promise<string>;
    });
    await page.goto(browserTestUrl + '?restore');
    await page.getByText('以前の端末がどれも使えない',{exact:true}).click();
    await page.getByRole('button', { name: 'すべての端末を使えなくなった', exact: true }).click();
    assert.equal(await page.getByLabel('この端末の新しいパスフレーズ', { exact: true }).count(), 0);
    const secret = page.getByLabel('回復コード', { exact: true });
    await secret.fill('discard when changing methods');
    await page.getByLabel('復旧方法').selectOption('passphrase');
    assert.equal(await page.getByLabel('以前の復旧用パスフレーズ').inputValue(), '');
    await page.getByLabel('復旧方法').selectOption('code');
    await secret.fill(previousCode);
    await page.getByRole('button',{name:'次へ',exact:true}).click();
    assert.equal(await secret.count(),0);
    const manual = page.getByRole('checkbox', { name: 'この端末用のパスフレーズを自分で設定する' });
    await manual.check();
    await page.getByLabel('この端末の新しいパスフレーズ', { exact: true }).waitFor();
    await manual.uncheck();
    await page.getByLabel('新しい復旧用パスフレーズ', { exact: true }).fill('a new phrase for subsequent recovery');
    await page.getByLabel('新しい復旧用パスフレーズ（確認）', { exact: true }).fill('a new phrase for subsequent recovery');
    await page.getByRole('button', { name: '鍵を復旧して以前の端末を失効' }).click();
    await page.getByRole('alert').getByText(/操作を完了できませんでした/).waitFor();
    await page.reload();
    const newCode = page.getByLabel('新しい回復コード', { exact: true });
    const reveal = page.getByRole('button', { name: '本人確認して回復コードを表示' });
    await reveal.waitFor();
    assert.equal(await page.getByLabel('紛失端末を選択').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'すべての端末を使えなくなった' }).count(), 0);
    assert.equal(await page.getByLabel('復旧方法').count(), 0);
    await page.getByText('この端末でチャットできます').waitFor();
    assert.equal(await newCode.count(), 0);
    await reveal.click();
    await page.getByRole('alert').getByText(/操作を完了できませんでした/).waitFor();
    assert.equal(await newCode.count(), 0);
    await reveal.click();
    await newCode.waitFor();
    await page.addStyleTag({ url: new URL('/src/index.css', browserTestUrl).href });
    await page.addStyleTag({ url: new URL('/src/internal.css', browserTestUrl).href });
    const code = await newCode.inputValue();
    assert.notEqual(code, previousCode);
    for (const width of [320, 844]) {
      await page.setViewportSize({ width, height: 844 });
      const layout = await newCode.evaluate((field) => ({
        horizontalOverflow: field.scrollWidth - field.clientWidth,
        verticalOverflow: field.scrollHeight - field.clientHeight,
        selectable: getComputedStyle(field).getPropertyValue('user-select') || getComputedStyle(field).getPropertyValue('-webkit-user-select'),
      }));
      assert.deepEqual(layout, { horizontalOverflow: 0, verticalOverflow: 0, selectable: 'text' });
    }
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText() { throw new DOMException('denied', 'NotAllowedError'); },
      } });
    });
    const copy = page.getByRole('button', { name: '回復コードをコピー' });
    await copy.click();
    await page.getByRole('status').getByText(/コピーできませんでした/).waitFor();
    assert.equal(await newCode.evaluate((field: HTMLTextAreaElement) =>
      field.value.slice(field.selectionStart, field.selectionEnd)), code);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(value: string) { sessionStorage.setItem('qa-clipboard', value); },
      } });
    });
    await copy.click();
    await page.getByRole('status').getByText('回復コードをコピーしました。').waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('qa-clipboard')), code);
    await page.getByText('登録した端末を確認').click();
    await page.getByText(/失効済み/).waitFor();
    await page.getByRole('listitem').filter({hasText:'メイン端末 ・ この端末'}).waitFor();
    await page.getByRole('button', { name: '回復コードを保存しました' }).click();
    await newCode.waitFor({ state: 'detached' });
    await page.reload();
    await page.getByText('登録した端末を確認').click();
    await page.getByRole('listitem').filter({hasText:'メイン端末 ・ この端末'}).waitFor();
    assert.equal(await newCode.count(), 0);
    assert.equal(await reveal.count(), 0);
  } finally { await browser.close(); }
});

for (const [name, engine] of Object.entries(engines)) {
  if (selected && name !== selected) continue;
  test(name + ' automatic chat enrollment and transfer', { timeout: 65000 }, async () => {
    const browser = await engine.launch({ executablePath: name === 'chromium' ? process.env.COVO_CHROMIUM_PATH : undefined });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      await page.goto(browserTestUrl + '?gate');
      const id = await page.locator('output').innerText({ timeout: 20000 });
      assert.ok(id);
      const counts = () => page.evaluate(() => [sessionStorage.reads, sessionStorage.writes]);
      assert.deepEqual(await counts(), ['2','1']);
      await page.reload();
      assert.equal(await page.locator('output').innerText(), id);
      assert.deepEqual(await counts(), ['2','1']);
      await page.evaluate(() => { sessionStorage.offline = '1'; });
      await page.goto(browserTestUrl + '?gate2');
      await page.getByRole('alert').waitFor();
      await page.evaluate(() => { delete sessionStorage.offline; });
      await page.getByText('もう一度試す').tap();
      await page.getByText('この端末を追加してください').waitFor();
      assert.equal(await page.locator('input').count(), 0);
      assert.deepEqual(await counts(), ['4','1']);
    } finally { await browser.close(); }
  });
  // The combined sequence exercises several expensive KDFs in Windows WebKit.
  const timeout = name === 'webkit' && process.platform === 'win32' ? 150_000 : 90_000;
  test(`${name} runs device vault, QR recovery, Olm DM and MLS membership changes`, { timeout }, async () => {
    const browser = await engine.launch({
      executablePath: name === 'chromium' ? process.env.COVO_CHROMIUM_PATH : undefined,
    });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      const exceptions: string[] = [];
      page.on('pageerror', (error) => exceptions.push(error.message));
      await page.route('**/*', (route) => {
        if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
        return route.abort();
      });
      await page.goto(browserTestUrl);
      const search = page.getByRole('button', { name: '復号済みメッセージを検索' });
      await search.click();
      const field = page.getByRole('textbox', { name: 'メッセージ本文を検索' });
      await field.fill('covo 検索');
      await page.getByRole('status').getByText('1件').waitFor();
      await page.getByRole('button', { name: /端末内 Ｃｏｖｏ/ }).click();
      assert.equal(await page.locator(':focus').getAttribute('id'), 'search-a');
      await search.click();
      await field.evaluate((input) => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })));
      assert.equal(await search.getAttribute('aria-expanded'), 'true');
      await field.press('Escape');
      assert.equal(await search.getAttribute('aria-expanded'), 'false');
      await search.click();
      await page.getByRole('heading', { name: 'この端末の鍵' }).click();
      assert.equal(await search.getAttribute('aria-expanded'), 'false');
      await page.getByRole('button', { name: '端末用パスフレーズで設定' }).click();
      await page.getByRole('button', { name: '端末鍵を作成して登録' }).waitFor();
      assert.equal(await page.locator('body').getAttribute('data-directory-known'), null);
      const devicePassphrase = page.getByLabel('端末用パスフレーズ', { exact: true });
      const confirmation = page.getByLabel('端末用パスフレーズ（確認）', { exact: true });
      await devicePassphrase.fill(passphrase);
      await confirmation.fill(passphrase + ' typo');
      await page.getByRole('button', { name: '端末鍵を作成して登録' }).click();
      await page.getByText('入力したパスフレーズが一致しません。').waitFor();
      assert.equal(await devicePassphrase.inputValue(), passphrase);
      assert.equal(await page.locator(':focus').getAttribute('name'), 'confirmation');
      await page.getByLabel('端末用パスフレーズ（確認）', { exact: true }).fill(passphrase);
      await page.getByRole('button', { name: '端末鍵を作成して登録' }).click();
      await page.getByText('端末鍵を保存し、公開鍵を登録しました。').waitFor({ timeout: 20_000 });
      await page.locator('body[data-directory-known=true]').waitFor();

      await page.reload();
      await page.getByRole('button', { name: '保存した鍵を確認' }).waitFor();
      await page.getByLabel('端末用パスフレーズ', { exact: true }).fill('unrelated passphrase used for this test');
      await page.getByRole('button', { name: '保存した鍵を確認' }).click();
      await page.getByRole('alert').getByText(/端末鍵を開けませんでした/).waitFor();
      await page.getByLabel('端末用パスフレーズ', { exact: true }).fill(passphrase);
      await page.getByRole('button', { name: '保存した鍵を確認' }).click();
      await page.getByText('この端末に保存した鍵を開けることを確認しました。').waitFor();

      assert.equal(await page.evaluate(() => window.covoBrowserCheck.browserVaultCheck()), 'IndexedDB vault verified');
      assert.equal(await page.evaluate(() => window.covoBrowserCheck.mlsBrowserCheck()), 'ts-mls 2.0.0 round trip verified');
      assert.equal(await page.evaluate(() => window.covoBrowserCheck.olmBrowserCheck()), 'Olm WASM round trip verified');
      assert.equal(await page.evaluate(() => window.covoBrowserCheck.recoveryBrowserCheck()), 'QR recovery browser check passed');
      assert.equal(await page.evaluate(() => window.covoBrowserCheck.groupRemovalBrowserCheck()), 'MLS removal browser check passed');
      assert.equal(await page.evaluate(() => window.covoBrowserCheck.mlsSendRetryCheck()), 'MLS send retry verified');
      await page.goto(browserTestUrl + '?generated');
      const setup = page.getByRole('button', { name: 'この端末で暗号化を設定' });
      await setup.waitFor();
      assert.equal(await page.getByLabel('端末用パスフレーズ', { exact: true }).count(), 0);
      await setup.click();
      await page.getByText('生成した端末鍵で自動アンロックしました').waitFor({ timeout: 20_000 });
      const displayedDevice = page.getByText('端末 ID', { exact: true }).locator('xpath=following-sibling::dd[1]');
      const publicId = await displayedDevice.innerText();
      await page.reload();
      await page.getByText('生成した端末鍵で自動アンロックしました').waitFor({ timeout: 20_000 });
      assert.equal(await displayedDevice.innerText(), publicId);
      await page.getByRole('button',{name:'回復コードを作る'}).click();
      const backup = page.getByRole('button', { name: '暗号化バックアップを保存' });
      const recovery = page.getByLabel('新しい復旧用パスフレーズ', { exact: true });
      const confirm = page.getByLabel('新しい復旧用パスフレーズ（確認）', { exact: true });
      for (let attempt = 0; attempt < 2; attempt++) {
        await recovery.fill('a separate phrase for browser backup');
        await confirm.fill('a separate phrase for browser backup');
        await backup.click();
        if (attempt === 0) {
          await page.getByRole('alert').getByText(/操作を完了できませんでした/).waitFor();
          assert.equal(await page.getByLabel('新しい回復コード', { exact: true }).count(), 0);
        }
      }
      await page.getByLabel('新しい回復コード', { exact: true }).waitFor({ timeout: 20_000 });
      const original = await page.getByLabel('新しい回復コード', { exact: true }).inputValue();
      await page.getByRole('button',{name:'回復コードを保存しました'}).click();
      await page.getByRole('button',{name:'回復コードを作り直す'}).click();
      await page.evaluate(() => sessionStorage.setItem('qa-backup-loss', 'after'));
      await recovery.fill('a replacement phrase for browser backup');
      await confirm.fill('a replacement phrase for browser backup');
      await backup.click();
      await page.getByRole('status').getByText(/バックアップを保存しました/).waitFor({ timeout: 15000 });
      assert.notEqual(await page.getByLabel('新しい回復コード', { exact: true }).inputValue(), original);
      await page.getByRole('button',{name:'回復コードを保存しました'}).click();
      await page.getByRole('button',{name:'回復コードを作り直す'}).click();
      await page.evaluate(() => sessionStorage.setItem('qa-backup-loss', 'both'));
      await recovery.fill('another phrase for browser backup');
      await confirm.fill('another phrase for browser backup');
      await backup.click();
      await page.getByRole('alert').filter({ hasText: '保存結果を確認できません' }).waitFor({ timeout: 15000 });
      assert.equal(await page.getByLabel('新しい回復コード', { exact: true }).count(), 0);
      assert.deepEqual(exceptions, []);
    } finally {
      await browser.close();
    }
  });
}

if (process.env.GCLOUD_PROJECT === 'demo-covo-race') test('two browsers race first registration then pair using the winning account', {timeout:90000}, async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST!;
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  const receipt='http://'+host+'/v1/projects/demo-covo-race/databases/(default)/documents/registrationAdmissions/race-account';
  const grant=await fetch(receipt,{method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields:{at:{integerValue:'1'}}})});
  assert.equal(grant.status,200);
  const browsers = await Promise.all([chromium.launch(), webkit.launch()]);
  try {
    const pages = await Promise.all([browsers[0].newPage(), browsers[1].newPage({ viewport:{width:390,height:844}, hasTouch:true })]);
    let directoryReads = 0;
    for (const page of pages) {
      await page.route('**/google.firestore.v1.Firestore/Listen/channel**', route => route.abort());
      page.on('request', req => { if (req.url().includes('documents:batchGet') && req.postData()?.includes('/documents/cryptoIdentities/')) directoryReads++; });
    }
    let waiting = 0;
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const path = '/tests/browser/deviceRaceFixture.ts';
    type Module = typeof import('./deviceRaceFixture');
    const results = await Promise.all(pages.map(async page => {
      await page.exposeFunction('barrier', () => { if (++waiting === 2) release(); return ready; });
      await page.goto(browserTestUrl+'?racePort='+host.split(':')[1]);
      return page.evaluate(async p => ((await import(p)) as Module).race.enroll(), path);
    }));
    assert.deepEqual(results.map(r=>r.kind).sort(), ['conflict','registered']);
    const i = results.findIndex(r=>r.registered);
    const j = 1-i;
    assert.equal(results[i].counts.committed, 1);
    assert.deepEqual(results.map(r=>r.counts.attempts),[1,1]);
    assert.equal(results[j].counts.committed, 0);
    assert.equal(results[j].registered, false);
    assert.deepEqual(results.map(r=>r.counts.reads),[2,2]);
    assert.equal(directoryReads, 8); // 6 directory reads and 2 transaction reads
    assert.equal(await pages[i].evaluate(async p => ((await import(p)) as Module).race.protectedWinner(), path), true);
    const request = await pages[j].evaluate(async p => ((await import(p)) as Module).race.request(), path);
    const approval = await pages[i].evaluate(async ({path,request}) => ((await import(path)) as Module).race.approve(request), {path,request});
    const result = await pages[j].evaluate(async ({path,approval}) => ((await import(path)) as Module).race.pair(approval), {path,approval});
    assert.equal(result.first, results[i].id);
    assert.ok(result.stale && result.same && result.matches && !result.registered);
    assert.ok(results.every(r=>r.id!==result.id));
  } finally { await Promise.all(browsers.map(browser=>browser.close())); }
});

if (!selected || selected === 'chromium' || selected === 'webkit') test('missing backup guides locally, handles cancelled reauthentication and resumes after lost restart response', {timeout:60000}, async()=>{
  const browser=selected === 'webkit' ? await webkit.launch() : await chromium.launch({executablePath:process.env.COVO_CHROMIUM_PATH});
  try {
    const page=await browser.newPage({hasTouch:true,viewport:{width:320,height:690}});
    await page.goto(browserTestUrl);
    await page.evaluate(async()=>{
      const module='/tests/browser/generatedLifecycleFixture.ts';
      await (await import(/* @vite-ignore */ module)).newRecoveryFixture();
      const key='test-only-remote-recovery-state';
      sessionStorage.setItem(key,JSON.stringify({...JSON.parse(sessionStorage.getItem(key)!),backup:null}));
    });
    await page.goto(browserTestUrl+'?restore');
    await page.addStyleTag({url:new URL('/src/internal.css',browserTestUrl).href});
    const lost=page.getByRole('button',{name:'すべての端末を使えなくなった'});
    const other=page.getByText('以前の端末がどれも使えない',{exact:true});
    await other.waitFor();
    const requests:string[]=[];
    page.on('request', r=>requests.push(r.method()));
    for (const width of [320,390,1200]){
      await page.setViewportSize({width,height:690});
      await other.tap();
      await lost.tap();
      await page.getByText(/このアカウントにはバックアップがありません/).waitFor();
      assert.equal(await page.locator('input,textarea').count(),0);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await page.getByRole('button',{name:'戻る'}).tap();
    }
    assert.deepEqual(requests,[]);
    await page.getByRole('button',{name:'以前の端末で開ける'}).tap();
    await page.getByRole('button',{name:'ファイル・QRで進む',exact:true}).tap();
    await page.getByRole('link',{name:'依頼ファイルを保存'}).waitFor();
    assert.deepEqual(requests,['POST']);
    await page.getByRole('button',{name:'戻る'}).tap();
    await other.tap();
    await lost.tap();
    const start=page.getByRole('button',{name:'Googleで本人確認して新しく始める'});
    await start.tap();
    await page.getByRole('alert').getByText(/本人確認が完了していません/).waitFor();
    assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('test-only-remote-recovery-state')!).revision),0);
    await page.setViewportSize({width:390,height:844});
    await start.tap();
    await page.getByText(/準備ができました/).waitFor({timeout:25000});
    await page.reload();
    await page.getByText('この端末でチャットできます').waitFor();
    assert.equal(await start.count(),0);
    assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('test-only-remote-recovery-state')!).revision),1);
  } finally { await browser.close(); }
});

if (!selected || selected==='chromium') test('password-only user can restart after retry without Google', {timeout:30000}, async()=>{
  const browser=await chromium.launch({executablePath:process.env.COVO_CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(10000);
    await page.goto(browserTestUrl);
    await page.evaluate(async()=>{
      const path='/tests/browser/generatedLifecycleFixture.ts';
      await (await import(/* @vite-ignore */ path)).newRecoveryFixture();
      const key='test-only-remote-recovery-state';
      sessionStorage.setItem(key,JSON.stringify({...JSON.parse(sessionStorage.getItem(key)!),backup:null}));
    });
    await page.goto(browserTestUrl+'?restore&password');
    await page.getByText('以前の端末がどれも使えない',{exact:true}).click();
    await page.getByRole('button',{name:'すべての端末を使えなくなった'}).click();
    const password=page.getByLabel('本人確認用のログインパスワード');
    const submit=page.getByRole('button',{name:'本人確認して新しく始める',exact:true});
    await password.fill('wrong');
    await submit.click();
    await page.getByRole('alert').getByText(/ログイン用のパスワード/).waitFor();
    assert.equal(await password.inputValue(),'');
    await password.fill('example test only');
    await submit.click();
    await page.getByText('この端末でチャットできます').waitFor();
    assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('test-only-remote-recovery-state')!).revision),1);
  } finally {await browser.close();}
});

if(!selected || selected==='chromium' || selected==='webkit') test('offline main: password and backup add a second device despite a dropped response', {timeout:45000},async()=>{
  const browser=selected==='webkit'?await webkit.launch():await chromium.launch({executablePath:process.env.COVO_CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.goto(browserTestUrl);
    const code=await page.evaluate(async()=>{
      const path='/tests/browser/generatedLifecycleFixture.ts';
      return (await import(path)).newRecoveryFixture();
    });
    await page.goto(browserTestUrl+'?login&password');
    await page.getByRole('button',{name:'使わなくなった端末を引き継ぐ',exact:true}).waitFor();
    await page.getByText('回復コード・パスフレーズで追加').click();
    await page.getByLabel('本人確認用のログインパスワード').fill('example test only');
    if(selected==='webkit'){
      await page.getByLabel('復旧方法').selectOption('passphrase');
      await page.getByLabel('以前の復旧用パスフレーズ').fill('a separate fixture recovery passphrase');
    } else await page.getByLabel('回復コード',{exact:true}).fill(code);
    await page.getByText('本人確認して追加').click();
    await page.getByText('確認完了').waitFor();
    await page.reload();
    await page.getByText('確認完了').waitFor();
    assert.equal(await page.evaluate(()=>{
      const state=JSON.parse(sessionStorage.getItem('test-only-remote-recovery-state')!);
      return !state.devices[state.activeDeviceId].revoked && Object.keys(state.devices).length===2 && state.revision===1;
    }),true);
    await page.evaluate(()=>{
      const key='test-only-remote-recovery-state';
      const state=JSON.parse(sessionStorage.getItem(key)!);
      for(const id in state.devices) if(id!==state.activeDeviceId) state.devices[id].revoked=true;
      sessionStorage.setItem(key,JSON.stringify(state));
    });
    await page.reload();
    await page.getByRole('alert').filter({hasText:'登録は無効'}).waitFor();
    assert.equal(await page.getByText('確認完了').count(),0);
    await page.getByText('回復コード・パスフレーズで追加').click();
    await page.getByLabel('本人確認用のログインパスワード').fill('example test only');
    if(selected==='webkit'){
      await page.getByLabel('復旧方法').selectOption('passphrase');
      await page.getByLabel('以前の復旧用パスフレーズ').fill('a separate fixture recovery passphrase');
    } else await page.getByLabel('回復コード',{exact:true}).fill(code);
    await page.getByText('本人確認して追加').click();
    await page.getByText('確認完了').waitFor();
    await page.reload();
    await page.getByText('確認完了').waitFor();
    assert.deepEqual(await page.evaluate(()=>{
      const state=JSON.parse(sessionStorage.getItem('test-only-remote-recovery-state')!);
      return [state.revision, Object.values(state.devices).filter((entry)=>!(entry as {revoked:boolean}).revoked).length];
    }),[2,2]);
    if (selected === 'webkit') return;
    const prior = await page.evaluate(async()=>{
      const state=JSON.parse(sessionStorage.getItem('test-only-remote-recovery-state')!);
      const fixturePath='/tests/browser/generatedLifecycleFixture.ts';
      const storePath='/src/crypto/deviceStore.ts';
      const {managedUser,vaultNamespace}=await import(/* @vite-ignore */ fixturePath);
      const store=(await import(/* @vite-ignore */ storePath)).openDeviceVaultStore(vaultNamespace);
      const local=await store.read(managedUser.uid);
      await store.remove(managedUser.uid);
      return {primary:state.activeDeviceId,removed:local.publicKeys.deviceId,backup:state.backup.id};
    });
    await page.reload();
    await page.getByRole('button',{name:'使わなくなった端末を引き継ぐ'}).click();
    assert.equal(await page.getByRole('radio').count(),2);
    assert.equal(await page.getByRole('radio',{checked:true}).count(),0);
    await page.getByRole('radio',{name:new RegExp(prior.removed)}).check();
    await page.getByRole('button',{name:'次へ',exact:true}).click();
    await page.getByLabel('本人確認用のログインパスワード').fill('example test only');
    await page.getByLabel('回復コード',{exact:true}).fill(code);
    await page.getByRole('button',{name:'本人確認して引き継ぐ'}).click();
    await page.getByText('確認完了').waitFor();
    assert.deepEqual(await page.evaluate(({removed})=>{
      const state=JSON.parse(sessionStorage.getItem('test-only-remote-recovery-state')!);
      return [state.revision, state.activeDeviceId, state.devices[state.activeDeviceId].revoked,
        state.devices[removed].revoked, state.backup.id];
    },prior),[3,prior.primary,false,true,prior.backup]);
  } finally {await browser.close();}
});
