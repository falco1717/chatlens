// ChatLens service worker: phone and app notifications (Web Push), and an "offline" page when the
// app is opened with no connection. It never caches ChatLens's pages, scripts or data, so a deploy
// is picked up on the next load.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Opening the app with no connection: a small page that tries again, instead of the browser's error.
const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ChatLens</title><meta name="theme-color" content="#1b1a18"><style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#1b1a18;color:#e8e6e1;font:15px system-ui,sans-serif;text-align:center;padding:24px}button{font:inherit;padding:8px 18px;border-radius:10px;border:0;background:#c96442;color:#fff}</style></head>
<body><div><b>ChatLens can't be reached</b><br>Check the connection, then try again.</div><button onclick="location.reload()">Try again</button>
<script>addEventListener('online',()=>location.reload())</script></body></html>`;
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return; // everything else goes straight to the network
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});

// A push: show a chat's notification (a newer one for the same chat replaces it), or close it
// because you opened the chat somewhere or answered what it asked.
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data?.text() || '' }; }
  e.waitUntil((async () => {
    if (m.type === 'close') {
      for (const n of await self.registration.getNotifications({ tag: m.tag })) n.close();
      return;
    }
    await self.registration.showNotification(m.title || 'ChatLens', {
      body: m.body || '', tag: m.tag || undefined, renotify: !!(m.tag && m.renotify),
      icon: '/icon-192.png', badge: '/badge-96.png', timestamp: Date.now(),
      data: { sessionId: m.sessionId || null, kind: m.kind || null },
    });
  })());
});

// The server stops counting a notification as showing once it's tapped or swiped away
// (so it won't send a "close" for it later).
const forget = (sid) => self.registration.pushManager.getSubscription().then((s) => s && fetch('/api/push/dismissed', {
  method: 'POST', headers: { 'X-ChatLens': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: s.endpoint, session_id: sid }),
})).catch(() => {});

// Tapping a notification: the open ChatLens window comes forward on that chat, else a new one opens.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const sid = e.notification.data?.sessionId;
  const url = new URL(sid ? `/#/chat/${sid}` : '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (!win) await self.clients.openWindow(url);
    else {
      await win.focus().catch(() => {});
      if (sid) win.postMessage({ type: 'chatlens-open', sessionId: sid });
    }
    if (sid) await forget(sid);
  })());
});
self.addEventListener('notificationclose', (e) => { const sid = e.notification.data?.sessionId; if (sid) e.waitUntil(forget(sid)); });
