import { sharedSources } from '../../shared-sources.mjs';
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { defaultServiceStatus } from '../../../../src/types/serviceOperations';
import type { driver } from './groupFixture';
import { encodeSecureMessageAction } from '../../../../src/utils/secureMessageActions';
import type { dmInboxQa } from './dmInboxFixture';

declare global { interface Window { groupQA: typeof driver; dmInboxQa: typeof dmInboxQa } }

const fixture = '/tests/browser/groupFixture.ts';
let server: ViteDevServer;
let cacheDir: string | undefined;
let browser: Browser;
let url: string;

before(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'covo-browser-test-'));
  server = await createServer({
    configFile: false,
    cacheDir,
    logLevel: 'error',
    optimizeDeps: { entries: ['tests/browser/groupFixture.html'] },
    plugins: [sharedSources(), tailwindcss(), {
      name: 'controlled-group-network',
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.url !== '/test-platform/session' && request.url !== '/test-platform/session/resume') return next();
          response.statusCode = request.headers.authorization === 'Bearer dm-test-token' ? 204 : 401;
          response.end();
        });
      },
      enforce: 'pre',
      transform(code, id) {
        if(id.endsWith('/src/components/LoginMethods.tsx'))return code.replace("from 'firebase/auth'","from '"+fixture+"'");
        if (id.replace(/\\/g, '/').endsWith('/src/authClient.ts')) {
          return "import { initializeApp } from 'firebase/app'; import { auth as fixtureAuth } from '" + fixture + "'; "
            + "export const auth = Object.assign(fixtureAuth, { app: initializeApp({ projectId: 'demo-covo-browser', apiKey: 'fixture' }) }); export const googleProvider = {}; export async function sendCovoVerificationEmail() {}";
        }
        // The fixture supplies its own identities. Avoid the real auth popup
        // resolver's hidden iframe and network timeout under the simulated clock.
        if (id.replace(/\\/g, '/').endsWith('/src/firebase.ts')) {
          return code.replace('getAuth, GoogleAuthProvider', 'initializeAuth, inMemoryPersistence, GoogleAuthProvider')
            .replace('getAuth(app)', 'initializeAuth(app, { persistence: inMemoryPersistence })');
        }
        if (id.replace(/\\/g, '/').endsWith('/src/services/serviceStatusClient.ts')) {
          return `export async function loadServiceNotice() {
            const response = await fetch('/notice-fixture');
            if (response.ok) return response.json();
          }`;
        }
        if (id.replace(/\\/g, '/').endsWith('/src/services/dmAttachmentClient.ts')) {
          return code.replace("import { auth } from '../firebase';", "import { groupUser } from '" + fixture + "'; import { dmUser } from '/tests/browser/dmInboxFixture.ts'; const auth = { currentUser: new URLSearchParams(location.search).has('dmSync') ? dmUser : groupUser };")
            .replace("from './deviceLifecycleClient';", "from '" + fixture + "';")
            .replace('import.meta.env.VITE_COVO_DM_ATTACHMENTS', "'1'");
        }
        if (id.replace(/\\/g, '/').endsWith('/src/services/pushService.ts')) {
          return code.replaceAll('import.meta.env.VITE_COVO_SECURITY_API_URL', JSON.stringify('/test-platform')).replace(/from '(?:\.\.\/firebase|\.\/deviceLifecycleClient)';/g, "from '" + fixture + "';");
        }
        if (id.replace(/\\/g, '/').endsWith('/src/components/SecureDm.tsx')) {
          return code.replace(/from '\.\.\/(?:firebase|crypto\/(?:deviceKeys|deviceStore|olmDm)|services\/(?:deviceLifecycleClient|firestoreOlmDm))';/g,
            "from '/tests/browser/dmInboxFixture.ts';");
        }
        if (/\/src\/components\/(?:PlatformConsole|ChatLockPanel|RegistrationInvite|RegistrationKeyCheck|PublicContactCard|VerifyEmailPage)\.tsx$/.test(id.replace(/\\/g, '/'))) {
          return code.replace(/from '(?:firebase\/auth|\.\.\/(?:firebase|services\/(?:deviceLifecycleClient|serverAdminClient)))';/g,
            "from '" + fixture + "';");
        }
        if (id.replace(/\\/g, '/').endsWith('/src/services/securityApiClient.ts')) {
          return code.replace("import { auth } from '../firebase';",
            "import { auth as platformAuth } from '" + fixture + "'; import { auth as dmAuth } from '/tests/browser/dmInboxFixture.ts'; "
            + "const auth = new URLSearchParams(location.search).has('dmSync') ? dmAuth : platformAuth;")
            .replace("from './deviceLifecycleClient';", "from '" + fixture + "';");
        }
        if (id.replace(/\\/g, '/').match(/\/src\/services\/(?:platformControlClient|diagnosticsClient)\.ts$/)) {
          return code.replace(/from '(?:firebase\/auth|\.\.\/firebase|\.\/deviceLifecycleClient)';/g, "from '" + fixture + "';");
        }
        if (id.replace(/\\/g, '/').endsWith('/src/components/ServerSettingsModal.tsx')) {
          return code.replace(/from '\.\.\/(?:services\/(?:serverAdminClient|covoService)|firebase)';/g, "from '" + fixture + "';");
        }
        if (id.replace(/\\/g, '/').endsWith('/src/hooks/useRememberedDeviceUnlock.ts')) {
          return code.replace("'../crypto/deviceStore'", "'" + fixture + "'");
        }
        if (id.replace(/\\/g, '/').endsWith('/src/hooks/useReadReceipts.ts')) {
          return 'export function useReadReceipts() { return { observe() {}, readers: undefined }; }';
        }
        if (id.replace(/\\/g, '/').endsWith('/src/services/groupSignal.ts')) {
          return code.replace("'firebase/firestore'", "'" + fixture + "'");
        }
        if (!id.replace(/\\/g, '/').endsWith('/src/components/SecureGroupChat.tsx')) return;
        return code.replace('import { auth, firebaseConfig }', 'import { fixtureGroupAuth as auth, firebaseConfig }').replace(
          /from '(firebase\/firestore|\.\.\/(?:firebase|crypto\/(?:deviceKeys|deviceStore|mlsRoomClient)|services\/(?:deviceLifecycleClient|mlsTransport|serverAdminClient)))';/g,
          "from '" + fixture + "';",
        );
      },
    }],
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  url = 'http://127.0.0.1:' + (server.httpServer!.address() as AddressInfo).port + '/tests/browser/groupFixture.html';
  const engine = process.env.COVO_INTERACTION_BROWSER;
  browser = await (engine === 'webkit' ? webkit : engine === 'firefox' ? firefox : chromium).launch(
    engine === 'chrome' ? { channel: 'chrome' } : {},
  );
});
after(async () => {
  await browser?.close();
  await server?.close();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
});

async function open(page: Page, query = '') {
  await page.clock.install();
  await page.goto(url + query);
  await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
  await page.getByRole('button', { name: '鍵を開く', exact: true }).click();
  await page.clock.runFor(150);
  await page.getByText('同期テストの最初の投稿').waitFor();
  await page.waitForFunction(() => window.groupQA.counts().signal === 1, undefined, { timeout: 3000 });
}

test('last chat restores after reload from the existing lists and isolates accounts', async () => {
  const page = await browser.newPage();
  try {
    const fixtureUrl = url + '?lastChat';
    const location = page.getByTestId('location');
    const received = () => page.getByRole('button', { name: '会話一覧を受信' }).click();
    await page.goto(fixtureUrl);
    await received();
    await page.getByRole('button', { name: '雑談を開く' }).click();
    assert.equal(await location.textContent(), 'test-server/general');
    await page.reload();
    assert.equal(await location.textContent(), 'フレンド');
    await received();
    await page.getByTestId('restored').getByText('true').waitFor();
    assert.equal(await location.textContent(), 'test-server/general');
    await page.getByRole('button', { name: 'DMを開く' }).click();
    await page.reload();
    await received();
    assert.equal(await location.textContent(), 'フレンド');
    await page.getByRole('button', { name: 'ブロック一覧を受信' }).click();
    await page.getByTestId('restored').getByText('true').waitFor();
    assert.equal(await location.textContent(), 'dm-test');
    await page.reload();
    await received();
    await page.getByRole('button', { name: '相手をブロック済み' }).click();
    assert.equal(await location.textContent(), 'フレンド');
    await page.goto(fixtureUrl + '&account=other');
    await received();
    await page.getByRole('button', { name: 'ブロック一覧を受信' }).click();
    assert.equal(await location.textContent(), 'フレンド');
  } finally { await page.close(); }
});

for (const kind of ['group', 'DM'] as const) test(kind + ' encrypted local draft survives a fresh tab and clears after sending', async () => {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
  const draft = '途中の日本語🙂\n次の行';
  const group = kind === 'group';
  const label = group ? 'グループメッセージ' : 'メッセージ';
  const traffic = (page: Page) => page.evaluate(group => group
    ? window.groupQA.counts()
    : { subscribes: window.dmInboxQa.subscribes(), writes: window.dmInboxQa.writes() }, group);
  const unlock = async (page: Page, selectManually = false) => {
    await page.goto(url + '?lastChat&withComposer' + (group ? '' : '&dmSync&account=local'));
    await page.getByRole('button', { name: '会話一覧を受信' }).click();
    await page.getByRole('button', { name: 'ブロック一覧を受信' }).click();
    if (selectManually) await page.getByRole('button', { name: group ? '雑談を開く' : 'DMを開く' }).click();
    else {
      await page.getByTestId('restored').getByText('true').waitFor();
      assert.equal(await page.getByTestId('location').textContent(), group ? 'test-server/general' : 'local__peer');
    }
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: group ? '鍵を開く' : 'DM の鍵を開く', exact: true }).click();
    if (group) {
      await page.getByText('同期テストの最初の投稿').waitFor();
      await page.waitForFunction(() => window.groupQA.counts().signal === 1);
    }
    else {
      await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
      await page.evaluate(() => window.dmInboxQa.finish());
    }
    return page.getByRole('textbox', { name: label, exact: true });
  };
  const saved = (page: Page, expected: string) => page.evaluate(async ({ value, group }) => {
    const module = '/src/utils/localChatState.ts';
    const { localChatDraft } = await import(/* @vite-ignore */ module);
    const namespace = group ? 'demo-covo-ui-(default)' : 'demo-covo-dm-fixture-(default)';
    const room = group ? 'server/test-server/general' : 'dm/local__peer';
    const store = localChatDraft(namespace, group ? 'test-user' : 'local', room);
    if (await store.read() !== value) throw new Error('Draft write did not commit');
    if (await localChatDraft(namespace, 'other', room).read()) throw new Error('Draft leaked between accounts');
    if (await localChatDraft(namespace, group ? 'test-user' : 'local', room + '-other').read()) {
      throw new Error('Draft leaked between chats');
    }
  }, { value: expected, group });
  try {
    const first = await context.newPage();
    const input = await unlock(first, true);
    const baseline = await traffic(first);
    await input.fill(draft);
    await saved(first, draft);
    assert.deepEqual(await traffic(first), baseline);
    assert.equal(await first.evaluate(text => Object.values(localStorage).some(value => value.includes(text)), draft), false);
    if (browser.browserType().name() === 'chromium') {
      const cdp = await context.newCDPSession(first);
      const crashed = first.waitForEvent('crash');
      void cdp.send('Page.crash').catch(() => undefined);
      await crashed;
    }
    await first.close();
    const second = await context.newPage();
    await unlock(second);
    await second.waitForFunction((value) => document.querySelector('textarea')?.value === value, draft);
    assert.deepEqual(await traffic(second), baseline);
    const restored = await unlock(second);
    await second.waitForFunction((value) => document.querySelector('textarea')?.value === value, draft);
    assert.deepEqual(await traffic(second), baseline);
    await restored.fill(draft + ' 続き');
    await restored.press('Enter');
    await second.locator('article').filter({ hasText: '次の行 続き' }).waitFor();
    await saved(second, '');
    assert.equal(await (await unlock(second)).inputValue(), '');
  } finally { await context.close(); }
});

for (const kind of ['group', 'DM'] as const) test(kind + ' attachment picker uploads first and sends the text as a reply', async () => {
  const isTouch = process.env.COVO_INTERACTION_BROWSER === 'webkit';
  const page = await browser.newPage({ viewport: isTouch ? { width: 820, height: 1180 } : { width: 1366, height: 900 },
    hasTouch: isTouch, reducedMotion: 'reduce' });
  try {
    const group = kind === 'group';
    const route = '**/test-platform/' + (group ? 'group-attachments/test-server/general' : 'attachments/local__peer');
    const fileId = crypto.randomUUID();
    const original = Buffer.from('preview contents');
    let ciphertext: Buffer | null = null;
    let uploads = 0, downloads = 0;
    await page.route(route, async (request) => {
      uploads++;
      assert.equal(request.request().headers().authorization, group ? 'Bearer device-test-token' : 'Bearer dm-test-token');
      ciphertext = request.request().postDataBuffer();
      assert.equal(ciphertext?.length, original.length + 16);
      assert.notEqual(ciphertext?.includes(original), true);
      await request.fulfill({ status: 201, json: { id: fileId, expiresAt: Date.now() + 259_200_000 } });
    });
    await page.route(route + '/' + fileId, async (request) => {
      downloads++;
      await request.fulfill({ contentType: 'application/octet-stream', body: ciphertext! });
    });
    if (group) await open(page);
    else {
      await page.goto(url + '?dmSync');
      await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
      await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
      await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
      await page.evaluate(() => window.dmInboxQa.finish());
    }
    const draft = page.getByRole('textbox', { name: group ? 'グループメッセージ' : 'メッセージ', exact: true });
    await draft.fill('下書きは後で送る');
    const pick = page.getByRole('button', { name: 'ファイルを添付' });
    await page.locator('input[type=file]').setInputFiles({ name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) });
    await page.getByRole('alert').getByText('空のファイルや48 MiBを超えるファイルは添付できません。').waitFor();
    assert.equal(uploads, 0);
    const chooser = page.waitForEvent('filechooser');
    if (isTouch) await pick.tap();
    else await pick.click();
    await (await chooser).setFiles({ name: 'memo.txt', mimeType: 'text/plain', buffer: original });
    assert.equal(uploads, 0);
    await page.getByRole('button', { name: group ? 'グループメッセージを送信' : '暗号化して送信', exact: true }).click();
    const preview = page.getByRole('button', { name: 'memo.txt をプレビュー' });
    await preview.waitFor();
    const reply = page.locator('article').filter({ hasText: '下書きは後で送る' });
    await reply.waitFor();
    await reply.getByRole('button', { name: /memo.txt/ }).waitFor();
    assert.equal(await draft.inputValue(), '');
    assert.equal(await page.getByText('COVO-FILE', { exact: false }).count(), 0);
    assert.equal(uploads, 1);
    assert.equal(downloads, 0);
    await preview.click();
    await page.getByRole('dialog').getByText('preview contents', { exact: true }).waitFor();
    assert.equal(downloads, 1);
    await page.getByRole('button', { name: 'プレビューを閉じる' }).click();
    await preview.click();
    await page.getByRole('dialog').getByText('preview contents', { exact: true }).waitFor();
    assert.equal(downloads, 1);
    await page.getByRole('button', { name: 'プレビューを閉じる' }).click();
    if (group) {
      await page.getByRole('button', { name: '投稿制限切替' }).click();
      assert.equal(await pick.isDisabled(), true);
    }
    assert.equal(uploads, 1);
  } finally { await page.close(); }
});

test('attachment albums keep five picks, render visible photos and delete stored files', async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' });
  const storage = new Map<string, Buffer>();
  const readsByFile = new Map<string, number>();
  const requests = { put: 0, get: 0, delete: 0 };
  try {
    await page.route('**/test-platform/group-attachments/test-server/general**', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        requests.put++;
        const id = crypto.randomUUID();
        storage.set(id, request.postDataBuffer()!);
        await route.fulfill({ status: 201, json: { id, erasable: true, expiresAt: Date.now() + 259_200_000 } });
      } else {
        const id = request.url().split('/').at(-1)!;
        if (request.method() === 'DELETE') {
          requests.delete++;
          storage.delete(id);
          await route.fulfill({ status: 204 });
        } else {
          requests.get++;
          readsByFile.set(id, (readsByFile.get(id) ?? 0) + 1);
          const body = storage.get(id);
          await route.fulfill(body ? { body, contentType: 'application/octet-stream' } : { status: 404 });
        }
      }
    });
    await open(page);
    const bytes = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 32; canvas.height = 24;
      return Array.from(atob(canvas.toDataURL().split(',')[1]), letter => letter.charCodeAt(0));
    }));
    const files = [1, 2, 3].map(index => ({ name: `photo-${index}.png`, mimeType: 'image/png', buffer: bytes }));
    await page.locator('input[type=file]').setInputFiles([
      ...files,
      { name: 'voice.wav', mimeType: 'audio/wav', buffer: Buffer.from('audio') },
      { name: 'memo.txt', mimeType: 'text/plain', buffer: Buffer.from('text') },
      { name: 'extra.txt', mimeType: 'text/plain', buffer: Buffer.from('sixth') },
    ]);
    const panel = page.getByRole('region', {name: '送信する添付ファイル'});
    assert.equal(await panel.locator('.covo-draft-attachment').count(), 5);
    assert.equal(await page.getByRole('button', {name:'ファイルを添付'}).isDisabled(), true);
    await panel.getByRole('button', {name:'photo-1.png を送信前にプレビュー'}).click();
    await page.getByRole('dialog').getByRole('img', {name: 'photo-1.png'}).waitFor();
    assert.deepEqual(requests, { put:0, get:0, delete:0 });
    await page.getByRole('button', {name:'プレビューを閉じる'}).click();
    await panel.getByRole('button',{name:'添付の画質'}).click();
    await panel.getByRole('button',{name:'オリジナル'}).click();
    await page.getByRole('button', {name:'グループメッセージを送信'}).click();
    const album = page.locator('article').filter({ hasText:'photo-1.png' });
    const image = album.getByRole('button', {name:'photo-1.png をプレビュー'});
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('[aria-label="photo-1.png をプレビュー"]')?.hasAttribute('data-ready'));
    assert.equal(await album.locator('.covo-inline-image').count(), 3);
    assert.equal(await album.getByText('voice.wav').count(), 0);
    assert.equal(requests.put, 5);
    // Upload order need not match display order. Cached previews need no network read.
    const checkReads = () => {
      for (const [id,count] of readsByFile) {
        assert.ok(storage.has(id));
        assert.equal(count,1);
      }
    };
    checkReads();
    const before = requests.get;
    await image.click();
    const dialog = page.getByRole('dialog');
    const zoom = dialog.locator('.covo-image-zoom');
    await zoom.waitFor();
    await zoom.locator('img').evaluate(el => (el as HTMLImageElement).decode());
    await zoom.locator('img').dblclick();
    await page.clock.runFor(250);
    await dialog.getByRole('button', { name: '拡大率をリセット' }).filter({hasText:'225%'}).waitFor({timeout:2000});
    await zoom.hover();
    await page.mouse.wheel(0, -250);
    await page.waitForFunction(() => Number.parseInt(document.querySelector('[aria-label="拡大率をリセット"]')?.textContent ?? '') > 225);
    assert.equal(requests.get, before);
    await dialog.getByRole('button', {name:'プレビューを閉じる'}).click();
    await page.getByRole('button', {name:'会話を閉じる'}).click();
    await page.getByRole('button', {name:'会話を開く'}).click();
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', {name:'鍵を開く', exact:true}).click();
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('[aria-label="photo-1.png をプレビュー"]')?.hasAttribute('data-ready'));
    checkReads();
    const afterReopen = requests.get;
    await image.click();
    await dialog.getByRole('img', {name:'photo-1.png'}).waitFor();
    assert.equal(requests.get, afterReopen);
    await dialog.getByRole('button', {name:'プレビューを閉じる'}).click();
    await album.press('Shift+F10');
    await page.getByRole('button', {name:'添付ファイルを削除', exact:true}).click();
    const removed = page.waitForResponse(response => response.request().method() === 'DELETE' && requests.delete === 3);
    await page.getByRole('dialog').getByRole('button', {name:'削除する'}).click();
    await removed;
    await album.waitFor({state:'detached'});
    assert.equal(requests.delete, 3);
    assert.equal(storage.size, 2);
  } finally { await page.close(); }
});

