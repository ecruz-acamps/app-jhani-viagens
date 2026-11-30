/* Service worker: guarda o app para abrir sem internet.
   Os dados da viagem ficam no aparelho (localStorage) e a API nunca é cacheada aqui. */
const VERSAO = "viagens-v3";
const APP = ["/", "/index.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(APP)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO && k !== "fontes" && k !== "arquivos").map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
    // comprovantes já abertos ficam disponíveis offline
    if (url.pathname.includes("/arquivos/")) {
      e.respondWith(fetch(req).then(r => { if (r.ok) { const cp = r.clone(); caches.open("arquivos").then(c => c.put(req, cp)); } return r; })
        .catch(() => caches.open("arquivos").then(c => c.match(req)).then(r => r || Response.error())));
    }
    return;
  }
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    e.respondWith(caches.open("fontes").then(c => c.match(req).then(hit => hit || fetch(req).then(r => { c.put(req, r.clone()); return r; }))));
    return;
  }
  if (url.origin !== location.origin) return;
  // navegação: rede primeiro, cópia guardada se estiver offline
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then(r => { const cp = r.clone(); caches.open(VERSAO).then(c => c.put("/index.html", cp)); return r; })
      .catch(() => caches.match("/index.html")));
    return;
  }
  e.respondWith(caches.match(req).then(hit => {
    const rede = fetch(req).then(r => { if (r.ok) { const cp = r.clone(); caches.open(VERSAO).then(c => c.put(req, cp)); } return r; });
    return hit || rede;
  }));
});
