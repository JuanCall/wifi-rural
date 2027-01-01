/* FCM service worker. The page registers it as
 * /firebase-messaging-sw.js?config=<base64(JSON of Firebase web config)>
 * so the config is not duplicated in this file. */
importScripts('https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js');

let config = {};
try {
  const raw = new URLSearchParams(self.location.search).get('config') || '';
  config = JSON.parse(atob(raw));
} catch (err) {
  config = {};
}

if (config.apiKey) {
  firebase.initializeApp(config);
  const messaging = firebase.messaging();

  messaging.onBackgroundMessage(function (payload) {
    const n = payload.notification || {};
    const d = payload.data || {};
    self.registration.showNotification(n.title || d.title || 'WiFi Rural', {
      body: n.body || d.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: d.url || '/admin' },
    });
  });
}

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/admin';
  event.waitUntil(clients.openWindow(url));
});

// Minimal fetch handler so the app stays installable as a PWA.
self.addEventListener('fetch', function () {});
