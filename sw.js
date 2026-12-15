// Movie Night service worker: shows spin notifications even when the site is closed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'Movie Night', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const focused = wins.find(w => w.focused && w.visibilityState === 'visible');
    // the site is open and in front: it shows its own in-page message instead
    if (focused && d.tag !== 'test') { focused.postMessage({ type: 'mn-push', d }); return; }
    wins.forEach(w => w.postMessage({ type: 'mn-push', d }));
    await self.registration.showNotification(d.title || 'Movie Night', {
      body: d.body || '',
      icon: d.icon || 'icons/icon-192.png',
      badge: 'icons/badge.png',
      tag: d.tag || undefined,
      renotify: true,
      data: { url: d.url || '' },
    });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL(self.registration.scope + (e.notification.data?.url || ''), self.location.href).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => c.url.startsWith(self.registration.scope));
    if (w) { await w.focus(); try { await w.navigate(target); } catch (err) {} return; }
    await self.clients.openWindow(target);
  })());
});