test('a 48 MiB attachment transfers as two KV values and downloads intact', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    const outcome = await page.evaluate(async () => {
      const service = '/src/services/dmAttachmentClient.ts';
      const fixtures = '/tests/browser/groupFixture.ts';
      const { groupAttachmentClient } = await import(/* @vite-ignore */ service);
      const { groupUser, openActiveDmConnection } = await import(/* @vite-ignore */ fixtures);
      const { deviceUser } = await openActiveDmConnection();
      const boundary = 25 * 1024 * 1024 - 16;
      const size = 48 * 1024 * 1024;
      const uploaded: number[] = [], downloaded: string[] = [], values = new Map<string, ArrayBuffer>();
      let failedTail = false;
      const original = window.fetch;
      window.fetch = async (input, init) => {
        if (!String(input).startsWith('/test-platform/group-attachments/')) return original(input, init);
        if (init?.method === 'POST' && init.body instanceof ArrayBuffer) {
          if (init.body.byteLength < 25 * 1024 * 1024 && !failedTail) {
            failedTail = true;
            return new Response(null, {status:503});
          }
          const id = crypto.randomUUID();
          uploaded.push(init.body.byteLength);
          values.set(id, init.body);
          return Response.json({id, erasable:true, expiresAt:Date.now()+10000},{status:201});
        }
        const id = String(input).split('/').at(-1)!;
        if (init?.method === 'DELETE') { values.delete(id); return new Response(null, {status:204}); }
        downloaded.push(id);
        return new Response(values.get(id));
      };
      try {
        const raw = new Uint8Array(size);
        raw[0] = 23; raw[boundary - 1] = 70; raw[boundary] = 101; raw[size - 1] = 42;
        const api = groupAttachmentClient(groupUser, deviceUser, 'test-server', 'general');
        const signal = new AbortController().signal;
        const file = new File([raw], 'large.bin');
        try { await api.uploadFile(file, signal); } catch (error) {
          if (!(error instanceof Error) || !('status' in error) || error.status !== 503) throw error;
        }
        if (!failedTail) throw new Error('Expected a failed tail upload');
        const descriptor = await api.uploadFile(file, signal);
        const result = new Uint8Array(await api.download(descriptor, signal));
        await api.remove(descriptor, signal);
        return { uploaded, downloads:downloaded.length, remaining:values.size, size:result.length,
          markers:[result[0],result[boundary-1],result[boundary],result[size-1]] };
      } finally { window.fetch = original; }
    });
    assert.deepEqual(outcome, { uploaded: [25 * 1024 * 1024, 23 * 1024 * 1024 + 32],
      downloads: 2, remaining: 0, size: 48 * 1024 * 1024, markers: [23,70,101,42] });
  } finally { await page.close(); }
});

test('attachment image zoom supports touch double-tap and pinch', async () => {
  const page = await browser.newPage({viewport:{width:820,height:1180},hasTouch:true,reducedMotion:'reduce'});
  try {
    await page.goto(url + '?preview');
    await page.getByRole('button', {name:'sample.png をプレビュー'}).tap();
    const view = page.getByRole('dialog').locator('.covo-image-zoom');
    const reset = page.getByRole('button', {name:'拡大率をリセット'});
    await view.locator('img').evaluate(el => (el as HTMLImageElement).decode());
    await view.tap();
    await view.tap();
    await reset.filter({hasText:'225%'}).waitFor({timeout:2000});
    await view.tap();
    await view.tap();
    await reset.filter({hasText:'100%'}).waitFor({timeout:2000});
    if (browser.browserType().name() !== 'chromium') return;
    const box = (await view.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const points = (gap: number) => [{x:x-gap,y,id:1}, {x:x+gap,y,id:2}];
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:points(25)});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:points(60)});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
    assert.ok(Number.parseInt((await reset.textContent())!) > 150);
  } finally { await page.close(); }
});

test('portrait image fits fully at 100 percent and zoom uses a short transition', async () => {
  const page = await browser.newPage({ viewport:{width:390,height:730}, reducedMotion:'no-preference' });
  try {
    await page.goto(url + '?preview');
    await page.getByRole('button',{name:'portrait.png をプレビュー'}).click();
    const image = page.getByRole('dialog').getByRole('img',{name:'portrait.png'});
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalHeight === 1500);
    for (const viewport of [{width:390,height:730},{width:820,height:600}]) {
      await page.setViewportSize(viewport);
      const bounds = await image.boundingBox();
      assert.ok(bounds && bounds.y >= 0 && bounds.x >= 0 && bounds.y + bounds.height <= viewport.height);
      // The image element fills the viewer. Its bitmap is fitted inside that box.
      assert.deepEqual(await image.evaluate(el => {
        const img = el as HTMLImageElement;
        return [getComputedStyle(img).objectFit, img.naturalWidth, img.naturalHeight];
      }), ['contain',420,1500]);
    }
    await image.dblclick();
    await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector('dialog img')!).transitionDuration) > 0);
    assert.equal(await page.getByRole('button',{name:'拡大率をリセット'}).textContent(),'225%');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await image.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  } finally { await page.close(); }
});

test('inline photo resumes after hiding during transfer and is cleared on revocation', async () => {
  const page = await browser.newPage({viewport:{width:800,height:900},reducedMotion:'reduce'});
  try {
    await open(page);
    const prepared = await page.evaluate(async () => {
      const mod = '/src/crypto/dmAttachment.ts';
      const {encryptAttachment,serializeAttachment} = await import(/* @vite-ignore */ mod);
      const canvas = document.createElement('canvas');
      canvas.width = 32; canvas.height = 48;
      const photo = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), character=>character.charCodeAt(0));
      const {ciphertext,metadata} = await encryptAttachment('mls/test-server/general',new File([photo],'resume.png'));
      const id = crypto.randomUUID();
      return {id,ciphertext:[...new Uint8Array(ciphertext)],post:serializeAttachment({...metadata,id,expiresAt:Date.now()+180_000})};
    });
    let gets = 0;
    let firstArrived!: () => void, unblockFirst!: () => void;
    const started = new Promise<void>(resolve => { firstArrived = resolve; });
    const hold = new Promise<void>(resolve => { unblockFirst = resolve; });
    await page.route('**/test-platform/group-attachments/test-server/general/' + prepared.id, async route => {
      gets++;
      if (gets === 1) { firstArrived(); await hold; }
      await route.fulfill({body:Buffer.from(prepared.ciphertext),contentType:'application/octet-stream'}).catch(()=>undefined);
    });
    await page.evaluate(post=>window.groupQA.append(post), prepared.post);
    await page.clock.runFor(150);
    const photo = page.getByRole('button',{name:'resume.png をプレビュー'});
    await photo.scrollIntoViewIfNeeded();
    await started;
    await page.evaluate(()=>window.groupQA.hide(true));
    assert.equal(await photo.locator('img').count(),0);
    const hiddenReads = gets;
    await page.clock.runFor(2000);
    assert.equal(gets,hiddenReads);
    unblockFirst();
    await page.evaluate(()=>{
      Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
      window.groupQA.hide(false);
    });
    await page.clock.runFor(250);
    assert.equal(gets,hiddenReads);
    await page.evaluate(()=>{
      Object.defineProperty(navigator,'onLine',{configurable:true,value:true});
      window.dispatchEvent(new Event('online'));
    });
    await page.clock.runFor(250);
    await page.waitForFunction(()=>document.querySelector('[aria-label="resume.png をプレビュー"]')?.hasAttribute('data-ready'));
    assert.equal(gets,2);
    await photo.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('img',{name:'resume.png'}).waitFor();
    assert.equal(gets,2);
    // Simulate BFCache lifecycle without changing viewport intersection.
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
    await dialog.waitFor({state:'detached'});
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await page.waitForFunction(()=>document.querySelector('[aria-label="resume.png をプレビュー"]')?.hasAttribute('data-ready'));
    assert.equal(gets,3);
    await photo.click();
    await dialog.getByRole('img',{name:'resume.png'}).waitFor();
    await page.clock.runFor(15_500);
    await page.evaluate(()=>window.groupQA.revoke());
    await page.clock.runFor(150);
    await photo.waitFor({state:'detached'});
    await dialog.waitFor({state:'detached'});
    assert.equal(gets,3);
    const stillCached = await page.evaluate(async sample=>{
      const fixture = '/tests/browser/groupFixtureApp.tsx';
      return (await import(/* @vite-ignore */ fixture)).hasGroupPreview(sample) as Promise<boolean>;
    }, prepared.post);
    assert.equal(stillCached,false);
  } finally { await page.close(); }
});


test('alternating DM and server keeps both visible photo downloads in the same tab', async () => {
  const page = await browser.newPage({viewport:{width:900,height:1100},reducedMotion:'reduce'});
  const gets = {group:0, dm:0};
  try {
    await page.goto(url + '?lastChat&withComposer&dmSync&account=local&sameChatAccount');
    await page.getByRole('button',{name:'会話一覧を受信'}).click();
    await page.getByRole('button',{name:'ブロック一覧を受信'}).click();
    const samples = await page.evaluate(async () => {
      const cryptoModule = '/src/crypto/dmAttachment.ts';
      const {encryptAttachment,serializeAttachment} = await import(/* @vite-ignore */ cryptoModule);
      const canvas = document.createElement('canvas');
      canvas.width = 32; canvas.height = 48;
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), letter => letter.charCodeAt(0));
      return Promise.all([['group','mls/test-server/general','group-attachments/test-server/general'],
        ['dm','local__peer','attachments/local__peer']].map(async ([kind, scope, endpoint]) => {
        const {ciphertext,metadata} = await encryptAttachment(scope,new File([bytes],kind+'.png'));
        const id = crypto.randomUUID();
        return {kind:kind as 'group'|'dm',endpoint:endpoint+'/'+id,bytes:[...new Uint8Array(ciphertext)],
          message:serializeAttachment({...metadata,id,expiresAt:Date.now()+180_000})};
      }));
    });
    for (const sample of samples) await page.route('**/test-platform/'+sample.endpoint,async route=>{
      gets[sample.kind]++;
      await route.fulfill({body:Buffer.from(sample.bytes),contentType:'application/octet-stream'});
    });
    for (const first of [true,false]) {
      await page.getByRole('button',{name:'雑談を開く'}).click();
      await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
      await page.getByRole('button',{name:'鍵を開く',exact:true}).click();
      await page.getByText('同期テストの最初の投稿').waitFor();
      await page.waitForFunction(()=>window.groupQA.counts().signal === 1);
      if (first) await page.evaluate(message=>window.groupQA.append(message),samples[0].message);
      await page.getByRole('button',{name:'group.png をプレビュー'}).scrollIntoViewIfNeeded({timeout:4000});
      await page.locator('[aria-label="group.png をプレビュー"][data-ready]').waitFor({timeout:4000});
      await page.getByRole('button',{name:'DMを開く'}).click();
      await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
      await page.getByRole('button',{name:'DM の鍵を開く',exact:true}).click();
      await page.waitForFunction(expected=>window.dmInboxQa.subscribes() === expected,first ? 1 : 2);
      if (first) await page.evaluate(message=>window.dmInboxQa.appendAttachment(message),samples[1].message);
      else await page.evaluate(()=>window.dmInboxQa.sync());
      await page.getByRole('button',{name:'dm.png をプレビュー'}).scrollIntoViewIfNeeded({timeout:4000});
      await page.locator('[aria-label="dm.png をプレビュー"][data-ready]').waitFor({timeout:4000});
      assert.deepEqual(gets,{group:1,dm:1});
    }
  } finally { await page.close(); }
});

test('channel keys reuse a checked derivation without accepting a different passphrase', async (t) => {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    const stats = await page.evaluate(async () => {
      const module = '/tests/browser/groupFixture.ts';
      return (await import(/* @vite-ignore */ module)).measureWarmRoomKey() as Promise<{
        cold:number; warm:number; cleared:number; beforeWrong:number; imports:number; wrongRejected:boolean;
      }>;
    });
    assert.equal(stats.beforeWrong, 1);
    assert.equal(stats.imports, 3);
    assert.equal(stats.wrongRejected, true);
    t.diagnostic(JSON.stringify(stats));
  } finally { await page.close(); }
});

for (const group of [true, false]) test((group ? 'group' : 'DM') + ' queues five 48 MiB files as one compatible album', { timeout: 55_000 }, async () => {
  const page = await browser.newPage({viewport:{width:820,height:1180},hasTouch:true});
  try {
    if (group) await open(page);
    else {
      await page.goto(url + '?dmSync');
      await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
      await page.getByRole('button', {name:'DM の鍵を開く'}).click();
      await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
      await page.evaluate(() => window.dmInboxQa.finish());
    }
    await page.evaluate(() => {
      const counts: number[] = [];
      Object.assign(window, { batchQaUploads: counts });
      const fetchOriginal = window.fetch;
      window.fetch = async (input, init) => {
        if (!String(input).startsWith('/test-platform/') || init?.method !== 'POST' || !(init.body instanceof ArrayBuffer)) {
          return fetchOriginal(input, init);
        }
        counts.push(init.body.byteLength);
        return Response.json({id:crypto.randomUUID(),erasable:true,expiresAt:Date.now()+259_200_000},{status:201});
      };
      const binary = new Blob([new Uint8Array(48 * 1024 * 1024)]);
      const selected = new DataTransfer();
      for (let i=1;i<=5;i++) selected.items.add(new File([binary], `sample-${i}.bin`));
      const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
      input.files = selected.files;
      input.dispatchEvent(new Event('change', {bubbles:true}));
    });
    const draft = page.getByRole('region', {name:'送信する添付ファイル'});
    assert.equal(await draft.locator('.covo-draft-attachment').count(), 5);
    await page.getByRole('button', {name:group?'グループメッセージを送信':'暗号化して送信',exact:true}).click();
    const album = page.locator('article').filter({hasText:'sample-1.bin'});
    await album.getByText('sample-5.bin', {exact:true}).waitFor();
    assert.equal(await album.locator('.covo-attachment-album').count(), 1);
    const sizes = await page.evaluate(() => (window as unknown as {batchQaUploads:number[]}).batchQaUploads);
    assert.equal(sizes.length, 11);
    assert.equal(sizes.filter(size => size === 25 * 1024 * 1024).length, 5);
    assert.equal(sizes.filter(size => size === 23 * 1024 * 1024 + 32).length, 5);
    assert.ok(sizes.at(-1)! < 1024);
  } finally { await page.close(); }
});

test('device activation wakes a waiting chat once and leaves an open chat alone', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    await page.getByLabel('端末用パスフレーズ').waitFor();
    await page.evaluate(() => window.groupQA.trustBrowser());
    const activate = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('covo-device-enrolled',{detail:true})));
    await activate();
    await page.getByText('同期テストの最初の投稿').waitFor({ timeout: 5000 });
    const reads = await page.evaluate(() => window.groupQA.counts());
    await activate();
    await page.waitForTimeout(200);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, reads.reads);
  } finally { await page.close(); }
});

test('legacy DM remembers the device only after opting in', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.goto(url + '?dmSync');
    const optIn = page.getByRole('checkbox', { name: /次回から/ });
    assert.equal(await optIn.isChecked(), false);
    await optIn.tap();
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).tap();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.reload();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1, undefined, { timeout: 5000 });
    assert.equal(await page.getByLabel('端末用パスフレーズ').count(), 0);
  } finally { await page.close(); }
});

test('retained DM pin jumps beyond 200 events and disappears on withdrawal', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(() => window.dmInboxQa.pinnedHistory(false));
    const pins = page.getByRole('button', { name: 'ピン留め一覧' });
    await pins.click();
    await page.getByRole('region', { name: 'ピン留め済みのメッセージ' }).getByRole('button', { name: /取り消し前の本文/ }).click();
    await page.locator('article:focus').getByText('取り消し前の本文').waitFor({timeout:4000});
    await pins.click();
    await page.evaluate(() => window.dmInboxQa.pinnedHistory(true));
    await page.getByText('表示できるピン留めはありません。').waitFor({timeout:4000});
    assert.equal(await page.getByText('取り消し前の本文').count(), 0);
    assert.equal(await page.evaluate(() => window.dmInboxQa.subscribes()), 1);
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 0);
  } finally { await page.close(); }
});

test('timeline DM search includes unmounted rows and discards withdrawn results', async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 740 } });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(() => window.dmInboxQa.history(140));
    await page.getByText('DMログ 139 番', { exact: true }).waitFor({timeout:4000});
    assert.equal(await page.getByText('DMログ 1 番', { exact: true }).count(), 0);
    await page.getByRole('button', { name: '復号済みメッセージを検索' }).click();
    const search = page.getByRole('textbox', { name: 'メッセージ本文を検索' });
    await search.fill('DMログ');
    const panel = page.getByRole('region', { name: 'メッセージ検索' });
    await panel.getByText('140件').waitFor({ timeout: 3000 });
    assert.equal(await panel.locator('li').count(), 21);
    await panel.locator('ul').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    assert.ok(await panel.locator('ul').evaluate((el) => el.scrollHeight > el.clientHeight));
    await panel.getByText('DMログ 100 番', { exact: true }).waitFor({ timeout: 3000 });
    await search.fill('ＤＭログ 1 番');
    await page.getByRole('region', { name: 'メッセージ検索' }).getByText('DMログ 1 番', {exact:true}).click({timeout:3000});
    await page.locator('article:focus').getByText('DMログ 1 番').waitFor({timeout:3000});
    await page.evaluate(() => window.dmInboxQa.showOriginal());
    await page.getByRole('button', { name: '復号済みメッセージを検索' }).click();
    await search.fill('取り消し前の本文');
    const results = page.getByRole('region', { name: 'メッセージ検索' });
    await results.getByText('1件').waitFor({timeout:3000});
    await page.evaluate(() => window.dmInboxQa.finish());
    await results.getByText('0件').waitFor({timeout:3000});
    assert.equal(await page.getByText('取り消し前の本文', { exact: true }).count(), 0);
  } finally { await page.close(); }
});

test('timeline opens at first unread, searches offscreen history and follows only at bottom', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 4000 });
    await click('会話を閉じる');
    await page.evaluate(() => {
      for (let i=1; i<=155; i++) window.groupQA.append('記録 No.' + i + ' 終' + (i%5 === 0 ? ' 長文'.repeat(35) : ''));
    });
    await click('会話を開く');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await click('鍵を開く');
    await page.addStyleTag({ content: '#root > div > button {display:none}' });
    await page.locator('main').evaluate((main) => main.parentElement?.classList.add('covo-conversation'));
    const marker = page.getByRole('separator', { name: '新規メッセージ' });
    await marker.waitFor({ timeout: 4500 });
    const list = page.locator('.covo-history');
    if (process.env.COVO_CHAT_SCREENSHOT) {
      await page.clock.runFor(400);
      await page.locator('main').screenshot({ path: process.env.COVO_CHAT_SCREENSHOT, animations: 'disabled' });
    }
    assert.ok((await marker.boundingBox())!.y - (await list.boundingBox())!.y < 40);
    assert.ok(await page.locator('[data-chat-row]').count() < 65);
    assert.equal(await page.getByText(/記録 No.155 /).count(), 0);
    await click('最新のメッセージへ');
    await page.getByText(/記録 No.155 /).waitFor({ timeout: 3000 });
    await click('復号済みメッセージを検索');
    await page.getByRole('textbox', { name: 'メッセージ本文を検索' }).fill('ＮＯ．２７ 終');
    await page.getByRole('region', { name: 'メッセージ検索' }).getByRole('button', { name: /記録 No.27 / }).click({timeout:3000});
    await page.locator('article:focus').getByText(/記録 No.27 /).waitFor({timeout:3000});
    const y = (await page.getByText(/記録 No.27 /).boundingBox())!.y;
    await page.evaluate(() => window.groupQA.append('読んでいる間の新着'));
    await page.clock.runFor(500);
    assert.ok(Math.abs((await page.getByText(/記録 No.27 /).boundingBox())!.y - y) < 3);
    await click('最新のメッセージへ');
    await page.clock.runFor(500);
    await page.getByText('読んでいる間の新着').waitFor({timeout:3000});
    await page.clock.runFor(500);
    assert.ok(await list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 3));
    for (let i=0; i<65; i++) {
      if (await list.evaluate(el => el.scrollTop < 1)) break;
      await list.evaluate(el => { el.scrollTop -= 550; });
      await page.clock.runFor(50);
    }
    await page.getByText('同期テストの最初の投稿').waitFor({timeout:3000});
    assert.ok(await page.locator('[data-chat-row]').count() < 65);
  } finally { await page.close(); }
});

test('quiet solo group stops routine reads, catches up when shown and clears decrypted history on revoke', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.clock.runFor(16_000);
    const initial = await page.evaluate(() => window.groupQA.counts());
    assert.equal(initial.device, 1);
    await page.clock.runFor(31_000);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, initial.reads);
    await page.evaluate(() => { window.groupQA.hide(true); window.groupQA.append('非表示中の新着'); });
    await page.clock.runFor(31_000);
    const hidden = await page.evaluate(() => window.groupQA.counts());
    assert.equal(hidden.reads, initial.reads);
    assert.equal(hidden.signal + hidden.device, 0);
    await page.evaluate(() => window.groupQA.hide(false));
    await page.clock.runFor(200);
    await page.getByText('非表示中の新着').waitFor();
    await page.clock.runFor(16_000);
    await page.getByRole('button', { name: '参加者一覧' }).click();
    await page.getByRole('button', { name: '復号済みメッセージを検索' }).click();
    await page.getByRole('textbox', { name: 'メッセージ本文を検索' }).fill('新着');
    const beforeRevoke = await page.evaluate(() => window.groupQA.counts());
    await page.evaluate(() => window.groupQA.revoke());
    await page.clock.runFor(300);
    await page.getByRole('alert').getByText('この端末からチャンネルにアクセスできません。').waitFor();
    assert.equal(await page.getByText('非表示中の新着').count(), 0);
    assert.equal(await page.getByRole('region', { name: 'メッセージ検索' }).count(), 0);
    assert.equal(await page.getByRole('complementary', { name: '参加者一覧' }).count(), 0);
    await page.getByRole('button', { name: '鍵を開く', exact: true }).waitFor();
    await page.waitForFunction(() => window.groupQA.counts().signal + window.groupQA.counts().device === 0, undefined, { timeout: 3000 });
    const rejected = await page.evaluate(() => window.groupQA.counts());
    assert.equal(rejected.reads, beforeRevoke.reads);
    await page.clock.runFor(31_000);
    assert.deepEqual(await page.evaluate(() => window.groupQA.counts()), rejected);
    assert.equal(rejected.closes, 1);
  } finally { await page.close(); }
});

