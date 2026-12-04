// Meecaad service worker: makes the app installable ("Install app" / Add to Home Screen).
// It keeps nothing offline and never touches the API: pages load from the network as usual;
// only when there is no connection a short message is shown instead of the browser's error page.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Meecaad</title>' +
    '<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;text-align:center;color:#111">' +
    '<div><h2 style="color:#0B8F08">Meecaad</h2><p>No internet connection.<br>Check the connection, then try again.</p>' +
    '<button onclick="location.reload()" style="padding:10px 18px;border:0;border-radius:10px;background:#0B8F08;color:#fff;font-size:16px">Try again</button></div></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
