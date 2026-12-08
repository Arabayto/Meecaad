// Meecaad service worker: makes the app installable ("Install app" / Add to Home Screen).
// It keeps nothing offline and never touches the API: pages load from the network as usual.
// When the network does not answer (no connection, or mobile data hanging), a short page is shown
// after a while instead of a blank screen, and it tries again by itself when the connection is back.
const WAIT = 15000;   // ms to wait for the page before showing "No connection"

const offlinePage = () => new Response(
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Meecaad</title>' +
  '<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;text-align:center;color:#111;padding:16px">' +
  '<div><h2 style="color:#0B8F08">Meecaad</h2><p>Cannot reach Meecaad right now.<br>Check mobile data or Wi-Fi, then try again.</p>' +
  '<button onclick="location.reload()" style="padding:12px 20px;border:0;border-radius:10px;background:#0B8F08;color:#fff;font-size:16px">Try again</button>' +
  '<p style="color:#666;font-size:13px">It tries again by itself when the connection is back.</p></div>' +
  '<script>addEventListener("online",function(){location.reload()});setTimeout(function(){location.reload()},20000)</script></body>',
  { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(offlinePage()); } }, WAIT);
    fetch(e.request)
      .then((r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } })
      .catch(() => { if (!done) { done = true; clearTimeout(timer); resolve(offlinePage()); } });
  }));
});