test('quiet group returning to foreground bridges delayed peer subscription once', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.evaluate(() => window.groupQA.addPeer());
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.groupQA.signalStarts() >= 1);
    await page.evaluate(() => {
      window.groupQA.hide(true);
      window.groupQA.peerDelay = 600;
      window.groupQA.hide(false);
    });
    await page.clock.runFor(1500);
    const before = await page.evaluate(() => window.groupQA.counts().reads);
    await page.clock.runFor(32_000);
    assert.equal(await page.evaluate(() => window.groupQA.counts().reads), before + 1);
  } finally { await page.close(); }
});

test('quiet group sleeps for 30 minutes, handles restriction expiry and falls back when peer coverage drops', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.evaluate(() => window.groupQA.addPeer());
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.groupQA.signalStarts() >= 1, undefined, { timeout: 3000 });
    await page.clock.runFor(16_000);
    const before = await page.evaluate(() => window.groupQA.counts());
    assert.equal(await page.evaluate(() => window.groupQA.observerCount()), 3);
    await page.clock.runFor(1_800_000);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, before.reads);
    const input = page.getByRole('textbox', { name: 'グループメッセージ' });
    await page.evaluate(() => window.groupQA.repeatPeerSnapshot());
    await page.clock.runFor(500);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, before.reads);
    await page.evaluate(() => window.groupQA.restrictBriefly());
    await page.clock.runFor(300);
    await input.and(page.locator(':disabled')).waitFor({ timeout: 1500 });
    await page.clock.runFor(2200);
    await input.and(page.locator(':enabled')).waitFor({ timeout: 1500 });
    await page.evaluate(() => window.groupQA.peerCache(true));
    await page.clock.runFor(16_000);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, before.reads + 3);
    await page.evaluate(() => window.groupQA.peerCache(false));
    await page.clock.runFor(32_000);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, before.reads + 4);
    await page.evaluate(() => window.groupQA.changePeerDevice());
    await page.clock.runFor(300);
    await page.getByText('鍵を更新中', { exact: true }).waitFor();
    assert.equal(await input.isDisabled(), true);
    await page.evaluate(() => window.groupQA.hide(true));
    assert.equal(await page.evaluate(() => window.groupQA.observerCount()), 0);
  } finally { await page.close(); }
});

test('group observes membership beyond the first 50 without polling everyone', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.evaluate(() => { window.groupQA.outsideList(); window.groupQA.addPeer(); });
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.groupQA.memberObservers() === 1, undefined, { timeout: 3000 });
    await page.clock.runFor(1000);
    const before = await page.evaluate(() => window.groupQA.counts().reads);
    await page.clock.runFor(61_000);
    assert.equal(await page.evaluate(() => window.groupQA.counts().reads), before);
    await page.evaluate(() => window.groupQA.unseenPeerLeft());
    await page.clock.runFor(500);
    await page.getByText('鍵を更新中', { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await page.evaluate(() => window.groupQA.counts().reads), before + 1);
    await page.evaluate(() => window.groupQA.hide(true));
    assert.equal(await page.evaluate(() => window.groupQA.memberObservers()), 0);
  } finally { await page.close(); }
});

test('multiple members verify once while denied sends preserve the queued text', async () => {
  const page = await browser.newPage();
  try {
    await open(page);
    await page.evaluate(() => window.groupQA.addPeer());
    await page.clock.runFor(500);
    await page.waitForFunction(() => window.groupQA.signalStarts() >= 1, undefined, { timeout: 3000 });
    const before = await page.evaluate(() => window.groupQA.counts());
    await page.clock.runFor(16_000);
    assert.ok((await page.evaluate(() => window.groupQA.counts())).reads > before.reads);
    const composer = page.getByRole('textbox', { name: 'グループメッセージ' });
    await composer.fill('拒否後にも残る下書き');
    await page.evaluate(() => window.groupQA.denySend());
    await page.getByRole('button', { name: 'グループメッセージを送信' }).click();
    await page.clock.runFor(500);
    assert.equal(await composer.inputValue(), '');
    await page.locator('article').filter({ hasText: '拒否後にも残る下書き' }).getByText('送信待ち').waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 0);
    assert.equal(await composer.isDisabled(), true);
    const beforeOffline = await page.evaluate(() => window.groupQA.counts());
    await page.evaluate(() => { window.groupQA.offline(true); window.groupQA.append('再接続で届く投稿'); });
    await page.clock.runFor(60_000);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, beforeOffline.reads);
    await page.getByText('接続待ち', { exact: true }).waitFor();
    assert.equal(await page.getByText('再接続で届く投稿').count(), 0);
    await page.evaluate(() => window.groupQA.offline(false));
    await page.clock.runFor(500);
    await page.getByText('再接続で届く投稿').waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, beforeOffline.reads + 1);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).maxInFlight, 1);
  } finally { await page.close(); }
});

test('a sustained group outage backs off and an authoritative signal wakes the chat immediately', async () => {
  const page = await browser.newPage();
  try {
    await open(page);
    const before = await page.evaluate(() => window.groupQA.counts());
    await page.evaluate(() => { window.groupQA.interruptApiAndSignal(true); window.groupQA.append('通知復旧後の新着'); });
    await page.clock.runFor(60_000);
    const failures = (await page.evaluate(() => window.groupQA.counts())).reads - before.reads;
    assert.ok(failures >= 4 && failures <= 6, `Unexpected API attempts in 60 seconds: ${failures}`);
    await page.getByText('接続待ち', { exact: true }).waitFor();
    await page.evaluate(() => window.groupQA.interruptApiAndSignal(false));
    await page.clock.runFor(300);
    await page.getByText('通知復旧後の新着').waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, before.reads + failures + 1);
  } finally { await page.close(); }
});

test('a changed join timestamp wakes the group even when its member list contains the same IDs', async () => {
  const page = await browser.newPage();
  try {
    await open(page);
    await page.evaluate(() => window.groupQA.addPeer());
    await page.clock.runFor(500);
    const before = await page.evaluate(() => window.groupQA.counts());
    await page.evaluate(() => window.groupQA.replacePeerMembership());
    await page.clock.runFor(300);
    await page.getByText('鍵を更新中', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, before.reads + 1);
    assert.equal(await page.getByRole('textbox', { name: 'グループメッセージ' }).isDisabled(), true);
  } finally { await page.close(); }
});

test('a short visit skips the device subscription and a membership update refreshes without polling', async () => {
  const page = await browser.newPage();
  try {
    await open(page);
    await page.clock.runFor(1000);
    const initial = await page.evaluate(() => window.groupQA.counts());
    assert.equal(initial.reads, 1);
    assert.equal(initial.device, 0);
    await page.evaluate(() => window.groupQA.changePermissions());
    await page.waitForFunction(() => window.groupQA.counts().reads === 2, undefined, { timeout: 3000 });
    await page.clock.runFor(200);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, 2);
    await page.getByRole('textbox', { name: 'グループメッセージ' }).and(page.locator(':disabled')).waitFor({ timeout: 2000 });
    await page.evaluate(() => window.groupQA.hide(true));
    await page.clock.runFor(30_000);
    const hidden = await page.evaluate(() => window.groupQA.counts());
    assert.equal(hidden.reads, 2);
    assert.equal(hidden.signal + hidden.device, 0);
  } finally { await page.close(); }
});

test('sending while a sync is in flight keeps the click and closing the channel releases subscriptions', async () => {
  const page = await browser.newPage();
  try {
    await open(page);
    await page.evaluate(() => { window.groupQA.delayReads(500); window.groupQA.append('読み込み中の新着'); });
    await page.clock.runFor(30);
    const composer = page.getByRole('textbox', { name: 'グループメッセージ' });
    await composer.fill('同期中にも送れる');
    await composer.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 0);
    await composer.press('Enter');
    const provisional = page.locator('article').filter({ has: page.getByText('同期中にも送れる', { exact: true }) });
    await provisional.getByRole('status').getByText('送信中', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 0);
    await page.clock.runFor(1000);
    await page.getByText('同期中にも送れる', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
    assert.equal(await composer.inputValue(), '');
    assert.equal(await provisional.count(), 1);
    assert.equal(await provisional.getByRole('status').count(), 0);
    await page.evaluate(() => window.groupQA.append('離脱時に処理中'));
    await page.clock.runFor(20);
    await page.getByRole('button', { name: '会話を閉じる' }).click();
    await page.clock.runFor(1000);
    const retained = await page.evaluate(() => window.groupQA.counts());
    assert.equal(retained.signal, 1);
    assert.equal(retained.device, 0);
    await page.clock.runFor(1500);
    const closed = await page.evaluate(() => window.groupQA.counts());
    assert.equal(closed.signal + closed.device, 0);
    assert.equal(closed.closes, 1);
    await page.evaluate(() => window.groupQA.append('離脱後の新着'));
    await page.clock.runFor(31_000);
    assert.deepEqual(await page.evaluate(() => window.groupQA.counts()), closed);
  } finally { await page.close(); }
});

for (const confirmation of ['manual retry', 'server signal']) test(`a lost group receipt preserves subsequent messages until ${confirmation}`, async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.evaluate(() => { window.groupQA.delaySends(500); window.groupQA.loseNextSendResponse(); });
    const composer = page.getByRole('textbox', { name: 'グループメッセージ' });
    const send = page.getByRole('button', { name: 'グループメッセージを送信' });
    const body = '受領応答が途切れた投稿';
    await composer.fill(body);
    await send.click();
    await page.locator('article').filter({ hasText: body }).getByRole('status').waitFor();
    await composer.fill('返信を待たずに次の投稿');
    await composer.press('Enter');
    await page.locator('article').filter({ hasText: '返信を待たずに次の投稿' }).getByText('送信待ち').waitFor();
    await composer.fill('まだ送らない下書き');
    await page.clock.runFor(550);
    await page.getByRole('alert').getByText(/投稿を確定できませんでした/).waitFor();
    assert.equal(await composer.inputValue(), 'まだ送らない下書き');
    if (confirmation === 'manual retry') await page.getByRole('button', { name: '送信を再確認' }).click();
    else await page.evaluate(() => window.groupQA.announceSendReceipt());
    await page.clock.runFor(900);
    const confirmed = page.locator('article').filter({ hasText: body });
    await confirmed.waitFor();
    assert.equal(await confirmed.count(), 1);
    assert.equal(await confirmed.getByRole('status').count(), 0);
    await page.locator('article').filter({ hasText: '返信を待たずに次の投稿' }).locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
    assert.equal(await composer.inputValue(), 'まだ送らない下書き');
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 2);
  } finally { await page.close(); }
});

for (const interruption of ['hidden', 'restricted', 'offline', 'closed']) test('group queue interrupted by ' + interruption, async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.evaluate(() => window.groupQA.delaySends(500));
    const input = page.getByLabel('グループメッセージ', { exact: true });
    for (const text of ['先の投稿', '後の投稿']) {
      await input.fill(text);
      await input.press('Enter');
      await page.locator('article').filter({ hasText: text }).getByRole('status').waitFor();
    }
    await input.fill('未送信の下書き');
    const toggle = async (value: boolean) => {
      if (interruption === 'closed') {
        await page.getByText(value ? '会話を閉じる' : '会話を開く').click();
        if (!value) {
          await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
          await page.getByRole('button', { name: '鍵を開く', exact: true }).click();
        }
      } else if (interruption === 'restricted') await page.getByText('投稿制限切替').click();
      else if (interruption === 'offline') await page.evaluate((v) => window.groupQA.offline(v), value);
      else await page.evaluate((v) => window.groupQA.hide(v), value);
    };
    await toggle(true);
    await page.clock.runFor(1200);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
    await toggle(false);
    await page.clock.runFor(1200);
    if (interruption === 'restricted' || interruption === 'closed') {
      assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
      await page.getByRole('button', { name: '送信を再確認' }).click();
      await page.clock.runFor(800);
    }
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 2);
    if (interruption !== 'closed') assert.equal(await input.inputValue(), '未送信の下書き');
    const posts = page.locator('article').filter({ hasText: /先の投稿|後の投稿/ });
    assert.equal(await posts.count(), 2);
    assert.equal(await posts.getByRole('status').count(), 0);
    assert.match(await posts.first().innerText(), /先の投稿/);
  } finally { await page.close(); }
});

test('the composer keeps multiline drafts and ignores Enter during Japanese input', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page, '?multiline');
    const composer = page.getByRole('textbox', { name: 'グループメッセージ' });
    await composer.fill('一行目');
    await composer.press('Enter');
    await composer.press('a');
    assert.equal(await composer.inputValue(), '一行目\na');
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 0);
    await page.getByRole('button', { name: 'グループメッセージを送信' }).click();
    await page.clock.runFor(150);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
    assert.equal(await composer.inputValue(), '');
  } finally { await page.close(); }
});

test('group sync waits for a slow send without repeated timer checks', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.evaluate(() => {
      window.groupQA.delaySends(6000);
      const set = window.setTimeout.bind(window);
      document.body.dataset.checks = '0';
      window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        if (ms === 250) document.body.dataset.checks = String(Number(document.body.dataset.checks) + 1);
        return set(fn, ms, ...args);
      }) as typeof window.setTimeout;
    });
    const input = page.getByLabel('グループメッセージ', { exact: true });
    await input.fill('時間のかかる投稿');
    await input.press('Enter');
    await page.waitForFunction(() => window.groupQA.counts().sends === 1);
    await page.evaluate(() => window.groupQA.append('送信中の新着'));
    await page.clock.runFor(4900);
    assert.equal(await page.locator('body').getAttribute('data-checks'), '0');
    await page.clock.runFor(2000);
    await page.getByText('送信中の新着', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
  } finally { await page.close(); }
});

test('group reconnect drains the queue only after catching up across pages', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.evaluate(() => window.groupQA.failNextSend());
    const input = page.getByLabel('グループメッセージ', { exact: true });
    await input.fill('長期離席後の再試行');
    await input.press('Enter');
    await page.getByRole('alert').waitFor();
    await page.evaluate(() => {
      window.groupQA.offline(true);
      window.groupQA.partialPages(2);
      window.groupQA.delayReads(300);
      window.groupQA.offline(false);
    });
    await page.clock.runFor(450);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
    assert.equal(await page.getByText('履歴を同期中', { exact: true }).count(), 1);
    await page.clock.runFor(900);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 2);
    assert.equal(await page.getByText('長期離席後の再試行', { exact: true }).count(), 1);
    assert.equal(await input.isEnabled(), true);
  } finally { await page.close(); }
});

test('a pending group post waits for the removal commit and resumes on the existing signal', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    const composer = page.getByRole('textbox', { name: 'グループメッセージ' });
    await composer.fill('鍵更新を待つ投稿');
    await page.evaluate(() => window.groupQA.startRotation());
    await page.getByRole('button', { name: 'グループメッセージを送信' }).click();
    const row = page.locator('article').filter({ hasText: '鍵更新を待つ投稿' });
    await row.getByText('送信待ち').waitFor();
    assert.equal(await composer.isDisabled(), true);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 0);
    await page.evaluate(() => window.groupQA.completeRotation());
    await page.clock.runFor(500);
    await row.locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
    assert.equal(await row.getByRole('status').count(), 0);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
  } finally { await page.close(); }
});

test('emoji insertion and encrypted stamp send preserve a mobile draft and support keyboard controls', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    await open(page);
    const composer = page.getByRole('textbox', { name: 'グループメッセージ' });
    const toggle = page.getByRole('button', { name: '絵文字とスタンプ', exact: true });
    const picker = page.getByRole('region', { name: '絵文字とスタンプを選ぶ' });
    await composer.fill('前後');
    await composer.evaluate((input) => (input as HTMLInputElement).setSelectionRange(1, 1));
    await toggle.click();
    const search = picker.getByRole('textbox', { name: '絵文字を検索' });
    const bounds = await picker.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 360 && bounds.y >= 0);
    assert.equal(await picker.evaluate((node) => getComputedStyle(node).animationName), 'none');
    await search.fill('no results');
    await picker.getByText('該当する絵文字がありません。').waitFor();
    await search.fill('ねこ');
    const select = picker.getByRole('button', { name: 'ねこ', exact: true });
    await select.focus();
    await select.press('Enter');
    await page.clock.runFor(100);
    const chip = composer.locator('[data-covo-draft-emoji="🐱"]');
    await chip.locator('img, svg').waitFor();
    assert.ok(await chip.evaluate(node => Boolean(node.querySelector('use')?.getAttribute('href')
      || (node.querySelector('img') as HTMLImageElement | null)?.src)));
    assert.equal(await page.locator('textarea.covo-emoji-editor').inputValue(), '前🐱後');
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 0);

    await toggle.click();
    await picker.getByRole('button', { name: 'スタンプ', exact: true }).click();
    await picker.getByRole('button', { name: 'お祝い', exact: true }).click();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 0);
    await picker.getByRole('button', { name: '送信', exact: true }).click();
    await page.clock.runFor(150);
    const stamp = page.getByRole('img', { name: '🎉', exact: true });
    await stamp.waitFor();
    assert.equal(await stamp.getAttribute('width'), '100');
    assert.equal(await page.locator('textarea.covo-emoji-editor').inputValue(), '前🐱後');
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);

    await toggle.click();
    await picker.getByRole('button', { name: '最近使った項目', exact: true }).click();
    await picker.getByRole('button', { name: 'ねこ', exact: true }).waitFor();
    await picker.getByRole('button', { name: 'すべて', exact: true }).click();
    await picker.locator('[data-emoji-choice="1f600"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator(':focus').getAttribute('aria-label'), '笑い泣き');
    await page.keyboard.press('Escape');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await composer.press('Enter');
    await page.clock.runFor(150);
    const mixed = page.locator('article').filter({
      has: page.locator('.covo-message-body').filter({ has: page.getByRole('img', { name: '🐱', exact: true }) }),
    }).filter({ hasText: /前.*後/ });
    await mixed.waitFor();
    await composer.fill('🐱');
    await composer.press('Enter');
    await page.clock.runFor(150);
    const regular = page.locator('.covo-emoji-only').getByRole('img', { name: '🐱', exact: true });
    await regular.waitFor();
    assert.equal(await regular.getAttribute('width'), '34');
    assert.ok(await regular.evaluate((node) => node instanceof HTMLImageElement
      ? node.naturalWidth > 0 : Boolean(node.querySelector('use')?.getAttribute('href'))));
    await composer.fill('日本 🇯🇵');
    await composer.press('Enter');
    await page.clock.runFor(150);
    const flag = page.locator('.covo-message-body').filter({ hasText: '日本' }).getByRole('img', { name: '🇯🇵', exact: true });
    await flag.waitFor();
    await toggle.click();
    await picker.getByRole('button', { name: '旗', exact: true }).click();
    await picker.getByRole('button', { name: 'さらに表示', exact: true }).waitFor();
    const initialChoiceCount = await picker.locator('[data-emoji-choice]').count();
    await picker.getByRole('button', { name: 'さらに表示', exact: true }).click();
    assert.ok(await picker.locator('[data-emoji-choice]').count() > initialChoiceCount);
    await search.fill('日本');
    const japan = picker.getByRole('button', { name: '旗: 日本', exact: true });
    await japan.waitFor();
    await japan.click();
    assert.equal(await page.locator('textarea.covo-emoji-editor').inputValue(), '🇯🇵');
    await toggle.click();
    await picker.getByRole('button', { name: 'スタンプ', exact: true }).click();
    await search.fill('日本');
    await japan.click();
    await picker.getByRole('button', { name: '送信', exact: true }).click();
    await page.clock.runFor(150);
    await page.locator('.covo-sticker-art[aria-label="🇯🇵"]').waitFor();
    assert.equal(await page.locator('textarea.covo-emoji-editor').inputValue(), '🇯🇵');
    await flag.locator('use').evaluate(async (element) => {
      const graphic = element as SVGUseElement;
      for (let i = 0; i < 40 && graphic.getBBox().width === 0; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      if (!graphic.getBBox().width) throw new Error('Twemoji flag did not render');
    });
  } finally { await page.close(); }
});

test('returning to a group applies a reaction and retraction to earlier messages', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    const react = crypto.randomUUID();
    const retract = crypto.randomUUID();
    await page.evaluate(({ react, retract }) => {
      window.groupQA.append('以前のリアクション対象', react);
      window.groupQA.append('以前の取り消し対象', retract);
    }, { react, retract });
    await page.clock.runFor(300);
    const reacted = page.locator('article').filter({ hasText: '以前のリアクション対象' });
    const removed = page.getByText('以前の取り消し対象', { exact: true });
    await reacted.waitFor();
    await removed.waitFor();
    await page.evaluate(({ reaction, withdrawal }) => {
      window.groupQA.hide(true);
      window.groupQA.append(reaction);
      window.groupQA.append(withdrawal);
    }, {
      reaction: encodeSecureMessageAction({ type: 'reaction', target: react, emoji: '👍', on: true }),
      withdrawal: encodeSecureMessageAction({ type: 'retract', target: retract }),
    });
    await page.clock.runFor(400);
    assert.equal(await reacted.getByRole('button', { name: '👍 1件' }).count(), 0);
    assert.equal(await removed.count(), 1);
    await page.evaluate(() => window.groupQA.hide(false));
    await page.clock.runFor(500);
    await reacted.getByRole('button', { name: '👍 1件' }).waitFor();
    await removed.waitFor({ state: 'detached' });
  } finally { await page.close(); }
});

