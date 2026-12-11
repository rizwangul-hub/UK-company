// v7: drop caches that may hold app-route HTML stored by the old cache-first rule.
const CACHE_NAME = 'uk-company-pwa-v7';

// Real static files that are safe to serve cache-first.
const STATIC_FILE_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|json|webmanifest)$/i;
const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/UK.png',
  '/icon-32.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
];

// Service Worker Installation
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => {
        return cache.addAll(PRECACHE_ASSETS).catch((err) => {
          console.warn('[SW] Cache preload notice:', err);
        });
      })
      .then(() => self.skipWaiting())
  );
});

// Service Worker Activation & Cache Cleanup
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        );
      })
      .then(() => self.clients.claim())
  );
});

// Fetch Request Handling (PWA installability requirement)
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // 1. Bypass Service Worker cache for all backend API endpoints and mutations
  if (
    request.method !== 'GET' ||
    url.pathname.startsWith('/api') ||
    request.headers.has('authorization') ||
    request.headers.has('x-company-id')
  ) {
    return;
  }

  // Always prefer the deployed app bundles, while retaining a cached copy for offline use.
  if (
    url.origin === self.location.origin &&
    (request.destination === 'style' || request.destination === 'script')
  ) {
    event.respondWith(
      fetch(request)
        .then((networkResponse) => {
          if (networkResponse.ok) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, responseToCache));
          }
          return networkResponse;
        })
        .catch(async (error) => {
          const cachedResponse = await caches.match(request);
          if (cachedResponse) {
            return cachedResponse;
          }
          throw error;
        })
    );
    return;
  }

  // 2. Navigation requests: Network-first, fallback to /index.html for SPA routing
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async (error) => {
        const cachedIndex = (await caches.match('/index.html')) || (await caches.match('/'));
        if (cachedIndex) return cachedIndex;
        throw error;
      })
    );
    return;
  }

  // Leave other sites (Cloudinary, fonts, etc.) to the browser.
  if (url.origin !== self.location.origin) {
    return;
  }

  // 3. Real static files (images, icons, fonts, manifest): cache-first.
  const isStaticFile =
    ['image', 'font', 'manifest'].includes(request.destination) || STATIC_FILE_RE.test(url.pathname);
  if (isStaticFile) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        // On failure the real network error reaches the page (no fake 408).
        return fetch(request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, responseToCache));
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // 4. Background requests for app pages (e.g. /company/old-street): network-first,
  //    falling back to the cached app shell offline. Never cached per route, so a
  //    deploy can't leave users on an old page.
  if ((request.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      fetch(request).catch(async (error) => {
        const cachedIndex = (await caches.match('/index.html')) || (await caches.match('/'));
        if (cachedIndex) return cachedIndex;
        throw error;
      })
    );
  }
  // Anything else goes straight to the network as normal.
});

// 5. PWA Push Notifications & Expiry Alerts
self.addEventListener('push', (event) => {
  let payload = {
    title: 'UK Compliance Alert',
    body: 'A property compliance deadline or expiry reminder requires attention.',
    url: '/properties',
  };

  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload.body = event.data.text();
    }
  }

  const options = {
    body: payload.body,
    icon: '/icon-192.png',
    badge: '/icon-32.png',
    data: payload.url || '/properties',
    vibrate: [100, 50, 100],
    tag: payload.tag || 'compliance-alert',
    renotify: true,
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data || '/properties';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          return client.focus().then((focused) => {
            if ('navigate' in focused) {
              return focused.navigate(targetUrl);
            }
          });
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
