// Garde l'appli sur le téléphone pour qu'elle s'ouvre sans internet.
// Changer le numéro de CACHE à chaque mise à jour : tous les fichiers sont alors repris d'un coup.
const CACHE = 'ma-musique-15';
const FICHIERS = [
  './', 'index.html', 'style.css', 'interface.js', 'app.js', 'pochette.js', 'bibliotheque.js', 'ajout.js', 'finitions.js', 'outils.js', 'noms.js', 'sauvegarde.js', 'manifest.webmanifest',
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
  e.respondWith(
    caches.open(CACHE).then((c) => c.match(e.request)).then((copie) => copie || fetch(e.request))
  );
});
