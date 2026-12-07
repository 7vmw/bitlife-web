// Cross-origin isolation service worker.
// Threaded WASM needs SharedArrayBuffer, which the browser only enables when the page is cross-origin
// isolated (COOP: same-origin + COEP: require-corp). The built-in dev server sends those headers, but static
// hosts (GitHub Pages, Cloudflare Pages / *.pages.dev, itch.io, ...) usually don't. This worker re-serves every
// response with the headers added, so a threaded AndroidRecomp build runs there too. Registered from shell.html.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.cache === 'only-if-cached' && e.request.mode !== 'same-origin') return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.status === 0) return r;                 // opaque response: can't rewrite headers, pass through
    const h = new Headers(r.headers);
    h.set('Cross-Origin-Embedder-Policy', 'require-corp');
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Resource-Policy', 'cross-origin');
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
  }).catch(() => fetch(e.request)));
});
