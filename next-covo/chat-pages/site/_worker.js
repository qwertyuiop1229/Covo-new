const appOrigin = 'https://covo-talk.web.app';
const policies = new Map([
  ['/_chat/release', ['GET']],
  ['/_chat/startup', ['POST']],
  ['/_chat/direct', ['POST', 'OPTIONS']],
  ['/_chat/watch', ['GET']],
]);
const noStore = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/' && request.method === 'GET') {
      return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Covoのチャット接続先</title><main><h1>Covoのチャット接続先</h1><p>このドメインはメッセージの送受信とリアルタイム通知に使われます。</p><p><a href="${appOrigin}/">Covoを開く</a></p></main></html>`, {
        headers: {...noStore, 'Content-Type':'text/html; charset=utf-8',
          'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"},
      });
    }
    const methods = policies.get(url.pathname);
    if (!methods) return new Response(null, {status:404, headers:noStore});
    if (request.headers.get('Origin') !== appOrigin) {
      return new Response(null, {status:403, headers:noStore});
    }
    if (!methods.includes(request.method) ||
        (url.pathname === '/_chat/watch' && request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')) {
      return new Response(null, {status:405, headers:noStore});
    }
    if (!env.COVO_CHAT) return new Response(null, {status:503, headers:noStore});
    url.pathname = url.pathname.slice('/_chat'.length);
    return env.COVO_CHAT.fetch(new Request(url, request));
  },
};
