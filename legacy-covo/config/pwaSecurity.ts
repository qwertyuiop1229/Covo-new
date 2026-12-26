import type { Plugin } from 'vite';

function serviceOrigin(value?: string): string[] {
  if (!value || value.startsWith('/') && !value.startsWith('//')) return [];
  const url = new URL(value);
  if (url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use HTTPS for Covo API endpoints');
  }
  return [url.origin];
}

export function pwaSecurity(authDomain: string, api?: string, pushWorker?: string, presence?: string): Plugin {
  const firebaseAuth = new URL('https://' + authDomain).origin;
  const presenceOrigins = serviceOrigin(presence);
  const presenceSockets = presenceOrigins.flatMap(origin => {
    const host = new URL(origin).hostname;
    const socket = origin.replace(/^http/, 'ws');
    const firebaseDomain = ['firebaseio.com', 'firebasedatabase.app'].find(domain => host.endsWith('.' + domain));
    return firebaseDomain ? [socket, 'wss://*.' + firebaseDomain] : [socket];
  });
  const directives = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'self'",
    "script-src 'self' 'wasm-unsafe-eval' https://apis.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "worker-src 'self'",
    "manifest-src 'self'",
    `frame-src ${firebaseAuth} https://accounts.google.com`,
    ["connect-src 'self'", firebaseAuth, 'https://apis.google.com', 'https://accounts.google.com',
      'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com',
      'https://firestore.googleapis.com', 'https://www.google.com/images/cleardot.gif', ...serviceOrigin(api), ...serviceOrigin(pushWorker), ...presenceOrigins,
      ...presenceSockets].join(' '),
  ];
  const policy = directives.join('; ');
  const headers = {
    'Content-Security-Policy': policy + "; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self)',
  };

  return {
    name: 'covo-pwa-security',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      handler: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }],
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers',
        source: '/*\n' + Object.entries(headers).map(([name, value]) => '  ' + name + ': ' + value).join('\n') + '\n\n/twemoji-17.svg\n  Cache-Control: public, max-age=31536000, immutable\n' });
    },
  };
}