for (const bubbles of [false, true]) test((bubbles ? 'bubble' : 'standard') + ' messages keep the selected message visible and open actions at the gesture', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await open(page, bubbles ? '?bubbles' : '');
    await page.evaluate(() => { window.groupQA.append('対象の吹き出し'); window.groupQA.append('🐱 👍 🐱 👍'); });
    await page.clock.runFor(250);
    const row = page.locator('article').filter({ hasText: '対象の吹き出し' });
    const bubble = row.getByText('対象の吹き出し', { exact: true });
    await bubble.waitFor();
    assert.equal(await row.getByRole('button', { name: 'メッセージの操作' }).count(), 0);
    await bubble.click({ button: 'right', position: { x: 15, y: 14 } });
    const menu = page.locator('.covo-secure-actions');
    await menu.waitFor();
    assert.equal(await row.getAttribute('data-menu-selected'), '');
    const bounds = await menu.boundingBox();
    const selected = await bubble.boundingBox();
    assert.ok(bounds && selected && bounds.x >= 0 && bounds.x + bounds.width <= 390);
    assert.ok(Math.abs(bounds.y - selected.y) < 260);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await row.getAttribute('data-menu-selected'), null);
    const emoji = page.locator('.covo-message-body').filter({ has: page.locator('.covo-emoji-only') });
    if (bubbles) assert.equal(await emoji.evaluate(el => getComputedStyle(el).boxShadow), 'none');
    await bubble.evaluate(el => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, isPrimary: true, pointerType: 'touch', pointerId: 7, clientX: r.x + 12, clientY: r.y + 12,
      }));
    });
    await page.clock.runFor(500);
    await menu.getByRole('button', { name: '👍 でリアクション' }).click();
    await row.getByRole('button', { name: '👍 1件' }).waitFor();
  } finally { await page.close(); }
});

test('standard desktop chat reveals quick actions on mouse hover without an ellipsis', async () => {
  const page = await browser.newPage({ viewport: { width: 1150, height: 820 } });
  try {
    await open(page);
    const row = page.locator('article').filter({ hasText: '同期テストの最初の投稿' });
    assert.equal(await row.getByRole('button', { name: 'メッセージの操作' }).count(), 0);
    await page.mouse.move(0, 0);
    const react = row.getByRole('button', { name: 'リアクションを選ぶ' });
    await react.waitFor({ state: 'hidden' });
    await row.hover();
    await react.waitFor();
    await react.click();
    await page.getByRole('button', { name: '👍 でリアクション' }).click();
    await row.getByRole('button', { name: '👍 1件' }).waitFor();
    await row.hover();
    await row.getByRole('button', { name: '返信を作成' }).click();
    await page.getByRole('button', { name: '返信を取り消す' }).waitFor();
    await page.getByRole('button', { name: '返信を取り消す' }).click();
    await row.press('Shift+F10');
    await page.getByRole('button', { name: 'ピン留め', exact: true }).waitFor();
  } finally { await page.close(); }
});

test('server administration controls work on a narrow phone with the expected requests', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 770 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '?admin');
    const dialog = page.getByRole('dialog', { name: 'Tokyo Creative Lab のサーバー設定' });
    await dialog.getByLabel('親チャンネル').selectOption('ch_general');
    await dialog.getByLabel('閲覧できるロール').selectOption('role_mod');
    await dialog.getByLabel('スレッド名').fill('狭い画面でも入力');
    await dialog.getByRole('button', { name: 'スレッドを作成', exact: true }).click();
    await dialog.getByRole('button', { name: '履歴を表示' }).click();
    await dialog.getByText(/キック.*ユキ/).waitFor();
    await dialog.getByRole('button', { name: /メンバー管理/ }).click();
    await dialog.getByRole('button', { name: '一覧を表示' }).click();
    await dialog.getByRole('button', { name: 'BAN解除' }).click();
    await dialog.getByRole('button', { name: 'ユキをタイムアウト', exact: true }).click({ timeout: 5000 });
    await dialog.getByLabel('期間').selectOption('5');
    await dialog.getByRole('button', { name: '適用する' }).click();
    const actions = await page.evaluate(() => (window as unknown as { adminCommands: Array<{ action: Record<string, unknown> }> }).adminCommands.map((entry) => entry.action));
    assert.deepEqual(actions, [
      { op: 'channelAccess', channel: 'ch_general', roleId: 'role_mod' },
      { op: 'createThread', parent: 'ch_general', name: '狭い画面でも入力' },
      { op: 'unban', target: 'u_yuki' },
      { op: 'timeout', target: 'u_yuki', minutes: 5 },
    ]);
    assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth));
  } finally { await page.close(); }
});

test('encrypted group replies, shared pins and reaction toggles work on a phone viewport', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await open(page);
    const message = page.locator('article').filter({ has: page.getByText('同期テストの最初の投稿', { exact: true }) });
    const actions = message;
    await actions.press('Shift+F10');
    await page.getByRole('button', { name: '👍 でリアクション' }).click();
    const reaction = message.getByRole('button', { name: '👍 1件' });
    assert.equal(await reaction.getAttribute('aria-pressed'), 'true');
    await reaction.click();
    await reaction.waitFor({ state: 'detached' });
    await actions.press('Shift+F10');
    await page.getByRole('button', { name: 'ピン留め', exact: true }).click();
    await page.getByRole('button', { name: 'ピン留め一覧' }).click();
    const pins = page.getByRole('region', { name: 'ピン留め済みのメッセージ' });
    await pins.getByRole('button', { name: /同期テストの最初の投稿/ }).click();
    assert.equal(await message.evaluate((element) => document.activeElement === element), true);
    await actions.press('Shift+F10');
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'グループメッセージ' });
    await composer.fill('暗号化した返信');
    await composer.press('Enter');
    const reply = page.locator('article').filter({ hasText: '暗号化した返信' });
    await reply.getByRole('button', { name: /同期テストの最初の投稿/ }).click();
    assert.equal(await message.evaluate((element) => document.activeElement === element), true);
    assert.equal(await composer.inputValue(), '');
    await actions.press('Shift+F10');
    await page.getByRole('button', { name: 'ピン留めを外す' }).click();
    await page.getByRole('button', { name: 'ピン留め一覧' }).click();
    await pins.getByText('表示できるピン留めはありません。').waitFor();
  } finally { await page.close(); }
});

test('group deletion requires confirmation, rolls back on refusal and clears the pinned target on success', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await open(page);
    const own = page.locator('article').filter({ hasText: '同期テストの最初の投稿' });
    const menu = own;
    const remove = async () => {
      await menu.press('Shift+F10');
      await page.getByRole('button', { name: 'メッセージを削除', exact: true }).click();
      return page.getByRole('dialog', { name: 'メッセージを削除しますか？' });
    };
    await menu.press('Shift+F10');
    await page.getByRole('button', { name: 'ピン留め', exact: true }).click();
    await (await remove()).getByRole('button', { name: 'キャンセル' }).click();
    await own.waitFor();
    await page.evaluate(() => { window.groupQA.append('他の人の投稿'); });
    const peer = page.locator('article').filter({ hasText: '他の人の投稿' });
    await page.evaluate(() => { window.groupQA.failNextSend(); window.groupQA.delaySends(500); });
    await (await remove()).getByRole('button', { name: '削除する' }).click();
    await own.waitFor({ state: 'detached' });
    await page.getByRole('status').getByText('削除を確認中…').waitFor();
    await page.clock.runFor(600);
    await page.getByRole('alert').filter({ hasText: 'メッセージを削除できませんでした' }).waitFor();
    await own.waitFor();
    await page.getByRole('button', { name: '送信を再確認' }).click();
    await page.clock.runFor(600);
    await own.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'ピン留め一覧' }).click();
    await page.getByText('表示できるピン留めはありません。').waitFor();
    await page.getByRole('button', { name: 'ピン留め一覧' }).click();
    await peer.waitFor();
    await peer.press('Shift+F10');
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const draft = page.getByRole('textbox', { name: 'グループメッセージ' });
    await draft.fill('削除される投稿への下書き');
    await peer.press('Shift+F10');
    await page.getByRole('button', { name: 'メッセージを削除', exact: true }).click();
    const moderator = page.getByRole('dialog', { name: 'メッセージを削除しますか？' });
    assert.equal(await moderator.getByRole('button', { name: '削除する' }).isEnabled(), false);
    await moderator.getByRole('textbox', { name: /削除理由/ }).fill('投稿ルール違反');
    await moderator.getByRole('button', { name: '削除する' }).click();
    await peer.waitFor({ state: 'detached' });
    await page.getByText(/返信元を表示できません/).waitFor();
    assert.equal(await draft.inputValue(), '削除される投稿への下書き');
    assert.equal(await page.getByRole('button', { name: 'グループメッセージを送信' }).isEnabled(), false);
    await page.getByRole('button', { name: '返信を取り消す' }).click();
    assert.equal(await page.getByRole('button', { name: 'グループメッセージを送信' }).isEnabled(), true);
  } finally { await page.close(); }
});

for (const sending of [false, true]) test('last group member can leave and restart, sending=' + sending, async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    const input = page.getByLabel('グループメッセージ', { exact: true });
    if (sending) {
      await page.evaluate(() => window.groupQA.delaySends(1000));
      await input.fill('退出前の投稿');
      await input.press('Enter');
      await page.waitForFunction(() => window.groupQA.counts().sends === 1);
    }
    await page.getByRole('button', { name: '参加者一覧' }).click();
    await page.getByRole('button', { name: 'チャンネルから退出' }).click();
    const confirm = page.getByRole('button', { name: '確定', exact: true });
    if (sending) {
      assert.equal(await confirm.isDisabled(), true);
      await page.clock.runFor(1300);
    }
    await confirm.click();
    await page.getByText('終了済み', { exact: true }).waitFor({ timeout: 2000 });
    const restart = page.getByRole('button', { name: '新しい暗号鍵で再開' });
    assert.equal(await restart.count(), 1);
    assert.equal(await page.locator('article').count(), 0);
    assert.equal(await page.getByRole('button', { name: '参加者一覧' }).count(), 0);
    assert.equal(await page.getByRole('complementary', { name: '参加者一覧' }).count(), 0);
    await restart.click();
    await page.getByText('暗号化済み', { exact: true }).waitFor({ timeout: 2000 });
    assert.equal(await input.isEnabled(), true);
  } finally { await page.close(); }
});

test('a delayed group reaction cannot reopen a revoked session', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    await page.waitForFunction(() => window.groupQA.counts().signal === 1, undefined, { timeout: 3000 });
    await page.clock.runFor(16000);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).device, 1);
    await page.evaluate(() => window.groupQA.delaySends(5000));
    await page.locator('article').press('Shift+F10');
    await page.getByRole('button', { name: '👍 でリアクション' }).click();
    await page.waitForFunction(() => window.groupQA.counts().sends === 1);
    await page.evaluate(() => window.groupQA.revoke());
    await page.getByRole('alert').filter({ hasText: 'アクセスできません' }).waitFor({ timeout: 2000 });
    assert.equal(await page.locator('article').count(), 0);
    await page.clock.runFor(5200);
    await page.getByText('リアクションを確認中…').waitFor({ state: 'detached', timeout: 2000 });
    assert.equal(await page.locator('article').count(), 0);
    assert.equal(await page.getByRole('button', { name: '復号済みメッセージを検索' }).count(), 0);
    assert.match(await page.getByRole('alert').innerText(), /アクセスできません/);
  } finally { await page.close(); }
});

test('a group reaction appears before the response and rolls back when posting permission is refused', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page);
    const message = page.locator('article').filter({ hasText: '同期テストの最初の投稿' });
    await page.evaluate(() => window.groupQA.delaySends(500));
    await message.press('Shift+F10');
    await page.getByRole('button', { name: '👍 でリアクション' }).click();
    const reaction = message.getByRole('button', { name: '👍 1件' });
    await reaction.waitFor();
    assert.equal(await reaction.getAttribute('aria-pressed'), 'true');
    assert.equal(await reaction.isDisabled(), true);
    await page.getByRole('status').getByText('リアクションを確認中…').waitFor();
    await page.evaluate(() => window.groupQA.denySend());
    await page.clock.runFor(650);
    await reaction.waitFor({ state: 'detached' });
    await page.getByRole('alert').getByText(/リアクションの反映/).waitFor();
    assert.equal((await page.evaluate(() => window.groupQA.counts())).sends, 1);
  } finally { await page.close(); }
});

test('platform console timeout allows manual retry and clears controls on denial', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  try {
    await page.clock.install();
    await page.route('**/test-platform/platform/servers?*', async (route) => {
      if (++requests === 1) { await pending; return route.abort().catch(() => {}); }
      if (requests === 2) return route.fulfill({ json: { servers: [], next: null, canModerate: false } });
      return route.fulfill({ status: 403, json: {} });
    });
    const sent = page.waitForRequest('**/test-platform/platform/servers?*');
    await page.goto(url + '?platform');
    await sent;
    await page.clock.fastForward(25000);
    await page.getByRole('alert').waitFor({ timeout: 3000 });
    release();
    await page.clock.fastForward(60000);
    assert.equal(requests, 1);
    await page.getByRole('button', { name: '再試行' }).click();
    const refresh = page.getByRole('button', { name: '一覧を更新' });
    await refresh.click();
    await page.getByText(/閲覧権限がありません/).waitFor();
    assert.equal(await refresh.count(), 0);
    assert.equal(requests, 3);
  } finally { release(); await page.close(); }
});

test('platform console paginates from a phone and submits deletion after reauthentication', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    const first = { id: 'private-one', name: '非公開のサーバー', ownerId: 'owner', memberCount: 12, deleting: false };
    await page.route('**/test-platform/platform/servers?*', async (route) => {
      assert.equal(route.request().headers().authorization, 'Bearer platform-test-token');
      const next = new URL(route.request().url()).searchParams.get('after');
      await route.fulfill({ json: {
        servers: [next ? { ...first, id: 'private-two', name: '次のサーバー' } : first],
        next: next ? null : first.id, canModerate: true,
      } });
    });
    await page.goto(url + '?platform');
    await page.getByRole('heading', { name: '運営コンソール' }).waitFor();
    await page.getByText(first.name, { exact: true }).waitFor();
    await page.getByRole('button', { name: '次の25件' }).click();
    await page.getByText('次のサーバー', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'メッセージ削除', exact: true }).click();
    await page.getByRole('textbox', { name: 'チャンネルID' }).fill('general');
    await page.getByRole('textbox', { name: 'メッセージID' }).fill('10000000-0000-4000-8000-000000000000');
    await page.getByRole('textbox', { name: '削除理由' }).fill('投稿ルール違反');
    await page.getByRole('button', { name: '本人確認して削除' }).click();
    await page.getByRole('status').getByText(/非表示にする更新/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.groupQA.platformActions()), ['reauthenticate', 'platformModerateMessage/private-two']);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
  } finally { await page.close(); }
});

test('diagnostic preview groups errors without copying message data or starting network requests', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '?diagnostics');
    const open = page.getByRole('button', { name: '診断内容を確認' });
    await open.waitFor();
    await page.evaluate(async () => {
      const module = '/tests/browser/groupFixture.ts';
      const { diagnosticsFixture: diagnostics } = await import(/* @vite-ignore */ module) as typeof import('./groupFixture');
      diagnostics.recordWorkerDiagnostic(503);
      diagnostics.recordFirestoreDiagnostic('permission-denied');
      diagnostics.recordFirestoreDiagnostic('FICTIONAL_SECRET_firestore_code');
      diagnostics.recordDiagnostic('storage', 'read-failed');
      diagnostics.recordDiagnostic('pwa', 'registration-failed', Date.now() - 31 * 60000);
      console.error('FICTIONAL_SECRET_message', { authorization: 'FICTIONAL_SECRET_token', passphrase: 'FICTIONAL_SECRET_phrase' });
      console.error(new Error('FICTIONAL_SECRET_stack'));
      window.dispatchEvent(new ErrorEvent('error', { message: 'FICTIONAL_SECRET_exception', filename: 'https://example.test/?key=FICTIONAL_SECRET_url' }));
      window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: 'FICTIONAL_SECRET_recovery' }));
    });
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.resourceType()));
    await open.click();
    await page.getByText('診断データの内訳').click();
    const report = JSON.parse(await page.getByTestId('diagnostic-json').textContent() ?? '');
    assert.deepEqual(report.errors.filter((entry: { source: string }) => entry.source === 'console')
      .map((entry: { count: number }) => entry.count), [2]);
    assert.ok(report.errors.some((entry: { code: string }) => entry.code === 'rejection'));
    assert.ok(report.errors.some((entry: { code: string }) => entry.code === 'unavailable'));
    assert.ok(report.errors.every((entry: { code: string }) => entry.code !== 'registration-failed'));
    assert.equal(JSON.stringify(report).includes('FICTIONAL_SECRET'), false);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
    await page.getByRole('button', { name: '診断を更新' }).click();
    await page.getByRole('button', { name: '診断を閉じる' }).click();
    assert.equal(await page.getByTestId('diagnostic-json').count(), 0);
    assert.deepEqual(requests, []);
  } finally { await page.close(); }
});

test('scheduled notice opens once and expires on the mobile maintenance screen', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  let fetches = 0;
  try {
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 500));
    await page.route('**/notice-fixture', (route) => {
      fetches++;
      return route.fulfill({ json: { title: '掲載期間のお知らせ', text: '対象ユーザーへの表示' } });
    });
    await page.goto(url + '?serviceNotice');
    await page.getByRole('heading', { name: 'ただいまメンテナンス中です' }).waitFor();
    assert.equal(fetches, 0);
    assert.equal(await page.getByRole('link', { name: '運営コンソール' }).getAttribute('href'), '/control');
    const visibility = (hidden: boolean) => page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await visibility(true);
    await page.clock.runFor(1100);
    await page.waitForTimeout(80);
    assert.equal(fetches, 0);
    await visibility(false);
    await page.getByRole('heading', { name: '掲載期間のお知らせ' }).waitFor();
    await visibility(true);
    await visibility(false);
    assert.equal(fetches, 1);
    await page.clock.runFor(1100);
    await page.getByRole('heading', { name: '掲載期間のお知らせ' }).waitFor({ state: 'detached' });
    assert.equal(fetches, 1);
  } finally { await page.close(); }
});

test('storage inventory loads metadata on demand and does not interpret an empty page as the end', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  const requests: Record<string, unknown>[] = [];
  let allowed = true;
  const id = 'b410dd91-ef23-4a48-9dcc-16e39c0eea94';
  try {
    await page.route('**/test-platform/platform/servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false, capabilities: { canList: true, canReadStorage: true },
    } }));
    await page.route('**/test-platform/platform/storage', (route) => {
      const query = route.request().postDataJSON();
      requests.push(query);
      if (requests.length === 2) return route.fulfill({ status: 503 });
      if (!allowed) return route.fulfill({ status: 403 });
      return route.fulfill({ json: { observedAt: Date.now(), next: query.cursor ? null : 'page-2',
        entries: query.cursor ? [{ id, bytes: 3392, storedAt: Date.now(), expiresAt: Date.now() + 60000, format: 'aes-gcm-v1' }] : [] } });
    });
    await page.goto(url + '?platform');
    await page.getByRole('heading', { name: 'サーバー' }).waitFor();
    assert.equal(requests.length, 0);
    await page.getByRole('button', { name: 'ストレージ' }).click();
    await page.getByText('このページに表示できるファイルはありません。').waitFor();
    await page.getByRole('button', { name: '次のページ' }).click();
    await page.getByRole('button', { name: 'このページを再試行' }).click();
    await page.getByText(id, { exact: true }).waitFor();
    assert.deepEqual(requests, [{ op: 'list' }, { op: 'list', cursor: 'page-2' }, { op: 'list', cursor: 'page-2' }]);
    assert.equal(await page.getByRole('button', { name: /削除|ダウンロード|プレビュー/ }).count(), 0);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
    allowed = false;
    await page.getByRole('button', { name: '最初から確認' }).click();
    await page.getByRole('alert').getByText(/閲覧権限/).waitFor();
    assert.equal(await page.getByText(id, { exact: true }).count(), 0);
  } finally { await page.close(); }
});

test('service operations previews changes and confirms them on demand in the mobile console', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  let state = { ...defaultServiceStatus(), testers: [] };
  const changes: { op: string; reason?: string; settings?: typeof state }[] = [];
  let revoked = false;
  try {
    await page.route('**/test-platform/platform/servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false, capabilities: { canList: true, canManageOperations: true },
    } }));
    await page.route('**/test-platform/platform/operations', (route) => {
      const payload = route.request().postDataJSON();
      changes.push(payload);
      if (revoked) return route.fulfill({ status: 403, json: { error: 'service-operations-denied' } });
      if (payload.op === 'read') return route.fulfill({ json: state });
      state = { ...payload.settings, revision: state.revision + 1 };
      return route.fulfill({ status: 204 });
    });
    await page.goto(url + '?platform');
    await page.getByRole('heading', { name: 'サーバー' }).waitFor();
    assert.equal(changes.length, 0);
    await page.getByRole('button', { name: 'サービス運用' }).click();
    await page.getByRole('button', { name: '変更内容を確認' }).click();
    assert.equal(await page.getByRole('button', { name: '本人確認して反映' }).count(), 0);
    await page.getByRole('checkbox', { name: 'メッセージ送信を停止' }).check();
    await page.getByRole('combobox', { name: 'ダイレクトメッセージ' }).selectOption('test');
    await page.getByRole('textbox', { name: 'テストユーザーのアカウントID' }).fill('LocalTester');
    await page.getByRole('button', { name: '変更内容を確認' }).click();
    await page.getByText('ダイレクトメッセージ · リスト内のアカウントだけ').waitFor();
    assert.deepEqual(changes.map(({ op }) => op), ['read']);
    await page.getByRole('textbox', { name: '変更理由（監査ログに記録）' }).fill('検証用');
    await page.getByRole('button', { name: '本人確認して反映' }).click();
    await page.getByText('運用設定を反映しました。').waitFor();
    assert.equal(changes[1].settings?.maintenance.send, true);
    assert.equal(changes[1].settings?.rollout.dm, 'test');
    assert.deepEqual(changes[1].settings?.testers, ['LocalTester']);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
    await page.getByRole('region',{name:'施行中の制限'}).getByText('メッセージ送信を停止中').waitFor();
    assert.equal(await page.getByRole('checkbox', { name: 'メッセージ送信を停止' }).count(),0);
    await page.getByRole('button',{name:'施行内容を変更'}).click();
    await page.getByRole('checkbox', { name: 'メッセージ送信を停止' }).uncheck();
    await page.getByRole('button', { name: '変更内容を確認' }).click();
    await page.getByRole('textbox', { name: '変更理由（監査ログに記録）' }).fill('検証終了');
    revoked = true;
    await page.getByRole('button', { name: '本人確認して反映' }).click();
    await page.getByRole('alert').getByText(/権限/).waitFor();
    assert.equal(await page.getByRole('checkbox', { name: 'メッセージ送信を停止' }).count(), 0);
  } finally { await page.close(); }
});

