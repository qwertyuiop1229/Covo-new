// Miniflare fixture. Test credentials and the publisher route are local only.
import { DurableObject } from 'cloudflare:workers';

async function checkAccess(env, credential, cursor) {
  const actor = Object.hasOwn(env.ACTORS, credential) ? env.ACTORS[credential] : undefined;
  if (!actor) return { status: 401 };
  try {
    const response = await env.AUTHORITY.fetch('http://local/security/v1/mls/comparison/general?after=' + cursor, {
      headers: { Authorization: 'Bearer ' + credential },
    });
    if (!response.ok) return { status: response.status };
    const { room } = await response.json();
    const inGroup = room && !room.closed && !room.removals.includes(actor.uid)
      && room.roster.some((entry) => entry.uid === actor.uid && entry.device === actor.covoDevice);
    return { status: inGroup ? 200 : 403 };
  } catch {
    return { status: 503 };
  }
}

export class WakeRelay extends DurableObject {
  #instance = crypto.randomUUID();

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/socket') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 426 });
      const credential = url.searchParams.get('identity');
      if (!credential) return new Response(null, { status: 401 });
      const { status } = await checkAccess(this.env, credential, Number.MAX_SAFE_INTEGER);
      if (status !== 200) return new Response(null, { status });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ credential });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname !== '/publish' || request.method !== 'POST'
      || request.headers.get('Authorization') !== 'Bearer local-committed-publisher') {
      return new Response(null, { status: 403 });
    }
    const { seq, revision } = await request.json();
    if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(revision) || revision < 0) {
      return new Response(null, { status: 400 });
    }
    const data = JSON.stringify({ seq, revision });
    const sockets = this.ctx.getWebSockets();
    const receipts = await Promise.all(sockets.map(async (socket) => {
      const attachment = socket.deserializeAttachment();
      if (!attachment?.credential) {
        socket.close(1008, 'Missing session');
        return false;
      }
      const { status } = await checkAccess(this.env, attachment.credential, seq);
      if (status === 401 || status === 403) socket.close(1008, 'Access denied');
      if (status !== 200 || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(data);
      return true;
    }));
    return Response.json({ instance: this.#instance, sockets: sockets.length, deliveries: receipts.filter(Boolean).length });
  }

  webSocketMessage(socket) {
    socket.close(1008, 'Receive only');
  }

  webSocketClose(socket, code) {
    socket.close(code === 1005 || code === 1006 ? 1000 : code);
  }
}

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === '/') {
      return new Response('<!doctype html><meta charset="utf-8"><title>Covo local relay benchmark</title>', {
        headers: { 'Content-Type': 'text/html' },
      });
    }
    return env.RELAY.getByName('comparison').fetch(request);
  },
};
