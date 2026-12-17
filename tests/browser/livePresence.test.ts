import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { get, ref, set } from 'firebase/database';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';

test('live presence merges connections and enforces access with the deployed rules file', { timeout: 45_000 }, async t => {
  const projectId = 'demo-covo-presence';
  assert.match(process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? '', /^127\.0\.0\.1:\d+$/);
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[name];
  const env = await initializeTestEnvironment({ projectId, database: { rules: await readFile('database.rules.json', 'utf8') } });
  await env.clearDatabase();
  await env.withSecurityRulesDisabled(ctx => set(ref(ctx.database(), 'presenceAccess'), { Alice: true, Bob: true }));
  t.after(() => env.cleanup());
  const server = await createServer({
    configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false },
    optimizeDeps: { noDiscovery: true, include: ['firebase/app', 'firebase/database'] },
    plugins: [{
      name: 'presence-fixture',
      resolveId(id) { if (id === '/presence-fixture.js') return id; },
      load(id) {
        if (id !== '/presence-fixture.js') return;
        return `
          import { initializeApp } from 'firebase/app';
          import { connectDatabaseEmulator, get, getDatabase, goOffline, goOnline, onValue, ref, set } from 'firebase/database';
          import { followPresenceLifecycle, observeLivePresence, observePresenceMode, publishPresence, savePresenceMode } from '/src/services/livePresence.ts';
          const uid = new URLSearchParams(location.search).get('uid');
          const db = getDatabase(initializeApp({projectId: '${projectId}', databaseURL: 'https://${projectId}.firebaseio.com'}));
          connectDatabaseEmulator(db, '127.0.0.1', ${Number(process.env.FIREBASE_DATABASE_EMULATOR_HOST!.split(':')[1])}, {mockUserToken:{sub:uid}});
          let foreground = true;
          const update = (key, v) => document.getElementById(key).textContent = v;
          onValue(ref(db, '.info/connected'), s => update('connected', String(s.val())));
          let session;
          let stopMobile;
          window.fixture = {
            startMobile() {
              const lifecycle = followPresenceLifecycle(db, uid);
              const stop = observePresenceMode(db, uid, mode => lifecycle.setEnabled(Boolean(mode && mode !== 'offline')));
              stopMobile = () => { stop(); lifecycle.stop(); };
            },
            stopMobile() { stopMobile?.(); },
            visibility(hidden) {
              Object.defineProperty(document,'hidden',{configurable:true,value:hidden});
              document.dispatchEvent(new Event('visibilitychange'));
            },
            network(online) {
              Object.defineProperty(navigator,'onLine',{configurable:true,value:online});
              window.dispatchEvent(new Event(online ? 'online' : 'offline'));
            },
            event(name) {
              if (name === 'freeze' || name === 'resume') document.dispatchEvent(new Event(name));
              else if (name === 'pageshow' || name === 'pagehide') window.dispatchEvent(new PageTransitionEvent(name,{persisted:true}));
              else window.dispatchEvent(new Event(name));
            },
            watch: () => observeLivePresence(db,'Alice',mode => update('presence',mode)),
            mode: mode => savePresenceMode(db,uid,mode),
            publish: () => { session=publishPresence(db,uid,()=>foreground); },
            foreground: value => { foreground=value; return session.refresh(); },
            offline: () => goOffline(db),
            online: () => goOnline(db),
            close: () => session.close(),
            async canRead(path) { try { await get(ref(db,path)); return true; } catch { return false; } },
            async canWrite(path,value) { try { await set(ref(db,path),value); return true; } catch { return false; } },
          };
        `;
      },
      configureServer(vite) { vite.middlewares.use('/test', (_req, res) => {
        res.setHeader('Content-Type','text/html');
        res.end('<output id="connected"></output><output id="presence"></output><script type="module" src="/presence-fixture.js"></script>');
      }); },
    }],
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await (process.env.COVO_PRESENCE_BROWSER === 'webkit' ? webkit : chromium).launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + (server.httpServer!.address() as AddressInfo).port;
  const writes = new WeakMap<object, number>();
  const open = async (uid: string, mobile = false) => {
    const page = await browser.newPage({ viewport: mobile ? {width:390,height:844} : {width:1200,height:850} });
    page.on('websocket', socket => {
      if (new URL(socket.url()).host !== process.env.FIREBASE_DATABASE_EMULATOR_HOST) return;
      socket.on('framesent', ({payload}) => {
        if (typeof payload === 'string' && /"a":"p".*presenceV2\/sessions\//.test(payload)) {
          writes.set(page, (writes.get(page) ?? 0) + 1);
        }
      });
    });
    await page.goto(origin + '/test?uid=' + uid);
    await page.waitForFunction(() => document.querySelector('#connected')?.textContent === 'true');
    return page;
  };
  const [pc, phone, bob, eve] = await Promise.all([open('Alice'), open('Alice', true), open('Bob'), open('Eve')]);
  const observed = (mode: string) => bob.waitForFunction(value => document.querySelector('#presence')?.textContent === value, mode, {timeout:5000});
  await bob.evaluate('fixture.watch(); void 0');
  await observed('offline');
  assert.equal(await eve.evaluate("fixture.canRead('presenceV2/modes/Alice')"), false);
  assert.equal(await eve.evaluate("fixture.canWrite('presenceAccess/Eve',true)"), false);
  assert.equal(await bob.evaluate("fixture.canRead('presenceV2/sessions')"), false);
  assert.equal(await bob.evaluate("fixture.canRead('presence/Alice')"), false);
  assert.equal(await bob.evaluate("fixture.canWrite('presenceV2/modes/Alice','online')"), false);
  await pc.evaluate("fixture.mode('online')");
  await pc.evaluate('fixture.publish()');
  await observed('online');
  await phone.evaluate('fixture.publish()');
  await phone.evaluate('fixture.foreground(false)');
  await pc.evaluate('fixture.offline()');
  await observed('idle');
  await phone.evaluate('fixture.foreground(true)');
  await observed('online');
  await phone.evaluate("fixture.mode('dnd')");
  await observed('dnd');
  await phone.evaluate("fixture.mode('offline')");
  await observed('offline');
  assert.equal(await bob.evaluate("fixture.canRead('presenceV2/sessions/Alice')"), false);
  await phone.evaluate("fixture.mode('online')");
  await observed('online');
  await phone.close();
  await observed('offline');
  await pc.evaluate('fixture.online()');
  await observed('online');
  await pc.evaluate('fixture.close()');
  await observed('offline');
  const mobile = await open('Alice', true);
  async function recordCounts() {
    let count = 0;
    await env.withSecurityRulesDisabled(async ctx => {
      const snapshot = await get(ref(ctx.database(), 'presenceV2/sessions/Alice'));
      count = Object.keys(snapshot.val() ?? {}).length;
    });
    return count;
  }
  async function expectRecords(expected: number) {
    const until = Date.now() + 4000;
    let count = await recordCounts();
    while (count !== expected && Date.now() < until) {
      await new Promise(resolve => setTimeout(resolve, 25));
      count = await recordCounts();
    }
    assert.equal(count, expected);
  }
  await mobile.clock.install();
  await mobile.evaluate("fixture.startMobile(); fixture.event('focus');");
  await observed('online');
  await expectRecords(1);
  await mobile.evaluate("fixture.visibility(true); fixture.event('blur');");
  await observed('idle');
  await expectRecords(1);
  await mobile.clock.fastForward(15 * 60 * 1000 + 10);
  await observed('offline');
  await mobile.waitForFunction(() => document.querySelector('#connected')?.textContent === 'false');
  await mobile.evaluate("fixture.event('pageshow');");
  await mobile.waitForFunction(() => document.querySelector('#connected')?.textContent === 'false');
  await expectRecords(0);
  await mobile.evaluate('fixture.visibility(false)');
  await observed('online');
  await mobile.clock.fastForward(5 * 60 * 1000 + 10);
  await observed('idle');
  await mobile.evaluate("fixture.event('touchstart');");
  await observed('online');
  await mobile.evaluate("fixture.event('blur');");
  await observed('idle');
  await mobile.evaluate("fixture.event('focus');");
  await observed('online');
  await expectRecords(1);
  const beforeDuplicate = writes.get(mobile) ?? 0;
  assert.ok(beforeDuplicate > 0);
  await mobile.evaluate("fixture.event('focus'); fixture.event('focus'); fixture.visibility(false); fixture.network(true);");
  await expectRecords(1);
  assert.equal(writes.get(mobile), beforeDuplicate);

  await pc.evaluate('fixture.publish()');
  await expectRecords(2);
  await mobile.evaluate("fixture.event('pagehide'); fixture.event('freeze');");
  await observed('online');
  await expectRecords(1);
  await mobile.evaluate("fixture.event('resume'); fixture.event('pageshow');");
  await expectRecords(2);
  await observed('online');
  await pc.evaluate('fixture.close()');
  await observed('online');
  await expectRecords(1);

  await mobile.evaluate("fixture.event('pagehide');");
  await observed('offline');
  await mobile.evaluate("fixture.network(false); fixture.event('pageshow'); fixture.event('focus');");
  await expectRecords(0);
  await mobile.evaluate("fixture.network(true); fixture.event('focus');");
  await observed('online');
  await mobile.evaluate("fixture.event('pagehide'); fixture.visibility(true);");
  await observed('offline');
  await mobile.evaluate("fixture.event('pageshow');");
  await mobile.waitForFunction(() => document.querySelector('#connected')?.textContent === 'false');
  await mobile.evaluate('fixture.visibility(false)');
  await observed('online');
  await expectRecords(1);
  await mobile.evaluate("fixture.mode('offline')");
  await observed('offline');
  await mobile.evaluate("fixture.event('pagehide'); fixture.event('pageshow'); fixture.event('focus');");
  await expectRecords(0);
  await mobile.evaluate("fixture.mode('online')");
  await observed('online');
  await mobile.evaluate('fixture.stopMobile()');
  await observed('offline');
  await mobile.waitForFunction(() => document.querySelector('#connected')?.textContent === 'false');
  await mobile.evaluate("fixture.event('pageshow'); fixture.event('focus'); fixture.network(true);");
  await expectRecords(0);
});
