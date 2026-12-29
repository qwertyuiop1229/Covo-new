import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { chromium, firefox, webkit } from 'playwright';
import { build, preview } from 'vite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { after } from 'node:test';

let demoDir: string | undefined;
async function demoServer() {
  if (!demoDir) {
    demoDir = mkdtempSync(join(tmpdir(), 'covo-demo-'));
    await build({ logLevel:'error', define:{'import.meta.env.VITE_COVO_DEMO_ONLY':'"1"'}, build:{outDir:demoDir} });
  }
  return preview({configFile:false, logLevel:'error',build:{outDir:demoDir},preview:{host:'127.0.0.1',port:0}});
}
after(() => { if(demoDir) rmSync(demoDir,{recursive:true,force:true}); });

test('a PWA update and a compatible rollback wait for the user in each tab', { timeout: 45_000 }, async (t) => {
  const index = readFileSync('dist/index.html', 'utf8');
  const worker = readFileSync('dist/sw.js', 'utf8');
  const indexRevision = /(url:"index\.html",revision:")[^"]+/;
  assert.match(worker, indexRevision);
  let release = 'first';
  const server = await preview({ configFile: false, logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0 }, plugins: [{
      name: 'local-release-switch',
      configurePreviewServer({ middlewares }) {
        middlewares.use((request, response, next) => {
          const path = request.url?.split('?')[0];
          if (path !== '/' && path !== '/index.html' && path !== '/sw.js') return next();
          response.setHeader('Cache-Control', 'no-store');
          response.setHeader('Content-Type', path === '/sw.js' ? 'text/javascript' : 'text/html');
          response.end(path === '/sw.js' ? worker.replace(indexRevision, '$1' + release)
            : index.replace('</head>', `<meta name="fixture-release" content="${release}"></head>`));
        });
      },
    }],
  });
  t.after(() => new Promise<void>((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve())));
  const origin = 'http://127.0.0.1:' + (server.httpServer.address() as AddressInfo).port;
  const engine = process.env.COVO_TEST_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.route(/^(?:https?):\/\/(?!127\.0\.0\.1:)/, (route) => route.abort());
  const first = await context.newPage();
  const other = await context.newPage();
  const currentRelease = (page: typeof first) => page.locator('meta[name="fixture-release"]').getAttribute('content');
  await first.goto(origin);
  await first.waitForFunction(() => !!navigator.serviceWorker.controller);
  await other.goto(origin);
  const form = other.locator('input[type="email"]').first();
  await form.fill('local-draft@example.test');
  for (const [from, to] of [['first', 'second'], ['second', 'first']]) {
    release = to;
    await first.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
    const update = first.getByRole('button', { name: '今すぐ更新' });
    await update.waitFor();
    assert.equal(await currentRelease(first), from);
    assert.equal(await currentRelease(other), 'first');
    assert.equal(await form.inputValue(), 'local-draft@example.test');
    if (to === 'second') {
      const reopened = await context.newPage();
      await reopened.goto(origin);
      assert.equal(await currentRelease(reopened), 'first');
      await reopened.getByRole('button', { name: '今すぐ更新' }).waitFor();
      await reopened.close();
      const retry = await context.newPage();
      const recovery = await retry.goto(origin + '/?covo-retry=1');
      assert.ok(recovery && !recovery.fromServiceWorker());
      assert.equal(await currentRelease(retry), to);
      await retry.close();
      await first.evaluate(() => {
        const workers = navigator.serviceWorker;
        Object.defineProperty(workers, 'getRegistration', { configurable: true, value() { return Promise.reject(new Error('temporarily unavailable')); } });
      });
      await update.click();
      await first.getByRole('alert').filter({ hasText: /更新を確認できません/ }).waitFor({ timeout: 2500 });
      await first.evaluate(async () => {
        Reflect.deleteProperty(navigator.serviceWorker, 'getRegistration');
        const timer = window.setTimeout.bind(window);
        window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
          timer(fn, delay === 12000 ? 150 : delay, ...args)) as typeof window.setTimeout;
        const waiting = (await navigator.serviceWorker.getRegistration())?.waiting;
        if (!waiting) throw new Error('Expected installed update');
        Object.defineProperty(waiting, 'postMessage', { configurable: true, value() {} });
      });
      await update.click();
      await first.getByRole('alert').filter({ hasText: /更新を確認できません/ }).waitFor({ timeout: 2500 });
      assert.ok(await update.isEnabled());
      assert.equal(await currentRelease(first), from);
      await first.evaluate(async () => {
        const waiting = (await navigator.serviceWorker.getRegistration())?.waiting;
        if (waiting) Reflect.deleteProperty(waiting, 'postMessage');
      });
      await context.setOffline(true);
      await first.getByText(/オフラインです。接続が戻ってから/).waitFor({ timeout: 3000 });
      assert.ok(await update.isDisabled());
      assert.equal(await currentRelease(first), from);
      await context.setOffline(false);
      await first.getByText(/オフラインです。接続が戻ってから/).waitFor({ state: 'detached' });
    }
    await update.click();
    await first.waitForFunction((version) => document.querySelector('meta[name="fixture-release"]')?.getAttribute('content') === version, to, {timeout: 6500}).catch(async (error) => {
      t.diagnostic(JSON.stringify({ to, data: await first.evaluate(async () => ({
        online: navigator.onLine, version: document.querySelector('meta[name=fixture-release]')?.getAttribute('content'),
        waiting: (await navigator.serviceWorker?.getRegistration())?.waiting?.state, update: document.querySelector('aside')?.textContent,
        title: document.title,
      })).catch(() => null) }));
      throw error;
    });
    await other.getByRole('button', { name: '今すぐ更新' }).waitFor();
    assert.equal(await currentRelease(other), 'first');
    assert.equal(await form.inputValue(), 'local-draft@example.test');
  }
});

