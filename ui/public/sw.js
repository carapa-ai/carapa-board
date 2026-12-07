/* CarapaBoard service worker: shows Web Push notifications only.
   No fetch handler and no caching: the UI is never served from a worker cache. */

// Control pages that were open before the worker registered (the Account page
// the user just turned notifications on from), so a notification click can
// focus and navigate that tab instead of opening a second one.
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = null;
  try {
    payload = event.data ? event.data.json() : null;
  } catch (e) {
    payload = null;
  }
  const valid = payload && typeof payload === 'object';
  const title =
    valid && typeof payload.title === 'string' && payload.title
      ? payload.title
      : '';
  // A push must always end in a visible notification.
  const options = title
    ? {
        body: typeof payload.body === 'string' ? payload.body : '',
        tag: typeof payload.ref === 'string' ? payload.ref : undefined,
        data: {
          url: typeof payload.url === 'string' ? payload.url : '/',
          ref: typeof payload.ref === 'string' ? payload.ref : '',
        },
      }
    : { body: 'New notification', data: { url: '/', ref: '' } };
  event.waitUntil(
    self.registration.showNotification(title || 'CarapaBoard', options),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.url;
  const path =
    typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//')
      ? raw
      : '/';
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        try {
          const focused = await client.focus();
          if (focused && 'navigate' in focused) await focused.navigate(target);
          else if ('navigate' in client) await client.navigate(target);
          return;
        } catch (e) {
          /* try the next window, then open a new one */
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});
