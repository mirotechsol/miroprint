self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let title = 'MIROPRINT', body = 'התרעה חדשה', tag = 'mm';
    let url = '/#/alerts';
    try {
      const n = await (await fetch('/api/notifications/latest', { credentials: 'include' })).json();
      if (n.note) { title = n.note.title || title; body = n.note.body || ''; tag = 'n' + n.note.id; url = n.note.url || url; }
      else {
      const r = await fetch('/api/alerts/latest', { credentials: 'include' });
      const j = await r.json();
      if (j.alert) {
        const a = j.alert;
        title = a.customer || title;
        body = (a.label || a.model ? (a.label || a.model) + ': ' : '') + a.message;
        tag = 'a' + a.id;
      }
      }
    } catch (err) {}
    await self.registration.showNotification(title, { body, tag, icon: '/icon-192.png', badge: '/icon-192.png', dir: 'rtl', lang: 'he', requireInteraction: url === '/#/calls', data: { url } });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { c.navigate(e.notification.data.url); return c.focus(); } }
    return self.clients.openWindow(e.notification.data.url);
  })());
});