test('production CSP permits the app and WASM, and the service worker reloads it offline', { timeout: 45_000 }, async () => {
  const [, ...entries] = readFileSync('dist/_headers', 'utf8').trimEnd().split('\n\n')[0].split('\n');
  const headers = Object.fromEntries(entries.map((line) => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  }));
  const previewServer = await preview({ configFile: false, logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0, headers } });
  try {
    const address = previewServer.httpServer.address() as AddressInfo;
    const url = 'http://127.0.0.1:' + address.port;
    const browser = await chromium.launch({ executablePath: process.env.COVO_CHROMIUM_PATH });
    try {
      const context = await browser.newContext({ reducedMotion: 'no-preference' });
      await context.route('**/*', (route) => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.addInitScript(() => {
        document.addEventListener('animationend', (event) => {
          if (event.animationName === 'covo-launch-out') {
            document.documentElement.dataset.launchFadeSeconds = String(event.elapsedTime);
          }
        }, true);
      });
      const response = await page.goto(url);
      assert.match(response?.headers()['content-security-policy'] ?? '', /frame-ancestors 'none'/);
      assert.equal(response?.headers()['x-content-type-options'], 'nosniff');
      await page.getByRole('button', { name: 'ログイン', exact: true }).waitFor({ timeout: 12_000 });
      await page.locator('#covo-launch').waitFor({ state: 'detached' });
      assert.equal(await page.locator('html').getAttribute('data-launch-fade-seconds'), '0.155');
      let resetRequests = 0;
      await page.route('**/v1/accounts:sendOobCode?*', async (route) => {
        if (route.request().method() === 'OPTIONS') {
          return route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': '*' } });
        }
        resetRequests++;
        assert.equal(route.request().postDataJSON().email, 'reset-fixture@example.test');
        return route.fulfill({ json: { email: 'reset-fixture@example.test' }, headers: { 'Access-Control-Allow-Origin': '*' } });
      });
      await page.getByRole('button', { name: 'ログインできない場合' }).click();
      assert.equal(resetRequests, 0);
      await page.getByRole('textbox', { name: '登録したメールアドレス' }).fill('reset-fixture@example.test');
      await page.getByRole('button', { name: 'パスワード再設定メールを送る' }).click();
      await page.getByRole('status').getByText(/再設定できるアカウントであれば/).waitFor();
      assert.equal(resetRequests, 1);
      assert.ok((await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content'))?.includes("object-src 'none'"));
      // DevTools evaluation bypasses script CSP. Load a same-origin fixture as a normal script.
      await page.route(url + '/policy-check.js', (route) => route.fulfill({
        contentType: 'text/javascript',
        body: `(async () => {
          let evalBlocked = false;
          try { window.Function('return 1')(); } catch (error) { evalBlocked = error instanceof EvalError; }
          const module = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
          document.documentElement.dataset.cspCheck = JSON.stringify({ evalBlocked, wasmCompiled: module instanceof WebAssembly.Module });
        })();`,
      }));
      await page.addScriptTag({ url: url + '/policy-check.js' });
      await page.waitForFunction(() => !!document.documentElement.dataset.cspCheck);
      const features = await page.locator('html').getAttribute('data-csp-check');
      assert.deepEqual(JSON.parse(features ?? '{}'), { evalBlocked: true, wasmCompiled: true });
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      const initial = await page.evaluate(async () => [
        ...performance.getEntriesByType('resource').map(r=>r.name),
        ...(await Promise.all((await caches.keys()).map(async k=>(await (await caches.open(k)).keys()).map(r=>r.url)))).flat()
      ]);
      assert.deepEqual(initial.filter(url=>/\/assets\/(App-|DiagnosticPreview-|PlatformConsole-)|\.wasm/.test(url)),[]);
      assert.doesNotMatch(await page.locator('body').innerText(), /トーク|チャット|メッセージ/);
      await context.setOffline(true);
      const offline = await page.reload();
      assert.equal(offline?.fromServiceWorker(), true);
      await page.getByRole('button', { name: 'ログイン', exact: true }).waitFor({ timeout: 12_000 });
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) => previewServer.httpServer.close((error) => error ? reject(error) : resolve()));
  }
});

