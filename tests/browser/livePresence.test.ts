import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { ref, set } from 'firebase/database';
import { chromium } from 'playwright';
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
          import { observeLivePresence, publishPresence, savePresenceMode, trackPresenceActivity } from '/src/services/livePresence.ts';
          const uid = new URLSearchParams(location.search).get('uid');
          const db = getDatabase(initializeApp({projectId: '${projectId}', databaseURL: 'https://${projectId}.firebaseio.com'}));
          connectDatabaseEmulator(db, '127.0.0.1', ${Number(process.env.FIREBASE_DATABASE_EMULATOR_HOST!.split(':')[1])}, {mockUserToken:{sub:uid}});
          let foreground = true;
          const update = (key, v) => document.getElementById(key).textContent = v;
          onValue(ref(db, '.info/connected'), s => update('connected', String(s.val())));
          let session;
          window.fixture = {
            testActivity() {
              const activity = trackPresenceActivity(() => update('activity', String(activity.available())));
              update('activity', String(activity.available()));
              return activity.stop;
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
        res.end('<output id="connected"></output><output id="presence"></output><output id="activity"></output><script type="module" src="/presence-fixture.js"></script>');
      }); },
    }],
  });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + (server.httpServer!.address() as AddressInfo).port;
  const open = async (uid: string, mobile = false) => {
    const page = await browser.newPage({ viewport: mobile ? {width:390,height:844} : {width:1200,height:850} });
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
  await pc.clock.install();
  await pc.evaluate('window.stopActivity = fixture.testActivity(); void 0');
  assert.equal(await pc.locator('#activity').textContent(), 'true');
  await pc.clock.fastForward(300_010);
  assert.equal(await pc.locator('#activity').textContent(), 'false');
  await pc.evaluate("window.dispatchEvent(new KeyboardEvent('keydown'));");
  assert.equal(await pc.locator('#activity').textContent(), 'true');
  await pc.evaluate('window.stopActivity()');
});
