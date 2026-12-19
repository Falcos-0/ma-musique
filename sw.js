// Garde l'appli sur le téléphone pour qu'elle s'ouvre sans internet.
// Sert la copie locale tout de suite, et la met à jour en arrière-plan.
const CACHE = 'ma-musique-2';
const FICHIERS = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'icone-180.png', 'icone-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FICHIERS.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((noms) => Promise.all(noms.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const cache = caches.open(CACHE);
  const reseau = fetch(e.request, { cache: 'no-cache' }).then(async (reponse) => {
    if (reponse.ok) await (await cache).put(e.request, reponse.clone());
    return reponse;
  });
  e.waitUntil(reseau.catch(() => {}));
  e.respondWith(cache.then((c) => c.match(e.request)).then((copie) => copie || reseau));
});
