self.addEventListener('activate', event => {
  event.waitUntil(caches.delete('covo-assets-v1'));
});

self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('Covo', {
      body: '新しいお知らせがあります',
      icon: '/pwa-192x192.png',
      badge: '/notification-badge.png',
      tag: 'covo-update',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const appUrl = new URL('/', self.location.origin);
      const appClient = clients.find((client) => new URL(client.url).origin === appUrl.origin);
      return appClient ? appClient.focus() : self.clients.openWindow(appUrl.href);
    }),
  );
});
