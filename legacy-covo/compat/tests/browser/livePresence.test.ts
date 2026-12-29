import { sharedSources } from '../../shared-sources.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { get, ref, set, update } from 'firebase/database';
import { chromium, firefox, webkit, type Page } from 'playwright';
import { createServer } from 'vite';

test('live presence merges connections and enforces access with the deployed rules file', { timeout: 45_000 }, async t => {
  const projectId = 'demo-covo-presence';
  assert.match(process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? '', /^127\.0\.0\.1:\d+$/);
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[name];
  const env = await initializeTestEnvironment({ projectId, database: { rules: await readFile('config/firebase/compat/database.rules.json', 'utf8') } });
  await env.clearDatabase();
  await env.withSecurityRulesDisabled(ctx => set(ref(ctx.database(), 'presenceV2/accounts'), { Alice: { access: { enabled: true } }, Bob: { access: { enabled: true } } }));
  t.after(() => env.cleanup());
  const server = await createServer({
    configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false },
    optimizeDeps: { noDiscovery: true, include: ['firebase/app', 'firebase/database'] },
    plugins: [sharedSources(), {
      name: 'presence-fixture',
      resolveId(id) { if (id === '/presence-fixture.js') return id; },
      load(id) {
        if (id !== '/presence-fixture.js') return;
        return `
          import { initializeApp } from 'firebase/app';
          import { connectDatabaseEmulator, get, getDatabase, goOffline, goOnline, onValue, ref, set } from 'firebase/database';
          import { followPresenceLifecycle, observeLivePresence, observeOwnPresenceMode, publishPresence, savePresenceMode } from '/src/services/livePresence.ts';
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
              const stop = observeOwnPresenceMode(db, uid, () => 'online', mode => lifecycle.setEnabled(Boolean(mode && mode !== 'offline')), lifecycle.stop);
              stopMobile = () => { stop(); lifecycle.stop(); };
            },
            stopMobile() { stopMobile?.(); },
            prerender(value) {
              Object.defineProperty(document,'prerendering',{configurable:true,value});
              if (!value) document.dispatchEvent(new Event('prerenderingchange'));
            },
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
  const engine = process.env.COVO_PRESENCE_BROWSER;
  const browser = await (engine === 'webkit' ? webkit : engine === 'firefox' ? firefox : chromium).launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + (server.httpServer!.address() as AddressInfo).port;
  const writes = new WeakMap<Page, number>();
  const traffic = new WeakMap<Page, { sockets: number; sent: number; received: number }>();
  const open = async (uid: string, mobile = false, configure?: (page: Page) => Promise<void>) => {
    const tablet = process.env.COVO_PRESENCE_FORM === 'ipad';
    const page = await browser.newPage({ hasTouch: mobile, viewport: mobile ? (tablet ? {width:820,height:1180} : {width:390,height:844}) : {width:1200,height:850} });
    const stats = { sockets: 0, sent: 0, received: 0 };
    traffic.set(page, stats);
    await configure?.(page);
    page.on('websocket', socket => {
      if (new URL(socket.url()).host !== process.env.FIREBASE_DATABASE_EMULATOR_HOST) return;
      stats.sockets++;
      socket.on('framereceived', ({payload}) => { stats.received += Buffer.byteLength(payload); });
      socket.on('framesent', ({payload}) => {
        stats.sent += Buffer.byteLength(payload);
        if (typeof payload === 'string' && /"a":"p".*presenceV2\/accounts\/[^/]+\/sessions\//.test(payload)) {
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
  assert.equal(await eve.evaluate("fixture.canRead('presenceV2/accounts/Alice/mode')"), false);
  assert.equal(await eve.evaluate("fixture.canWrite('presenceV2/accounts/Eve/access',{enabled:true})"), false);
  assert.equal(await bob.evaluate("fixture.canRead('presenceV2/accounts')"), false);
  assert.equal(await bob.evaluate("fixture.canRead('presence/Alice')"), false);
  assert.equal(await bob.evaluate("fixture.canWrite('presenceV2/accounts/Alice/mode','online')"), false);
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
  assert.equal(await bob.evaluate("fixture.canRead('presenceV2/accounts/Alice/sessions')"), false);
  await phone.evaluate("fixture.mode('online')");
  await observed('online');
  await phone.close();
  await observed('offline');
  await pc.evaluate('fixture.online()');
  await observed('online');
  await pc.evaluate('fixture.close()');
  await observed('offline');
  // A fresh approved account has no saved mode. Initialization must leave its session online.
  await env.withSecurityRulesDisabled(ctx => set(ref(ctx.database(), 'presenceV2/accounts/Alice/mode'), null));
  const mobile = await open('Alice', true);
  async function recordCounts() {
    let count = 0;
    await env.withSecurityRulesDisabled(async ctx => {
      const snapshot = await get(ref(ctx.database(), 'presenceV2/accounts/Alice/sessions'));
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
  await mobile.evaluate("fixture.prerender(true); fixture.startMobile(); fixture.event('focus');");
  await mobile.waitForFunction(() => document.querySelector('#connected')?.textContent === 'false');
  await expectRecords(0);
  await mobile.evaluate("fixture.prerender(false); fixture.event('focus');");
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
  const beforeTransient = writes.get(mobile) ?? 0;
  await mobile.evaluate("fixture.event('blur'); fixture.event('focus');");
  await mobile.clock.runFor(450);
  assert.equal(await bob.locator('#presence').textContent(), 'online');
  assert.equal(writes.get(mobile), beforeTransient);
  await mobile.evaluate("fixture.event('blur');");
  await mobile.clock.runFor(450);
  await observed('idle');
  await mobile.evaluate("fixture.event('focus');");
  await observed('online');
  await expectRecords(1);
  const beforeDuplicate = writes.get(mobile) ?? 0;
  const socketsBeforeDuplicate = traffic.get(mobile)!.sockets;
  assert.ok(beforeDuplicate > 0);
  await mobile.evaluate("fixture.event('focus'); fixture.event('focus'); fixture.visibility(false); fixture.network(true);");
  await expectRecords(1);
  assert.equal(writes.get(mobile), beforeDuplicate);
  assert.equal(traffic.get(mobile)!.sockets, socketsBeforeDuplicate);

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
  await mobile.evaluate('fixture.visibility(true)');
  await observed('idle');
  // Change the wall clock without firing JS timers, as with a suspended process.
  const backgroundTime = await mobile.evaluate(() => Date.now());
  const writesBeforeSleep = writes.get(mobile) ?? 0;
  const mobileTraffic = traffic.get(mobile)!;
  const trafficBeforeSleep = { ...mobileTraffic };
  await mobile.clock.setSystemTime(backgroundTime + 15 * 60 * 1000 + 1);
  await mobile.evaluate('fixture.visibility(false)');
  await observed('online');
  await expectRecords(1);
  assert.ok((writes.get(mobile) ?? 0) > writesBeforeSleep);
  t.diagnostic(JSON.stringify({
    resumeSockets: mobileTraffic.sockets - trafficBeforeSleep.sockets,
    resumeSentBytes: mobileTraffic.sent - trafficBeforeSleep.sent,
    resumeReceivedBytes: mobileTraffic.received - trafficBeforeSleep.received,
  }));
  assert.equal(mobileTraffic.sockets, trafficBeforeSleep.sockets, 'a live transport survives a delayed background timer');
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

  // Drop the acknowledgement after the real RTDB server receives the set.
  // The browser can replay that set when reconnecting, but its old key must
  // still be removed, and another device's key must survive.
  if (engine !== 'webkit' && engine !== 'firefox') {
    let dropAck = true;
    const lost = Promise.withResolvers<void>();
    const lossy = await open('Alice', true, page => page.routeWebSocket(/\/\.ws(?:\?|$)/, socket => {
      const upstream = socket.connectToServer();
      let withheld: number | undefined;
      socket.onMessage(message => {
        if (typeof message === 'string' && message.startsWith('{')) {
          const packet = JSON.parse(message).d;
          if (dropAck && packet?.a === 'p' && packet.b?.p?.includes('/presenceV2/accounts/Alice/sessions/') && packet.b?.d === true) {
            dropAck = false;
            withheld = packet.r;
          }
        }
        upstream.send(message);
      });
      upstream.onMessage(message => {
        if (withheld !== undefined && typeof message === 'string' && message.startsWith('{') && JSON.parse(message).d?.r === withheld) {
          lost.resolve();
          withheld = undefined;
          return;
        }
        socket.send(message);
      });
    }));
    await pc.evaluate('fixture.publish()');
    await expectRecords(1);
    await lossy.evaluate('fixture.publish()');
    const ackTimeout = AbortSignal.timeout(5000);
    await Promise.race([lost.promise, new Promise((_, reject) => ackTimeout.addEventListener('abort', () => reject(new Error('No RTDB acknowledgement observed')), {once:true}))]);
    await expectRecords(2);
    await lossy.evaluate('fixture.offline()');
    await expectRecords(1);
    await observed('online');
    await lossy.evaluate('fixture.online()');
    await expectRecords(2);
    await lossy.evaluate('fixture.close()');
    await expectRecords(1);
    await observed('online');
    await pc.evaluate('fixture.close()');
    await observed('offline');
    await expectRecords(0);

    const killed = await open('Alice');
    await killed.evaluate('fixture.publish()');
    await observed('online');
    const cdp = await killed.context().newCDPSession(killed);
    const crashed = killed.waitForEvent('crash', {timeout:5000});
    void cdp.send('Page.crash').catch(() => undefined);
    await crashed;
    await observed('offline');
    await expectRecords(0);
  }

  const cancelled = await open('Alice');
  await cancelled.evaluate('fixture.publish()');
  await observed('online');
  await env.withSecurityRulesDisabled(ctx => update(ref(ctx.database()), {
    'presenceV2/accounts/Alice/access': null,
    'presenceV2/accounts/Alice/mode': null,
    'presenceV2/accounts/Alice/sessions': null,
  }));
  await observed('offline');
  assert.equal(await cancelled.evaluate("fixture.canWrite('presenceV2/accounts/Alice/mode','online')"), false);
  assert.equal(await bob.evaluate("fixture.canRead('presenceV2/accounts/Alice/sessions')"), false);
  await expectRecords(0);
});