test('recovery support opens without a request and clears its result after role removal on mobile', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  let calls = 0;
  try {
    await page.route('**/test-platform/platform/servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false, capabilities: { canList: true, canInspectRecovery: true },
    } }));
    await page.route('**/test-platform/platform/recovery', async (route) => {
      calls++;
      assert.equal(route.request().postDataJSON().uid, 'HelpRequested');
      if (calls > 1) return route.fulfill({ status: 403 });
      return route.fulfill({ json: { account: 'registered', devices: 'managed', activeDevices: 1, revokedDevices: 1, backup: 'configured' } });
    });
    await page.goto(url + '?platform');
    await page.getByRole('button', { name: '復旧支援' }).click();
    assert.equal(calls, 0);
    await page.getByRole('textbox', { name: 'アカウントID' }).fill('HelpRequested');
    await page.locator('input[name=reason]').fill('本人からの依頼');
    const lookup = page.getByRole('button', { name: '本人確認して状態を表示' });
    await lookup.click();
    await page.getByText('バックアップ設定あり').waitFor();
    await page.getByRole('textbox', { name: 'アカウントID' }).fill('OtherAccount');
    assert.equal(await page.getByText('バックアップ設定あり').count(), 0);
    assert.equal(calls, 1);
    await page.getByRole('textbox', { name: 'アカウントID' }).fill('HelpRequested');
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
    await lookup.click();
    await page.getByRole('alert').getByText(/閲覧権限/).waitFor();
    assert.equal(await page.getByText('バックアップ設定あり').count(), 0);
  } finally { await page.close(); }
});

test('account deletion requires typed confirmation and resumes a saved phase at mobile width', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  const requests: object[] = [];
  let started = false;
  try {
    await page.route('**/test-platform/account/deletion', async (route) => {
      const payload = route.request().postDataJSON();
      requests.push(payload);
      if (payload.op === 'status') return route.fulfill({ json: { stage: started ? 'data' : 'ready', revision: started ? 1 : 0 } });
      if (payload.op === 'start') {
        started = true;
        return route.fulfill({ json: { stage: 'data', revision: 1 } });
      }
      return route.fulfill({ status: 503 });
    });
    await page.goto(url + '?accountDeletion');
    const start = page.getByRole('button', { name: '本人確認して削除を開始' });
    await start.waitFor();
    assert.equal(await start.isDisabled(), true);
    assert.deepEqual(requests, [{ op: 'status' }]);
    await page.getByRole('textbox', { name: /アカウントを削除.*入力/ }).fill('アカウントを削除');
    await start.click();
    await page.getByRole('alert').getByText(/保存された段階/).waitFor();
    assert.deepEqual(requests.slice(1), [{ op: 'start', confirmation: 'アカウントを削除' }, { op: 'advance', revision: 1 }]);
    assert.equal(await start.count(), 0);
    await page.getByRole('button', { name: '削除の状態を再確認' }).click();
    await page.getByRole('button', { name: '本人確認して削除を続ける' }).click();
    await page.getByRole('alert').waitFor();
    assert.deepEqual(requests.slice(3), [{ op: 'status' }, { op: 'advance', revision: 1 }]);
    await page.reload();
    await page.getByRole('button', { name: '本人確認して削除を続ける' }).waitFor();
    assert.deepEqual(requests.slice(5), [{ op: 'status' }]);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
  } finally { await page.close(); }
});

test('linked user can switch reauthentication while locked',async()=>{
  const page=await browser.newPage({viewport:{width:360,height:740}});
  try{
    page.setDefaultTimeout(6000);
    await page.goto(url+'?lock&both');
    await page.getByText('今すぐロック',{exact:true}).click();
    await page.getByText('パスワードで本人確認する',{exact:true}).click();
    await page.locator('[name=password]').fill('temporary');
    await page.getByText('Googleで本人確認する',{exact:true}).click();
    assert.equal(await page.locator('[name=password]').count(),0);
    await page.getByText('パスワードで本人確認する',{exact:true}).click();
    assert.equal(await page.locator('[name=password]').inputValue(),'');
    await page.locator('[name=password]').fill('test-password');
    await page.getByText('本人確認して開く',{exact:true}).click();
    await page.getByText('今すぐロック',{exact:true}).waitFor();
  }finally{await page.close();}
});

test('manual application and linking both login methods at phone width',async()=>{
  const page=await browser.newPage({viewport:{width:360,height:740}});
  try{
    const ops:string[]=[];
    await page.route('**/test-platform/registration',async route=>{
      ops.push(route.request().postDataJSON().op);
      await route.fulfill({status:403,json:{error:'denied'}});
    });
    await page.goto(url+'?registration&manual');
    const apply=page.getByRole('button',{name:'確認メールなしで管理者に申請'});
    await apply.waitFor();
    assert.deepEqual(ops,[]);
    await apply.click();
    await page.getByRole('alert').waitFor();
    assert.deepEqual(ops,['apply']);
    for(const password of [false,true]){
      await page.goto(url+'?methods'+(password?'&password':''));
      await page.getByText(password?'Googleを連携':'パスワードを追加').click();
      await page.locator('[name=password]').fill('testing-only');
      if(!password){
        await page.locator('[name=confirm]').fill('testing-only2');
        await page.getByText('Googleで確認して保存').click();
        await page.getByRole('alert').waitFor();
        await page.locator('[name=confirm]').fill('testing-only');
        await page.getByText('Googleで確認して保存').click();
      }else{
        await page.getByText('本人確認して次へ').click();
        await page.getByText('Googleアカウントを選択').click();
      }
      await page.getByText(/連携しました。次回/).waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
  }finally{await page.close();}
});

test('registration code gate updates the suspension deadline locally before checking the server', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  let reads = 0;
  try {
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 500));
    await page.route('**/test-platform/registration', (route) => {
      reads++;
      assert.deepEqual(route.request().postDataJSON(), { op: 'status' });
      return route.fulfill({ json: {} });
    });
    await page.goto(url + '?registration&suspended');
    await page.getByRole('heading', { name: 'アカウントの利用を停止しています' }).waitFor();
    await page.clock.runFor(1200);
    await page.getByRole('heading', { name: '一時停止の期限が過ぎました' }).waitFor();
    assert.equal(await page.getByText('登録用招待コード').count(), 0);
    assert.equal(reads, 0);
    const checked = page.waitForResponse('**/test-platform/registration');
    await page.getByRole('button', { name: '状態を再確認' }).click();
    await checked;
    assert.equal(reads, 1);
  } finally { await page.close(); }
});

test('registration code and account controls use explicit operations and reauthentication at mobile width', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  const changes: Record<string, unknown>[] = [];
  const intake: Record<string, unknown>[] = [];
  let disabled = false;
  let revision = 0;
  let mode = 'active';
  try {
    await page.route('**/test-platform/registration', async (route) => {
      intake.push(route.request().postDataJSON());
      await route.fulfill({ status: 403, json: { error: 'registration-invite-invalid' } });
    });
    await page.goto(url + '?registration');
    await page.getByRole('heading',{name:'承認をお待ちください'}).waitFor();
    assert.equal(intake.length,0);
    await page.getByRole('button',{name:'承認状況を確認'}).click();
    await page.getByRole('alert').waitFor();
    assert.deepEqual(intake,[{op:'status'}]);

    await page.route('**/test-platform/platform/servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false,
      capabilities: { canList: true, canManageRegistration: true, canRestrictAccounts: true },
    } }));
    let checks=0;
    const publishes:any[]=[];
    let settingsReads = 0;
    await page.route('**/test-platform/platform/access', async (route) => {
      const action = route.request().postDataJSON();
      if (disabled) return route.fulfill({ status: 403, json: { error: 'access-administration-denied' } });
      if(action.op==='publishContact'){
        publishes.push(action);
        return route.fulfill({json:{published:true}});
      }
      if(action.op==='checkContact'){
        checks++;
        assert.equal(action.uid,'pending');
        return route.fulfill({json:{checked:true,at:Date.now()}});
      }
      if (action.op === 'settings') settingsReads++;
      if (action.op === 'settings') return route.fulfill({ json: { mode: 'approval', revision: 0, applications: settingsReads<3?[{uid:'pending',email:'pending@example.test',at:11,unverified:true}]:[] } });
      if (action.op === 'account') return route.fulfill({ json: {
        uid: action.uid, displayName: '検証アカウント', mode, revision, until: 0, warning: '', limits: {},
      } });
      changes.push(action);
      if (action.op === 'restrict') { mode = action.mode; revision++; }
      return route.fulfill({ status: 204 });
    });
    await page.goto(url + '?platform');
    await page.getByRole('button', { name: '登録と利用制限' }).click();
    await page.getByText('pending@example.test').waitFor();
    assert.equal(await page.getByRole('combobox',{name:'新規登録の公開範囲'}).count(),0);
    await page.getByRole('button', { name: 'アカウント制限' }).click();
    await page.getByRole('textbox', { name: 'アカウントIDで直接検索' }).fill('LocalAccount');
    await page.getByRole('button', { name: 'アカウントを確認' }).click();
    await page.getByRole('combobox', { name: '変更後の利用状態' }).waitFor();
    await page.getByRole('textbox', { name: 'アカウントIDで直接検索' }).fill('OtherAccount');
    assert.equal(await page.getByText(/検証アカウント/).count(), 0);
    await page.getByRole('textbox', { name: 'アカウントIDで直接検索' }).fill('LocalAccount');
    await page.getByRole('button', { name: 'アカウントを確認' }).click();
    await page.getByRole('combobox', { name: '変更後の利用状態' }).selectOption('locked');
    await page.getByRole('button', { name: '利用状態の変更を確認' }).click();
    assert.equal(changes.length, 0);
    await page.getByRole('textbox', { name: '変更理由（監査ログに記録）' }).fill('検証用');
    await page.getByRole('button', { name: '本人確認して保存' }).click();
    await page.getByRole('status').getByText('変更を反映しました。').waitFor();
    assert.equal(changes[0].mode, 'locked');
    assert.equal(changes[0].uid, 'LocalAccount');
    assert.equal(changes[0].revision, 0);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
    await page.getByRole('button',{name:'登録申請'}).click();
    await page.getByRole('button',{name:'承認',exact:true}).click();
    await page.getByRole('button',{name:'キャンセル',exact:true}).click();
    await page.getByRole('button',{name:'承認',exact:true}).click();
    await page.getByRole('textbox',{name:'変更理由（監査ログに記録）'}).fill('確認済み');
    await page.getByRole('button',{name:'本人確認して保存'}).click();
    assert.equal(changes.length,1);
    await page.getByRole('checkbox',{name:/別の連絡手段/}).check();
    await page.getByRole('button',{name:'本人確認して保存'}).click();
    await page.getByText('承認待ちの申請はありません。').waitFor();
    assert.equal(changes[1].identityChecked,true);
    assert.equal(changes[1].uid,'pending');
    assert.equal(changes[1].at,11);
    assert.equal(changes[1].enabled,true);
    assert.equal(settingsReads,2);
    assert.equal(checks,0);
    const {registrationQr}=await import('../../../../src/crypto/adminContact');
    const qr=await import('qrcode');
    const scope=JSON.stringify([new URL(url).origin,'demo-covo-ui-(default)']);
    const upload=async (uid:string)=>{
      const code=await registrationQr(scope,uid,'A'.repeat(22),'F'.repeat(64));
      await page.locator('input[aria-label="登録者のQR画像"]').setInputFiles({name:'test.png',mimeType:'image/png',buffer:await qr.default.toBuffer(code,{width:540})});
    };
    if(process.env.COVO_UI_CAPTURE)await page.locator('.contact-admin').screenshot({path:join(process.env.COVO_UI_CAPTURE,'admin.png')});
    await upload('different');
    await page.getByText(/対象の方の新しいQR/).waitFor();
    assert.equal(checks,0);
    let savedImage='',digits='';
    const applicant=await browser.newPage({viewport:{width:360,height:740}});
    try{
      await applicant.goto(url+'?contactCard');
      await applicant.getByText('運営者に見せる確認QR').click();
      if(process.env.COVO_UI_CAPTURE){
        await applicant.getByAltText('運営者用の公開鍵確認QR').waitFor();
        await applicant.locator('.contact-check').screenshot({path:join(process.env.COVO_UI_CAPTURE,'user.png')});
      }
      const image=await applicant.getByAltText('運営者用の公開鍵確認QR').getAttribute('src');
      assert.ok(image);
      savedImage=image;
      await applicant.getByText('離れているときは').click();
      digits=await applicant.locator('.contact-check code:visible').innerText();
      assert.equal(digits.length,39);
      assert.ok(await applicant.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.locator('input[aria-label="登録者のQR画像"]').setInputFiles({name:'contact.png',mimeType:'image/png',buffer:Buffer.from(image.split(',')[1],'base64')});
    }finally{await applicant.close();}
    await page.getByRole('button',{name:'配布用データをコピー'}).waitFor();
    assert.ok(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.equal(checks,1);
    await page.evaluate(()=>(window as any).prepareTestSigner(false));
    await page.getByText('署名端末の設定',{exact:true}).click();
    const pendingFile=page.waitForEvent('download',{timeout:5000});
    await page.getByRole('button',{name:'署名端末を確認・登録用ファイルを保存'}).click();
    const file=await pendingFile;
    const raw=(await import('node:fs')).readFileSync((await file.path())!,'utf8');
    const code=(await import('node:crypto')).createHash('sha256').update(raw).digest('hex').slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
    assert.equal(file.suggestedFilename(),'covo-signer-'+code+'.json');
    await page.getByText(code,{exact:true}).waitFor({timeout:3000});
    const anchor=await page.evaluate(()=>(window as any).prepareTestSigner());
    assert.deepEqual(JSON.parse(raw),anchor);
    await page.getByText('招待リンクを作る',{exact:true}).click();
    await page.getByRole('textbox',{name:'招待する人のメールアドレス'}).fill('invited@example.test');
    const beforeInvite=settingsReads;
    await page.getByRole('button',{name:'リンクを作成',exact:true}).click();
    const link=page.getByRole('textbox',{name:'招待リンク',exact:true});
    await link.or(page.getByText('登録済みの署名端末で招待リンクを作成してください。')).first().waitFor({timeout:5000});
    assert.equal(await link.count(),1,await page.locator('details').filter({hasText:'招待リンクを作る'}).innerText());
    assert.match((new URL(await link.inputValue())).hash,/^#invite=[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    assert.equal(settingsReads,beforeInvite);
    await page.getByRole('button',{name:'もう一度保存',exact:true}).click();
    await page.getByText(/このブラウザーは登録済みです。署名テストに成功しました/).waitFor({timeout:3000});
    await page.getByRole('button',{name:'もう一度確認する'}).click();
    await page.locator('input[aria-label="登録者のQR画像"]').setInputFiles({name:'contact.png',mimeType:'image/png',buffer:Buffer.from(savedImage.split(',')[1],'base64')});
    await page.getByText(digits).waitFor({timeout:5000});
    assert.equal(publishes.length,0);
    assert.ok(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.getByRole('button',{name:'本人と照合したので反映する'}).click();
    await page.getByText(/反映しました。7日間/).waitFor({timeout:5000});
    assert.equal(publishes.length,1);
    const {verifyContact}=await import('../../../../src/crypto/contactProof');
    assert.equal(await verifyContact(scope,'pending',publishes[0].fingerprint,publishes[0].proof,Date.now(),[anchor]),'verified');
    assert.equal(checks,2);
    await page.getByRole('button', { name: 'アカウント制限' }).click();
    disabled = true;
    await page.getByRole('button', { name: 'アカウントを確認' }).click();
    await page.getByRole('alert').getByText(/権限/).waitFor();
    assert.equal(await page.getByText('検証アカウント').count(), 0);
  } finally { await page.close(); }
});

test('report shares only selected evidence and the operator opens a case on demand at mobile width', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  const submissions: unknown[] = [];
  const operations: Record<string, unknown>[] = [];
  const id = 'local-report-id';
  const summary = { id, kind: 'dm', reason: 'harassment', status: 'open', createdAt: Date.now(), revision: 0 };
  let revoked = false;
  let reviewing = false;
  try {
    await page.route('**/test-platform/reports', async (route) => {
      submissions.push(route.request().postDataJSON());
      if (submissions.length === 1) await route.abort();
      else await route.fulfill({ json: { id, duplicate: true } });
    });
    await page.goto(url + '?report');
    await page.locator('article.covo-message').press('Shift+F10');
    await page.getByRole('button', { name: 'メッセージを通報' }).click();
    const dialog = page.getByRole('dialog', { name: 'メッセージを通報' });
    await dialog.getByText('通報対象の本文').waitFor();
    assert.equal(submissions.length, 0);
    assert.equal(await dialog.getByRole('button', { name: '選んだ内容を通報' }).isDisabled(), true);
    await dialog.getByRole('checkbox', { name: '選んだ前の文脈' }).check();
    await dialog.getByRole('combobox', { name: '通報理由' }).selectOption('harassment');
    assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth));
    await dialog.getByRole('button', { name: '選んだ内容を通報' }).click();
    await dialog.getByRole('alert').waitFor();
    await dialog.getByRole('button', { name: '選んだ内容を通報' }).click();
    await dialog.getByText('このメッセージはすでに通報済みです。').waitFor();
    assert.deepEqual(submissions[0], submissions[1]);
    assert.match(JSON.stringify(submissions[0]), /選んだ前の文脈/);
    assert.doesNotMatch(JSON.stringify(submissions[0]), /送らない後の文脈/);
    await dialog.getByRole('button', { name: '閉じる' }).click();

    const platform = '**/test-platform/platform/';
    await page.route(platform + 'servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false, capabilities: { canList: true, canReadReports: true, canManageReports: true },
    } }));
    await page.route(platform + 'reports', async (route) => {
      const action = route.request().postDataJSON();
      operations.push(action);
      if (operations.length === 1) await new Promise((resolve) => setTimeout(resolve, 450));
      if (revoked) return route.fulfill({ status: 403 });
      const state = reviewing ? { ...summary, status: 'reviewing', revision: 1 } : summary;
      if (action.op === 'list') return route.fulfill({ json: { entries: [state], next: null } });
      if (action.op === 'update') {
        if (reviewing) return route.fulfill({ status: 409 });
        reviewing = true;
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ json: { ...state, ...(submissions[0] as object), reporter: 'me',
        history: [{ at: summary.createdAt, actor: 'me', action: 'opened' }] } });
    });
    await page.goto(url + '?platform');
    await page.getByRole('heading', { name: 'サーバー' }).waitFor();
    assert.equal(operations.length, 0);
    await page.getByRole('button', { name: '通報センター' }).click();
    await page.getByRole('status',{name:'通報を確認中…'}).waitFor();
    assert.ok(await page.getByRole('button', { name: '一覧を更新' }).isDisabled());
    await page.getByRole('button', { name: '通報を開く' }).click();
    await page.getByText('通報対象の本文').waitFor();
    assert.equal(await page.getByText('送らない後の文脈').count(), 0);
    await page.getByText('最近の操作履歴').click();
    await page.getByText(/通報の内容を閲覧/).waitFor();
    await page.getByRole('combobox', { name: '対応状況', exact: true }).selectOption('reviewing');
    await page.getByRole('button', { name: '対応状況を保存' }).click();
    await page.getByText('嫌がらせ · 確認中').waitFor();
    assert.deepEqual(operations.find(({ op }) => op === 'update'), { op: 'update', id, revision: 0, status: 'reviewing' });
    await page.getByRole('button', { name: '通報を開く' }).click();
    await page.getByRole('combobox', { name: '対応状況', exact: true }).selectOption('closed');
    await page.getByRole('button', { name: '対応状況を保存' }).click();
    await page.getByText(/別の運営者が対応状況/).waitFor();
    await page.getByText('嫌がらせ · 確認中').waitFor();
    assert.equal(await page.getByText('通報対象の本文').count(), 0);
    revoked = true;
    await page.getByRole('button', { name: '通報を開く' }).click();
    await page.getByRole('alert').getByText(/権限/).waitFor();
    assert.equal(await page.getByText('通報対象の本文').count(), 0);
    assert.equal(await page.getByRole('button', { name: '通報を開く' }).count(), 0);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
  } finally { await page.close(); }
});

