import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const base = new URL(process.argv[2] ?? 'https://covo-talk.pages.dev');
const origin = 'https://covo-talk.web.app';
const direct = 'https://covo-next-chat.astro-fray-server.workers.dev';
const request = (path, options) => fetch(new URL(path, base), {
  redirect:'error', signal:AbortSignal.timeout(8000), ...options,
});

const landing = await request('/');
assert.equal(landing.status, 200);
assert.match(landing.headers.get('content-type'), /^text\/plain; charset=utf-8$/i);
assert.equal(await landing.text(), 'このドメインはcovoのデータ通信に使われます');
const legacy = await request('/sw.js');
assert.equal(legacy.status, 404);
const actual = await request('/_chat/release', {headers:{Origin:origin}});
assert.equal(actual.status, 200);
assert.equal(actual.headers.get('access-control-allow-origin'), origin);
assert.match(actual.headers.get('cache-control'), /no-store/);
const expected = await fetch(direct+'/release', {headers:{Origin:origin}, signal:AbortSignal.timeout(8000)});
assert.equal(expected.status, 200);
assert.deepEqual(await actual.json(), await expected.json());
assert.equal((await request('/_chat/release')).status, 403);
const preflight = await request('/_chat/direct', {method:'OPTIONS', headers:{
  Origin:origin, 'Access-Control-Request-Method':'POST', 'Access-Control-Request-Headers':'authorization,x-device',
}});
assert.equal(preflight.status, 204);
assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
for (const path of ['/_chat/startup','/_chat/direct']) {
  const result = await request(path, {method:'POST', headers:{Origin:origin}, body:'{}'});
  assert.equal(result.status, 403);
}
const wsUrl = new URL('/_chat/watch', base);
wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
await new Promise((resolve,reject) => {
  const ws = new WebSocket(wsUrl, {origin, handshakeTimeout:8000});
  const timeout = setTimeout(() => {ws.terminate(); reject(Error('WebSocket close timed out'));}, 8000);
  ws.on('open', () => ws.send('{}'));
  ws.on('error', reject);
  ws.on('message', () => {ws.terminate(); reject(Error('Unexpected unsigned data'));});
  ws.on('close', code => {
    clearTimeout(timeout);
    if (code === 4003) resolve();
    else reject(Error('Unexpected WebSocket close '+code));
  });
});
console.log('Pages route reaches the current Worker, legacy assets are absent, and unsigned HTTP and WebSocket sessions are rejected.');
