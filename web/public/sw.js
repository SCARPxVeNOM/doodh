// Bazaar alerts when the app is closed. Nothing is cached here: the app itself always comes from the server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data ? event.data.json() : {}; } catch { m = { body: event.data && event.data.text() }; }
  event.waitUntil(self.registration.showNotification(m.title || 'Doodh Bazaar', {
    body: m.body || 'Bazaar mein nayi khabar hai.',
    tag: m.tag, renotify: Boolean(m.tag), silent: Boolean(m.silent),
    icon: '/icon-192.png', badge: '/icon-192.png', lang: 'hi-IN', data: { url: m.url || '/' },
  }));
});

// Tapping the alert opens the app, or brings an open one forward.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => new URL(c.url).origin === self.location.origin);
    return open ? open.focus() : self.clients.openWindow(url);
  }));
});
