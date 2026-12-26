import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createSecurityHandler } from './http';

export function createSecurityServer(...options: Parameters<typeof createSecurityHandler>) {
  const handle = createSecurityHandler(...options);
  return createServer(async (incoming, outgoing) => {
    try {
      const headers = new Headers();
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        headers.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
      }
      const method = incoming.method ?? 'GET';
      const init: RequestInit & { duplex?: 'half' } = { method, headers };
      if (method !== 'GET' && method !== 'HEAD') {
        init.body = Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>;
        init.duplex = 'half';
      }
      const request = new Request(new URL(incoming.url ?? '/', 'http://localhost'), init);
      const response = await handle(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!outgoing.headersSent) outgoing.writeHead(503, { 'Cache-Control': 'no-store' });
      outgoing.end();
    }
  });
}