test('platform diagnostics is on demand and handles export, revocation and expiry at mobile width', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  const actions: { op: string; filters?: Record<string, string>; status?: string }[] = [];
  const path = '**/test-platform/platform/';
  let denied = false;
  let shortExpiry = false;
  let status = 'new';
  const entry = { uid: 'submitted-account', id: 'diagnostic-id', report: { appVersion: '0.0.0',
    environment: { browser: 'chrome' }, errors: [{ source: 'react', code: 'render-failed', count: 3,
      firstMinute: '2026-12-13T00:03Z', lastMinute: '2026-12-13T00:04Z' }] } };
  try {
    await page.route(path + 'servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false,
      capabilities: { canList: true, canReadDiagnostics: true, canExportDiagnostics: true, canManageDiagnostics: true },
    } }));
    await page.route(path + 'diagnostics', (route) => {
      assert.equal(new URL(route.request().url()).search, '');
      const action = route.request().postDataJSON();
      actions.push(action);
      if (denied) return route.fulfill({ status: 403 });
      const now = Date.now();
      const expiresAt = now + (shortExpiry ? 250 : 259200000);
      if (action.op === 'status') {
        status = action.status;
        return route.fulfill({ status: 204 });
      }
      if (action.op === 'export') return route.fulfill({ json: { asOf: now, entries: [{ report: entry.report, expiresAt, status }] } });
      const entries = [{ ...entry, expiresAt, status }];
      if (shortExpiry) entries.push({ ...entry, id: 'second', expiresAt: now + 1800, status });
      return route.fulfill({ json: { asOf: now, next: null, entries,
        versions: [{ version: '0.0.0', reports: entries.length, occurrences: 3 * entries.length, firstExpiry: expiresAt }] } });
    });
    await page.goto(url + '?platform');
    await page.getByRole('heading', { name: 'サーバー' }).waitFor();
    assert.equal(actions.length, 0);
    await page.getByRole('button', { name: '診断情報' }).click();
    await page.getByText(/submitted-account/).waitFor();
    await page.getByText('バージョン別の集計').click();
    await page.getByText(/発生 3 回/).waitFor();
    await page.getByRole('combobox', { name: 'エラー種別' }).selectOption('react');
    assert.equal(await page.getByRole('button', { name: 'このページを出力' }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '確認済みにする' }).isDisabled(), true);
    await page.getByRole('textbox', { name: 'アカウントID' }).fill(entry.uid);
    await page.getByRole('button', { name: '絞り込む' }).click();
    await page.getByText(/submitted-account/).waitFor();
    assert.deepEqual(actions.at(-1)?.filters, { source: 'react', uid: entry.uid });
    assert.ok(await page.getByRole('button', { name: '絞り込む' }).isDisabled());
    await page.getByRole('textbox', { name: 'アカウントID' }).press('Enter');
    assert.equal(actions.length, 2);
    await page.getByRole('button', { name: '確認済みにする' }).click();
    await page.getByRole('button', { name: '未確認に戻す' }).waitFor();
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'このページを出力' }).click();
    const file = await downloaded;
    assert.equal(file.suggestedFilename(), 'covo-diagnostics.json');
    assert.doesNotMatch(await readFile((await file.path())!, 'utf8'), /submitted-account|diagnostic-id/);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
    denied = true;
    await page.getByRole('button', { name: 'このページを出力' }).click();
    await page.getByRole('alert').getByText(/権限/).waitFor();
    assert.equal(await page.getByText(/submitted-account/).count(), 0);
    denied = false;
    shortExpiry = true;
    await page.getByRole('button', { name: '更新', exact: true }).click();
    await page.getByText('バージョン別の集計').click();
    const requests = actions.length;
    await page.getByText(/診断 1 件 · 発生 3 回/).waitFor();
    assert.equal(await page.getByText(/submitted-account/).count(), 1);
    await page.getByText(/submitted-account/).waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('button', { name: 'このページを出力' }).count(), 0);
    assert.equal(actions.length, requests);
  } finally { await page.close(); }
});

test('diagnostic list times out without polling and retries only on explicit refresh', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  try {
    await page.clock.install();
    await page.route('**/test-platform/platform/servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false, capabilities: { canList: true, canReadDiagnostics: true },
    } }));
    await page.route('**/test-platform/platform/diagnostics', async (route) => {
      if (++requests === 1) { await pending; return route.abort().catch(() => {}); }
      await route.fulfill({ json: { asOf: Date.now(), entries: [], versions: [], next: null } });
    });
    await page.goto(url + '?platform');
    const sent = page.waitForRequest('**/test-platform/platform/diagnostics');
    await page.getByRole('button', { name: '診断情報' }).click();
    await sent;
    const refresh = page.getByRole('button', { name: '更新', exact: true });
    assert.ok(await refresh.isDisabled());
    await page.clock.fastForward(16000);
    await page.getByText(/診断情報を読み込めません/).waitFor();
    release();
    await page.clock.fastForward(60000);
    assert.equal(requests, 1);
    await refresh.click();
    await page.getByText(/このページに閲覧できる診断はありません/).waitFor();
    assert.equal(requests, 2);
  } finally { release(); await page.close(); }
});

test('diagnostic send requires the preview and retries the same report after an uncertain response', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
  const submitted: unknown[] = [];
  try {
    await page.route('**/test-platform/diagnostics', async (route) => {
      assert.equal(route.request().headers().authorization, 'Bearer platform-test-token');
      assert.equal(route.request().headers().cookie, undefined);
      submitted.push(route.request().postDataJSON());
      if (submitted.length === 1) await route.abort();
      else await route.fulfill({ status: 200, json: { expiresAt: Date.now() + 259200000 } });
    });
    await page.goto(url + '?diagnostics&send');
    const send = page.getByRole('button', { name: 'この診断を送信' });
    assert.equal(await send.count(), 0);
    await page.getByRole('button', { name: '診断内容を確認' }).click();
    await page.getByText('診断データの内訳').click();
    const preview = JSON.parse(await page.getByTestId('diagnostic-json').textContent() ?? '');
    assert.equal(submitted.length, 0);
    await send.click();
    await page.getByRole('alert').getByText(/同じ診断をもう一度/).waitFor();
    assert.equal(submitted.length, 1);
    assert.deepEqual((submitted[0] as { report: unknown }).report, preview);
    await send.click();
    await page.getByRole('status').getByText(/診断を送信しました/).waitFor();
    assert.deepEqual(submitted[0], submitted[1]);
    assert.equal(submitted.length, 2);
    assert.equal(await send.count(), 0);
  } finally { await page.close(); }
});

test('platform server deletion confirms the target and resumes a saved job on a phone', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    const name = '削除対象';
    const id = 'delete-test';
    let revision = 0;
    let disconnect = true;
    let calls = 0;
    const status = () => ({ name, revision, stage: revision === 0 ? 'ready' : revision === 1 ? 'channels'
      : revision === 2 ? 'associated' : 'complete' });
    await page.route('**/test-platform/platform/servers?*', (route) => route.fulfill({ json: {
      servers: revision < 3 ? [{ id, name, ownerId: null, memberCount: 2, deleting: revision > 0 }] : [],
      next: null, canModerate: false, canDeleteServers: true,
    } }));
    await page.route('**/test-platform/platform/servers/delete-test/deletion', (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: status() });
      calls++;
      const payload = route.request().postDataJSON();
      if (payload.action === 'start') {
        assert.equal(payload.confirmation, id);
        revision = 1;
      } else if (payload.revision === revision) {
        revision++;
        if (disconnect) {
          disconnect = false;
          return route.abort('failed');
        }
      }
      return route.fulfill({ json: status() });
    });
    await page.goto(url + '?platform');
    await page.getByRole('button', { name: 'サーバー削除', exact: true }).click();
    await page.getByRole('textbox', { name: '確認用サーバーID' }).fill('別のサーバー');
    await page.getByRole('textbox', { name: '削除理由' }).fill('確認済み');
    await page.getByRole('button', { name: '本人確認して削除を始める' }).click();
    await page.getByRole('alert').getByText(/正しいサーバーID/).waitFor();
    assert.equal(calls, 0);
    await page.getByRole('textbox', { name: '確認用サーバーID' }).fill(id);
    await page.getByRole('button', { name: '本人確認して削除を始める' }).click();
    await page.getByRole('alert').getByText(/再開できます/).waitFor();
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: '削除状況' }).click();
    await page.getByRole('status').getByText('所属・招待・設定を整理中').waitFor();
    await page.getByRole('button', { name: '本人確認して削除を続ける' }).click();
    await page.getByRole('status').getByText('削除完了').waitFor();
    assert.equal(calls, 3);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
  } finally { await page.close(); }
});

test('platform channel, role and member administration loads only when opened on a phone', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    let reads = 0;
    let listings = 0;
    page.on('request', (request) => { if (request.url().includes('/platform/servers?')) listings++; });
    let posted: any;
    const urlPath = '**/test-platform/platform/servers';
    await page.route(urlPath + '?*', (route) => route.fulfill({ json: { servers: [
      { id: 'other', name: '運営対象', ownerId: null, memberCount: 2, deleting: false },
    ], next: null, canModerate: false, canAdministerServers: true } }));
    await page.route(urlPath + '/other/administration*', (route) => {
      if (route.request().method() === 'POST') {
        posted = route.request().postDataJSON();
        return route.fulfill({ status: 204 });
      }
      reads++;
      if (new URL(route.request().url()).searchParams.has('member')) return route.fulfill({ json: { uid: 'reader',
        protected: false, present: true, joinedAt: 123, roleIds: [], timeoutUntil: 0, banAt: null } });
      return route.fulfill({ json: { channelsAllowed: true, rolesAllowed: true, membersAllowed: false,
        channels: [{ id: 'general', name: '一般', topic: '', parentId: null, accessRoleId: null }],
        roles: [{ id: 'access', name: '閲覧メンバー' }] } });
    });
    await page.goto(url + '?platform');
    await page.getByText('運営対象', { exact: true }).waitFor();
    assert.equal(reads, 0);
    await page.getByRole('button', { name: 'チャンネル・ロール管理', exact: true }).click();
    const operations = page.getByRole('combobox', { name: '管理操作' });
    await operations.waitFor();
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: 'チャンネル・ロール管理', exact: true }).click();
    await operations.selectOption('assignRoles');
    assert.equal(listings, 1, 'Inspecting a server without changes must not reload the directory');
    assert.equal(await page.getByRole('option', { name: 'メンバーをBAN' }).count(), 0);
    await page.getByRole('textbox', { name: '対象ユーザーID' }).fill('reader');
    await page.getByRole('button', { name: '対象を確認' }).click();
    await page.getByRole('checkbox', { name: '閲覧メンバー' }).check();
    await page.getByRole('textbox', { name: '操作理由' }).fill('閲覧許可');
    await page.getByRole('button', { name: '本人確認して実行' }).click();
    await page.getByText('管理操作を確定しました。').waitFor();
    await page.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('button', { name: 'チャンネル・ロール管理', exact: true }).waitFor();
    assert.equal(listings, 2);
    await page.getByRole('button', { name: '一覧を更新' }).click();
    await page.getByRole('button', { name: 'チャンネル・ロール管理', exact: true }).waitFor();
    assert.equal(listings, 3);
    assert.equal(posted.operation.target, 'reader');
    assert.equal(posted.operation.expectedJoinedAt, 123);
    assert.deepEqual(posted.operation.roleIds, ['access']);
    assert.deepEqual(await page.evaluate(() => window.groupQA.platformActions()), ['reauthenticate']);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
  } finally { await page.close(); }
});

test('platform server settings and suspension work from a phone with a stale edit guard', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    let server = { name: '試験サーバー', description: '', accentColor: '#123456', suspended: false, revision: 0 };
    let conflict = true;
    await page.route('**/test-platform/platform/servers?*', (route) => route.fulfill({ json: {
      servers: [{ id: 'test-server', name: server.name, ownerId: null, memberCount: 2, deleting: false,
        suspended: server.suspended, management: server }], next: null, canManageServers: true, canSuspendServers: true,
    } }));
    await page.route('**/test-platform/platform/servers/test-server', (route) => {
      const payload = route.request().postDataJSON();
      assert.equal(payload.expected.revision, server.revision);
      if (conflict) { conflict = false; return route.fulfill({ status: 409, json: { error: 'server-state-conflict' } }); }
      server = payload.change.type === 'overview' ? { ...server, ...payload.change.overview, revision: server.revision + 1 }
        : { ...server, suspended: payload.change.suspended, revision: server.revision + 1 };
      return route.fulfill({ status: 204 });
    });
    await page.goto(url + '?platform');
    await page.getByRole('button', { name: 'サーバー情報を編集', exact: true }).click();
    await page.getByRole('textbox', { name: 'サーバー名' }).fill('更新後の名前');
    await page.getByRole('textbox', { name: '変更理由' }).fill('設定の更新');
    await page.getByRole('button', { name: '本人確認して保存' }).click();
    await page.getByRole('alert').getByText(/状態が変わりました/).waitFor();
    await page.getByRole('button', { name: '最新の状態を取得' }).click();
    await page.getByRole('button', { name: 'サーバー情報を編集', exact: true }).click();
    await page.getByRole('textbox', { name: 'サーバー名' }).fill('更新後の名前');
    await page.getByRole('textbox', { name: '変更理由' }).fill('設定の更新');
    await page.getByRole('button', { name: '本人確認して保存' }).click();
    await page.getByText('更新後の名前', { exact: true }).waitFor();
    await page.getByRole('button', { name: '利用停止', exact: true }).click();
    await page.getByRole('textbox', { name: '変更理由' }).fill('調査中');
    await page.getByRole('button', { name: '本人確認して停止' }).click();
    await page.locator('.control-server-row').filter({hasText:'test-server'}).getByText('利用停止中',{exact:true}).waitFor();
    await page.getByRole('button', { name: '利用停止を解除', exact: true }).click();
    await page.getByRole('textbox', { name: '変更理由' }).fill('調査完了');
    await page.getByRole('button', { name: '本人確認して解除' }).click();
    await page.getByRole('button', { name: '利用停止', exact: true }).waitFor();
    assert.equal(server.suspended, false);
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
  } finally { await page.close(); }
});

test('platform management on a phone handles live denial, stale edits, write retries and audit paging', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    const path = '**/test-platform/platform/';
    const updates: Array<{ requestId: string; expectedRevision: number; active: boolean }> = [];
    let grantRevision = 1;
    let response = 403;
    let audited = 0;
    let lookups = 0;
    let auditsAllowed = true;
    await page.route(path + 'servers?*', (route) => route.fulfill({ json: {
      servers: [], next: null, canModerate: false,
      capabilities: { canList: false, canManageGrants: true, canReadAudit: true },
    } }));
    await page.route(path + 'grants/target-user', async (route) => {
      if (route.request().method() === 'GET') {
        lookups++;
        return route.fulfill({ json: { uid: 'target-user', displayName: '対象者', hasGrant: true, active: true,
          owner: false, permissions: ['global.servers.list'], revision: grantRevision, canChangeOwner: false,
          assignablePermissions: ['global.servers.list', 'global.audit.read', 'global.servers.suspend'] } });
      }
      updates.push(route.request().postDataJSON());
      if (response === 204) return route.fulfill({ status: 204 });
      await route.fulfill({ status: response, json: { error: 'grant-denied' } });
    });
    await page.route(path + 'audit?*', (route) => {
      audited++;
      if (!auditsAllowed) return route.fulfill({ status: 403 });
      const query = new URL(route.request().url()).searchParams;
      return route.fulfill({ json: {
        next: query.get('after') ? null : 'next-page',
        entries: [{ action: 'platformGrantChanged', id: 'test', at: 1_700_000_000_000, actorId: 'me', targetId: 'target-user',
          reason: query.get('after') ? '2ページ目の変更' : '1ページ目の変更', before: null, after: null }],
      } });
    });
    await page.goto(url + '?platform');
    await page.getByRole('heading', { name: '運営権限' }).waitFor();
    assert.equal(audited + lookups, 0, 'Closed audit tab and untouched grants cause no requests');
    await page.getByRole('textbox', { name: '対象のユーザーID' }).fill('target-user');
    const lookup = page.getByRole('button', { name: '権限を確認' });
    await lookup.click();
    await page.getByText('対象者', { exact: true }).waitFor();
    assert.equal(await page.getByRole('checkbox', { name: 'サービスオーナー' }).count(), 0);
    await page.getByRole('checkbox', { name: '監査ログの閲覧' }).check();
    await page.getByRole('textbox', { name: '変更理由' }).fill('業務担当の変更');
    await page.evaluate(async () => {
      const module = '/tests/browser/groupFixture.ts';
      (await import(/* @vite-ignore */ module)).holdConfirmation();
    });
    await page.getByRole('button', { name: '本人確認して保存' }).click();
    await page.getByText('処理中…').waitFor();
    assert.equal(updates.length, 0);
    await page.evaluate(async () => {
      const module = '/tests/browser/groupFixture.ts';
      (await import(/* @vite-ignore */ module)).finishConfirmation();
    });
    await page.getByRole('alert').getByText(/現在の運営権限/).waitFor();
    assert.equal(await page.getByText('対象者', { exact: true }).count(), 0);
    assert.equal(updates.length, 1);

    response = 409;
    await lookup.click();
    const saveGrant = page.getByRole('button', { name: '本人確認して保存' });
    await page.getByRole('textbox', { name: '変更理由' }).fill('古い画面から変更');
    assert.ok(await saveGrant.isDisabled());
    await page.getByRole('checkbox', { name: 'サーバーの停止・解除' }).check();
    await page.getByRole('checkbox', { name: 'サーバー一覧' }).uncheck();
    await page.getByText(/サーバー一覧.*必要です/).waitFor();
    assert.ok(await saveGrant.isDisabled());
    await page.getByRole('checkbox', { name: 'サーバー一覧' }).check();
    assert.equal(updates.length, 1);
    await page.getByRole('button', { name: '本人確認して保存' }).click();
    await page.getByRole('alert').getByText(/別の操作/).waitFor();
    grantRevision = 2;
    response = 503;
    await lookup.click();
    await page.getByRole('checkbox', { name: '運営権限を失効する' }).check();
    await page.getByRole('textbox', { name: '変更理由' }).fill('担当を外れるため');
    await page.getByRole('button', { name: '本人確認して失効' }).click();
    await page.getByRole('alert').getByText(/同じ操作を照合/).waitFor();
    response = 204;
    await page.getByRole('button', { name: '本人確認して失効' }).click();
    await page.getByRole('status').getByText('運営権限を失効させました。').waitFor();
    assert.equal(updates[2].requestId, updates[3].requestId);
    assert.equal(updates[3].expectedRevision, 2);
    assert.equal(updates[3].active, false);

    await page.getByRole('button', { name: '監査ログ', exact: true }).click();
    await page.getByText('1ページ目の変更').waitFor();
    await page.getByRole('combobox', { name: '操作の種類' }).selectOption('platformGrantChanged');
    await page.getByRole('button', { name: '次の25件' }).click();
    await page.getByText('2ページ目の変更').waitFor();
    assert.ok(await page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth));
    auditsAllowed = false;
    await page.getByRole('button', { name: '先頭に戻る' }).click();
    await page.getByRole('alert').getByText('監査ログの閲覧権限がありません。').waitFor();
    assert.equal(await page.getByText('2ページ目の変更').count(), 0);

    await page.getByRole('button', { name: '運営権限', exact: true }).click();
    await page.getByRole('textbox', { name: '対象のユーザーID' }).fill('target-user');
    await lookup.click();
    await page.getByRole('checkbox', { name: '監査ログの閲覧' }).check();
    await page.getByRole('textbox', { name: '変更理由' }).fill('画面を閉じるケース');
    await page.evaluate(async () => {
      const module = '/tests/browser/groupFixture.ts';
      (await import(/* @vite-ignore */ module)).holdConfirmation();
    });
    await page.getByRole('button', { name: '本人確認して保存' }).click();
    await page.getByText('処理中…').waitFor();
    await page.getByRole('button', { name: '監査ログ', exact: true }).click();
    await page.getByRole('alert').getByText('監査ログの閲覧権限がありません。').waitFor();
    await page.evaluate(async () => {
      const module = '/tests/browser/groupFixture.ts';
      (await import(/* @vite-ignore */ module)).finishConfirmation();
    });
    await page.getByRole('button', { name: '運営権限', exact: true }).click();
    await page.getByRole('textbox', { name: '対象のユーザーID' }).waitFor();
    assert.equal(updates.length, 4, 'Closing the editor before reauthentication completes cannot submit the change');
  } finally { await page.close(); }
});

test('a trusted browser can reopen the group and falls back to manual unlock after trust is removed', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(url);
    await page.getByLabel('端末用パスフレーズ').waitFor();
    await page.evaluate(() => window.groupQA.trustBrowser());
    await page.reload();
    await page.getByText('同期テストの最初の投稿').waitFor();
    await page.evaluate(() => window.groupQA.forgetBrowser());
    await page.reload();
    await page.getByLabel('端末用パスフレーズ').waitFor();
    assert.equal(await page.getByText('同期テストの最初の投稿').count(), 0);
  } finally { await page.close(); }
});