test('settings navigation works at mobile and desktop widths', { timeout: 120_000 }, async () => {
  const server = await demoServer();
  const address = server.httpServer.address() as AddressInfo;
  const url = 'http://127.0.0.1:' + address.port;
  try {
    const browser = await chromium.launch({ executablePath: process.env.COVO_CHROMIUM_PATH });
    try {
      for (const width of [360, 1280]) {
        const mobile = width < 768;
        const context = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
        try {
          await context.route('**/*', (route) => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
          const page = await context.newPage();
          await page.goto(url);
          if (mobile) await page.getByRole('button', { name: '自分', exact: true }).click();
          await page.getByRole('button', { name: 'ユーザー設定', exact: true }).click();
          const settings = page.getByRole('dialog', { name: 'ユーザー設定' });
          const nav = settings.getByRole('navigation', { name: '設定項目' });
          const search = nav.getByRole('textbox', { name: '設定を検索' });
          await page.locator('#covo-launch').waitFor({ state: 'detached' });
          if (!mobile) {
            await nav.getByRole('button',{name:'アプリ情報',exact:true}).click();
            await settings.getByRole('button',{name:'更新を確認する',exact:true}).waitFor();
            assert.equal(await settings.getByRole('link',{name:'テストUIを開く'}).count(),0);
            assert.equal(await settings.getByText('サンプルの会話で表示や操作を試せます。').count(),0);
          }
          await search.fill('ハードウェアアクセラレーション');
          await nav.getByRole('status').waitFor();
          await search.fill('外観');
          const appearance = nav.getByRole('button', { name: '外観', exact: true });
          await appearance.click();
          if (mobile) {
            await settings.getByRole('heading', { name: '外観', level: 1 }).waitFor();
            assert.equal(await nav.isVisible(), false);
            await settings.getByRole('button', { name: '設定一覧に戻る' }).click();
          }
          await settings.getByRole('button', { name: '設定一覧に戻る' }).waitFor({ state: 'hidden' });
          assert.equal(await appearance.getAttribute('aria-current'), 'page');
          await nav.getByRole('button', { name: '検索をクリア' }).click();
          assert.equal(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
          await nav.getByRole('button', { name: 'メッセージ', exact: true }).click();
          const enter = settings.getByRole('switch', { name: 'Enterで送信' });
          assert.equal(await enter.getAttribute('aria-checked'), 'true');
          await enter.click();
          assert.equal(await enter.getAttribute('aria-checked'), 'false');
          if (mobile) await settings.getByRole('button', { name: '設定一覧に戻る' }).click();
          await nav.getByRole('button', { name: '通知', exact: true }).click();
          const unread = settings.getByRole('switch', { name: '未読バッジを表示' });
          assert.equal(await unread.getAttribute('aria-checked'), 'true');
          await unread.click();
          assert.equal(await unread.getAttribute('aria-checked'), 'false');
          if (mobile) await settings.getByRole('button', { name: '設定一覧に戻る' }).click();
          await nav.getByRole('button', { name: '診断情報', exact: true }).click();
          await settings.getByRole('button', { name: '診断内容を確認' }).click();
          await settings.getByText('診断データの内訳', { exact: true }).click();
          assert.equal(await settings.getByRole('button', { name: 'この診断を送信' }).count(), 0);
          const report = JSON.parse(await settings.getByTestId('diagnostic-json').textContent() ?? '');
          assert.equal(report.schema, 1);
          assert.equal(report.environment.browser, 'chrome');
          assert.equal(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
          await settings.getByRole('button', { name: '診断を閉じる' }).click();
          if (mobile) await settings.getByRole('button', { name: '設定一覧に戻る' }).click();
          if (process.env.COVO_SETTINGS_SCREENSHOTS) {
            await page.screenshot({ path: process.env.COVO_SETTINGS_SCREENSHOTS + '/covo-settings-' + width + '.png' });
          }
          await nav.getByRole('button', { name: 'ログアウト', exact: true }).click();
          await settings.getByRole('heading', { name: 'ログアウト' }).waitFor();
          await page.keyboard.press('Escape');
          await settings.getByRole('heading', { name: 'ログアウト' }).waitFor({ state: 'hidden' });
          await settings.getByRole('button', { name: '設定を閉じる' }).click();
          await settings.waitFor({ state: 'hidden' });
          if (mobile) {
            await page.getByRole('button', { name: '自分', exact: true }).click();
            assert.equal(await page.locator('.covo-dm-unread:visible').count(), 0);
          }
          await page.reload();
          if (mobile) await page.getByRole('button', { name: '自分', exact: true }).click();
          await page.getByRole('button', { name: 'ユーザー設定', exact: true }).click();
          await nav.getByRole('button', { name: 'メッセージ', exact: true }).click();
          assert.equal(await enter.getAttribute('aria-checked'), 'false');
          if (!mobile) {
            await settings.getByRole('button', { name: '設定を閉じる' }).click();
            await page.getByRole('button', { name: 'ダイレクトメッセージ', exact: true }).click();
            const yuki = page.getByRole('complementary', { name: 'チャンネルとダイレクトメッセージ' })
              .getByRole('button').filter({ hasText: 'ユキ' });
            await yuki.click({ button: 'right', timeout: 4000 });
            await page.getByRole('menuitem', { name: 'ブロックする', exact: true }).click({ timeout: 4000 });
            await page.getByRole('button', { name: 'ユーザー設定', exact: true }).click();
            await nav.getByRole('button', { name: 'プライバシー・安全', exact: true }).click();
            await settings.getByRole('button', { name: 'ユキのブロックを解除' }).click();
            await settings.getByText('ブロック中のユーザーはいません。').waitFor();
            await settings.getByRole('button', { name: '設定を閉じる' }).click();
            await page.getByRole('button', { name: 'Tokyo Creative Lab', exact: true }).click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'サーバー設定', exact: true }).click();
            const serverSettings = page.getByRole('dialog', { name: 'Tokyo Creative Lab のサーバー設定' });
            await serverSettings.getByRole('button', { name: /メンバー管理/ }).click();
            const roleFilter = serverSettings.getByRole('combobox', { name: 'ロールで絞り込み' });
            await roleFilter.selectOption('role_mod');
            await serverSettings.getByText('@yuki_ux', { exact: true }).waitFor();
            assert.equal(await serverSettings.getByText('オーナー', { exact: true }).count(), 0);
            await serverSettings.getByText('使える権限', { exact: true }).first().click();
            const displayedPermissions = serverSettings.locator('details[open]');
            assert.match((await displayedPermissions.textContent()) ?? '', /ロールの管理権限なし/);
            assert.match((await displayedPermissions.textContent()) ?? '', /メンバーのキック許可/);
            await page.setViewportSize({ width: 390, height: 844 });
            assert.equal(await roleFilter.isVisible(), true);
            assert.ok(await serverSettings.evaluate((element) => element.scrollWidth <= element.clientWidth));
          }
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
  }
});

test('browser and installed app startup assets render and remain centered', { timeout: 45_000 }, async () => {
  const server = await preview({ configFile: false, logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  const url = 'http://127.0.0.1:' + (server.httpServer.address() as AddressInfo).port;
  try {
    const manifest = JSON.parse(readFileSync('dist/manifest.webmanifest', 'utf8'));
    assert.equal(manifest.background_color, '#19293b');
    assert.deepEqual(manifest.icons.map(({ sizes, purpose }: { sizes: string; purpose?: string }) => [sizes, purpose]), [
      ['192x192', undefined], ['512x512', undefined], ['512x512', 'maskable'],
    ]);
    const sw = readFileSync('dist/sw.js', 'utf8');
    assert.ok(sw.includes('covo-splash-mark.png'));
    assert.ok(!sw.includes('ios-startup/'));
    for (const engine of [chromium, firefox, webkit]) {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        await page.route('**/*', (route) => {
          const request = route.request();
          return request.resourceType() === 'script' || new URL(request.url()).origin !== url ? route.abort() : route.continue();
        });
        await page.goto(url);
        const mark = page.getByRole('status', { name: 'Covo を起動中' }).locator('img');
        const dimensions = await mark.evaluate(async (element: HTMLImageElement) => {
          await element.decode();
          return [element.naturalWidth, element.naturalHeight];
        });
        assert.deepEqual(dimensions, [384, 328]);
        const icons = await page.locator('link[rel="icon"], link[rel="mask-icon"], link[rel="apple-touch-icon"]').evaluateAll(
          (links) => links.map((element) => (element as HTMLLinkElement).href));
        assert.equal(icons.length, 5);
        for (const icon of icons) assert.ok((await page.request.get(icon)).ok());
        const appleImages = await page.locator('link[rel="apple-touch-startup-image"]').evaluateAll(
          (links) => links.map((element) => new URL((element as HTMLLinkElement).href).pathname));
        assert.ok(appleImages.includes('/ios-startup/1668x2388.png'));
        assert.ok(appleImages.includes('/ios-startup/2388x1668.png'));
        if (engine === chromium) {
          for (const source of appleImages) {
            const [, width, height] = source.match(/(\d+)x(\d+)\.png$/)!;
            const png = readFileSync('dist' + source);
            assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(width), Number(height)]);
          }
        }
        for (const [width, height, markWidth] of [[390, 844, 104], [834, 1194, 150.12], [1194, 834, 150.12], [1920, 1080, 176]]) {
          await page.setViewportSize({ width, height });
          const box = await mark.boundingBox();
          assert.ok(box);
          assert.ok(Math.abs(box.x + box.width / 2 - width / 2) < 1);
          assert.ok(Math.abs(box.y + box.height / 2 - height / 2) < 1);
          assert.ok(Math.abs(box.width - markWidth) < 1);
          assert.ok(Math.abs(box.width / box.height - 384 / 328) < .02);
          if (process.env.COVO_STARTUP_SCREENSHOTS && engine === webkit) {
            await page.screenshot({ path: process.env.COVO_STARTUP_SCREENSHOTS + '/covo-startup-' + width + '.png' });
          }
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
  }
});

test('phone navigation preserves the open chat, and tablet layouts keep the split view', { timeout: 120_000 }, async () => {
  const server = await demoServer();
  const url = 'http://127.0.0.1:' + (server.httpServer.address() as AddressInfo).port;
  try {
    for (const [engine, width, height, standalone] of [
      [webkit, 390, 844, false], [webkit, 390, 844, true], [chromium, 360, 800, false],
      [chromium, 360, 800, true], [webkit, 834, 1194, false], [webkit, 1194, 834, true],
    ] as const) {
      const browser = await engine.launch();
      try {
        const context = await browser.newContext({
          viewport: { width, height }, hasTouch: true, isMobile: true,
          reducedMotion: standalone ? 'reduce' : 'no-preference',
        });
        await context.route('**/*', (route) => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
        const page = await context.newPage();
        page.setDefaultTimeout(6000);
        if (standalone) {
          await page.addInitScript((apple) => {
            if (apple) {
              Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
            } else {
              const matchMedia = window.matchMedia.bind(window);
              window.matchMedia = (query) => {
                const result = matchMedia(query);
                if (query === '(display-mode: standalone)') Object.defineProperty(result, 'matches', { value: true });
                return result;
              };
            }
          }, engine === webkit);
        }
        await page.goto(url);
        const shell = page.locator('.covo-app-shell');
        await shell.waitFor();
        await page.evaluate(() => {
          document.documentElement.style.setProperty('--covo-safe-top', '52px');
          document.documentElement.style.setProperty('--covo-safe-bottom', '34px');
          document.documentElement.style.setProperty('--covo-safe-left', '8px');
          document.documentElement.style.setProperty('--covo-safe-right', '8px');
        });
        assert.equal(await page.locator('html').getAttribute('data-covo-standalone'), standalone ? '' : null);
        if (width >= 768) {
          const sidebar = page.locator('.covo-wide-navigation');
          await sidebar.waitFor();
          assert.equal(await page.getByRole('region', { name: 'モバイルナビゲーション' }).count(), 0);
          const heading = page.locator('.covo-app-shell > header');
          const headerBounds = await heading.boundingBox();
          assert.ok(headerBounds && headerBounds.y >= 52);
          assert.ok(await shell.evaluate((element) => element.scrollWidth <= element.clientWidth));
          if (process.env.COVO_MOBILE_SCREENSHOTS) {
            await page.screenshot({ path: process.env.COVO_MOBILE_SCREENSHOTS + '/covo-tablet-' + width + '.png' });
          }
          continue;
        }
        const navigation = page.getByRole('region', { name: 'モバイルナビゲーション' });
        await navigation.waitFor();
        const navBounds = await navigation.locator('footer').boundingBox();
        assert.ok(navBounds && navBounds.y + navBounds.height <= height - 34 && navBounds.x >= 8);
        assert.equal(await page.locator('.covo-wide-navigation').count(), 0);
        for (const name of ['通知', 'ユーザーを検索']) {
          const target = await navigation.getByRole('button', { name, exact: true }).boundingBox();
          assert.ok(target && target.x >= 8 && target.x + target.width <= width - 8 && target.width >= 42);
        }
        const animated = await page.locator('.covo-mobile-layer').evaluate((element) => getComputedStyle(element).transitionDuration);
        assert.equal(standalone ? animated === '0s' : animated.includes('0.24s'), true);
        if (process.env.COVO_MOBILE_SCREENSHOTS) {
          await page.screenshot({ path: process.env.COVO_MOBILE_SCREENSHOTS + '/covo-rail-talks-' + engine.name() + '-' + standalone + '.png', animations: 'disabled' });
        }
        const filter = page.getByRole('textbox', { name: 'トークを絞り込む' });
        const dmEntry = navigation.getByRole('navigation', { name: 'サーバー一覧' }).locator('.covo-dm-entry').locator('../..');
        const unreadLabel = await dmEntry.innerText();
        await filter.fill('一致しない文字列');
        await page.getByText('一致するトークがありません').waitFor();
        assert.equal(await dmEntry.innerText(), unreadLabel);
        assert.ok(unreadLabel.trim());
        await filter.clear();
        await page.getByRole('button', { name: '通知', exact: true }).click();
        await page.getByRole('dialog', { name: '受信ボックス' }).waitFor();
        await page.getByRole('button', { name: '通知', exact: true }).click();
        assert.equal(await page.locator('.covo-mobile-header > img').count(), 0);
        await page.getByRole('button', { name: 'ユキとのトークの操作' }).click();
        await page.getByText('DMを閉じる', { exact: true }).waitFor();
        await page.keyboard.press('Escape');
        await navigation.getByRole('navigation', { name: 'サーバー一覧' }).getByRole('button', { name: 'Tokyo Creative Lab', exact: true }).click();
        const directEntry = page.getByRole('navigation', { name: 'サーバー一覧' })
          .getByRole('button', { name: 'ダイレクトメッセージ', exact: true });
        const mark = directEntry.locator('img');
        assert.ok((await mark.getAttribute('src'))?.endsWith('/covo-splash-mark.png'));
        const icon = await mark.evaluate(async (image: HTMLImageElement) => {
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(image, 0, 0);
          const graphic = image.getBoundingClientRect();
          const button = image.parentElement!.getBoundingClientRect();
          return {
            cornerAlpha: ctx.getImageData(0, 0, 1, 1).data[3],
            centerOffset: Math.abs(graphic.x + graphic.width / 2 - button.x - button.width / 2)
              + Math.abs(graphic.y + graphic.height / 2 - button.y - button.height / 2),
          };
        });
        assert.equal(icon.cornerAlpha, 0);
        assert.ok(icon.centerOffset < 1);
        if (process.env.COVO_MOBILE_SCREENSHOTS) {
          await page.screenshot({ path: process.env.COVO_MOBILE_SCREENSHOTS + '/covo-rail-servers-' + engine.name() + '-' + standalone + '.png', animations: 'disabled' });
        }
        const channelList = page.getByRole('complementary', { name: 'チャンネルとダイレクトメッセージ' });
        await channelList.getByRole('button', { name: '雑談', exact: true }).click();
        const composer = page.getByRole('textbox', { name: 'メッセージ入力' });
        await composer.fill('下書きはそのまま');
        if (standalone) {
          await page.evaluate(() => {
            const viewport = window.visualViewport!;
            Object.defineProperty(viewport, 'height', { configurable: true, value: 510 });
            viewport.dispatchEvent(new Event('resize'));
          });
          await page.locator('html[data-covo-keyboard]').waitFor({ state: 'attached' });
          const bounds = await composer.boundingBox();
          assert.ok(bounds && bounds.y + bounds.height <= 510);
          await composer.blur();
          await page.evaluate(() => {
            const viewport = window.visualViewport!;
            Reflect.deleteProperty(viewport, 'height');
            viewport.dispatchEvent(new Event('resize'));
          });
          await page.locator('html[data-covo-keyboard]').waitFor({ state: 'detached' });
        }
        await page.locator('.covo-conversation').evaluate((element) => {
          const start = new Event('touchstart', { bubbles: true });
          Object.defineProperty(start, 'touches', { value: [{ clientX: 32, clientY: 180 }] });
          element.dispatchEvent(start);
          const end = new Event('touchend', { bubbles: true });
          Object.defineProperty(end, 'touches', { value: [] });
          Object.defineProperty(end, 'changedTouches', { value: [{ clientX: 148, clientY: 191 }] });
          element.dispatchEvent(end);
        });
        await navigation.getByRole('navigation', { name: 'サーバー一覧' }).getByRole('button', { name: 'ダイレクトメッセージ', exact: true }).click();
        await page.getByRole('button', { name: '開いていた画面に戻る' }).click();
        assert.equal(await composer.inputValue(), '下書きはそのまま');
        await page.getByRole('button', { name: '会話の操作' }).click();
        await page.getByRole('button', { name: 'メンバー一覧', exact: true }).click();
        await page.getByRole('complementary', { name: 'メンバーリスト' }).waitFor();
        await page.getByRole('button', { name: '一覧に戻る' }).click();
        await navigation.getByRole('navigation', { name: 'サーバー一覧' }).getByRole('button', { name: 'ダイレクトメッセージ', exact: true }).click();
        await navigation.getByRole('button', { name: 'フレンド', exact: true }).click();
        await page.getByRole('button', { name: 'フレンドを追加' }).click();
        await page.getByRole('heading', { name: 'フレンドを追加' }).waitFor();
        await navigation.getByRole('button', { name: '自分' }).click();
        assert.equal(await page.getByRole('button', { name: 'アプリをインストール' }).count(), 0);
        await page.getByRole('button', { name: 'ユーザー設定' }).click();
        const settings = page.getByRole('dialog', { name: 'ユーザー設定' });
        await settings.waitFor();
        await settings.locator('header').first().evaluate(async (element) => {
          await Promise.all(element.parentElement!.getAnimations().map((animation) => animation.finished));
        });
        const settingsTop = await settings.locator('header').first().boundingBox();
        assert.ok(settingsTop && settingsTop.y >= 52);
        await settings.getByRole('button', { name: '設定を閉じる' }).click();
        assert.ok(await shell.evaluate((element) => element.scrollWidth <= element.clientWidth));
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.httpServer.close((error) => error ? reject(error) : resolve()));
  }
});


test('profile crop, ID conflicts, gesture cancellation and bubbles on mouse and touch', { timeout:120000 }, async () => {
  const server = await demoServer();
  const browser = await chromium.launch();
  const url = 'http://127.0.0.1:' + (server.httpServer.address() as AddressInfo).port;
  try {
    for (const width of [1280,375]) {
      const page = await browser.newPage({ viewport:{width,height:820},hasTouch:true });
      page.setDefaultTimeout(5500);
      const external:string[]=[];
      await page.route('**/*', route => {
        if (new URL(route.request().url()).origin===url) return route.continue();
        external.push(route.request().url());
        return route.abort();
      });
      const button = (name:string) => page.getByRole('button',{name,exact:true});
      const touch = await page.context().newCDPSession(page);
      await page.goto(url);
      if(width<768) await button('自分').click();
      await button('ユーザー設定').click();
      const settings=page.getByRole('dialog',{name:'ユーザー設定'});
      if(width<768) await button('マイアカウント').click();
      await settings.getByText('ユーザーID',{exact:true}).locator('../..').getByRole('button',{name:'編集'}).click();
      const input=settings.getByRole('textbox',{name:'ユーザーID'});
      await input.fill('yuki_ux'); await button('完了').click();
      await settings.getByText(/すでに使われています/).waitFor();
      await input.fill('@New_User'); await button('完了').click();
      await settings.getByText('@new_user',{exact:true}).first().waitFor();
      if(width<768) await button('設定一覧に戻る').click();
      await button('プロフィール').click();
      await page.locator('.avatar-editor input[type=file]').setInputFiles('../../public/pwa-512x512.png');
      const canvas=page.locator('.crop-panel canvas');
      await canvas.waitFor();
      await page.getByRole('slider',{name:'画像の拡大率'}).press('End');
      await page.waitForTimeout(220);
      const b=(await canvas.boundingBox())!;
      assert.ok(b.width===b.height && b.x>=0 && b.x+b.width<=width);
      const x=b.x+b.width/2,y=b.y+b.height/2;
      const pixels=()=>canvas.evaluate((c:HTMLCanvasElement)=>c.toDataURL());
      const before=await pixels();
      if(width<768){
        await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+48,y}]});
        await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }else{
        await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+48,y); await page.mouse.up();
      }
      await page.waitForTimeout(100);
      assert.ok(before!==await pixels());
      await button('適用').click();
      await button('変更を保存').click();
      await button('変更を保存').waitFor({state:'hidden'});
      assert.ok(await settings.locator('img[src^="data:image/"]').count()>0);
      const dismiss = page.getByRole('complementary',{name:'システム通知'}).getByRole('button',{name:/通知.*閉じる/}).first();
      if (await dismiss.isVisible()) await dismiss.click();
      if(width<768) await button('設定一覧に戻る').click();
      await button('外観').click();
      await button('吹き出し').click();
      await button('設定を閉じる').click();
      await settings.waitFor({state:'hidden'});
      await page.getByRole('navigation',{name:'サーバー一覧'}).getByRole('button',{name:'ダイレクトメッセージ'}).click();
      const row=page.locator('.covo-dm-item .covo-directory-row').first();
      await row.waitFor();
      await page.waitForTimeout(240);
      const box=(await row.boundingBox())!;
      const pt={x:box.x+48,y:box.y+15};
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pt]});
      await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...pt,y:pt.y-48}]});
      await page.waitForTimeout(540);
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      assert.equal(await page.getByRole('menu').count(),0);
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pt]});
      await page.getByRole('menu').waitFor();
      await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await page.mouse.click(12,12);
      await row.click();
      const composer=page.getByRole('textbox',{name:'メッセージ入力'});
      await composer.fill('hello'); await composer.press('Enter');
      await page.locator('[data-bubbles] [data-mine=true] .bubble-text').filter({hasText:'hello'}).first().waitFor();
      assert.equal(await page.locator('[data-dm] .bubble-meta button:visible').count(),0);
      assert.deepEqual(external,[]);
      await page.close();
    }
  }finally{
    await browser.close();
    await new Promise<void>(resolve=>server.httpServer.close(()=>resolve()));
  }
});

