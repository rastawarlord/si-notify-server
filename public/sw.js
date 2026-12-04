// Service worker: shows the notification for each push and opens the app when tapped.
'use strict';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  // The device's language, for the one sentence used if a push arrives without a title.
  const chinese = /^zh/i.test((self.navigator && self.navigator.language) || '');
  let data = { title: chinese ? '任务完成' : 'Task finished', body: '' };
  try {
    data = Object.assign(data, event.data ? event.data.json() : {});
  } catch {
    // Keep the defaults if the payload is not JSON.
  }
  // Each message gets its own tag, so a new task does not replace an unread one.
  // requireInteraction keeps the alert on screen until it is tapped where the platform supports it (not iOS).
  const note = self.registration.showNotification(data.title, {
    body: data.body,
    tag: data.id ? 'push-' + data.id : 'push-' + Date.now(),
    renotify: true,
    requireInteraction: true,
    vibrate: [400, 200, 400, 200, 400],
    data: { url: data.url || '/' },
  });
  const badge = typeof data.unacked === 'number' && self.navigator && self.navigator.setAppBadge
    ? self.navigator.setAppBadge(data.unacked)
    : Promise.resolve();
  event.waitUntil(Promise.all([note, badge.catch(() => {})]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) return client.focus();
      }
      return self.clients.openWindow(target);
    })
  );
});