test('encrypted history download and restore reports duplicates and refuses a stale file', async () => {
  const page = await browser.newPage({ viewport:{width:390,height:844} });
  try {
    await page.goto(url + '?historyFile');
    const openHistory = () => page.getByRole('button',{name:'履歴を引き継ぐ'}).click();
    await openHistory();
    await page.getByRole('button',{name:'暗号化ファイルを作る'}).click();
    const download = page.waitForEvent('download');
    await page.getByRole('link',{name:'ファイルを保存'}).click();
    const saved = await download;
    assert.equal(saved.suggestedFilename(),'covo-history.covohistory');
    const file = (await saved.path())!;
    const pick = page.getByLabel('履歴バックアップを開く');
    const done = () => page.getByRole('button',{name:'完了'}).click();
    await done();
    await openHistory();
    await pick.setInputFiles(file);
    await page.getByRole('status').getByText('履歴を復元しました。').waitFor();
    await done();
    await page.getByText('復元する本文',{exact:true}).waitFor();
    await openHistory();
    await pick.setInputFiles(file);
    await page.getByText('追加できる履歴はありませんでした。').waitFor();
    await done();
    await page.getByRole('button',{name:'保存後に取り消す'}).click();
    await openHistory();
    await pick.setInputFiles(file);
    await page.getByRole('alert').getByText(/保存後に会話が更新/).waitFor();
    assert.equal(await page.getByText('復元する本文',{exact:true}).count(),0);
  } finally { await page.close(); }
});

test('locking the browser closes the decrypted chat in another tab and survives reload until account confirmation', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const first = await context.newPage();
    const second = await context.newPage();
    await open(first, '?lock');
    await open(second, '?lock');
    await first.evaluate(() => window.groupQA.trustBrowser());
    await first.getByRole('button', { name: '会話を閉じる' }).click();
    assert.equal((await first.evaluate(() => window.groupQA.counts())).signal, 1);
    await first.getByRole('button', { name: '今すぐロック' }).click();
    for (const page of [first, second]) {
      await page.getByRole('heading', { name: '暗号化チャットをロック中' }).waitFor();
      assert.equal(await page.getByText('同期テストの最初の投稿', { exact: true }).count(), 0);
      const counts = await page.evaluate(() => window.groupQA.counts());
      assert.deepEqual([counts.signal, counts.device], [0, 0]);
    }
    await second.reload();
    const authorize = second.getByRole('button', { name: 'Googleで本人確認して開く' });
    await authorize.waitFor();
    assert.equal(await second.getByLabel('端末用パスフレーズ').count(), 0);
    await second.evaluate(async () => {
      const fixture = '/tests/browser/groupFixture.ts';
      (await import(/* @vite-ignore */ fixture)).rejectNextConfirmation();
    });
    await authorize.click();
    await second.getByRole('alert').getByText(/本人確認を完了できません/).waitFor();
    const newerLockSurvived = await first.evaluate(async () => {
      const module = '/src/security/chatLock.ts';
      const { readChatLock, lockChat, finishChatUnlock } = await import(/* @vite-ignore */ module) as typeof import('../../../../src/security/chatLock');
      const old = readChatLock('me')!;
      await lockChat('me');
      try { await finishChatUnlock('me', old, () => true); }
      catch { return Boolean(readChatLock('me')); }
      return false;
    });
    assert.equal(newerLockSurvived, true);
    await second.reload();
    await authorize.waitFor();
    await authorize.click();
    for (const page of [first, second]) {
      await page.getByRole('button', { name: '今すぐロック' }).waitFor();
      await page.getByText('同期テストの最初の投稿', { exact: true }).waitFor();
    }
  } finally { await context.close(); }
});

test('a chat PIN is optional, shares its failure limit across tabs and supports account recovery', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const first = await context.newPage();
    const second = await context.newPage();
    await first.goto(url + '?lock');
    const heading = (page: Page) => page.getByRole('heading', { name: '暗号化チャットをロック中' });
    const confirmAccount = (page: Page) => page.getByRole('button', { name: 'Googleで本人確認して開く' }).click();
    const lock = () => first.getByRole('button', { name: '今すぐロック' }).click();
    const pin = async (page: Page, value: string) => {
      await page.getByLabel('チャットのPIN', { exact: true }).fill(value);
      await page.getByRole('button', { name: 'PINで開く', exact: true }).click();
    };
    await first.getByRole('button', { name: 'チャットのPINを設定' }).click();
    const entry = first.getByLabel('新しいPIN（4桁または6桁）', { exact: true });
    const confirmation = first.getByLabel('新しいPIN（確認）', { exact: true });
    const save = first.getByRole('button', { name: '本人確認してPINを保存' });
    await entry.fill('058316');
    await confirmation.fill('058317');
    await save.click();
    await first.getByRole('alert').getByText(/同じ4桁または6桁/).waitFor();
    assert.deepEqual(await first.evaluate(() => window.groupQA.platformActions()), []);
    await confirmation.fill('058316');
    await save.click();
    await first.getByRole('button', { name: 'チャットのPINを変更・解除' }).waitFor();
    await lock();
    await second.goto(url + '?lock');
    await heading(second).waitFor();
    for (const page of [first, second, first, second]) {
      await pin(page, '9028');
      await page.getByRole('alert').getByText('PINが一致しません。').waitFor();
    }
    await second.reload();
    await pin(second, '9028');
    await second.getByText(/PINの試行上限に達しました/).waitFor();
    await pin(first, '058316');
    await first.getByText(/PINの試行上限に達しました/).waitFor();
    await confirmAccount(second);
    await first.getByRole('button', { name: '今すぐロック' }).waitFor();
    await lock();
    await heading(second).waitFor();
    const previous = await second.evaluate(() => window.groupQA.platformActions());
    await pin(second, '058316');
    await second.getByRole('button', { name: '今すぐロック' }).waitFor();
    assert.deepEqual(await second.evaluate(() => window.groupQA.platformActions()), previous);
    await first.getByRole('button', { name: 'チャットのPINを変更・解除' }).click();
    await entry.fill('0679');
    await confirmation.fill('0679');
    await save.click();
    await entry.waitFor({ state: 'detached' });
    await lock();
    await heading(second).waitFor();
    await pin(second, '058316');
    await second.getByRole('alert').getByText('PINが一致しません。').waitFor();
    await pin(second, '0679');
    await first.getByRole('button', { name: 'チャットのPINを変更・解除' }).click();
    await first.getByRole('button', { name: '本人確認してPINを解除' }).click();
    await first.getByRole('button', { name: 'チャットのPINを設定' }).waitFor();
    await lock();
    await heading(second).waitFor();
    assert.equal(await second.getByRole('button', { name: 'PINで開く' }).count(), 0);
    await confirmAccount(second);
    await heading(first).waitFor({ state: 'detached' });
  } finally { await context.close(); }
});

test('account confirmation can unlock when the local PIN database is unavailable', async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, version) {
        if (name.startsWith('covo-chat-pin:')) throw new DOMException('PIN storage unavailable', 'InvalidStateError');
        return open.call(this, name, version);
      };
    });
    await page.goto(url + '?lock');
    await page.getByRole('button', { name: '今すぐロック' }).click();
    await page.getByRole('button', { name: 'Googleで本人確認して開く' }).click();
    await page.getByRole('button', { name: '今すぐロック' }).waitFor();
  } finally { await page.close(); }
});

test('optional auto-lock protects a long background return without locking a brief switch', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await open(page, '?lock');
    const delay = page.getByRole('combobox', { name: /バックグラウンドから戻るときの自動ロック/ });
    assert.equal(await delay.inputValue(), '0');
    const heading = page.getByRole('heading', { name: '暗号化チャットをロック中' });
    async function background(milliseconds: number) {
      await page.evaluate(() => window.groupQA.hide(true));
      await page.clock.fastForward(milliseconds);
    }
    const show = () => page.evaluate(() => window.groupQA.hide(false));
    await background(120_000);
    await show();
    assert.equal(await heading.count(), 0);
    await delay.selectOption('1');
    const draft = page.getByRole('textbox', { name: 'グループメッセージ' });
    await draft.fill('切り替え前の下書き');
    await background(10_000);
    assert.equal(await page.locator('html').getAttribute('data-covo-chat-private'), '');
    await show();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-covo-chat-private'));
    assert.equal(await draft.inputValue(), '切り替え前の下書き');
    const reads = (await page.evaluate(() => window.groupQA.counts())).reads;
    await background(60_000);
    assert.equal((await page.evaluate(() => window.groupQA.counts())).reads, reads);
    await show();
    await heading.waitFor();
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-covo-chat-private'));
    await page.reload();
    await heading.waitFor();
    await page.getByRole('button', { name: 'Googleで本人確認して開く' }).click();
    assert.equal(await delay.inputValue(), '1');
    await delay.selectOption('0');
    await page.reload();
    assert.equal(await delay.inputValue(), '0');

    await delay.selectOption('1');
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    await page.clock.fastForward(60_000);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await heading.waitFor();
  } finally { await page.close(); }
});

test('an auto-lock storage failure closes the chat and shows a recovery message', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await open(page, '?lock');
    await page.getByRole('combobox', { name: /バックグラウンドから戻るときの自動ロック/ }).selectOption('1');
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.includes('covo-chat-lock')) throw new DOMException('Storage unavailable', 'QuotaExceededError');
        original.call(this, key, value);
      };
      window.groupQA.hide(true);
    });
    await page.clock.fastForward(60_000);
    await page.evaluate(() => window.groupQA.hide(false));
    await page.getByRole('alert').getByText('保存に失敗しました').waitFor();
    assert.equal(await page.getByText('同期テストの最初の投稿', { exact: true }).count(), 0);
    assert.equal(await page.locator('html').getAttribute('data-covo-chat-private'), null);
  } finally { await page.close(); }
});

for (const attachment of [false, true]) test('DM resumes new sends only after confirming a changed peer key for ' + (attachment ? 'attachment' : 'text'), async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(async () => { await window.dmInboxQa.finish(); window.dmInboxQa.changeKey(); });
    const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    if (attachment) {
      await page.route('**/test-platform/attachments/local__peer', (route) =>
        route.fulfill({ status: 201, json: { id: crypto.randomUUID(), expiresAt: Date.now() + 259_200_000 } }));
      await page.locator('input[type=file]').setInputFiles({ name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('test') });
      await page.getByRole('button', { name: '暗号化して送信', exact: true }).click();
    } else {
      await input.fill('以前の鍵で送信');
      await input.press('Enter');
    }
    await page.getByRole('button', { name: '照合した新しい鍵に切り替える' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 2);
    await page.evaluate(() => window.dmInboxQa.sync());
    await page.getByText(/送信停止・未送信の内容を確認してください/).waitFor();
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 0);
    if (attachment) {
      assert.equal(await page.getByRole('button', { name: 'ファイルを添付' }).isEnabled(), true);
      assert.equal(await page.getByRole('region', { name: '送信する添付ファイル' }).count(), 0);
    }
    await input.fill('照合後の投稿');
    await input.press('Enter');
    await page.locator('article').filter({ hasText: '照合後の投稿' }).locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 1);
    assert.equal(await page.getByText(/送信停止・未送信の内容を確認してください/).count(), 1);
  } finally { await page.close(); }
});

for (const early of [false, true]) test('DM accepts the next draft during a pending reply and restarts in order on reconnect ' + (early ? 'before failure' : 'after failure'), async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(() => window.dmInboxQa.finish());
    const parent = page.locator('article').filter({ hasText: '同期後のメッセージ' });
    await parent.press('Shift+F10');
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const send = page.getByRole('button', { name: '暗号化して送信' });
    const draft = '応答が来ない場合の返信';
    await composer.fill(draft);
    await page.evaluate(() => window.dmInboxQa.loseNextReceipt(true));
    await send.click();
    await page.waitForFunction(() => window.dmInboxQa.sendStarted());
    const message = page.locator('article').filter({ hasText: draft });
    await message.getByRole('status').getByText('送信中', { exact: true }).waitFor();
    assert.equal(await message.locator('[data-message-menu-anchor]').count(), 0);
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 0);
    assert.equal(await composer.inputValue(), '');
    const second = '返信のあとに続けて送信';
    await composer.fill(second);
    await composer.press('Enter');
    const following = page.locator('article').filter({ hasText: second });
    await following.getByRole('status').getByText('送信待ち', { exact: true }).waitFor();
    await composer.fill('まだ送らない下書き');
    if (early) await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.evaluate(() => window.dmInboxQa.failReceipt());
    if (!early) {
      await message.getByRole('status').getByText('送信未確認', { exact: true }).waitFor();
      assert.equal(await composer.inputValue(), 'まだ送らない下書き');
      assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 1);
      await page.getByRole('button', { name: '送信を再確認' }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    }
    await message.locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
    await following.locator('[data-message-menu-anchor]').waitFor({ state: 'attached' });
    assert.equal(await message.count(), 1);
    assert.equal(await message.getByRole('status').count(), 0);
    assert.equal(await composer.inputValue(), 'まだ送らない下書き');
    // One interrupted send, one receipt check for its ID, and one following send.
    assert.deepEqual(await page.evaluate(() => [window.dmInboxQa.writes(), window.dmInboxQa.deliveryAttempts()]), [2, 3]);
  } finally { await page.close(); }
});

test('hidden DM coalesces other tab history changes until foreground', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(() => window.dmInboxQa.finish());
    await page.getByText('同期後のメッセージ', { exact: true }).waitFor();
    const reads = () => page.evaluate(() => window.dmInboxQa.historyReads());
    const start = await reads();
    await page.evaluate(async () => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      const name = JSON.stringify(['demo-covo-dm-fixture-(default)', 'local', 'local__peer', 'dm-history']);
      const source = new BroadcastChannel(name);
      const observer = new BroadcastChannel(name);
      let count = 0;
      await new Promise<void>((done) => {
        observer.onmessage = () => { if (++count === 10) done(); };
        for (let i = 0; i < 10; i++) source.postMessage('history-changed');
      });
      source.close();
      observer.close();
    });
    assert.equal(await reads() - start, 0);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction((before) => window.dmInboxQa.historyReads() > before, start, { timeout: 2000 });
    assert.equal(await reads() - start, 1);
    assert.equal(await page.evaluate(() => window.dmInboxQa.subscribes()), 1);
  } finally { await page.close(); }
});

test('the DM screen waits for queued retractions and offers retry after a failed sync', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(() => window.dmInboxQa.partial());
    await page.getByRole('status').getByText(/暗号化履歴を同期/).waitFor();
    assert.equal(await page.getByText('取り消し前の本文').count(), 0);
    await page.evaluate(() => window.dmInboxQa.interrupt());
    await page.getByRole('alert').getByText(/同期が中断/).waitFor();
    await page.getByRole('button', { name: '履歴の同期を再試行' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 2);
    await page.evaluate(() => window.dmInboxQa.finish());
    await page.getByText('同期後のメッセージ', { exact: true }).waitFor();
    assert.equal(await page.getByText('取り消し前の本文').count(), 0);
    await page.getByRole('button', { name: 'ピン留め一覧' }).waitFor();
  } finally { await page.close(); }
});

test('a DM draft stays a reply when the other participant retracts its target', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(() => window.dmInboxQa.showOriginal());
    const original = page.locator('article').filter({ hasText: '取り消し前の本文' });
    await original.press('Shift+F10');
    await page.getByRole('button', { name: '返信', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await composer.fill('相手の投稿への下書き');
    await page.evaluate(() => window.dmInboxQa.finish());
    await original.waitFor({ state: 'detached' });
    await page.getByText(/返信元を表示できません/).waitFor();
    await composer.press('Enter');
    assert.equal(await composer.inputValue(), '相手の投稿への下書き');
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 0);
    assert.equal(await page.getByRole('button', { name: '暗号化して送信' }).isEnabled(), false);
    await page.getByRole('button', { name: '返信を取り消す' }).click();
    assert.equal(await composer.inputValue(), '相手の投稿への下書き');
    assert.equal(await page.getByRole('button', { name: '暗号化して送信' }).isEnabled(), true);
  } finally { await page.close(); }
});

test('DM reaction and retraction preview roll back after a lost receipt and retry without duplicate writes', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(url + '?dmSync');
    await page.getByLabel('端末用パスフレーズ').fill('sample test passphrase only');
    await page.getByRole('button', { name: 'DM の鍵を開く' }).click();
    await page.waitForFunction(() => window.dmInboxQa.subscribes() === 1);
    await page.evaluate(() => { window.dmInboxQa.loseNextReceipt(true); return window.dmInboxQa.finish(true); });
    const own = page.locator('article').filter({ has: page.getByText('自分から送った本文', { exact: true }) });
    const reply = page.locator('article').filter({ hasText: '相手からの返信' });
    const menu = own;
    await menu.press('Shift+F10');
    await page.getByRole('button', { name: '👍 でリアクション' }).click();
    const reaction = own.getByRole('button', { name: '👍 1件' });
    await reaction.waitFor();
    assert.equal(await reaction.isDisabled(), true);
    await page.waitForFunction(() => window.dmInboxQa.sendStarted());
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 0);
    await page.evaluate(() => window.dmInboxQa.failReceipt());
    await reaction.waitFor({ state: 'detached' });
    const retry = page.getByRole('button', { name: '送信を再確認' });
    await retry.click();
    await reaction.waitFor();
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 1);
    await page.evaluate(() => window.dmInboxQa.loseNextReceipt(true));
    await menu.press('Shift+F10');
    await page.getByRole('button', { name: '送信を取り消す' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '送信を取り消す' }).click();
    await own.waitFor({ state: 'detached' });
    await reply.getByText('返信元の削除を確認中…').waitFor();
    await page.waitForFunction(() => window.dmInboxQa.sendStarted());
    await page.evaluate(() => window.dmInboxQa.failReceipt());
    await own.waitFor();
    await reaction.waitFor();
    await reply.getByRole('button', { name: /自分から送った本文/ }).waitFor();
    await retry.click();
    await own.waitFor({ state: 'detached' });
    await reply.getByText('返信元のメッセージは削除されました').waitFor();
    assert.equal(await page.evaluate(() => window.dmInboxQa.writes()), 2);
  } finally { await page.close(); }
});

test('media attachments default to a smaller photo and require explicit opt-in to the original', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  try {
    await page.goto(url + '?attachments');
    const png = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 200;
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'rebeccapurple';
      context.fillRect(0, 0, 190, 200);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), 'image/png'));
      // Pad the small fixture to simulate PNG exports with large metadata.
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    const photo = Buffer.concat([Buffer.from(png), Buffer.alloc(1024)]);
    const fileInput = page.getByLabel('確認用ファイル');
    await fileInput.setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: photo });
    const panel = page.getByRole('region', { name: '送信する添付ファイル' });
    const original = panel.getByRole('button', { name: 'オリジナル', exact: true });
    const compressed = panel.getByRole('button', { name: '圧縮', exact: true });
    const send = panel.getByRole('button', { name: '暗号化して添付を送信' });
    assert.equal(await compressed.getAttribute('aria-pressed'), 'true');
    assert.equal(await original.getAttribute('aria-pressed'), 'false');
    await panel.getByRole('status').filter({hasText:/→/}).waitFor();
    await send.click();
    const sent = page.getByLabel('送信内容');
    const [name, bytes] = (await sent.textContent())!.split(':');
    assert.equal(name, 'photo.webp');
    assert.ok(Number(bytes) < photo.length);
    await original.click();
    await send.click();
    assert.equal(await sent.textContent(), 'photo.png:' + photo.length + ':image/png');

    await fileInput.setInputFiles({ name: 'animation.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
    await panel.getByRole('status').getByText(/圧縮を利用できません/).waitFor();
    assert.equal(await compressed.getAttribute('aria-pressed'), 'true');
    assert.ok(await send.isDisabled());
    await original.click();
    await send.click();
    assert.equal(await sent.textContent(), 'animation.gif:6:image/gif');
    const bounds = await panel.boundingBox();
    assert.ok(bounds && bounds.width <= 360);
    assert.equal(await panel.evaluate((node) => getComputedStyle(node).animationName), 'none');
  } finally { await page.close(); }
});

test('a short video is recompressed locally before send', { skip: !process.env.COVO_ATTACHMENT_TEST_VIDEO }, async () => {
  const { readFile, writeFile } = await import('node:fs/promises');
  const source = await readFile(process.env.COVO_ATTACHMENT_TEST_VIDEO!);
  const page = await browser.newPage();
  try {
    await page.goto(url + '?attachments');
    await page.getByLabel('確認用ファイル').setInputFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer: source });
    const panel = page.getByRole('region', { name: '送信する添付ファイル' });
    await panel.getByRole('status').getByText(/→/).waitFor({ timeout: 17_000 });
    await panel.getByRole('button', { name: '暗号化して添付を送信' }).click();
    const result = await page.evaluate(async () => {
      const file = (window as unknown as { attachmentFixtureResult: File }).attachmentFixtureResult;
      return { type: file.type, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) };
    });
    assert.match(result.type, /^video\/(mp4|webm)/);
    assert.ok(result.bytes.length > 1024 && result.bytes.length < source.length);
    if (process.env.COVO_ATTACHMENT_TEST_OUTPUT) {
      await writeFile(process.env.COVO_ATTACHMENT_TEST_OUTPUT, Uint8Array.from(result.bytes));
    }
  } finally { await page.close(); }
});