for(const manual of [true,false])test('production entry requires admission for '+(manual?'manual':'email verified')+' registration', {timeout:30000}, async () => {
  const server=await preview({configFile:false,logLevel:'error',preview:{host:'127.0.0.1',port:0}});
  const origin='http://127.0.0.1:'+(server.httpServer.address() as AddressInfo).port;
  const browser=await chromium.launch();
  try {
    const page=await browser.newPage({serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    const chunks:string[]=[];
    let verified=false, tokenVerified=false, admitted=false, loginOK=false, requested=false, sent=0, refreshes=0;
    const registrationRequests: {op:string; verified:boolean}[]=[];
    const email='local@example.test';
    const localId='fixture';
    await page.route('**/*', route=>{
      const req=route.request();
      const url=new URL(req.url());
      if(url.origin===origin){
        if(url.pathname==='/_session/start') {
          const {op,keys}=req.postDataJSON();
          const token=req.headers().authorization.split('.')[1];
          const verifiedClaim=JSON.parse(Buffer.from(token,'base64url').toString()).email_verified;
          registrationRequests.push({op,verified:verifiedClaim});
          if(op==='applyRegistrationDevice'){
            assert.equal(verifiedClaim,true);
            assert.equal(keys.uid,localId);
          }
          if(op==='apply'||op==='applyRegistrationDevice')requested=true;
          return admitted && requested ? route.fulfill({status:204}) : route.fulfill({json:{admitted:false,requested,mode:'approval',
            registrationDeviceReady:op==='prepareRegistration'&&verifiedClaim&&!requested,
            devicePrepared:requested&&!manual,restrictions:{mode:'active'}}});
        }
        if(url.pathname.startsWith('/assets/App-')) chunks.push(url.pathname);
        return route.continue();
      }
      if(!['identitytoolkit.googleapis.com','securetoken.googleapis.com'].includes(url.hostname)) return route.abort();
      const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'};
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(url.pathname.endsWith('sendOobCode')){sent++;return route.fulfill({headers,json:{email}});}
      if(!loginOK && url.pathname.endsWith('signInWithPassword')) return route.fulfill({headers,status:400,json:{error:{message:'INVALID_LOGIN_CREDENTIALS'}}});
      const now=Math.floor(Date.now()/1000);
      if(url.pathname.endsWith('/token')){refreshes++;tokenVerified=verified;}
      const payload=Buffer.from(JSON.stringify({sub:localId,iat:now,auth_time:now,exp:now+3600,email_verified:tokenVerified,firebase:{sign_in_provider:'password'}})).toString('base64url');
      const token='e30.'+payload+'.fixture';
      const json=url.pathname.endsWith('accounts:lookup') ? {users:[{email,localId,emailVerified:verified}]} :
        url.pathname.endsWith('/token') ? {access_token:token,expires_in:'3600',refresh_token:'fixture'} :
        {email,localId,idToken:token,refreshToken:'fixture',expiresIn:'3600'};
      return route.fulfill({headers,json});
    });
    await page.goto(origin);
    await page.locator('#covo-auth-email').fill(email);
    await page.locator('#covo-auth-password').fill('test-fixture');
    assert.equal(await page.getByText(/テストUI|デモUI/).count(),0);
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.getByRole('alert').waitFor();
    assert.equal(chunks.length,0);
    loginOK=true;
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.getByText('確認メールなしで管理者に申請').waitFor();
    assert.equal(chunks.length,0);
    assert.equal(sent,0);
    if(manual){
      await page.getByText('確認メールなしで管理者に申請').click();
    }else{
      await page.getByText('メールアドレスを確認してから申請').click();
      await page.getByText('メールの確認を完了する').click();
      await page.getByRole('alert').waitFor();
      assert.equal(chunks.length,0);
      const beforeVerification=registrationRequests.length;
      const beforeRefresh=refreshes;
      verified=true;
      await page.getByText('メールの確認を完了する').click();
      await page.getByRole('button',{name:'承認状況を確認',exact:true}).waitFor();
      assert.deepEqual(registrationRequests.slice(beforeVerification),[
        {op:'prepareRegistration',verified:true},{op:'applyRegistrationDevice',verified:true},
      ]);
      assert.equal(refreshes-beforeRefresh,1);
    }
    await page.getByRole('button',{name:'承認状況を確認',exact:true}).waitFor();
    assert.equal(sent,manual?0:1);
    assert.equal(chunks.length,0);
    admitted=true;
    await page.evaluate(()=>{
      const fresh=new MutationObserver(()=>{
        const launch=document.getElementById('covo-launch');
        if (launch && !launch.hasAttribute('data-dismissed')) {
          launch.dataset.continuous='yes';
          fresh.disconnect();
        }
      });
      fresh.observe(document.body,{childList:true});
    });
    const loaded=page.waitForResponse(r=>r.url().startsWith(origin+'/assets/App-')&&r.url().endsWith('.js')&&r.ok());
    await page.getByRole('button',{name:'承認状況を確認',exact:true}).click();
    await loaded;
    assert.equal(await page.locator('#covo-launch[data-continuous=yes]').count(),1);
    assert.equal(await page.locator('.covo-launch').count(),1);
    assert.equal(chunks.filter(p=>p.endsWith('.js')).length,1);
    if(!manual){
      await page.addInitScript("Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => sessionStorage.getItem('fixture-offline') !== '1' })");
      await page.evaluate(() => sessionStorage.setItem('fixture-offline', '1'));
      const beforeOffline = registrationRequests.length;
      const beforeChunks = chunks.length;
      await page.reload();
      await page.getByRole('heading', { name: '接続を待っています' }).waitFor();
      assert.equal(registrationRequests.length, beforeOffline);
      assert.equal(chunks.length, beforeChunks);
      const afterReconnect = page.waitForResponse(r => r.url() === origin+'/_session/start' && r.status() === 204);
      await page.evaluate(() => {
        sessionStorage.removeItem('fixture-offline');
        window.dispatchEvent(new Event('online'));
        window.dispatchEvent(new Event('online'));
      });
      await afterReconnect;
      assert.equal(registrationRequests.length, beforeOffline + 1);
    }
    // The fixture denies Firestore access. A preview query must not open the app.
    const beforePreview=registrationRequests.length;
    await page.goto(origin+'/?preview=ui');
    await page.getByRole('heading',{name:'Covoへの登録を確認',exact:true}).waitFor();
    assert.ok(registrationRequests.length>beforePreview);
    assert.equal(await page.locator('.covo-app-shell').count(),0);
    assert.equal(await page.getByRole('button',{name:'ユーザー設定',exact:true}).count(),0);
    await page.getByText('サンプルの会話で表示や操作を試せます。').waitFor({state:'hidden'});
    assert.equal(await page.getByRole('link',{name:'テストUIを開く'}).count(),0);
  } finally {
    await browser.close();
    await new Promise<void>(resolve=>server.httpServer.close(()=>resolve()));
  }
});
