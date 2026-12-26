/**
 * Covo Edge Security & Web Push Notification Worker (Cloudflare Workers Free Tier)
 * - Verifies Firebase ID tokens (RS256 via Google SecureToken JWKS)
 * - Applies per-user KV rate limiting on the edge
 * - Stores Web Push subscriptions in Workers KV
 * - Keeps client-triggered delivery disabled until message-event authorization is available
 */

export interface Env {
  COVO_PUSH_KV?: KVNamespace;
  FIREBASE_PROJECT_ID: string;
  ALLOWED_ORIGINS?: string;
}

interface PushSubscriptionJSON {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

interface FirebaseJwtPayload {
  iss: string;
  aud: string;
  sub: string;
  exp: number;
  iat: number;
  email_verified?: boolean;
}

const JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

let cachedJwks: { keys: JsonWebKey[]; expiresAt: number } | null = null;

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  const base64 = (input + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') ?? '';
  const allowed = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowOrigin = allowed.length === 0 || allowed.includes(origin) ? origin || '*' : allowed[0];
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
  };
}

function jsonResponse(
  body: unknown,
  status: number,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...cors,
    },
  });
}

async function fetchGoogleJwks(): Promise<JsonWebKey[]> {
  const now = Date.now();
  if (cachedJwks && cachedJwks.expiresAt > now) {
    return cachedJwks.keys;
  }
  const res = await fetch(JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch JWKS: ${res.status}`);
  }
  const data = (await res.json()) as { keys?: JsonWebKey[] };
  const keys = data.keys ?? [];
  cachedJwks = { keys, expiresAt: now + 60 * 60 * 1000 };
  return keys;
}

async function verifyFirebaseIdToken(token: string, projectId: string): Promise<FirebaseJwtPayload> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWT format');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerB64))) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(
    new TextDecoder().decode(base64UrlToBytes(payloadB64)),
  ) as FirebaseJwtPayload;

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid token algorithm or kid');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== projectId ||
    payload.iss !== `https://securetoken.google.com/${projectId}` ||
    !payload.sub ||
    payload.exp <= nowSec
  ) {
    throw new Error('Invalid Firebase token claims');
  }

  const jwks = await fetchGoogleJwks();
  const matchingKey = jwks.find((k) => (k as JsonWebKey & { kid?: string }).kid === header.kid);
  if (!matchingKey) {
    throw new Error('Matching JWKS key not found');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    matchingKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlToBytes(sigB64);
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signature,
    signingInput,
  );
  if (!valid) {
    throw new Error('Invalid token signature');
  }

  return payload;
}

async function checkRateLimit(kv: KVNamespace | undefined, uid: string, maxPerMin: number): Promise<boolean> {
  if (!kv) return true;
  const bucket = Math.floor(Date.now() / 60000);
  const key = `rl:${uid}:${bucket}`;
  const current = Number((await kv.get(key)) ?? '0');
  if (current >= maxPerMin) return false;
  await kv.put(key, String(current + 1), { expirationTtl: 120 });
  return true;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = getCorsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return jsonResponse({ ok: true, service: 'covo-push-worker' }, 200, cors);
    }

    if (url.pathname === '/notify' && request.method === 'POST') {
      return jsonResponse({ error: 'Notification delivery paused' }, 503, cors);
    }

    if (url.pathname === '/subscribe' && request.method === 'POST') {
      return jsonResponse({ error: 'Notification registration paused' }, 503, cors);
    }

    const authHeader = request.headers.get('Authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return jsonResponse({ error: 'Missing Authorization Bearer token' }, 401, cors);
    }

    let claims: FirebaseJwtPayload;
    try {
      claims = await verifyFirebaseIdToken(token, env.FIREBASE_PROJECT_ID);
    } catch {
      return jsonResponse({ error: 'Invalid Firebase ID token' }, 401, cors);
    }

    if (claims.email_verified !== true) {
      return jsonResponse({ error: 'Verified email required' }, 403, cors);
    }

    const allowedRate = await checkRateLimit(env.COVO_PUSH_KV, claims.sub, 60);
    if (!allowedRate) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429, cors);
    }

    if (!env.COVO_PUSH_KV) {
      return jsonResponse(
        { error: 'COVO_PUSH_KV binding is not configured in wrangler.toml' },
        503,
        cors,
      );
    }

    if (url.pathname === '/unsubscribe' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as { endpoint?: string } | null;
      if (!body?.endpoint) {
        return jsonResponse({ error: 'Missing endpoint' }, 400, cors);
      }
      const key = `subs:${claims.sub}`;
      const existing = JSON.parse((await env.COVO_PUSH_KV.get(key)) ?? '[]') as PushSubscriptionJSON[];
      const next = existing.filter((s) => s.endpoint !== body.endpoint);
      await env.COVO_PUSH_KV.put(key, JSON.stringify(next));
      return jsonResponse({ ok: true, count: next.length }, 200, cors);
    }

    return jsonResponse({ error: 'Not found' }, 404, cors);
  },
};