for (const engine of [chromium, firefox, webkit]) {
  test(engine.name() + ' attachment preview uses one read, never executes text and handles expired and unsupported files', async () => {
    const session = engine === chromium ? browser : await engine.launch();
    const page = await session.newPage({ viewport: { width: 360, height: 780 } });
    const reads = () => page.evaluate(() => (window as unknown as { previewQA: { reads: number } }).previewQA.reads);
    const open = (name: string) => page.getByRole('button', { name: name + ' をプレビュー' }).click();
    const dialog = page.getByRole('dialog');
    try {
      await page.addInitScript(() => {
        const revoke = URL.revokeObjectURL.bind(URL);
        const revoked: string[] = [];
        Object.assign(window, { revokedAttachmentURLs: revoked });
        URL.revokeObjectURL = (address) => {
          revoked.push(address);
          revoke(address);
        };
      });
      await page.goto(url + '?preview');
      await page.getByRole('button', { name: 'sample.html をプレビュー' }).waitFor();
      assert.equal(await reads(), 0);
      assert.equal(await page.getByRole('button', { name: 'archive.zip をプレビュー' }).count(), 0);
      await open('sample.html');
      await dialog.getByText('<script>document.body.dataset.attachmentExecuted = 1</script>', { exact: true }).waitFor();
      assert.equal(await page.locator('body').getAttribute('data-attachment-executed'), null);
      const saved = page.waitForEvent('download');
      await dialog.getByRole('button', { name: '表示中のファイルを保存' }).click();
      assert.equal((await saved).suggestedFilename(), 'sample.html');
      assert.equal(await reads(), 1);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await open('sample.png');
      const image = dialog.getByRole('img', { name: 'sample.png' });
      await image.waitFor();
      const blob = await image.getAttribute('src');
      assert.ok(blob?.startsWith('blob:'));
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 1);
      await dialog.getByRole('button', { name: 'プレビューを閉じる' }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.waitForFunction((address) =>
        (window as unknown as { revokedAttachmentURLs: string[] }).revokedAttachmentURLs.includes(address), blob!);
      await open('sample.wav');
      const audio = dialog.locator('audio[controls]');
      const unavailable = dialog.getByText('このブラウザーでは表示・再生できません。');
      await audio.or(unavailable).waitFor();
      if (engine !== webkit) {
        await page.waitForFunction(() => (document.querySelector<HTMLAudioElement>('dialog audio')?.readyState ?? 0) >= 1);
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await open('broken.mp4');
      await dialog.getByText('このブラウザーでは表示・再生できません。').waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      assert.equal(await reads(), 4);
      await open('expired.txt');
      await page.getByRole('alert').filter({ hasText: '保存期間の3日' }).waitFor();
      assert.equal(await reads(), 4);
      await open('legacy.txt');
      await page.getByRole('alert').filter({ hasText: '添付を取得できません' }).waitFor();
      assert.equal(await reads(), 5);
      const videoFixture = process.env.COVO_ATTACHMENT_TEST_VIDEO;
      if (videoFixture && engine === chromium) {
        await page.route('**/test-video.mp4', (route) => route.fulfill({ path: videoFixture, contentType: 'video/mp4' }));
        await open('sample.mp4');
        await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('dialog video')?.videoWidth! > 0);
        await page.locator('dialog video').evaluate((video: HTMLVideoElement) => video.play());
        await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('dialog video')?.currentTime! > 0);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await reads(), 6);
      }
    } finally {
      await page.close();
      if (session !== browser) await session.close();
    }
  });
}

test('console directory requests one page on demand and resolves the selected account', async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' });
  const requests: object[] = [];
  try {
    await page.route('**/test-platform/platform/servers?*', route => route.fulfill({json:{
      servers:[], next:null, canModerate:false, capabilities:{canList:true, canRestrictAccounts:true},
    }}));
    await page.route('**/test-platform/platform/access', route => {
      const payload = route.request().postDataJSON();
      requests.push(payload);
      if (payload.op === 'account') return route.fulfill({json:{uid:'SampleUser',displayName:'見本ユーザー',mode:'active',until:0,limits:{},revision:0}});
      return route.fulfill({json:payload.after ? {users:[]} : {
        users:[{uid:'SampleUser',displayName:'見本ユーザー',username:'sample'}], next:'SampleUser',
      }});
    });
    await page.goto(url + '?platform');
    await page.getByRole('button',{name:'登録と利用制限'}).click();
    assert.deepEqual(requests,[]);
    await page.getByRole('button',{name:'一覧を表示'}).click();
    await page.getByRole('button',{name:/見本ユーザー.*sample/}).click();
    await page.getByRole('paragraph').filter({hasText:/^利用可能$/}).waitFor();
    await page.getByRole('button',{name:'次のページ'}).click();
    await page.getByText('表示できるユーザーはいません。').waitFor();
    assert.deepEqual(requests,[{op:'users',after:''},{op:'account',uid:'SampleUser'},{op:'users',after:'SampleUser'}]);
    assert.equal(await page.locator('.control-shell').evaluate(el => el.scrollWidth <= el.clientWidth),true);
  } finally { await page.close(); }
});

test('account settings share a permission check across tabs and remounts', async () => {
  for (const allowed of [true,false]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    let checks = 0;
    try {
      await page.route('**/test-platform/platform/servers?*', route => {
        checks++;
        return allowed ? route.fulfill({status:204}) : route.fulfill({json:{allowed:false}});
      });
      await page.goto(url+'?platformSettings');
      const button = (name: string) => page.getByRole('button', {name, exact:true});
      await button('設定を開く').click();
      const firstCheck = page.waitForResponse('**/test-platform/platform/servers?*');
      await button('マイアカウント').click();
      assert.equal((await firstCheck).status(),allowed?204:200);
      const link = page.getByRole('link',{name:'運営コンソール'});
      if (allowed) await link.waitFor();
      else assert.equal(await link.count(),0);
      await button('設定一覧に戻る').click();
      await button('アプリ情報').click();
      await page.getByText(/^バージョン /).waitFor();
      assert.equal(await page.locator('a[href="/?preview=ui"]').count(),0);
      await button('設定一覧に戻る').click();
      await button('マイアカウント').click();
      if (allowed) await link.waitFor();
      await button('設定を閉じる').click();
      await button('設定を開く').click();
      await button('マイアカウント').click();
      if (allowed) await link.waitFor();
      await page.waitForTimeout(200);
      assert.equal(checks,1);
    } finally { await page.close(); }
  }
});

test('phone WebKit sends a diagnostic once and the console reads the same stored report', {timeout:30000}, async () => {
  const {createRequire} = await import('node:module');
  const workerRequire = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url));
  const {Miniflare, convertV4MiniflareOptions} = workerRequire('miniflare');
  const {build} = workerRequire('esbuild');
  const bundle = await build({bundle:true, write:false, format:'esm', stdin:{
    resolveDir:process.cwd(), contents:
      "export { DiagnosticInbox } from './security-server/diagnosticInbox.ts';" +
      "export default { fetch(request, env) { return env.INBOX.get(env.INBOX.idFromName('test')).fetch(request); }};",
  }});
  const inbox = new Miniflare(convertV4MiniflareOptions({
    modules:true, script:bundle.outputFiles[0].text,
    durableObjects:{INBOX:{className:'DiagnosticInbox',useSQLite:true}},
  }));
  const phone = await webkit.launch();
  try {
    for (const standalone of [false,true]) {
      const page = await phone.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:standalone?'reduce':'no-preference'});
      page.setDefaultTimeout(6000);
      const uid=standalone?'pwa-reporter':'safari-reporter';
      const requests: string[]=[];
      await page.addInitScript(value=>Object.defineProperty(navigator,'standalone',{value,configurable:true}),standalone);
      await page.route('**/test-platform/**', async route=>{
        const path=new URL(route.request().url()).pathname;
        requests.push(path);
        if(path.endsWith('/servers')) return route.fulfill({json:{servers:[],next:null,canModerate:false,capabilities:{canReadDiagnostics:true}}});
        const data=route.request().postDataJSON();
        const manage=path.endsWith('/platform/diagnostics');
        const response=await inbox.dispatchFetch('https://inbox.local/'+(manage?'manage':'submit'),{
          method:'POST',body:JSON.stringify(manage?data:{uid,submission:data}),
        });
        const json=await response.json();
        return route.fulfill({status:manage?response.status:json.status,json});
      });
      await page.goto(url+'?diagnostics&send');
      await page.getByRole('button',{name:'診断内容を確認'}).waitFor();
      await page.evaluate(()=>{
        document.dispatchEvent(new SecurityPolicyViolationEvent('securitypolicyviolation',{effectiveDirective:'connect-src',blockedURI:'https://example.invalid/secret'}));
        console.warn('Cross-Origin-Opener-Policy policy would block the window.closed call.');
      });
      await page.getByRole('button',{name:'診断内容を確認'}).tap();
      assert.equal(requests.length,0);
      await page.getByRole('button',{name:'この診断を送信'}).tap();
      await page.getByRole('status').getByText(/診断を送信しました/).waitFor();
      assert.equal(requests.filter(path=>path.endsWith('/diagnostics')).length,1);
      await page.goto(url+'?platform');
      await page.getByRole('button',{name:'診断情報',exact:true}).tap();
      await page.getByText(new RegExp(uid)).waitFor();
      await page.getByText(/エラーの内訳/).first().tap();
      await page.getByText(/ブラウザーが通信をブロック/).first().waitFor();
      await page.getByText(/認証ウィンドウの状態確認を制限/).first().waitFor();
      assert.equal(requests.filter(path=>path.endsWith('/platform/diagnostics')).length,1);
      assert.equal(await page.locator('.control-shell').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      await page.close();
    }
  } finally { await phone.close(); await inbox.dispose(); }
});

test('phone push settings use permission on demand and save only changes',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  const ops:string[]=[];
  try {
    page.setDefaultTimeout(6000);
    await page.goto(url+'?platformSettings');
    await page.evaluate('window.__name = f=>f');
    await page.evaluate(()=>{
      let current:object|null=null;
      Object.defineProperty(window,'Notification',{value:{permission:'granted',requestPermission:async()=>'granted'}});
      Object.defineProperty(window,'PushManager',{value:class{}});
      Object.defineProperty(navigator,'serviceWorker',{value:{getRegistration:async()=>({active:true,pushManager:{
        getSubscription:async()=>current,subscribe:async()=>current={endpoint:'https://fcm.googleapis.com/fcm/send/example-123456789000',unsubscribe:async()=>{current=null;return true;}}
      }})}});
    });
    await page.route('**/test-platform/push',r=>{
      const {op}=r.request().postDataJSON();ops.push(op);
      return r.fulfill({json:op==='key'?{key:'A'.repeat(87)}:{}});
    });
    const tap=(name:string)=>page.getByRole('button',{name,exact:true}).tap();
    await tap('設定を開く');await tap('通知');
    assert.equal(ops.length,0);
    await tap('通知を有効にする');
    await page.getByRole('switch',{name:'サーバー',exact:true}).tap();
    await tap('テスト通知を送る');
    await tap('この端末の通知を解除');
    await page.getByRole('button',{name:'通知を有効にする',exact:true}).waitFor();
    assert.deepEqual(ops,['key','save','update','test','remove']);
  }finally{await page.close();}
});

test('diagnostic default batches a burst, strips URLs and sends only new occurrences',async()=>{
  const page=await browser.newPage();
  try {
    await page.goto(url+'?diagnostics');
    await page.getByRole('button',{name:'診断内容を確認'}).waitFor();
    const reports=await page.evaluate(async()=>{
      const path='/src/security/autoDiagnostics.ts';
      const {setEnabled,watchReports}=await import(/* @vite-ignore */ path);
      const results:unknown[]=[];
      const stop=watchReports('test',async(value:unknown)=>results.push(value));
      for(let i=0;i<3;i++) document.dispatchEvent(new SecurityPolicyViolationEvent('securitypolicyviolation',{effectiveDirective:'connect-src',blockedURI:'https://private.invalid/secret'}));
      setEnabled('test',true);
      await new Promise(r=>setTimeout(r,3500));
      console.error('secret');
      await new Promise(r=>setTimeout(r,1800));
      console.error('secret again');
      await new Promise(r=>setTimeout(r,1500));
      stop(); return JSON.stringify(results);
    });
    assert.equal(JSON.parse(reports).length,2);
    assert.deepEqual(JSON.parse(reports)[1].report.errors.map((e:{code:string})=>e.code),['error']);
    assert.equal(JSON.parse(reports)[0].report.errors.find((e:{code:string})=>e.code==='csp-connect').count,3);
    assert.doesNotMatch(reports,/private.invalid|secret/);
  } finally {await page.close();}
});

test('diagnostic events wait for reconnect and honor opt out, with no periodic checks',async()=>{
  const page=await browser.newPage();
  try {
    await page.goto(url+'?diagnostics');
    await page.getByRole('button',{name:'診断内容を確認'}).waitFor();
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now()+500));
    await page.evaluate(async()=>{
      const path='/src/security/autoDiagnostics.ts';
      const api=await import(/* @vite-ignore */ path);
      const out:unknown[]=[];
      Object.assign(window,{out,api});
      api.setEnabled('offline',true);
      api.watchReports('offline',async(value:unknown)=>out.push(value));
      Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
      console.error('fixture');
    });
    const count=()=>page.evaluate(()=>Reflect.get(window,'out').length);
    await page.clock.fastForward(60000);
    assert.equal(await count(),0);
    await page.evaluate(()=>{
      Object.defineProperty(navigator,'onLine',{value:true,configurable:true});
      window.dispatchEvent(new Event('online'));
    });
    await page.clock.fastForward(1100);
    await page.waitForFunction(()=>Reflect.get(window,'out').length===1,undefined,{polling:'raf',timeout:3000});
    await page.clock.fastForward(3600000);
    assert.equal(await count(),1);
    await page.evaluate(()=>{
      console.warn('fixture');
      Reflect.get(window,'api').setEnabled('offline',false);
    });
    await page.clock.fastForward(600000);
    assert.equal(await count(),1);
  }finally{await page.close();}
});

test('diagnostic retry waits for an event and keeps the same id after a lost response',async()=>{
  const page=await browser.newPage();
  try {
    await page.goto(url+'?diagnostics');
    await page.getByRole('button',{name:'診断内容を確認'}).waitFor();
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now()+500));
    await page.evaluate(async()=>{
      const path='/src/security/autoDiagnostics.ts';
      const api=await import(/* @vite-ignore */ path);
      const out:string[]=[];
      Object.assign(window,{out});
      if(!api.enabled('retry')) throw new Error('Expected default on');
      api.watchReports('retry',async(value:unknown)=>{
        out.push(JSON.stringify(value));
        if(out.length===1) throw new Error('lost');
      });
      console.assert(false,'private message');
    });
    const sent=()=>page.evaluate(async()=>{
      await navigator.locks.request('covo:auto-diagnostic:retry:budget',()=>{});
      return Reflect.get(window,'out') as string[];
    });
    await page.clock.fastForward(1200);
    const first=await sent();
    assert.equal(first.length,1);
    assert.doesNotMatch(first[0],/private message/);
    await page.clock.fastForward(90000);
    assert.deepEqual(await sent(),first);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.clock.fastForward(1200);
    assert.deepEqual(await sent(),[first[0],first[0]]);
    await page.clock.fastForward(120000);
    assert.equal((await sent()).length,2);
  }finally{await page.close();}
});

test('push read acknowledges only visible recent incoming rows once, never under a dialog',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:700}});
  const calls:any[]=[];
  try{
    await page.route('**/test-platform/push',route=>{
      calls.push(route.request().postDataJSON());
      return route.fulfill({status:204});
    });

    await page.goto(url+'?pushRead');
    await page.getByText('private 11').waitFor();
    const rows=await page.locator('[data-chat-row]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-chat-row')));
    await page.waitForTimeout(450);
    assert.equal(calls.length,0);
    assert.equal(await page.evaluate(()=>localStorage.getItem('covo.read.v1.push')),null);
    await page.evaluate(()=>document.querySelector('dialog')!.close());
    await page.waitForTimeout(550);
    assert.deepEqual(calls,[{op:'read',events:rows.slice(8,10)}]);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('covo.read.v1.push')!).ids[0]),rows.at(-1));
    await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));document.querySelector('.covo-history')!.scrollTop=0;});
    await page.waitForTimeout(600);
    assert.deepEqual(calls.slice(1),[{op:'read',events:rows.slice(0,4)}]);
    await page.evaluate(()=>{document.querySelector('.covo-history')!.scrollTop=1000;});
    await page.waitForTimeout(650);
    assert.equal(calls.length,2);
  }finally{await page.close();}
});

test('a failed read can retry on focus once without polling or scroll storms',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:700}});
  const calls:string[][]=[];
  try{
    await page.route('**/test-platform/push',route=>{
      calls.push(route.request().postDataJSON().events);
      return route.fulfill({status:503});
    });
    await page.goto(url+'?pushRead');
    await page.getByText('private 11').waitFor();
    const first=page.waitForResponse('**/test-platform/push',{timeout:4000});
    await page.evaluate(()=>document.querySelector('dialog')!.close());
    await first;
    await page.waitForTimeout(600);
    assert.equal(calls.length,1);
    for(let i=0;i<2;i++){
      await page.evaluate(()=>{for(let j=0;j<10;j++)window.dispatchEvent(new Event('focus'));});
      await page.waitForTimeout(850);
    }
    assert.equal(calls.length,2);
    assert.deepEqual(calls[0],calls[1]);
  }finally{await page.close();}
});

test('signup handle survives reload during approval, belongs only to that UID and clears on completion',async()=>{
  const page=await browser.newPage();
  try{
    await page.goto(url+'?registration');
    await page.evaluate(async()=>{
      const path='/src/signup.ts';
      const draft=await import(/* @vite-ignore */path);
      draft.rememberSignup('pending-one','private-name','example_id');
      draft.clearSignup();
    });
    await page.reload();
    assert.deepEqual(await page.evaluate(async()=>{
      const path='/src/signup.ts';
      const draft=await import(/* @vite-ignore */path);
      draft.clearSignup('pending-two');
      const mine=draft.pendingSignup('pending-one');
      const other=draft.pendingSignup('pending-two');
      draft.clearSignup('pending-one');
      return [mine?.handle,mine?.displayName,!!other,!!draft.pendingSignup('pending-one')];
    }),['example_id','',false,false]);
  }finally{await page.close();}
});

test('verified standard registration can be approved without a separate key step', async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  try{
    const {createDeviceVault,accountKeyFingerprint}=await import('../../../../src/crypto/deviceKeys');
    const {verifyContact}=await import('../../../../src/crypto/contactProof');
    const applicants=await Promise.all(['OrdinaryApproved','OrdinarySecond','OrdinaryThird'].map(async uid=>({
      uid,email:uid.toLowerCase()+'@example.test',verifiedDevice:(await createDeviceVault(uid,'browser integration fixture passphrase')).publicKeys,
    })));
    const [{uid,verifiedDevice:keys}]=applicants;
    const operations:any[]=[];
    await page.route('**/test-platform/platform/servers?*',route=>route.fulfill({json:{
      servers:[],next:null,capabilities:{canList:true,canManageRegistration:true,canRestrictAccounts:true},
    }}));
    await page.route('**/test-platform/platform/access',route=>{
      const action=route.request().postDataJSON();
      if(action.op==='settings')return route.fulfill({json:{mode:'approval',revision:0,
        applications:applicants.map(applicant=>({...applicant,at:Date.now()}))}});
      operations.push(action);
      return route.fulfill({status:204});
    });
    await page.clock.install();
    await page.goto(url+'?platform');
    const anchor=await page.evaluate(()=>(window as any).prepareTestSigner());
    await page.getByRole('button',{name:'登録と利用制限'}).click();
    await page.getByText('メール確認済み · 鍵の準備完了',{exact:false}).first().waitFor();
    await page.getByRole('button',{name:'承認',exact:true}).first().click();
    assert.equal(await page.getByRole('textbox',{name:'変更理由（監査ログに記録）'}).count(),0);
    await page.getByRole('button',{name:'本人確認して保存'}).click();
    await page.getByText('登録と初回DMの鍵確認を承認しました。').waitFor();
    assert.equal(operations.length,1);
    assert.equal(operations[0].op,'resolveApplication');
    assert.equal(operations[0].inviteProof.inviteDevice,keys.deviceId);
    assert.equal(await verifyContact(anchor.scope,uid,await accountKeyFingerprint(keys),operations[0].inviteProof,Date.now(),[anchor]),'verified');
    await page.getByRole('button',{name:'承認',exact:true}).first().click();
    await page.getByRole('button',{name:'承認を保存',exact:true}).click();
    await page.getByText('登録と初回DMの鍵確認を承認しました。').waitFor();
    assert.equal(operations.length,2);
    assert.deepEqual(await page.evaluate(()=>window.groupQA.platformActions()),['reauthenticate']);
    await page.clock.fastForward(301000);
    await page.getByRole('button',{name:'承認',exact:true}).click();
    await page.getByRole('button',{name:'本人確認して保存'}).click();
    await page.getByText('登録と初回DMの鍵確認を承認しました。').waitFor();
    assert.equal(operations.length,3);
    assert.deepEqual(await page.evaluate(()=>window.groupQA.platformActions()),['reauthenticate','reauthenticate']);
  }finally{await page.close();}
});

test('Japanese verification page consumes a code only on explicit confirmation',async()=>{
  const page=await browser.newPage({viewport:{width:360,height:740}});
  try{
    await page.goto(url+'?verifyEmail');
    await page.getByRole('heading',{name:'メールアドレスの確認'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.groupQA.platformActions()),[]);
    await page.getByRole('button',{name:'メールアドレスを確認する'}).click();
    await page.getByRole('status').getByText(/確認が完了しました/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.groupQA.platformActions()),['email-confirmation']);
    await page.goto(url+'?verifyEmail&invalid');
    await page.getByRole('button',{name:'メールアドレスを確認する'}).click();
    await page.getByRole('alert').getByText(/無効か期限切れ/).waitFor();
  }finally{await page.close();}
});
